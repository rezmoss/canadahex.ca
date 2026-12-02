"""National Road Network (NRN), GeoBase series: Canada's roads as real centrelines, by province and territory.

Thirteen GeoPackages (English edition) from Statistics Canada's server. Each road segment has a class (Freeway,
Expressway / Highway, Arterial, Collector, Local …), lanes, paved or not, a structure (bridge, tunnel …), route numbers
and names. Ferry connections are a separate layer.

process() keeps the road network a regional map needs (every class except local streets, lanes and service roads, plus
any local road that carries a route number) and the ferries, then joins segments into **chains**: runs of segments
with the same attributes between real junctions. A chain ends wherever three or more kept roads meet, a road ends, or
the attributes change, so the chain end points are the network's real junctions. Every chain is simplified
(Douglas–Peucker, 10 m) with its end points pinned, and coordinates are rounded to 1e-5° (about 1 m) *after* joining,
so two chains that meet in reality share exactly the same end coordinates and stay connected downstream.

process() → {"roads": [{cls, route, name, struct, paved, lanes, juris, ref, oneway, prov, pts: [lon, lat, lon, lat, …]}],
             "ferries": [{route, name, prov, pts}], "counts": {...}}
"""

from __future__ import annotations

import math
import re
import zipfile
from collections import Counter, defaultdict

from ..core.gpkg import find_table, lines_of, open_gpkg, rows
from ..core.source import Source, SourceInfo

BASE = "https://geo.statcan.gc.ca/nrn_rrn/{pt}/nrn_rrn_{pt}_GPKG.zip"
PROVINCES = ("nl", "pe", "ns", "nb", "qc", "on", "mb", "sk", "ab", "bc", "yt", "nt", "nu")

# NRN ROADCLASS → short class id. Local streets, strata roads, lanes and service lanes are left for the city level.
CLASSES = {
    "Freeway": "freeway",
    "Expressway / Highway": "expressway",
    "Arterial": "arterial",
    "Collector": "collector",
    "Ramp": "ramp",
    "Resource / Recreation": "resource",
    "Winter": "winter",
}
LOCAL = {"Local / Street", "Local / Strata", "Local / Unknown", "Alleyway / Lane", "Service Lane", "Rapid Transit",
         "Unknown"}
STRUCT = {"Bridge": "bridge", "Bridge covered": "bridge", "Bridge moveable": "bridge", "Bridge unknown": "bridge",
          "Tunnel": "tunnel", "Snowshed": "tunnel", "Dam": "dam"}
SIMPLIFY_M = 10.0
NONE = {"", "None", "Unknown", "-1", None}


def _clean(v):
    v = None if v is None else str(v).strip()
    return None if v in NONE else v


ROUTE_RE = re.compile(r"^(\d{1,4}[A-Z]?|QEW)$")


def route_number(v) -> tuple[str | None, str | None]:
    """(highway route number, raw reference). NRN route fields mix highway numbers with placeholders and local road
    ids: Nova Scotia writes 0 for "none", Yukon and NWT write 1.0, Newfoundland numbers local roads 430-12-1 and
    Québec's resource roads R0914. Only a plain number (with an optional letter: 11A, 99X) or the QEW is a highway
    route; the rest is kept as a reference, never shown as a highway number."""
    raw = _clean(v)
    if raw is None or raw == "0":
        return None, None
    num = raw[:-2] if raw.endswith(".0") else raw
    return (num, raw) if ROUTE_RE.match(num) else (None, raw)


def jurisdiction(prov: str, juris) -> str | None:
    """'provincial' / 'municipal' where NRN says so reliably (Ontario names the Ministry of Transportation against
    regions, counties and municipalities); None where the field is unknown or uninformative."""
    j = _clean(juris)
    if j is None:
        return None
    if prov == "ON":
        return "provincial" if "Ministry of Transportation" in j else "municipal"
    return None


