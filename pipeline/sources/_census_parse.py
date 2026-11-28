"""Parse the 2021 Census data tables (statcan_census) into one flat profile per geography.

Not a source itself (no Source subclass). Every table is read with `collect()`: rows are kept when each dimension is
at its "Total - ..." member, except the dimensions named in `fixed` (pinned to one member) and `field` (whose
members become the keys of the result). That rule picks exactly one cell per (geography, field member) whatever
other dimensions a table has, so no figure is double counted.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections import defaultdict
from pathlib import Path

from ..core import statcan
from ..core.paths import INTERIM

# Bump when selection rules change (e.g. _is_total): it is part of every cached result's key.
PARSER_VERSION = 2
CMA_LEVELS = ("canada", "pr", "cma", "ca")
CD_LEVELS = ("canada", "pr", "cd")

SECTORS = {
    "11": "agriculture", "21": "mining", "22": "utilities", "23": "construction", "31-33": "manufacturing",
    "41": "wholesale", "44-45": "retail", "48-49": "transportation", "51": "information", "52": "finance",
    "53": "real_estate", "54": "professional", "55": "management", "56": "admin", "61": "education", "62": "health",
    "71": "arts", "72": "accommodation", "81": "other", "91": "public_admin",
}
NOC = {"0": "noc0", "1": "noc1", "2": "noc2", "3": "noc3", "4": "noc4", "5": "noc5", "6": "noc6", "7": "noc7",
       "8": "noc8", "9": "noc9"}

RELIGIONS = {  # 98-10-0354 / 0345 member → key (top level only; 0345 lists denominations below these)
    "Christian": "christian", "Catholic": "catholic", "Anglican": "anglican", "United Church": "united",
    "Muslim": "muslim", "Hindu": "hindu", "Sikh": "sikh", "Buddhist": "buddhist", "Jewish": "jewish",
    "Traditional (North American Indigenous) spirituality": "indigenous_spirituality",
    "No religion and secular perspectives": "none", "Other religions and spiritual traditions": "other_religion",
    "Christian Orthodox": "orthodox", "Baptist": "baptist", "Pentecostal and other Charismatic": "pentecostal",
    "Lutheran": "lutheran", "Presbyterian": "presbyterian", "Anabaptist": "anabaptist",
    "Latter Day Saints": "lds", "Jehovah's Witness": "jehovah", "Reformed": "reformed",
    "Methodist and Wesleyan (Holiness)": "methodist", "Christian, n.o.s.": "christian_nos",
    "Other Christian and Christian-related traditions": "other_christian",
}


def _is_total(member: str) -> bool:
    """The dimension's grand total: "Total - Age", "Total – Household type ...", "All ages". Not "Total visible
    minority population", which is a category."""
    m = member.strip().lower()
    return bool(re.match(r"^total\s*[-–]", m)) or m == "all ages"


def collect(path: Path, field: str, fixed: dict | None = None, levels=CMA_LEVELS, free=()) -> dict[str, dict]:
    """{geo key: {field member: value}} — see the module docstring. `fixed` values may be a string or a set.
    Dimensions in `free` are left unconstrained (use only for dimensions whose members never overlap).

    Results are cached next to the interims (keyed by the table's size and mtime and the arguments), because the
    big tables take minutes to stream."""
    fixed = fixed or {}
    key = json.dumps([PARSER_VERSION, path.name, path.stat().st_size, path.stat().st_mtime, field,
                      {k: sorted(v) if isinstance(v, (set, frozenset, list, tuple)) else v for k, v in fixed.items()},
                      list(levels), list(free)], sort_keys=True)
    cache = INTERIM / "_statcan_cache" / (hashlib.sha1(key.encode()).hexdigest()[:16] + ".json")
    if cache.exists():
        return json.loads(cache.read_text())
    out = _collect(path, field, fixed, levels, free)
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(out))
    return out


