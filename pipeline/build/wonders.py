"""Wonders: national parks, research universities and Canada's World Heritage Sites, each picked by a published rule.

* national_park: the most-visited national parks and park reserves (Parks Canada attendance, latest fiscal year).
* park_unit: the most-visited other Parks Canada places (national historic sites, marine parks), leaving out canals,
  waterways, trails and Rogers Pass, whose counts are mostly people passing through.
* research_university: the universities with the most Canada Research Chairs (2025 allocation, which follows each
  university's federal research funding), at most two per city.
* landmark: every UNESCO World Heritage Site in Canada that a park rule does not already hold.

Writes static/data/wonders.json (loaded eagerly; a few tens of kB).
"""

from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

from ..core.geo import Shape
from ..core.store import load_interim, load_interim_payload, write_web
from ..sources.parks_canada import norm
from .military import Locator, _is_num, _load

REQUIRES = ["_world", "parks_canada", "clss_parks", "crc_chairs", "unesco_whc", "statcan_boundaries", "statcan_odef",
            "cities.json"]
PRODUCES = ["wonders.json", "park_shapes.json"]

N_PARKS, N_UNITS, N_UNIVERSITIES, PER_METRO = 15, 5, 20, 2
# Parks Canada places whose attendance mostly counts people passing through: canals and waterways (boaters and lock
# passages, cyclists on the towpaths), trails, and Rogers Pass (the Trans-Canada Highway pass through Glacier NP).
THROUGH = re.compile(r"\b(Canal|Waterway|Trail)\b|^Rogers Pass", re.I)

# Attendance rows that are not named like their CLSS outline: place → CLSS ids.
PARK_OUTLINES = {
    "Mount Revelstoke & Glacier National Parks": ["REVE", "GLAC"],
    "Kluane National Park and Reserve": ["KLUA", "KLUR"],
    "Kejimkujik National Park and Historic Site": ["KEJI"],
    "Gwaii Haanas National Park Reserve, National Marine Conservation Area Reserve, and Haida Heritage Site": ["GWAA"],
}
SHORT = {
    "Mount Revelstoke & Glacier National Parks": "Revelstoke & Glacier",
    "Fortifications of Québec National Historic Site": "Fortifications of Québec",
    "Saguenay-St. Lawrence Marine Park": "Saguenay–St. Lawrence",
    "Green Gables Heritage Place": "Green Gables",
}
UNIT_KIND = {"National Park": "natural", "National Marine Park": "coastal", "National Historic Site": "monument"}
PARK_KINDS = ["natural", "recreation", "coastal", "monument"]

# Universities: CRC table name → (city id in cities.json, short label). Placed on the city's hex.
UNIVERSITY_CITY = {
    "University of Toronto": ("535", "U of T"), "The University of British Columbia": ("933", "UBC"),
    "McGill University": ("462", "McGill"), "University of Alberta": ("835", "U of Alberta"),
    "Université de Montréal": ("462", "UdeM"), "University of Calgary": ("825", "U of Calgary"),
    "University of Ottawa": ("505", "uOttawa"), "McMaster University": ("537", "McMaster"),
    "Université Laval": ("421", "Laval"), "Western University": ("555", "Western"),
    "University of Waterloo": ("541", "Waterloo"), "University of Manitoba": ("602", "U of Manitoba"),
    "Dalhousie University": ("205", "Dalhousie"), "Queen's University": ("521", "Queen's"),
    "Simon Fraser University": ("933", "SFU"), "Université de Sherbrooke": ("433", "Sherbrooke"),
    "University of Saskatchewan": ("725", "U of Saskatchewan"), "York University": ("535", "York"),
    "University of Victoria": ("935", "UVic"), "University of Guelph": ("550", "Guelph"),
    "Carleton University": ("505", "Carleton"), "Concordia University": ("462", "Concordia"),
    "Polytechnique Montréal": ("462", "Polytechnique"), "Université du Québec à Montréal": ("462", "UQAM"),
    "Toronto Metropolitan University": ("535", "TMU"), "Memorial University": ("001", "Memorial"),
    "University of Windsor": ("559", "Windsor"), "Institut national de la recherche scientifique": ("421", "INRS"),
    "École de technologie supérieure": ("462", "ÉTS"), "Wilfrid Laurier University": ("541", "Laurier"),
    "Brock University": ("539", "Brock"), "Ontario Tech University": ("532", "Ontario Tech"),
    "Université du Québec à Trois-Rivières": ("442", "UQTR"), "University of New Brunswick": ("320", "UNB"),
    "University of Regina": ("705", "U of Regina"),
}

