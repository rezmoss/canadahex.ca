"""National Burned Area Composite (NBAC), Canadian Wildland Fire Information System (Natural Resources Canada).

Two files:

* the 250 m "most recent burn" raster (NBAC_MRB_..._250m.tif, in a zip): each cell holds the latest year (1972–2025)
  a mapped fire perimeter covered its centre, 65535 elsewhere. A 16-bit LZW-tiled GeoTIFF in Canada Lambert
  Conformal Conic (NAD83, standard parallels 49 and 77, origin 49 N 95 W: the parameters of EPSG:3979).
  A cell whose latest burn is in a window was burned at least once in that window, so counting cells gives the
  area burned at least once (a reburn counts once).
* the summary statistics workbook: burned area (adjusted hectares) by year and administrative agency
  (provinces, territories, Parks Canada and National Defence lands).

process() counts burned cells into BIN x BIN blocks (2.5 km), keyed by block in raster coordinates, so a builder can
attribute them to census divisions without the raster. Sources know nothing about divisions or hexes.
"""

from __future__ import annotations

import array
import sys
import zipfile
from collections import defaultdict

from ..core import cog
from ..core.source import Source, SourceInfo
from ._resource_util import xlsx_rows

BASE = "https://cwfis.cfs.nrcan.gc.ca/downloads/nbac/"
MRB_ZIP = "NBAC_MRB_1972to2025_250m.tif.zip"
STATS = "NBAC_summarystats_1972_to_2025_20260513.xlsx"
WINDOW = (2015, 2025)
# Window starts for the wildfire time slider: cells whose latest burn is in [start, 2025] were burned at least once
# in that window. The raster keeps only the latest burn, so separate years can't be recovered; growing windows can.
STARTS = (1972, 1975, 1980, 1985, 1990, 1995, 2000, 2005, 2010, 2015, 2020, 2025)
BIN = 10  # raster cells per block side: 10 x 250 m = 2.5 km
NODATA = 65535


class NationalBurnedArea(Source):
    info = SourceInfo(
        id="nbac",
        title="National Burned Area Composite (NBAC), 1972–2025",
        publisher="Natural Resources Canada, Canadian Forest Service (Canadian Wildland Fire Information System)",
        homepage="https://cwfis.cfs.nrcan.gc.ca/datamart/metadata/nbac",
        license="Open Government Licence – Canada",
        description="Mapped wildfire perimeters across Canada since 1972, compiled each year from the best "
        "available agency and satellite mapping. Used here: the 250 m most-recent-burn raster (area burned at least "
        "once in a window, by census division) and the yearly burned area by province or territory (adjusted "
        "hectares; Parks Canada and National Defence lands are reported separately).",
        used_for=["Wildfire lens (share of each census division burned)", "disasters.json (burned area by province)"],
    )

    def fetch(self, force=False):
        self.download(BASE + MRB_ZIP, MRB_ZIP, force=force, expect_binary=True)
        self.download(BASE + STATS, STATS, force=force, expect_binary=True)

    def _raster(self) -> dict:
        with zipfile.ZipFile(self.raw_dir / MRB_ZIP) as z:
            name = next(n for n in z.namelist() if n.endswith(".tif"))
            data = z.read(name)
        tags = cog.parse_ifds(data[:65536], lambda o, n: data[o:o + n])[0]
        info = cog.image_info(tags)
        if tags.get(258, (16,))[0] != 16 or tags.get(339, (1,))[0] != 1:
            raise ValueError("NBAC raster: expected unsigned 16-bit cells")
        geo = tags.get(34736, ())
        if tuple(geo[:4]) != (49.0, -95.0, 49.0, 77.0):
            raise ValueError(f"NBAC raster: unexpected projection parameters {geo[:4]}")
        sx, sy = tags[33550][:2]
        x0, y0 = tags[33922][3], tags[33922][4]
        W, H, tw, th = info["width"], info["height"], info["tile_w"], info["tile_h"]
        across = -(-W // tw)
        win = defaultdict(int)   # (bx, by) → cells whose latest burn is in WINDOW
        ever = defaultdict(int)  # (bx, by) → cells burned at least once since 1972
        since = defaultdict(lambda: [0] * len(STARTS))  # (bx, by) → cells whose latest burn is ≥ each start
        by_year = defaultdict(int)  # latest-burn year → cells (whole raster)
        cache: dict[bytes, array.array] = {}
        for k, (off, cnt) in enumerate(zip(info["offsets"], info["counts"])):
            if not cnt:
                continue
            raw = data[off:off + cnt]
            px = cache.get(raw)
            if px is None:
                px = array.array("H", cog.decode_tile(raw, info["compression"]))
                if sys.byteorder != "little":
                    px.byteswap()
                if len(raw) < 1024:
                    cache[raw] = px  # many identical empty tiles
            if px.count(NODATA) == len(px):
                continue
            c0, r0 = (k % across) * tw, (k // across) * th
            empty = array.array("H", [NODATA]) * tw
            for j in range(th):
                r = r0 + j
                if r >= H:
                    break
                line = px[j * tw:(j + 1) * tw]
                if line == empty:
                    continue
                by_ = r // BIN
                for i, v in enumerate(line):
                    if v == NODATA or v == 0 or c0 + i >= W:
                        continue
                    key = ((c0 + i) // BIN, by_)
                    ever[key] += 1
                    by_year[v] += 1
                    sc = since[key]
                    for t, start in enumerate(STARTS):
                        if v >= start:
                            sc[t] += 1
                    if WINDOW[0] <= v <= WINDOW[1]:
                        win[key] += 1
        cell_ha = abs(sx * sy) / 1e4
        bins = [[bx, by, win.get((bx, by), 0), n, since[(bx, by)]] for (bx, by), n in sorted(ever.items())]
        return {"origin": [x0, y0], "cell_m": [sx, sy], "size": [W, H], "bin": BIN, "cell_ha": cell_ha,
                "bins_columns": ["bx", "by", "window_cells", "ever_cells", "since_cells"], "since_starts": list(STARTS), "bins": bins,
                "latest_burn_cells": {str(y): n for y, n in sorted(by_year.items())}}

    def _stats(self) -> dict:
        header, out = None, {}
        for row in xlsx_rows(self.raw_dir / STATS, "sumstats_admin_name"):
            if row.get("A") == "YEAR":
                header = row
                continue
            if header and (row.get("A") or "").isdigit():
                out[row["A"]] = {header[c]: round(float(v), 1) for c, v in row.items()
                                 if c != "A" and c in header and v not in ("", None)}
        return dict(sorted(out.items()))

    def process(self):
        r = self._raster()
        stats = self._stats()
        win_ha = sum(b[2] for b in r["bins"]) * r["cell_ha"]
        print(f"    {len(r['bins'])} burned 2.5 km blocks; {win_ha / 1e6:.1f} Mha burned at least once "
              f"{WINDOW[0]}–{WINDOW[1]}; yearly stats {min(stats)}–{max(stats)}")
        return {
            "vintage": "NBAC 1972–2025 (release 2026-05-13)",
            "_files": [MRB_ZIP, STATS],
            "window": list(WINDOW), "projection": "EPSG:3979 (NAD83 Canada Atlas Lambert)",
            "raster": r, "by_year_admin_ha": stats,
        }
