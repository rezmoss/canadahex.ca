"""Real geography for the region zooms (geo_tiles.json + data/geo/<level>/*.json): the ocean, lakes, rivers and
borders from CanVec 1:1,000,000, cut into square map tiles at a few levels of detail.

The ocean is filled from CanVec's ocean polygons (their holes are the land: every coast, island and islet), lakes
paint over the land with their own islands as holes, rivers are lines ranked by CanVec's map selection, borders are
the real international, provincial and territorial lines. Four levels: gn for the whole-country view (1,600 km tiles; big lakes, long named rivers), g0, g1, g2. Each level
simplifies first (Douglas–Peucker on whole rings,
so neighbouring tiles share their edges), drops what is too small to see at its zoom, then cuts everything into its
tiles (core/polyclip.py). A tile with nothing in it is left out of the index: it is plain land.

Tile file data/geo/<level>/<tx>_<ty>.json: {"o": [ring…], "l": [[perm, ring…]], "i": [ring…], "r": [[rank, line…]],
"b": [[kind, line…]]}; a ring or line is x0, y0, dx1, dy1, … in integer units of 10 m (map km × 100), the first point
absolute and the rest deltas. Pieces cut at a tile edge run along it: edges with both ends on the same tile edge are
cut lines, not shore. "o" rings fill the ocean (non-zero: island holes run the other way); "l" rings fill lakes the
same way (perm 0 = intermittent); "i" rings are islands in lakes and rivers (CanVec keeps them apart from the
water), painted back as land over the lakes; river rank 0 major, 1 named, 2 other; border kind 0 international, 1 provincial or
territorial, 2 US state.
g3 adds "of": [ring…] and "oc": [line…] around the coastal cities: the sea of CanVec 1:50,000, filled like "o" but never
stroked (its polygons are cut along map-sheet lines), and its coast as lines (the polygons' edges but those cuts).
g3 also has the NHN's "f": [line…], waterfall crests (the water drops to the line's right, map y down), and "rp":
[ring…], rapids.
Index geo_tiles.json: {version, vintage, sources, rule, unit_km, levels: [{id, tile_km, min_rpx, tiles: {"tx_ty":
[bytes, hash]}}]}.
"""

from __future__ import annotations

import hashlib
import json
import math
import shutil
from collections import Counter
from pathlib import Path

from ..core.geo import MapProjection
from ..core.paths import WEB_DATA
from ..core.polyclip import clip_line_to_tiles, clip_ring_to_tiles, ring_area, simplify_line, simplify_ring
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["_world", "canvec_geo", "world.json", "nhn_city", "canvec_coast", "osm_falls"]
PRODUCES = ["geo_tiles.json"]

UNIT_KM = 0.01
DIR = "geo"
# min_rpx: the zoom (hex radius in css px) from which a level is drawn; the app uses the finest level whose min_rpx
# is reached and falls back to a coarser one while its tiles load.
LEVELS = [
    {"id": "gn", "tile_km": 1600.0, "min_rpx": 0, "tol": 1.5, "lake_km2": 60.0, "hole_km2": 20.0, "island_km2": 4.0,
     "ranks": (0,), "river_tol": 1.5, "river_min_km": 120.0},
    {"id": "g0", "tile_km": 400.0, "min_rpx": 7, "tol": 0.5, "lake_km2": 10.0, "hole_km2": 2.0, "island_km2": 0.3,
     "ranks": (0,), "river_tol": 0.5},
    {"id": "g1", "tile_km": 200.0, "min_rpx": 28, "tol": 0.1, "lake_km2": 0.4, "hole_km2": 0.1, "island_km2": 0.02,
     "ranks": (0, 1), "river_tol": 0.1},
    {"id": "g2", "tile_km": 100.0, "min_rpx": 70, "tol": 0.025, "lake_km2": 0.0, "hole_km2": 0.0, "island_km2": 0.0,
     "ranks": (0, 1, 2), "river_tol": 0.025},
]
# g3: the city zooms. g2's tiles, cut on a CUT_KM grid; inside the cities' boxes the 1:1M lakes, islands and rivers
# are replaced by the 1:50,000 ones of the National Hydro Network (nhn_city). Lakes of BIG_LAKE_KM2 and more (the
# Great Lakes, Lake Winnipeg …) and the ocean stay from g2. A tile outside every city box is not repeated: the
# browser uses g2's tile there (fallback).
G3 = {"id": "g3", "tile_km": 100.0, "min_rpx": 220, "cut_km": 2.0, "fallback": "g2"}
CUT_KM = 2.0
BIG_LAKE_KM2 = 1000.0
NHN_TOL = 0.008


