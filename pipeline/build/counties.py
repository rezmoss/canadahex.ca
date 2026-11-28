"""Census divisions ("counties" in the data contract): one row per division for the Explorer (column-oriented).

The metrics are the division values behind the lenses (same census profile, see lenses.py), plus land area and
density, land-cover shares averaged over the division's hex samples and the cities.json id of the CMA/CA that
covers most of it.
"""

from __future__ import annotations

import json
from collections import Counter

from ..core.geo import MapProjection
from ..core.hexgrid import HexGrid
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web
from .cities import nearest_land
from .lenses import COUNTY_LENSES, DISASTERS_NOTE, FAITH_CATEGORIES, FAITH_NOTE, WILDFIRE_NOTE, faith_values, hazards

REQUIRES = ["_world", "statcan_boundaries", "statcan_census", "cities.json", "_hazards"]
PRODUCES = ["counties.json"]

# Output key → lens id (lenses.COUNTY_LENSES): the lens supplies formula and metadata.
METRICS = {
    "income": "income", "poverty": "poverty", "unemployment": "unemployment", "rent_burden": "rent_burden",
    "median_age": "age", "foreign_born": "foreign_born", "recent_immigrants": "recent_immigrants",
    "visible_minority": "visible_minority", "indigenous": "indigenous", "french": "french", "bilingual": "bilingual",
    "bachelors": "bachelors", "commute": "commute", "transit": "transit", "homeownership": "homeownership",
}
LAND = {
    "forest": ("forest", "Forest", "Share of the division's land covered by forest (2020 Land Cover of Canada)"),
    "crop": ("crop", "Cropland", "Share of the division's land in cropland (2020 Land Cover of Canada)"),
    "developed": ("developed", "Built-up", "Share of the division's land classed as urban (2020 Land Cover of Canada)"),
    "tundra": ("tundra", "Tundra", "Share of the division's land that is polar tundra (2020 Land Cover of Canada)"),
}
LAND_NOTE = (", averaged over the hex samples that fall in the division (each hex's share counted once per sample). "
             "Null for small divisions that no sample hits.")
CD_TYPES = {"CDR": "Census division", "CTY": "County", "DIS": "District", "DM": "District municipality",
            "MRC": "Regional county municipality", "RD": "Regional district", "REG": "Region", "RM": "Regional municipality",
            "TER": "Territory", "TÉ": "Territory (équivalent)", "UC": "United counties", "DR": "District"}


def _field(key, label, fmt, unit, higher_is, source, description):
    return {"key": key, "label": label, "format": fmt, "unit": unit, "higher_is": higher_is,
            "source": source, "description": description}


def _text(desc: str) -> str:
    return desc.replace(", weighted by population", "").replace(" A hex mixing several divisions shows the "
                                                                    "population-weighted mean of their medians, an approximation of the true median.", "")


def fields() -> list[dict]:
    out = [
        _field("geoid", "CDUID", "text", None, "neutral", "statcan_boundaries", "4-digit census division code (province + division)."),
        _field("name", "Division", "text", None, "neutral", "statcan_boundaries", "Census division name (county, regional district, MRC, region...)."),
        _field("state", "Province / territory", "text", None, "neutral", "statcan_boundaries", "Province or territory abbreviation."),
        _field("population", "Population", "int", "people", "neutral", "statcan_census", "Population, 2021 Census."),
        _field("land_km2", "Land area", "km2", "km²", "neutral", "statcan_boundaries", "Land area (2021 boundary file)."),
        _field("density", "Density", "float", "people / km²", "neutral", "statcan_census", "Residents per km² of land."),
    ]
    for key, lid in METRICS.items():
        meta = COUNTY_LENSES[lid][1]
        out.append(_field(key, meta["name"], meta["format"], meta["unit"], meta["higher_is"], "statcan_census", _text(meta["description"])))
    for key, (_, label, desc) in LAND.items():
        out.append(_field(key, label, "pct", "share of land", "neutral", "landcover", desc + LAND_NOTE))
    out.append(_field("cbsa", "CMA / CA", "text", None, "neutral", "statcan_boundaries",
                      "cities.json id of the CMA or CA that covers most of the division's sample points; null if none."))
    out.append(_field("cell", "Map hex", "int", None, "neutral", "statcan_boundaries",
                      "A representative land hex: the one nearest the division's centre."))
    cats = "; ".join(f"{c['id']} = {c['name']}" for c in FAITH_CATEGORIES)
    out.append(_field("faith", "Faith", "pct", "share reporting a religion", "neutral", "statcan_census",
                      "Share of residents who reported a religion (2021 Census). " + FAITH_NOTE))
    out.append(_field("faith_tradition", "Largest tradition", "text", None, "neutral", "statcan_census",
                      f"The religious group with the most people ({cats}). " + FAITH_NOTE))
    out.append(_field("disasters", "Disasters", "int", "natural disaster events", "bad", "cdd",
                      "Natural disasters in the Canadian Disaster Database that touched the division. " + DISASTERS_NOTE))
    out.append(_field("wildfire", "Wildfire", "pct", "share of land burned", "bad", "nbac",
                      "Share of the division's land burned by wildfire since 2015 (National Burned Area Composite). " + WILDFIRE_NOTE))
    return out