def _simplify(pts: list[tuple[float, float]], tol_m: float) -> list[tuple[float, float]]:
    """Douglas–Peucker on lon/lat points with a tolerance in metres (local equirectangular scale)."""
    if len(pts) < 3:
        return pts
    lat0 = math.radians(sum(p[1] for p in pts) / len(pts))
    kx, ky = 111_320.0 * math.cos(lat0), 110_574.0
    xy = [(p[0] * kx, p[1] * ky) for p in pts]
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = xy[a]
        bx, by = xy[b]
        dx, dy = bx - ax, by - ay
        L = math.hypot(dx, dy)
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            px, py = xy[i]
            d = abs((px - ax) * dy - (py - ay) * dx) / L if L > 1e-9 else math.hypot(px - ax, py - ay)
            if d > best:
                best, bi = d, i
        if best > tol_m:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]


def chain_segments(segs: list[tuple[tuple, list[tuple[float, float]]]]) -> list[tuple[tuple, list[tuple[float, float]]]]:
    """Join (attrs, points) segments into chains between junctions.

    Two segments are joined through a shared end point only when exactly two kept segments end there and both have
    the same attrs. Rings (a loop of degree-2 nodes) are emitted once, starting anywhere.
    """
    key = lambda p: (round(p[0], 7), round(p[1], 7))  # noqa: E731
    ends = defaultdict(list)  # node → [(segment index, 0 for start / 1 for end)]
    for i, (_a, pts) in enumerate(segs):
        ends[key(pts[0])].append((i, 0))
        ends[key(pts[-1])].append((i, 1))

    def through(node, i):
        """The other segment continuing a chain through `node`, or None if the node is a junction / attr change."""
        e = ends[node]
        if len(e) != 2:
            return None
        (i1, s1), (i2, s2) = e
        if i1 == i2:
            return None  # a segment closing on itself
        j, sj = (i2, s2) if i1 == i else (i1, s1)
        return (j, sj) if segs[j][0] == segs[i][0] else None

    used = [False] * len(segs)
    out = []

    def walk(i, forward):
        """Points of the chain starting with segment i (in its own direction if forward), extended past its end."""
        pts = list(segs[i][1] if forward else reversed(segs[i][1]))
        used[i] = True
        while True:
            nxt = through(key(pts[-1]), i)
            if not nxt or used[nxt[0]]:
                return pts
            j, sj = nxt
            seg = segs[j][1] if sj == 0 else list(reversed(segs[j][1]))
            pts.extend(seg[1:])
            used[j] = True
            i = j

    for i in range(len(segs)):
        if used[i]:
            continue
        # walk back to the chain's start first, so each chain is emitted whole
        start, fwd = i, True
        seen = {i}
        while True:
            node = key(segs[start][1][0] if fwd else segs[start][1][-1])
            prev = through(node, start)
            if not prev or prev[0] in seen or used[prev[0]]:
                break
            j, sj = prev
            start, fwd = j, sj == 1  # entering j at its end means j runs forward into the node
            seen.add(j)
        out.append((segs[i][0], walk(start, fwd)))
    return out


