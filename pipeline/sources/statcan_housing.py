"""Housing: what kind of buildings people live in (2021 Census, table 98-10-0040) and how many homes are being built
(CMHC housing starts, table 34-10-0154).

* 98-10-0040: private households by structural type of dwelling (single-detached house, semi-detached, row house,
  duplex flat, apartment under 5 storeys, apartment 5 storeys or more, other single-attached, movable) for Canada, the
  provinces and territories, and every CMA and CA.
* 34-10-0154: CMHC housing starts, monthly, in the selected CMAs CMHC surveys (about 36 metro areas, every unit type).

process() → {"dwellings": {"cma:535": {"single": n, "semi": n, "row": n, "duplex": n, "low_apt": n, "high_apt": n,
             "other": n, "movable": n, "total": n}}, "starts": {"cma:535": {"months": ["2025-11", ...], "units": n}},
             "starts_window": ["2025-11", "2026-10"]}
"""

from __future__ import annotations

import csv
import io
import zipfile
from collections import defaultdict

from ..core import statcan
from ..core.source import Source, SourceInfo

DWELL = "98100040"
STARTS = "34100154"
TYPES = {
    "Total - Structural type of dwelling": "total",
    "Single-detached house": "single",
    "Semi-detached house": "semi",
    "Row house": "row",
    "Apartment or flat in a duplex": "duplex",
    "Apartment in a building that has fewer than five storeys": "low_apt",
    "Apartment in a building that has five or more storeys": "high_apt",
    "Other single-attached house": "other",
    "Movable dwelling": "movable",
}


def _cma_key(dguid: str) -> str | None:
    """'2011S0503602' / '2021S0503602' → 'cma:602'; '2021S0504...' → 'ca:...'; provinces 'pr:35'; Canada."""
    g = statcan.geo_code(dguid) if dguid else None
    if g and g[0] in ("cma", "ca", "pr", "canada"):
        return f"{g[0]}:{g[1]}" if g[0] != "canada" else "canada"
    if dguid and dguid[4:9] == "S0503":
        return f"cma:{dguid[9:]}"
    return None


class StatcanHousing(Source):
    info = SourceInfo(
        id="statcan_housing",
        title="Dwelling types (2021 Census, 98-10-0040) and CMHC housing starts (34-10-0154)",
        publisher="Statistics Canada; Canada Mortgage and Housing Corporation",
        homepage=statcan.page(STARTS),
        license="Statistics Canada Open Licence",
        description="Private households by structural type of dwelling (houses, row houses, low and high-rise "
        "apartments) for every CMA and CA from the 2021 Census, and CMHC's monthly housing starts in the metro areas it "
        "surveys (the latest 12 months summed).",
        used_for=["Street view: building heights and the mix of houses and towers", "Street view: construction cranes"],
    )

    def fetch(self, force=False):
        for pid in (DWELL, STARTS):
            self.download(statcan.url(pid), f"{pid}-eng.zip", force=force, expect_binary=True)

    def _csv(self, pid):
        with zipfile.ZipFile(self.raw_dir / f"{pid}-eng.zip") as z:
            return csv.reader(io.StringIO(z.read(f"{pid}.csv").decode("utf-8-sig")))

    def process(self):
        rows = self._csv(DWELL)
        head = next(rows)
        total_col = head.index("Household size (8):Total - Household size[1]")
        dwell: dict[str, dict] = defaultdict(dict)
        for r in rows:
            if len(r) <= total_col:
                continue
            key, typ = _cma_key(r[2]), TYPES.get(r[3])
            if not key or not typ or not r[total_col].strip().isdigit():
                continue
            dwell[key][typ] = int(r[total_col])

        rows = self._csv(STARTS)
        head = next(rows)
        ix = {h: k for k, h in enumerate(head)}
        monthly: dict[str, dict[str, int]] = defaultdict(dict)
        for r in rows:
            if len(r) < len(head) or r[ix["Housing estimates"]] != "Housing starts" or r[ix["Type of unit"]] != "Total units":
                continue
            key = _cma_key(r[ix["DGUID"]])
            if not key or not key.startswith("cma:") or not r[ix["VALUE"]].strip():
                continue
            monthly[key][r[ix["REF_DATE"]]] = int(float(r[ix["VALUE"]]))
        last = max(m for v in monthly.values() for m in v)
        months = sorted({m for v in monthly.values() for m in v if m <= last})[-12:]
        starts = {k: {"units": sum(v.get(m, 0) for m in months), "months": len([m for m in months if m in v])}
                  for k, v in monthly.items() if any(m in v for m in months)}
        print(f"    dwellings for {sum(k.startswith(('cma:', 'ca:')) for k in dwell)} CMAs/CAs; "
              f"starts for {len(starts)} CMAs, {months[0]}–{months[-1]}; Toronto {starts.get('cma:535', {}).get('units')}")
        return {"vintage": f"2021 Census dwellings; CMHC housing starts {months[0]} to {months[-1]}",
                "_files": [f"{DWELL}-eng.zip", f"{STARTS}-eng.zip"],
                "dwellings": dict(dwell), "starts": starts, "starts_window": [months[0], months[-1]]}
