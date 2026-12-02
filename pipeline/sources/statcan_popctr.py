"""Population of every population centre (2021 Census, table 98-10-0011).

A population centre is a built-up area of at least 1,000 people and 400 per km² (Port Stanley, Aylmer, Tofino …).
Their outlines and points come with statcan_boundaries ("centres"); this table adds the counts, joined by PCUID.

process() → {"centres": {"0666": {"pop": 3008, "pop16": 2231, "dwellings": 1702, "land_km2": 3.78}, ...}}
"""

from __future__ import annotations

from ..core import statcan
from ..core.source import Source, SourceInfo

PID = "98100011"
FIELDS = {
    "Population, 2021": "pop",
    "Population, 2016": "pop16",
    "Total private dwellings, 2021": "dwellings",
    "Land area in square kilometres, 2021": "land_km2",
}


class StatcanPopulationCentres(Source):
    info = SourceInfo(
        id="statcan_popctr",
        title="Population and dwelling counts of population centres (2021 Census, 98-10-0011)",
        publisher="Statistics Canada",
        homepage=statcan.page(PID),
        license="Statistics Canada Open Licence",
        description="The 2021 and 2016 population, private dwellings and land area of each of Canada's 1,030 population "
        "centres (built-up areas of at least 1,000 people), the towns and villages shown on the map's Places layer.",
        used_for=["Places: population of every town and village"],
    )

    def fetch(self, force=False):
        self.download(statcan.url(PID), f"{PID}-eng.zip", force=force, expect_binary=True)

    def process(self):
        out: dict[str, dict] = {}
        for r in statcan.rows(self.raw_dir / f"{PID}-eng.zip", geo_levels=("pc",)):
            key = FIELDS.get(r["col"])
            if key is None or r["value"] is None:
                continue
            v = r["value"]
            out.setdefault(r["code"], {})[key] = round(v, 2) if key == "land_km2" else int(v)
        print(f"    {len(out)} population centres, {sum(c.get('pop', 0) for c in out.values()):,} people")
        return {"vintage": "2021 Census of Population", "_files": [f"{PID}-eng.zip"], "centres": out}
