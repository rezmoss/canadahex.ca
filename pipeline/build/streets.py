"""Street life: the numbers behind the close-up city animation, per city (streets.json).

* commute: how employed residents get to work (2021 Census): car (driver or passenger), transit, walking, cycling,
  other. The share of cars, buses, bikes and pedestrians on a city's streets follows it.
* starts: CMHC housing starts over the latest 12 months, and per 1,000 households (2021 Census): construction cranes.
  Only the metro areas CMHC surveys monthly have it.
* crime: Crime Severity Index and weighted clearance rate (35-10-0026), and incidents per 100,000 people for motor
  vehicle theft, breaking and entering, robbery and theft under $5,000 (35-10-0177), latest year, for CMAs. How often
  police scenes play follows the CSI; which kind follows the rates; how often the police catch up follows the
  clearance rate.
"""

from __future__ import annotations

import json

from ..core.paths import WEB_DATA
from ..core.store import load_interim_payload, write_web

REQUIRES = ["statcan_census", "statcan_housing", "statcan_crime", "statcan_crime_detail", "cities.json"]
PRODUCES = ["streets.json"]

RULE = ("Close up, a city's streets carry cars, buses, bikes and people walking in its commuting shares (2021 Census); "
        "it has a construction crane for every 8 housing starts a year per 1,000 households (CMHC, latest 12 "
        "months, households 2021, rounded; at most 4; a symbol, not a count of sites); and police scenes play more often where vehicle theft, break-ins, robbery and theft under $5,000 "
        "are more frequent per person (their summed rate against Canada's), their kind following the same rates. "
        "Each moving symbol is a share of commuters by main mode, not a vehicle count.")
NOTE = ("The 2021 Census was taken during the pandemic, when transit use was well below normal. "
        "Police-reported crime counts what reaches the police; CMA figures cover the police services serving each CMA, "
        "which do not match its boundary exactly. The scenes are illustrations of these rates, not of real events.")
DETAIL = ("vehicle_theft", "break_enter", "robbery", "theft_under", "violent", "property")


def build() -> None:
    cities = json.loads((WEB_DATA / "cities.json").read_text())
    census = load_interim_payload("statcan_census")["data"]["geos"]
    housing = load_interim_payload("statcan_housing")
    starts, window = housing["data"]["starts"], housing["data"]["starts_window"]
    crime = load_interim_payload("statcan_crime")["data"]
    detail = load_interim_payload("statcan_crime_detail")["data"]
    cyear, dyear = crime["years"][-1], detail["years"][-1]

    def rates(key):
        row = (detail["geos"].get(key) or {}).get(dyear) or {}
        return {k: (row.get(k) or {}).get("rate") for k in DETAIL}

    out = {}
    for c in cities:
        key = f"{'cma' if c.get('metro') else 'ca'}:{c['id']}"
        g = census.get(key) or {}
        cm = g.get("commute") or {}
        tot = sum(cm.values())
        rec = {}
        if tot:
            rec["commute"] = {"car": round((cm.get("drove", 0) + cm.get("passenger", 0)) / tot, 3),
                              "transit": round(cm.get("transit", 0) / tot, 3), "walk": round(cm.get("walk", 0) / tot, 3),
                              "bike": round(cm.get("bike", 0) / tot, 3), "other": round(cm.get("other", 0) / tot, 3)}
        st = starts.get(key)
        hh = g.get("households")
        if st and st["months"] == 12 and hh:
            rec["starts"] = {"units": st["units"], "per_1000": round(st["units"] / hh * 1000, 1)}
        if c.get("metro"):
            row = (crime["geos"].get(key) or {}).get(cyear)
            if row and row.get("csi") is not None:
                rec["crime"] = {"year": int(cyear), "csi": row["csi"], "clearance": row.get("clearance"),
                                "rates_year": int(dyear), "rates": rates(key)}
        if rec:
            out[c["id"]] = rec
    canada = {"csi": ((crime["geos"].get("canada") or {}).get(cyear) or {}).get("csi"),
              "clearance": ((crime["geos"].get("canada") or {}).get(cyear) or {}).get("clearance"),
              "rates": rates("canada"), "commute": None}
    nat = census.get("canada:01", {}).get("commute") or {}
    if nat:
        t = sum(nat.values())
        canada["commute"] = {"car": round((nat.get("drove", 0) + nat.get("passenger", 0)) / t, 3),
                             "transit": round(nat.get("transit", 0) / t, 3), "walk": round(nat.get("walk", 0) / t, 3),
                             "bike": round(nat.get("bike", 0) / t, 3)}
    write_web("streets.json", {
        "version": 1, "sources": ["statcan_census", "statcan_housing", "statcan_crime", "statcan_crime_detail"],
        "rule": RULE, "note": NOTE, "crime_year": int(cyear), "rates_year": int(dyear), "starts_window": window,
        "canada": canada, "cities": out})
    print(f"    {len(out)} cities: commute {sum('commute' in v for v in out.values())}, starts "
          f"{sum('starts' in v for v in out.values())}, crime {sum('crime' in v for v in out.values())}; "
          f"Canada CSI {canada['csi']}")


def check(web_dir) -> list[tuple[str, str]]:
    from pathlib import Path
    path = Path(web_dir) / "streets.json"
    if not path.exists():
        return [("NOTE", "streets.json not built (optional; run: python -m pipeline build streets)")]
    doc = json.loads(path.read_text())
    probs = []
    for cid, r in doc["cities"].items():
        cm = r.get("commute")
        if cm and abs(sum(cm.values()) - 1) > 0.01:
            probs.append(f"{cid}: commute shares sum to {sum(cm.values()):.3f}")
        cr = r.get("crime")
        if cr and not (0 < cr["csi"] < 500 and 0 <= (cr.get("clearance") or 0) <= 100):
            probs.append(f"{cid}: crime figures out of range")
    out = [("FAIL", "streets.json: " + "; ".join(probs[:6]))] if probs else []
    c = doc["cities"]
    out.append(("PASS", f"streets.json: {len(c)} cities; commute {sum('commute' in v for v in c.values())}, starts "
                        f"{sum('starts' in v for v in c.values())} ({doc['starts_window'][0]} to {doc['starts_window'][1]}), "
                        f"crime {sum('crime' in v for v in c.values())} ({doc['crime_year']})"))
    return out
