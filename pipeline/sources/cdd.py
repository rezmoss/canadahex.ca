"""Canadian Disaster Database (Public Safety Canada): the 2022 open-data extract, plus the annual CPI to restate costs.

One XLSX row per event since 1900 (natural, technological and conflict events that affected Canadians), with type,
start and end dates (Excel day serials), deaths, injuries, evacuations, the free-text PLACE, a geometry (a POINT or a
POLYGON in lon/lat WKT), the provinces affected (space-separated abbreviations; "IN" = international) and costs in
dollars of the year the event happened or the payment was made. CDD cost data is not standardised and recent figures
are preliminary (see the dataset notes).

The CPI (table 18-10-0005, annual average, Canada, all items) restates each event's TOTAL_COST in dollars of the
latest CPI year, as the CDD itself recommends for comparisons.
"""

from __future__ import annotations

import re
from datetime import date, timedelta

from ..core import statcan
from ..core.source import Source, SourceInfo
from ._resource_util import xlsx_records

XLSX_URL = ("https://open.canada.ca/data/dataset/1c3d15f9-9cfa-4010-8462-0d67e493d9b9/resource/"
            "c701e05e-4554-4c96-b7c9-0ec4a845fe91/download/cdd-extract-1.xlsx")
XLSX = "cdd-extract-1.xlsx"
CPI_PID = "18100005"
PROVINCES = {"NL", "PE", "NS", "NB", "QC", "ON", "MB", "SK", "AB", "BC", "YT", "NT", "NU"}
COSTS = ["TOTAL_COST", "OGD_COSTS", "MUNICIPAL_COSTS", "FED_DFAA_PAYMENTS", "PROV_DFAA_PAYMENTS",
         "PROV_DEPT_PAYMENTS", "INSURANCE_PAYMENTS", "NGO_PAYMENTS"]
_NUM = re.compile(r"^-?\d+(\.\d+)?([eE][-+]?\d+)?$")


def _num(v: str | None) -> float | None:
    v = (v or "").strip()
    return float(v) if _NUM.match(v) else None


def _date(v: str | None) -> str | None:
    n = _num(v)
    if n is None or n < 1:
        return None
    return (date(1899, 12, 30) + timedelta(days=int(n))).isoformat()


def _rings(body: str) -> list[list[list[float]]]:
    """Rings of a WKT POLYGON/MULTIPOLYGON body as [[lon, lat], ...] (3 decimals)."""
    out = []
    for ring in re.findall(r"\(([^()]+)\)", body):
        pts = []
        for pair in ring.split(","):
            xy = pair.split()
            if len(xy) >= 2:
                pts.append([round(float(xy[0]), 3), round(float(xy[1]), 3)])
        if len(pts) >= 3:
            out.append(pts)
    return out


def parse_geometry(wkt: str | None) -> dict | None:
    wkt = (wkt or "").strip()
    m = re.match(r"^POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)$", wkt)
    if m:
        lon, lat = m.group(1), m.group(2)
        # A point given in whole degrees ("-81 44") is a rough regional centroid, not a place.
        coarse = "." not in lon and "." not in lat
        return {"type": "point", "lon": float(lon), "lat": float(lat), "coarse": coarse}
    if wkt.upper().startswith(("POLYGON", "MULTIPOLYGON")):
        rings = _rings(wkt)
        return {"type": "polygon", "rings": rings} if rings else None
    return None


class CanadianDisasterDatabase(Source):
    info = SourceInfo(
        id="cdd",
        title="Canadian Disaster Database (open-data extract, 2022)",
        publisher="Public Safety Canada",
        homepage="https://open.canada.ca/data/en/dataset/1c3d15f9-9cfa-4010-8462-0d67e493d9b9",
        license="Open Government Licence – Canada",
        description="Significant disasters since 1900 that affected Canadians (10+ deaths, 100+ affected, a call "
        "for assistance, historical significance or damage a community cannot absorb), with dates, place, "
        "geometry, provinces, deaths, evacuations and costs. Costs are in dollars of the event year, not "
        "standardised and preliminary for recent events; here they are also restated with the annual CPI "
        "(Statistics Canada table 18-10-0005).",
        used_for=["disasters.json (disaster events by census division and province, costliest events)",
                  "Disasters lens", "Culture advisor"],
    )

    def fetch(self, force=False):
        self.download(XLSX_URL, XLSX, force=force, expect_binary=True)
        self.download(statcan.url(CPI_PID), f"{CPI_PID}-eng.zip", force=force, expect_binary=True)

    def process(self):
        cpi = {}
        for r in statcan.rows(self.raw_dir / f"{CPI_PID}-eng.zip",
                              lambda r: r["dims"].get("Products and product groups") == "All-items",
                              geo_levels=("canada",)):
            if r["value"] is not None:
                cpi[int(r["ref"][:4])] = r["value"]
        cpi_year = max(cpi)

        events = []
        for r in xlsx_records(self.raw_dir / XLSX, "EVENT_ID"):
            eid = (r.get("EVENT_ID") or "").strip()
            if not eid:
                continue
            start = _date(r.get("EVENT_START_DATE"))
            provs = (r.get("PROVINCES_AFFECTED / PROVINCES AFFECTÉES") or "").split()
            costs = {k.lower(): _num(r.get(k)) for k in COSTS}
            total = costs["total_cost"]
            year = int(start[:4]) if start else None
            adj = None
            if total is not None and year is not None:
                base = cpi.get(max(year, min(cpi)))  # the CDD's own rule: 1914 CPI for earlier events
                adj = round(total * cpi[cpi_year] / base) if base else None
            events.append({
                "id": int(eid),
                "category": r.get("EVENT_CATEGORY_NAME"), "group": r.get("EVENT_GROUP_NAME"),
                "subgroup": r.get("EVENT_SUBGROUP_NAME"), "type": r.get("EVENT_TYPE"),
                "type_name": r.get("EVENT_TYPE_DESCRIPTION"),
                "start": start, "end": _date(r.get("EVENT_END_DATE")),
                "dead": _num(r.get("DEAD")), "injured": _num(r.get("INJURED")), "evacuated": _num(r.get("EVACUATED")),
                "place": (r.get("PLACE") or "").strip(),
                "provinces": [p for p in provs if p in PROVINCES], "international": "IN" in provs,
                "geometry": parse_geometry(r.get("GEOG_OBJ")),
                **costs, "total_cost_adj": adj,
            })
        events.sort(key=lambda e: e["id"])
        dates = sorted(e["start"] for e in events if e["start"])
        print(f"    {len(events)} events {dates[0][:4]}–{dates[-1][:4]} (latest start {dates[-1]}); "
              f"{sum(1 for e in events if e['group'] == 'Natural')} natural; CPI to {cpi_year}")
        return {
            "vintage": f"Canadian Disaster Database, 2022 extract (events to {dates[-1]})",
            "_files": [XLSX, f"{CPI_PID}-eng.zip"],
            "latest_start": dates[-1], "cpi_year": cpi_year, "cpi": {str(k): v for k, v in sorted(cpi.items())},
            "events": events,
        }
