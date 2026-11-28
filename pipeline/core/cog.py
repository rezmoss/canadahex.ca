"""Read one overview level of a Cloud-Optimised (Big)TIFF over HTTP ranges, with the standard library only.

The 2020 Land Cover of Canada is a 2.1 GB 30 m BigTIFF with internal overviews (factor 2 each). The map needs
about 2 km pixels, which one overview already holds: fetching its ~30 tiles (a few MB) instead of the whole file.
Supports 8-bit single-band tiles with no compression (1), LZW (5) or Deflate (8), no predictor.
"""

from __future__ import annotations

import struct
import zlib

_TYPES = {1: ("B", 1), 2: ("B", 1), 3: ("H", 2), 4: ("I", 4), 16: ("Q", 8), 12: ("d", 8)}


def parse_ifds(head: bytes, fetch_range) -> list[dict]:
    """IFDs of a little-endian BigTIFF (or classic TIFF) from its first bytes; `fetch_range(offset, n)` reads values
    stored outside `head`. Returns [{tag: tuple(values)}] for each image (full resolution first, then overviews)."""
    if head[:2] != b"II":
        raise ValueError("only little-endian TIFF is supported")
    big = struct.unpack("<H", head[2:4])[0] == 43
    if big:
        off = struct.unpack("<Q", head[8:16])[0]
        ent, cnt_fmt, cnt_sz, val_sz, off_fmt = 20, "<Q", 8, 8, "<Q"
    else:
        off = struct.unpack("<I", head[4:8])[0]
        ent, cnt_fmt, cnt_sz, val_sz, off_fmt = 12, "<H", 2, 4, "<I"

    def read(o, n):
        return head[o:o + n] if o + n <= len(head) else fetch_range(o, n)

    out = []
    while off:
        blk = read(off, cnt_sz)
        cnt = struct.unpack(cnt_fmt, blk)[0]
        body = read(off + cnt_sz, cnt * ent + val_sz)
        tags = {}
        for i in range(cnt):
            e = body[i * ent:(i + 1) * ent]
            tag, typ = struct.unpack("<HH", e[:4])
            n = struct.unpack("<Q" if big else "<I", e[4:4 + (8 if big else 4)])[0]
            val = e[(12 if big else 8):]
            if typ not in _TYPES:
                continue
            fmt, sz = _TYPES[typ]
            raw = val[:n * sz] if n * sz <= val_sz else read(struct.unpack(off_fmt, val)[0], n * sz)
            tags[tag] = struct.unpack("<" + fmt * n, raw)
        out.append(tags)
        off = struct.unpack(off_fmt, body[cnt * ent:cnt * ent + val_sz])[0]
    return out


def lzw_decode(data: bytes) -> bytes:
    """TIFF LZW (MSB-first codes, early change)."""
    out = bytearray()
    table = [bytes([i]) for i in range(256)] + [b"", b""]
    bits, pos, prev = 9, 0, None
    nbits = len(data) * 8
    data = data + b"\0\0\0"
    while pos + bits <= nbits:
        b = pos >> 3
        code = (int.from_bytes(data[b:b + 3], "big") >> (24 - bits - (pos & 7))) & ((1 << bits) - 1)
        pos += bits
        if code == 256:
            table = table[:258]
            bits, prev = 9, None
            continue
        if code == 257:
            break
        if prev is None:
            entry = table[code]
        else:
            entry = table[code] if code < len(table) else prev + prev[:1]
            table.append(prev + entry[:1])
        out += entry
        prev = entry
        if len(table) + 1 >= (1 << bits) and bits < 12:
            bits += 1
    return bytes(out)


def decode_tile(raw: bytes, compression: int) -> bytes:
    if compression == 1:
        return raw
    if compression == 5:
        return lzw_decode(raw)
    if compression in (8, 32946):
        return zlib.decompress(raw)
    raise ValueError(f"unsupported TIFF compression {compression}")


def image_info(tags: dict) -> dict:
    return {
        "width": tags[256][0], "height": tags[257][0], "tile_w": tags[322][0], "tile_h": tags[323][0],
        "compression": tags.get(259, (1,))[0], "offsets": tags[324], "counts": tags[325],
    }
