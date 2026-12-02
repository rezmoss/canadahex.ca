"""Cities = census metropolitan areas (CMAs) and census agglomerations (CAs), placed at their main built-up area.

Each city keeps its true position (x, y): the centre of the largest 2021 population centre inside it (Toronto's
downtown, not the middle of the CMA). It gets one land cell for its banner, snapped to the nearest Canadian land
cell when that is water or foreign, and nudged up to 2 rings away when a bigger city already holds it.
Gold is GDP: Statistics Canada publishes it for the 41 CMAs; for CAs it is estimated (see yields.py).
Population growth 2021 → GROWTH_END comes from the July 1 population estimates on 2021 boundaries.
The City view also gets a hex footprint (cells where at least 4 of 7 sample points fall in the CMA/CA polygon),
the census divisions it touches, its yearly population series, ranks and its 5 nearest peers by population.
"""

from __future__ import annotations

import math
import re

from ..core.geo import MapProjection, Shape, ShapeIndex
from ..core.hexgrid import HexGrid
from ..core.store import load_interim, load_interim_payload, write_web
from .yields import GDP_INDUSTRIES, INDUSTRY_LABELS, YIELDS, economy

REQUIRES = ["_world", "statcan_boundaries", "statcan_census", "statcan_gdp", "statcan_popest", "statcan_exports", "statcan_crime",
            "statcan_housing"]
PRODUCES = ["cities.json", "nation.json", "_cities"]

CAPITAL = "505"  # Ottawa – Gatineau
GROWTH_START, GROWTH_END = "2021", "2025"
SERIES_FROM = 2016
FOOTPRINT_MAJORITY = 4
MOVE_MAX_KM = 40.0  # a city whose hex is taken moves to a free neighbouring hex only if its centre is this close
PEERS = 5
RANK_KEYS = ["population", "gdp", "gdp_per_capita", "growth"] + [y["key"] for y in YIELDS]
SAMPLE_OFFSETS = [(0.0, 0.0)] + [
    (0.6 * 25.0 * math.cos(math.radians(60 * k - 30)), 0.6 * 25.0 * math.sin(math.radians(60 * k - 30))) for k in range(6)
]
DISPLAY_NAME = {"Greater Sudbury / Grand Sudbury": "Sudbury", "Greater Sudbury": "Sudbury"}


PART = re.compile(r"\s*\([^()]*\bpart(?:ie)?\b[^()]*\)\s*$")


def area_name(name: str) -> str:
    """'Lloydminster (Saskatchewan part / partie de la Saskatchewan)' → 'Lloydminster' (the whole CMA/CA)."""
    return PART.sub("", name)


def short_name(full: str) -> str:
    """'Ottawa - Gatineau' → 'Ottawa'; 'Kitchener - Cambridge - Waterloo' → 'Kitchener'."""
    first = re.split(r"\s+[-–]\s+", full)[0].strip()
    return DISPLAY_NAME.get(first, DISPLAY_NAME.get(full, first))


def ring_search(grid: HexGrid, start: int, max_rings: int):
    seen = {start}
    frontier = [start]
    yield 0, start
    for ring in range(1, max_rings + 1):
        nxt = []
        for c in frontier:
            for n in grid.neighbours(c):
                if n not in seen:
                    seen.add(n)
                    nxt.append(n)
                    yield ring, n
        frontier = nxt


def nearest_land(grid, owner, cell, x, y, state, max_rings=8):
    found_ring, best = None, None
    for ring, c in ring_search(grid, cell, max_rings):
        if found_ring is not None and ring > found_ring + 1:
            break
        if owner[c] < 0:
            continue
        found_ring = ring if found_ring is None else found_ring
        cx, cy = grid.center(*grid.col_row(c))
        score = (owner[c] != state, math.hypot(cx - x, cy - y))
        if best is None or score < best[0]:
            best = (score, c)
    return best[1] if best else -1


def free_cell(grid, owner, taken, cell, x, y, state, max_rings=2):
    best = None
    for ring, c in ring_search(grid, cell, max_rings):
        if owner[c] < 0 or c in taken:
            continue
        cx, cy = grid.center(*grid.col_row(c))
        score = (owner[c] != state, math.hypot(cx - x, cy - y))
        if best is None or score < best[0]:
            best = (score, c)
    return best[1] if best else None