def _round(v, fmt):
    if v is None:
        return None
    if fmt == "pct":
        return round(v, 4)
    if fmt == "usd":
        return round(v)
    return round(v, 1) if abs(v) < 1000 else round(v)


def build() -> None:
    world = load_interim("_world")
    bounds = load_interim("statcan_boundaries")
    payload = load_interim_payload("statcan_census")
    census = payload["data"]["geos"]
    cities = json.loads((WEB_DATA / "cities.json").read_text())
    proj, grid, owner = MapProjection(**world["projection"]), HexGrid(**world["grid"]), world["owner"]
    state_idx = {fips: k for k, fips in enumerate(world["states"])}
    meta = {d["geoid"]: d for d in bounds["counties"]}
    abbr = {s["fips"]: s["abbr"] for s in bounds["states"]}

    # Division → CMA/CA: the city whose footprint holds most of the division's sample points.
    cell_city = {}
    for c in cities:
        for cell in c["footprint"]:
            cell_city.setdefault(cell, c["id"])
    votes = [Counter() for _ in world["counties"]]
    land_sum = [Counter() for _ in world["counties"]]
    land_n = Counter()
    pct, cover = world["pct"], world["cover"]
    for cell, s in enumerate(world["county_samples"]):
        if not s or owner[cell] < 0:
            continue
        for k in s:
            if k < 0:
                continue
            if cell in cell_city:
                votes[k][cell_city[cell]] += 1
            if cover[cell]:
                land_n[k] += 1
                for key, (pk, _, _) in LAND.items():
                    land_sum[k][key] += pct[pk][cell]

    def rep_cell(geoid):
        d = meta.get(geoid)
        pts = [p for r in d["rings"] for p in r] if d else []
        if not pts:
            return None
        x, y = proj(sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
        c = nearest_land(grid, owner, max(grid.cell_at(x, y), 0), x, y, state_idx.get(geoid[:2], -9))
        return c if c >= 0 else None

    hz = hazards()
    per = hz["data"]["counties"] if hz else {}
    fs = fields()
    columns = [f["key"] for f in fs]
    fmt = {f["key"]: f["format"] for f in fs}
    rows = []
    for k, geoid in enumerate(world["counties"]):
        rec = census.get(f"cd:{geoid}", {})
        d = meta.get(geoid, {})
        pop = rec.get("population")
        area = rec.get("land_km2") or d.get("land_km2")
        share, cats = faith_values(rec)
        trad = max(cats, key=cats.get) if cats and max(cats.values()) > 0 else None
        name = d.get("name") or rec.get("name")
        row = {
            "geoid": geoid, "name": name, "state": abbr.get(geoid[:2]),
            "population": round(pop) if pop is not None else None,
            "land_km2": round(area, 1) if area else None,
            "density": round(pop / area, 1) if pop is not None and area else None,
            **{key: _round(COUNTY_LENSES[lid][0](rec), fmt[key]) if rec else None for key, lid in METRICS.items()},
            **{key: (round(land_sum[k][key] / land_n[k] / 100, 4) if land_n[k] else None) for key in LAND},
            "cbsa": votes[k].most_common(1)[0][0] if votes[k] and votes[k].most_common(1)[0][1] * 2 > sum(1 for x in world["county_samples"] for y in x if y == k) else None,
            "cell": rep_cell(geoid),
            "faith": round(share, 4) if share is not None else None,
            "faith_tradition": trad,
            "disasters": per.get(geoid, {}).get("events"),
            "wildfire": per.get(geoid, {}).get("burned_share"),
        }
        rows.append([row[c] for c in columns])
    write_web("counties.json", {"vintage": payload["vintage"], "fields": fs, "columns": columns, "rows": rows})
    print(f"    {len(rows)} divisions, {sum(1 for r in rows if r[columns.index('cbsa')])} mostly inside a CMA/CA")
