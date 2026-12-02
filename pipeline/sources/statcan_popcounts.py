"""2021 Census population and dwelling counts for census subdivisions (municipalities, reserves, unorganized
areas: table 98-10-0002) and designated places (small unincorporated communities: table 98-10-0012), Statistics
Canada. Names only, no coordinates: the places builder matches them to CGNDB places by name within the province.

process() → {"areas": [{dguid, level: "csd" | "dpl", name, prov, pop, dwellings, occupied, land_km2}]}.
"""

from __future__ import annotations

import csv
import io
import zipfile

from ..core.source import Source, SourceInfo

TABLES = {"csd": "98100002", "dpl": "98100012"}
LEVEL = {"csd": "A0005", "dpl": "A0006"}
PR = {"10": "NL", "11": "PE", "12": "NS", "13": "NB", "24": "QC", "35": "ON", "46": "MB", "47": "SK", "48": "AB",
      "59": "BC", "60": "YT", "61": "NT", "62": "NU"}


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


class StatcanPopcounts(Source):
    info = SourceInfo(
        id="statcan_popcounts",
        title="2021 Census population and dwelling counts: census subdivisions (98-10-0002) and designated places "
              "(98-10-0012)",
        publisher="Statistics Canada",
        homepage="https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=9810000201",
        license="Statistics Canada Open Licence",
        description="Population, private dwellings and land area of every municipality, reserve and unorganized area, "
        "and of every designated place (a small community that is not a municipality), 2021 Census.",
        used_for=["The population of every town, village and reserve"],
    )

    def fetch(self, force=False):
        for t in TABLES.values():
            self.download(f"https://www150.statcan.gc.ca/n1/tbl/csv/{t}-eng.zip", f"{t}-eng.zip", force=force,
                          expect_binary=True)

    def process(self):
        out = []
        for level, t in TABLES.items():
            with zipfile.ZipFile(self.raw_dir / f"{t}-eng.zip") as z:
                name = next(n for n in z.namelist() if n.endswith(".csv") and "Meta" not in n)
                for r in csv.DictReader(io.TextIOWrapper(z.open(name), encoding="utf-8-sig")):
                    dg = r["DGUID"]
                    if dg[4:9] != LEVEL[level]:
                        continue
                    col = lambda key: next(v for k, v in r.items() if key in k)
                    out.append({"dguid": dg, "level": level, "name": r["GEO"].strip(), "prov": PR.get(dg[9:11]),
                                "pop": _num(col("Population, 2021")), "dwellings": _num(col("Total private dwellings, 2021")),
                                "occupied": _num(col("occupied by usual residents, 2021")),
                                "land_km2": _num(col("Land area in square kilometres, 2021"))})
        print(f"    {sum(a['level'] == 'csd' for a in out)} census subdivisions, {sum(a['level'] == 'dpl' for a in out)} "
              "designated places")
        return {"vintage": "2021 Census", "_files": [f"{t}-eng.zip" for t in TABLES.values()], "areas": out}