# UNESCO sites: which park wonder (if picked) already holds the site, and which CLSS outlines cover a natural site.
UNESCO_HELD_BY = {"304": ["pc-BANF", "pc-JASP", "pc-YOHO", "pc-KOOT"], "354": ["pc-WATE"],
                  "300": ["pc-fortifications-of-quebec"]}
UNESCO_OUTLINES = {"72": ["KLUA", "KLUR"], "24": ["NAHA"], "256": ["WOOD"], "419": ["GROS"]}
UNESCO_SHORT = {"72": "Kluane", "4": "L'Anse aux Meadows", "1415": "Pimachiowin Aki",
                "1597": "Writing-on-Stone", "1412": "Red Bay", "1404": "Grand Pré", "354": "Waterton Glacier",
                "304": "Rocky Mountain Parks", "300": "Old Québec"}


def _rules(year: str, crc_year: int, n_landmarks: int, off_map: list[str]) -> list[dict]:
    off = (f" Not on the map: {', '.join(off_map)} (no Canadian land hex within two rings of UNESCO's point)."
           if off_map else "")
    return [
        {"id": "national_park", "kind": "natural", "kinds": PARK_KINDS, "year": year,
         "text": f"The {N_PARKS} national parks and national park reserves with the most attendance in fiscal "
                 f"{year} (Parks Canada attendance, person-visits). Parks whose attendance Parks Canada could not "
                 "report that year (Gros Morne) are left out of the ranking. Mount Revelstoke and Glacier are "
                 "counted together, as Parks Canada reports them."},
        {"id": "park_unit", "kind": "natural", "kinds": PARK_KINDS, "year": year,
         "text": f"The {N_UNITS} most-visited other Parks Canada places in fiscal {year} (national historic sites "
                 "and marine parks). Canals, waterways and trails are left out, and so is Rogers Pass (the "
                 "Trans-Canada Highway pass), because their counts are mostly people passing through. Places are "
                 "ranked only against each other, and each is drawn as what it is: historic sites as monuments, "
                 "marine parks as coast."},
        {"id": "research_university", "kind": "university", "year": crc_year,
         "text": f"The {N_UNIVERSITIES} universities holding the most Canada Research Chairs after the {crc_year} "
                 f"reallocation (all agencies and tiers), at most {PER_METRO} per city. Chairs are allocated in "
                 "proportion to each university's research funding from the three federal granting agencies "
                 "(NSERC, CIHR, SSHRC), so the count stands in for research spending, which is not published "
                 "per university as open data. Each university stands on its main campus (Statistics Canada's Open "
                 "Database of Educational Facilities; UBC's Vancouver campus, which ODEF lists without coordinates, "
                 "from UBC) and is counted in its city."},
        {"id": "landmark", "kind": "landmark", "kinds": ["landmark", "natural"], "curated": True,
         "text": f"Every UNESCO World Heritage Site in Canada ({n_landmarks} shown), not ranked: listed "
                 "alphabetically and placed at UNESCO's coordinates. Sites a park rule already shows (the Canadian "
                 "Rocky Mountain Parks, Waterton Glacier, Old Québec) are not repeated. Natural and mixed sites are "
                 "drawn as natural wonders, cultural sites as landmarks." + off},
    ]