def growth_of(series: dict | None):
    if not series or not series.get(GROWTH_START) or not series.get(GROWTH_END):
        return None
    g = series[GROWTH_END] / series[GROWTH_START] - 1
    return round(g, 4) if abs(g) <= 0.25 else None


def add_ranks(cities: list[dict]) -> None:
    def value(c, key):
        if key == "gdp_per_capita":
            return c["gdp"] / c["population"] if c.get("gdp") is not None and c.get("population") else None
        if key in ("population", "gdp", "growth"):
            return c.get(key)
        return c["yields"].get(key)

    for c in cities:
        c["ranks"] = {}
    for key in RANK_KEYS:
        have = [c for c in cities if value(c, key) is not None]
        have.sort(key=lambda c: -value(c, key))
        for r, c in enumerate(have, 1):
            c["ranks"][key] = r
        for c in cities:
            c["ranks"].setdefault(key, None)
    for i, c in enumerate(cities):
        lp = math.log(c["population"])
        near = sorted((abs(math.log(o["population"]) - lp), j) for j, o in enumerate(cities) if j != i)
        c["peers"] = [cities[j]["id"] for _, j in near[:PEERS]]


EXPORTS_RULE = ("Domestic goods exports by establishments located in the CMA (Statistics Canada table 12-10-0137, trade "
                "by exporter characteristics): customs basis, goods only, re-exports and records not linked to a "
                "business excluded; credited to the exporting establishment's CMA, which need not be where the goods "
                "were produced. Current dollars. Census agglomerations are not published separately.")


def add_exports(cities: list[dict]) -> dict | None:
    """cities[*]['exports'] for the 41 CMAs (None for CAs); returns the national figures and rule for nation.json."""
    try:
        ex = load_interim_payload("statcan_exports")
    except FileNotFoundError:
        print("    ! interim statcan_exports missing: no city exports")
        return None
    geos, years = ex["data"]["geos"], ex["data"]["years"]
    last = years[-1]
    for c in cities:
        g = geos.get(f"cma:{c['id']}") if c.get("metro") else None
        row = (g or {}).get(last) or {}
        if not g or row.get("value_all") is None:
            c["exports"] = None
            continue
        v, m = row["value_all"], row.get("value_multi")
        c["exports"] = {"year": int(last), "value": v, "establishments": row.get("establishments_all"),
                        "multi_share": round(m / v, 4) if m is not None and v else None,
                        # per resident of the same year (July 1 estimate); none when that year's estimate is missing
                        "per_person": round(v / (c.get("pop_series") or {})[last]) if (c.get("pop_series") or {}).get(last) else None,
                        "series": {y: r.get("value_all") for y, r in sorted(g.items())}}
    nat = (geos.get("canada") or {}).get(last) or {}
    print(f"    exports {last}: {sum(1 for c in cities if c.get('exports'))} CMAs")
    return {"year": int(last), "value": nat.get("value_all"), "establishments": nat.get("establishments_all"),
            "non_cma_value": ((geos.get("non_cma") or {}).get(last) or {}).get("value_all"),
            "series": {y: r.get("value_all") for y, r in sorted((geos.get("canada") or {}).items())},
            "rule": EXPORTS_RULE, "vintage": ex["vintage"]}


CRIME_RULE = ("Police-reported Crime Severity Index (Statistics Canada table 35-10-0026): offences weighted by their "
              "seriousness, Canada 2006 = 100. A CMA's figure covers the police services that serve it, whose areas do "
              "not match the CMA exactly. Census agglomerations are not published.")


# Statistics Canada's footnotes on the latest year (table 35-10-0026 notes 57 and 59).
CRIME_CAVEATS = {"521": "Kingston Police data for Nov. 2024 – Feb. 2025 may be undercounted (cyber-attack).",
                 "310": "Saint John's 2024–2025 counts may be low (records system change)."}


