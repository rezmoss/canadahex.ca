"""2021 Census cartographic boundaries (provinces and territories, census divisions, CMAs and CAs).

Served by Statistics Canada's ArcGIS REST service (geo.statcan.gc.ca), which answers scripts directly (the
boundary zips on www12.statcan.gc.ca sit behind a browser challenge). The cartographic ("b") files follow the
shoreline; the server generalises them to ~0.005° and they are simplified again here to about half a kilometre,
plenty for 25 km hexes.
"""

from __future__ import annotations

import math

from ..core.arcgis import features, fetch_layer
from ..core.geo import geojson_rings
from ..core.source import Source, SourceInfo

SERVICE = "https://geo.statcan.gc.ca/geo_wa/rest/services/2021/Cartographic_boundary_files/MapServer"
LAYERS = {"pr": (0, "PRUID,PRENAME,PRFNAME,PREABBR"), "cd": (4, "CDUID,CDNAME,CDTYPE,PRUID,LANDAREA"),
          "cma": (6, "CMAUID,CMAPUID,CMANAME,CMATYPE,PRUID,LANDAREA"),
          "pc": (7, "PCUID,PCNAME,PCTYPE,PCCLASS,PRUID,LANDAREA")}
PAGE = {"pr": 1, "cd": 20, "cma": 40, "pc": 200}
SIMPLIFY_DEG = 0.005  # server-side generalisation (~0.5 km); without it the big provinces time out
TOL_KM = 0.5
MIN_RING_KM2 = 4.0  # islets smaller than this are dropped (a hex is ~1,600 km²)
ISLET_KM2 = 0.2  # ... but islets from this size up are kept apart ("islets"), for drawing small named islands

ABBR = {"10": "NL", "11": "PE", "12": "NS", "13": "NB", "24": "QC", "35": "ON", "46": "MB", "47": "SK", "48": "AB",
        "59": "BC", "60": "YT", "61": "NT", "62": "NU"}


def _km(p, q, lat0):
    kx = 111.32 * math.cos(math.radians(lat0))
    return (q[0] - p[0]) * kx, (q[1] - p[1]) * 110.57


def simplify_ring(ring, tol_km=TOL_KM):
    """Douglas–Peucker in local km (iterative)."""
    if len(ring) < 8:
        return ring
    lat0 = sum(p[1] for p in ring) / len(ring)
    keep = [False] * len(ring)
    keep[0] = keep[-1] = True
    stack = [(0, len(ring) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        ax, ay = 0.0, 0.0
        bx, by = _km(ring[a], ring[b], lat0)
        L = math.hypot(bx, by)
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            px, py = _km(ring[a], ring[i], lat0)
            d = abs(bx * py - by * px) / L if L > 1e-9 else math.hypot(px, py)
            if d > best:
                best, bi = d, i
        if best > tol_km:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(ring, keep) if k]


def ring_area_km2(ring):
    lat0 = sum(p[1] for p in ring) / len(ring)
    pts = [_km(ring[0], p, lat0) for p in ring]
    return abs(sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]))) / 2


def interior_point(ring):
    """A point inside the ring: its area centroid when that is inside, else the middle of the widest stretch of the
    ring along the centroid's latitude (a crescent or a U-shaped town along a bay has its centroid in the water)."""
    from ..core.geo import ring_contains

    a = cx = cy = 0.0
    for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1]):
        c = x0 * y1 - x1 * y0
        a += c
        cx += (x0 + x1) * c
        cy += (y0 + y1) * c
    if abs(a) < 1e-12:
        return sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring)
    cx, cy = cx / (3 * a), cy / (3 * a)
    if ring_contains(ring, cx, cy):
        return cx, cy
    ys = sorted(p[1] for p in ring)
    best = None
    for y in (cy, *(ys[0] + (ys[-1] - ys[0]) * k / 8 for k in range(1, 8))):  # the centroid's latitude first
        xs = sorted(x0 + (y - y0) * (x1 - x0) / (y1 - y0)
                    for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1]) if (y0 > y) != (y1 > y))
        for xa, xb in zip(xs[::2], xs[1::2]):
            if best is None or xb - xa > best[0]:
                best = (xb - xa, (xa + xb) / 2, y)
        if best:
            return best[1], best[2]
    return cx, cy


def clean(geom):
    out = []
    for r in geojson_rings(geom):
        if len(r) < 4 or ring_area_km2(r) < MIN_RING_KM2:
            continue
        s = simplify_ring(r)
        if len(s) >= 4:
            out.append(s)
    return out