def _place(loc: Locator, lon, lat, rings=2, filed: str | None = None):
    x, y, cell = loc.place(lon, lat, rings)
    if cell < 0:
        return None
    filed = filed if filed in loc.mapped else None
    county = loc.county_at(x, y, cell)
    if county and filed and loc.abbr_by_fips.get(county[:2]) != filed:
        filed = None  # the point is clearly in another province: report that one
    state = loc.state_of(county, cell, filed)
    if state not in loc.mapped:
        return None
    xs, ys = loc.settle(x, y, cell)
    return {"x": xs, "y": ys, "cell": cell, "county": county, "cbsa": loc.cbsa_at(x, y), "state": state}


REAL_SHAPES: dict = {}  # wonder id → the park's real rings (map km), filled in by _outline_cells' callers


def _outline_cells(loc: Locator, units: list[dict], wid: str | None = None):
    shapes = [Shape([[loc.proj(lon, lat) for lon, lat in r] for r in u["rings"]]) for u in units if u.get("rings")]
    if wid and shapes:
        REAL_SHAPES[wid] = [r for sh in shapes for r in sh.rings]
    return (loc.covered_cells(shapes) or None) if shapes else None


def _area(units: list[dict]):
    vals = [u["area_km2"] for u in units if u.get("area_km2")]
    return float(f"{sum(vals):.3g}") if vals else None


def _short(place: str) -> str:
    if place in SHORT:
        return SHORT[place]
    s = re.sub(r"\s+(National (Park|Marine Park|Historic Sites?)( Reserve)?|Marine Park)\b.*$", "", place)
    return s.strip() or place


def parks(loc: Locator, pc: dict, outlines: dict):
    by_name = {norm(u["name"]): u for u in outlines.values()}
    year = pc["year"]
    nat, other, skipped = [], [], []
    for p in pc["places"]:
        if not p["visits"] or p["visits"] <= 0:
            continue
        if p["unit_type"] == "National Park":
            nat.append(p)
        elif THROUGH.search(p["place"]):
            skipped.append(p["place"])
        else:
            other.append(p)
    out, missing = [], []
    for rule, pool, n in (("national_park", nat, N_PARKS), ("park_unit", other, N_UNITS)):
        pool.sort(key=lambda p: -p["visits"])
        rank = 0
        for p in pool:
            ids = PARK_OUTLINES.get(p["place"])
            units = [outlines[i] for i in ids if i in outlines] if ids else \
                [u for u in [by_name.get(norm(p["place"]))] if u]
            g = p.get("cgndb")
            if g and g.get("lat") is not None:
                lon, lat, filed = g["lon"], g["lat"], loc.abbr_by_fips.get(str(g.get("province") or ""))
            elif units:
                lon, lat, filed = units[0]["lon"], units[0]["lat"], None
            else:
                missing.append(p["place"])
                continue
            pos = _place(loc, lon, lat, filed=filed)
            if not pos:
                missing.append(p["place"])
                continue
            rank += 1
            wid = "pc-" + ("-".join(u["id"] for u in units) if units else re.sub(r"[^a-z0-9]+", "-", norm(_short(p["place"]))).strip("-"))
            out.append({"id": wid, "name": p["place"], "short": _short(p["place"]), "kind": UNIT_KIND[p["unit_type"]],
                        "rule": rule, "rank": rank,
                        "metrics": {"visits": p["visits"], "year": year, "area_km2": _area(units),
                                    "unit_type": p["unit_type"]},
                        **pos, "cells": _outline_cells(loc, units, wid), "curated": False})
            if rank == n:
                break
    return out, skipped, missing


# Main campus by ODEF (Statistics Canada): facility names to skip when a university has several records, and the one
# campus ODEF lists without coordinates (UBC Vancouver: its Point Grey campus, as UBC publishes it).
CAMPUS_SKIP = ("okanagan", "trinity", "ridgetown", "affili", "admission", "northern british")
CAMPUS_MANUAL = {"The University of British Columbia": (-123.2460, 49.2606)}


def _norm_campus(s: str) -> str:
    return re.sub(r"[^a-z]", "", norm(s).replace("the ", ""))


