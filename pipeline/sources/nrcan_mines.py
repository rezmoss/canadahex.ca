"""Producing mines, oil sands mines and oil & gas fields from NRCan map 900A.

"Principal Mineral Areas, Producing Mines, and Oil and Gas Fields in Canada" (map 900A, updated yearly) is published
as an ArcGIS map service. Point layers used here:

* 3 metal mines, 4 nonmetal mines, 5 coal mines, 6 oil sands mines (operation, operator, facilities, commodities);
* 13 oil and gas fields (field name, product: oil, gas, bitumen, with or without sulphur).

The map lists the principal producing operations only, and carries no production, employment or size figures.
Its edition year is read from the service description when present. The layer is keyless but not version-pinned:
the sha256 in the manifest pins a run.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from ..core.arcgis import features, fetch_layer
from ..core.source import Source, SourceInfo

SERVICE = "https://maps-cartes.services.geo.ca/server_serveur/rest/services/NRCan/900A_and_top_100_en/MapServer"
MINE_LAYERS = {"metal": 3, "nonmetal": 4, "coal": 5, "oil_sands": 6}
FIELD_LAYER = 13
EDITION = "75th edition, 2025"  # the edition in the published shapefile's name (900A_75th_2025); see _edition()


def _clean(v) -> str | None:
    s = " ".join(str(v or "").split()).strip(" ,")
    return s or None


class NrcanMines(Source):
    info = SourceInfo(
        id="nrcan_mines",
        title="Producing mines and oil & gas fields (map 900A)",
        publisher="Natural Resources Canada",
        homepage="https://ftp.maps.canada.ca/pub/nrcan_rncan/Mining-industry_Industrie-miniere/900A_and_top_100/",
        license="Open Government Licence – Canada",
        description="NRCan's yearly map of Canada's principal producing mines (metals, industrial minerals, coal, "
        "oil sands) and oil and gas fields, read from its ArcGIS map service. It lists operations, operators and "
        "commodities, but no production or size figures.",
        used_for=["Mines, oil sands and oil & gas fields on the map", "Energy & Resources advisor"],
    )

    def _paths(self, force=False) -> dict[str, list[str]]:
        layers = {**MINE_LAYERS, "fields": FIELD_LAYER}
        return {name: fetch_layer(self, f"{SERVICE}/{layer}", name, force=force) for name, layer in layers.items()}

    def _edition(self, force=False) -> tuple[str, str]:
        rel = "service.json"
        p = self.download(f"{SERVICE}?f=json", rel, force=force)
        doc = json.loads(Path(p).read_text(encoding="utf-8"))
        text = " ".join(str(doc.get(k) or "") for k in ("serviceDescription", "description", "documentInfo"))
        m = re.search(r"\b(\d{2})(?:st|nd|rd|th)\s+edition", text, re.I)
        y = re.search(r"\b(20\d{2})\b", text)
        if m and y:
            return f"{m.group(1)}th edition, {y.group(1)}", rel
        return EDITION, rel

    def fetch(self, force=False):
        self._paths(force)
        self._edition(force)

    def process(self):
        paths = self._paths()
        edition, svc = self._edition()
        mines = []
        for kind in MINE_LAYERS:
            for f in features(self.raw_dir, paths[kind]):
                p = f["properties"]
                lon, lat = (f.get("geometry") or {}).get("coordinates", [p.get("longitude"), p.get("latitude")])[:2]
                if lon is None or lat is None:
                    continue
                mines.append({
                    "layer": kind,
                    "name": _clean(p.get("operation_name_en")),
                    "operator": _clean(p.get("operator_owners_en")),
                    "facilities": _clean(p.get("facilities_code_en_spelt")),
                    "town": _clean(p.get("city_en")),
                    "prov": _clean(p.get("province_en")),
                    "group": _clean(p.get("product_group_en_spelt")),
                    "commodities": _clean(p.get("product_en_spelt")),
                    "lon": round(lon, 5), "lat": round(lat, 5),
                })
        fields = []
        for f in features(self.raw_dir, paths["fields"]):
            p = f["properties"]
            lon, lat = (f.get("geometry") or {}).get("coordinates", [p.get("longitude"), p.get("latitude")])[:2]
            if lon is None or lat is None:
                continue
            fields.append({
                "name": _clean(p.get("operation_en")),
                "product": _clean(p.get("product_en")),   # "Oil", "Gas, oil, sulfur", "Bitumen", ...
                "kind": _clean(p.get("type_en")),         # Oil | Gas | Oil and Gas | Bitumen
                "prov": _clean(p.get("province_en")),
                "lon": round(lon, 5), "lat": round(lat, 5),
            })
        print(f"    {len(mines)} mines, {len(fields)} oil and gas fields ({edition})")
        return {
            "vintage": f"NRCan map 900A, {edition}",
            "_files": [r for rels in paths.values() for r in rels] + [svc],
            "mines": mines,
            "fields": fields,
        }