class NrnRoads(Source):
    info = SourceInfo(
        id="nrn_roads",
        title="National Road Network (NRN), GeoBase series",
        publisher="Statistics Canada (GeoBase; provincial and territorial road authorities)",
        homepage="https://open.canada.ca/data/en/dataset/3d282116-e556-400c-9306-ca1a3cada77f",
        license="Open Government Licence – Canada",
        description="Every road in Canada as a centreline: its class (freeway, expressway / highway, arterial, "
        "collector, local, resource, winter), lanes, paving, bridges and tunnels, route numbers and names; and the "
        "ferry connections. Thirteen provincial and territorial GeoPackages.",
        used_for=["Highways and roads on their real courses", "Ferries", "Bridges and tunnels", "Route numbers"],
    )

    def _zip(self, pt):
        return f"nrn_rrn_{pt}_GPKG.zip"

    def fetch(self, force=False):
        for pt in PROVINCES:
            self.download(BASE.format(pt=pt), self._zip(pt), force=force, expect_binary=True)

    def _gpkg(self, pt):
        """Extract the English GeoPackage next to the zip once (sqlite needs a real file)."""
        zp = self.raw_dir / self._zip(pt)
        with zipfile.ZipFile(zp) as z:
            name = next(n for n in z.namelist() if n.lower().endswith("_en.gpkg"))
            out = self.raw_dir / "gpkg" / name.rsplit("/", 1)[-1]
            info = z.getinfo(name)
            if not out.exists() or out.stat().st_size != info.file_size:
                out.parent.mkdir(parents=True, exist_ok=True)
                tmp = out.with_suffix(".part")
                with z.open(name) as src, open(tmp, "wb") as dst:
                    while chunk := src.read(1 << 20):
                        dst.write(chunk)
                tmp.replace(out)
            return out, name

    def process(self):
        roads, ferries = [], []
        counts = Counter()
        vintages = set()
        for pt in PROVINCES:
            path, inner = self._gpkg(pt)
            db = open_gpkg(path)
            parts = inner.rsplit("/", 1)[-1].split("_")  # NRN_PE_22_1_GPKG_en.gpkg → edition 22.1
            vintages.add(f"{parts[1]} {parts[2]}.{parts[3]}")
            seg_t = find_table(db, "ROADSEG")
            segs = []
            cols = ["ROADCLASS", "RTNUMBER1", "RTENAME1EN", "STRUNAMEEN", "STRUCTTYPE", "PAVSTATUS", "NBRLANES",
                    "ROADJURIS", "TRAFFICDIR"]
            for geom, rc, rnum, rname, sname, struct_t, pav, lanes, juris, tdir in rows(db, seg_t, cols):
                counts[f"all:{rc}"] += 1
                route, ref = route_number(rnum)
                if rc in CLASSES:
                    cls = CLASSES[rc]
                elif rc in LOCAL and route:
                    cls = "local_route"  # a numbered route on a local-class segment (common in towns)
                else:
                    continue
                attrs = (cls, route, _clean(rname) or _clean(sname), STRUCT.get(struct_t),
                         pav == "Paved" if pav in ("Paved", "Unpaved") else None,
                         lanes if isinstance(lanes, int) and lanes > 0 else None,
                         jurisdiction(pt.upper(), juris), ref if ref != route else None,
                         True if tdir in ("Same direction", "Opposite direction") else
                         False if tdir == "Both directions" else None)  # oneway: None where NRN does not know
                for ln in lines_of(geom):
                    if len(ln) >= 2:
                        segs.append((attrs, ln))
            n_seg = len(segs)
            chains = chain_segments(segs)
            for (cls, route, name, struct_t, paved, lanes, juris, ref, oneway), pts in chains:
                pts = _simplify(pts, SIMPLIFY_M)
                roads.append({"cls": cls, "route": route, "name": name, "struct": struct_t, "paved": paved,
                              "lanes": lanes, "juris": juris, "ref": ref, "oneway": oneway, "prov": pt.upper(),
                              "pts": [round(v, 5) for p in pts for v in p]})
                counts[cls] += 1
            fer_t = find_table(db, "FERRYSEG")
            n_fer = 0
            if fer_t:
                for geom, rnum, rname in rows(db, fer_t, ["RTNUMBER1", "RTENAME1EN"]):
                    for ln in lines_of(geom):
                        if len(ln) >= 2:
                            ferries.append({"route": route_number(rnum)[0], "name": _clean(rname), "prov": pt.upper(),
                                            "pts": [round(v, 5) for p in _simplify(ln, SIMPLIFY_M) for v in p]})
                            n_fer += 1
            db.close()
            print(f"    {pt.upper()}: {n_seg} kept segments → {len([r for r in roads if r['prov'] == pt.upper()])} "
                  f"chains, {n_fer} ferry lines")
        counts["ferries"] = len(ferries)
        return {
            "vintage": "NRN editions " + ", ".join(sorted(vintages)),
            "_files": [self._zip(pt) for pt in PROVINCES],
            "classes": {v: k for k, v in CLASSES.items()} | {"local_route": "Local road with a route number"},
            "roads": roads,
            "ferries": ferries,
            "counts": dict(counts),
        }