def add_crime(cities: list[dict]) -> dict | None:
    """cities[*]['crime'] for the CMAs in table 35-10-0026; returns Canada's figures and the rule for nation.json."""
    try:
        cr = load_interim_payload("statcan_crime")
    except FileNotFoundError:
        print("    ! interim statcan_crime missing: no city crime figures")
        return None
    geos, last = cr["data"]["geos"], cr["data"]["years"][-1]
    pick = lambda row: {k: row.get(k) for k in ("csi", "violent", "nonviolent", "clearance")}
    missing = []
    for c in cities:
        row = (geos.get(f"cma:{c['id']}") or {}).get(last) if c.get("metro") else None
        if c.get("metro") and not row:
            missing.append(c["name"])
        c["crime"] = {"year": int(last), **pick(row)} if row else (
            {"year": int(last), "csi": None, "unpublished": True} if c.get("metro") else None)
        if row and c["id"] in CRIME_CAVEATS:
            c["crime"]["caveat"] = CRIME_CAVEATS[c["id"]]
    print(f"    crime {last}: {sum(1 for c in cities if (c.get('crime') or {}).get('csi') is not None)} CMAs; not published: {missing}")
    return {"year": int(last), **pick((geos.get("canada") or {}).get(last) or {}), "rule": CRIME_RULE,
            "vintage": cr["vintage"]}


def add_dwellings(cities: list[dict]) -> None:
    """cities[*]['dwell']: shares of private households by type of building (2021 Census, 98-10-0040): houses
    (single-detached, other single-attached, movable), attached (semi-detached, row, duplex flats), low-rise
    apartments (under 5 storeys) and high-rise apartments (5 storeys or more). The city tile's mix of houses, mid-rise
    and towers follows them."""
    try:
        dw = load_interim_payload("statcan_housing")["data"]["dwellings"]
    except FileNotFoundError:
        print("    ! interim statcan_housing missing: no dwelling mix")
        return
    n = 0
    for c in cities:
        d = dw.get(f"{'cma' if c.get('metro') else 'ca'}:{c['id']}")
        tot = (d or {}).get("total")
        if not tot:
            c["dwell"] = None
            continue
        g = lambda *ks: round(sum(d.get(k, 0) for k in ks) / tot, 3)
        c["dwell"] = {"house": g("single", "other", "movable"), "attached": g("semi", "row", "duplex"),
                      "low_apt": g("low_apt"), "high_apt": g("high_apt")}
        n += 1
    print(f"    dwelling mix for {n} cities")


