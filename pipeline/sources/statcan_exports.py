"""Statistics Canada table 12-10-0137: goods exports by the census metropolitan area of the exporting establishment.

Trade by exporter characteristics: the value of goods exported (thousands of dollars) and the number of exporting
establishments, by CMA (2021 boundaries, the 41 CMAs; census agglomerations are only in "Non-CMA"), each year since
2000, also split by how many partner countries an establishment exported to. Goods only (customs records), credited to
the CMA where the exporting establishment is, which need not be where the goods were made or shipped from.
"""

from __future__ import annotations

import csv
import io
import zipfile
from collections import defaultdict

from ..core import statcan
from ..core.source import Source, SourceInfo

PID = "12100137"
MEASURE = {"Value of exports": "value", "Number of exporting establishments": "establishments"}
PARTNERS = {"All partner countries": "all", "1 partner country": "one", "2 or more partner countries": "multi"}


def _num(v: str) -> float | None:
    try:
        return float(v) if v not in ("", None) else None
    except ValueError:
        return None


class StatcanExports(Source):
    info = SourceInfo(
        id="statcan_exports",
        title="Trade in goods by exporter characteristics, by census metropolitan area (12-10-0137)",
        publisher="Statistics Canada",
        homepage=statcan.page(PID),
        license="Statistics Canada Open Licence",
        description="Value of goods exported and number of exporting establishments by the census metropolitan area "
        "where the exporting establishment is located, every year since 2000, split by number of partner countries. "
        "Goods only (no services); credited to the establishment's CMA, not to where the goods were made.",
        used_for=["City exports (city panel, Commerce advisor)"],
    )

    def fetch(self, force=False):
        self.download(statcan.url(PID), f"{PID}-eng.zip", force=force, expect_binary=True)

    def process(self):
        with zipfile.ZipFile(self.raw_dir / f"{PID}-eng.zip") as z:
            text = z.read(f"{PID}.csv").decode("utf-8-sig")
        out: dict[str, dict] = defaultdict(lambda: defaultdict(dict))  # geo → year → {value_all, establishments_all, …}
        for r in csv.DictReader(io.StringIO(text)):
            d = r["DGUID"]
            geo = "canada" if r["GEO"] == "Canada" else f"cma:{d[9:]}" if d[4:9] == "S0503" else \
                "non_cma" if r["GEO"].startswith("Non-Census") else "all_cma" if r["GEO"].startswith("Census metro") else None
            m, pc = MEASURE.get(r["Estimates"]), PARTNERS.get(r["Partner countries"])
            if not geo or not m or not pc:
                continue
            v = _num(r["VALUE"])
            if v is not None and m == "value":
                v = v * 1000 if r["SCALAR_FACTOR"].startswith("thousand") else v
            out[geo][r["REF_DATE"]][f"{m}_{pc}"] = None if v is None else round(v)
        years = sorted({y for g in out.values() for y in g})
        n = sum(1 for g in out if g.startswith("cma:"))
        print(f"    {n} CMAs, years {years[0]}–{years[-1]}; Canada {years[-1]}: "
              f"${(out['canada'][years[-1]].get('value_all') or 0) / 1e9:,.1f}B")
        return {"vintage": f"Trade in goods by exporter characteristics, {years[0]}–{years[-1]}", "_files": [f"{PID}-eng.zip"],
                "years": years, "geos": {g: dict(v) for g, v in out.items()}}
