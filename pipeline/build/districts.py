"""Districts: real industry specialisation as strategy-game districts, per CMA and CA (2021 Census).

The 2021 Census counts the employed labour force of every CMA and CA by NAICS 2017 industry group (4 digits,
table 98-10-0531), by place of residence. Unlike payroll data nothing is withheld; counts are randomly rounded to
multiples of 5 and there are no wages, so `avg_pay` is null.

Location quotient (LQ) = (the city's share of workers in the district's industries) ÷ (Canada's share).

The rule (published in the file as `rule`):
* A district's score is the LQ of the sum of its industries (`naics`: 4-digit groups, or 2-digit sector prefixes).
* It **appears** when that LQ is at least MIN_LQ and it has at least MIN_JOBS workers or MIN_SHARE of the city's
  workers ("broad"), or when one of its specialities (`sub`) has an LQ of at least SPECIALTY_LQ with at least
  SPECIALTY_JOBS workers or SPECIALTY_SHARE of the city's workers, never under MIN_JOBS ("specialty").
* Districts are ranked by workers above the national norm (emp − emp / LQ); up to MAX_PER_CITY are kept.
  A Harbor needs a footprint hex on or next to water or a mapped river.
* The city type `badge` comes from the strongest district, unless another listed district is extreme
  (LQ ≥ BADGE_LQ and ≥ BADGE_SHARE of the city's workers), and is labelled by its speciality when one qualifies.
  'Capital city' goes only to Ottawa – Gatineau, 'Seat of government' only to the 13 provincial and territorial capitals.
"""

from __future__ import annotations

import json
from pathlib import Path

from ..core.hexgrid import HexGrid
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["statcan_census", "_world", "cities.json", "world.json"]
PRODUCES = ["districts.json"]

MIN_LQ = 1.25
MIN_JOBS = 500
MIN_SHARE = 0.01
SPECIALTY_LQ = 3.0
SPECIALTY_JOBS = 2000
SPECIALTY_SHARE = 0.005
MAX_PER_CITY = 5
TOP_INDUSTRIES = 8
BADGE_LQ = 6.0
BADGE_SHARE = 0.03
MIN_TOP_JOBS = 200

RULE_TEXT = (
    f"A district appears when the workers in its industries have a location quotient (the city's share of workers in "
    f"them divided by Canada's share) of at least {MIN_LQ:g} and number at least {MIN_JOBS:,} or {MIN_SHARE:.0%} of the "
    f"city's workers, or when one of its listed specialities has a quotient of at least {SPECIALTY_LQ:g} with at least "
    f"{SPECIALTY_JOBS:,} workers or {SPECIALTY_SHARE:.1%} of the city's workers (and never fewer than {MIN_JOBS:,}). "
    f"Districts are ranked by how many workers they have above the national norm (workers minus workers divided by "
    f"the quotient), taking the larger of the whole district's figure (when it passes the broad test) and its strongest "
    f"qualifying speciality's; up to {MAX_PER_CITY} per city. A Harbor also needs a city hex on or next to water or a mapped "
    f"river. Workers are the employed labour force counted where they live (2021 Census, industry groups of NAICS "
    f"2017). The city type is named after the strongest district, or after a listed district with a quotient of at "
    f"least {BADGE_LQ:g} and at least {BADGE_SHARE:.0%} of the city's workers when there is one, and labelled by its "
    f"speciality when one passes; 'Capital city' goes only to Ottawa – Gatineau and 'Seat of government' only to "
    f"the cities holding a provincial or territorial capital. In the national capital, Ottawa – Gatineau, the Government "
    f"plaza names the city whenever it passes, even if another district is stronger."
)


def _d(id, name, color, naics, sub, badge, labels, description, caveat=None):
    return {"id": id, "name": name, "icon": "d-" + id.replace("_", "-"), "color": color, "naics": naics, "own": [],
            "sub": sub, "badge": {"id": badge[0], "label": badge[1], "labels": labels},
            "description": description, "caveat": caveat}


