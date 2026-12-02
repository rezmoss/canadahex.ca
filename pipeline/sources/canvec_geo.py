"""CanVec 1:1,000,000 (NRCan): Canada's real coastline, lakes, rivers and boundaries, one consistent national scale.

Two national Shapefile packages:
- Admin: geo_political_region_2 splits the continent into land jurisdictions and two "Ocean" polygons (the Pacific,
  and the Arctic + Atlantic) whose holes are every coast, island and islet. Their rings are the coastline. The land
  polygons carry no lake holes, so lakes simply paint over land. geopolitical_boundary_1 has the international,
  provincial / territorial and US state boundaries as lines.
- Land: island_2, the islands in lakes and rivers (CanVec does not cut them out of the water: the islands of Montréal
  and Laval lie inside one river polygon), so they are painted back as land over the lakes.
- Hydro: waterbody_2 (lakes and wide rivers; a few with holes) and watercourse_1 (single-line rivers and
  streams). "map_sel" is CanVec's own map-selection rank: "Sparse" features are kept on small-scale maps (the major
  rivers), "Dense" ones only on detailed maps. Skeleton lines drawn through lakes (perm "Not Identified") and
  underground connections are dropped.

process() → {"ocean": [[ring, …]] (one list of rings per polygon), "lakes": [{name, perm, sparse, rings}],
             "islands": [{name, rings}] (islands in lakes and rivers, outer rings),
             "rivers": [{rank, name, pts}], "borders": [{kind, pts}]}; rings and lines are flat [lon, lat, …] at
             1e-5° (~1 m). River rank: 0 major (map_sel Sparse), 1 named, 2 other. Border kind: 0 international,
             1 provincial / territorial, 2 US state.
"""

from __future__ import annotations

from collections import Counter

from ..core.shapefile import read_zip
from ..core.source import Source, SourceInfo

BASE = "https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/canvec/shp/{theme}/canvec_1M_CA_{theme}_shp.zip"
THEMES = ("Admin", "Hydro", "Land")
BORDER_KIND = {"International Boundary": 0, "Provincial or Territorial Boundary": 1, "State Boundary": 2}


def _flat(pts):
    return [round(v, 5) for p in pts for v in p]


def _name(row):
    n = row.get("name_en") or row.get("name_fr")
    return n.strip() if isinstance(n, str) and n.strip() else None


class CanvecGeo(Source):
    info = SourceInfo(
        id="canvec_geo",
        title="CanVec 1:1,000,000: coastline, lakes, rivers and boundaries",
        publisher="Natural Resources Canada",
        homepage="https://open.canada.ca/data/en/dataset/8ba2aa2a-7bb9-4448-b4d7-f164409fe056",
        license="Open Government Licence – Canada",
        description="The national CanVec series at 1:1,000,000: land and ocean regions (whose shared edge is the "
        "coastline), lakes, rivers and streams with their names, and international, provincial and territorial "
        "boundaries, and the islands in lakes and rivers. Three Shapefile packages (Admin, Hydro, Land).",
        used_for=["The real coastline, islands, lakes and rivers when zoomed in", "Provincial borders on their real line"],
    )

    def _zip(self, theme):
        return f"canvec_1M_CA_{theme}_shp.zip"

    def fetch(self, force=False):
        for theme in THEMES:
            self.download(BASE.format(theme=theme), self._zip(theme), force=force, expect_binary=True)

    def process(self):
        admin, hydro, _land = (self.raw_dir / self._zip(t) for t in THEMES)
        counts = Counter()
        ocean = []
        for row, geom in read_zip(admin, "geo_political_region_2"):
            if row.get("ctry_en") == "Ocean" and geom:
                ocean.append([_flat(r) for r in geom if len(r) >= 4])
                counts["ocean rings"] += len(geom)
        borders = []
        for row, geom in read_zip(admin, "geopolitical_boundary_1"):
            kind = BORDER_KIND.get(row.get("bd_desc_en"))
            if kind is None or not geom:
                continue
            borders += [{"kind": kind, "pts": _flat(p)} for p in geom if len(p) >= 2]
        lakes = []
        for row, geom in read_zip(hydro, "waterbody_2"):
            if not geom:
                continue
            lakes.append({"name": _name(row), "perm": row.get("perm_en") != "Intermittent",
                          "sparse": row.get("map_sel_en") == "Sparse", "rings": [_flat(r) for r in geom if len(r) >= 4]})
        counts["lakes"] = len(lakes)
        # Islands in lakes and rivers are their own features (Land: island_2, "Island On Waterbody"), not holes in the
        # water: the islands of Montréal and Laval sit inside one river polygon. Outer rings only (a lake on an
        # island is a waterbody of its own).
        islands = []
        land = self.raw_dir / self._zip("Land")
        for row, geom in read_zip(land, "island_2"):
            if not geom or row.get("featdis_en") != "Island On Waterbody":
                continue
            areas = [sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(r, r[1:] + r[:1])) for r in geom]
            sign = 1 if max(areas, key=abs) > 0 else -1
            rings = [_flat(r) for r, a in zip(geom, areas) if a * sign > 0 and len(r) >= 4]
            if rings:
                islands.append({"name": _name(row), "rings": rings})
        counts["islands on waterbodies"] = len(islands)
        rivers = []
        for row, geom in read_zip(hydro, "watercourse_1"):
            if not geom or row.get("definit_en") != "Watercourse" or row.get("perm_en") == "Not Identified":
                counts["river skipped (lake skeleton / underground)"] += 1
                continue
            name = _name(row)
            rank = 0 if row.get("map_sel_en") == "Sparse" else 1 if name else 2
            counts[f"river rank {rank}"] += 1
            rivers += [{"rank": rank, "name": name, "pts": _flat(p)} for p in geom if len(p) >= 2]
        print(f"    {len(ocean)} ocean polygons ({counts['ocean rings']} rings), {len(lakes)} lakes, {len(islands)} islands "
              f"in lakes and rivers, {len(rivers)} river lines, {len(borders)} border lines")
        return {
            "vintage": "CanVec 1M (2019 release)",
            "_files": [self._zip(t) for t in THEMES],
            "ocean": ocean,
            "lakes": lakes,
            "islands": islands,
            "rivers": rivers,
            "borders": borders,
            "counts": dict(counts),
        }
