"""Lenses = per-hex map overlays built from census-division data (and land cover).

Each Canadian hex is sampled at 7 points (see world.py). A census division's population is spread over the hexes
in proportion to how many of all its sample points fall in each hex, so every division's people are counted exactly
once. Divisions that no sample point hits are added in full to the hex holding their centre (or the nearest land
hex). Density = people ÷ the hex's land area; every other division lens is the mean of the divisions in the hex,
weighted by those people.
"""

from __future__ import annotations

import math
from collections import Counter

from ..core.geo import MapProjection
from ..core.hexgrid import HexGrid
from ..core.store import load_interim, load_interim_payload, write_web
from .cities import nearest_land

REQUIRES = ["_world", "statcan_boundaries", "statcan_census", "statcan_popest", "statcan_crime", "_hazards",
            "_election_hex", "cities.json", "ised_broadband"]
PRODUCES = ["lenses.json", "_county_weights"]

GROUPS = [
    {"id": "people", "name": "People"},
    {"id": "prosperity", "name": "Prosperity"},
    {"id": "knowledge", "name": "Knowledge"},
    {"id": "life", "name": "Daily life"},
    {"id": "faith", "name": "Faith"},
    {"id": "politics", "name": "Politics"},
    {"id": "hazards", "name": "Hazards"},
    {"id": "land", "name": "Land"},
]
SRC = "statcan_census"
CENSUS = "2021 Census"


def nice(v: float, up: bool) -> float:
    if v == 0:
        return 0
    mag = 10 ** (math.floor(math.log10(abs(v))) - 1)
    return round((math.ceil if up else math.floor)(v / mag) * mag, 10)


def percentile_domain(values: list, log: bool) -> list[float] | None:
    vals = sorted(v for v in values if v is not None and (v > 0 or not log))
    if not vals:
        return None
    lo, hi = vals[int(0.02 * (len(vals) - 1))], vals[int(0.98 * (len(vals) - 1))]
    lo, hi = nice(lo, False), nice(hi, True)
    return [lo, hi] if hi > lo else [lo, nice(vals[-1], True)]


DOMAIN_NOTE = " Colours span the 2nd–98th percentile of hexes; values beyond are drawn at the end colours."


def _pct(key):
    return lambda r: r.get(key)