class StatcanBoundaries(Source):
    info = SourceInfo(
        id="statcan_boundaries",
        title="2021 Census cartographic boundary files (provinces, census divisions, CMAs/CAs)",
        publisher="Statistics Canada",
        homepage="https://www12.statcan.gc.ca/census-recensement/2021/geo/sip-pis/boundary-limites/index2021-eng.cfm",
        license="Statistics Canada Open Licence",
        description="Shoreline-following outlines of the 13 provinces and territories, the 293 census divisions and the "
        "156 census metropolitan areas and agglomerations (and the 1,030 population centres, used to place each city "
        "at its main built-up area), from the 2021 Census. Downloaded from Statistics Canada's "
        f"map service and simplified to about {TOL_KM:g} km (islets under {MIN_RING_KM2:g} km² dropped from the outlines and kept apart down to {ISLET_KM2:g} km², to draw "
        "small named islands).",
        used_for=["Map: land vs. water", "Province and territory borders", "Census division lookup for lenses",
                  "CMA/CA footprints"],
    )

    def _paths(self, key, force=False):
        layer, fields = LAYERS[key]
        # Provinces are huge single features (Nunavut's islands): a few per request keeps the server under its timeout.
        return fetch_layer(self, f"{SERVICE}/{layer}", key, fields=fields, count=PAGE[key], force=force,
                           simplify_deg=SIMPLIFY_DEG)

    def fetch(self, force=False):
        for key in LAYERS:
            self._paths(key, force)

    def process(self):
        files, out = [], {}
        for key in LAYERS:
            paths = self._paths(key)
            files += paths
            out[key] = features(self.raw_dir, paths)
        provinces = [
            {"fips": p["PRUID"], "abbr": ABBR[p["PRUID"]], "name": p["PRENAME"], "name_fr": p["PRFNAME"],
             "rings": clean(f["geometry"])}
            for f in out["pr"] for p in [f["properties"]]
        ]
        # Islets too small for the province outlines (Toronto Islands, McNabs, Bonaventure …): kept as their own list so
        # the islands builder can draw a well-known small island with its real shape. Not used for land and water.
        islets = []
        for f in out["pr"]:
            for r in geojson_rings(f["geometry"]):
                if len(r) >= 4 and ISLET_KM2 <= ring_area_km2(r) < MIN_RING_KM2:
                    islets.append({"prov": ABBR[f["properties"]["PRUID"]], "ring": simplify_ring(r, 0.05)})
        divisions = [
            {"geoid": p["CDUID"], "name": p["CDNAME"], "type": p["CDTYPE"], "state_fips": p["PRUID"],
             "land_km2": p.get("LANDAREA"), "rings": clean(f["geometry"])}
            for f in out["cd"] for p in [f["properties"]]
        ]
        metros = [
            {"id": p["CMAUID"], "puid": p["CMAPUID"], "name": p["CMANAME"], "type": p["CMATYPE"], "state_fips": p["PRUID"],
             "land_km2": p.get("LANDAREA"), "rings": clean(f["geometry"])}
            for f in out["cma"] for p in [f["properties"]]
        ]
        centres = []
        for f in out["pc"]:
            p = f["properties"]
            rings = [r for r in geojson_rings(f["geometry"]) if len(r) >= 4]
            if not rings:
                continue
            big = max(rings, key=ring_area_km2)  # the main body; centroid of its vertices is close enough at 25 km
            # lon/lat (vertex mean) place the cities and must not move; ilon/ilat is a point surely inside the built-up
            # area, for drawing the place itself (the Places layer).
            ix, iy = interior_point(big)
            centres.append({"id": p["PCUID"], "name": p["PCNAME"], "class": p.get("PCCLASS"), "state_fips": p["PRUID"],
                            "land_km2": p.get("LANDAREA"), "lon": round(sum(q[0] for q in big) / len(big), 4),
                            "lat": round(sum(q[1] for q in big) / len(big), 4),
                            "ilon": round(ix, 4), "ilat": round(iy, 4)})
        pts = sum(len(r) for x in provinces + divisions + metros for r in x["rings"])
        print(f"    {len(provinces)} provinces/territories, {len(divisions)} divisions, {len(metros)} CMA/CA parts; {pts} points")
        return {"vintage": "2021 Census cartographic boundaries", "_files": files,
                "states": provinces, "counties": divisions, "metros": metros, "centres": centres, "islets": islets}