def _sheet_edge(a, b):
    """Is the edge a→b (lon, lat) on an NTS map-sheet line (CanVec cuts its polygons there): both ends on the same
    quarter-degree meridian or parallel."""
    q = lambda v: abs(v * 4 - round(v * 4)) < 4e-5
    return (q(a[0]) and q(b[0]) and abs(a[0] - b[0]) < 1e-7) or (q(a[1]) and q(b[1]) and abs(a[1] - b[1]) < 1e-7)


def _coast(proj, counts):
    """The sea of CanVec 1:50,000 around the coastal cities (canvec_coast): (fills, lines), each {cell: [items]};
    fills are the Ocean polygons (filled, never stroked), lines the coast (their edges but the map-sheet cuts)."""
    from ..core.store import INTERIM
    if not (INTERIM / "canvec_coast.json").exists():
        return {}, {}, set()
    data = load_interim_payload("canvec_coast")["data"]
    fills, lines = {}, {}
    covered = set()
    for lon0, lat0, lon1, lat1 in data.get("covered", []):
        pts = [proj(lon, lat) for lon in (lon0, lon1) for lat in (lat0, lat1)]
        for i in range(math.ceil(min(p[0] for p in pts) / CUT_KM), math.floor(max(p[0] for p in pts) / CUT_KM)):
            for j in range(math.ceil(min(p[1] for p in pts) / CUT_KM), math.floor(max(p[1] for p in pts) / CUT_KM)):
                covered.add((i, j))
    lim_all = (0, 0, 10 ** 6, 10 ** 6)
    for poly in data["ocean"]:
        for flat in poly:
            ll = [(flat[i], flat[i + 1]) for i in range(0, len(flat), 2)]
            if len(ll) < 4:
                continue
            ring = [proj(lon, lat) for lon, lat in ll]
            clip_ring_to_tiles(ring[:-1] if ring[0] == ring[-1] else ring, CUT_KM, lim_all, fills, ("of", None))
            run = []
            for k in range(len(ll) - 1):
                if _sheet_edge(ll[k], ll[k + 1]):
                    if len(run) >= 2:
                        clip_line_to_tiles(simplify_line(run, NHN_TOL / 2), CUT_KM, lim_all, lines, ("oc", None))
                    run = []
                    continue
                if not run:
                    run = [ring[k]]
                run.append(ring[k + 1])
            if len(run) >= 2:
                clip_line_to_tiles(simplify_line(run, NHN_TOL / 2), CUT_KM, lim_all, lines, ("oc", None))
        counts["canvec ocean pieces"] += 1
    return fills, lines, covered


