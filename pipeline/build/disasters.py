"""disasters.json: Canadian Disaster Database events by census division, city and province, the costliest
disasters, and burned area (lazy-loaded by the Culture advisor; see docs/DATA_CONTRACTS.md). Also the `_hazards`
interim (per-division event counts and burned area) behind the Disasters and Wildfire lenses.

The file keeps the contract's layout so the browser code reads it unchanged: `fema` holds the event counts by
division (CDD events, not declarations), `noaa` the costliest events (CDD costs restated with the CPI), plus a
`wildfire` block (NBAC). `county_events()` is the one place that decides which division an event names, so the lens,
counties.json and this file always agree.
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

from ..core.geo import LambertConformal, MapProjection, Shape, ShapeIndex
from ..core.hexgrid import HexGrid
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, save_interim, write_web

REQUIRES = ["_world", "statcan_boundaries", "cdd", "nbac", "cities.json"]
PRODUCES = ["disasters.json", "_hazards"]

WINDOW_START = "1980-01-01"
COST_MIN = 500e6  # costliest-events list: TOTAL_COST at least this, in dollars of the latest CPI year
MAX_PROVINCES = 2  # an event naming more provinces than this counts for the provinces only
RECENT_DAYS = 365

TYPES = [
    {"id": "hurricane", "name": "Hurricanes & tropical storms", "codes": ["HU"]},
    {"id": "flood", "name": "Floods & storm surges", "codes": ["FL", "SS"]},
    {"id": "fire", "name": "Wildfires", "codes": ["WF"]},
    {"id": "severe_storm", "name": "Severe storms & tornadoes", "codes": ["ST", "TO", "SO"]},
    {"id": "winter", "name": "Winter storms & cold", "codes": ["SW", "CE"]},
    {"id": "other", "name": "Other (drought, heat, landslides, avalanches, earthquakes, …)", "codes": []},
]
TYPE_IDS = [t["id"] for t in TYPES]
_TYPE_OF = {c: t["id"] for t in TYPES for c in t["codes"]}

RULE = ("Natural disasters in the Canadian Disaster Database (meteorological, hydrological and geological events; "
        "epidemics, pandemics and infestations, technological incidents and conflicts excluded) that started on or "
        f"after {WINDOW_START[:4]}. An event names a census division when its mapped area (a CDD polygon) covers "
        "one of the division's map hexes, or when its CDD point lies inside the division, in either case only in a "
        "province the event lists. Points given only in whole degrees (rough regional centres) and events listing more than "
        f"{MAX_PROVINCES} provinces count for their provinces only. One count per event. The CDD records "
        "significant events only (10+ deaths, 100+ people affected, a call for assistance, or damage beyond a "
        "community's means), so a count is a record of reported disasters, not a measure of risk.")
CITY_RULE = ("Events (same selection) whose CDD point lies inside the city's census metropolitan area or "
             "agglomeration, whose polygon covers its centre, or whose PLACE text names it (census metropolitan "
             "areas only, in a province the event lists).")
COST_RULE = (f"Natural disasters (same types as above, any year) whose CDD total cost, restated with the annual "
             "consumer price index (Statistics Canada 18-10-0005) in dollars of {cpi_year}, is at least "
             f"C${COST_MIN / 1e6:,.0f} million. CDD costs are in dollars of the event year, gathered from many "
             "sources without a common standard, and preliminary for recent events. A province's figure is the "
             "whole cost of each event that touched it: events span provinces, so never add provinces together.")
WILDFIRE_RULE = ("Burned area from the National Burned Area Composite. By province: NBAC's yearly burned area "
                 "(adjusted hectares) by agency; Parks Canada (PC) and National Defence (DND) lands are reported "
                 "apart from their province. By division: 250 m cells whose most recent burn falls in {y0}–{y1} "
                 "(burned at least once in the window; a reburn counts once), grouped in 2.5 km blocks and given "
                 "to the division holding each block's centre; share = that area over the division's land area.")


def event_type(code: str | None) -> str:
    return _TYPE_OF.get(code or "", "other")


def selected(e: dict, start: str | None = WINDOW_START) -> bool:
    if e.get("group") != "Natural" or e.get("subgroup") == "Biological" or not e.get("provinces"):
        return False
    return bool(e.get("start")) and (start is None or e["start"] >= start)


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z]+", " ", s).strip()


class Locator:
    """Which census divisions and cities an event names (see RULE and CITY_RULE)."""

    def __init__(self, world: dict, bounds: dict):
        self.geoids = world["counties"]
        abbr = {s["fips"]: s["abbr"] for s in bounds["states"]}
        self.cd_state = {c["geoid"]: abbr.get(c["state_fips"]) for c in bounds["counties"]}
        self.cd_shapes = [Shape([[tuple(p) for p in r] for r in c["rings"]]) for c in bounds["counties"]]
        self.cd_ids = [c["geoid"] for c in bounds["counties"]]
        self.cd_index = ShapeIndex(self.cd_shapes, cell_km=1.0)  # lon/lat degrees
        self.metros = bounds["metros"]
        self.m_shapes = [Shape([[tuple(p) for p in r] for r in m["rings"]]) for m in self.metros]
        self.m_index = ShapeIndex(self.m_shapes, cell_km=1.0)
        self.m_state = [abbr.get(m["state_fips"]) for m in self.metros]
        self.m_centre = []
        for s in self.m_shapes:
            big = max(s.rings, key=len, default=None)
            self.m_centre.append((sum(p[0] for p in big) / len(big), sum(p[1] for p in big) / len(big)) if big else None)
        self.m_names = []
        for m in self.metros:
            parts = [_norm(p) for p in re.split(r"\s+-\s+", re.sub(r"\(.*?\)", "", m["name"]))] if m.get("type") == "B" else []
            self.m_names.append([p for p in parts if len(p) >= 4])
        # Hex centres in lon/lat, with their division, for polygon events.
        proj = MapProjection(**world["projection"])
        grid = HexGrid(**world["grid"])
        self.cells = []
        for i, (o, ci) in enumerate(zip(world["owner"], world["county"])):
            if o >= 0 and ci >= 0:
                lon, lat = proj.inverse(*grid.center(*grid.col_row(i)))
                self.cells.append((lon, lat, self.geoids[ci]))

    def counties(self, e: dict) -> set[str]:
        g = e.get("geometry")
        if not g or len(e["provinces"]) > MAX_PROVINCES:
            return set()
        if g["type"] == "polygon":
            shape = Shape([[tuple(p) for p in r] for r in g["rings"]])
            # A polygon counts only inside the provinces the event lists (some CDD polygons are misplaced).
            return {cd for lon, lat, cd in self.cells if self.cd_state.get(cd) in e["provinces"] and shape.contains(lon, lat)}
        if g.get("coarse"):
            return set()
        k = self.cd_index.locate(g["lon"], g["lat"])
        if k < 0:
            return set()
        cd = self.cd_ids[k]
        return {cd} if self.cd_state.get(cd) in e["provinces"] else set()

    def cities(self, e: dict) -> set[str]:
        out = set()
        g = e.get("geometry")
        if g and len(e["provinces"]) <= MAX_PROVINCES:
            if g["type"] == "polygon":
                shape = Shape([[tuple(p) for p in r] for r in g["rings"]])
                out |= {self.metros[k]["id"] for k, c in enumerate(self.m_centre)
                        if c and self.m_state[k] in e["provinces"] and shape.contains(*c)}
            elif not g.get("coarse"):
                k = self.m_index.locate(g["lon"], g["lat"])
                if k >= 0 and self.m_state[k] in e["provinces"]:
                    out.add(self.metros[k]["id"])
        place = f" {_norm(e.get('place') or '')} "
        for k, names in enumerate(self.m_names):
            if self.m_state[k] in e["provinces"] and any(f" {n} " in place for n in names):
                out.add(self.metros[k]["id"])
        return out


def county_events(cdd: dict, world: dict, bounds: dict, loc: Locator | None = None) -> dict[str, dict]:
    """CDUID → {"total", <type id>: n, "last_date"} for every division on the map (0 = none recorded)."""
    loc = loc or Locator(world, bounds)
    out = {g: {"total": 0, **{t: 0 for t in TYPE_IDS}, "last_date": None} for g in world["counties"]}
    for e in cdd["events"]:
        if not selected(e):
            continue
        t = event_type(e["type"])
        for g in loc.counties(e):
            if g in out:
                rec = out[g]
                rec["total"] += 1
                rec[t] += 1
                if rec["last_date"] is None or e["start"] > rec["last_date"]:
                    rec["last_date"] = e["start"]
    return out


def burned_by_county(nbac: dict, bounds: dict) -> tuple[dict[str, float], float, float, dict[str, list[float]]]:
    """CDUID → hectares burned at least once in the NBAC window; the unattributed and total hectares; and CDUID →
    hectares burned at least once since each of the raster's window starts (the wildfire time slider)."""
    r = nbac["raster"]
    lcc = LambertConformal()
    shapes = [Shape([[tuple(v / 1000 for v in lcc(*p)) for p in ring] for ring in c["rings"]])
              for c in bounds["counties"]]
    index = ShapeIndex(shapes, cell_km=50.0)
    ids = [c["geoid"] for c in bounds["counties"]]
    (x0, y0), (sx, sy), n = r["origin"], r["cell_m"], r["bin"]
    starts = r.get("since_starts") or []
    out, lost, total = defaultdict(float), 0.0, 0.0
    since = defaultdict(lambda: [0.0] * len(starts))
    for bx, by, win, _ever, *rest in r["bins"]:
        x = (x0 + (bx * n + n / 2) * sx) / 1000
        y = (y0 - (by * n + n / 2) * sy) / 1000
        cell_ha = r["cell_ha"] / lcc.scale(x * 1000, y * 1000) ** 2  # Lambert conformal is not equal-area
        k = index.locate(x, y)
        if k >= 0 and rest:
            acc = since[ids[k]]
            for t, c in enumerate(rest[0]):
                acc[t] += c * cell_ha
        if not win:
            continue
        ha = win * cell_ha
        total += ha
        if k < 0:
            lost += ha
        else:
            out[ids[k]] += ha
    return out, lost, total, since