CATALOG = [
    _d("campus", "Campus", "#4a7bd0", ["5417", "6113", "5415", "5112", "5182"],
       {"5417": "Research labs", "6113": "Universities", "5112": "Software", "5415": "Computer services",
        "5182": "Data processing & hosting"},
       ("scientific", "Knowledge city"),
       {"5417": "Research city", "6113": "College town", "5112": "Tech city", "5415": "Tech city", "5182": "Tech city"},
       "Science and technology: research labs, universities, software publishers, computer services and data hosting."),
    _d("commercial_hub", "Commercial hub", "#d0a23a", ["52"],
       {"5231": "Securities & brokerage", "5241": "Insurance", "5221": "Banking"},
       ("commercial", "Finance city"), {"5231": "Finance capital", "5241": "Insurance city", "5221": "Banking city"},
       "Finance and insurance: banks and credit unions, securities and commodity trading, insurers."),
    _d("industrial_zone", "Industrial zone", "#c2643a", ["31", "32", "33", "2111", "2121", "2122", "2123", "1133"],
       {"3361": "Motor vehicles", "3363": "Auto parts", "3364": "Aerospace", "3254": "Pharmaceuticals",
        "3241": "Oil refining", "3311": "Steel", "3313": "Aluminium", "2111": "Oil & gas", "2121": "Coal mining",
        "2122": "Metal mining", "2123": "Potash & quarrying", "3221": "Pulp & paper", "3211": "Sawmills",
        "1133": "Logging", "3117": "Seafood processing", "3116": "Meat packing"},
       ("industrial", "Factory town"),
       {"3361": "Motor city", "3363": "Motor city", "3364": "Aerospace city", "3254": "Pharma city",
        "3241": "Refinery town", "3311": "Steel town", "3313": "Aluminium town", "2111": "Oil town",
        "2121": "Coal town", "2122": "Mining town", "2123": "Potash town", "3221": "Mill town", "3211": "Mill town",
        "1133": "Logging town", "3117": "Fishing town", "3116": "Packing town"},
       "Manufacturing plus oil and gas extraction (the oil sands included), mining and logging: where the "
       "strategy game puts mines, quarries and lumber mills."),
    _d("harbor", "Harbor", "#2f8fb0", ["4831", "4832", "4883", "1141"],
       {"4831": "Shipping lines", "4883": "Port services", "1141": "Fishing"},
       ("maritime", "Port city"), {"4831": "Port city", "4883": "Port city", "1141": "Fishing town"},
       "Water transport and fishing: shipping and ferry lines, port and harbour services, commercial fishing.",
       "Only for cities with a hex on or next to water or a mapped river."),
    _d("theater_square", "Theater square", "#a15bc4", ["7111", "7112", "7113", "7114", "7115", "5121", "5122", "5151", "5152"],
       {"7111": "Performing arts", "5121": "Film & video", "5151": "Broadcasting"},
       ("cultural", "Arts city"), {"7111": "Arts city", "5121": "Film capital", "5151": "Media city"},
       "Culture and media: theatre and music companies, spectator sports, film and music studios, broadcasters."),
    _d("entertainment_complex", "Entertainment complex", "#d0508a", ["7131", "7132", "7139", "7211", "7212"],
       {"7132": "Casinos", "7139": "Ski & recreation", "7211": "Hotels & resorts"},
       ("entertainment", "Resort town"), {"7132": "Casino city", "7139": "Resort town", "7211": "Resort town"},
       "Leisure: amusement parks, casinos, ski hills, golf and fitness, plus hotels, resorts and lodges."),
    _d("aerodrome", "Aerodrome", "#6a8fb8", ["4811", "4812", "4881", "3364"],
       {"4811": "Airlines", "4881": "Airport services", "3364": "Aerospace"},
       ("aviation", "Air hub"), {"4811": "Air hub", "4881": "Air hub", "3364": "Aerospace city"},
       "Aviation: airlines, airport services and aerospace manufacturing."),
    _d("government_plaza", "Government plaza", "#8a9a5b", ["9119", "9120", "9141", "9191"],
       {"9119": "Federal government", "9120": "Provincial government", "9141": "Indigenous governments"},
       ("governmental", "Government town"),
       {"9119": "Government town", "9120": "Government town", "9141": "Government town"},
       "Federal (other than defence), provincial and territorial, Indigenous and international public "
       "administration (NAICS 91 without defence and local government, which is everywhere).", "Public universities and hospitals count in Campus and health care."),
    _d("encampment", "Encampment", "#8a4a3a", ["9111"],
       {"9111": "Defence services"},
       ("militaristic", "Military town"), {"9111": "Military town"},
       "Defence services: the Canadian Armed Forces and Department of National Defence (uniformed members included)."),
    _d("aqueduct", "Aqueduct & dam", "#3aa0a0", ["22"],
       {"2211": "Power utilities", "2213": "Water & sewer"},
       ("utility", "Utility town"), {"2211": "Power town", "2213": "Waterworks town"},
       "Utilities: electric power generation (most of it hydro), transmission and distribution, water and gas."),
]
BY_ID = {d["id"]: d for d in CATALOG}
IDS = [d["id"] for d in CATALOG]