def big_keys(S, per):
    return {(i // per, j // per) for i, j in S}


def _city_level(g2_tiles, proj, W, H, rivers, counts, big_lakes=()):
    from ..core.store import INTERIM
    if g2_tiles is None or not (INTERIM / "nhn_city.json").exists():
        return None
    nhn = load_interim_payload("nhn_city")["data"]
    T = G3["tile_km"]
    per = int(T / CUT_KM)
    # the cities' cells (CUT_KM squares)
    S = set()
    for lon0, lat0, lon1, lat1 in nhn["boxes"]:
        pts = [proj(lon, lat) for lon in (lon0, lon1) for lat in (lat0, lat1)]
        x0, y0 = min(p[0] for p in pts), min(p[1] for p in pts)
        x1, y1 = max(p[0] for p in pts), max(p[1] for p in pts)
        for i in range(math.floor(x0 / CUT_KM), math.floor(x1 / CUT_KM) + 1):
            for j in range(math.floor(y0 / CUT_KM), math.floor(y1 / CUT_KM) + 1):
                S.add((i, j))
    # the sea at 1:50,000 where CanVec has it around a coastal city: those cells drop g2's ocean
    sea_fill, sea_line, covered = _coast(proj, counts)
    # only where the national map has sea too
    g2_sea = set()
    for key in big_keys(S, per):
        tx, ty = key
        lim = (tx * per, ty * per, tx * per + per, ty * per + per)
        for (kind, _extra), pts in g2_tiles.get(key, []):
            if kind == "o":
                sub = {}
                clip_ring_to_tiles(pts, CUT_KM, lim, sub, None)
                g2_sea.update(sub)
    # the cells where 1:50,000 decides: covered by a downloaded package (its sea, or none: a river) and sea on g2
    C = {c for c in covered if c in S and c in g2_sea}
    big = {(i // per, j // per) for i, j in S}
    out = {}
    # g2 outside the city cells (the ocean, borders and big lakes everywhere)
    for key in big:
        tx, ty = key
        lim = (tx * per, ty * per, tx * per + per, ty * per + per)
        items = []
        for (kind, extra), pts in g2_tiles.get(key, []):
            if kind == "o" and C:
                sub = {}
                clip_ring_to_tiles(pts, CUT_KM, lim, sub, (kind, extra))
                for c, its in sub.items():
                    if c not in C:
                        items += its
                continue
            if kind in ("o", "b") or (kind == "l" and extra & 4):
                items.append(((kind, extra), pts))
                continue
            sub = {}
            if kind in ("l", "i"):
                clip_ring_to_tiles(pts, CUT_KM, lim, sub, (kind, extra))
            else:
                clip_line_to_tiles(pts, CUT_KM, lim, sub, (kind, extra))
            for c, its in sub.items():
                if c not in S:
                    items += its
        for c in C:
            if (c[0] // per, c[1] // per) == key:
                items += sea_fill.get(c, []) + sea_line.get(c, [])
        out[key] = items
    # the NHN inside them
    def P(flat):
        return [proj(flat[i], flat[i + 1]) for i in range(0, len(flat), 2)]
    lim_all = (0, 0, math.ceil(W / CUT_KM), math.ceil(H / CUT_KM))
    rank0 = {nm for rk, _p, nm in rivers if rk == 0 and nm}
    def put(sub):
        for c, its in sub.items():
            if c in S:
                out.setdefault((c[0] // per, c[1] // per), []).extend(its)
    from ..core.geo import ring_contains

    def in_big_lake(ring):
        # a piece of a big lake (the NHN cuts the Great Lakes at its unit edges): its area centroid inside one
        a = cx = cy = 0.0
        for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1]):
            c = x0 * y1 - x1 * y0
            a += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c
        if abs(a) < 1e-9:
            return False
        cx, cy = cx / (3 * a), cy / (3 * a)
        return any(b[1] <= cx <= b[3] and b[2] <= cy <= b[4] and ring_contains(b[0], cx, cy) for b in big_lakes)

    for lk in nhn["lakes"]:
        rings = [P(r) for r in lk["rings"]]
        if not rings:
            continue
        areas = [ring_area(r) for r in rings]
        k = max(range(len(rings)), key=lambda i: abs(areas[i]))
        if in_big_lake(rings[k]):
            counts["nhn pieces of big lakes left to g2"] += 1
            continue
        for r in rings:
            q = simplify_ring(r[:-1] if r[0] == r[-1] else r, NHN_TOL)
            if len(q) >= 3:
                sub = {}
                clip_ring_to_tiles(q, CUT_KM, lim_all, sub, ("l", 1))
                put(sub)
        counts["nhn waterbodies"] += 1
    for isl in nhn["islands"]:
        for r in isl["rings"]:
            pr = P(r)
            q = simplify_ring(pr[:-1] if pr[0] == pr[-1] else pr, NHN_TOL)
            if len(q) >= 3 and ring_area(q) * ring_area(pr) >= 0:
                sub = {}
                clip_ring_to_tiles(q, CUT_KM, lim_all, sub, ("i", None))
                put(sub)
        counts["nhn islands"] += 1
    # falls (the crest, turned so the water drops to its right in map coordinates, y down) and rapids
    for fl in nhn.get("falls", []):
        pts = P(fl["pts"])  # the drop stays on the right: flipping y mirrors both the line and what "right" means
        sub = {}
        clip_line_to_tiles(simplify_line(pts, NHN_TOL / 4), CUT_KM, lim_all, sub, ("f", None))
        put(sub)
        counts["nhn falls"] += 1
    # across the border, OpenStreetMap's falls (the American and Bridal Veil Falls), unless the NHN has them already
    nhn_mid = []
    for fl in nhn.get("falls", []):
        q = P(fl["pts"])
        nhn_mid.append(q[len(q) // 2])
    try:
        osm = load_interim_payload("osm_falls")["data"]["falls"]
    except FileNotFoundError:
        osm = []
    for fl in osm:
        pts = P(fl["pts"])
        mx, my = pts[len(pts) // 2]
        if any(math.hypot(mx - a, my - b) < 0.3 for a, b in nhn_mid):
            continue
        sub = {}
        clip_line_to_tiles(simplify_line(pts, NHN_TOL / 4), CUT_KM, lim_all, sub, ("f", None))
        put(sub)
        counts["osm falls"] += 1
    for rp in nhn.get("rapids", []):
        for r in rp["rings"]:
            pr = P(r)
            q = simplify_ring(pr[:-1] if pr[0] == pr[-1] else pr, NHN_TOL / 2)
            if len(q) >= 3:
                sub = {}
                clip_ring_to_tiles(q, CUT_KM, lim_all, sub, ("rp", None))
                put(sub)
        counts["nhn rapids"] += 1
    for rv in nhn["rivers"]:
        nm = rv.get("name")
        rank = 0 if nm in rank0 else 1 if nm else 2
        sub = {}
        clip_line_to_tiles(simplify_line(P(rv["pts"]), NHN_TOL), CUT_KM, lim_all, sub, ("r", rank))
        put(sub)
        counts["nhn watercourses"] += 1
    return out


RULE = ("Coastline, islands, lakes, rivers and borders from NRCan's CanVec at 1:1,000,000, drawn on their real "
        "outline at every zoom. The closer you zoom, the more detail: small lakes, islets and named streams appear "
        "at the closer zooms.")


def _enc(q):
    out = [q[0][0], q[0][1]]
    for k in range(1, len(q)):
        out += [q[k][0] - q[k - 1][0], q[k][1] - q[k - 1][1]]
    return out


def _quant(pts, closed):
    q = [(round(x / UNIT_KM), round(y / UNIT_KM)) for x, y in pts]
    q = [p for k, p in enumerate(q) if k == 0 or p != q[k - 1]]
    if closed and len(q) > 1 and q[0] == q[-1]:
        q.pop()
    return q


def build() -> None:
    world = load_interim("_world")
    proj = MapProjection(**world["projection"])
    wdoc = json.loads((WEB_DATA / "world.json").read_text())
    W, H = wdoc["width"], wdoc["height"]
    payload = load_interim_payload("canvec_geo")
    data = payload["data"]

    def P(flat):
        return [proj(flat[i], flat[i + 1]) for i in range(0, len(flat), 2)]

    def in_world(pts):
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        return max(xs) >= 0 and min(xs) <= W and max(ys) >= 0 and min(ys) <= H

    # Project once; drop what lies wholly outside the map.
    ocean = []  # [(ring, is_hole)]
    for poly in data["ocean"]:
        rings = [P(r) for r in poly]
        areas = [ring_area(r) for r in rings]
        outer_sign = math.copysign(1, max(areas, key=abs))
        ocean += [(r, a * outer_sign < 0) for r, a in zip(rings, areas) if in_world(r)]
    lakes = []  # [(perm, outer_area, [(ring, is_hole)])]
    for lk in data["lakes"]:
        rings = [P(r) for r in lk["rings"]]
        if not rings or not in_world(rings[0]):
            continue
        areas = [ring_area(r) for r in rings]
        k = max(range(len(rings)), key=lambda i: abs(areas[i]))
        lakes.append((1 if lk["perm"] else 0, abs(areas[k]), lk["sparse"],
                      [(r, a * areas[k] < 0) for r, a in zip(rings, areas)]))
    islands = []  # islands in lakes and rivers: painted back as land over the lakes
    for isl in data.get("islands", []):
        for r in isl["rings"]:
            pr = P(r)
            if in_world(pr):
                islands.append(pr)
    rivers = [(rv["rank"], P(rv["pts"]), rv.get("name")) for rv in data["rivers"]]
    rivers = [(rk, p, nm) for rk, p, nm in rivers if in_world(p)]
    # each named river's whole length (CanVec cuts rivers into short pieces), for the country-zoom level
    named_km = {}
    for _rk, p, nm in rivers:
        if nm:
            named_km[nm] = named_km.get(nm, 0.0) + sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(p, p[1:]))
    borders = [(b["kind"], P(b["pts"])) for b in data["borders"]]
    borders = [(k, p) for k, p in borders if in_world(p)]
    print(f"    in the map: {len(ocean)} ocean rings, {len(lakes)} lakes, {len(rivers)} river lines, "
          f"{len(borders)} border lines")

    root = WEB_DATA / DIR
    if root.exists():
        shutil.rmtree(root)
    levels_out = []
    g2_tiles = None
    for lv in LEVELS + [G3]:
        T = lv["tile_km"]
        limit = (0, 0, math.ceil(W / T), math.ceil(H / T))
        tiles = {}
        counts = Counter()
        tol = lv.get("tol", 0)
        if lv is G3:
            big = [(r, min(p[0] for p in r), min(p[1] for p in r), max(p[0] for p in r), max(p[1] for p in r))
                   for _pm, area, _sp, rings in lakes if area >= BIG_LAKE_KM2 for r, hole in rings if not hole]
            tiles = _city_level(g2_tiles, proj, W, H, rivers, counts, big)
            if tiles is None:
                break
            # the writer below takes over (same tile grid as g2)

        def add_ring(kind, ring, payload_=None):
            r = simplify_ring(ring, tol)
            if len(r) >= 3:
                clip_ring_to_tiles(r, T, limit, tiles, (kind, payload_))

        for ring, hole in ([] if lv is G3 else ocean):
            if hole and abs(ring_area(ring)) < lv["island_km2"]:
                continue
            add_ring("o", ring)
            counts["ocean rings"] += 1
        for perm, area, _sparse, rings in ([] if lv is G3 else lakes):
            if area < lv["lake_km2"]:
                continue
            counts["lakes"] += 1
            for ring, hole in rings:
                if hole and abs(ring_area(ring)) < lv["hole_km2"]:
                    continue
                add_ring("l", ring, perm | (4 if area >= BIG_LAKE_KM2 else 0))
        for ring in ([] if lv is G3 else islands):
            if abs(ring_area(ring)) < lv["island_km2"]:
                continue
            add_ring("i", ring)
            counts["islands in lakes"] += 1
        for rank, pts, name in ([] if lv is G3 else rivers):
            if rank not in lv["ranks"]:
                continue
            if lv.get("river_min_km") and named_km.get(name, 0.0) < lv["river_min_km"]:
                continue  # country zoom: only the long named rivers
            counts[f"rivers {rank}"] += 1
            clip_line_to_tiles(simplify_line(pts, lv["river_tol"]), T, limit, tiles, ("r", rank))
        for kind, pts in ([] if lv is G3 else borders):
            clip_line_to_tiles(simplify_line(pts, lv["river_tol"]), T, limit, tiles, ("b", kind))

        out_dir = root / lv["id"]
        out_dir.mkdir(parents=True)
        index = {}
        total = biggest = 0
        for (tx, ty), items in sorted(tiles.items()):
            doc = {"o": [], "of": [], "oc": [], "l": [], "i": [], "rp": [], "f": [], "r": [], "b": []}
            for (kind, extra), pts in items:
                area = kind in ("o", "of", "l", "i", "rp")
                q = _quant(pts, area)
                if len(q) < (3 if area else 2):
                    continue
                doc[kind].append(_enc(q) if kind in ("o", "of", "oc", "i", "rp", "f") else [extra & 3] + _enc(q))
            if not any(doc.values()):
                continue
            text = json.dumps({k: v for k, v in doc.items() if v}, separators=(",", ":"))
            key = f"{tx}_{ty}"
            (out_dir / f"{key}.json").write_text(text)
            total += len(text)
            biggest = max(biggest, len(text))
            index[key] = [len(text), hashlib.sha256(text.encode()).hexdigest()[:10]]
        levels_out.append({"id": lv["id"], "tile_km": T, "min_rpx": lv["min_rpx"], "tiles": index,
                           **({"cut_km": lv["cut_km"], "fallback": lv["fallback"]} if lv.get("cut_km") else {})})
        print(f"    {lv['id']}: {len(index)} tiles of {T:.0f} km, {total / 1e6:.1f} MB (largest {biggest / 1e3:.0f} kB); "
              + ", ".join(f"{k} {v}" for k, v in counts.items()))
        if lv["id"] == "g2":
            g2_tiles = tiles
    write_web("geo_tiles.json", {
        "version": 1,
        "vintage": payload.get("vintage"),
        "sources": ["canvec_geo"],
        "rule": RULE,
        "unit_km": UNIT_KM,
        "dir": DIR,
        "levels": levels_out,
    })


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "geo_tiles.json"
    if not path.exists():
        return [("NOTE", "geo_tiles.json not built (optional; run: build geo_tiles)")]
    doc = json.loads(path.read_text())
    out = []
    for lv in doc.get("levels", []):
        d = Path(web_dir) / doc.get("dir", DIR) / lv["id"]
        missing = [k for k in lv["tiles"] if not (d / f"{k}.json").exists()]
        if missing:
            out.append(("FAIL", f"geo_tiles.json {lv['id']}: {len(missing)} tile files missing, e.g. {missing[:3]}"))
        sizes = [v[0] for v in lv["tiles"].values()]
        big = max(sizes) if sizes else 0
        out.append(("PASS" if big < 3_000_000 else "WARN",
                    f"geo_tiles.json {lv['id']}: {len(sizes)} tiles of {lv['tile_km']:.0f} km, {sum(sizes) / 1e6:.1f} MB, "
                    f"largest {big / 1e3:.0f} kB"))
    return out
