"""Indigenous lands that are Canada Lands: the Canada Lands Survey System (CLSS) "Aboriginal lands" layer
(NRCan ArcGIS REST service, layer 0).

Each feature is a legally surveyed parcel: Indian reserves (the Indian Act term, kept as the legal category) and the
lands of modern agreements that are administered as Canada Lands (Inuit Owned Land in Nunavut, Inuvialuit, Gwich'in,
Sahtu and Tłı̨chǫ lands, Yukon First Nations settlement land, Cree Category IA and Naskapi Category IA-N lands,
Kanesatake's interim land base, Sechelt lands…). Many Indigenous lands are not in it (Nisg̱a'a lands, for example),
nor are wider settlement areas: it is not a map of Indigenous territories, rights or title. Outlines are generalised by the server to about 0.01°.

process() → {"lands": [{id, name, type, type_name, province, rings, area_km2, lon, lat}], "types": {code: name}}
"""

from __future__ import annotations

from ..core.arcgis import features, fetch_layer
from ..core.geo import geojson_rings
from ..core.source import Source, SourceInfo
from .clss_parks import _multi_area

LAYER = ("https://proxyinternet.nrcan-rncan.gc.ca/arcgis/rest/services/CLSS-SATC/"
         "CLSS_Administrative_Boundaries/MapServer/0")
FIELDS = "OBJECTID,adminAreaId,adminAreaNameEng,distributionType,distributionTypeEng,jurisdiction"


class ClssIndigenous(Source):
    info = SourceInfo(
        id="clss_indigenous",
        title="First Nations reserves and Indigenous lands in the Canada Lands Survey System (CLSS)",
        publisher="Natural Resources Canada, Surveyor General Branch",
        homepage="https://proxyinternet.nrcan-rncan.gc.ca/arcgis/rest/services/CLSS-SATC/CLSS_Administrative_Boundaries/MapServer",
        license="Open Government Licence – Canada",
        description="Legal outlines of Indian reserves and of Indigenous lands under modern agreements that are Canada "
        "Lands (Inuit Owned Land, Inuvialuit, Gwich'in, Sahtu, Tłı̨chǫ, Yukon First Nations settlement land, Cree and "
        "Naskapi lands and others). Many Indigenous lands are not in it, such as Nisg̱a'a lands; it is not a map of "
        "Indigenous territories, rights or title.",
        used_for=["Indigenous lands map layer"],
    )

    def fetch(self, force=False):
        fetch_layer(self, LAYER, "lands", force=force, count=500, fields=FIELDS, simplify_deg=0.01)

    def process(self):
        paths = sorted(p.name for p in self.raw_dir.glob("lands_p*.geojson"))
        lands, types = [], {}
        for f in features(self.raw_dir, paths):
            a = f.get("properties") or {}
            rings = [[(round(x, 4), round(y, 4)) for x, y in r] for r in geojson_rings(f.get("geometry") or {})]
            xs = [p[0] for r in rings for p in r]
            ys = [p[1] for r in rings for p in r]
            if not xs:
                continue
            types[a.get("distributionType")] = a.get("distributionTypeEng")
            area = _multi_area(rings)
            lands.append({"id": a.get("adminAreaId"), "name": (a.get("adminAreaNameEng") or "").strip(),
                          "type": a.get("distributionType"), "province": a.get("jurisdiction"),
                          "rings": rings, "area_km2": float(f"{area:.3g}") if area else None,
                          "lon": round((min(xs) + max(xs)) / 2, 4), "lat": round((min(ys) + max(ys)) / 2, 4)})
        lands.sort(key=lambda u: (u["type"] or "", u["id"] or ""))
        print(f"    {len(lands)} parcels, {sum(len(u['rings']) for u in lands)} rings, "
              f"{sum(u['area_km2'] or 0 for u in lands):,.0f} km²; types {types}")
        return {"vintage": "CLSS Aboriginal lands (NRCan map service)", "_files": paths, "lands": lands, "types": types}
