"""Power plants from NRCan's North American Cooperation on Energy Information (NACEI) map service.

Two point layers of the "Energy Infrastructure of North America" ArcGIS service, Canadian rows only:

* layer 15 – power plants of 100 MW or more, every energy source (nuclear, hydro, coal, gas, oil, ...);
* layer 28 – renewable plants of 1 MW or more (hydro, wind, solar, biomass, tidal, ...).

Each row carries the plant's total capacity and its capacity by source (Coal_MW, NG_MW, Hydro_MW, ...). The data
were compiled by NRCan from provincial and utility sources around 2017 (field `Period`, YYYYMM) and are not updated
since, so later openings and closures are missing. The ArcGIS layer is keyless but not version-pinned: the sha256 in
the manifest pins a run.
"""

from __future__ import annotations

from collections import Counter

from ..core.arcgis import features, fetch_layer
from ..core.source import Source, SourceInfo

SERVICE = "https://geoappext.nrcan.gc.ca/arcgis/rest/services/NACEI/energy_infrastructure_of_north_america_en/MapServer"
LAYERS = {"large": 15, "renewable": 28}
FUEL_FIELDS = {  # capacity field → fuel key used by the resources builder
    "Nuclear_MW": "nuclear", "Hydro_MW": "hydro", "HydroPS_MW": "pumped_storage", "Coal_MW": "coal",
    "NG_MW": "gas", "Crude_MW": "oil", "Wind_MW": "wind", "Solar_MW": "solar", "Bio_MW": "biomass",
    "Geo_MW": "geothermal", "Tidal_MW": "tidal", "Other_MW": "other",
}
PRIMARY = {  # PrimSource → fuel key
    "Nuclear": "nuclear", "Hydroelectric": "hydro", "Pumped Storage": "pumped_storage", "Coal": "coal",
    "Natural Gas": "gas", "Petroleum": "oil", "Wind": "wind", "Solar": "solar", "Biomass": "biomass",
    "Geothermal": "geothermal", "Tidal": "tidal", "Other": "other",
}


def _num(v) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


class NrcanEnergy(Source):
    info = SourceInfo(
        id="nrcan_energy",
        title="Power plants (North American energy infrastructure, NACEI)",
        publisher="Natural Resources Canada",
        homepage=SERVICE,
        license="Open Government Licence – Canada",
        description="Power plants of 100 MW or more (every energy source) and renewable plants of 1 MW or more, "
        "with capacity by source, from the trilateral North American Cooperation on Energy Information map "
        "service. The Canadian data were compiled around 2017 and are not updated since.",
        used_for=["Power plants on the map", "Energy & Resources advisor"],
    )

    def _paths(self, force=False) -> dict[str, list[str]]:
        return {name: fetch_layer(self, f"{SERVICE}/{layer}", name, force=force, where="Country='Canada'")
                for name, layer in LAYERS.items()}

    def fetch(self, force=False):
        self._paths(force)

    def process(self):
        paths = self._paths()
        out, periods = {}, Counter()
        for name, rels in paths.items():
            plants = []
            for f in features(self.raw_dir, rels):
                p = f["properties"]
                lon, lat = p.get("Longitude"), p.get("Latitude")
                if f.get("geometry") and f["geometry"].get("coordinates"):
                    lon, lat = f["geometry"]["coordinates"][:2]
                if lon is None or lat is None:
                    continue
                fuels = {k: round(_num(p.get(field)), 1) for field, k in FUEL_FIELDS.items() if _num(p.get(field)) > 0}
                total = _num(p.get("Total_MW"))
                prim = PRIMARY.get((p.get("PrimSource") or "").strip())
                if prim and prim not in fuels and total > 0:  # a few rows leave the by-source fields empty
                    rest = total - sum(fuels.values())
                    fuels[prim] = round(rest if rest > 0 else total, 1)
                fuels = dict(sorted(fuels.items(), key=lambda kv: -kv[1]))
                period = str(p.get("Period") or "").strip()
                periods[period[:4]] += 1
                plants.append({
                    "name": " ".join(str(p.get("Facility") or "").split()),
                    "owner": " ".join(str(p.get("Owner") or p.get("Operator") or "").split()) or None,
                    "prov": (p.get("StateProv") or "").strip() or None,
                    "city": (p.get("City") or "").strip() or None,
                    "lon": round(lon, 5), "lat": round(lat, 5),
                    "mw": round(total, 1), "primary": prim, "fuels": fuels,
                    "period": period or None,
                })
            out[name] = plants
            print(f"    {name}: {len(plants)} Canadian plants")
        years = sorted(y for y in periods if y)
        span = f"{years[0]}–{years[-1]}" if len(years) > 1 else (years[0] if years else "n.d.")
        main = periods.most_common(1)[0][0] if periods else ""
        return {
            "vintage": f"NRCan NACEI power plants, data as of {main or span} (rows dated {span})",
            "_files": [r for rels in paths.values() for r in rels],
            **out,
        }
