"""Read OGC GeoPackage files with the standard library: sqlite3 for the tables, struct for the geometry.

A GeoPackage geometry blob is a small header ("GP", version, flags, srs_id, optional envelope) followed by standard
WKB. This module parses the header and WKB for Point, LineString, Polygon and their Multi* forms (2D; Z and M values
are read and dropped), and can filter rows by bounding box through the GeoPackage R-tree index when it exists.
"""

from __future__ import annotations

import sqlite3
import struct
from pathlib import Path
from typing import Iterator

_ENVELOPE_DOUBLES = {0: 0, 1: 4, 2: 6, 3: 6, 4: 8}


def open_gpkg(path: str | Path) -> sqlite3.Connection:
    """Open read-only (never modifies the cached download)."""
    return sqlite3.connect(f"file:{Path(path).resolve()}?mode=ro", uri=True)


def feature_tables(db: sqlite3.Connection) -> dict[str, dict]:
    """{table: {"geom": column, "type": geometry type name, "srs": srs_id}} for every feature table."""
    out = {}
    for table, col, gtype, srs in db.execute(
        "SELECT table_name, column_name, geometry_type_name, srs_id FROM gpkg_geometry_columns"
    ):
        out[table] = {"geom": col, "type": gtype, "srs": srs}
    return out


def find_table(db: sqlite3.Connection, suffix: str) -> str | None:
    """The feature table whose name ends with `suffix` (case-insensitive), e.g. "ROADSEG"."""
    for t in feature_tables(db):
        if t.upper().endswith(suffix.upper()):
            return t
    return None


def parse_geometry(blob: bytes | None):
    """GeoPackage blob → (type, coords). Types: "Point" (x, y); "LineString" [(x, y)...]; "Polygon" [ring...];
    "MultiPoint" / "MultiLineString" / "MultiPolygon" lists of those. Returns None for NULL or empty geometry."""
    if not blob:
        return None
    if blob[:2] != b"GP":
        raise ValueError("not a GeoPackage geometry blob")
    flags = blob[3]
    if flags & 0x10:  # empty geometry flag
        return None
    env = _ENVELOPE_DOUBLES.get((flags >> 1) & 0x07)
    if env is None:
        raise ValueError(f"bad envelope code in flags {flags:#x}")
    geom, _ = _wkb(blob, 8 + 8 * env)
    return geom


def _wkb(b: bytes, i: int):
    le = b[i] == 1
    e = "<" if le else ">"
    code = struct.unpack_from(e + "I", b, i + 1)[0]
    i += 5
    # ISO WKB: 1000s for Z, 2000s for M, 3000s for ZM; EWKB-style high flags also accepted.
    has_z = bool(code & 0x80000000) or 1000 <= code % 4000 < 2000 or code % 4000 >= 3000
    has_m = bool(code & 0x40000000) or 2000 <= code % 4000 < 4000
    base = (code & 0x0FFFFFFF) % 1000
    dims = 2 + has_z + has_m
    pt = struct.Struct(e + "d" * dims)

    def points(i):
        n = struct.unpack_from(e + "I", b, i)[0]
        i += 4
        out = []
        for _ in range(n):
            v = pt.unpack_from(b, i)
            out.append((v[0], v[1]))
            i += pt.size
        return out, i

    if base == 1:
        v = pt.unpack_from(b, i)
        return ("Point", (v[0], v[1])), i + pt.size
    if base == 2:
        pts, i = points(i)
        return ("LineString", pts), i
    if base == 3:
        n = struct.unpack_from(e + "I", b, i)[0]
        i += 4
        rings = []
        for _ in range(n):
            r, i = points(i)
            rings.append(r)
        return ("Polygon", rings), i
    if base in (4, 5, 6, 7):
        n = struct.unpack_from(e + "I", b, i)[0]
        i += 4
        parts = []
        for _ in range(n):
            g, i = _wkb(b, i)
            parts.append(g if base == 7 else g[1])
        name = {4: "MultiPoint", 5: "MultiLineString", 6: "MultiPolygon", 7: "GeometryCollection"}[base]
        return (name, parts), i
    raise ValueError(f"unsupported WKB geometry type {code}")


def lines_of(geom) -> list[list[tuple[float, float]]]:
    """Every line part of a LineString / MultiLineString (others → [])."""
    if not geom:
        return []
    kind, c = geom
    if kind == "LineString":
        return [c]
    if kind == "MultiLineString":
        return list(c)
    return []


def rows(db: sqlite3.Connection, table: str, columns: list[str], bbox: tuple[float, float, float, float] | None = None
         ) -> Iterator[tuple]:
    """(geometry, *columns) for each row; `bbox` = (minx, miny, maxx, maxy) in the table's CRS uses the R-tree index
    when present (rows whose envelope meets the box), otherwise it is ignored by the caller's own test."""
    info = feature_tables(db)[table]
    g = info["geom"]
    cols = ", ".join(f'f."{c}"' for c in columns)
    sel = f'SELECT f."{g}"{", " + cols if cols else ""} FROM "{table}" f'
    rtree = f"rtree_{table}_{g}"
    has_rtree = bool(db.execute("SELECT 1 FROM sqlite_master WHERE name = ?", (rtree,)).fetchone())
    if bbox and has_rtree:
        sel += (f' JOIN "{rtree}" r ON r.id = f.rowid WHERE r.maxx >= ? AND r.minx <= ? AND r.maxy >= ? AND r.miny <= ?')
        cur = db.execute(sel, (bbox[0], bbox[2], bbox[1], bbox[3]))
    else:
        cur = db.execute(sel)
    for row in cur:
        yield (parse_geometry(row[0]), *row[1:])
