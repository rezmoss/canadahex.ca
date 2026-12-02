"""US Census Bureau TIGER/Line: the American side of the border cities (Detroit across from Windsor, Niagara Falls NY
and Buffalo across the Niagara River, Port Huron across from Sarnia …), so the map is not blank past the border at the
city zooms.

Only what lies near a Canadian city: the 2020 urban areas (cartographic boundary file, built-up outlines) that come
within MARGIN_DEG of a Canadian city's box (city_tiles.json, nhn_city's boxes), and the streets of the counties under
them (TIGER/Line roads by county: every road with its MAF/TIGER feature class).

process() → {"areas": [box], "urban": [{id, name, rings: [[lon, lat, …]]}], "roads": [{cls, pts}]}; areas: the
Canadian boxes grown by MARGIN_DEG, clipped to nothing (the US parts are whatever of them lies in the urban areas);
road cls: 0 primary (S1100), 1 secondary (S1200), 2 local and the rest (S1400, S1640, S1730 …); roads kept only when
they start inside an urban area near a Canadian city.
"""

from __future__ import annotations

import math

from ..core.geo import ring_contains
from ..core.shapefile import read_zip
from ..core.source import Source, SourceInfo
from .nhn_city import NhnCity

BASE = "https://www2.census.gov/geo/tiger"
COUNTY = "GENZ2023/shp/cb_2023_us_county_500k.zip"
URBAN = "GENZ2020/shp/cb_2020_us_ua20_500k.zip"
ROADS = "TIGER2023/ROADS/tl_2023_{fips}_roads.zip"
MARGIN_DEG = 0.25  # about 20 km
CLS = {"S1100": 0, "S1200": 1}
SKIP = {"S1500", "S1710", "S1720", "S1740", "S1750", "S1780", "S1820", "S1830"}  # trails, walkways, stairs, bike paths


def _flat(r):
    return [round(v, 5) for p in r for v in p]


def _bbox(rings):
    xs = [p[0] for r in rings for p in r]
    ys = [p[1] for r in rings for p in r]
    return min(xs), min(ys), max(xs), max(ys)


def _meets(b, q):
    return not (b[2] < q[0] or b[0] > q[2] or b[3] < q[1] or b[1] > q[3])


class UsBorder(Source):
    info = SourceInfo(
        id="us_border",
        title="US Census Bureau TIGER/Line: urban areas and streets across from the Canadian border cities",
        publisher="United States Census Bureau",
        homepage="https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html",
        license="Public domain (US federal government work)",
        description="2020 urban area outlines and county road files (2023) for the American side of the border "
        "cities, kept only near a Canadian city.",
        used_for=["The American side of the border cities at the city zooms: built-up area, streets and roads"],
    )

    def _areas(self):
        return [[q[0] - MARGIN_DEG, q[1] - MARGIN_DEG, q[2] + MARGIN_DEG, q[3] + MARGIN_DEG] for q in NhnCity()._boxes()]

    def _urban(self, areas):
        out = []
        for row, g in read_zip(self.raw_dir / URBAN.rsplit("/", 1)[-1], "ua20_500k"):
            if not g:
                continue
            b = _bbox(g)
            if any(_meets(b, q) for q in areas):
                out.append({"id": row.get("UACE20"), "name": row.get("NAME20"), "rings": g, "box": b})
        return out

    def _counties(self, urban, areas):
        need = set()
        for row, g in read_zip(self.raw_dir / COUNTY.rsplit("/", 1)[-1], "county_500k"):
            if not g:
                continue
            b = _bbox(g)
            if any(_meets(b, u["box"]) for u in urban) and any(_meets(b, q) for q in areas):
                need.add(row["GEOID"])
        return sorted(need)

    def fetch(self, force=False):
        for rel in (COUNTY, URBAN):
            self.download(f"{BASE}/{rel}", rel.rsplit("/", 1)[-1], force=force, expect_binary=True)
        areas = self._areas()
        urban = self._urban(areas)
        counties = self._counties(urban, areas)
        print(f"    {len(urban)} urban areas, {len(counties)} counties")
        for fips in counties:
            rel = ROADS.format(fips=fips)
            self.download(f"{BASE}/{rel}", rel.rsplit("/", 1)[-1], force=force, expect_binary=True)

    def process(self):
        areas = self._areas()
        urban = self._urban(areas)
        counties = self._counties(urban, areas)
        # urban rings near a Canadian city (in a grid of 0.1° cells for the roads' test)
        G = 0.1
        grid = {}
        for k, u in enumerate(urban):
            b = u["box"]
            for i in range(math.floor(b[0] / G), math.floor(b[2] / G) + 1):
                for j in range(math.floor(b[1] / G), math.floor(b[3] / G) + 1):
                    grid.setdefault((i, j), []).append(k)

        def inside(x, y):
            if not any(q[0] <= x <= q[2] and q[1] <= y <= q[3] for q in areas):
                return False
            for k in grid.get((math.floor(x / G), math.floor(y / G)), ()):
                if sum(ring_contains(r, x, y) for r in urban[k]["rings"]) % 2 == 1:
                    return True
            return False
        roads = []
        files = [COUNTY.rsplit("/", 1)[-1], URBAN.rsplit("/", 1)[-1]]
        for fips in counties:
            rel = ROADS.format(fips=fips).rsplit("/", 1)[-1]
            if not (self.raw_dir / rel).exists():
                print(f"    ! {rel} not downloaded (run: fetch us_border)")
                continue
            files.append(rel)
            for row, g in read_zip(self.raw_dir / rel, "_roads"):
                m = row.get("MTFCC")
                if not g or m in SKIP:
                    continue
                for ln in g:
                    if len(ln) >= 2 and inside(*ln[len(ln) // 2]):
                        roads.append({"cls": CLS.get(m, 2), "pts": _flat(ln)})
        print(f"    {len(urban)} urban areas, {len(counties)} counties, {len(roads)} roads")
        return {"vintage": "TIGER/Line 2023 roads; 2020 urban areas", "_files": files, "areas": areas,
                "urban": [{"id": u["id"], "name": u["name"], "rings": [_flat(r) for r in u["rings"]]} for u in urban],
                "roads": roads}
