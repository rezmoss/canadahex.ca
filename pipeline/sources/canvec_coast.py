"""CanVec 1:50,000 (NRCan) ocean under the coastal cities: the sea coast at the city zooms (geo_tiles level g3).

CanVec's national 1:1,000,000 coast (canvec_geo) is drawn everywhere; around the cities on the sea it is too coarse
(a harbour's shore off by a few hundred metres). CanVec's 1:50,000 Hydro packages (one per province or territory)
have the sea as "Ocean" waterbody polygons, cut along the NTS map-sheet edges. Only the provinces and territories with
a city on the sea are downloaded (COASTAL; several GB each), read as a stream, and only the Ocean polygons meeting a
coastal city's box are kept.

process() → {"boxes": [[lon0, lat0, lon1, lat1]] (the coastal boxes), "covered": [box] (those the downloaded packages
cover: there CanVec 1:50,000 decides what is sea), "ocean": [[ring, …]] (rings flat [lon, lat, …]
at 1e-5°, outer first then holes, one list per polygon piece)}.
"""

from __future__ import annotations

import json
import re
import zipfile

from ..core.paths import WEB_DATA
from ..core.shapefile import iter_zip
from ..core.source import Source, SourceInfo
from .nhn_city import NhnCity

BASE = "https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/canvec/shp/Hydro/canvec_50K_{pt}_Hydro_shp.zip"
COASTAL = ("NL", "NS", "NB", "PE", "QC", "BC", "NU")


def _flat(r):
    return [round(v, 5) for p in r for v in p]


class CanvecCoast(Source):
    info = SourceInfo(
        id="canvec_coast",
        title="CanVec 1:50,000 Hydro (NRCan): the ocean around the coastal cities",
        publisher="Natural Resources Canada",
        homepage="https://open.canada.ca/data/en/dataset/9d96e8c9-22fe-4ad2-b5e8-94a6991b744b",
        license="Open Government Licence – Canada",
        description="The sea as CanVec's 1:50,000 Ocean waterbodies, by province and territory; only the pieces "
        "around the cities on the sea are kept.",
        used_for=["The sea coast at its real shape inside the coastal cities"],
    )

    def _zip(self, pt):
        return f"canvec_50K_{pt}_Hydro_shp.zip"

    def _boxes(self):
        """The cities' boxes (nhn_city's) that meet the 1:1M ocean, in lon/lat."""
        from ..core.geo import MapProjection
        from ..core.store import load_interim
        proj = MapProjection(**load_interim("_world")["projection"])
        boxes = NhnCity()._boxes()
        idx = json.loads((WEB_DATA / "geo_tiles.json").read_text())
        g2 = next(lv for lv in idx["levels"] if lv["id"] == "g2")
        sea = set()  # 100 km g2 tiles holding ocean
        for key in g2["tiles"]:
            d = json.loads((WEB_DATA / "geo" / "g2" / f"{key}.json").read_text())
            if d.get("o"):
                sea.add(key)
        out = []
        for q in boxes:
            pts = [proj(lon, lat) for lon in (q[0], q[2]) for lat in (q[1], q[3])]
            keys = {f"{int(x // 100)}_{int(y // 100)}" for x, y in pts}
            if keys & sea:
                out.append(q)
        return out

    def fetch(self, force=False):
        for pt in COASTAL:
            self.download(BASE.format(pt=pt), self._zip(pt), force=force, expect_binary=True)

    def process(self):
        boxes = self._boxes()

        def keep(x0, y0, x1, y1):
            return any(not (x1 < q[0] or x0 > q[2] or y1 < q[1] or y0 > q[3]) for q in boxes)
        ocean = []
        used = []
        covered = set()
        for pt in COASTAL:
            if not (self.raw_dir / self._zip(pt)).exists():
                print(f"    ! {pt}: {self._zip(pt)} not downloaded (run: fetch canvec_coast); its coast stays 1:1M")
                continue
            used.append(self._zip(pt))
            n = 0
            zp = self.raw_dir / self._zip(pt)
            with zipfile.ZipFile(zp) as z:  # big provinces split the layer: waterbody_2_1, waterbody_2_2, …
                parts = sorted({n.rsplit("/", 1)[-1].rsplit(".", 1)[0] for n in z.namelist()
                                if re.search(r"waterbody_2(_\d+)?\.shp$", n, re.I)})
            for part in parts:
                for row, g in iter_zip(zp, part, keep=keep):
                    if not g:
                        continue
                    # a box with any 1:50,000 water of a downloaded package is covered: there, what CanVec does not
                    # call Ocean is not sea (the St. Lawrence at Québec is a river)
                    xs = [p[0] for r in g for p in r]
                    ys = [p[1] for r in g for p in r]
                    for k, q in enumerate(boxes):
                        if not (max(xs) < q[0] or min(xs) > q[2] or max(ys) < q[1] or min(ys) > q[3]):
                            covered.add(k)
                    if row.get("definit_en") != "Ocean":
                        continue
                    ocean.append([_flat(r) for r in g if len(r) >= 4])
                    n += 1
            print(f"    {pt}: {n} ocean pieces")
        return {"vintage": "CanVec 1:50,000 Hydro", "_files": used,
                "boxes": boxes, "ocean": ocean,
                "covered": [boxes[k] for k in sorted(covered)]}
