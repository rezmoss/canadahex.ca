"""Fisheries and Oceans Canada: commercial sea-fisheries landings by province, species group and species, 1990 to the
latest year (quantity in kg live weight and landed value), from DFO's open-data CSV.

process() → {"year": 2024, "provinces": {"NS": {"tonnes": n, "value": n, "groups": {"Shellfish": t, ...}}}}
"""

from __future__ import annotations

import csv
import io
from collections import defaultdict

from ..core.source import Source, SourceInfo

URL = ("https://api-proxy.edh-cde.dfo-mpo.gc.ca/catalogue/records/6e16f703-9c57-46c9-9194-6573398c17e6/attachments/"
       "1990-2024%20Commercial%20Seafisheries%20Landings%20EN.csv")
PROV = {"Nova Scotia": "NS", "New Brunswick": "NB", "Prince Edward Island": "PE", "Newfoundland and Labrador": "NL",
        "Quebec": "QC", "Québec": "QC", "British Columbia": "BC", "Manitoba": "MB", "Ontario": "ON", "Saskatchewan": "SK",
        "Alberta": "AB", "Nunavut": "NU", "Northwest Territories": "NT", "Yukon": "YT"}


def _num(s: str) -> float | None:
    s = (s or "").replace(",", "").strip()
    try:
        return float(s)
    except ValueError:
        return None  # "x": suppressed


class DfoLandings(Source):
    info = SourceInfo(
        id="dfo_landings",
        title="Commercial sea-fisheries landings by province (DFO)",
        publisher="Fisheries and Oceans Canada",
        homepage="https://www.dfo-mpo.gc.ca/stats/commercial/sea-maritimes-eng.htm",
        license="Open Government Licence – Canada",
        description="Landings of the commercial sea fisheries by province and species group (groundfish, pelagics, "
        "shellfish), in tonnes live weight and landed value, latest year. No figures for the territories.",
        used_for=["How many fishing boats work each coast in the animation, and of which kind"],
    )

    def fetch(self, force=False):
        self.download(URL, "landings.csv", force=force)

    def process(self):
        raw = (self.raw_dir / "landings.csv").read_bytes()
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode("latin-1")
        rows = list(csv.DictReader(io.StringIO(text)))
        year = max(int(r["Year"]) for r in rows if r["Year"].isdigit())
        out = defaultdict(lambda: {"tonnes": 0.0, "value": 0.0, "groups": defaultdict(float), "species": {}})
        for r in rows:
            if r["Year"] != str(year) or r["Province"] not in PROV:
                continue
            q, v = _num(r["Quantity (kgs)"]), _num(r["Value (CAD)"])
            g = r["Species Group"]
            p = out[PROV[r["Province"]]]
            if g == "Grand total":
                p["tonnes"], p["value"] = round((q or 0) / 1000), round(v or 0)
            elif r["Species"].lower().startswith("total") or r["Species"] == "":
                p["groups"][g] += (q or 0) / 1000
            elif v:
                p["species"][r["Species"]] = round(v)
        provinces = {k: {**{a: b for a, b in v.items() if a != "species"}, "groups": {g: round(t) for g, t in v["groups"].items()},
                         "top_species": max(v["species"], key=v["species"].get) if v["species"] else None}
                     for k, v in out.items()}
        print(f"    {year}: " + ", ".join(f"{k} {v['tonnes']:,} t ({v['top_species']})" for k, v in sorted(provinces.items())))
        return {"vintage": f"Commercial sea-fisheries landings, {year}", "_files": ["landings.csv"], "year": year,
                "provinces": provinces}
