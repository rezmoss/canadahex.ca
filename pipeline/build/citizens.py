"""Citizens: each city's mix of people for the City View's person icons, from the 2021 Census data tables.

Five rows per city: workers by occupation (NOC 2021 broad categories), people by age, how commuters get to work,
adults 25–64 by education and residents by immigrant status. Category keys keep the original contract's names so the
figure art applies; the labels say what each holds in Canada:

* workforce: executive = NOC 0 senior management; clerk = NOC 1 business, finance & administration; engineer =
  NOC 2 natural & applied sciences; healer = NOC 3 health; scholar = NOC 4 + 5 education, law, social, government
  services, art, culture, recreation & sport; service = NOC 6 sales & service; builder = NOC 7 trades, transport &
  equipment operators; farmer = NOC 8 natural resources & agriculture; maker = NOC 9 manufacturing & utilities.
* nativity: born_in_state = non-immigrants (almost all born in Canada); other_state = immigrants who arrived before
  2016; foreign_born = immigrants who arrived 2016–2021; native_abroad = non-permanent residents (work and study
  permits, asylum claimants).

Icon counts (`figures`) use largest-remainder rounding, so each row adds up exactly. A row the census does not have
for a city is null (never zeros).
"""

from __future__ import annotations

import json
import math
from pathlib import Path

from ..core.paths import WEB_DATA
from ..core.store import load_interim, write_web

REQUIRES = ["statcan_census", "cities.json"]
PRODUCES = ["citizens.json"]

FIGURES = {"workforce": 20, "age": 10, "commute": 10}
SPECIALIST_HIGH = 1.5
SPECIALIST_LOW = 0.67
MIN_SHARE = 0.01
MAX_HIGH, MAX_LOW = 4, 2


def _g(key, label, icon, lines):
    return {"key": key, "label": label, "icon": icon, "lines": lines}


GROUPS = {
    "workforce": [
        _g("executive", "Senior managers & legislators", "c-executive", "NOC 0"),
        _g("engineer", "Engineers, coders & scientists", "c-engineer", "NOC 2"),
        _g("scholar", "Teachers, lawyers, public servants & artists", "c-scholar", "NOC 4 + NOC 5"),
        _g("healer", "Health workers", "c-healer", "NOC 3"),
        _g("service", "Sales & service workers", "c-service", "NOC 6"),
        _g("clerk", "Business, finance & office workers", "c-clerk", "NOC 1"),
        _g("farmer", "Farm, forest, fishing & mine workers", "c-farmer", "NOC 8"),
        _g("builder", "Trades, transport & equipment operators", "c-builder", "NOC 7"),
        _g("maker", "Factory & utility workers", "c-maker", "NOC 9"),
    ],
    "age": [
        _g("child", "Children (under 15)", "c-child", "0 to 14 years"),
        _g("young", "Young adults (15-34)", "c-young", "15 to 34 years"),
        _g("midlife", "Middle-aged (35-64)", "c-midlife", "35 to 64 years"),
        _g("elder", "Elders (65+)", "c-elder", "65 years and over"),
    ],
    "commute": [
        _g("drove_alone", "Drive", "c-car", "Car, truck or van - as a driver"),
        _g("carpool", "Ride as a passenger", "c-carpool", "Car, truck or van - as a passenger"),
        _g("transit", "Public transit", "c-transit", "Public transit"),
        _g("walk", "Walk", "c-walk", "Walked"),
        _g("other", "Bike, motorcycle & other", "c-bike", "Bicycle + motorcycle, scooter or moped + other method"),
    ],
    "education": [
        _g("less_than_hs", "No certificate, diploma or degree", "c-edu0", "No certificate, diploma or degree"),
        _g("high_school", "High school", "c-edu1", "High (secondary) school diploma or equivalency certificate"),
        _g("some_college", "Trades, college or CEGEP", "c-edu2", "Apprenticeship or trades; college, CEGEP; university below bachelor"),
        _g("bachelors", "Bachelor's degree", "c-edu3", "Bachelor's degree"),
        _g("graduate", "Graduate or professional degree", "c-edu4", "Above bachelor: certificate, medicine/dentistry, master's, doctorate"),
    ],
    "nativity": [
        _g("born_in_state", "Born Canadian (non-immigrants)", "c-local", "Non-immigrants"),
        _g("other_state", "Immigrated before 2016", "c-newcomer", "Immigrants minus 2016 to 2021"),
        _g("foreign_born", "Immigrated 2016–2021", "c-immigrant", "2016 to 2021"),
        _g("native_abroad", "Temporary residents", "c-abroad", "Non-permanent residents"),
    ],
}
ROW_LABELS = {
    "workforce": "Employed residents 15+ by occupation",
    "age": "Residents by age",
    "commute": "Commuters by main mode (usual place of work or no fixed address; people working at home are not counted)",
    "education": "Adults 25-64 by highest certificate, diploma or degree",
    "nativity": "Residents by immigrant status",
}
NOC_OF = {"executive": ["noc0"], "engineer": ["noc2"], "scholar": ["noc4", "noc5"], "healer": ["noc3"],
          "service": ["noc6"], "clerk": ["noc1"], "farmer": ["noc8"], "builder": ["noc7"], "maker": ["noc9"]}
