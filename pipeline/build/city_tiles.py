"""Real city tiles (city_tiles.json): each city as 1–20 square tiles laid on its real built-up area, each typed from
the real numbers inside it, for every city on the map (cities.json).

Which outline is a city's: the most populous 2021 population centre whose interior point lies within MATCH_KM of
one of the city's hexes (its footprint), the biggest cities first, each population centre used once.

How many tiles: 10 + 10·log10(pop / 100,000) / log10(60), between 10 and 20, for a population centre of 100,000+;
round(pop / 10,000), between 1 and 9, for a smaller one. How big: sqrt(built-up area / tiles), rounded to 2, 4 or 8 km
(the nearest in ratio), on one grid for the whole country (a tile's corner is a multiple of its size in map km), so
neighbouring cities line up.

Where: the grid squares around the population centre's real outline (Statistics Canada 2021 population centre
polygon) are scored by the share of the square that is inside the outline and on land (2020 land cover: open water
is never city: the ocean and lakes of geo_tiles, the coastline the map draws). Starting from the square with the most dwellings, the neighbouring square (sharing a side) with the
most dwellings among those at least MIN_BUILT built up is added (a square holding an airport, mostly land, first),
until the tile count is reached, so the city keeps its real shape and the tiles go where people live and work.

What each tile is (TYPE_RULES): dwellings from the ISED pseudo-household points (2021 Census occupied dwellings,
summed on a ~1 km grid), per km² of land in the tile, and the share of the tile that land cover calls built-up.
Each tile also carries a 16 × 16 land mask (from the same land cover samples and the outline's water), so the art
never stands a building in a lake.

city_tiles.json: {version, rule, types: [{id, name, rule}], sources, cities: {cma_id: {name, pc, pc_name, pop,
built_km2, tile_km, tiles: [{x, y (tile centre, map km), t (type id), dw (dwellings), land (share of the square),
built (share inside the outline), urban (built-up land-cover share), den (dwellings per km² of land), rot (the
real street grid's direction in degrees, -45..45, from the National Road Network roads in the tile), mask (64 hex
digits: 16 rows × 16 cells, 1 = land), port?, airport? (and ap_xy, its real position)}]}}}.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

from ..core.geo import LambertConformal, MapProjection, geojson_rings, ring_contains
from ..core.paths import RAW, WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["_world", "statcan_boundaries", "statcan_popctr", "ised_broadband", "landcover", "cities.json",
            "infrastructure.json", "road_tiles.json", "geo_tiles.json"]
PRODUCES = ["city_tiles.json"]

MATCH_KM = 20.0
NAME_MATCH_KM = 45.0  # how far a population centre with the city's own name may lie from its hexes


def _name_keys(name: str) -> set[str]:
    """Comparable forms of a place name and of each part of a joined one ("Welland - Pelham" → welland, pelham)."""
    import unicodedata
    out = set()
    for part in [name] + name.split(" - "):
        k = unicodedata.normalize("NFKD", part).encode("ascii", "ignore").decode().lower()
        k = "".join(ch for ch in k if ch.isalnum())
        if k:
            out.add(k)
    return out
SIZES = (2.0, 4.0, 8.0)
SAMPLES = 16  # per side of a tile, for the scores and the land mask
MIN_BUILT = 0.2
TYPES = [
    {"id": "downtown", "name": "Downtown", "rule": "The tile with the most dwellings per km² of land."},
    {"id": "airport", "name": "Airport",
     "rule": "A ranked airport (Statistics Canada passenger traffic) inside, on a tile that is at least half land."},
    {"id": "port", "name": "Port", "rule": "A Canada Port Authority inside."},
    {"id": "dense", "name": "Apartments", "rule": "At least 1,500 dwellings per km² of land."},
    {"id": "residential", "name": "Residential", "rule": "700 to 1,500 dwellings per km² of land."},
    {"id": "suburban", "name": "Suburbs", "rule": "200 to 700 dwellings per km² of land."},
    {"id": "industrial", "name": "Industry and commerce",
     "rule": "Under 200 dwellings per km², but at least 45% built up (land cover): factories, warehouses, malls, "
             "rail yards."},
    {"id": "open", "name": "Parks and open land", "rule": "Under 200 dwellings per km² and mostly not built up."},
]
RULE = ("A city is 1 to 20 square tiles of 2, 4 or 8 km laid on its real built-up area (Statistics Canada 2021 "
        "population centre): 10 for 100,000 people up to 20 for the largest, about one per 10,000 people below that "
        "(a smaller size when the built-up area is too spread out for the count). "
        "Each tile's type comes from the real numbers inside it: 2021 dwellings (ISED pseudo-households), the "
        "built-up share of the 2020 land cover, and the airports and ports there. The buildings, lots and small "
        "streets drawn inside a tile are art that follows those numbers, not real buildings.")


def tile_count(pop: float) -> int:
    if pop >= 100_000:
        return max(10, min(20, round(10 + 10 * math.log10(pop / 100_000) / math.log10(60))))
    return max(1, min(9, round(pop / 10_000)))


def tile_size(built_km2: float, n: int) -> float:
    v = math.sqrt(built_km2 / n)
    return min(SIZES, key=lambda s: abs(math.log(v / s)))


def street_bearing(segs) -> float | None:
    """The dominant direction of a street grid (degrees, -45..45, map axes), from [(x0, y0, x1, y1)] segments: a
    length-weighted histogram of bearings modulo 90°, smoothed over ±2°; None when there is too little street."""
    hist = [0.0] * 90
    items = []
    total = 0.0
    for x0, y0, x1, y1 in segs:
        L = math.hypot(x1 - x0, y1 - y0)
        if L <= 0:
            continue
        a = math.degrees(math.atan2(y1 - y0, x1 - x0)) % 90
        hist[int(a) % 90] += L
        items.append((a, L))
        total += L
    if total < 3.0:
        return None
    sm = [sum(hist[(k + d) % 90] for d in range(-2, 3)) for k in range(90)]
    peak = max(range(90), key=lambda k: sm[k]) + 0.5
    # refine: the length-weighted mean of the bearings within 4° of the peak (on the 90° circle)
    num = den = 0.0
    for a, L in items:
        d = (a - peak + 45) % 90 - 45
        if abs(d) <= 4:
            num += d * L
            den += L
    a = (peak + num / den) % 90 if den else peak
    return round(a if a <= 45 else a - 90, 1)


def _road_segments(x0, y0, x1, y1):
    """Regional road segments (static/data/rt, map km) inside a box."""
    idx = json.loads((WEB_DATA / "road_tiles.json").read_text())
    u = idx["unit_km"]
    out = []
    for key, b in idx["tiles"].items():
        if b[2] < x0 or b[0] > x1 or b[3] < y0 or b[1] > y1:
            continue
        for ln in json.loads((WEB_DATA / idx["dir"] / f"{key}.json").read_text())["lines"]:
            x, y = ln[1], ln[2]
            for k in range(3, len(ln) - 1, 2):
                nx, ny = x + ln[k], y + ln[k + 1]
                mx, my = (x + nx) / 2 * u, (y + ny) / 2 * u
                if x0 <= mx <= x1 and y0 <= my <= y1:
                    out.append((x * u, y * u, nx * u, ny * u))
                x, y = nx, ny
    return out


def build() -> None:
    world = load_interim("_world")
    proj = MapProjection(**world["projection"])
    lcc = LambertConformal()
    pops = load_interim_payload("statcan_popctr")["data"]["centres"]
    lc = load_interim_payload("landcover")["data"]
    legend = lc["legend"]
    ised = load_interim_payload("ised_broadband")["data"]
    step = ised["cell_deg"]
    cdoc = json.loads((WEB_DATA / "cities.json").read_text())
    cities = {c["id"]: c for c in (cdoc["cities"] if isinstance(cdoc, dict) else cdoc)}
    infra = json.loads((WEB_DATA / "infrastructure.json").read_text())

    # population centre outlines, projected
    shapes = {}
    for f in sorted((RAW / "statcan_boundaries").glob("pc_p*.geojson")):
        for feat in json.loads(f.read_text())["features"]:
            pid = feat["properties"]["PCUID"]
            if pid in pops:
                shapes[pid] = (feat["properties"]["PCNAME"],
                               [[proj(lon, lat) for lon, lat in r] for r in geojson_rings(feat["geometry"])])
    centres = {c["id"]: proj(c["ilon"], c["ilat"]) for c in load_interim_payload("statcan_boundaries")["data"]["centres"]}
    # each city's population centre
    g = world["grid"]
    R, cols = g["radius"], g["cols"]
    hx = lambda i: (math.sqrt(3) * R * ((i % cols) + 0.5 * ((i // cols) & 1)), 1.5 * R * (i // cols))
    used, match = set(), {}
    for cid, c in sorted(cities.items(), key=lambda kv: -(kv[1].get("population") or 0)):
        pts = [hx(i) for i in (c.get("footprint") or [c.get("cell")]) if i is not None] + [(c["x"], c["y"])]
        names = _name_keys(c.get("name", ""))
        best = named = None
        for pid, (x, y) in centres.items():
            if pid in used or pid not in shapes:
                continue
            d = min(math.hypot(x - a, y - b) for a, b in pts)
            # the population centre bearing the city's name, if one is near (the hexes are 25 km: a bigger neighbour
            # within reach is not the city: Bowmanville is not Cobourg)
            if d <= NAME_MATCH_KM and names & _name_keys(shapes[pid][0]):
                if named is None or pops[pid]["pop"] > pops[named]["pop"]:
                    named = pid
            if d <= MATCH_KM:
                if best is None or pops[pid]["pop"] > pops[best]["pop"]:
                    best = pid
        best = named or best
        if best:
            used.add(best)
            match[cid] = best

    def inside(rings, x, y):
        k = 0
        for r in rings:
            if ring_contains(r, x, y):
                k += 1
        return k % 2 == 1

    # Water from the map's own real geography (geo_tiles' finest level: the ocean and lakes cut into 100 km tiles), so a
    # tile's land mask follows the coastline the map draws. Each tile's ring edges are bucketed by 1 km bands.
    gidx = json.loads((WEB_DATA / "geo_tiles.json").read_text())
    g2 = gidx["levels"][-1]
    gu, GT = gidx["unit_km"], g2["tile_km"]
    gcache = {}

    def gtile(tx, ty):
        key = f"{tx}_{ty}"
        if key in gcache:
            return gcache[key]
        val = None
        if key in g2["tiles"]:
            d = json.loads((WEB_DATA / gidx["dir"] / g2["id"] / f"{key}.json").read_text())
            val = {}
            # the finest level's sea: "o", and around the coastal cities the 1:50,000 sea "of" (geo_tiles)
            for kind, rings in (("o", d.get("o", []) + d.get("of", [])), ("l", [r[1:] for r in d.get("l", [])]), ("i", d.get("i", []))):
                bands = {}
                for a in rings:
                    x, y = a[0], a[1]
                    pts = [(x * gu, y * gu)]
                    for i in range(2, len(a) - 1, 2):
                        x += a[i]
                        y += a[i + 1]
                        pts.append((x * gu, y * gu))
                    for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]):
                        if y0 == y1:
                            continue
                        for b in range(math.floor(min(y0, y1)), math.floor(max(y0, y1)) + 1):
                            bands.setdefault(b, []).append((x0, y0, x1, y1))
                val[kind] = bands
        gcache[key] = val
        return val

    def is_water(x, y):
        t = gtile(math.floor(x / GT), math.floor(y / GT))
        if not t:
            return False

        def within(kind):
            inside_ = False
            for x0, y0, x1, y1 in t[kind].get(math.floor(y), ()):
                if (y0 > y) != (y1 > y) and x < x0 + (y - y0) * (x1 - x0) / (y1 - y0):
                    inside_ = not inside_
            return inside_
        # the sea, or a lake unless on one of its islands (CanVec keeps islands in lakes and rivers apart)
        return within("o") or (within("l") and not within("i"))

    def land_class(x, y):
        lon, lat = proj.inverse(x, y)
        X, Y = lcc(lon, lat)
        c = int(round((X - lc["x0"]) / lc["dx"]))
        r = int(round((Y - lc["y0"]) / lc["dy"]))
        if 0 <= r < len(lc["rows"]) and 0 <= c < lc["cols"]:
            return legend.get(lc["rows"][r][c], 0)
        return 0

    # dwellings per grid square, for each tile size (one pass over the ISED grid)
    dw_by_size = {T: {} for T in SIZES}
    for key, v in ised["grid"].items():
        _pr, gi, gj = key.split(",")
        x, y = proj((int(gi) + 0.5) * step - 180, (int(gj) + 0.5) * step - 90)
        for T, d in dw_by_size.items():
            cell = (math.floor(x / T), math.floor(y / T))
            d[cell] = d.get(cell, 0.0) + v[0]

    # every other population centre (1,000+ people: the towns) gets its tiles too, keyed "pc<id>"
    for pid in sorted(pops, key=lambda k: -pops[k]["pop"]):
        if pid not in used and pid in shapes and pops[pid]["pop"] >= 1000:
            match[f"pc{pid}"] = pid
    out = {}
    for cma, pid in match.items():
        name, rings = shapes[pid]
        pc = pops[pid]
        pop, built_km2 = pc["pop"], pc["land_km2"]
        n = tile_count(pop)
        def lay(T):
            xs = [p[0] for r in rings for p in r]
            ys = [p[1] for r in rings for p in r]
            bboxes = [(min(p[0] for p in r), min(p[1] for p in r), max(p[0] for p in r), max(p[1] for p in r)) for r in rings]
            i0, i1 = math.floor(min(xs) / T), math.floor(max(xs) / T)
            j0, j1 = math.floor(min(ys) / T), math.floor(max(ys) / T)
            dw = dw_by_size[T]
            # score every square: inside the outline and on land
            cells = {}
            for i in range(i0, i1 + 1):
                for j in range(j0, j1 + 1):
                    land = built = urban = 0
                    mask, bmask = [], []
                    for sj in range(SAMPLES):
                        row = brow = 0
                        for si in range(SAMPLES):
                            x = (i + (si + 0.5) / SAMPLES) * T
                            y = (j + (sj + 0.5) / SAMPLES) * T
                            code = land_class(x, y)
                            near = [r for r, b in zip(rings, bboxes) if b[0] <= x <= b[2] and b[1] <= y <= b[3]]
                            ins = bool(near) and inside(near, x, y)
                            on_land = not is_water(x, y)
                            land += on_land
                            built += on_land and ins
                            urban += code == 23
                            row = (row << 1) | (1 if on_land else 0)
                            brow = (brow << 1) | (1 if on_land and (ins or code == 23) else 0)
                        mask.append(f"{row:04x}")
                        bmask.append(f"{brow:04x}")
                    s2 = SAMPLES * SAMPLES
                    cells[(i, j)] = {"land": land / s2, "built": built / s2, "urban": urban / s2, "mask": "".join(mask), "bmask": "".join(bmask),
                                     "dw": dw.get((i, j), 0.0)}
            # airports in each square (a square holding one, mostly land, is taken before the dwellings ranking)
            for c, d in cells.items():
                d["ap"] = any(c == (math.floor(a["x"] / T), math.floor(a["y"] / T)) for a in infra["airports"]) and d["land"] >= 0.5
            # grow from the square with the most dwellings
            seed = max(cells, key=lambda c: (cells[c]["dw"], cells[c]["built"]))
            chosen = [seed]
            while len(chosen) < n:
                cand = {(a + da, b + db) for a, b in chosen for da, db in ((1, 0), (-1, 0), (0, 1), (0, -1))}
                cand = [c for c in cand if c in cells and c not in chosen and cells[c]["built"] >= MIN_BUILT]
                if not cand:
                    break
                chosen.append(max(cand, key=lambda c: (cells[c]["ap"], cells[c]["dw"], cells[c]["built"])))
            return cells, chosen

        # the rule's size first; when the built-up area runs out before the count, the next smaller size (a spread-out
        # city such as Ottawa gets its tiles at 4 km instead of too few at 8 km); else the fullest result
        T0 = tile_size(built_km2, n)
        best = None
        for T in [t for t in SIZES if t <= T0][::-1]:
            cells, chosen = lay(T)
            if best is None or len(chosen) > len(best[2]):
                best = (T, cells, chosen)
            if len(chosen) >= n:
                break
        T, cells, chosen = best
        tiles = []
        for c in chosen:
            d = cells[c]
            land_km2 = max(d["land"] * T * T, 0.01)
            tiles.append({"x": round((c[0] + 0.5) * T, 2), "y": round((c[1] + 0.5) * T, 2), "dw": round(d["dw"]),
                          "land": round(d["land"], 3), "built": round(d["built"], 3), "urban": round(d["urban"], 3),
                          "den": round(d["dw"] / land_km2), "mask": d["mask"], "bmask": d["bmask"], "_c": c})
        # street direction per tile (the city's own when a tile has too few streets)
        segs = _road_segments(min(t["x"] for t in tiles) - T, min(t["y"] for t in tiles) - T,
                              max(t["x"] for t in tiles) + T, max(t["y"] for t in tiles) + T)
        city_rot = street_bearing(segs) or 0.0
        for t in tiles:
            mine = [g for g in segs if abs((g[0] + g[2]) / 2 - t["x"]) <= T / 2 and abs((g[1] + g[3]) / 2 - t["y"]) <= T / 2]
            rot = street_bearing(mine)
            t["rot"] = city_rot if rot is None else rot

        # types
        def holds(t, x, y):
            return abs(x - t["x"]) <= T / 2 and abs(y - t["y"]) <= T / 2
        top = max(tiles, key=lambda t: t["den"])
        for t in tiles:
            ap = [a for a in infra["airports"] if holds(t, a["x"], a["y"])]
            pt = [p for p in infra["ports"] if p.get("authority") and holds(t, p["x"], p["y"])]
            if ap:
                t["airport"] = ap[0]["id"]
                t["ap_xy"] = [round(ap[0]["x"], 2), round(ap[0]["y"], 2)]
            if pt:
                t["port"] = pt[0]["id"]
            if t is top and len(tiles) > 1:
                t["t"] = "downtown"
            elif ap and t["land"] >= 0.5:
                t["t"] = "airport"
            elif pt:
                t["t"] = "port"
            elif t["den"] >= 1500:
                t["t"] = "dense"
            elif t["den"] >= 700:
                t["t"] = "residential"
            elif t["den"] >= 200:
                t["t"] = "suburban"
            elif t is top:
                t["t"] = "suburban"  # a town's main tile is never empty land
            elif t["urban"] / max(t["land"], 0.01) >= 0.45:
                t["t"] = "industrial"
            else:
                t["t"] = "open"
            del t["_c"]
        city = cities.get(cma, {})
        out[cma] = {"name": city.get("name", name), "pc": pid, "pc_name": name, "pop": pop, "built_km2": built_km2,
                    "tile_km": T, "tiles": tiles}
        kinds = {}
        for t in tiles:
            kinds[t["t"]] = kinds.get(t["t"], 0) + 1
        if not cma.startswith("pc"):
            print(f"    {name}: pop {pop:,}, built-up {built_km2:,.0f} km² → {len(tiles)}/{n} tiles of {T:g} km; "
                  + ", ".join(f"{k} {v}" for k, v in kinds.items()))
    print(f"    {sum(1 for k in out if not k.startswith('pc'))} cities and {sum(1 for k in out if k.startswith('pc'))} towns "
          f"(population centres of 1,000+), {sum(len(c['tiles']) for c in out.values())} tiles")
    write_web("city_tiles.json", {
        "version": 1,
        "rule": RULE,
        "types": TYPES,
        "sources": ["statcan_boundaries", "statcan_popctr", "ised_broadband", "landcover", "statcan_airports",
                    "canada_ports"],
        "cities": out,
    })


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "city_tiles.json"
    if not path.exists():
        return [("NOTE", "city_tiles.json not built (optional; run: build city_tiles)")]
    doc = json.loads(path.read_text())
    out = []
    towns = short = broken = 0
    for cid, c in doc["cities"].items():
        want = tile_count(c["pop"])
        n = len(c["tiles"])
        cells = {(round(t["x"] / c["tile_km"] - 0.5), round(t["y"] / c["tile_km"] - 0.5)) for t in c["tiles"]}
        joined = all(any((a + da, b + db) in cells for da, db in ((1, 0), (-1, 0), (0, 1), (0, -1))) for a, b in cells) \
            if len(cells) > 1 else True
        status = "PASS" if n == want and joined and len(cells) == n else "WARN"
        if cid.startswith("pc"):  # the towns: one summary line
            towns += 1
            short += n < want
            broken += not joined
            continue
        out.append((status, f"city_tiles.json {c['name']}: {n}/{want} tiles of {c['tile_km']:g} km, "
                            f"{'connected' if joined else 'NOT connected'}"))
    if towns:
        out.append(("PASS" if not broken else "WARN", f"city_tiles.json: {towns} towns with tiles; {short} with fewer "
                    f"tiles than the rule (their built-up area runs out), {broken} not connected"))
    return out