# Division lenses: id → (division value from the census profile, lens metadata).
COUNTY_LENSES = {
    "income": (_pct("median_income"), {
        "group": "prosperity", "name": "Income", "icon": "l-income", "emoji": "💵",
        "unit": "median household total income, $", "format": "usd", "scale": "linear", "higher_is": "good",
        "ramp": ["#3a1c0b", "#7a4413", "#b8781f", "#e3b23c", "#f6e27f", "#fffbe0"],
        "description": f"Median total income of households in 2020 ({CENSUS}, 100% data from tax records), weighted by population."}),
    "poverty": (_pct("poverty"), {
        "group": "prosperity", "name": "Low income", "icon": "l-poverty", "emoji": "🥣",
        "unit": "share of people in low income (LIM-AT)", "format": "pct", "scale": "linear", "higher_is": "bad",
        "ramp": ["#03051a", "#4c1d4b", "#a11a5b", "#e83f3f", "#f69c73", "#faebdd"],
        "description": f"Prevalence of low income after tax: people in households with less than half the national "
        f"median adjusted after-tax income (LIM-AT, 2020 incomes; {CENSUS}). The 2020 figure is lowered by pandemic "
        "benefits."}),
    "unemployment": (_pct("unemployment"), {
        "group": "prosperity", "name": "Unemployment", "icon": "l-poverty", "emoji": "📉",
        "unit": "unemployment rate", "format": "pct", "scale": "linear", "higher_is": "bad",
        "ramp": ["#0d1321", "#1d2d50", "#3e4f8a", "#8a6fb0", "#d79bc0", "#fbe3ec"],
        "description": f"Unemployed ÷ labour force, residents 15+, in the census reference week of May 2021 "
        f"({CENSUS}; pandemic conditions)."}),
    "rent_burden": (_pct("rent_burden"), {
        "group": "prosperity", "name": "Unaffordable housing", "icon": "l-home", "emoji": "🏠",
        "unit": "households spending 30%+ of income on shelter", "format": "pct", "scale": "linear", "higher_is": "bad",
        "ramp": ["#0b2a2e", "#165a5c", "#2f8f83", "#7cc29a", "#d4ecb0", "#ffffe0"],
        "description": f"Share of households spending 30% or more of their total income on shelter costs ({CENSUS})."}),
    "age": (_pct("median_age"), {
        "group": "people", "name": "Median age", "icon": "l-age", "emoji": "🎂",
        "unit": "years", "format": "years", "scale": "linear", "higher_is": "neutral",
        "ramp": ["#00224e", "#35456c", "#666970", "#948e77", "#c8b866", "#fee838"],
        "description": f"Median age of residents ({CENSUS}). A hex mixing several divisions shows the population-weighted "
        "mean of their medians, an approximation of the true median."}),
    "foreign_born": (_pct("immigrants_share"), {
        "group": "people", "name": "Immigrants", "icon": "l-foreign-born", "emoji": "🌍",
        "unit": "share of residents who are immigrants", "format": "pct", "scale": "linear", "higher_is": "neutral",
        "ramp": ["#0b0405", "#382a54", "#395d9c", "#3497a9", "#60ceac", "#def5e5"],
        "description": f"Share of residents who are, or have ever been, landed immigrants or permanent residents ({CENSUS})."}),
    "recent_immigrants": (_pct("recent_immigrants_share"), {
        "group": "people", "name": "Newcomers", "icon": "l-foreign-born", "emoji": "🧳",
        "unit": "share of residents who immigrated 2016–2021", "format": "pct", "scale": "linear", "higher_is": "neutral",
        "ramp": ["#0b0405", "#2b2457", "#3b5aa0", "#3e98b0", "#7fd0b0", "#e8f7ea"],
        "description": f"Share of residents who became permanent residents between 2016 and 2021 ({CENSUS})."}),
    "visible_minority": (_pct("visible_minority_share"), {
        "group": "people", "name": "Visible minorities", "icon": "l-people", "emoji": "🧑‍🤝‍🧑",
        "unit": "share of residents", "format": "pct", "scale": "linear", "higher_is": "neutral",
        "ramp": ["#120b1f", "#33215a", "#5a3d8f", "#8c65b8", "#c39edb", "#f1e6f7"],
        "description": f"Share of residents who belong to a visible minority group as defined by the Employment Equity "
        f"Act (non-Caucasian in race or non-white in colour, excluding Indigenous peoples; {CENSUS})."}),
    "indigenous": (_pct("indigenous_share"), {
        "group": "people", "name": "Indigenous peoples", "icon": "l-people", "emoji": "🪶",
        "unit": "share of residents with an Indigenous identity", "format": "pct", "scale": "linear", "higher_is": "neutral",
        "ramp": ["#1a0f05", "#4a2a10", "#7d4a1d", "#b0742f", "#d9a95a", "#f7e3b0"],
        "description": f"Share of residents who identify as First Nations, Métis or Inuk (Inuit) ({CENSUS}). Some First "
        "Nations reserves were incompletely enumerated in 2021."}),
    "french": (_pct("french_mt_share"), {
        "group": "people", "name": "French", "icon": "l-people", "emoji": "🇫🇷",
        "unit": "share of residents whose mother tongue is French", "format": "pct", "scale": "linear", "higher_is": "neutral",
        "ramp": ["#0a1230", "#16306b", "#2a5aa8", "#5f8fd0", "#a8c4ea", "#eef4fc"],
        "description": f"Share of residents whose first language learned at home and still understood is French "
        f"(answers naming several languages are shared equally among them; {CENSUS})."}),
    "bilingual": (_pct("bilingual_share"), {
        "group": "knowledge", "name": "Bilingual", "icon": "l-degrees", "emoji": "🗣️",
        "unit": "share who can converse in English and French", "format": "pct", "scale": "linear", "higher_is": "neutral",
        "ramp": ["#1b0b28", "#43215f", "#6f3f8e", "#a06aae", "#cfa1c8", "#f6e3ef"],
        "description": f"Share of residents able to conduct a conversation in both English and French ({CENSUS})."}),
    "bachelors": (_pct("bachelors_share"), {
        "group": "knowledge", "name": "Degrees", "icon": "l-degrees", "emoji": "🎓",
        "unit": "adults 25–64 with a bachelor's degree or higher", "format": "pct", "scale": "linear", "higher_is": "good",
        "ramp": ["#08203e", "#0f4c81", "#2a7fc1", "#5fa8e0", "#a6d1f2", "#eaf5ff"],
        "description": f"Share of adults aged 25 to 64 whose highest qualification is a bachelor's degree or higher ({CENSUS})."}),
    "commute": (_pct("commute_minutes"), {
        "group": "life", "name": "Commute", "icon": "l-commute", "emoji": "🚗",
        "unit": "average minutes to work, one way", "format": "minutes", "scale": "linear", "higher_is": "bad",
        "ramp": ["#2b0b1e", "#5e1742", "#93275f", "#c84f7c", "#ea8fa8", "#fbd9e1"],
        "description": f"Average one-way commuting time of employed residents who commute to a usual place of work or have no fixed workplace address ({CENSUS})."}),
    "transit": (lambda r: (r["commute"]["transit"] / r["commuters"]) if r.get("commute", {}).get("transit") is not None and r.get("commuters") else None, {
        "group": "life", "name": "Transit", "icon": "l-commute", "emoji": "🚇",
        "unit": "share of commuters taking public transit", "format": "pct", "scale": "linear", "higher_is": "neutral",
        "ramp": ["#0c1420", "#1c3248", "#2e5a6e", "#4b8a8e", "#86bfa8", "#dff2d8"],
        "description": f"Share of commuters whose main mode is public transit ({CENSUS}, May 2021: transit use was still "
        "well below normal)."}),
    "homeownership": (_pct("homeownership"), {
        "group": "life", "name": "Homeowners", "icon": "l-homeownership", "emoji": "🔑",
        "unit": "households that own their home", "format": "pct", "scale": "linear", "higher_is": "neutral",
        "ramp": ["#1c1a05", "#45410f", "#76701d", "#a8a033", "#d4ce62", "#f8f6c4"],
        "description": f"Owner households ÷ all private households ({CENSUS})."}),
}