def campus(name: str, facilities: list[dict]):
    """(lon, lat, how) of a university's main campus: the ODEF record whose name contains the university's, with
    coordinates, the main campus first; or the manual point; or None."""
    if name in CAMPUS_MANUAL:
        return (*CAMPUS_MANUAL[name], "manual")
    key = _norm_campus(name)
    hits = [f for f in facilities if f["lon"] is not None and key in _norm_campus(f["name"])]
    good = [f for f in hits if not any(b in f["name"].lower() for b in CAMPUS_SKIP)] or hits
    if not good:
        return None
    f = sorted(good, key=lambda f: ("main" not in f["name"].lower(), len(f["name"])))[0]
    return f["lon"], f["lat"], "odef"


def universities(loc: Locator, crc: dict, facilities: list[dict] | None = None):
    out, per_metro, skipped, unmapped, no_campus = [], Counter(), [], [], []
    rank = 0
    for u in crc["institutions"]:  # most chairs first
        hit = UNIVERSITY_CITY.get(u["name"])
        city = loc.cities.get(hit[0]) if hit else None
        if not city:
            unmapped.append(u["name"])
            continue
        cid = city["id"]
        if per_metro[cid] >= PER_METRO:
            skipped.append(u["name"])
            continue
        per_metro[cid] += 1
        rank += 1
        cell = city["cell"]
        county = loc.world["counties"][loc.world["county"][cell]] if loc.world["county"][cell] >= 0 else None
        metrics = {"chairs": u["chairs"], "tier1": u["tier1"], "tier2": u["tier2"], "nserc": u["nserc"],
                   "cihr": u["cihr"], "sshrc": u["sshrc"], "special": u["special"], "year": crc["year"],
                   "rd_usd": None, "federal_usd": None, "enrollment": None, "enrollment_year": None,
                   "r1": None, "med_school": None}
        # at its main campus (ODEF); the city keeps the hex, the division and the metro it is counted in
        x, y = city["x"], city["y"]
        where = campus(u["name"], facilities or [])
        if where:
            x, y = (round(v, 1) for v in loc.proj(where[0], where[1]))
        else:
            no_campus.append(u["name"])
        out.append({"id": "univ-" + re.sub(r"[^a-z0-9]+", "-", norm(u["name"])).strip("-")[:40], "name": u["name"],
                    "short": hit[1], "kind": "university", "rule": "research_university", "rank": rank,
                    "metrics": metrics, "x": x, "y": y, "cell": cell, "county": county,
                    "cbsa": cid, "state": city["states"][0], "cells": None, "curated": False})
        if rank == N_UNIVERSITIES:
            break
    if no_campus:
        print(f"    universities without a campus point (shown at their city): {no_campus}")
    return out, skipped, unmapped


def landmarks(loc: Locator, whc: dict, outlines: dict, taken: set):
    picked, held, missing = [], [], []
    for s in whc["sites"]:
        if any(w in taken for w in UNESCO_HELD_BY.get(s["id"], [])):
            held.append(s["name"])
            continue
        pos = None
        for lon, lat in s["points"]:
            pos = _place(loc, lon, lat)
            if pos:
                break
        if not pos:
            missing.append(s["name"])
            continue
        natural = s["category"] in ("Natural", "Mixed")
        units = [outlines[i] for i in UNESCO_OUTLINES.get(s["id"], []) if i in outlines]
        picked.append({"id": f"whc-{s['id']}", "name": s["name"], "short": UNESCO_SHORT.get(s["id"], s["name"]),
                       "kind": "natural" if natural else "landmark", "rule": "landmark", "rank": None,
                       "metrics": {"inscribed": s["inscribed"], "unesco_id": s["id"], "category": s["category"],
                                   "area_km2": float(f"{s['area_ha'] / 100:.3g}") if s.get("area_ha") else None,
                                   "transboundary": s["transboundary"]},
                       **pos, "cells": _outline_cells(loc, units) if natural else None, "curated": True,
                       "listed_as": s["name"],
                       **({"state_note": "A transboundary site; the point is UNESCO's, on the Canadian side"}
                          if s["transboundary"] else {})})
    picked.sort(key=lambda w: norm(w["name"]))
    for k, w in enumerate(picked, 1):
        w["rank"] = k
    return picked, held, missing


