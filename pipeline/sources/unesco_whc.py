"""UNESCO World Heritage List: the sites in Canada, with category, year of inscription and coordinates.

Read from UNESCO's open data portal (data.unesco.org, dataset whc001, the World Heritage List), filtered to the
sites whose States Parties include Canada; the whc.unesco.org list pages themselves answer scripts with a browser
challenge. A site can have several points (a serial property): all are kept, in the publisher's order.

process() → {"sites": [{id, name, category, inscribed, transboundary, states, area_ha, points: [[lon, lat], ...]}]}
"""

from __future__ import annotations

import json
import urllib.parse

from ..core.source import Source, SourceInfo

API = "https://data.unesco.org/api/explore/v2.1/catalog/datasets/whc001/records?"
FIELDS = "id_no,name_en,category,date_inscribed,coordinates,states_names,transboundary,area_hectares,danger"
FILE = "whc_canada.json"


class UnescoWhc(Source):
    info = SourceInfo(
        id="unesco_whc",
        title="World Heritage List (sites in Canada)",
        publisher="UNESCO World Heritage Centre",
        homepage="https://whc.unesco.org/en/statesparties/ca",
        license="UNESCO open data (data.unesco.org); attribution required",
        description="Canada's World Heritage Sites: cultural, natural and mixed properties inscribed on UNESCO's "
        "World Heritage List, with their year of inscription, area and coordinates.",
        used_for=["Wonders: landmarks"],
    )

    def fetch(self, force=False):
        q = {"limit": "100", "refine": "states_names:Canada", "select": FIELDS, "order_by": "id_no"}
        self.download(API + urllib.parse.urlencode(q), FILE, force=force)

    def process(self):
        d = json.loads((self.raw_dir / FILE).read_text(encoding="utf-8"))
        sites = []
        for r in d.get("results", []):
            geom = ((r.get("coordinates") or {}).get("geometry") or {})
            pts = geom.get("coordinates") or []
            if geom.get("type") == "Point":
                pts = [pts]
            sites.append({
                "id": str(r.get("id_no")), "name": r.get("name_en"), "category": r.get("category"),
                "inscribed": int(r["date_inscribed"]) if str(r.get("date_inscribed") or "").isdigit() else None,
                "transboundary": str(r.get("transboundary")).lower() == "true",
                "danger": str(r.get("danger")).lower() == "true",
                "states": r.get("states_names") or [], "area_ha": r.get("area_hectares"),
                "points": [[round(p[0], 5), round(p[1], 5)] for p in pts if isinstance(p, list) and len(p) >= 2],
            })
        if d.get("total_count") is not None and d["total_count"] != len(sites):
            raise ValueError(f"unesco_whc: {len(sites)} of {d['total_count']} sites read")
        sites.sort(key=lambda s: int(s["id"]))
        print(f"    {len(sites)} World Heritage Sites in Canada")
        return {"vintage": "UNESCO World Heritage List (data.unesco.org)", "_files": [FILE], "sites": sites}
