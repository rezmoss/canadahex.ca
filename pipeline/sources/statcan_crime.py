"""Statistics Canada table 35-10-0026: Crime Severity Index (CSI) and weighted clearance rates, for Canada, the
provinces and territories and the census metropolitan areas, from police-reported crime (Uniform Crime Reporting
Survey). The CSI weights each offence by its seriousness (average sentences) and is set to 100 for Canada in 2006.
CMA figures cover the police services that serve each CMA, which do not match its boundary exactly.
"""

from __future__ import annotations

import csv
import io
import re
import zipfile
from collections import defaultdict

from ..core import statcan
from ..core.source import Source, SourceInfo

PID = "35100026"
STATS = {"Crime severity index": "csi", "Violent crime severity index": "violent",
         "Non-violent crime severity index": "nonviolent", "Weighted clearance rate": "clearance"}
CODE = re.compile(r"\[(\d+(?:/\d+)?)\]\s*$")


def geo_key(name: str) -> str | None:
    """'Toronto, Ontario [35535]' → 'cma:535'; 'Ontario [35]' → 'pr:35'; 'Canada' → 'canada'. CMA parts → None."""
    if name == "Canada":
        return "canada"
    m = CODE.search(name)
    if not m or "part" in name:
        return None
    code = m.group(1)
    if "/" in code:  # Ottawa – Gatineau as a whole: [24505/35505]
        return f"cma:{code.split('/')[0][-3:]}"
    return f"pr:{code}" if len(code) == 2 else f"cma:{code[-3:]}"


class StatcanCrime(Source):
    info = SourceInfo(
        id="statcan_crime",
        title="Crime Severity Index and weighted clearance rates (35-10-0026)",
        publisher="Statistics Canada",
        homepage=statcan.page(PID),
        license="Statistics Canada Open Licence",
        description="Police-reported Crime Severity Index (all, violent and non-violent; Canada 2006 = 100) and "
        "weighted clearance rates for Canada, the provinces and territories and the census metropolitan areas, yearly.",
        used_for=["Crime severity lens", "City panel: crime severity"],
    )

    def fetch(self, force=False):
        self.download(statcan.url(PID), f"{PID}-eng.zip", force=force, expect_binary=True)

    def process(self):
        with zipfile.ZipFile(self.raw_dir / f"{PID}-eng.zip") as z:
            text = z.read(f"{PID}.csv").decode("utf-8-sig")
        out: dict[str, dict] = defaultdict(lambda: defaultdict(dict))
        for r in csv.DictReader(io.StringIO(text)):
            g, st = geo_key(r["GEO"]), STATS.get(r["Statistics"])
            if not g or not st or r["VALUE"] in ("", None):
                continue
            out[g][r["REF_DATE"]][st] = float(r["VALUE"])
        years = sorted({y for v in out.values() for y in v})
        n = sum(1 for g in out if g.startswith("cma:"))
        last = years[-1]
        print(f"    {n} CMAs, {sum(1 for g in out if g.startswith('pr:'))} provinces/territories, {years[0]}–{last}; "
              f"Canada {last} CSI {out['canada'][last].get('csi')}")
        return {"vintage": f"Crime Severity Index, {years[0]}–{last}", "_files": [f"{PID}-eng.zip"], "years": years,
                "geos": {g: dict(v) for g, v in out.items()}}