def _title(e: dict) -> str:
    when = date.fromisoformat(e["start"]).strftime("%B %Y")
    return f"{e.get('type_name') or 'Disaster'}, {e.get('place') or ', '.join(e['provinces'])} ({when})"


def build() -> None:
    world = load_interim("_world")
    bounds = load_interim("statcan_boundaries")
    cdd_payload, nbac_payload = load_interim_payload("cdd"), load_interim_payload("nbac")
    cdd, nbac = cdd_payload["data"], nbac_payload["data"]
    loc = Locator(world, bounds)
    counties = world["counties"]
    as_of = cdd["latest_start"]

    per = county_events(cdd, world, bounds, loc)
    cols = ["geoid", "total", *TYPE_IDS, "last_date"]
    rows = [[g, *(per[g][c] for c in cols[1:])] for g in counties]

    cpath = WEB_DATA / "cities.json"
    city_ids = [c["id"] for c in json.loads(cpath.read_text())] if cpath.exists() else [m["id"] for m in bounds["metros"]]
    per_city = {c: {"total": 0, **{t: 0 for t in TYPE_IDS}, "last_date": None} for c in city_ids}

    states: dict[str, dict] = {}
    recent = []
    cutoff = (date.fromisoformat(as_of) - timedelta(days=RECENT_DAYS)).isoformat()
    n_sel = 0
    for e in cdd["events"]:
        if not selected(e):
            continue
        n_sel += 1
        t = event_type(e["type"])
        mapped = loc.counties(e)
        mapped_states = {loc.cd_state.get(g) for g in mapped}
        for p in e["provinces"]:
            s = states.setdefault(p, {"total": 0, "statewide": 0, "by_type": {k: 0 for k in TYPE_IDS}})
            s["total"] += 1
            s["by_type"][t] += 1
            s["statewide"] += 0 if p in mapped_states else 1
        for c in loc.cities(e):
            if c in per_city:
                rec = per_city[c]
                rec["total"] += 1
                rec[t] += 1
                if rec["last_date"] is None or e["start"] > rec["last_date"]:
                    rec["last_date"] = e["start"]
        if e["start"] >= cutoff:
            recent.append({"disaster": e["id"], "type": t, "incident_type": e.get("type_name"),
                           "title": e.get("place") or "", "date": e["start"], "state": e["provinces"][0],
                           "states": e["provinces"], "counties": sorted(mapped), "statewide": not mapped,
                           "areas": len(mapped)})
    recent.sort(key=lambda r: (r["date"], r["disaster"]), reverse=True)
    ccols = ["id", "total", *TYPE_IDS, "last_date"]
    crow = [[c, *(per_city[c][k] for k in ccols[1:])] for c in city_ids]

    # Costliest natural disasters (any year), CPI-restated.
    cpi_year = cdd["cpi_year"]
    costly = [e for e in cdd["events"] if selected(e, None) and (e.get("total_cost_adj") or 0) >= COST_MIN]
    ev_out = [{"id": e["id"], "name": _title(e), "type": event_type(e["type"]), "type_name": e.get("type_name"),
               "begin": e["start"], "states": e["provinces"], "cost_cad": e["total_cost_adj"],
               "cost_cad_nominal": e["total_cost"], "deaths": e["dead"]} for e in costly]
    ev_out.sort(key=lambda e: -e["cost_cad"])
    y0 = min((int(e["begin"][:4]) for e in ev_out), default=int(as_of[:4]))
    y1 = int(as_of[:4])
    by_year = defaultdict(lambda: [0, 0.0])
    cstates: dict[str, dict] = {}
    for e in ev_out:
        y = by_year[int(e["begin"][:4])]
        y[0] += 1
        y[1] += e["cost_cad"]
        for p in e["states"]:
            s = cstates.setdefault(p, {"count": {k: 0 for k in TYPE_IDS}, "cost_cad": {k: 0 for k in TYPE_IDS}})
            s["count"][e["type"]] += 1
            s["cost_cad"][e["type"]] += e["cost_cad"]
    costliest_doc = {
        "years": [y0, y1], "final": False, "unit": f"CAD, {cpi_year} dollars (CPI-adjusted)",
        "threshold_cad": COST_MIN, "cpi_year": cpi_year,
        "rule": COST_RULE.format(cpi_year=cpi_year),
        "types": [{"id": t["id"], "name": t["name"]} for t in TYPES],
        "states": dict(sorted(cstates.items())),
        "national": {
            "events": len(ev_out), "cost_cad": sum(e["cost_cad"] for e in ev_out),
            "deaths": int(sum(e["deaths"] for e in ev_out if e["deaths"] is not None)),
            "by_year": [{"year": y, "events": by_year[y][0], "cost_cad": by_year[y][1]} for y in range(y0, y1 + 1)],
            "costliest": ev_out[:10],
        },
        "events": ev_out,
    }

    # Wildfire: NBAC yearly by agency, and burned area by division.
    wy0, wy1 = nbac["window"]
    stats = nbac["by_year_admin_ha"]
    agencies = sorted({k for v in stats.values() for k in v if k != "CANADA"})
    burned, lost, total_ha, since = burned_by_county(nbac, bounds)
    starts = nbac["raster"].get("since_starts") or []
    land = {c["geoid"]: c.get("land_km2") for c in bounds["counties"]}
    wildfire = {
        "years": [int(min(stats)), int(max(stats))], "window": [wy0, wy1], "unit": "hectares",
        "rule": WILDFIRE_RULE.format(y0=wy0, y1=wy1),
        "agencies": {"PC": "Parks Canada", "DND": "National Defence"},
        "states": {a: {"window_ha": round(sum(stats[str(y)].get(a, 0) for y in range(wy0, wy1 + 1) if str(y) in stats)),
                       "by_year": [round(stats[y].get(a, 0)) for y in sorted(stats)]} for a in agencies},
        "national": {"by_year": [{"year": int(y), "burned_ha": round(v.get("CANADA", 0))} for y, v in sorted(stats.items())],
                     "window_ha": round(sum(stats[str(y)].get("CANADA", 0) for y in range(wy0, wy1 + 1) if str(y) in stats)),
                     "burned_once_ha": round(total_ha), "off_division_ha": round(lost)},
    }

    hz = {}
    for g in counties:
        ha = round(burned.get(g, 0.0), 1)
        lk = land.get(g)
        hz[g] = {"events": per[g]["total"], "burned_ha": ha,
                 "burned_share": round(min(1.0, ha / (lk * 100)), 4) if lk else None,
                 "burned_share_since": [round(min(1.0, v / (lk * 100)), 4) for v in since.get(g, [0.0] * len(starts))]
                 if lk and starts else None}
    save_interim("_hazards", {
        "counties": hz,
        "rules": {"events": RULE, "burned": WILDFIRE_RULE.format(y0=wy0, y1=wy1)},
        "window": {"events": [WINDOW_START, as_of], "burned": [wy0, wy1]},
        "since_starts": starts, "since_end": wy1,
    }, vintage=f"{cdd_payload['vintage']}; {nbac_payload['vintage']}")

    write_web("disasters.json", {
        "version": 1,
        "vintage": {"cdd": cdd_payload["vintage"], "nbac": nbac_payload["vintage"],
                    "cpi": f"Consumer price index, annual average, {cpi_year}"},
        "sources": ["cdd", "nbac"],
        "fema": {
            "window": [WINDOW_START, as_of], "as_of": as_of, "rule": RULE,
            "types": [{"id": t["id"], "name": t["name"], "incident_types": t["codes"]} for t in TYPES],
            "counties": {"columns": cols, "rows": rows},
            "cities": {"columns": ccols, "rows": crow, "rule": CITY_RULE},
            "states": dict(sorted(states.items())),
            "recent_days": RECENT_DAYS, "recent": recent,
        },
        "noaa": costliest_doc,
        "wildfire": wildfire,
    })
    hit = sum(1 for r in rows if r[1])
    top = max(rows, key=lambda r: r[1])
    print(f"    {n_sel} natural events since {WINDOW_START[:4]}; {hit} of {len(rows)} divisions named at least once "
          f"(most: {top[0]} with {top[1]}); {sum(1 for r in crow if r[1])} cities; {len(recent)} in the last "
          f"{RECENT_DAYS} days; {len(ev_out)} events ≥ C${COST_MIN / 1e6:.0f}M ({cpi_year} $); "
          f"{total_ha / 1e6:.1f} Mha burned {wy0}–{wy1} ({lost / 1e3:.0f} kha outside divisions)")


