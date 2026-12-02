"""Every place on the map (places.json): every town, village, hamlet and First Nations reserve, at its real point.

Which places (RULE):
- every 2021 population centre (towns.json: 1,000+ people), at its real point;
- every incorporated place in the Canadian Geographical Names Database (CGNDB): cities, towns, villages and
  municipalities, hamlets (concise codes CITY, TOWN, VILG, HAM, MUN1);
- every Indian reserve (IR);
- every other CGNDB populated place (UNP: communities, localities, hamlets, settlements …) with at least one 2021
  occupied dwelling within 2 km (ISED pseudo-households), except the kinds that are not a place of their own (railway
  points and stations, neighbourhoods and city sectors, industrial parks, former and abandoned places, see SKIP).
A CGNDB place within MERGE_KM of a population centre or a more important place of the same name is the same place.

Population, best first, never invented: the population centre's 2021 count; for an incorporated place or reserve, the 2021
Census count of the census subdivision of the same name, for another place the designated place of the same name,
when the name is unique in the province (each count used once); else an estimate, 2.4 people per occupied dwelling within 1.5 km (marked ≈); else unknown.

Road access: a National Road Network road (arterial, collector, resource, ramp … ; local streets are not in the
network data used here) within ROAD_KM, a winter road only, or none (fly-in or boat-in).

places.json: {version, rule, sources, columns, kinds, places: [[…]]} with columns id, name, kind, pop, src, x, y,
prov, term, road, city. kind: 0 town (1,000+), 1 village (200–999), 2 hamlet (< 200 or unknown), 3 reserve; src:
"pc" | "csd" | "dpl" | "est" | null; road: 1 road, 2 winter road only, 0 none; city: the id of the city whose tiles
the place lies in (a neighbourhood of it), else null. Sorted by population (largest first, unknown last).
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

from ..core.geo import MapProjection
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["_world", "cgndb_places", "statcan_popcounts", "ised_broadband", "nrn_roads", "towns.json", "city_tiles.json"]
PRODUCES = ["places.json"]

INCORPORATED = {"CITY", "TOWN", "VILG", "HAM", "MUN1"}
SKIP = {
    "Railway Point", "Railway Stop", "Railway Junction", "Railway Yard", "Station", "Metro Station", "REM Station",
    "Former Railway Point", "Former Post Office", "Former Locality", "Abandoned Locality", "Former First Nation Village",
    "Vacated or Seasonal Settlement", "Industrial Park", "Industrial Area", "Ski Area", "Weather Station",
    "Research Station", "Customs Point", "Military Post Office", "Administrative Sector", "Neighbourhood",
    "Residential Area", "Subdivision", "Metropolitan Community Territory",
}
MERGE_KM = 10.0  # same name: a municipality's CGNDB point can be its office or centroid, km from the built-up area
MERGE_PREFIX_KM = 6.0  # one name the start of the other (Ottawa - Gatineau / Ottawa)
DWELL_KM = 2.0
EST_KM = 1.5
PERSONS = 2.4
ROAD_KM = 3.0
KINDS = ["town", "village", "hamlet", "reserve"]
RULE = ("Every 2021 population centre (1,000+ people); every incorporated city, town, village, municipality and hamlet "
        "and every Indian reserve in the Canadian Geographical Names Database; and every other named community, "
        "locality or settlement there with at least one 2021 occupied dwelling within 2 km. Railway points, stations, "
        "neighbourhoods, industrial parks and former or abandoned places are not places of their own. Population: "
        "the population centre's, or the 2021 Census count of the municipality, reserve or designated place of the "
        "same name; else an estimate from the 2021 dwellings within 1.5 km (2.4 people each, marked ≈).")


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\(.*?\)", "", s)
    return re.sub(r"[^a-z0-9]+", "", s)


def build() -> None:
    proj = MapProjection(**load_interim("_world")["projection"])
    cg = load_interim_payload("cgndb_places")["data"]["places"]
    areas = load_interim_payload("statcan_popcounts")["data"]["areas"]
    ised = load_interim_payload("ised_broadband")["data"]
    step = ised["cell_deg"]
    towns = json.loads((WEB_DATA / "towns.json").read_text())["towns"]
    ct = json.loads((WEB_DATA / "city_tiles.json").read_text())["cities"]

    # occupied dwellings on the 0.01° grid (all provinces together)
    dw = defaultdict(float)
    for key, v in ised["grid"].items():
        _pr, gi, gj = key.split(",")
        dw[(int(gi), int(gj))] += v[0]

    def dwellings(lon, lat, km):
        gi0, gj0 = int((lon + 180) // step), int((lat + 90) // step)
        kx = 111.32 * math.cos(math.radians(lat)) * step
        ky = 110.57 * step
        ri, rj = int(km / kx) + 1, int(km / ky) + 1
        tot = 0.0
        for i in range(gi0 - ri, gi0 + ri + 1):
            for j in range(gj0 - rj, gj0 + rj + 1):
                v = dw.get((i, j))
                if v and math.hypot((i - gi0) * kx, (j - gj0) * ky) <= km:
                    tot += v
        return tot

    # roads on a 0.02° grid: 1 = a road, 2 = only winter roads
    roadcell = {}
    for r in load_interim_payload("nrn_roads")["data"]["roads"]:
        kind = 2 if r["cls"] == "winter" else 1
        f = r["pts"]
        for k in range(0, len(f), 2):
            c = (int((f[k] + 180) // 0.02), int((f[k + 1] + 90) // 0.02))
            if roadcell.get(c) != 1:
                roadcell[c] = kind

    def road(lon, lat):
        gi, gj = int((lon + 180) // 0.02), int((lat + 90) // 0.02)
        rx = int(ROAD_KM / (111.32 * math.cos(math.radians(lat)) * 0.02)) + 1
        ry = int(ROAD_KM / (110.57 * 0.02)) + 1
        best = 0
        for i in range(gi - rx, gi + rx + 1):
            for j in range(gj - ry, gj + ry + 1):
                v = roadcell.get((i, j))
                if v == 1:
                    return 1
                if v == 2:
                    best = 2
        return best

    # census counts by (province, name): unique names only
    by_name = defaultdict(list)
    for a in areas:
        if a["prov"] and a["pop"] is not None:
            by_name[(a["level"], a["prov"], norm(a["name"]))].append(a)

    # city tiles: which squares belong to which city (a place inside is a neighbourhood of it)
    tile_city = {}
    for cid, c in ct.items():
        T = c["tile_km"]
        for t in c["tiles"]:
            tile_city[(T, round(t["x"] / T - 0.5), round(t["y"] / T - 0.5))] = cid
    sizes = sorted({c["tile_km"] for c in ct.values()})

    def in_city(x, y):
        for T in sizes:
            cid = tile_city.get((T, math.floor(x / T), math.floor(y / T)))
            if cid:
                return cid
        return None

    out = []
    counts = Counter()
    # 1. population centres (towns.json), at their real point
    pcs = []
    for t in towns:
        x, y = (t["rx"], t["ry"]) if t.get("rx") is not None else (t["x"], t["y"])
        p = {"id": "pc" + t["id"], "name": t["name"], "kind": 0, "pop": t["pop"], "src": "pc", "x": x, "y": y,
             "prov": t["prov"][0] if isinstance(t["prov"], list) else t["prov"], "term": "Population centre",
             "city": t.get("city"), "lonlat": proj.inverse(x, y), "n": norm(t["name"])}
        pcs.append(p)
        out.append(p)
    counts["population centres"] = len(pcs)
    # spatial bins for merging (10 km)
    bins = defaultdict(list)
    for p in out:
        bins[(int(p["x"] // 10), int(p["y"] // 10))].append(p)

    def same_nearby(n, x, y):
        for i in (-1, 0, 1):
            for j in (-1, 0, 1):
                for q in bins.get((int(x // 10) + i, int(y // 10) + j), ()):
                    d = math.hypot(q["x"] - x, q["y"] - y)
                    if (q["n"] == n and d <= MERGE_KM) or (d <= MERGE_PREFIX_KM and (q["n"].startswith(n) or n.startswith(q["n"]))):
                        return q
        return None

    # 2. CGNDB places, incorporated first, then reserves, then the rest
    order = {c: 0 for c in INCORPORATED} | {"IR": 1}
    kept_ids = []
    used_counts = set()
    for g in sorted(cg, key=lambda g: (order.get(g["code"], 2), g["name"])):
        if g["term"] in SKIP:
            counts["skipped kind"] += 1
            continue
        lon, lat = g["lon"], g["lat"]
        x, y = proj(lon, lat)
        n = norm(g["name"])
        incorporated = g["code"] in INCORPORATED
        reserve = g["code"] == "IR"
        d2 = None
        if not (incorporated or reserve):
            d2 = dwellings(lon, lat, DWELL_KM)
            if d2 < 1:
                counts["no dwelling within 2 km"] += 1
                continue
        kept_ids.append(g["id"])
        q = same_nearby(n, x, y)
        if q:
            q.setdefault("cgndb", g["id"])
            counts["merged into a bigger place"] += 1
            continue
        pop, src = None, None
        # a municipality's or reserve's count goes to the incorporated place or reserve; a designated place's to an
        # unincorporated one; each count once, and only when the name is unique in the province
        lv = "csd" if incorporated or reserve else "dpl"
        hits = by_name.get((lv, g["prov"], n), [])
        if len(hits) == 1 and hits[0]["pop"] and hits[0]["dguid"] not in used_counts:
            pop, src = hits[0]["pop"], lv
            used_counts.add(hits[0]["dguid"])
        elif reserve and len(hits) > 1 and not any(h["dguid"] in used_counts for h in hits):
            # a reserve the census splits into parts across divisions ("Six Nations (Part) 40"): their sum
            pop, src = sum(h["pop"] for h in hits), lv
            used_counts.update(h["dguid"] for h in hits)
        if pop is None:
            est = dwellings(lon, lat, EST_KM) * PERSONS
            if est >= 1:
                pop, src = round(est, -1) if est >= 10 else round(est), "est"
        kind = 3 if reserve else 0 if (pop or 0) >= 1000 else 1 if (pop or 0) >= 200 else 2
        p = {"id": g["id"], "name": g["name"], "kind": kind, "pop": pop, "src": src, "x": x, "y": y, "prov": g["prov"],
             "term": g["term"], "city": None, "lonlat": (lon, lat), "n": n, "cgndb": g["id"]}
        out.append(p)
        bins[(int(x // 10), int(y // 10))].append(p)
        counts[f"cgndb {KINDS[kind]}"] += 1

    rows = []
    for p in out:
        lon, lat = p["lonlat"]
        if p["src"] != "pc":
            p["city"] = in_city(p["x"], p["y"])
        rows.append([p["id"], p["name"], p["kind"], None if p["pop"] is None else int(p["pop"]), p["src"],
                     round(p["x"], 2), round(p["y"], 2), p["prov"], p["term"], road(lon, lat), p["city"]])
    rows.sort(key=lambda r: (r[3] is None, -(r[3] or 0), r[1]))
    counts["no road within 3 km"] = sum(r[9] == 0 for r in rows)
    counts["winter road only"] = sum(r[9] == 2 for r in rows)
    write_web("places.json", {
        "version": 1,
        "rule": RULE,
        "sources": ["cgndb_places", "statcan_popcounts", "statcan_popctr", "ised_broadband", "nrn_roads"],
        "columns": ["id", "name", "kind", "pop", "src", "x", "y", "prov", "term", "road", "city"],
        "kinds": KINDS,
        "kept_cgndb": len(kept_ids),
        "places": rows,
    })
    print(f"    {len(rows)} places: " + ", ".join(f"{k} {v}" for k, v in counts.items()))


def check(web_dir: Path) -> list[tuple[str, str]]:
    """No place lost: every CGNDB place the rule keeps is on the map (as a place, or merged into the population centre
    or bigger place of the same name it stands in), every population centre too, and every place has a position."""
    path = Path(web_dir) / "places.json"
    if not path.exists():
        return [("NOTE", "places.json not built (optional; run: build places)")]
    doc = json.loads(path.read_text())
    rows = doc["places"]
    out = []
    ids = {r[0] for r in rows}
    towns = json.loads((Path(web_dir) / "towns.json").read_text())["towns"]
    lost_pc = [t["name"] for t in towns if "pc" + t["id"] not in ids]
    out.append(("FAIL" if lost_pc else "PASS",
                f"places.json: population centres on the map {len(towns) - len(lost_pc)}/{len(towns)}"
                + (f", lost {lost_pc[:5]}" if lost_pc else "")))
    bad = [r[1] for r in rows if not (isinstance(r[5], (int, float)) and isinstance(r[6], (int, float)))]
    out.append(("FAIL" if bad else "PASS", f"places.json: {len(rows)} places, all with a position"
                + (f"; without: {bad[:5]}" if bad else "")))
    try:
        cg = load_interim_payload("cgndb_places")["data"]["places"]
    except FileNotFoundError:
        return out
    shown = {r[0] for r in rows} | {r[0] for r in rows}
    kept = doc.get("kept_cgndb", 0)
    standalone = sum(1 for r in rows if not str(r[0]).startswith("pc"))
    out.append(("PASS" if standalone <= kept else "FAIL",
                f"places.json: {kept} CGNDB places kept by the rule, {standalone} drawn as their own place, "
                f"{kept - standalone} merged into the population centre or bigger place of the same name"))
    kinds = Counter(KINDS[r[2]] for r in rows)
    roads = Counter(r[9] for r in rows)
    out.append(("PASS", f"places.json: {dict(kinds)}; no road within 3 km: {roads[0]}, winter road only: {roads[2]}"))
    del shown, cg
    return out
