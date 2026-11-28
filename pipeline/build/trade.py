"""Trade routes: the largest domestic freight flows between Canadian Freight Analysis Framework zones, drawn as
caravan routes between cities.

The CFAF (`statcan_freight` interim, table 23-10-0142) estimates freight between 25 Canadian zones: 12 census
metropolitan areas, the rest of each province that holds one of them, the other provinces and the territories (plus
the United States and Mexico, and other countries). Here:

* Only domestic flows between two different zones count toward a route; both directions are summed.
* A metro and the rest of its own province are never a route: the rest-of-province zone surrounds the metro, so an
  arc between the metro and one city of the rest of the province would misplace that freight.
* A route needs its two zones' anchors at least MIN_KM apart, so neighbouring metros do not crowd the map.
* The TOP_N largest by value (current Canadian dollars) are kept.

Each zone is anchored on its biggest city's banner cell (cities.json; a rest-of-province zone uses its province's
biggest city outside the CFAF metros, e.g. Ottawa for the rest of Ontario), or with no city, the land cell nearest the
middle of the zone's cells. Each route has a `path` of neighbouring cells (along infrastructure.json road links when
that file exists, else overland): the CFAF says where freight starts and ends, not which way it went, so the path is
a drawing aid, not data.
"""

from __future__ import annotations

import heapq
import json
import math
from collections import defaultdict
from pathlib import Path

from ..core.hexgrid import HexGrid
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["_world", "statcan_freight", "cities.json"]
PRODUCES = ["trade.json"]

TOP_N = 40
MIN_KM = 200
PARTNERS = 5
FOREIGN = {"usmx", "intl"}
MODE_NAMES = {"truck": "Truck (for-hire)", "rail": "Rail", "air": "Air"}
# Path costs per hex step: freeway, major highway, rail-only, cross-country land, water.
STEP_COST = {"interstate": 1.0, "freeway": 1.0, "major": 1.4, "rail": 1.8, "land": 4.0, "water": 10.0}

RULE = (f"The {TOP_N} largest domestic freight flows by value between zones of the Canadian Freight Analysis "
        "Framework (12 census metropolitan areas, the rest of their provinces, the other provinces and the "
        "territories), both directions summed, between zones whose anchor cities are at least {min_km} km apart. "
        "A metro and the rest of its own province are never paired (that zone surrounds the metro). Values are "
        "Statistics Canada model estimates for {year} in million current Canadian dollars and thousand tonnes, by "
        "air, rail and for-hire truck only: marine, pipeline and own-account trucking are not covered, and "
        "suppressed cells are left out, so values are lower bounds.")
PATH_NOTE = ("The CFAF gives a shipment's start and end zones, not its route: any line drawn between the two anchor "
             "cities is a drawing aid, not the way the goods travel.")


# ------------------------------------------------------------------ zones


def build_zones(cf: dict, world: dict, cities: list[dict]) -> dict:
    """Domestic zones keyed by id, with members, cities and anchor."""
    grid = HexGrid(**world["grid"])
    abbr_of = {s["fips"]: s["abbr"] for s in world["states"]} if isinstance(world["states"][0], dict) else None
    if abbr_of is None:
        abbr_of = {s["fips"]: s["abbr"] for s in json.loads((WEB_DATA / "world.json").read_text())["states"]}
    state_fips = world["states"] if not isinstance(world["states"][0], dict) else [s["fips"] for s in world["states"]]
    geoids = world["counties"]
    zones = {}
    for zid, z in cf["zones"].items():
        if z["kind"] == "foreign":
            continue
        zones[zid] = {"id": zid, "name": z["label"] if z["kind"] == "metro" else z["name"], "short": z["name"],
                      "kind": z["kind"], "states": [z["state"]], "cma": z["cma"], "cities": [], "_counties": set()}
    metro_cma = {z["cma"]: zid for zid, z in zones.items() if z["kind"] == "metro"}
    by_state = {}
    for zid, z in zones.items():
        if z["kind"] != "metro":
            by_state[z["states"][0]] = zid
    # Cities (population order): a CFAF metro's own city, else the zone of its (first) province.
    metro_counties = defaultdict(set)
    for c in cities:
        if c["id"] in metro_cma:
            zones[metro_cma[c["id"]]]["cities"].append(c["id"])
            for g in c.get("counties") or []:
                metro_counties[c["states"][0]].add(g)
                zones[metro_cma[c["id"]]]["_counties"].add(g)
        elif c["states"] and c["states"][0] in by_state:
            zones[by_state[c["states"][0]]]["cities"].append(c["id"])
    for g in geoids:
        st = abbr_of.get(g[:2])
        if st in by_state and g not in metro_counties[st]:
            zones[by_state[st]]["_counties"].add(g)

    by_id = {c["id"]: c for c in cities}
    owner, county = world["owner"], world["county"]
    cells_of = defaultdict(list)
    county_zone = {g: zid for zid, z in zones.items() for g in z["_counties"]}
    for i, ci in enumerate(county):
        if ci >= 0 and owner[i] >= 0 and geoids[ci] in county_zone:
            cells_of[county_zone[geoids[ci]]].append(i)
    for zid, z in zones.items():
        if z["cities"]:
            c = by_id[z["cities"][0]]
            z["anchor"] = {"cell": c["cell"], "x": c["x"], "y": c["y"], "city": c["id"]}
        else:
            cells = cells_of.get(zid) or []
            if not cells and z["kind"] == "state":  # no division hexes: any land cell of the province
                k = next((k for k, f in enumerate(state_fips) if abbr_of.get(f) == z["states"][0]), None)
                cells = [i for i, o in enumerate(owner) if o == k]
            if cells:
                pts = [grid.center(*grid.col_row(i)) for i in cells]
                mx, my = sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)
                cell = min(cells, key=lambda i: math.dist(grid.center(*grid.col_row(i)), (mx, my)))
                x, y = grid.center(*grid.col_row(cell))
                z["anchor"] = {"cell": cell, "x": round(x, 1), "y": round(y, 1), "city": None}
            else:
                z["anchor"] = None
        z["counties"] = len(z.pop("_counties"))
    return zones