# ---------------------------------------------------------------- check


def check(web_dir) -> list[tuple[str, str]]:
    web_dir = Path(web_dir)
    path = web_dir / "disasters.json"
    if not path.exists():
        return [("NOTE", "disasters.json not built (optional; run: python -m pipeline build disasters)")]
    out = []
    fail = lambda m: out.append(("FAIL", f"disasters.json: {m}"))
    doc = json.loads(path.read_text())
    for k in ("version", "vintage", "sources", "fema", "noaa", "wildfire"):
        if k not in doc:
            fail(f"missing key {k!r}")
    if any(lv == "FAIL" for lv, _ in out):
        return out
    ev, costly = doc["fema"], doc["noaa"]
    try:
        world = json.loads((web_dir / "world.json").read_text())
        geoids = [c.get("geoid") if isinstance(c, dict) else c for c in world.get("counties") or []] or None
    except (OSError, ValueError):
        geoids = None
    cols, rows = ev.get("counties", {}).get("columns"), ev.get("counties", {}).get("rows")
    type_ids = [t.get("id") for t in ev.get("types", [])]
    if cols != ["geoid", "total", *type_ids, "last_date"]:
        fail(f"fema.counties.columns {cols} do not match the types")
    elif not isinstance(rows, list):
        fail("fema.counties.rows missing")
    else:
        if isinstance(geoids, list) and [r[0] for r in rows] != geoids:
            fail("fema.counties rows are not in world.json counties order")
        bad = [r[0] for r in rows if len(r) != len(cols) or not all(isinstance(v, int) and v >= 0 for v in r[1:-1])
               or sum(r[2:-1]) != r[1] or (r[-1] is not None and not isinstance(r[-1], str))]
        if bad:
            fail(f"{len(bad)} division rows malformed or with types not summing to total (e.g. {bad[:3]})")
        else:
            out.append(("PASS", f"CDD events: {len(rows)} divisions, {sum(1 for r in rows if r[1])} named at least "
                                f"once, window {ev.get('window')}, {len(ev.get('recent', []))} in the last year"))
    for st, v in (ev.get("states") or {}).items():
        if sum(v.get("by_type", {}).values()) != v.get("total"):
            fail(f"fema.states.{st}: by_type does not sum to total")
            break
    recent = ev.get("recent", [])
    if [r.get("date") for r in recent] != sorted((r.get("date") for r in recent), reverse=True):
        fail("fema.recent is not newest first")
    nat = costly.get("national", {})
    if not nat.get("by_year"):
        fail("noaa.national.by_year missing")
    elif sum(y["events"] for y in nat["by_year"]) != nat.get("events"):
        fail("noaa.national.by_year events do not sum to national.events")
    else:
        out.append(("PASS", f"costliest disasters: {nat['events']} events ≥ C${costly.get('threshold_cad', 0) / 1e6:,.0f}M "
                            f"{costly.get('years')}, ${nat['cost_cad'] / 1e9:,.1f}B ({costly.get('unit')})"))
    wf = doc["wildfire"].get("national", {})
    if not wf.get("by_year"):
        fail("wildfire.national.by_year missing")
    else:
        out.append(("PASS", f"wildfire: {wf.get('burned_once_ha', 0) / 1e6:.1f} Mha burned at least once "
                            f"{doc['wildfire'].get('window')}"))
    size = path.stat().st_size
    out.append(("PASS" if size < 600_000 else "NOTE", f"disasters.json is {size / 1e3:.0f} kB (lazy-loaded)"))
    return out
