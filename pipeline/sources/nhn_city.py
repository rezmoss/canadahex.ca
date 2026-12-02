"""National Hydro Network (NHN, GeoBase, NRCan, 1:50,000): the detailed lakes, river banks, islands and streams under
Canada's cities, for the closest zooms (geo_tiles level g3). The NHN comes in ~1,300 watershed work units; only those
under one of the 152 cities' tiles (city_tiles.json) are downloaded (~180 units, ~1 GB), and only features within
the cities' boxes (plus a margin) are kept.

process() → {"boxes": [[lon0, lat0, lon1, lat1]], "lakes": [{kind, rings}], "islands": [{rings}],
             "rivers": [{name, pts}], "falls": [{name, pts}] (the crest; the water drops to the line's right),
             "rapids": [{rings}]}; kind is the NHN waterbody type (Lake, Watercourse = a river wide enough to be
             drawn by its banks, Reservoir …). Intermittent streams are left out; unnamed streams shorter than
             MIN_STREAM_KM too.
"""

from __future__ import annotations

import json
import math

from ..core.geo import ring_contains
from ..core.paths import WEB_DATA
from ..core.shapefile import read_zip
from ..core.source import Source, SourceInfo

BASE = "https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/geobase_nhn_rhn"
INDEX = "NHN_INDEX_WORKUNIT_LIMIT_2.zip"
MARGIN_DEG = 0.03
MIN_STREAM_KM = 1.5


def _flat(pts):
    return [round(v, 5) for p in pts for v in p]


def _len_km(p):
    return sum(math.hypot((b[0] - a[0]) * 111.32 * math.cos(math.radians(a[1])), (b[1] - a[1]) * 110.57)
               for a, b in zip(p, p[1:]))


def _layer(z, st):
    try:
        return list(read_zip(z, st))
    except FileNotFoundError:
        return []