EDU_OF = {"less_than_hs": "no_certificate", "high_school": "high_school", "some_college": "trades_college",
          "bachelors": "bachelors", "graduate": "graduate"}
COMMUTE_OF = {"drove_alone": ["drove"], "carpool": ["passenger"], "transit": ["transit"], "walk": ["walk"],
              "other": ["bike", "other"]}
NATIVITY_OF = {"born_in_state": "non_immigrant", "other_state": "immigrant_old", "foreign_born": "immigrant_recent",
               "native_abroad": "non_permanent"}


def largest_remainder(values: dict[str, float], n: int) -> dict[str, int]:
    """Integer counts summing exactly to n, proportional to `values` (Hamilton's method).

    Ties in the remainders go to the larger value, then to the earlier key, so the result is deterministic.
    Negative values count as 0. All-zero input → all zeros.
    """
    keys = list(values)
    vals = [max(0.0, float(values[k] or 0)) for k in keys]
    total = sum(vals)
    if total <= 0 or n <= 0:
        return {k: 0 for k in keys}
    quotas = [v * n / total for v in vals]
    base = [math.floor(q) for q in quotas]
    left = n - sum(base)
    order = sorted(range(len(keys)), key=lambda i: (-(quotas[i] - base[i]), -vals[i], i))
    for i in order[:left]:
        base[i] += 1
    return dict(zip(keys, base))


def specialists(r: dict, nat: dict) -> list[dict]:
    hi, lo = [], []
    for name in GROUPS:
        a, b = r.get(name), nat.get(name)
        if not a or not b:
            continue
        for k, n in a["counts"].items():
            s, ns = n / a["total"], b["counts"][k] / b["total"]
            if not ns or (s < MIN_SHARE and ns < MIN_SHARE):
                continue
            ratio = s / ns
            item = {"row": name, "key": k, "share": round(s, 3), "national": round(ns, 3), "ratio": round(ratio, 2)}
            if ratio >= SPECIALIST_HIGH:
                hi.append(item)
            elif ratio <= SPECIALIST_LOW:
                lo.append(item)
    hi.sort(key=lambda x: -x["ratio"])
    lo.sort(key=lambda x: x["ratio"])
    return hi[:MAX_HIGH] + lo[:MAX_LOW]


