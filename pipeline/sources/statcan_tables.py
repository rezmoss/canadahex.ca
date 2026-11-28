"""Statistics Canada time-series tables: population estimates (growth) and GDP."""

from __future__ import annotations

from collections import defaultdict

from ..core import statcan
from ..core.source import Source, SourceInfo

POP = {"17100148": "cma", "17100152": "cd", "17100005": "pr"}
GDP_CMA, GDP_PR = "36100468", "36100711"

# NAICS sector members of 36-10-0711 (GDP by industry, provinces) → the map's industry keys.
GDP_SECTORS = {
    "agriculture": "Agriculture, forestry, fishing and hunting [11]",
    "mining": "Mining, quarrying, and oil and gas extraction [21]",
    "utilities": "Utilities [22]",
    "construction": "Construction [23]",
    "manufacturing": "Manufacturing [31-33]",
    "wholesale": "Wholesale trade [41]",
    "retail": "Retail trade [44-45]",
    "transportation": "Transportation and warehousing [48-49]",
    "information": "Information and cultural industries [51]",
    "finance": "Finance and insurance [52]",
    "real_estate": "Real estate and rental and leasing [53]",
    "professional": "Professional, scientific and technical services [54]",
    "management": "Management of companies and enterprises [55]",
    "admin": "Administrative and support, waste management and remediation services [56]",
    "education": "Educational services [61]",
    "health": "Health care and social assistance [62]",
    "arts": "Arts, entertainment and recreation [71]",
    "accommodation": "Accommodation and food services [72]",
    "other": "Other services (except public administration) [81]",
    "public_admin": "Public administration [91]",
}
GDP_TOTAL = "All industries [T001]"


class StatcanPopulation(Source):
    info = SourceInfo(
        id="statcan_popest",
        title="Population estimates, July 1 (CMAs/CAs and census divisions on 2021 boundaries; provinces)",
        publisher="Statistics Canada",
        homepage=statcan.page("17100148"),
        license="Statistics Canada Open Licence",
        description="Annual population estimates (tables 17-10-0148, 17-10-0152 and 17-10-0005), all on today's "
        "boundaries, so growth is like for like. Used for growth since 2021 and the yearly population series.",
        used_for=["Population growth", "Yearly population of each city"],
    )

    def fetch(self, force=False):
        for pid in POP:
            self.download(statcan.url(pid), f"{pid}-eng.zip", force=force, expect_binary=True)

    def process(self):
        out: dict[str, dict] = defaultdict(dict)
        for pid, level in POP.items():
            def keep(r):
                d = r["dims"]
                return d.get("Gender", d.get("Sex", "")).lower().startswith("total") and d.get("Age group") == "All ages"
            for r in statcan.rows(self.raw_dir / f"{pid}-eng.zip", keep):
                y = r["ref"][:4]
                if r["value"] is None or int(y) < 2016:
                    continue
                out[f"{r['level']}:{r['code']}"][y] = int(r["value"])
        years = sorted({y for v in out.values() for y in v})
        local = sorted({y for k, v in out.items() if k.split(":")[0] in ("cd", "cma", "ca") for y in v})
        print(f"    {len(out)} geographies, years {years[0]}–{years[-1]} (divisions and metro areas to {local[-1]})")
        return {"vintage": f"Population estimates, July 1 ({years[0]}–{local[-1]}; provinces to {years[-1]})", "_files": [f"{p}-eng.zip" for p in POP],
                "series": out, "years": years}


class StatcanGdp(Source):
    info = SourceInfo(
        id="statcan_gdp",
        title="Gross domestic product at basic prices (by CMA; by industry and province)",
        publisher="Statistics Canada",
        homepage=statcan.page("36100468"),
        license="Statistics Canada Open Licence",
        description="GDP in current Canadian dollars. Table 36-10-0468 gives each census metropolitan area's GDP "
        "(the latest year it covers is shown with each figure) plus the rest of each province; table 36-10-0711 gives "
        "GDP by industry for every province and territory.",
        used_for=["Gold yield (GDP)", "GDP by industry (provinces)"],
    )

    def fetch(self, force=False):
        for pid in (GDP_CMA, GDP_PR):
            self.download(statcan.url(pid), f"{pid}-eng.zip", force=force, expect_binary=True)

    def process(self):
        # The CMA table mixes geography vintages (2011, 2016 and 2021 DGUIDs; CMA codes themselves are stable),
        # splits Ottawa – Gatineau into its Ontario and Quebec parts (S0505…, summed here) and lists the rest of each
        # province as "Non-census metropolitan areas, <province>" (no DGUID; read by name).
        import csv, io, zipfile
        cma: dict[str, dict] = defaultdict(lambda: defaultdict(float))
        names = {}
        rest: dict[str, dict] = defaultdict(dict)
        with zipfile.ZipFile(self.raw_dir / f"{GDP_CMA}-eng.zip") as z, z.open(f"{GDP_CMA}.csv") as f:
            for row in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig")):
                g, dg, y, v = row.get("GEO", ""), row.get("DGUID", ""), row.get("REF_DATE", "")[:4], row.get("VALUE", "")
                if not v or not y.isdigit():
                    continue
                usd = float(v) * 1e6
                if g.startswith("Non-census metropolitan areas"):
                    rest[g.split(", ", 1)[1]][y] = usd
                    continue
                gc = statcan.geo_code(dg)
                if dg[4:9] == "S0505":
                    gc = ("cma", dg[-3:])
                    g = g.split(",")[0]
                if gc is None:
                    continue
                key = f"{gc[0]}:{gc[1]}"
                cma[key][y] += usd
                names[key] = g
        cma = {k: dict(v) for k, v in cma.items()}
        pr: dict[str, dict] = defaultdict(lambda: defaultdict(dict))
        want = {v: k for k, v in GDP_SECTORS.items()} | {GDP_TOTAL: "total"}

        def keep(r):
            d = r["dims"]
            return d.get("Prices") == "Current dollars" and d.get("North American Industry Classification System (NAICS)") in want
        for r in statcan.rows(self.raw_dir / f"{GDP_PR}-eng.zip", keep, geo_levels=("canada", "pr")):
            if r["value"] is not None:
                key = want[r["dims"]["North American Industry Classification System (NAICS)"]]
                pr[f"{r['level']}:{r['code']}"][r["ref"][:4]][key] = r["value"] * 1e6
        cma_year = max(int(y) for v in cma.values() for y in v)
        pr_year = max(int(y) for v in pr.values() for y in v if v[y].get("total") is not None)
        print(f"    GDP by CMA to {cma_year} ({len(cma)} areas); by province × industry to {pr_year}")
        return {
            "vintage": f"GDP by CMA {cma_year}; by province and industry {pr_year}",
            "_files": [f"{GDP_CMA}-eng.zip", f"{GDP_PR}-eng.zip"],
            "cma": cma, "cma_names": names, "rest_of_province": rest, "provinces": {k: dict(v) for k, v in pr.items()},
            "cma_year": cma_year, "pr_year": pr_year,
        }