LAND_LENSES = {
    "forest": (["forest"], {"name": "Forest", "icon": "l-forest", "emoji": "🌲",
                            "ramp": ["#0b1f0f", "#14401c", "#1f6b2b", "#3a9443", "#7fc07a", "#d5efcd"],
                            "description": "Share of the hex's land covered by needleleaf, broadleaf or mixed forest (2020 Land Cover of Canada)."}),
    "farmland": (["crop", "pasture"], {"name": "Farmland", "icon": "l-farmland", "emoji": "🚜",
                                       "ramp": ["#141d05", "#2f4510", "#557019", "#84a02a", "#b8cf55", "#eef7b8"],
                                       "description": "Share of the hex's land in cropland (2020 Land Cover of Canada)."}),
    "developed": (["developed"], {"name": "Built-up", "icon": "l-developed", "emoji": "🏙️",
                                  "ramp": ["#121218", "#2c2c3c", "#4b4b66", "#727294", "#a3a3c2", "#e2e2f0"],
                                  "description": "Share of the hex's land classed as urban (2020 Land Cover of Canada)."}),
    "tundra": (["tundra"], {"name": "Tundra", "icon": "l-forest", "emoji": "🧊",
                            "ramp": ["#14140c", "#33331f", "#5c5b3a", "#8a8860", "#bdbb96", "#f0efdc"],
                            "description": "Share of the hex's land that is polar shrubland, grassland or barren land with lichen and moss (2020 Land Cover of Canada)."}),
}

FAITH_CATEGORIES = [
    {"id": "catholic", "name": "Catholic", "color": "#e3b23c", "keys": ["catholic"],
     "description": "Roman, Eastern and other Catholic."},
    {"id": "protestant", "name": "Protestant & other Christian", "color": "#4f7cc0",
     "keys": ["anglican", "united", "baptist", "pentecostal", "lutheran", "presbyterian", "anabaptist", "lds",
              "jehovah", "reformed", "methodist", "christian_nos", "other_christian"],
     "description": "United Church, Anglican, Baptist, Pentecostal, Lutheran, Presbyterian, Mennonite and other "
     "Christian traditions, and Christians who named no denomination."},
    {"id": "orthodox", "name": "Orthodox Christian", "color": "#2f9e95", "keys": ["orthodox"], "description": "Christian Orthodox churches."},
    {"id": "muslim", "name": "Muslim", "color": "#3e8e4f", "keys": ["muslim"], "description": "Muslim."},
    {"id": "sikh", "name": "Sikh", "color": "#d9823b", "keys": ["sikh"], "description": "Sikh."},
    {"id": "hindu", "name": "Hindu", "color": "#c8643b", "keys": ["hindu"], "description": "Hindu."},
    {"id": "other", "name": "Other faiths", "color": "#8a5bb5",
     "keys": ["buddhist", "jewish", "indigenous_spirituality", "other_religion"],
     "description": "Buddhist, Jewish, traditional Indigenous spirituality and other religions."},
    {"id": "none", "name": "No religion", "color": "#9a9aa8", "keys": ["none"],
     "description": "No religion and secular perspectives (atheist, agnostic, humanist, spiritual but not religious)."},
]
FAITH_NOTE = ("Self-reported religion of every resident (2021 Census, 25% sample), not attendance or belief strength. "
              "'Largest' can mean a plurality.")


def faith_values(r: dict) -> tuple[float | None, dict | None]:
    """(share of residents reporting a religion, {category: people}) from a census profile."""
    rel, tot = r.get("religion") or {}, r.get("religion_total")
    if not rel or not tot or rel.get("none") is None:
        return None, None  # without the "no religion" count the share is unknown
    # a category with a suppressed component is unknown (left out), not counted as zero
    cats = {c["id"]: sum(rel[k] for k in c["keys"]) for c in FAITH_CATEGORIES if all(rel.get(k) is not None for k in c["keys"])}
    return (1 - rel["none"] / tot), cats


