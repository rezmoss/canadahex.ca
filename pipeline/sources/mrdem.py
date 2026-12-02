"""Medium Resolution Digital Elevation Model (MRDEM-30, NRCan): Canada's terrain heights, for hill shading.

A 30 m national Cloud-Optimised GeoTIFF (float32, LZW, EPSG:3979 Canada Atlas Lambert, 84 GB) with built-in
overviews. Only overview level 5 (32× coarser: 960 m pixels, 132 tiles, ~68 MB) is read, with HTTP range requests,
which is about as fine as the 1.9 km land cover it is painted with. The file does not record how its overviews were
resampled.

process() → {crs, x0, y0, dx, dy (pixel centres, metres; dy < 0), cols, rows, nodata, z: base64(zlib(int16
little-endian metres, row-major))}.
"""

from __future__ import annotations

import array
import base64
import zlib

from ..core import cog
from ..core.source import Source, SourceInfo

URL = "https://canelevation-dem.s3.ca-central-1.amazonaws.com/mrdem-30/mrdem-30-dtm.tif"
LEVEL = 5
HEAD_BYTES = 2 << 20
NODATA = -32768


class Mrdem(Source):
    info = SourceInfo(
        id="mrdem",
        title="Medium Resolution Digital Elevation Model (MRDEM-30)",
        publisher="Natural Resources Canada, Canada Centre for Mapping and Earth Observation",
        homepage="https://open.canada.ca/data/en/dataset/18752265-bda3-498c-a4ba-9dfe68cb98da",
        license="Open Government Licence – Canada",
        description="Canada's terrain heights at 30 m (digital terrain model). Read from the file's built-in overview "
        "with 960 m pixels (the file does not say how it was resampled).",
        used_for=["Hill shading of the land when zoomed in"],
    )

    def _head(self, force=False):
        return self.download(URL, "header.bin", headers={"Range": f"bytes=0-{HEAD_BYTES - 1}"}, force=force)

    def _image(self, force=False):
        head = self._head(force).read_bytes()

        def rng(o, n):  # values outside the cached header: cached as their own small files
            return self.download(URL, f"ifd_{o}_{n}.bin", headers={"Range": f"bytes={o}-{o + n - 1}"},
                                 force=force).read_bytes()

        ifds = cog.parse_ifds(head, rng)
        return cog.image_info(ifds[LEVEL]), cog.image_info(ifds[0]), ifds[0]

    def fetch(self, force=False):
        img, _, _ = self._image(force)
        for i, (o, n) in enumerate(zip(img["offsets"], img["counts"])):
            if n:
                self.download(URL, f"L{LEVEL}/tile_{i:03d}.bin", headers={"Range": f"bytes={o}-{o + n - 1}"},
                              force=force)

    def process(self):
        img, full, geo = self._image()
        sx, sy, _ = geo[33550]
        _, _, _, x0, y0, _ = geo[33922]
        W, H, tw, th = img["width"], img["height"], img["tile_w"], img["tile_h"]
        dx, dy = sx * full["width"] / W, sy * full["height"] / H
        across = (W + tw - 1) // tw
        z = array.array("h", [NODATA]) * (W * H)
        files = ["header.bin"] + sorted(f.name for f in self.raw_dir.glob("ifd_*.bin"))
        lo, hi = 1e9, -1e9
        for i, n in enumerate(img["counts"]):
            if not n:
                continue
            rel = f"L{LEVEL}/tile_{i:03d}.bin"
            files.append(rel)
            px = array.array("f")
            px.frombytes(cog.decode_tile((self.raw_dir / rel).read_bytes(), img["compression"]))
            r0, c0 = (i // across) * th, (i % across) * tw
            w = min(tw, W - c0)
            for r in range(min(th, H - r0)):
                base = (r0 + r) * W + c0
                row = px[r * tw:r * tw + w]
                for k, v in enumerate(row):
                    if v > -1000:
                        iv = int(round(v))
                        z[base + k] = iv
                        if iv < lo:
                            lo = iv
                        if iv > hi:
                            hi = iv
        print(f"    overview {W}×{H}, pixel {dx:.0f} m, heights {lo}…{hi} m")
        return {
            "vintage": "MRDEM-30 (2024), overview 960 m",
            "_files": files,
            "crs": "EPSG:3979",
            "x0": x0 + dx / 2, "dx": dx, "y0": y0 - dy / 2, "dy": -dy,
            "cols": W, "rows": H, "nodata": NODATA,
            "z": base64.b64encode(zlib.compress(z.tobytes(), 6)).decode(),
        }