def counts_of(rec: dict, name: str) -> dict | None:
    """Category counts for one row from a census profile, or None when any is missing."""
    if name == "workforce":
        occ = rec.get("occupations") or {}
        vals = {k: (sum(occ[n] for n in ns) if all(occ.get(n) is not None for n in ns) else None) for k, ns in NOC_OF.items()}
    elif name == "age":
        vals = dict(rec.get("age") or {})
    elif name == "commute":
        com = rec.get("commute") or {}
        vals = {k: (sum(com[n] for n in ns) if all(com.get(n) is not None for n in ns) else None) for k, ns in COMMUTE_OF.items()}
    elif name == "education":
        edu = rec.get("education") or {}
        vals = {k: edu.get(v) for k, v in EDU_OF.items()}
    else:
        org = rec.get("origin") or {}
        vals = {k: org.get(v) for k, v in NATIVITY_OF.items()}
    keys = [g["key"] for g in GROUPS[name]]
    if any(vals.get(k) is None for k in keys):
        return None
    return {k: max(0, round(vals[k])) for k in keys}


def row(rec: dict | None, name: str) -> dict | None:
    if not rec:
        return None
    counts = counts_of(rec, name)
    if counts is None:
        return None
    total = sum(counts.values())
    if total <= 0:
        return None
    out = {"total": total, "counts": counts, "shares": {k: round(v / total, 3) for k, v in counts.items()}}
    if name in FIGURES:
        out["figures"] = largest_remainder(counts, FIGURES[name])
    if name == "age":
        med = rec.get("median_age")
        out["median"] = round(med, 1) if med is not None else None
    if name == "education":
        out["bachelors_plus"] = round((counts["bachelors"] + counts["graduate"]) / total, 4)
    if name == "nativity":
        out["foreign_born"] = round((counts["other_state"] + counts["foreign_born"]) / total, 4)  # all immigrants
        out["born_in_state"] = out["shares"]["born_in_state"]
    return out


def full_row(rec: dict | None, nat: dict | None, reliable: bool) -> dict | None:
    parts = {name: row(rec, name) for name in GROUPS}
    if all(v is None for v in parts.values()):
        return None
    if nat is not None:
        parts["specialists"] = specialists(parts, nat)
    parts["reliable"] = reliable
    return parts


def build() -> None:
    census = load_interim("statcan_census")["geos"]
    cities = json.loads((WEB_DATA / "cities.json").read_text())
    national = full_row(census.get("canada:01"), None, True)
    if national is None:
        raise ValueError("statcan_census has no national row")
    national.pop("reliable", None)
    national["specialists"] = []
    out = {}
    for c in cities:
        rec = census.get(f"{'cma' if c['metro'] else 'ca'}:{c['id']}")
        out[c["id"]] = full_row(rec, national, True)
    doc = {
        "version": 1,
        "vintage": "2021 Census of Population",
        "year": 2021,
        "sources": ["statcan_census"],
        "figures": dict(FIGURES),
        "rows": dict(ROW_LABELS),
        "groups": GROUPS,
        "rule": {
            "specialist_high": SPECIALIST_HIGH, "specialist_low": SPECIALIST_LOW, "min_share": MIN_SHARE,
            "max_high": MAX_HIGH, "max_low": MAX_LOW,
            "text": f"Figures are rounded with the largest-remainder method so each row adds up exactly. A "
                    f"specialist is a category whose share is at least {SPECIALIST_HIGH:g}× or at most "
                    f"{SPECIALIST_LOW:g}× the national share (categories under {MIN_SHARE:.0%} both here and "
                    f"nationally are skipped); up to {MAX_HIGH} over- and {MAX_LOW} under-represented are listed. "
                    f"All rows are 2021 Census counts (randomly rounded by Statistics Canada). Commute shares are of "
                    f"commuters (usual place of work or no fixed workplace address), not of all residents; in May 2021 many people worked from home.",
        },
        "national": national,
        "cities": out,
    }
    write_web("citizens.json", doc)
    print(f"    {sum(1 for v in out.values() if v)} of {len(out)} cities with citizen rows")


# ---------------------------------------------------------------------------------------------- check