def _spread(weights, cvals: list, digits: int) -> list:
    out = [None] * len(weights)
    for i, parts in enumerate(weights):
        vals = [(cvals[k], p) for k, p in parts if cvals[k] is not None]
        wsum = sum(p for _, p in vals)
        if wsum:
            out[i] = round(sum(v * p for v, p in vals) / wsum, digits)
    return out


DISASTERS_NOTE = ("Events in the Canadian Disaster Database are those that met its criteria (deaths, people affected, "
                  "help requested, or national significance); a count is not a measure of damage. The database runs to 2022.")
WILDFIRE_NOTE = "Burned area from fire perimeters mapped by fire agencies and satellites; a reburn counts once."


def hazards():
    try:
        return load_interim_payload("_hazards")
    except FileNotFoundError:
        print("    ! interim _hazards missing (build disasters): hazard lenses skipped")
        return None


def hazard_lenses(geoids, county, weights, samples) -> list[dict]:
    hz = hazards()
    if not hz:
        return []
    data = hz["data"]
    per = data["counties"]
    rules = data.get("rules") or {}
    win = data.get("window") or {}
    yrs = lambda w: f"{str(w[0])[:4]}–{str(w[1])[:4]}" if isinstance(w, (list, tuple)) and len(w) == 2 else ""
    ev = [per.get(g, {}).get("events") if county[k] else None for k, g in enumerate(geoids)]
    bs = [per.get(g, {}).get("burned_share") if county[k] else None for k, g in enumerate(geoids)]
    out = [{
        "id": "disasters", "group": "hazards", "name": "Disasters", "icon": "l-disasters", "emoji": "🌪️",
        "unit": "natural disaster events", "format": "int", "scale": "linear", "higher_is": "bad",
        "ramp": ["#14161f", "#2e2a4a", "#5b3466", "#93405f", "#cf6a4a", "#f4b860"], "source": "cdd", "note": DISASTERS_NOTE,
        "description": "Natural disasters in the Canadian Disaster Database (Public Safety Canada) that touched each census "
        f"division, {yrs(win.get('events'))}. {rules.get('events', '')} A hex shows the "
        "population-weighted mean of its divisions, rounded to a whole number.",
        "values": [None if v is None else int(round(v)) for v in _spread(weights, ev, 1)],
    }, {
        "id": "wildfire", "group": "hazards", "name": "Wildfire", "icon": "l-disasters", "emoji": "🔥",
        "unit": "share of land burned", "format": "pct", "scale": "linear", "higher_is": "bad",
        "ramp": ["#1a1208", "#4a2410", "#80361a", "#c0521f", "#ec8a2e", "#fcd27a"], "source": "nbac", "note": WILDFIRE_NOTE,
        "description": "Share of each census division's land burned by wildfire "
        f"{yrs(win.get('burned'))} (National Burned Area Composite, Canadian Forest "
        f"Service). {rules.get('burned', '')} A hex shows the area-weighted mean of its divisions.",
        "values": _spread_area(samples, bs),
    }]
    starts, end = data.get("since_starts") or [], data.get("since_end")
    if starts and end:
        # Time slider: windows that grow back in time from the latest year (the raster keeps each cell's latest burn
        # only, so single years can't be told apart, but "burned at least once since Y" is exact).
        order = sorted(range(len(starts)), key=lambda t: -starts[t])
        frames, labels = [], []
        for t in order:
            cv = [(per.get(g, {}).get("burned_share_since") or [None] * len(starts))[t] if county[k] else None
                  for k, g in enumerate(geoids)]
            frames.append(_spread_area(samples, cv))
            labels.append(str(end) if starts[t] == end else f"{starts[t]}–{str(end)[2:]}")
        w0 = (win.get("burned") or [None])[0]
        default = next((i for i, t in enumerate(order) if starts[t] == w0), None)
        if default is not None:
            lens = out[1]
            if frames[default] != lens["values"]:
                print("    ! wildfire: the default frame differs from the window lens; frames skipped")
            else:
                r3 = lambda f: [None if v is None else round(v, 3) for v in f]  # 0.1 percentage point is plenty
                frames = [r3(f) for f in frames]
                lens["values"] = frames[default]
                lens["frames"] = {"labels": labels, "values": frames, "default": default}
                lens["description"] = (
                    "Share of each census division's land burned at least once by wildfire in the window on the year "
                    f"slider, from {end} alone back to {starts[order[-1]]}–{end} (opens on {labels[default]}). National "
                    "Burned Area Composite, Canadian Forest Service. NBAC's raster keeps each spot's latest burn, so "
                    "single past years can't be shown; each window counts land burned at least once in it. 250 m "
                    "cells are grouped in 2.5 km blocks, each given to the division holding its centre; a hex shows "
                    "the area-weighted mean of its divisions.")
                lens["domain"] = [0, nice(percentile_domain(frames[-1], False)[1], True)]
    return out