# ------------------------------------------------------------------ paths


def road_graph(infra: dict | None) -> dict:
    cost = {}
    if not infra:
        return cost
    classes = [c["id"] for c in infra.get("road_classes", [])]
    for a, b, *_ in infra.get("rail", []):
        cost[(a, b)] = STEP_COST["rail"]
    for a, b, cls, *_ in infra.get("roads", []):
        cost[(a, b)] = min(cost.get((a, b), 99), STEP_COST.get(classes[cls] if cls < len(classes) else "major", 1.4))
    return cost


def shortest_path(grid: HexGrid, owner: list, links: dict, src: int, dst: int) -> list[int]:
    """Cheapest chain of neighbouring cells from src to dst (Dijkstra with an A* bound)."""
    def h(c):
        x0, y0 = grid.center(*grid.col_row(c))
        x1, y1 = grid.center(*grid.col_row(dst))
        return math.hypot(x1 - x0, y1 - y0) / (math.sqrt(3) * grid.radius) * STEP_COST["interstate"]

    best = {src: 0.0}
    prev = {}
    heap = [(h(src), 0.0, src)]
    while heap:
        _, d, c = heapq.heappop(heap)
        if c == dst:
            break
        if d > best.get(c, math.inf):
            continue
        for n in grid.neighbours(c):
            key = (c, n) if c < n else (n, c)
            step = links.get(key)
            if step is None:
                step = STEP_COST["land"] if owner[n] >= 0 else STEP_COST["water"]
            nd = d + step
            if nd < best.get(n, math.inf):
                best[n] = nd
                prev[n] = c
                heapq.heappush(heap, (nd + h(n), nd, n))
    if dst not in best:
        return [src, dst] if src == dst else []
    path = [dst]
    while path[-1] != src:
        path.append(prev[path[-1]])
    return path[::-1]


# ------------------------------------------------------------------ build