def _check_row(cid: str, r: dict, bad) -> None:
    for name in GROUPS:
        if name not in r:
            bad(f"{cid}: missing row {name!r}")
            continue
        v = r[name]
        if v is None:
            continue
        keys = [g["key"] for g in GROUPS[name]]
        if list(v.get("counts", {})) != keys or list(v.get("shares", {})) != keys:
            bad(f"{cid}: {name} categories differ from groups")
            continue
        if any(x is None or x < 0 for x in v["counts"].values()):
            bad(f"{cid}: {name} has negative or null counts")
        if abs(sum(v["counts"].values()) - v["total"]) > max(2, 0.001 * v["total"]):
            bad(f"{cid}: {name} counts sum {sum(v['counts'].values())} != total {v['total']}")
        if name in FIGURES:
            f = v.get("figures") or {}
            if list(f) != keys or sum(f.values()) != FIGURES[name]:
                bad(f"{cid}: {name} figures must cover every category and sum to {FIGURES[name]}")


def check(web_dir: Path) -> list[tuple[str, str]]:
    web_dir = Path(web_dir)
    p = web_dir / "citizens.json"
    if not p.exists():
        return [("NOTE", "citizens.json: missing (optional, skipped)")]
    out: list[tuple[str, str]] = []
    bad = lambda m: out.append(("FAIL", f"citizens.json: {m}"))  # noqa: E731
    try:
        doc = json.loads(p.read_text())
    except ValueError as exc:
        return [("FAIL", f"citizens.json: invalid JSON ({exc})")]
    if not isinstance(doc, dict):
        return [("FAIL", "citizens.json: top level is not an object")]
    for k in ("version", "vintage", "year", "sources", "figures", "groups", "national", "cities"):
        if k not in doc:
            bad(f"missing key {k!r}")
    if out:
        return out
    sp = web_dir / "sources.json"
    if sp.exists() and isinstance(doc["sources"], list):
        try:
            known = {x.get("id") for x in json.loads(sp.read_text()) if isinstance(x, dict)}
        except (ValueError, AttributeError):
            known = None
        if known is not None and set(doc["sources"]) - known:
            out.append(("WARN", f"citizens.json: sources missing from sources.json: {sorted(set(doc['sources']) - known)}"))
    if doc["version"] != 1:
        bad(f"version {doc['version']!r} != 1")
    if doc["figures"] != FIGURES:
        bad(f"figures {doc['figures']} != {FIGURES}")
    for name, gs in GROUPS.items():
        got = [g.get("key") for g in doc["groups"].get(name, [])]
        if got != [g["key"] for g in gs]:
            bad(f"groups.{name} keys {got} differ from the contract")
        for g in doc["groups"].get(name, []):
            if not g.get("label") or not g.get("lines"):
                bad(f"groups.{name}.{g.get('key')}: label and lines are required")
    if not isinstance(doc["national"], dict):
        bad("national row missing")
    else:
        _check_row("national", doc["national"], bad)
    cities = doc["cities"] if isinstance(doc["cities"], dict) else {}
    cp = web_dir / "cities.json"
    if cp.exists():
        try:
            ids = {c.get("id") for c in json.loads(cp.read_text()) if isinstance(c, dict)}
        except (ValueError, TypeError, AttributeError):
            ids = None
        if ids is not None:
            if ids - set(cities):
                bad(f"{len(ids - set(cities))} cities.json ids missing, e.g. {sorted(ids - set(cities))[:3]}")
            if set(cities) - ids:
                bad(f"{len(set(cities) - ids)} ids not in cities.json")
    n_null = 0
    row_null = {name: 0 for name in GROUPS}
    for cid, r in cities.items():
        if r is None:
            n_null += 1
            continue
        _check_row(cid, r, bad)
        for name in GROUPS:
            if r.get(name) is None:
                row_null[name] += 1
        if not isinstance(r.get("reliable"), bool):
            bad(f"{cid}: reliable must be a boolean")
    if any(lv == "FAIL" for lv, _ in out[:50]):
        return out[:50]
    out.append(("PASS", f"citizens.json: {len(cities)} cities, {n_null} with no census citizen rows"))
    out.append(("NOTE", "citizens.json: cities without a row (Census left them out): "
                + ", ".join(f"{k} {v}" for k, v in row_null.items())))
    return out