def _collect(path, field, fixed, levels, free) -> dict[str, dict]:
    out: dict[str, dict] = defaultdict(dict)

    def ok(dims):
        for d, m in dims.items():
            if d == field or d in free:
                continue
            if d in fixed:
                want = fixed[d]
                if (m not in want) if isinstance(want, (set, frozenset, tuple, list)) else (m != want):
                    return False
            elif not _is_total(m):
                return False
        return True

    # The pre-filter sees the row's own dimensions (not yet the column-spread one) and drops most rows cheaply.
    for r in statcan.rows(path, lambda rec: ok(rec["dims"]), geo_levels=levels):
        d = r["dims"]
        if field not in d or not ok(d):
            continue
        key = f"{r['level']}:{r['code']}"
        out[key].setdefault("_name", r["geo"])
        if r["value"] is not None:
            out[key][d[field]] = r["value"]
    return dict(out)


def _f(path_dir: Path, pid: str) -> Path:
    return path_dir / f"{pid}-eng.zip"


def parse_all(raw: Path):
    geos: dict[str, dict] = defaultdict(dict)

    def put(src: dict, fn):
        for k, rec in src.items():
            name = rec.get("_name")
            if name:
                geos[k].setdefault("name", name)
            v = fn(rec)
            if v:
                geos[k].update({kk: vv for kk, vv in v.items() if vv is not None})

    def share(a, b):
        return round(a / b, 4) if a is not None and b else None

    # --- population, land area ----------------------------------------------------------------------------------
    for pid, lv in (("98100005", CMA_LEVELS), ("98100007", CD_LEVELS)):
        print(f"    {pid} population")
        src = collect(_f(raw, pid), "Population and dwelling counts", levels=lv)
        put(src, lambda r: {"population": r.get("Population, 2021"), "land_km2": r.get("Land area in square kilometres, 2021"),
                            "population_2016": r.get("Population, 2016")})

    # Populations of the provincial parts of the CMAs/CAs that cross a provincial line (Ottawa – Gatineau, ...).
    src = collect(_f(raw, "98100005"), "Population and dwelling counts", levels=("part",))
    put(src, lambda r: {"population": r.get("Population, 2021")})

    # --- jobs by industry sector × occupation (employed labour force) -------------------------------------------
    print("    98100520 industry × occupation (CMA/CA)")
    lf = "Employed labour force aged 15 years and over"
    ind = collect(_f(raw, "98100520"), "Industry - Sectors - North American Industry Classification System (NAICS) 2017",
                  {"Labour force status": lf, "Statistics": "Count"})
    occ = collect(_f(raw, "98100520"), "Occupation - Broad category - National Occupational Classification (NOC) 2021",
                  {"Labour force status": lf, "Statistics": "Count"})

    def jobs_of(r):
        out = {"employed": next((v for m, v in r.items() if m.startswith("Total")), None)}
        out["jobs"] = {key: r.get(m) for m in r if (key := SECTORS.get(statcan.member_code(m)))}
        return out

    def occ_of(r):
        return {"occupations": {NOC[c]: v for m, v in r.items() if (c := statcan.member_code(m)) in NOC}}

    put(ind, jobs_of)
    put(occ, occ_of)
    # Employed residents of each provincial part of a cross-province CMA/CA (splits its workers between provinces).
    part = collect(_f(raw, "98100520"), "Industry - Sectors - North American Industry Classification System (NAICS) 2017",
                   {"Labour force status": lf, "Statistics": "Count"}, levels=("part",))
    put(part, lambda r: {"employed": next((v for m, v in r.items() if m.startswith("Total")), None)})
    print("    98100601 industry × occupation (CD)")
    lim_total = "Total - Individual low-income status based on low-income measure, after tax (LIM-AT)"
    ind = collect(_f(raw, "98100601"), "Industry - Sectors - North American Industry Classification System (NAICS) 2017",
                  {"Work activity during the reference year": "Worked", "Statistics": "Count",
                   "Individual low-income status": lim_total,
                   "Occupation - Broad category - National Occupational Classification (NOC) 2021": "All occupations"},
                  levels=("cd",))
    occ = collect(_f(raw, "98100601"), "Occupation - Broad category - National Occupational Classification (NOC) 2021",
                  {"Work activity during the reference year": "Worked", "Statistics": "Count",
                   "Individual low-income status": lim_total,
                   "Industry - Sectors - North American Industry Classification System (NAICS) 2017": "All industries"},
                  levels=("cd",))
    put(ind, lambda r: {"jobs": {key: r.get(m) for m in r if (key := SECTORS.get(statcan.member_code(m)))},
                        "workers": r.get("All industries")})
    put(occ, occ_of)

    # --- 4-digit industry groups (districts) ----------------------------------------------------------------------
    print("    98100531 industry groups (CMA/CA)")
    grp = collect(_f(raw, "98100531"), "Industry - Groups - North American Industry Classification System (NAICS) 2017",
                  {"Labour force status": lf, "Statistics": "Count"})
    industries, names = {}, {}
    for k, r in grp.items():
        row = {}
        for m, v in r.items():
            code = statcan.member_code(m)
            if code == "9112-9119":  # the census's only ranged group: other federal public administration
                code = "9119"
            if code and re.fullmatch(r"\d{4}", code):
                row[code] = int(v)
                names[code] = m.split(" ", 1)[1]
        industries[k] = row

    # --- labour force status --------------------------------------------------------------------------------------
    print("    98100451 / 98100485 labour force")
    for pid, lv in (("98100451", CMA_LEVELS), ("98100485", ("cd",))):
        src = collect(_f(raw, pid), "Labour force status", {"Statistics": "Count"} if pid == "98100451" else None, levels=lv)
        put(src, lambda r: {"labour_force": r.get("In the labour force"), "unemployed": r.get("Unemployed"),
                            "unemployment": round(r["Unemployment rate"] / 100, 4) if r.get("Unemployment rate") is not None else None})

    # --- income, poverty ----------------------------------------------------------------------------------------------
    print("    income, low income")
    src = collect(_f(raw, "98100061"), "Household income statistics")
    put(src, lambda r: {"median_income": r.get("Median total income of households ($) (2020)")})
    src = collect(_f(raw, "98100057"), "Household income statistics", levels=("cd",))
    put(src, lambda r: {"median_income": r.get("Median household total income (2020) (2020 constant dollars)")})
    for pid, lv in (("98100102", CMA_LEVELS), ("98100103", ("cd",))):
        src = collect(_f(raw, pid), "Individual low-income status", {"Year": "2020"}, levels=lv)
        put(src, lambda r: {"poverty": round(r["Prevalence of low income (LIM-AT) (%)"] / 100, 4)
                            if r.get("Prevalence of low income (LIM-AT) (%)") is not None else None})

    # --- housing ------------------------------------------------------------------------------------------------------
    print("    housing")
    for pid, lv in (("98100258", CMA_LEVELS), ("98100259", ("cd",))):
        src = collect(_f(raw, pid), "Tenure", {"Census year": "2021", "Housing indicators": "Total - Housing indicators"}, levels=lv)
        put(src, lambda r: {"households": r.get("Total - Tenure"), "homeownership": share(r.get("Owner"), r.get("Total - Tenure"))})
        src = collect(_f(raw, pid), "Housing indicators", {"Census year": "2021"}, levels=lv)
        put(src, lambda r: {"rent_burden": round(r["Percent of households in unaffordable housing"] / 100, 4)
                            if r.get("Percent of households in unaffordable housing") is not None else None,
                            "core_need": round(r["Percent of households in core housing need"] / 100, 4)
                            if r.get("Percent of households in core housing need") is not None else None})
    src = collect(_f(raw, "98100253"), "Tenure including presence of mortgage payments and subsidized housing",
                  {"Shelter cost": "Median shelter cost", "Statistics": "Number of private households"})
    put(src, lambda r: {"median_rent": r.get("Renter"), "owner_cost": r.get("Owner")})
    src = collect(_f(raw, "98100256"), "Value (owner-estimated) of dwelling", {"Statistics": "Number of private households"})
    put(src, lambda r: {"home_value": next((v for m, v in r.items() if m.lower().startswith("median value")), None)})

    # --- age ------------------------------------------------------------------------------------------------------------
    print("    age")
    age_bands = {"child": ["0 to 14 years"], "young": ["15 to 19 years", "20 to 24 years", "25 to 29 years", "30 to 34 years"],
                 "midlife": ["35 to 39 years", "40 to 44 years", "45 to 49 years", "50 to 54 years", "55 to 59 years", "60 to 64 years"],
                 "elder": ["65 years and over"]}
    for pid, lv in (("98100020", CMA_LEVELS), ("98100022", ("cd",))):
        fixed = {"Census year": "2021"}
        src = collect(_f(raw, pid), "Age (in single years), average age and median age", fixed, levels=lv)

        def ages(r):
            out = {"median_age": r.get("Median age"), "average_age": r.get("Average age")}
            groups = {}
            for k, ms in age_bands.items():
                vals = [r.get(m) for m in ms]
                groups[k] = None if any(v is None for v in vals) else sum(vals)
            out["age"] = groups
            return out
        put(src, ages)

    # --- education (25-64) ------------------------------------------------------------------------------------------
    print("    education")
    edu = {"no_certificate": ["No certificate, diploma or degree"],
           "high_school": ["High (secondary) school diploma or equivalency certificate"],
           "trades_college": ["Apprenticeship or trades certificate or diploma",
                              "College, CEGEP or other non-university certificate or diploma",
                              "University certificate or diploma below bachelor level"],
           "bachelors": ["Bachelor's degree"],
           "graduate": ["University certificate or diploma above bachelor level",
                        "Degree in medicine, dentistry, veterinary medicine or optometry", "Master's degree", "Earned doctorate"]}
    for pid, lv in (("98100384", CMA_LEVELS), ("98100387", ("cd",))):
        fixed = {"Age": "25 to 64 years", "Statistics": "Count"}
        if pid == "98100384":
            fixed["Census year"] = "2021"
        src = collect(_f(raw, pid), "Highest certificate, diploma or degree", fixed, levels=lv)

        def edus(r):
            groups = {}
            for k, ms in edu.items():
                vals = [r.get(m) for m in ms]
                groups[k] = None if any(v is None for v in vals) else sum(vals)
            tot = r.get("Total - Highest certificate, diploma or degree")
            bach = r.get("Bachelor’s degree or higher")
            return {"education": groups, "adults_25_64": tot, "bachelors_share": share(bach, tot),
                    "no_certificate_share": share(r.get("No certificate, diploma or degree"), tot)}
        put(src, edus)

    # --- immigration, visible minority -----------------------------------------------------------------------------
    print("    immigration")
    imm_field = "Immigrant status and period of immigration"
    src = collect(_f(raw, "98100308"), imm_field, {"Statistics": "Count"})
    put(src, lambda r: {"origin": {"non_immigrant": r.get("Non-immigrants"), "immigrant_old": r["Immigrants"] - r["2016 to 2021"] if r.get("Immigrants") is not None and r.get("2016 to 2021") is not None else None,
                                   "immigrant_recent": r.get("2016 to 2021"), "non_permanent": r.get("Non-permanent residents")},
                        "immigrants_share": share(r.get("Immigrants"), r.get("Total - Immigrant status and period of immigration")),
                        "recent_immigrants_share": share(r.get("2016 to 2021"), r.get("Total - Immigrant status and period of immigration"))})
    src = collect(_f(raw, "98100308"), "Visible minority", {"Statistics": "Count"})
    put(src, lambda r: {"visible_minority_share": share(r.get("Total visible minority population"), r.get("Total - Visible minority"))})
    src = collect(_f(raw, "98100348"), imm_field, {"Statistics": "2021 Counts"}, levels=("cd",))
    put(src, lambda r: {"immigrants_share": share(r.get("Immigrants"), r.get("Total - Immigrant status and period of immigration")),
                        "recent_immigrants_share": share(r.get("2016 to 2021"), r.get("Total - Immigrant status and period of immigration"))})
    src = collect(_f(raw, "98100352"), "Visible minority", {"Statistics": "2021 Counts"}, levels=("cd",))
    put(src, lambda r: {"visible_minority_share": share(r.get("Total visible minority population"), r.get("Total - Visible minority"))})

    # --- languages --------------------------------------------------------------------------------------------------
    print("    languages")
    for pid, lv in (("98100219", CMA_LEVELS), ("98100220", ("cd",))):
        src = collect(_f(raw, pid), "Mother tongue", {"Statistics": "2021 Counts"}, levels=lv)
        # Multiple answers are shared equally among the languages named (Statistics Canada's distribution method).
        def mt(r):
            keys = ["English", "French", "Non-official language", "English and French", "English and non-official language",
                    "French and non-official language", "English, French and non-official language"]
            if any(r.get(k) is None for k in keys):
                return {}  # a suppressed component: the shares are unknown, not computed from zeros
            g = lambda k: r[k]
            ef, eo, fo, efo = g("English and French"), g("English and non-official language"), g("French and non-official language"), g("English, French and non-official language")
            tot = r.get("Total - Mother tongue")
            return {"french_mt_share": share(g("French") + ef / 2 + fo / 2 + efo / 3, tot),
                    "english_mt_share": share(g("English") + ef / 2 + eo / 2 + efo / 3, tot),
                    "other_mt_share": share(g("Non-official language") + eo / 2 + fo / 2 + efo / 3, tot)}
        put(src, mt)
    for pid, lv in (("98100223", CMA_LEVELS), ("98100224", ("cd",))):
        src = collect(_f(raw, pid), "Knowledge of official languages", {"Statistics": "2021 Counts"}, levels=lv)
        put(src, lambda r: {"bilingual_share": share(r.get("English and French"), r.get("Total - Knowledge of official languages")),
                            "french_only_share": share(r.get("French only"), r.get("Total - Knowledge of official languages")),
                            "neither_ol_share": share(r.get("Neither English nor French"), r.get("Total - Knowledge of official languages"))})

    # --- Indigenous identity --------------------------------------------------------------------------------------
    print("    Indigenous identity")
    for pid, lv in (("98100292", CMA_LEVELS), ("98100293", ("cd",))):
        src = collect(_f(raw, pid), "Indigenous identity", {"Statistics": "2021 Counts"}, levels=lv)
        put(src, lambda r: {"indigenous_share": share(r.get("Indigenous identity"), r.get("Total - Indigenous identity")),
                            "first_nations_share": share(r.get("First Nations (North American Indian)"), r.get("Total - Indigenous identity")),
                            "metis_share": share(r.get("Métis"), r.get("Total - Indigenous identity")),
                            "inuit_share": share(r.get("Inuk (Inuit)"), r.get("Total - Indigenous identity"))})

    # --- religion -----------------------------------------------------------------------------------------------------
    print("    religion")
    for pid, lv, fixed in (("98100345", CMA_LEVELS, None), ("98100354", ("cd",), {"Statistics": "2021 Counts"})):
        src = collect(_f(raw, pid), "Religion", fixed, levels=lv)

        def rel(r):
            tot = r.get("Total - Religion")
            return {"religion": {key: r.get(m) for m, key in RELIGIONS.items() if m in r}, "religion_total": tot}
        put(src, rel)

    # --- commuting --------------------------------------------------------------------------------------------------
    print("    commuting")
    modes = {"drove": ["Car, truck or van - as a driver"], "passenger": ["Car, truck or van - as a passenger"],
             "transit": ["Public transit"], "walk": ["Walked"], "bike": ["Bicycle"],
             "other": ["Motorcycle, scooter or moped", "Other method"]}
    for pid, lv in (("98100457", CMA_LEVELS), ("98100458", ("cd",))):
        fixed = {"Statistics": "Count"}
        src = collect(_f(raw, pid), "Main mode of commuting", fixed, levels=lv)

        def com(r):
            groups = {}
            for k, ms in modes.items():
                vals = [r.get(m) for m in ms]
                groups[k] = None if any(v is None for v in vals) else sum(vals)
            return {"commute": groups, "commuters": r.get("Total - Main mode of commuting")}
        put(src, com)
        src = collect(_f(raw, pid), "Commuting duration", fixed, levels=lv)
        put(src, lambda r: {"commute_minutes": r.get("Average commuting duration (in minutes)")})

    # --- military ---------------------------------------------------------------------------------------------------
    print("    military")
    src = collect(_f(raw, "98100142"), "Military service status", {"Statistics": "Count"})
    put(src, lambda r: {"military_serving": r.get("Currently serving member"), "veterans": r.get("Veteran"),
                        "military_universe": r.get("Total - Military service status")})

    print(f"    {sum(1 for k in geos if k.startswith('cma:'))} CMAs, {sum(1 for k in geos if k.startswith('ca:'))} CAs, "
          f"{sum(1 for k in geos if k.startswith('cd:'))} CDs, {sum(1 for k in geos if k.startswith('pr:'))} provinces")
    return dict(geos), industries, names
