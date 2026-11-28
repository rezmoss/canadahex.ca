"""CanVec 1:250 000, Resource Management theme (Natural Resources Canada): pipelines and power lines.

The Canada-wide shapefile zip holds, among others, pipeline_1 (lines, with the product carried: natural gas, oil,
multi-use or not identified, and whether it is underground) and power_line_1 (lines, with the number of lines; no
voltage). Geometry is NAD83(CSRS) longitude/latitude. CanVec gathers the best mapping NRCan had (much of it from the
National Topographic Data Base), so a line's mapping date can be decades old; datemin/datemax say when each was mapped.

Read here with the standard library: the .shp polyline records (shape type 3) and the .dbf attribute table.
"""

from __future__ import annotations

import io
import struct
import zipfile

from ..core.source import Source, SourceInfo
from .statcan_boundaries import simplify_ring

URL = "https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/canvec/shp/Res_MGT/canvec_250K_CA_Res_MGT_shp.zip"
ZIP = "canvec_250K_CA_Res_MGT_shp.zip"
TOL_KM = 1.0  # a hex is 25 km across: 1 km simplification is invisible


def read_dbf(data: bytes) -> list[dict]:
    n, header_len, rec_len = struct.unpack("<IHH", data[4:12])
    fields, o = [], 32
    while data[o] != 0x0D:
        fields.append((data[o:o + 11].split(b"\0")[0].decode(), data[o + 16]))
        o += 32
    rows = []
    for i in range(n):
        rec = data[header_len + i * rec_len + 1: header_len + (i + 1) * rec_len]
        p, row = 0, {}
        for name, ln in fields:
            row[name] = rec[p:p + ln].decode("utf-8", "replace").strip()
            p += ln
        rows.append(row)
    return rows


def read_polylines(data: bytes) -> list[list[list[tuple[float, float]]]]:
    """Each record's parts (lists of (lon, lat)); a null record gives []."""
    out, o = [], 100
    while o < len(data):
        _num, length = struct.unpack(">ii", data[o:o + 8])
        body = data[o + 8: o + 8 + 2 * length]
        o += 8 + 2 * length
        st = struct.unpack("<i", body[:4])[0]
        if st == 0:
            out.append([])
            continue
        if st not in (3, 13, 23):
            raise ValueError(f"CanVec: expected polylines, got shape type {st}")
        nparts, npts = struct.unpack("<ii", body[36:44])
        parts = list(struct.unpack(f"<{nparts}i", body[44:44 + 4 * nparts])) + [npts]
        xy = struct.unpack(f"<{2 * npts}d", body[44 + 4 * nparts: 44 + 4 * nparts + 16 * npts])
        out.append([[(xy[2 * k], xy[2 * k + 1]) for k in range(parts[j], parts[j + 1])] for j in range(nparts)])
    return out


class CanvecEnergy(Source):
    info = SourceInfo(
        id="canvec_energy",
        title="CanVec 1:250 000, Resource Management features: pipelines and power lines",
        publisher="Natural Resources Canada",
        homepage="https://open.canada.ca/data/en/dataset/92dbea79-f644-4a62-b25e-8eb993ca0264",
        license="Open Government Licence – Canada",
        description="Topographic line work of Canada's pipelines (by product carried) and electric power lines from "
        "NRCan's CanVec series at 1:250 000 (2018 release; the lines were mapped between the 1940s and 2002, so the "
        "layer is historical). "
        "No voltage, operator or capacity is given.",
        used_for=["Pipelines and power lines map layer"],
    )

    def fetch(self, force=False):
        self.download(URL, ZIP, force=force, expect_binary=True)

    def _layer(self, z: zipfile.ZipFile, name: str) -> list[tuple[dict, list]]:
        base = f"canvec_250K_CA_Res_MGT/{name}"
        rows = read_dbf(z.read(base + ".dbf"))
        shapes = read_polylines(z.read(base + ".shp"))
        if len(rows) != len(shapes):
            raise ValueError(f"CanVec {name}: {len(rows)} attribute rows for {len(shapes)} shapes")
        return list(zip(rows, shapes))

    def process(self):
        with zipfile.ZipFile(self.raw_dir / ZIP) as z:
            pipes, power = self._layer(z, "pipeline_1"), self._layer(z, "power_line_1")
        simp = lambda part: [(round(x, 4), round(y, 4)) for x, y in simplify_ring(part, TOL_KM)]
        out_p = [{"product": r["pippdt_en"], "underground": r["piprgrd_en"] == "Underground",
                  "lines": int(r["numpip"]) if r["numpip"].lstrip("-").isdigit() and int(r["numpip"]) > 0 else None,
                  "mapped": [r["datemin"][:4], r["datemax"][:4]], "parts": [simp(p) for p in parts if len(p) >= 2]}
                 for r, parts in pipes]
        out_w = [{"lines": int(r["numli"]) if r["numli"].isdigit() else None, "underwater": r["liloc_en"] == "Underwater",
                  "mapped": [r["datemin"][:4], r["datemax"][:4]], "parts": [simp(p) for p in parts if len(p) >= 2]}
                 for r, parts in power]
        npts = sum(len(p) for f in out_p + out_w for p in f["parts"])
        print(f"    {len(out_p)} pipeline and {len(out_w)} power-line features, {npts:,} points after simplification")
        return {"vintage": "CanVec 1:250 000, Resource Management (2018 release)", "_files": [ZIP],
                "pipelines": out_p, "power_lines": out_w}