ELECTION_NOTE = ("Estimated hex results: each riding's votes are spread over the hexes it covers, so a hex can mix "
                 "several ridings. Seats are won riding by riding.")


def election_lenses() -> list[dict]:
    try:
        e = load_interim("_election_hex")
    except FileNotFoundError:
        print("    ! interim _election_hex missing (build elections): election lenses skipped")
        return []
    names = {p["id"]: p["name"] for p in e["parties"]}
    seats = ", ".join(f"{names.get(k, k)} {n}" for k, n in sorted(e["seats"].items(), key=lambda kv: -kv[1]))
    src, common = "elections_canada", {"group": "politics", "source": "elections_canada", "note": ELECTION_NOTE}
    return [{
        "id": "election", "name": "Election 2025", "icon": "l-election", "emoji": "🗳️", **common,
        "unit": "party with the most votes", "format": "category", "scale": "linear", "higher_is": "neutral",
        "categories": e["parties"], "ramp": [p["color"] for p in e["parties"]], "domain": [0, len(e["parties"]) - 1],
        "description": f"Seats: {seats}. The party with the most votes in each hex, April 28, 2025 federal election "
        f"(official results, Elections Canada). {e['rule']}",
        "values": e["winner"]}, {
        "id": "election_margin", "name": "Winning margin", "icon": "l-election", "emoji": "📊", **common,
        "unit": "lead over the runner-up, percentage points of the vote", "format": "pct", "scale": "linear", "higher_is": "neutral",
        "ramp": ["#2a0f1c", "#5c1f3a", "#8f3b5a", "#c06c7f", "#e2a8ad", "#f8e4e0"],
        "description": f"How far the leading party was ahead in each hex in the 2025 federal election: its share of the "
        f"hex's votes minus the runner-up's. A small lead in a hex that mixes ridings need not mean a close riding race. "
        f"{e['rule']}",
        "values": e["margin"]}, {
        "id": "turnout", "name": "Turnout", "icon": "l-election", "emoji": "✅", **common,
        "unit": "ballots cast ÷ registered electors", "format": "pct", "scale": "linear", "higher_is": "neutral",
        "ramp": ["#0b1a2a", "#173a59", "#24608a", "#3f8bb8", "#7fbbd9", "#d6eef6"],
        "description": "Voter turnout in the 2025 federal election: total ballots cast ÷ electors on the lists "
        f"(Elections Canada table 11), over the ridings in each hex. {e['rule']}",
        "values": e["turnout"]}]


def crime_lens(world) -> list[dict]:
    """Crime Severity Index: hexes of a CMA's footprint take the CMA's index; every other hex its province's (whose
    index includes its CMAs: there is no published "rest of the province" figure)."""
    import json
    from ..core.paths import WEB_DATA
    try:
        cr = load_interim_payload("statcan_crime")
    except FileNotFoundError:
        return []
    geos, last = cr["data"]["geos"], cr["data"]["years"][-1]
    val = lambda k: ((geos.get(k) or {}).get(last) or {}).get("csi")
    owner, states = world["owner"], world["states"]
    values = [val(f"pr:{states[o]['fips'] if isinstance(states[o], dict) else states[o]}") if o >= 0 else None for o in owner]
    scope = [1 if v is not None else None for v in values]  # 1 = the province's or territory's total
    cities = json.loads((WEB_DATA / "cities.json").read_text())
    n, unpublished = 0, []
    for c in cities:
        v = val(f"cma:{c['id']}") if c.get("metro") else None
        if v is None:
            if c.get("metro"):
                unpublished.append(c["name"])
            continue
        for cell in c.get("footprint") or [c["cell"]]:
            if owner[cell] >= 0:
                values[cell] = v
                scope[cell] = 0
                n += 1
    nat = val("canada")
    return [{
        "id": "crime", "group": "life", "name": "Crime severity", "icon": "l-disasters", "emoji": "🚨",
        "unit": "Crime Severity Index (Canada 2006 = 100)", "format": "float", "scale": "log", "higher_is": "bad",
        "ramp": ["#0f1a2a", "#25385a", "#4b4f86", "#8a5a8e", "#c96a6a", "#f2a65a"], "domain": [40, 500],
        "source": "statcan_crime",
        "note": "Only census metropolitan areas have a local index. Other hexes show the provincial or territorial total, "
        "CMAs included: not a local or non-CMA estimate. Policing boundaries differ from the census footprints shown.",
        "scopes": [f"CMA, {last}", f"province or territory total, {last}"], "value_scope": scope,
        "description": f"Police-reported Crime Severity Index, {last} (Statistics Canada 35-10-0026): offences weighted "
        f"by how serious they are, Canada 2006 = 100 (Canada {last}: {nat:.0f}). Hexes of a census metropolitan area "
        f"take that CMA's index ({n} hexes); all other hexes take their province's or territory's index, which "
        f"includes its CMAs. A CMA's figure covers the police services that serve it."
        + (f" Not published for {', '.join(unpublished)} (its policing boundaries differ): its hexes show the "
           "province's index." if unpublished else "")
        + f" Statistics Canada flags possible {last} undercounts in Kingston (a cyber-attack) and Saint John (a records "
        "system change), and missing RCMP national-security incidents from May to December. Log scale.",
        "values": [None if v is None else round(v, 1) for v in values]}]


