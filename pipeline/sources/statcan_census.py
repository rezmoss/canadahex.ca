"""2021 Census of Population data tables (Statistics Canada "98-10" tables), one profile per geography.

The Census Profile bulk files on www12.statcan.gc.ca answer scripts with a browser challenge, so the same figures
are read from the census data tables, which download freely as zipped CSVs. Each table covers either the CMAs and
CAs (with Canada and the provinces) or the census divisions (CDs); the smallest table per topic is used.

process() → {"geos": {"<level>:<code>": {...profile...}}, "industries": {...}} where level is canada | pr | cma | ca | cd.
"""

from __future__ import annotations

import re
from collections import defaultdict

from ..core import statcan
from ..core.source import Source, SourceInfo

# product id → what it gives (which geographies)
TABLES = {
    "98100005": "Population, land area (Canada, provinces, CMAs, CAs)",
    "98100007": "Population, land area (census divisions)",
    "98100520": "Employed labour force by industry sector × occupation broad category (CMAs, CAs)",
    "98100601": "Persons by industry sector × occupation broad category (census divisions)",
    "98100531": "Employed labour force by industry group, 4-digit NAICS (CMAs, CAs)",
    "98100451": "Labour force status (CMAs, CAs)",
    "98100485": "Labour force status (census divisions)",
    "98100061": "Median household total income (CMAs, CAs)",
    "98100057": "Median household total income (census divisions)",
    "98100102": "Low-income status, LIM-AT (CMAs, CAs)",
    "98100103": "Low-income status, LIM-AT (census divisions)",
    "98100258": "Housing indicators by tenure (CMAs, CAs)",
    "98100259": "Housing indicators by tenure (census divisions)",
    "98100253": "Shelter cost by tenure, grouped (CMAs, CAs)",
    "98100256": "Value (owner-estimated) of dwelling (CMAs, CAs)",
    "98100020": "Age and median age (CMAs, CAs)",
    "98100022": "Age and median age (census divisions)",
    "98100384": "Highest level of education (CMAs, CAs)",
    "98100387": "Highest level of education (census divisions)",
    "98100308": "Immigrant status and visible minority (CMAs, CAs)",
    "98100348": "Immigrant status (census divisions)",
    "98100352": "Visible minority (census divisions)",
    "98100219": "Mother tongue (CMAs, CAs)",
    "98100220": "Mother tongue (census divisions)",
    "98100223": "Knowledge of official languages (CMAs, CAs)",
    "98100224": "Knowledge of official languages (census divisions)",
    "98100292": "Indigenous identity (CMAs, CAs)",
    "98100293": "Indigenous identity (census divisions)",
    "98100345": "Religion (CMAs, CAs)",
    "98100354": "Religion (census divisions)",
    "98100457": "Main mode of commuting and commuting duration (CMAs, CAs)",
    "98100458": "Main mode of commuting and commuting duration, by place of residence (census divisions)",
    "98100141": "Currently serving military population (CMAs, CAs)",
    "98100142": "Military and veteran population (CMAs, CAs)",
}


class StatcanCensus(Source):
    info = SourceInfo(
        id="statcan_census",
        title="2021 Census of Population, data tables",
        publisher="Statistics Canada",
        homepage="https://www12.statcan.gc.ca/census-recensement/2021/dp-pd/dt-td/index-eng.cfm",
        license="Statistics Canada Open Licence",
        description="The 2021 Census (long-form figures from the 25% sample, short-form counts from everyone), read from "
        f"{len(TABLES)} data tables: workers by industry and occupation, income, housing, age, education, immigration, "
        "language, Indigenous identity, religion, commuting and military service, for Canada, the provinces and "
        "territories, every census metropolitan area and agglomeration, and every census division. Figures are "
        "randomly rounded to multiples of 5 by Statistics Canada; small areas can be suppressed.",
        used_for=["City yields and panels", "Citizens", "Districts (industry specialisation)", "Province panels",
                  "Division lenses and the Explorer"],
    )

    def fetch(self, force=False):
        for pid in TABLES:
            self.download(statcan.url(pid), f"{pid}-eng.zip", force=force, expect_binary=True)

    def process(self):
        from ._census_parse import parse_all
        geos, industries, groups = parse_all(self.raw_dir)
        return {
            "vintage": "2021 Census of Population",
            "_files": [f"{pid}-eng.zip" for pid in TABLES],
            "geos": geos,
            "industry_groups": industries,
            "industry_group_names": groups,
        }