def build() -> None:
    world = load_interim("_world")
    loc = Locator(world)
    pc_p, clss_p, crc_p, whc_p = (load_interim_payload(n) for n in ("parks_canada", "clss_parks", "crc_chairs", "unesco_whc"))
    outlines = {u["id"]: u for u in clss_p["data"]["units"]}
    pc, crc, whc = pc_p["data"], crc_p["data"], whc_p["data"]

    w, through, missing_parks = parks(loc, pc, outlines)
    odef = load_interim_payload("statcan_odef")["data"]["facilities"]
    unis, skipped, unmapped = universities(loc, crc, odef)
    w += unis
    lm, held, missing_lm = landmarks(loc, whc, outlines, {x["id"] for x in w})
    w += lm
    doc = {
        "version": 1,
        "vintage": {"parks": pc_p.get("vintage"), "boundaries": clss_p.get("vintage"),
                    "universities": crc_p.get("vintage"), "landmarks": whc_p.get("vintage")},
        "sources": ["parks_canada", "clss_parks", "crc_chairs", "unesco_whc"],
        "rules": _rules(pc["year"], crc["year"], len(lm), missing_lm),
        "national": {"park_visits": pc["total"], "park_visits_year": pc["year"], "park_places": len(pc["places"]),
                     "park_places_unreported": len(pc["unreported"]), "r1_universities": None,
                     "research_chairs": crc["total"], "chair_universities": len(crc["institutions"]),
                     "world_heritage_sites": len(whc["sites"])},
        "wonders": w,
    }
    write_web("wonders.json", doc)
    # the parks' real outlines for the real map (simplified to 100 m; rings flat [x0, y0, dx, dy …], 10 m units)
    from ..core.polyclip import simplify_ring
    shapes = {}
    for wid, rings in REAL_SHAPES.items():
        enc_rings = []
        for r in rings:
            q = simplify_ring(r[:-1] if r[0] == r[-1] else r, 0.1)
            q = [(round(x * 100), round(y * 100)) for x, y in q]
            q = [pt for j, pt in enumerate(q) if j == 0 or pt != q[j - 1]]
            if len(q) >= 3:
                enc = [q[0][0], q[0][1]]
                for j in range(1, len(q)):
                    enc += [q[j][0] - q[j - 1][0], q[j][1] - q[j - 1][1]]
                enc_rings.append(enc)
        if enc_rings:
            shapes[wid] = enc_rings
    write_web("park_shapes.json", {"version": 1, "unit_km": 0.01, "sources": ["clss_parks"],
                                   "rule": "CLSS park outlines simplified to 100 m.", "shapes": shapes})
    kinds = Counter(x["rule"] for x in w)
    print(f"    {len(w)} wonders: {dict(kinds)}; universities skipped by the per-city cap: {skipped}; "
          f"left out as through-traffic: {len(through)}; UNESCO sites held by a park rule: {held}"
          + (f"; parks not placed: {missing_parks}" if missing_parks else "")
          + (f"; landmarks not placed: {missing_lm}" if missing_lm else ""))
    top_unmapped = [n for n in unmapped if n in {u["name"] for u in crc["institutions"][:N_UNIVERSITIES + 5]}]
    if top_unmapped:
        print(f"    WARNING: universities without a city: {top_unmapped}")


# --- check --------------------------------------------------------------------------------

KINDS = {"natural", "recreation", "coastal", "monument", "university", "landmark"}


