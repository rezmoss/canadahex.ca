"""National Road Network (NRN) local streets under the cities, for the closest zooms (city_streets.json).

nrn_roads keeps the regional network (everything but local streets). This source reads the same thirteen GeoPackages
(downloaded by nrn_roads) for the local streets left out there: "Local / Street", "Local / Strata" and
"Local / Unknown", only inside the boxes of the cities' tiles (city_tiles.json, plus a margin), found through each
GeoPackage's R-tree. Lanes, service lanes and rapid transit are left out.

process() → {"boxes": [[lon0, lat0, lon1, lat1]], "streets": [{name, prov, pts: [lon, lat, …]}]}, lines simplified to
SIMPLIFY_M (Douglas–Peucker) and rounded to 1e-5° (about 1 m).
"""

from __future__ import annotations

from collections import Counter

from ..core.gpkg import feature_tables, find_table, lines_of, open_gpkg, parse_geometry
from ..core.source import Source, SourceInfo
from .nhn_city import NhnCity
from .nrn_roads import PROVINCES, NrnRoads, _clean, _simplify

STREETS = {"Local / Street", "Local / Strata", "Local / Unknown"}
SIMPLIFY_M = 3.0
CELL_DEG = 0.5


class NrnStreets(Source):
    info = SourceInfo(
        id="nrn_streets",
        title="National Road Network (NRN), GeoBase: local streets under the cities",
        publisher="Statistics Canada / Natural Resources Canada",
        homepage="https://open.canada.ca/data/en/dataset/3d282116-e556-400c-9306-ca1a3cada77f",
        license="Open Government Licence – Canada",
        description="The local streets of the National Road Network inside the cities' boxes, from the same "
        "provincial and territorial GeoPackages as nrn_roads.",
        used_for=["The real streets of every city at the closest zooms; buildings stand between them"],
    )

    manifest_id = "nrn_roads"  # its files are nrn_roads' downloads (cited from that manifest)

    def __init__(self):
        super().__init__()
        self._nrn = NrnRoads()

    @property
    def raw_dir(self):
        return self._nrn.raw_dir  # the nrn_roads downloads; nothing of its own

    def fetch(self, force=False):
        self._nrn.fetch(force=force)

    def process(self):
        boxes = NhnCity()._boxes()
        # the boxes on a grid of CELL_DEG cells, so a street's test looks at a few boxes only
        grid = {}
        for q in boxes:
            for i in range(int(q[0] // CELL_DEG), int(q[2] // CELL_DEG) + 1):
                for j in range(int(q[1] // CELL_DEG), int(q[3] // CELL_DEG) + 1):
                    grid.setdefault((i, j), []).append(q)

        def inside(ln):
            x, y = ln[0]
            return any(q[0] <= x <= q[2] and q[1] <= y <= q[3] for q in grid.get((int(x // CELL_DEG), int(y // CELL_DEG)), ()))
        streets = []
        counts = Counter()
        for pt in PROVINCES:
            path, _inner = self._nrn._gpkg(pt)
            db = open_gpkg(path)
            t = find_table(db, "ROADSEG")
            g = feature_tables(db)[t]["geom"]
            n0 = len(streets)
            marks = ",".join("?" * len(STREETS))
            cur = db.execute(f'SELECT "{g}", "STRUNAMEEN" FROM "{t}" WHERE "ROADCLASS" IN ({marks})', sorted(STREETS))
            for blob, name in cur:
                for ln in lines_of(parse_geometry(blob)):
                    if len(ln) < 2 or not inside(ln):
                        continue
                    pts = _simplify(ln, SIMPLIFY_M)
                    streets.append({"name": _clean(name), "prov": pt.upper(),
                                    "pts": [round(v, 5) for p in pts for v in p]})
            db.close()
            counts[pt.upper()] = len(streets) - n0
            print(f"    {pt.upper()}: {counts[pt.upper()]} street segments")
        return {"vintage": "NRN (local streets)", "_files": [self._nrn._zip(pt) for pt in PROVINCES],
                "boxes": boxes, "streets": streets, "counts": dict(counts)}
