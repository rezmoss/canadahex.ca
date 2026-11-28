"""Canadian Freight Analysis Framework (CFAF): origin and destination of transported commodities.

Statistics Canada table 23-10-0142 (annual, 2011–2017): shipments between 25 Canadian zones (12 census metropolitan
areas, the rest of each province that has one, the other provinces and the three territories) plus the United States
and Mexico and other countries, by mode (air, rail, for-hire truck), commodity group (12 SCTG groups) and
characteristic (shipments, weight, revenue, distance, tonne-kilometres, value).

The table holds only the cells StatCan publishes: suppressed ("x") cells are absent from every sum here, so totals
are lower bounds. Marine, pipeline and private (own-account) trucking are not covered by the CFAF.
"""

from __future__ import annotations

import csv
import io
import re
import zipfile
from collections import defaultdict

from ..core import statcan
from ..core.source import Source, SourceInfo

PID = "23100142"
MODES = {"Truck (for-hire)": "truck", "Rail": "rail", "Air": "air"}
CHARS = {"Value": 0, "Weight": 1, "Tonne-kilometres": 2}  # → index in the per-mode [value $, weight kg, t-km]
PROVINCES = {  # name in the table → (province abbr, SGC code)
    "Newfoundland and Labrador": ("NL", "10"), "Prince Edward Island": ("PE", "11"), "Nova Scotia": ("NS", "12"),
    "New Brunswick": ("NB", "13"), "Quebec": ("QC", "24"), "Ontario": ("ON", "35"), "Manitoba": ("MB", "46"),
    "Saskatchewan": ("SK", "47"), "Alberta": ("AB", "48"), "British Columbia": ("BC", "59"), "Yukon": ("YT", "60"),
    "Northwest Territories": ("NT", "61"), "Nunavut": ("NU", "62"),
}
FOREIGN = {"United States and Mexico": "usmx", "Other international": "intl"}
_SUFFIX = re.compile(r",\s*(origin|destination) of shipments$")


def zone_of(label: str, dguid: str = "") -> dict:
    """{"id", "name", "kind": metro|rest_of_state|state|foreign, "state", "cma", "label"} for a table geography."""
    name = _SUFFIX.sub("", label).strip()
    if name in FOREIGN:
        return {"id": FOREIGN[name], "name": name, "kind": "foreign", "state": None, "cma": None, "label": name}
    if name in PROVINCES:
        abbr = PROVINCES[name][0]
        return {"id": abbr, "name": name, "kind": "state", "state": abbr, "cma": None, "label": name}
    if name.startswith("Rest of "):
        abbr = PROVINCES[name[len("Rest of "):]][0]
        return {"id": f"{abbr}-rest", "name": name, "kind": "rest_of_state", "state": abbr, "cma": None,
                "label": name}
    city, prov = [s.strip() for s in name.rsplit(",", 1)]
    m = re.search(r"S0503(\d{3})$", dguid or "")
    cma = m.group(1) if m else None
    return {"id": cma or city, "name": city, "kind": "metro", "state": PROVINCES[prov][0], "cma": cma, "label": name}


class StatcanFreight(Source):
    info = SourceInfo(
        id="statcan_freight",
        title="Origin and destination of transported commodities, Canadian Freight Analysis Framework (table 23-10-0142)",
        publisher="Statistics Canada",
        homepage=statcan.page("23100142"),
        license="Statistics Canada Open Licence",
        description="Annual estimates (2011–2017) of freight moved between 25 Canadian zones (12 census metropolitan "
        "areas, the rest of their provinces, the other provinces and the territories) and to and from the United "
        "States, Mexico and other countries, by mode (air, rail, for-hire truck) and commodity group, in dollars, "
        "kilograms and tonne-kilometres. Suppressed cells are left out, so sums are lower bounds; marine, pipeline "
        "and own-account trucking are not covered.",
        used_for=["trade.json (trade routes between cities)", "Commerce advisor"],
    )

    def fetch(self, force=False):
        self.download(statcan.url(PID), f"{PID}-eng.zip", force=force, expect_binary=True)

    def process(self):
        path = self.raw_dir / f"{PID}-eng.zip"
        zones: dict[str, dict] = {}
        commodities: dict[str, str] = {}
        # year → (origin, destination) → {"modes": {mode: [value, kg, tkm]}, "commodities": {code: value}}
        flows: dict[str, dict] = defaultdict(lambda: defaultdict(lambda: {"modes": defaultdict(lambda: [0.0, 0.0, 0.0]),
                                                                          "commodities": defaultdict(float)}))
        cells = defaultdict(lambda: [0, 0])  # year → [published value cells, suppressed value cells]
        with zipfile.ZipFile(path) as z, z.open(f"{PID}.csv") as raw:
            reader = csv.reader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))
            h = {k: i for i, k in enumerate(next(reader))}
            for row in reader:
                if len(row) < len(h) - 1:
                    continue
                char = row[h["Characteristics"]]
                if char not in CHARS:
                    continue
                o = zone_of(row[h["GEO"]], row[h["DGUID"]])
                zones.setdefault(o["id"], o)
                d_id = _SUFFIX.sub("", row[h["Geography, destination of shipments"]]).strip()  # a label for now
                mode = MODES[row[h["Mode of transportation"]]]
                com = row[h["Commodity group"]]
                m = re.match(r"^(.*?)\s*\[([\d, ]+)\]$", com)
                cname, ccode = (m.group(1), m.group(2).split(",")[0].strip()) if m else (com, com)
                commodities[ccode] = cname
                year = row[h["REF_DATE"]][:4]
                val, status = row[h["VALUE"]].strip(), row[h["STATUS"]].strip()
                if char == "Value":
                    cells[year][1 if (not val or status in ("x", "F", "..")) else 0] += 1
                if not val or status in ("x", "F", ".."):
                    continue
                v = float(val)
                f = flows[year][(o["id"], d_id)]
                f["modes"][mode][CHARS[char]] += v
                if char == "Value":
                    f["commodities"][ccode] += v
        # Destination labels carry no DGUID: map them to the origin zones by label.
        label_id = {zz["label"]: k for k, zz in zones.items()}
        for year in list(flows):
            remapped = {}
            for (a, dl), f in flows[year].items():
                if dl not in label_id:
                    raise ValueError(f"destination {dl!r} matches no origin zone")
                remapped[(a, label_id[dl])] = f
            flows[year] = remapped
        years = sorted(flows)
        latest = years[-1]
        pairs = []
        for (a, b), f in sorted(flows[latest].items()):
            pairs.append({"a": a, "b": b,
                          "modes": {m: [round(x[0]), round(x[1]), round(x[2])] for m, x in sorted(f["modes"].items())},
                          "commodities": sorted(([c, round(v)] for c, v in f["commodities"].items() if v > 0),
                                                key=lambda t: -t[1])})
        pub, sup = cells[latest]
        print(f"    {len(zones)} zones, {len(pairs)} origin-destination pairs in {latest} "
              f"({pub} published value cells, {sup} suppressed)")
        return {
            "vintage": f"Canadian Freight Analysis Framework, {latest} (table 23-10-0142)",
            "_files": [f"{PID}-eng.zip"],
            "year": int(latest), "years": [int(y) for y in years],
            "zones": dict(sorted(zones.items())),
            "modes": [{"id": v, "name": k} for k, v in MODES.items()],
            "commodities": dict(sorted(commodities.items())),
            "units": {"value": "current Canadian dollars", "weight": "kilograms", "tkm": "tonne-kilometres"},
            "suppressed_value_cells": sup, "published_value_cells": pub,
            "pairs": pairs,
        }