def check(web_dir) -> list[tuple[str, str]]:
    path = Path(web_dir) / "wonders.json"
    if not path.exists():
        return [("NOTE", "wonders.json not built (optional)")]
    d = json.loads(path.read_text())
    world = _load(web_dir, "world.json") or {}
    cities = _load(web_dir, "cities.json") or []
    g = world.get("grid") or {}
    n_cells = (g.get("cols") or 0) * (g.get("rows") or 0)
    owner = world.get("owner") or []
    counties = {c["geoid"] for c in world.get("counties") or []}
    abbrs = {s["abbr"] for s in world.get("states") or []}
    city_ids = {c["id"] for c in cities}

    def cell_ok(c):
        return isinstance(c, int) and not isinstance(c, bool) and (not n_cells or 0 <= c < n_cells) and \
            (not owner or (c < len(owner) and owner[c] >= 0))

    bad = []
    if d.get("version") != 1:
        bad.append("version must be 1")
    if not isinstance(d.get("sources"), list) or not d.get("sources"):
        bad.append("sources must be a non-empty list")
    rules = {r.get("id"): r for r in d.get("rules") or []}
    if not rules or not all(isinstance(r.get("text"), str) and r.get("kind") in KINDS
                            and set(r.get("kinds") or [r.get("kind")]) <= KINDS for r in rules.values()):
        bad.append("rules must each have an id, a kind (and optional kinds) and text")
    ids, ranks = set(), Counter()
    for x in d.get("wonders") or []:
        tag = f"wonder {x.get('id')!r}"
        if not isinstance(x.get("id"), str) or x["id"] in ids:
            bad.append(f"{tag}: missing or duplicate id")
        ids.add(x.get("id"))
        r = rules.get(x.get("rule"))
        if r is None or x.get("kind") not in (r.get("kinds") or [r.get("kind")]):
            bad.append(f"{tag}: unknown rule or kind not allowed by its rule")
        if not isinstance(x.get("rank"), int) or x["rank"] < 1:
            bad.append(f"{tag}: rank must be an int >= 1")
        ranks[(x.get("rule"), x.get("rank"))] += 1
        if not isinstance(x.get("name"), str) or not isinstance(x.get("short"), str):
            bad.append(f"{tag}: name/short missing")
        if not isinstance(x.get("metrics"), dict):
            bad.append(f"{tag}: metrics must be an object")
        if not cell_ok(x.get("cell")) or not _is_num(x.get("x")) or not _is_num(x.get("y")):
            bad.append(f"{tag}: bad cell/x/y")
        if x.get("cells") is not None and (not x["cells"] or not all(cell_ok(c) for c in x["cells"])):
            bad.append(f"{tag}: cells must be null or a non-empty list of Canadian land cells")
        if x.get("county") is not None and counties and x["county"] not in counties:
            bad.append(f"{tag}: county not in world.json")
        if x.get("cbsa") is not None and city_ids and x["cbsa"] not in city_ids:
            bad.append(f"{tag}: cbsa not in cities.json")
        if abbrs and x.get("state") not in abbrs:
            bad.append(f"{tag}: state not a province in world.json")
        if not isinstance(x.get("curated"), bool) or x.get("curated") != bool(rules.get(x.get("rule"), {}).get("curated")):
            bad.append(f"{tag}: curated must match its rule")
        m = x.get("metrics") or {}
        for k in ("visits", "chairs", "rd_usd", "federal_usd", "enrollment"):
            if m.get(k) is not None and not (_is_num(m[k]) and m[k] > 0):
                bad.append(f"{tag}: metrics.{k} must be > 0 or null")
    dup = [k for k, v in ranks.items() if v > 1]
    if dup:
        bad.append(f"duplicate ranks within a rule: {dup[:3]}")
    out = [("FAIL", f"wonders.json: {m}") for m in bad[:12]]
    if len(bad) > 12:
        out.append(("FAIL", f"wonders.json: … and {len(bad) - 12} more problems"))
    size = path.stat().st_size
    out.append(("WARN" if size > 300_000 else "PASS", f"wonders.json {size / 1e3:.0f} kB (eager budget ~300 kB)"))
    n = len(d.get("wonders") or [])
    by_rule = Counter(x.get("rule") for x in d.get("wonders") or [])
    if not bad:
        out.append(("PASS", f"wonders.json: {n} wonders ({', '.join(f'{v} {k}' for k, v in by_rule.items())})"))
    if not 30 <= n <= 60:
        out.append(("WARN", f"wonders.json: {n} wonders (expected about 30-60)"))
    return out