def build() -> None:
    world = load_interim("_world")
    grid, owner = HexGrid(**world["grid"]), world["owner"]
    payload = load_interim_payload("statcan_freight")
    cf = payload["data"]
    cities = json.loads((WEB_DATA / "cities.json").read_text())
    ipath = WEB_DATA / "infrastructure.json"
    infra = json.loads(ipath.read_text()) if ipath.exists() else None

    zones = build_zones(cf, world, cities)
    mode_ids = [m["id"] for m in cf["modes"]]

    route = defaultdict(lambda: {"modes": defaultdict(lambda: [0.0, 0.0, 0.0]), "com": defaultdict(float)})
    partner = defaultdict(lambda: defaultdict(lambda: defaultdict(float)))  # zone → other → mode → value
    tot = defaultdict(lambda: defaultdict(float))
    nat = defaultdict(float)
    for p in cf["pairs"]:
        a, b = p["a"], p["b"]
        v = sum(x[0] for x in p["modes"].values())
        if a in FOREIGN and b in FOREIGN:
            continue
        if b in FOREIGN:
            tot[a]["export"] += v
            nat["export"] += v
            continue
        if a in FOREIGN:
            tot[b]["import"] += v
            nat["import"] += v
            continue
        nat["domestic"] += v
        if a == b:
            tot[a]["within"] += v
            continue
        for m, x in p["modes"].items():
            partner[a][b][m] += x[0]
            partner[b][a][m] += x[0]
        key = (a, b) if a < b else (b, a)
        r = route[key]
        for m, x in p["modes"].items():
            for i in range(3):
                r["modes"][m][i] += x[i]
        for code, cv in p["commodities"]:
            r["com"][code] += cv

    cands = []
    for (a, b), r in route.items():
        za, zb = zones[a], zones[b]
        if not za["anchor"] or not zb["anchor"]:
            continue
        kinds = {za["kind"], zb["kind"]}
        if kinds == {"metro", "rest_of_state"} and za["states"] == zb["states"]:
            continue  # a metro and the rest of its own province
        dist = math.dist((za["anchor"]["x"], za["anchor"]["y"]), (zb["anchor"]["x"], zb["anchor"]["y"]))
        if dist < MIN_KM:
            continue
        value = sum(v[0] for v in r["modes"].values())
        if value > 0:
            cands.append((value, dist, a, b, r))
    cands.sort(key=lambda t: (-t[0], t[2], t[3]))

    links = road_graph(infra)
    routes, used_codes = [], set()
    for rank, (value, dist, a, b, r) in enumerate(cands[:TOP_N], 1):
        modes = r["modes"]
        shares = {m: round(modes[m][0] / value, 4) if m in modes else 0.0 for m in mode_ids}
        top_mode = max(mode_ids, key=lambda m: shares[m])
        top_c = max(r["com"].items(), key=lambda kv: kv[1])[0] if r["com"] else None
        if top_c:
            used_codes.add(top_c)
        routes.append({
            "a": a, "b": b, "rank": rank,
            "value_musd": round(value / 1e6, 1),
            "tons_k": round(sum(v[1] for v in modes.values()) / 1e6, 1),  # kg → thousand tonnes
            "tkm_m": round(sum(v[2] for v in modes.values()) / 1e6, 1),
            "modes": shares, "top_mode": top_mode, "top_commodity": top_c,
            "dist_km": round(dist),
            "path": shortest_path(grid, owner, links, zones[a]["anchor"]["cell"], zones[b]["anchor"]["cell"]),
        })

    for zid, z in zones.items():
        ps = [[o, round(sum(ms.values()) / 1e6, 1), max(ms, key=ms.get)] for o, ms in partner[zid].items()
              if sum(ms.values()) > 0]
        ps.sort(key=lambda p: (-p[1], p[0]))
        z["partners"] = ps[:PARTNERS]
        t = tot[zid]
        z["totals_musd"] = {
            "within": round(t["within"] / 1e6, 1),
            "other_zones": round(sum(sum(ms.values()) for ms in partner[zid].values()) / 1e6, 1),
            "import": round(t["import"] / 1e6, 1), "export": round(t["export"] / 1e6, 1),
        }

    year = cf["year"]
    doc = {
        "version": 1,
        "vintage": payload["vintage"],
        "year": year,
        "sources": ["statcan_freight"],
        "rule": RULE.format(min_km=MIN_KM, year=year),
        "path_note": PATH_NOTE,
        "units": {"value_musd": "million current Canadian dollars", "tons_k": "thousand tonnes",
                  "tkm_m": "million tonne-kilometres"},
        "modes": [{"id": m, "name": MODE_NAMES.get(m, m)} for m in mode_ids],
        "commodities": {k: v for k, v in cf["commodities"].items() if k in used_codes},
        "commodity_groups": cf["commodities"],
        "national_musd": {k: round(nat[k] / 1e6, 1) for k in ("domestic", "import", "export")},
        "coverage": {"suppressed_value_cells": cf["suppressed_value_cells"],
                     "published_value_cells": cf["published_value_cells"],
                     "not_covered": ["marine", "pipeline", "own-account (private) trucking"]},
        "zones": sorted(zones.values(), key=lambda z: z["id"]),
        "routes": routes,
    }
    write_web("trade.json", doc)
    if routes:
        r0 = routes[0]
        print(f"    {len(zones)} zones, {len(cands)} pairs ≥ {MIN_KM} km, {len(routes)} routes; "
              f"top: {zones[r0['a']]['short']} – {zones[r0['b']]['short']} ${r0['value_musd'] / 1e3:.1f}B")
    else:
        print("    no routes")


