"""Open Database of Educational Facilities (ODEF v3.0, Statistics Canada): schools, colleges and universities with
their addresses and coordinates. Only postsecondary facilities (ISCED level 4 and above) are kept, for placing the
university wonders on their real campus.

process() → {"facilities": [{name, type, address, city, province, lon, lat}]} (lon/lat None when ODEF has none).
"""

from __future__ import annotations

import csv
import io
import re
import zipfile

from ..core.source import Source, SourceInfo

URL = "https://www150.statcan.gc.ca/n1/pub/37-26-0001/2022001/ODEF_v3.0.zip"
FILE = "ODEF_v3.0.zip"
POINT = re.compile(r"POINT \(([-\d.]+) ([-\d.]+)\)")


class StatcanOdef(Source):
    info = SourceInfo(
        id="statcan_odef",
        title="Open Database of Educational Facilities (ODEF), version 3.0",
        publisher="Statistics Canada (Linkable Open Data Environment)",
        homepage="https://www150.statcan.gc.ca/n1/pub/37-26-0001/372600012022001-eng.htm",
        license="Open Government Licence – Canada",
        description="About 19,000 schools, colleges and universities compiled from provincial, regional and municipal "
        "open data, with address, type, education levels and coordinates.",
        used_for=["University wonders at their real campus"],
    )

    def fetch(self, force=False):
        self.download(URL, FILE, force=force, expect_binary=True)

    def process(self):
        out = []
        with zipfile.ZipFile(self.raw_dir / FILE) as z:
            name = next(n for n in z.namelist() if n.lower().endswith(".csv") and "odef" in n.lower())
            for r in csv.DictReader(io.TextIOWrapper(z.open(name), encoding="utf-8-sig", errors="replace")):
                if r.get("ISCED4Plus") not in ("1", "1.0", "True", "Y"):
                    continue
                m = POINT.search(r.get("geometry") or "")
                out.append({"name": r["facility_name"].strip(), "type": r.get("facility_type"),
                            "address": r.get("full_address"), "city": r.get("addressLocality") or r.get("csdname"),
                            "province": r.get("province_code"),
                            "lon": float(m.group(1)) if m else None, "lat": float(m.group(2)) if m else None})
        print(f"    {len(out)} postsecondary facilities, {sum(f['lon'] is not None for f in out)} with coordinates")
        return {"vintage": "ODEF v3.0 (2024)", "_files": [FILE], "facilities": out}