def _falls_and_rapids(z, inb):
    """Falls (NHN obstacle lines of type Falls) oriented so the water drops to their right, by the direction of the
    network flow line crossing them (NLFLOW, digitized downstream); and rapids (obstacle areas of type Rapids)."""
    falls_l = [(row, g) for row, g in _layer(z, "OBSTACLE_1") if g and row.get("TYPE_TEXT") == "Falls" and inb(g)]
    rapids = [{"rings": [_flat(r) for r in g if len(r) >= 4]}
              for row, g in _layer(z, "OBSTACLE_2") if g and row.get("TYPE_TEXT") == "Rapids" and inb(g)]
    if not falls_l:
        return [], rapids
    flows = [(row, part) for row, g in _layer(z, "NLFLOW_1") if g for part in g if len(part) >= 2]
    out = []
    for row, g in falls_l:
        for line in g:
            if len(line) < 2:
                continue
            # the flow segment nearest the falls' middle, and its direction
            mx, my = line[len(line) // 2]
            best = None
            for frow, part in flows:
                for a, b in zip(part, part[1:]):
                    dx, dy = b[0] - a[0], b[1] - a[1]
                    L2 = dx * dx + dy * dy or 1e-18
                    t = max(0.0, min(1.0, ((mx - a[0]) * dx + (my - a[1]) * dy) / L2))
                    d = math.hypot(a[0] + t * dx - mx, a[1] + t * dy - my)
                    if best is None or d < best[0]:
                        rev = frow.get("DIRECTION") == 2  # against the digitizing
                        best = (d, -dx if rev else dx, -dy if rev else dy)
            if best is None or best[0] > 0.01:  # no flow line within ~1 km: the drop's side is unknown
                continue
            # the line's direction × the flow: the flow to its right (clockwise, y up) keeps it, else reverse it
            lx, ly = line[-1][0] - line[0][0], line[-1][1] - line[0][1]
            if lx * best[2] - ly * best[1] > 0:
                line = line[::-1]
            out.append({"name": row.get("NAME_1") or None, "pts": _flat(line)})
    return out, rapids


class NhnCity(Source):
    info = SourceInfo(
        id="nhn_city",
        title="National Hydro Network (NHN), GeoBase, 1:50,000: work units under the cities",
        publisher="Natural Resources Canada",
        homepage="https://open.canada.ca/data/en/dataset/a4b190fe-e090-4e6d-881e-b87956c07977",
        license="Open Government Licence – Canada",
        description="Lakes, river banks, islands and watercourses at 1:50,000, in watershed work units; the units under "
        "the cities are used for the closest zooms.",
        used_for=["Rivers, lakes and islands on their detailed shape inside cities"],
    )

    def _boxes(self):
        from ..core.geo import MapProjection
        from ..core.store import load_interim
        proj = MapProjection(**load_interim("_world")["projection"])
        ct = json.loads((WEB_DATA / "city_tiles.json").read_text())["cities"]
        out = []
        for k, c in ct.items():
            if k.startswith("pc"):
                continue
            T = c["tile_km"]
            xs = [t["x"] for t in c["tiles"]]
            ys = [t["y"] for t in c["tiles"]]
            corners = [proj.inverse(x, y) for x in (min(xs) - T, max(xs) + T) for y in (min(ys) - T, max(ys) + T)]
            out.append([min(p[0] for p in corners) - MARGIN_DEG, min(p[1] for p in corners) - MARGIN_DEG,
                        max(p[0] for p in corners) + MARGIN_DEG, max(p[1] for p in corners) + MARGIN_DEG])
        return out

    def _units(self, boxes):
        need = set()
        for row, g in read_zip(self.raw_dir / INDEX, "WORKUNIT_LIMIT_2"):
            if not g:
                continue
            xs = [p[0] for r in g for p in r]
            ys = [p[1] for r in g for p in r]
            for q in boxes:
                if max(xs) < q[0] or min(xs) > q[2] or max(ys) < q[1] or min(ys) > q[3]:
                    continue
                if any(any(ring_contains(r, q[0] + (q[2] - q[0]) * i / 4, q[1] + (q[3] - q[1]) * j / 4) for r in g)
                       for i in range(5) for j in range(5)):
                    need.add(row["DATASETNAM"])
                    break
        return sorted(need)

    def _zip(self, u):
        return f"nhn_rhn_{u.lower()}_shp_en.zip"

    def fetch(self, force=False):
        self.download(f"{BASE}/index/{INDEX}", INDEX, force=force, expect_binary=True)
        units = self._units(self._boxes())
        print(f"    {len(units)} work units under the cities")
        for u in units:
            self.download(f"{BASE}/shp_en/{u[:2]}/{self._zip(u)}", self._zip(u), force=force, expect_binary=True)

    def process(self):
        boxes = self._boxes()
        units = self._units(boxes)
        inb = lambda g: any(not (max(p[0] for r in g for p in r) < q[0] or min(p[0] for r in g for p in r) > q[2]
                                 or max(p[1] for r in g for p in r) < q[1] or min(p[1] for r in g for p in r) > q[3])
                            for q in boxes)
        lakes, islands, rivers, falls, rapids = [], [], [], [], []
        for u in units:
            z = self.raw_dir / self._zip(u)
            for row, g in read_zip(z, "WATERBODY_2"):
                if g and row.get("PERMANENCY") != 2 and inb(g):
                    lakes.append({"kind": row.get("TYPE_TEXT"), "rings": [_flat(r) for r in g if len(r) >= 4]})
            for row, g in read_zip(z, "ISLAND_2"):
                if g and inb(g):
                    islands.append({"rings": [_flat(r) for r in g if len(r) >= 4]})
            for row, g in read_zip(z, "SLWATER_1"):
                if not g or row.get("PERMANENCY") == 2 or not inb(g):
                    continue
                name = row.get("NAME_1")
                for p in g:
                    if len(p) >= 2 and (name or _len_km(p) >= MIN_STREAM_KM):
                        rivers.append({"name": name, "pts": _flat(p)})
            f, r = _falls_and_rapids(z, inb)
            falls += f
            rapids += r
        print(f"    {len(falls)} falls, {len(rapids)} rapids")
        print(f"    {len(units)} units: {len(lakes)} waterbodies, {len(islands)} islands, {len(rivers)} watercourses")
        return {"vintage": "NHN GeoBase (work units, 1:50,000)", "_files": [INDEX] + [self._zip(u) for u in units],
                "boxes": boxes, "lakes": lakes, "islands": islands, "rivers": rivers,
                "falls": falls, "rapids": rapids}
