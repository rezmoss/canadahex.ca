"""2021 Census: currently serving members of the Canadian Armed Forces and veterans, by place of residence.

Two census data tables, for Canada, the provinces and territories, and every CMA and CA:

* 98-10-0141 "Currently serving military population": residents 17 and over who were serving in the Regular
  Force or the Primary Reserve in May 2021 (the two are not split).
* 98-10-0142 "Military and veteran population": the same universe split into currently serving members, veterans
  (who served before but no longer do) and people with no military service.

Each figure is read at the "Total - ..." member of every other dimension (gender, age, generation, visible minority,
religion), and only there: members that merely start with the word "Total" (98-10-0142's "Total visible minority
population") are subtotals, not totals, and are never used.

process() → {"geos": {"canada:01" | "pr:35" | "cma:535" | "ca:010": {"name", "serving", "population_17",
              "veterans", "veteran_universe"}}}
"""

from __future__ import annotations

from ..core import statcan
from ..core.source import Source, SourceInfo

TABLES = {"98100141": "Currently serving military population", "98100142": "Military and veteran population"}
LEVELS = ("canada", "pr", "cma", "ca")


def _strict_total(member: str) -> bool:
    return member.strip().startswith("Total - ")


def _read(path, field: str, keep: dict[str, str], fixed: dict | None = None) -> dict[str, dict]:
    """{geo key: {out key: value}} for the members of `field` named in `keep` (member → out key)."""
    fixed = fixed or {}

    def ok(dims):
        for d, m in dims.items():
            if d == field:
                continue
            if d in fixed:
                if m != fixed[d]:
                    return False
            elif not _strict_total(m):
                return False
        return True

    out: dict[str, dict] = {}
    for r in statcan.rows(path, lambda rec: ok(rec["dims"]), geo_levels=LEVELS):
        d = r["dims"]
        if field not in d or d[field] not in keep or not ok(d):
            continue
        rec = out.setdefault(f"{r['level']}:{r['code']}", {"name": r["geo"]})
        if r["value"] is not None:
            rec[keep[d[field]]] = int(round(r["value"]))
    return out


class StatcanMilitary(Source):
    info = SourceInfo(
        id="statcan_military",
        title="2021 Census: military service status (tables 98-10-0141 and 98-10-0142)",
        publisher="Statistics Canada",
        homepage="https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=9810014201",
        license="Statistics Canada Open Licence",
        description="Residents 17 and over by military service: currently serving in the Canadian Armed Forces "
        "(Regular Force or Primary Reserve), veterans, and no service, for Canada, the provinces and territories, "
        "and every CMA and CA, counted where people live (May 2021). Figures are randomly rounded to multiples of 5.",
        used_for=["Military advisor: troops and veterans by province", "Encampment rule for cities"],
    )

    def fetch(self, force=False):
        for pid in TABLES:
            self.download(statcan.url(pid), f"{pid}-eng.zip", force=force, expect_binary=True)

    def process(self):
        f = "Currently serving military service status"
        serving = _read(self.raw_dir / "98100141-eng.zip", f,
                        {"Currently serving member": "serving", "Total - Currently serving military service status": "population_17"})
        vets = _read(self.raw_dir / "98100142-eng.zip", "Military service status",
                     {"Veteran": "veterans", "Currently serving member": "serving_0142",
                      "Total - Military service status": "veteran_universe"}, fixed={"Statistics": "Count"})
        geos = {}
        for k in sorted(set(serving) | set(vets)):
            rec = {**vets.get(k, {}), **serving.get(k, {})}
            geos[k] = {"name": rec.get("name"), "serving": rec.get("serving", rec.get("serving_0142")),
                       "population_17": rec.get("population_17", rec.get("veteran_universe")),
                       "veterans": rec.get("veterans"), "veteran_universe": rec.get("veteran_universe")}
        ca = geos.get("canada:01", {})
        print(f"    {len(geos)} geographies; Canada: {ca.get('serving')} serving, {ca.get('veterans')} veterans, "
              f"{ca.get('population_17')} residents 17+")
        return {"vintage": "2021 Census of Population", "_files": [f"{p}-eng.zip" for p in TABLES], "geos": geos}