BROADBAND_MIN = 10  # occupied dwellings: a hex with fewer gets no value (too few homes for a share)
BROADBAND_SNAP = 3  # hex rings (about 75 km) a 1 km cell off the land hexes may move, within its own province


def broadband_lens(world) -> list[dict]:
    """Share of occupied dwellings where 50/10 Mbps is available (ISED pseudo-households, summed on a 0.01° grid per
    province). A grid cell off the land hexes (a shore or islet the hex map draws as water) goes to the nearest land hex
    of its own province within BROADBAND_SNAP rings; one with none is left out and counted."""
    try:
        bb = load_interim_payload("ised_broadband")
    except FileNotFoundError:
        print("    ! interim ised_broadband missing: broadband lens skipped")
        return []
    from .cities import ring_search
    data = bb["data"]
    proj = MapProjection(**world["projection"])
    grid = HexGrid(**world["grid"])
    owner = world["owner"]
    state_of = {(s["fips"] if isinstance(s, dict) else s): k for k, s in enumerate(world["states"])}
    step = data["cell_deg"]
    dw = [0.0] * grid.size
    ok = [0.0] * grid.size
    moved = lost = 0.0
    for key, (d, with5010, _lte) in data["grid"].items():  # LTE is carried in the interim but not used by this lens
        pr, i, j = key.split(",")
        x, y = proj((int(i) + 0.5) * step - 180, (int(j) + 0.5) * step - 90)
        st = state_of.get(pr, -1)
        cell = grid.cell_at(x, y)
        if cell < 0 or owner[cell] < 0:  # on a land hex: it stays there, whichever province the hex is drawn in
            best = None
            for ring, c in ring_search(grid, max(cell, 0), BROADBAND_SNAP):
                if owner[c] == st:
                    cx, cy = grid.center(*grid.col_row(c))
                    dd = math.hypot(cx - x, cy - y)
                    if best is None or dd < best[0]:
                        best = (dd, c)
            if best is None:
                lost += d
                continue
            cell = best[1]
            moved += d
        dw[cell] += d
        ok[cell] += with5010
    values = [round(ok[c] / dw[c], 3) if owner[c] >= 0 and dw[c] >= BROADBAND_MIN else None for c in range(grid.size)]
    nat = data["national"]
    share = nat["with_50_10"] / nat["dwellings"]
    print(f"    broadband: {sum(v is not None for v in values)} hexes with homes; {share:.1%} of occupied dwellings with "
          f"50/10 Mbps; {moved:,.0f} dwellings moved to a land hex of their province, {lost:,.0f} left out")
    rel = data.get("released", "")
    return [{
        "id": "broadband", "group": "life", "name": "Broadband", "icon": "l-broadband", "emoji": "📶",
        "unit": "share of homes with 50/10 Mbps available", "format": "pct", "scale": "linear", "higher_is": "good",
        "ramp": ["#2a0f12", "#5c1f24", "#94402f", "#c98a3c", "#a9c46a", "#d8f0a0"], "domain": [0, 1],
        "source": "ised_broadband", "sparse": True,
        "note": "Availability reported by providers (wired or fixed wireless), not subscriptions or measured speeds. "
        f"Grey: fewer than {BROADBAND_MIN} occupied dwellings.",
        "description": "Share of occupied private dwellings where internet service of at least 50 Mbps down / 10 Mbps "
        "up is available by wire or fixed wireless (direct satellite and mobile service not included), counted at "
        f"ISED's pseudo-households of the 2021 Census (National Broadband Data, speeds file of {rel}). Calculated "
        f"here: {share:.1%} of occupied dwellings, not an official figure (ISED's own progress report gives 97.4% of "
        f"households for 2024). Hexes with fewer than {BROADBAND_MIN} occupied dwellings have no value; the "
        "histogram counts hexes, not homes.",
        "values": values}]


