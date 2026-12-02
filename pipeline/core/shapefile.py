"""Read ESRI Shapefiles (.shp geometry + .dbf attributes) with the standard library, straight from a zip.

Supports the shape types the GeoBase products use: Point (1), PolyLine (3), Polygon (5), MultiPoint (8) and their Z
(11, 13, 15, 18) and M (21, 23, 25, 28) variants; Z and M values are dropped. Attributes come from the dBASE III table
(character, numeric, float, logical and date fields), decoded as UTF-8 with a Latin-1 fallback.
"""

from __future__ import annotations

import struct
import zipfile
from pathlib import Path
from typing import Iterator

_POINT = {1, 11, 21}
_MULTI = {3, 5, 13, 15, 23, 25}  # parts + points
_MPOINT = {8, 18, 28}


def _shapes(b: bytes) -> Iterator[tuple[int, object]]:
    """(shape type, geometry) per record: Point (x, y); PolyLine / Polygon [[(x, y)...] per part]; MultiPoint [(x, y)]."""
    i = 100
    n = len(b)
    while i + 8 <= n:
        clen = struct.unpack_from(">i", b, i + 4)[0] * 2
        rec = i + 8
        st = struct.unpack_from("<i", b, rec)[0]
        if st == 0:
            yield 0, None
        elif st in _POINT:
            yield st, struct.unpack_from("<2d", b, rec + 4)
        elif st in _MULTI:
            nparts, npts = struct.unpack_from("<2i", b, rec + 36)
            parts = list(struct.unpack_from(f"<{nparts}i", b, rec + 44))
            p0 = rec + 44 + 4 * nparts
            xy = struct.unpack_from(f"<{2 * npts}d", b, p0)
            bounds = parts + [npts]
            yield st, [[(xy[2 * k], xy[2 * k + 1]) for k in range(bounds[j], bounds[j + 1])] for j in range(nparts)]
        elif st in _MPOINT:
            npts = struct.unpack_from("<i", b, rec + 36)[0]
            xy = struct.unpack_from(f"<{2 * npts}d", b, rec + 40)
            yield st, [(xy[2 * k], xy[2 * k + 1]) for k in range(npts)]
        else:
            raise ValueError(f"unsupported shape type {st}")
        i = rec + clen


def _dbf(b: bytes) -> Iterator[dict]:
    nrec, hlen, rlen = struct.unpack_from("<IHH", b, 4)
    fields = []
    off = 32
    pos = 1  # byte 0 of a record is the deletion flag
    while b[off] != 0x0D:
        name = b[off:off + 11].split(b"\0", 1)[0].decode("ascii", "replace")
        ftype = chr(b[off + 11])
        flen, fdec = b[off + 16], b[off + 17]
        fields.append((name, ftype, pos, flen, fdec))
        pos += flen
        off += 32
    for r in range(nrec):
        base = hlen + r * rlen
        rec = b[base:base + rlen]
        if not rec or rec[0:1] == b"*":
            yield None
            continue
        row = {}
        for name, ftype, p, flen, fdec in fields:
            raw = rec[p:p + flen]
            try:
                s = raw.decode("utf-8")
            except UnicodeDecodeError:
                s = raw.decode("latin-1")
            s = s.strip()
            if ftype in "NF":
                if not s or s.startswith("*"):
                    v = None
                else:
                    try:
                        v = int(s) if fdec == 0 and "." not in s else float(s)
                    except ValueError:
                        v = None
            elif ftype == "L":
                v = True if s in "YyTt" and s else False if s in "NnFf" and s else None
            else:
                v = s or None
            row[name] = v
        yield row


def read_zip(zip_path: str | Path, stem_suffix: str) -> Iterator[tuple[dict, object]]:
    """(attributes, geometry) for every record of the layer in the zip whose file stem ends with `stem_suffix`
    (case-insensitive, e.g. "_TRACK"). Deleted records are skipped."""
    with zipfile.ZipFile(zip_path) as z:
        names = z.namelist()
        stems = {n.rsplit(".", 1)[0] for n in names if n.lower().endswith(".shp")}
        stem = next((s for s in sorted(stems) if s.upper().endswith(stem_suffix.upper())), None)
        if stem is None:
            raise FileNotFoundError(f"no shapefile ending {stem_suffix} in {zip_path}")
        shp = z.read(stem + ".shp")
        dbf = z.read(stem + ".dbf")
    for (st, geom), row in zip(_shapes(shp), _dbf(dbf)):
        if row is None:
            continue
        yield row, geom


def iter_zip(zip_path: str | Path, stem_suffix: str, keep=None) -> Iterator[tuple[dict, object]]:
    """Like read_zip, streaming: the .shp and .dbf are read record by record from the zip (a layer of several GB never
    sits in memory whole). keep(x0, y0, x1, y1) → bool, given a record's bounding box, skips the records it rejects
    before their geometry and attributes are decoded."""
    with zipfile.ZipFile(zip_path) as z:
        stems = {n.rsplit(".", 1)[0] for n in z.namelist() if n.lower().endswith(".shp")}
        stem = next((s for s in sorted(stems) if s.upper().endswith(stem_suffix.upper())), None)
        if stem is None:
            raise FileNotFoundError(f"no shapefile ending {stem_suffix} in {zip_path}")
        with z.open(stem + ".shp") as shp, z.open(stem + ".dbf") as dbf:
            shp.read(100)
            head = dbf.read(32)
            nrec, hlen, rlen = struct.unpack_from("<IHH", head, 4)
            rest = dbf.read(hlen - 32)
            header = head[:4] + struct.pack("<I", 1) + head[8:] + rest  # one record: decode each on its own
            for _r in range(nrec):
                rh = shp.read(8)
                if len(rh) < 8:
                    break
                clen = struct.unpack_from(">i", rh, 4)[0] * 2
                content = shp.read(clen)
                rec = dbf.read(rlen)
                if len(content) >= 36 and struct.unpack_from("<i", content, 0)[0] in _MULTI | _MPOINT:
                    bb = struct.unpack_from("<4d", content, 4)
                    if keep is not None and not keep(*bb):
                        continue
                elif keep is not None and struct.unpack_from("<i", content, 0)[0] == 0:
                    continue
                row = next(_dbf(header + rec), None)
                if row is None:
                    continue
                geom = next(_shapes(b"\0" * 100 + rh + content))[1]
                yield row, geom