# Provincial and territorial capitals (CMA/CA ids): 'Seat of government'.
CAPITALS = {"001": "St. John's", "105": "Charlottetown", "205": "Halifax", "320": "Fredericton", "421": "Québec",
            "535": "Toronto", "602": "Winnipeg", "705": "Regina", "835": "Edmonton", "935": "Victoria",
            "990": "Whitehorse", "995": "Yellowknife", "997": "Iqaluit"}
NATIONAL_CAPITAL = "505"


def _r(x, nd=3):
    return None if x is None else round(x, nd)


def emp_of(row: dict, codes: list[str]) -> int:
    """Workers in a list of 4-digit groups or 2-digit sector prefixes."""
    n = 0
    for code in codes:
        if len(code) == 4:
            n += row.get(code, 0)
        else:
            n += sum(v for c, v in row.items() if c.startswith(code))
    return n


def lq(emp, total, nat_emp, nat_total):
    if emp is None or not total or not nat_emp or not nat_total:
        return None
    return (emp / total) / (nat_emp / nat_total)


def excess(emp, q) -> float:
    return emp * (1 - 1 / q) if emp and q and q > 1 else 0.0


def evaluate(row: dict, nat: dict, total: int, nat_total: int, wet: bool) -> list[dict]:
    out = []
    for d in CATALOG:
        if d["id"] == "harbor" and not wet:
            continue
        emp = emp_of(row, d["naics"])
        dlq = lq(emp, total, emp_of(nat, d["naics"]), nat_total)
        share = emp / total
        broad = dlq is not None and dlq >= MIN_LQ and (emp >= MIN_JOBS or share >= MIN_SHARE)
        subs = []
        for code in d["sub"]:
            se = row.get(code, 0)
            if se < MIN_JOBS:
                continue
            slq = lq(se, total, nat.get(code, 0), nat_total)
            if slq is not None and slq > 1:
                subs.append((code, slq, se, excess(se, slq)))
        special = [x for x in subs if x[1] >= SPECIALTY_LQ and (x[2] >= SPECIALTY_JOBS or x[2] >= SPECIALTY_SHARE * total)]
        best_sub = max(special or subs, key=lambda x: x[3], default=None)
        if not (broad or special):
            continue
        strength = max(excess(emp, dlq) if broad else 0, best_sub[3] if special else 0)
        out.append({
            "id": d["id"], "lq": _r(dlq, 2), "emp": emp, "share": _r(share, 6), "avg_pay": None,
            "sub": best_sub[0] if best_sub else None, "sub_lq": _r(best_sub[1], 2) if best_sub else None,
            "sub_emp": best_sub[2] if best_sub else None, "sub_lower_bound": False if best_sub else None,
            "via": "broad" if broad else "specialty", "strength": round(strength), "suppressed": 0, "lower_bound": False,
        })
    out.sort(key=lambda r: -r["strength"])
    return out[:MAX_PER_CITY]


def badge_district(dists):
    if not dists:
        return None
    extreme = [d for d in dists if d["lq"] is not None and d["lq"] >= BADGE_LQ and (d["share"] or 0) >= BADGE_SHARE]
    return max(extreme, key=lambda d: d["strength"]) if extreme else dists[0]


def badge_for(best, cid: str):
    if not best:
        return None
    d = BY_ID[best["id"]]
    sub = best["sub"]
    use_sub = sub is not None and best["sub_lq"] is not None and best["sub_lq"] >= SPECIALTY_LQ
    label = d["badge"]["labels"].get(sub, d["badge"]["label"]) if use_sub else d["badge"]["label"]
    if d["id"] == "government_plaza":
        if cid == NATIONAL_CAPITAL:
            label = "Capital city"
        elif cid in CAPITALS:
            label = "Seat of government"
    if use_sub:
        text = f"{d['sub'][sub]}: {best['sub_lq']:.1f}× Canada's share of workers"
    else:
        text = f"{d['name']}: {best['lq']:.1f}× Canada's share of workers"
    return {"id": d["badge"]["id"], "label": label, "district": d["id"], "text": text, "basis": "census"}


