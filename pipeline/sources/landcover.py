"""2020 Land Cover of Canada (CCRS, 30 m, NALCMS legend), read from one ~1.9 km overview of the COG.

The file is a 2.1 GB BigTIFF in EPSG:3979 (Canada Atlas Lambert) with internal overviews (the file does not record
how they were resampled; decoded pixels hold valid class codes). Only the header, the tile index and the tiles of
overview level 6 (64× coarser, ~1.92 km pixels) are downloaded, with HTTP range requests.
"""

from __future__ import annotations

import struct

from ..core import cog
from ..core.source import Source, SourceInfo

URL = "https://datacube-prod-data-public.s3.ca-central-1.amazonaws.com/store/land/landcover/landcover-2020-classification.tif"
LEVEL = 6
HEAD_BYTES = 1 << 20

# NALCMS class → NLCD-style code used by the world builder's cover groups (one shared vocabulary), plus three
# tundra codes (91-93, not NLCD) for the polar classes that have no NLCD equivalent.
NALCMS = {
    1: (42, "Temperate or sub-polar needleleaf forest"), 2: (42, "Sub-polar taiga needleleaf forest"),
    5: (41, "Temperate or sub-polar broadleaf deciduous forest"), 6: (43, "Mixed forest"),
    8: (52, "Temperate or sub-polar shrubland"), 10: (71, "Temperate or sub-polar grassland"),
    11: (91, "Sub-polar or polar shrubland-lichen-moss"), 12: (92, "Sub-polar or polar grassland-lichen-moss"),
    13: (93, "Sub-polar or polar barren-lichen-moss"), 14: (90, "Wetland"), 15: (82, "Cropland"),
    16: (31, "Barren lands"), 17: (23, "Urban"), 18: (11, "Water"), 19: (12, "Snow and ice"),
}
LEGEND = {0: ".", 11: "w", 12: "i", 23: "m", 31: "b", 41: "d", 42: "e", 43: "x", 52: "s", 71: "g", 82: "c",
          90: "f", 91: "t", 92: "u", 93: "v"}


class LandCover(Source):
    info = SourceInfo(
        id="landcover",
        title="2020 Land Cover of Canada (30 m)",
        publisher="Natural Resources Canada, Canada Centre for Remote Sensing",
        homepage="https://open.canada.ca/data/en/dataset/ee1580ab-a23d-4f86-a09b-79763677eb47",
        license="Open Government Licence – Canada",
        description="Canada's 30 m land cover for 2020 (Landsat; 15 NALCMS classes, 86.9% accuracy). Read from the "
        "file's built-in overview with ~1.9 km pixels (the file does not say how it was resampled; decoded pixels hold "
        "valid class codes), sampled on a 2 km "
        "lattice inside each hex.",
        used_for=["Land cover (forest, taiga, tundra, cropland, wetland, ice)", "Land lenses"],
    )

    def _head(self, force=False):
        return self.download(URL, "header.bin", headers={"Range": f"bytes=0-{HEAD_BYTES - 1}"}, force=force)

    def _image(self, force=False):
        head = self._head().read_bytes()

        def rng(o, n):  # values outside the cached header (tile offset arrays): cached as their own small files
            p = self.download(URL, f"ifd_{o}_{n}.bin", headers={"Range": f"bytes={o}-{o + n - 1}"}, force=force)
            return p.read_bytes()

        ifds = cog.parse_ifds(head, rng)
        geo = ifds[0]
        return cog.image_info(ifds[LEVEL]), cog.image_info(geo), geo

    def fetch(self, force=False):
        self._head(force)
        img, _, _ = self._image(force)
        for i, (o, n) in enumerate(zip(img["offsets"], img["counts"])):
            if n:
                self.download(URL, f"L{LEVEL}/tile_{i:03d}.bin", headers={"Range": f"bytes={o}-{o + n - 1}"}, force=force)

    def process(self):
        img, full, geo = self._image()
        sx, sy, _ = geo[33550]
        _, _, _, x0, y0, _ = geo[33922]
        W, H, tw, th = img["width"], img["height"], img["tile_w"], img["tile_h"]
        dx = sx * full["width"] / W
        dy = sy * full["height"] / H
        across = (W + tw - 1) // tw
        grid = [bytearray(W) for _ in range(H)]
        files = ["header.bin"] + sorted(f.name for f in self.raw_dir.glob("ifd_*.bin"))
        for i, n in enumerate(img["counts"]):
            if not n:
                continue
            rel = f"L{LEVEL}/tile_{i:03d}.bin"
            files.append(rel)
            px = cog.decode_tile((self.raw_dir / rel).read_bytes(), img["compression"])
            r0, c0 = (i // across) * th, (i % across) * tw
            for r in range(th):
                if r0 + r >= H:
                    break
                row = px[r * tw:(r + 1) * tw]
                w = min(tw, W - c0)
                grid[r0 + r][c0:c0 + w] = row[:w]
        lut = {k: LEGEND[v[0]] for k, v in NALCMS.items()}
        rows = ["".join(lut.get(v, ".") for v in line) for line in grid]
        print(f"    overview {W}×{H}, pixel {dx:.0f}×{dy:.0f} m")
        return {
            "vintage": "2020 Land Cover of Canada (CCRS), overview ~1.9 km",
            "_files": files,
            "crs": "EPSG:3979",
            "x0": x0 + dx / 2, "dx": dx, "y0": y0 - dy / 2, "dy": -dy,  # pixel centres; y decreases downwards
            "cols": W,
            "rows": rows,
            "legend": {ch: code for code, ch in LEGEND.items()},
            "classes": {str(k): v[1] for k, v in NALCMS.items()},
        }
