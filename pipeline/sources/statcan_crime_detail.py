"""Statistics Canada table 35-10-0177: police-reported incidents by detailed violation, for Canada, the provinces and
territories and the census metropolitan areas (Uniform Crime Reporting Survey), yearly.

Only a few violations are kept, the ones the street view can show: motor vehicle theft, breaking and entering,
robbery, theft under $5,000 (not from a motor vehicle: shoplifting is part of it, not split out) and the totals. Counts are incidents reported to police; CMA figures cover the police services serving each CMA.

process() → {"years": [...], "geos": {"cma:535": {"2024": {"<violation>": {"incidents": n, "rate": r}}}}}
"""

from __future__ import annotations

import csv
import io
import zipfile
from collections import defaultdict

from ..core import statcan
from ..core.source import Source, SourceInfo
from .statcan_crime import geo_key

PID = "35100177"
VIOLATIONS = {
    "Total, all violations [0]": "all",
    "Total, all Criminal Code violations (excluding traffic) [50]": "criminal_code",
    "Total violent Criminal Code violations [100]": "violent",
    "Total robbery [160]": "robbery",
    "Total breaking and entering [210]": "break_enter",
    "Total theft of motor vehicle [220]": "vehicle_theft",
    "Total theft under $5,000 (non-motor vehicle) [240]": "theft_under",
    "Total property crime violations [200]": "property",
}
STATS = {"Actual incidents": "incidents", "Rate per 100,000 population": "rate"}
KEEP_YEARS = 6


class StatcanCrimeDetail(Source):
    info = SourceInfo(
        id="statcan_crime_detail",
        title="Police-reported incidents by detailed violation (35-10-0177)",
        publisher="Statistics Canada",
        homepage=statcan.page(PID),
        license="Statistics Canada Open Licence",
        description="Police-reported incidents and rates per 100,000 people for selected violations (motor vehicle "
        "theft, breaking and entering, robbery, theft $5,000 or under, violent and property crime totals) for Canada, "
        "the provinces and territories and the census metropolitan areas, from the Uniform Crime Reporting Survey.",
        used_for=["Street view: police and crime scenes, how often each kind shows", "City panel: crime detail"],
    )

    def fetch(self, force=False):
        self.download(statcan.url(PID), f"{PID}-eng.zip", force=force, expect_binary=True)

    def process(self):
        out: dict[str, dict] = defaultdict(lambda: defaultdict(lambda: defaultdict(dict)))
        names = set()
        with zipfile.ZipFile(self.raw_dir / f"{PID}-eng.zip") as z, z.open(f"{PID}.csv") as fh:
            reader = csv.DictReader(io.TextIOWrapper(fh, encoding="utf-8-sig"))
            for r in reader:
                v = r["Violations"]
                names.add(v)
                vk, st = VIOLATIONS.get(v), STATS.get(r["Statistics"])
                if not vk or not st or not (r["VALUE"] or "").strip():
                    continue
                g = geo_key(r["GEO"])
                if not g:
                    continue
                out[g][r["REF_DATE"]][vk][st] = float(r["VALUE"])
        missing = [v for v in VIOLATIONS if v not in names]
        if missing:
            raise RuntimeError(f"35-10-0177 no longer has {missing}")
        years = sorted({y for v in out.values() for y in v})[-KEEP_YEARS:]
        geos = {g: {y: {k: dict(s) for k, s in v[y].items()} for y in years if y in v} for g, v in out.items()}
        last = years[-1]
        tor = geos.get("cma:535", {}).get(last, {}).get("vehicle_theft")
        print(f"    {sum(g.startswith('cma:') for g in geos)} CMAs, {years[0]}–{last}; Toronto {last} vehicle theft {tor}")
        return {"vintage": f"Police-reported incidents by violation, {years[0]}–{last}", "_files": [f"{PID}-eng.zip"],
                "years": years, "geos": geos}