def wet_cities(cities, world_i, world) -> set[str]:
    grid = HexGrid(**world_i["grid"])
    water = world_i["water"]
    river_cells = set()
    for r in world.get("rivers") or []:
        pts = r.get("pts") or []
        for i in range(0, len(pts) - 2, 2):
            x0, y0, x1, y1 = pts[i], pts[i + 1], pts[i + 2], pts[i + 3]
            n = max(1, int(((x1 - x0) ** 2 + (y1 - y0) ** 2) ** 0.5 / 4))
            for k in range(n + 1):
                c = grid.cell_at(x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n)
                if 0 <= c < len(water):
                    river_cells.add(c)
    out = set()
    for c in cities:
        for cell in c.get("footprint") or [c["cell"]]:
            if cell in river_cells or any(water[n] > 0 for n in [cell, *grid.neighbours(cell)]):
                out.add(c["id"])
                break
    return out


def build() -> None:
    payload = load_interim_payload("statcan_census")
    groups = payload["data"]["industry_groups"]
    names = payload["data"]["industry_group_names"]
    world_i = load_interim("_world")
    cities = json.loads((WEB_DATA / "cities.json").read_text())
    world = json.loads((WEB_DATA / "world.json").read_text())
    wet = wet_cities(cities, world_i, world)
    nat = groups.get("canada:01") or {}
    nat_total = sum(nat.values())
    industries = {c: {"title": names.get(c, c), "us_emp": nat.get(c, 0)} for c in sorted(names)}

    out_cities, counts = {}, {i: 0 for i in IDS}
    for c in cities:
        row = groups.get(f"{'cma' if c['metro'] else 'ca'}:{c['id']}")
        if not row:
            out_cities[c["id"]] = None
            continue
        total = sum(row.values())
        top = []
        for code, emp in row.items():
            if emp < MIN_TOP_JOBS or code not in industries:
                continue
            ilq = lq(emp, total, nat.get(code, 0), nat_total)
            if ilq:
                top.append({"naics": code, "emp": emp, "lq": _r(ilq, 2), "avg_pay": None, "oty_pct": None,
                            "suppressed": 0, "lower_bound": False})
        top.sort(key=lambda r: -r["lq"])
        dists = evaluate(row, nat, total, nat_total, c["id"] in wet)
        for d in dists:
            counts[d["id"]] += 1
        best = badge_district(dists)
        gov = next((d for d in dists if d["id"] == "government_plaza"), None)
        if c["id"] == NATIONAL_CAPITAL and gov:  # the national capital is named for its government, whatever else is big
            best = gov
        out_cities[c["id"]] = {"emp": total, "avg_pay": None, "counties": None, "top": top[:TOP_INDUSTRIES],
                               "districts": dists, "badge": badge_for(best, c["id"])}
    doc = {
        "version": 1,
        "vintage": "2021 Census, employed labour force by industry group (NAICS 2017), table 98-10-0531",
        "year": 2021,
        "sources": ["statcan_census"],
        "rule": {"min_lq": MIN_LQ, "min_jobs": MIN_JOBS, "min_share": MIN_SHARE, "specialty_lq": SPECIALTY_LQ,
                 "specialty_jobs": SPECIALTY_JOBS, "specialty_share": SPECIALTY_SHARE, "max_per_city": MAX_PER_CITY,
                 "harbor_needs_water": True, "badge_lq": BADGE_LQ, "badge_share": BADGE_SHARE, "text": RULE_TEXT,
                 "county_note": "Census divisions have no industry-group table, so districts are shown for cities only."},
        "catalog": [dict(d, naics=list(d["naics"])) for d in CATALOG],
        "industries": industries,
        "national": {"emp": nat_total, "avg_pay": None},
        "cities": out_cities,
        "counties": {},
    }
    write_web("districts.json", doc)
    badges = {}
    for v in out_cities.values():
        if v and v["badge"]:
            badges[v["badge"]["label"]] = badges.get(v["badge"]["label"], 0) + 1
    print(f"    districts per type: {counts}")
    print(f"    city types: {dict(sorted(badges.items(), key=lambda kv: -kv[1]))}")