GROWTH_BASE = "2016"


def growth_lens(geoids, county, weights) -> list[dict]:
    """Population change since 2016, one frame per year (the time slider), from the July 1 estimates of each census
    division on 2021 boundaries, population-weighted over a hex's divisions like the census lenses."""
    try:
        pe = load_interim_payload("statcan_popest")
    except FileNotFoundError:
        print("    ! interim statcan_popest missing: growth lens skipped")
        return []
    series = pe["data"]["series"]
    per = [series.get(f"cd:{g}") if county[k] else None for k, g in enumerate(geoids)]
    years = sorted({y for s in per if s for y in s if y > GROWTH_BASE and all(t.get(y) for t in per if t)})
    if not years:
        return []
    frames = []
    for y in years:
        cv = [s[y] / s[GROWTH_BASE] - 1 if s and s.get(GROWTH_BASE) and s.get(y) else None for s in per]
        frames.append(_spread(weights, cv, 3))
    last = [abs(v) for v in frames[-1] if v is not None]
    last.sort()
    m = nice(last[int(0.98 * (len(last) - 1))], True)
    return [{
        "id": "growth", "group": "people", "name": "Population change", "icon": "l-people", "emoji": "📈",
        "unit": f"change in population since {GROWTH_BASE}", "format": "pct", "scale": "linear", "higher_is": "neutral",
        "ramp": ["#1d4e89", "#4a7fb5", "#9cc0dc", "#ece6d6", "#f2b27a", "#de6b3a", "#a8321e"], "domain": [-m, m],
        "source": "statcan_popest",
        "description": f"Change in population since July 1, {GROWTH_BASE}: each census division's annual estimate "
        f"(Statistics Canada, 2021 boundaries) ÷ its {GROWTH_BASE} estimate − 1, population-weighted over a hex's "
        f"divisions. Drag the year slider to watch {years[0]}–{years[-1]}. Colours are centred on no change and span "
        f"±{m:.0%}; beyond that hexes take the end colours.",
        "frames": {"labels": years, "values": frames, "default": len(years) - 1},
        "values": frames[-1]}]


def _spread_area(samples, cvals) -> list:
    """Mean of division values over a hex, weighted by how many of the hex's 7 sample points fall in each division
    (its share of the hex's area; population weights would hide empty forests)."""
    out = [None] * len(samples)
    for i, s in enumerate(samples):
        vals = [(cvals[k], n) for k, n in Counter(x for x in s if x >= 0).items() if cvals[k] is not None]
        wsum = sum(n for _, n in vals)
        if wsum:
            out[i] = round(sum(v * n for v, n in vals) / wsum, 4)
    return out


def county_weights(world, bounds, census):
    """(division records, per-hex [(division index, people)]) — the shared population spreading."""
    proj = MapProjection(**world["projection"])
    grid = HexGrid(**world["grid"])
    owner, samples = world["owner"], world["county_samples"]
    state_index = {fips: i for i, fips in enumerate(world["states"])}
    centre = {}
    for d in bounds["counties"]:
        pts = [p for r in d["rings"] for p in r]
        if pts:
            centre[d["geoid"]] = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
    total_hits = Counter(k for s in samples for k in s if k >= 0)
    county = []
    for geoid in world["counties"]:
        rec = census.get(f"cd:{geoid}", {})
        county.append({"geoid": geoid, "pop": rec.get("population"), "rec": rec} if rec.get("population") else None)
    small_by_cell: dict[int, list[int]] = {}
    for k, c in enumerate(county):
        if not c or total_hits[k] or c["geoid"] not in centre:
            continue
        x, y = proj(*centre[c["geoid"]])
        cell = grid.cell_at(x, y)
        if cell < 0 or not samples[cell]:
            cell = nearest_land(grid, owner, max(cell, 0), x, y, state_index.get(c["geoid"][:2], -1))
        if cell >= 0:
            small_by_cell.setdefault(cell, []).append(k)
    weights = [[] for _ in range(grid.size)]
    for i, s in enumerate(samples):
        if not s:
            continue
        parts = [(k, county[k]["pop"] * hits / total_hits[k]) for k, hits in Counter(x for x in s if x >= 0).items() if county[k]]
        parts += [(k, county[k]["pop"]) for k in small_by_cell.get(i, [])]
        weights[i] = parts
    return county, weights