# ------------------------------------------------------------------ check


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "trade.json"
    if not path.exists():
        return [("NOTE", "trade.json not built (optional; run: python -m pipeline build trade)")]
    out = []
    doc = json.loads(path.read_text())
    for k in ("version", "vintage", "year", "sources", "rule", "modes", "commodities", "zones", "routes"):
        if k not in doc:
            out.append(("FAIL", f"trade.json lacks '{k}'"))
    if out:
        return out
    wpath = Path(web_dir) / "world.json"
    world = json.loads(wpath.read_text()) if wpath.exists() else None
    grid = HexGrid(world["grid"]["radius"], world["grid"]["cols"], world["grid"]["rows"]) if world else None
    owner = (world or {}).get("owner") or []
    cpath = Path(web_dir) / "cities.json"
    city_ids = {c["id"] for c in json.loads(cpath.read_text())} if cpath.exists() else None

    zones, probs = {}, []
    for z in doc["zones"]:
        zones[z.get("id")] = z
        if z.get("kind") not in ("metro", "rest_of_state", "state"):
            probs.append(f"zone {z.get('id')} kind {z.get('kind')!r}")
        a = z.get("anchor")
        if a is not None and grid is not None:
            c = a.get("cell")
            if not isinstance(c, int) or not 0 <= c < grid.size or (owner and owner[c] < 0):
                probs.append(f"zone {z.get('id')} anchor cell {c!r} is not Canadian land")
        if city_ids is not None and any(c not in city_ids for c in z.get("cities") or []):
            probs.append(f"zone {z.get('id')} lists unknown cities")
    out.append(("FAIL", f"trade.json zones: {probs[:3]}") if probs else
               ("PASS", f"trade.json zones: {len(zones)} zones, {sum(1 for z in zones.values() if z['anchor'])} anchored"))

    mode_ids = {m["id"] for m in doc["modes"]}
    probs, ranks, pairs = [], [], set()
    for r in doc["routes"]:
        a, b = zones.get(r.get("a")), zones.get(r.get("b"))
        if a is None or b is None:
            probs.append(f"route {r.get('rank')}: unknown zone")
            continue
        pairs.add(tuple(sorted((r["a"], r["b"]))))
        ranks.append(r.get("rank"))
        if not isinstance(r.get("value_musd"), (int, float)) or r["value_musd"] <= 0:
            probs.append(f"route {r['rank']}: value must be positive")
        if r.get("top_mode") not in mode_ids or set(r.get("modes", {})) - mode_ids:
            probs.append(f"route {r['rank']}: unknown mode")
        shares = list(r.get("modes", {}).values())
        if shares and abs(sum(shares) - 1) > 0.01:
            probs.append(f"route {r['rank']}: mode shares sum to {sum(shares):.3f}")
        if r.get("top_commodity") is not None and r["top_commodity"] not in doc["commodities"]:
            probs.append(f"route {r['rank']}: commodity {r['top_commodity']} not named")
        p = r.get("path")
        if p is not None and grid is not None:
            if not p or p[0] != a["anchor"]["cell"] or p[-1] != b["anchor"]["cell"]:
                probs.append(f"route {r['rank']}: path does not join the anchors")
            elif any(v not in grid.neighbours(u) for u, v in zip(p, p[1:])):
                probs.append(f"route {r['rank']}: path steps are not neighbours")
    if ranks != list(range(1, len(ranks) + 1)):
        probs.append("ranks are not 1..N in order")
    vals = [r["value_musd"] for r in doc["routes"]]
    if vals != sorted(vals, reverse=True):
        probs.append("routes are not sorted by value")
    if len(pairs) != len(doc["routes"]):
        probs.append("duplicate zone pairs")
    if probs:
        out.append(("FAIL", f"trade.json routes: {len(probs)} problems, e.g. {probs[:3]}"))
    elif doc["routes"]:
        top = doc["routes"][0]
        out.append(("PASS", f"trade.json routes: {len(doc['routes'])} routes, C${sum(vals) / 1e3:,.0f}B in all; "
                            f"#1 {zones[top['a']]['short']} – {zones[top['b']]['short']} C${top['value_musd'] / 1e3:,.1f}B"))
    else:
        out.append(("WARN", "trade.json has no routes"))
    size = path.stat().st_size
    if size > 300_000:
        out.append(("WARN", f"trade.json is {size / 1e3:.0f} kB (eager files should stay under ~300 kB)"))
    return out