def build() -> None:
    world = load_interim("_world")
    bounds = load_interim("statcan_boundaries")
    census_payload = load_interim_payload("statcan_census")
    census = census_payload["data"]["geos"]
    gdp_payload = load_interim_payload("statcan_gdp")
    gdp = gdp_payload["data"]
    pop = load_interim("statcan_popest")["series"]
    proj = MapProjection(**world["projection"])
    grid = HexGrid(**world["grid"])
    owner = world["owner"]
    state_index = {fips: i for i, fips in enumerate(world["states"])}
    abbr_of = {s["fips"]: s["abbr"] for s in bounds["states"]}

    # CMA/CA polygons (Ottawa – Gatineau and a few CAs come in one part per province).
    parts: dict[str, list] = {}
    for m in bounds["metros"]:
        parts.setdefault(m["id"], []).append(m)
    shapes = {mid: Shape([[proj(lon, lat) for lon, lat in r] for p in ps for r in p["rings"]]) for mid, ps in parts.items()}
    ids = list(shapes)
    idx = ShapeIndex([shapes[m] for m in ids], cell_km=60)

    # The main built-up area of each CMA/CA: the largest population centre whose centre falls inside it.
    best_pc: dict[str, tuple] = {}
    for pc in bounds["centres"]:
        x, y = proj(pc["lon"], pc["lat"])
        k = idx.locate(x, y)
        if k < 0:
            continue
        mid = ids[k]
        if mid not in best_pc or (pc["land_km2"] or 0) > best_pc[mid][0]:
            best_pc[mid] = (pc["land_km2"] or 0, x, y, pc["name"])

    # A population centre named like the city wins (its vertex-average point can fall just outside the simplified
    # CMA outline, e.g. Moncton, which would otherwise be placed at Salisbury).
    for mid, ps in parts.items():
        want = short_name(area_name(ps[0]["name"])).lower()
        x0, y0, x1, y1 = shapes[mid].bbox
        named = []
        for pc in bounds["centres"]:
            if pc["name"].lower().split(" (")[0] != want:
                continue
            x, y = proj(pc["lon"], pc["lat"])
            if x0 - 30 <= x <= x1 + 30 and y0 - 30 <= y <= y1 + 30:
                named.append(((pc["land_km2"] or 0), x, y, pc["name"]))
        if named:
            best_pc[mid] = max(named)

    # Footprints and member divisions from the 7 sample points of every land cell.
    votes: dict[str, set] = {}
    cds_of: dict[str, set] = {}
    counties = world["counties"]
    for cell in range(grid.size):
        if owner[cell] < 0:
            continue
        cx, cy = grid.center(*grid.col_row(cell))
        hits: dict[str, int] = {}
        for k_s, (dx, dy) in enumerate(SAMPLE_OFFSETS):
            k = idx.locate(cx + dx, cy + dy)
            if k >= 0:
                hits[ids[k]] = hits.get(ids[k], 0) + 1
                ci = world["county_samples"][cell][k_s] if world["county_samples"][cell] else -1
                if ci >= 0:
                    cds_of.setdefault(ids[k], set()).add(counties[ci])
        for mid, n in hits.items():
            if n >= FOOTPRINT_MAJORITY:
                votes.setdefault(mid, set()).add(cell)

    # Census agglomerations' GDP: their share of the employed residents of the province outside the CMAs.
    cma_ids = {mid for mid, ps in parts.items() if ps[0]["type"] == "B"}
    emp = lambda k: (census.get(k) or {}).get("employed")
    outside: dict[str, float] = {}
    def pshare(mid: str, fips: str, key: str = "employed") -> float:
        """Share of a CMA/CA's workers (or people) in one province: 1 or 0 unless it crosses a provincial line, then
        its part's 2021 Census employed residents (or population) in that province ÷ the sum over its parts."""
        provs = {p["state_fips"] for p in parts[mid]}
        if len(provs) == 1:
            return 1.0 if fips in provs else 0.0
        pops = {f: (census.get(f"part:{f}{mid}") or {}).get(key) or 0 for f in provs}
        tot = sum(pops.values())
        return pops.get(fips, 0) / tot if tot else 1 / len(provs)

    for fips in world["states"]:
        tot = emp(f"pr:{fips}")
        inside = sum((emp(f"cma:{m}") or 0) * pshare(m, fips) for m in cma_ids)
        outside[fips] = max(0, (tot or 0) - inside)
    rest = gdp["rest_of_province"]
    pname = {s["fips"]: s["name"] for s in bounds["states"]}

    cities, no_data, est_gdp = [], [], []
    for mid, ps in parts.items():
        level = "cma" if ps[0]["type"] == "B" else "ca"
        rec = census.get(f"{level}:{mid}")
        if not rec or not rec.get("population"):
            no_data.append(ps[0]["name"])
            continue
        main = max(ps, key=lambda p: pshare(mid, p["state_fips"], "population"))
        fips_list = [main["state_fips"]] + sorted({p["state_fips"] for p in ps} - {main["state_fips"]})
        if mid in best_pc:
            _, x, y, _ = best_pc[mid]
        else:
            b = shapes[mid].bbox
            x, y = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
        g = None
        if level == "cma":
            series = gdp["cma"].get(f"cma:{mid}") or {}
            if series:
                yr = max(series)
                g = {"total": round(series[yr]), "year": int(yr), "by_industry": None, "estimated": None}
        else:
            # Each provincial part's employed residents × its province's GDP per worker outside the CMAs.
            total, yrs = 0.0, set()
            for fips in {p["state_fips"] for p in ps}:
                series = rest.get(pname.get(fips, ""), {})
                if not series and not any(fips in {q["state_fips"] for q in parts[m]} for m in cma_ids):
                    series = gdp["cma"].get(f"pr:{fips}", {})  # no CMA in the province or territory: all of it is "outside"
                if not (series and outside.get(fips) and rec.get("employed")):
                    total = None
                    break
                yr = max(series)
                yrs.add(yr)
                total += series[yr] * rec["employed"] * pshare(mid, fips) / outside[fips]
            if total is not None:
                g = {"total": round(total), "year": int(max(yrs)), "by_industry": None, "estimated": ["total"]}
                est_gdp.append(short_name(main["name"]))
        ser = pop.get(f"{level}:{mid}")
        cities.append({
            "id": mid,
            "name": short_name(area_name(main["name"])),
            "full": area_name(main["name"]) + (" (CMA)" if level == "cma" else " (CA)"),
            "states": [abbr_of[f] for f in fips_list],
            "metro": level == "cma",
            "capital": mid == CAPITAL,
            "x": round(x, 1), "y": round(y, 1),
            "cell": grid.cell_at(x, y),
            **economy(rec, g),
            "growth": growth_of(ser),
            "growth_years": [int(GROWTH_START), int(GROWTH_END)],
            "counties": sorted(cds_of.get(mid, set())),
            "pop_series": {y: v for y, v in sorted(ser.items()) if int(y) >= SERIES_FROM and int(y) <= int(GROWTH_END)} if ser else None,
            "_fips": fips_list[0],
        })
    cities.sort(key=lambda c: -c["population"])

    taken: set[int] = set()
    snapped, moved, shared = [], [], []
    for c in cities:
        state = state_index.get(c.pop("_fips"), -1)
        cell = c["cell"]
        if cell < 0 or owner[cell] < 0:
            cell = nearest_land(grid, owner, max(cell, 0), c["x"], c["y"], state)
            snapped.append(c["name"])
        if cell in taken:
            # a free neighbouring hex, at most one ring out: further than that the city is drawn tens of km from where
            # it is (Port Hope 73 km away), so it shares the hex instead (its banner stands at its real point)
            alt = free_cell(grid, owner, taken, cell, c["x"], c["y"], state, max_rings=1)
            if alt is not None and math.dist(grid.center(*grid.col_row(alt)), (c["x"], c["y"])) > MOVE_MAX_KM:
                alt = None  # the free neighbour is on the far side: its tile would stand over 40 km from the city
            if alt is None:
                shared.append(c["name"])
            else:
                cell = alt
                moved.append(c["name"])
        taken.add(cell)
        c["cell"] = cell
        cells = votes.get(c["id"], set()) | {cell}
        c["footprint"] = sorted(cells)
    add_ranks(cities)
    exports_note = add_exports(cities)
    crime_note = add_crime(cities)
    add_dwellings(cities)
    print(f"    {len(cities)} cities ({sum(c['metro'] for c in cities)} CMAs); GDP estimated for {len(est_gdp)} CAs")
    for label, items in (("without census data", no_data), ("snapped off water/foreign cells", snapped),
                         ("moved to a free neighbouring cell", moved), ("still sharing a cell", shared),
                         ("without GDP", [c["name"] for c in cities if c["gdp"] is None])):
        if items:
            print(f"    {len(items)} {label}: {', '.join(items[:8])}{' …' if len(items) > 8 else ''}")

    nat = census.get("canada:01", {})
    yr = str(gdp["pr_year"])
    # Table 36-10-0711 has no Canada row: the nation is the sum of the 13 provinces and territories.
    prows = [v.get(yr, {}) for k, v in gdp["provinces"].items() if k.startswith("pr:")]
    nrow = {k: (sum(r[k] for r in prows) if prows and all(r.get(k) is not None for r in prows) else None)
            for k in ["total", *GDP_INDUSTRIES]}
    nation = economy(nat, {"total": nrow.get("total"), "year": int(yr),
                           "by_industry": {k: nrow.get(k) for k in GDP_INDUSTRIES}, "estimated": None})
    nation["growth"] = growth_of(pop.get("canada:01"))
    # Canada's GDP in the CMA table's years, so a city's share compares like with like (CMA GDP ends a year earlier).
    nation["gdp_by_year"] = {y: round(v) for y, v in sorted((gdp["cma"].get("canada:01") or {}).items())}
    nation["growth_years"] = [int(GROWTH_START), int(GROWTH_END)]
    write_web("cities.json", cities)
    write_web("nation.json", {
        "vintage": census_payload["vintage"],
        "year": 2021,
        "growth_end": int(GROWTH_END),
        "gdp_vintage": gdp_payload["vintage"],
        "currency": "CAD",
        "country": "Canada",
        "nation": nation,
        "yields": YIELDS,
        "industries": INDUSTRY_LABELS,
        "gdp_industries": GDP_INDUSTRIES,
        "exports": exports_note,
        "crime": crime_note,
    })
    from ..core.store import save_interim
    save_interim("_cities", {"ids": [c["id"] for c in cities]})
