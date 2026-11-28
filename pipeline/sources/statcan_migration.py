"""Statistics Canada table 17-10-0154: migrants between census metropolitan areas and census agglomerations.

One row per (year, origin, destination): people who moved from one CMA/CA (or the area outside them in a province)
to another, within or between provinces, over a July–June year, on 2021 boundaries. International moves and moves
within one CMA/CA are not in it. The origin carries a DGUID; the destination is a name, matched back through the
origin names. Ottawa – Gatineau also appears as its Ontario and Quebec parts; those part rows are dropped so no move
is counted twice.
"""

from __future__ import annotations

import csv
import io
import zipfile
from collections import defaultdict

from ..core import statcan
from ..core.source import Source, SourceInfo

PID = "17100154"
PROVINCES = {
    "Newfoundland and Labrador": "NL", "Prince Edward Island": "PE", "Nova Scotia": "NS", "New Brunswick": "NB",
    "Quebec": "QC", "Ontario": "ON", "Manitoba": "MB", "Saskatchewan": "SK", "Alberta": "AB",
    "British Columbia": "BC", "Yukon": "YT", "Northwest Territories": "NT", "Nunavut": "NU",
}
OUTSIDE = "Area outside census metropolitan areas and census agglomerations, "


def _code(name: str, dguid: str) -> str | None:
    """'cma:535' / 'ca:…' / 'out:ON' for the whole areas; None for the Ottawa – Gatineau parts."""
    if name.startswith(OUTSIDE):
        pr = PROVINCES.get(name[len(OUTSIDE):].strip())
        return f"out:{pr}" if pr else None
    level = dguid[4:9]
    if level == "S0503":
        return f"cma:{dguid[9:]}"
    if level == "S0504":
        return f"ca:{dguid[9:]}"
    return None


class StatcanMigration(Source):
    info = SourceInfo(
        id="statcan_migration",
        title="Interprovincial and intraprovincial migrants, by CMA and CA of origin and destination (17-10-0154)",
        publisher="Statistics Canada",
        homepage=statcan.page(PID),
        license="Statistics Canada Open Licence",
        description="Estimated people who moved between census metropolitan areas and census agglomerations (and the "
        "areas outside them in each province), within and between provinces, each July–June year, 2021 boundaries. "
        "International migration and moves within one metro area are not included.",
        used_for=["Migration routes (the largest net flows of people between cities)"],
    )

    def fetch(self, force=False):
        self.download(statcan.url(PID), f"{PID}-eng.zip", force=force, expect_binary=True)

    def process(self):
        with zipfile.ZipFile(self.raw_dir / f"{PID}-eng.zip") as z:
            text = z.read(f"{PID}.csv").decode("utf-8-sig")
        rows = list(csv.DictReader(io.StringIO(text)))
        names: dict[str, str | None] = {}
        for r in rows:
            names.setdefault(r["GEO"], _code(r["GEO"], r["DGUID"]))
        flows: dict[str, dict[str, dict[str, int]]] = defaultdict(lambda: defaultdict(dict))
        unmatched = set()
        for r in rows:
            o, dname = names.get(r["GEO"]), r["Geography of destination"]
            if dname not in names:
                unmatched.add(dname)
                continue
            d = names[dname]
            if not o or not d or o == d or r["VALUE"] in ("", None):
                continue
            flows[o][d][r["REF_DATE"]] = int(float(r["VALUE"]))
        if unmatched:
            raise ValueError(f"migration: destinations with no origin row: {sorted(unmatched)[:5]}")
        years = sorted({r["REF_DATE"] for r in rows})
        n = sum(len(v) for v in flows.values())
        print(f"    {len(flows)} origins, {n} origin→destination pairs, years {years[0]}–{years[-1]}")
        return {"vintage": f"Migrants between CMAs and CAs, {years[0]} to {years[-1]} (July–June years)",
                "_files": [f"{PID}-eng.zip"], "years": years,
                "names": {c: n for n, c in names.items() if c},
                "flows": {o: dict(d) for o, d in flows.items()}}
