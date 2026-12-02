"""Canadian Geographical Names Database (CGNDB, NRCan): every officially named populated place in Canada, and the
Indian reserves, with their coordinates. The Canada-wide English CSV, extracted from the CGNDB weekly.

process() keeps the "Populated Place" category (cities, towns, villages, hamlets, unincorporated communities and
localities …) and the Indian Reserve administrative areas; the builder (places.py) applies the inclusion rule.
process() → {"places": [{id, name, code, term, prov, lon, lat, scale}]}.
"""

from __future__ import annotations

import csv
import io
import zipfile

from ..core.source import Source, SourceInfo

URL = "https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/geobase_cgn_toponyme/prov_csv_eng/cgn_canada_csv_eng.zip"
FILE = "cgn_canada_csv_eng.zip"
PROV = {"Newfoundland and Labrador": "NL", "Prince Edward Island": "PE", "Nova Scotia": "NS", "New Brunswick": "NB",
        "Quebec": "QC", "Ontario": "ON", "Manitoba": "MB", "Saskatchewan": "SK", "Alberta": "AB",
        "British Columbia": "BC", "Yukon": "YT", "Northwest Territories": "NT", "Nunavut": "NU"}


class CgndbPlaces(Source):
    info = SourceInfo(
        id="cgndb_places",
        title="Canadian Geographical Names Database (CGNDB)",
        publisher="Natural Resources Canada, Geographical Names Board of Canada",
        homepage="https://open.canada.ca/data/en/dataset/e27c6eba-3c5d-4051-9db2-082dc6411c2c",
        license="Open Government Licence – Canada",
        description="Canada's official geographical names (about 366,000), with feature type and coordinates, "
        "extracted weekly. The database keeps some historical names now considered offensive; the map shows "
        "populated places only.",
        used_for=["Every town, village, hamlet and First Nations reserve on the map"],
    )

    def fetch(self, force=False):
        self.download(URL, FILE, force=force, expect_binary=True)

    def process(self):
        out = []
        with zipfile.ZipFile(self.raw_dir / FILE) as z:
            name = next(n for n in z.namelist() if n.lower().endswith(".csv"))
            for r in csv.DictReader(io.TextIOWrapper(z.open(name), encoding="utf-8-sig", errors="replace")):
                cat, code = r["Generic Category"], r["Concise Code"]
                if not (cat == "Populated Place" or code == "IR"):
                    continue
                try:
                    lon, lat = float(r["Longitude"]), float(r["Latitude"])
                except ValueError:
                    continue
                out.append({"id": r["CGNDB ID"], "name": r["Geographical Name"].strip(), "code": code,
                            "term": r["Generic Term"], "prov": PROV.get(r["Province - Territory"], r["Province - Territory"]),
                            "lon": round(lon, 5), "lat": round(lat, 5),
                            "scale": int(r["Relevance at Scale"]) if r["Relevance at Scale"].isdigit() else None})
        print(f"    {len(out)} populated places and reserves")
        return {"vintage": "CGNDB weekly extract", "_files": [FILE], "places": out}
