"""National park boundaries: the Canada Lands Survey System (CLSS) legislative boundaries of national parks and
national park reserves (NRCan ArcGIS REST service, layer 1; layer 0 is Aboriginal lands).

Parks that are not yet described in the layer (Bruce Peninsula, Pukaskwa, Sable Island and the marine parks other
than Saguenay–St. Lawrence) simply have no boundary. Outlines are generalised by the server to about 0.01°
(roughly 1 km) and areas are computed on the sphere from those outlines (to 3 significant digits).

process() → {"units": [{id, name, type, rings: [[[lon, lat], ...], ...], area_km2, lon, lat}]}
(lon/lat: the centre of the outline's bounding box, for reference only).
"""

from __future__ import annotations

import math

from ..core.arcgis import features, fetch_layer
from ..core.geo import geojson_rings
from ..core.source import Source, SourceInfo

LAYER = ("https://proxyinternet.nrcan-rncan.gc.ca/arcgis/rest/services/CLSS-SATC/"
         "CLSS_Administrative_Boundaries/MapServer/1")
FIELDS = "OBJECTID,adminAreaId,adminAreaNameEng,distributionType"
R_KM = 6371.0088


def name_of(raw: str) -> str:
    """'BANFF NATIONAL PARK OF CANADA' → 'Banff National Park'."""
    n = raw.replace(" OF CANADA", "").title()
    for a, b in ((" Of ", " of "), (" And ", " and "), ("St. ", "St. "), ("’S", "’s"), ("'S", "'s")):
        n = n.replace(a, b)
    return n


class ClssParks(Source):
    info = SourceInfo(
        id="clss_parks",
        title="National parks and national park reserves: legislative boundaries (CLSS)",
        publisher="Natural Resources Canada, Surveyor General Branch",
        homepage="https://proxyinternet.nrcan-rncan.gc.ca/arcgis/rest/services/CLSS-SATC/CLSS_Administrative_Boundaries/MapServer",
        license="Open Government Licence - Canada",
        description="The legal outlines of Canada's national parks and national park reserves, from the Canada "
        "Lands Survey System, used to place parks on the map and to mark the hexes they protect.",
        used_for=["Wonders: national park positions and protected land"],
    )

    def fetch(self, force=False):
        fetch_layer(self, LAYER, "parks", force=force, count=200, fields=FIELDS, simplify_deg=0.01)

    def process(self):
        paths = sorted(p.name for p in self.raw_dir.glob("parks_p*.geojson"))
        units = []
        for f in features(self.raw_dir, paths):
            a = f.get("properties") or {}
            rings = [[(round(x, 4), round(y, 4)) for x, y in r] for r in geojson_rings(f.get("geometry") or {})]
            if not rings:
                continue
            area = _multi_area(rings)
            xs = [p[0] for r in rings for p in r]
            ys = [p[1] for r in rings for p in r]
            units.append({"id": a.get("adminAreaId"), "name": name_of(a.get("adminAreaNameEng") or ""),
                          "name_raw": a.get("adminAreaNameEng"), "type": a.get("distributionType"),
                          "rings": rings, "area_km2": float(f"{area:.3g}") if area else None,
                          "lon": round((min(xs) + max(xs)) / 2, 4), "lat": round((min(ys) + max(ys)) / 2, 4)})
        units.sort(key=lambda u: u["id"] or "")
        print(f"    {len(units)} park outlines ({sum(len(u['rings']) for u in units)} rings)")
        return {"vintage": "CLSS legislative boundaries (NRCan map service)", "_files": paths, "units": units}


def _signed(ring) -> float:
    """Signed spherical area (km²) of a lon/lat ring."""
    s = 0.0
    for (lon1, lat1), (lon2, lat2) in zip(ring, ring[1:] + ring[:1]):
        s += math.radians(lon2 - lon1) * (2 + math.sin(math.radians(lat1)) + math.sin(math.radians(lat2)))
    return s * R_KM * R_KM / 2


def _multi_area(rings) -> float:
    """Area of a multipolygon: ArcGIS GeoJSON keeps exterior and hole rings in opposite windings, so the signed
    areas add up to the net area (taken positive)."""
    return abs(sum(_signed(r) for r in rings))