def build() -> None:
    world = load_interim("_world")
    bounds = load_interim("statcan_boundaries")
    payload = load_interim_payload("statcan_census")
    census = payload["data"]["geos"]
    grid = HexGrid(**world["grid"])
    owner, samples = world["owner"], world["county_samples"]
    hex_area = 1.5 * math.sqrt(3) * grid.radius**2
    county, weights = county_weights(world, bounds, census)

    density = [None] * grid.size
    people = 0.0
    for i, parts in enumerate(weights):
        if parts:
            pp = sum(p for _, p in parts)
            people += pp
            land = sum(1 for x in samples[i] if x >= 0) or 1
            density[i] = round(pp / (hex_area * land / len(samples[i])), 2)
    total = sum(c["pop"] for c in county if c)
    print(f"    population on hexes {people:,.0f} of {total:,.0f} ({people / total:.4%})")

    lenses = [{
        "id": "density", "group": "people", "name": "Population", "icon": "l-people", "emoji": "👥",
        "unit": "people / km²", "format": "float", "scale": "log",
        "ramp": ["#1b1035", "#4b2377", "#9a3b8a", "#e0645e", "#f9b24a", "#fff3a8"], "higher_is": "neutral",
        "source": SRC, "description": f"Residents per km² of land. Each census division's population ({CENSUS}) is spread "
        "over its hexes in proportion to how much of the division each hex covers.", "values": density}]
    for lid, (fn, meta) in COUNTY_LENSES.items():
        cv = [fn(c["rec"]) if c else None for c in county]
        digits = 4 if meta["format"] == "pct" else 1
        vals = _spread(weights, cv, digits)
        if meta["format"] == "usd":
            vals = [round(v) if v is not None else None for v in vals]
        lenses.append({"id": lid, **meta, "source": SRC, "values": vals})
    pct, cover = world["pct"], world["cover"]
    for lid, (keys, meta) in LAND_LENSES.items():
        values = [round(sum(pct[k][i] for k in keys) / 100, 2) if owner[i] >= 0 and cover[i] else None for i in range(grid.size)]
        lenses.append({"id": lid, "group": "land", **meta, "unit": "share of land", "format": "pct", "scale": "linear",
                       "higher_is": "neutral", "source": "landcover", "values": values})

    fv = [faith_values(c["rec"]) if c else (None, None) for c in county]
    trad_idx = []
    for parts in weights:
        tot = Counter()
        for k, p in parts:
            cats = fv[k][1]
            if cats and county[k]["pop"]:
                for t, a in cats.items():
                    tot[t] += a * p / county[k]["pop"]
        best = max(range(len(FAITH_CATEGORIES)), key=lambda j: tot.get(FAITH_CATEGORIES[j]["id"], 0)) if tot else None
        trad_idx.append(best if best is not None and tot[FAITH_CATEGORIES[best]["id"]] > 0 else None)
    common = {"group": "faith", "source": SRC, "note": FAITH_NOTE, "higher_is": "neutral"}
    lenses.append({
        "id": "faith", "name": "Faith", "icon": "l-faith", "emoji": "🕍", **common,
        "unit": "share of residents who report a religion", "format": "pct", "scale": "linear", "domain": [0, 1],
        "ramp": ["#1a1033", "#3d2466", "#6b3d8f", "#a5649c", "#d99a8f", "#f7dca0"],
        "description": f"Share of residents who reported a religion, not 'no religion or secular perspectives' ({CENSUS}, "
        "every resident, from the long-form sample), population-weighted over a hex's divisions.",
        "values": _spread(weights, [f[0] for f in fv], 4)})
    lenses.append({
        "id": "faith_tradition", "name": "Largest tradition", "icon": "l-faith-tradition", "emoji": "⛪", **common,
        "unit": "largest religious group", "format": "category", "scale": "linear",
        "categories": [{k: v for k, v in c.items() if k != "keys"} for c in FAITH_CATEGORIES],
        "ramp": [c["color"] for c in FAITH_CATEGORIES], "domain": [0, len(FAITH_CATEGORIES) - 1],
        "description": f"The religious group with the most people ({CENSUS}), 'no religion' included, summing each "
        "group over the divisions in the hex in proportion to how much of each division the hex covers.",
        "values": trad_idx})

    lenses[1:1] = growth_lens(world["counties"], county, weights)
    lenses += hazard_lenses(world["counties"], county, weights, samples)
    lenses += election_lenses()
    lenses += crime_lens(world)
    lenses += broadband_lens(world)

    for lens in lenses:
        if "domain" in lens:
            continue
        lens["domain"] = percentile_domain(lens["values"], lens["scale"] == "log")
        lens["description"] += DOMAIN_NOTE
    groups = [g for g in GROUPS if any(l["group"] == g["id"] for l in lenses)]
    write_web("lenses.json", {"vintage": payload["vintage"], "groups": groups, "lenses": lenses})
    from ..core.store import save_interim
    save_interim("_county_weights", {"weights": [[(k, round(p, 1)) for k, p in w] for w in weights]})
    print(f"    {len(lenses)} lenses")
