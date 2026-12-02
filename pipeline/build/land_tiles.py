"""Painted land for the region zooms (land_tiles.json + data/land/<level>/*.png): land cover and hill shading on the
map's own projection, so the land under the real coastline (geo_tiles) is coloured by what is really there instead of
one colour per hex.

Each map pixel is coloured from the 2020 Land Cover of Canada (1.9 km overview): the four nearest land-cover pixels
are blended by distance, so class edges are soft, in the same colours as the hex terrain (world.json cover table).
Open-water pixels up to four pixels from land take the nearest land class (the vector lakes and sea paint the real
water over them), no-data pixels up to two (the coast is covered); farther out the image is transparent and the hex
map shows (big lakes under their vector, the US, the open sea).
High ground is tinted paler, as the hex terrain does, and the MRDEM-30 elevation (960 m overview) adds hill shading
lit from the north-west, exaggerated 3× so the relief reads in the cartoon style.

Two levels: l0 with 4 km pixels in 1,024 km tiles (the first region zooms), l1 with 1 km pixels in 256 km tiles.
Tiles are 256 × 256 RGBA PNGs; tiles with no land are left out.
Index land_tiles.json: {version, vintage, sources, rule, tile_px, dir, levels: [{id, px_km, tile_km, min_rpx,
tiles: {"tx_ty": [bytes, hash]}}]}.
"""

from __future__ import annotations

import array
import base64
import hashlib
import json
import math
import os
import shutil
import zlib
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from ..core.geo import LambertConformal, MapProjection
from ..core.paths import WEB_DATA
from ..core.png import encode_rgba
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["_world", "landcover", "mrdem", "world.json", "road_tiles.json"]
PRODUCES = ["land_tiles.json"]

DIR = "land"
TILE_PX = 256
LEVELS = [
    {"id": "l0", "px_km": 4.0, "min_rpx": 0},
    {"id": "l1", "px_km": 1.0, "min_rpx": 22, "mask": True},
]
LATTICE = 16  # projected coordinates are computed every LATTICE pixels and interpolated in between
Z_EXAGGERATION = 3.0
LIGHT = (-0.5, 0.5, 0.7071)  # from the north-west, 45° up (x east, y north, z up)
RULE = ("Zoomed in, the land is painted from the 2020 Land Cover of Canada (about 2 km detail, soft edges between "
        "classes) with hill shading from NRCan's MRDEM elevation model (960 m), instead of one colour per hex.")

# NLCD-style codes of the land-cover interim → cover table ids of world.json (their colours)
NLCD_TO_COVER = {41: 1, 42: 2, 43: 3, 52: 4, 71: 5, 81: 6, 82: 7, 90: 8, 23: 9, 31: 10, 12: 11, 91: 12, 92: 12, 93: 12}
WATER, NONE = 254, 255
# The painted colour of each cover (world.json cover ids): the same classes as the hex terrain, in a softer,
# brighter city-builder palette (warm wheat fields, fresh pasture, deep conifers; built-up land as town lawn, the city
# tiles draw the town on it).
PAINT = {1: (96, 146, 74), 2: (58, 108, 70), 3: (78, 128, 72), 4: (196, 182, 128), 5: (172, 186, 108), 6: (148, 186, 96),
         7: (206, 196, 112), 8: (92, 148, 118), 9: (158, 182, 122), 10: (198, 186, 160), 11: (236, 242, 246),
         12: (166, 166, 122)}
CROP, FOREST = {6, 7}, {1, 2, 3}  # the covers the browser textures (field patchwork, tree canopy)
WATER_FILL = 4  # land-cover pixels (~1.9 km): ponds and lake edges up to ~8 km from land are filled
NODATA_FILL = 2

_G = {}  # per worker process: the grids (set by _init)


def _hex(c):
    return [int(c[i:i + 2], 16) for i in (1, 3, 5)]


def _load():
    world = load_interim("_world")
    wdoc = json.loads((WEB_DATA / "world.json").read_text())
    colors = {t["id"]: _hex(t["color"]) for t in wdoc["tables"]["cover"] if t.get("color")}
    lc = load_interim_payload("landcover")["data"]
    dem = load_interim_payload("mrdem")["data"]
    legend = lc["legend"]  # char → NLCD code
    lut = bytearray([NONE]) * 256
    pal, palcov = [], []
    for ch, code in legend.items():
        cov = NLCD_TO_COVER.get(code)
        if code == 11:
            lut[ord(ch)] = WATER
        elif cov in colors:
            lut[ord(ch)] = len(pal)
            pal.append(PAINT.get(cov, colors[cov]))
            palcov.append(cov)
    cols, rows = lc["cols"], len(lc["rows"])
    cls = bytearray(cols * rows)
    for r, line in enumerate(lc["rows"]):
        cls[r * cols:(r + 1) * cols] = line.encode("latin-1").translate(lut)
    # Open water within WATER_FILL pixels of land takes the nearest land's class (the vector lakes paint the real water
    # over it, so a pond too small for a level's lakes never shows the hexes through a hole; every bigger lake is drawn
    # as a vector at every level); no-data pixels only within two pixels, so the coast is covered. Farther out (big
    # lakes, the sea, the US, which the overview marks as water or no data) the image stays transparent.
    front = [i for i in range(cols, cols * (rows - 1)) if cls[i] < WATER]
    step = 0
    while front and step < WATER_FILL:
        step += 1
        nxt = []
        for i in front:
            k = cls[i]
            for j in (i - 1, i + 1, i - cols, i + cols):
                if cols <= j < cols * (rows - 1) and (cls[j] == WATER or (cls[j] == NONE and step <= NODATA_FILL)):
                    cls[j] = k
                    nxt.append(j)
        front = nxt
    z = array.array("h")
    z.frombytes(zlib.decompress(base64.b64decode(dem["z"])))
    return {
        "proj": world["projection"], "W": wdoc["width"], "H": wdoc["height"], "pal": pal,
        "crop": [c in CROP for c in palcov], "forest": [c in FOREST for c in palcov],
        "lc": {"x0": lc["x0"], "y0": lc["y0"], "dx": lc["dx"], "dy": lc["dy"], "cols": cols, "rows": rows, "cls": bytes(cls)},
        "dem": {"x0": dem["x0"], "y0": dem["y0"], "dx": dem["dx"], "dy": dem["dy"], "cols": dem["cols"],
                "rows": dem["rows"], "nodata": dem["nodata"], "z": z},
        "vintage": f"{load_interim_payload('landcover').get('vintage')}; {load_interim_payload('mrdem').get('vintage')}",
    }


def _init():
    _G.update(_load())
    _G["map"] = MapProjection(**_G["proj"])
    _G["lcc"] = LambertConformal()


def _tile(args):
    """Paint one tile; returns (key, png bytes) or (key, None) when it has no land."""
    lv, tx, ty = args
    px_km = lv["px_km"]
    mp, lcc = _G["map"], _G["lcc"]
    lc, dem, pal = _G["lc"], _G["dem"], _G["pal"]
    is_crop, is_forest = _G["crop"], _G["forest"]
    want_mask = lv.get("mask", False)
    mask = bytearray(TILE_PX * TILE_PX * 4) if want_mask else None
    x0 = tx * TILE_PX * px_km
    y0 = ty * TILE_PX * px_km
    # LCC metres at a lattice of pixel centres, interpolated in between
    n = TILE_PX // LATTICE + 1
    lat = [[None] * n for _ in range(n)]
    for j in range(n):
        for i in range(n):
            lon, la = mp.inverse(x0 + (i * LATTICE + 0.5) * px_km, y0 + (j * LATTICE + 0.5) * px_km)
            lat[j][i] = lcc(lon, la)
    cls, lcols, lrows = lc["cls"], lc["cols"], lc["rows"]
    lx0, ly0, ldx, ldy = lc["x0"], lc["y0"], lc["dx"], lc["dy"]
    z, dcols, drows, nod = dem["z"], dem["cols"], dem["rows"], dem["nodata"]
    dx0, dy0, ddx, ddy = dem["x0"], dem["y0"], dem["dx"], dem["dy"]
    step = max(1, round(px_km * 1000 / ddx))  # DEM pixels between gradient samples (about one map pixel)
    gm = 2 * step * ddx  # metres across a gradient sample
    lx, ly, lz = LIGHT
    out = bytearray(TILE_PX * TILE_PX * 4)
    any_land = False
    for py in range(TILE_PX):
        jj, fj = divmod(py, LATTICE)
        fj /= LATTICE
        if jj >= n - 1:
            jj, fj = n - 2, 1.0
        for px in range(TILE_PX):
            ii, fi = divmod(px, LATTICE)
            fi /= LATTICE
            if ii >= n - 1:
                ii, fi = n - 2, 1.0
            a, b, c, d = lat[jj][ii], lat[jj][ii + 1], lat[jj + 1][ii], lat[jj + 1][ii + 1]
            X = (a[0] * (1 - fi) + b[0] * fi) * (1 - fj) + (c[0] * (1 - fi) + d[0] * fi) * fj
            Y = (a[1] * (1 - fi) + b[1] * fi) * (1 - fj) + (c[1] * (1 - fi) + d[1] * fi) * fj
            # land cover: bilinear blend of the four nearest pixels' colours (land classes only)
            u = (X - lx0) / ldx
            v = (Y - ly0) / ldy
            c0, r0 = int(math.floor(u)), int(math.floor(v))
            if c0 < 0 or r0 < 0 or c0 + 1 >= lcols or r0 + 1 >= lrows:
                continue
            fu, fv = u - c0, v - r0
            R = G = B = wsum = wc = wf = 0.0
            for (cc, rr, wt) in ((c0, r0, (1 - fu) * (1 - fv)), (c0 + 1, r0, fu * (1 - fv)),
                                 (c0, r0 + 1, (1 - fu) * fv), (c0 + 1, r0 + 1, fu * fv)):
                k = cls[rr * lcols + cc]
                if k < WATER and wt > 0:
                    col = pal[k]
                    R += col[0] * wt
                    G += col[1] * wt
                    B += col[2] * wt
                    wsum += wt
                    if is_crop[k]:
                        wc += wt
                    elif is_forest[k]:
                        wf += wt
            if wsum < 0.25:
                continue
            R /= wsum
            G /= wsum
            B /= wsum
            # elevation: paler high ground, and hill shading
            dc = int((X - dx0) / ddx + 0.5)
            dr = int((Y - dy0) / ddy + 0.5)
            shade = 1.0
            if step <= dc < dcols - step and step <= dr < drows - step:
                h = z[dr * dcols + dc]
                if h != nod:
                    t = min(1.0, max(0.0, (h - 300) / 2800)) * 0.28
                    R += (176 - R) * t
                    G += (160 - G) * t
                    B += (128 - B) * t
                    e, wv = z[dr * dcols + dc + step], z[dr * dcols + dc - step]
                    s_, nv = z[(dr + step) * dcols + dc], z[(dr - step) * dcols + dc]
                    if nod not in (e, wv, s_, nv):
                        gx = (e - wv) / gm * Z_EXAGGERATION
                        gy = (nv - s_) / gm * Z_EXAGGERATION  # rows run south, so north minus south
                        nl = math.sqrt(gx * gx + gy * gy + 1)
                        shade = (-gx * lx - gy * ly + lz) / nl / lz
                        shade = min(1.22, max(0.55, 1 + (shade - 1) * 0.9))
            o = (py * TILE_PX + px) * 4
            out[o] = min(255, int(R * shade))
            out[o + 1] = min(255, int(G * shade))
            out[o + 2] = min(255, int(B * shade))
            out[o + 3] = 255 if wsum >= 0.5 else int(255 * (wsum - 0.25) / 0.25)
            if mask is not None:  # R: farmland share, G: forest share (of the land), A: land
                mask[o] = min(255, int(255 * wc / wsum))
                mask[o + 1] = min(255, int(255 * wf / wsum))
                mask[o + 3] = out[o + 3]
            any_land = True
    if not any_land:
        return (f"{tx}_{ty}", None, None)
    return (f"{tx}_{ty}", encode_rgba(TILE_PX, TILE_PX, out), encode_rgba(TILE_PX, TILE_PX, mask) if mask is not None else None)


def _road_bearings(tile_km: float) -> dict:
    """The dominant direction (degrees) of the rural road grid in each land tile of tile_km, from the regional roads
    (road_tiles: collectors and gravel roads, the concession and section-line roads), for turning the field texture."""
    from .city_tiles import street_bearing
    idx = json.loads((WEB_DATA / "road_tiles.json").read_text())
    u = idx["unit_km"]
    segs = {}
    for key in idx["tiles"]:
        for ln in json.loads((WEB_DATA / idx["dir"] / f"{key}.json").read_text())["lines"]:
            if ln[0] not in (1, 3):
                continue
            x, y = ln[1], ln[2]
            for k in range(3, len(ln) - 1, 2):
                nx, ny = x + ln[k], y + ln[k + 1]
                t = (int((x + nx) / 2 * u // tile_km), int((y + ny) / 2 * u // tile_km))
                segs.setdefault(t, []).append((x * u, y * u, nx * u, ny * u))
                x, y = nx, ny
    out = {}
    for t, ss in segs.items():
        b = street_bearing(ss)
        if b is not None:
            out[f"{t[0]}_{t[1]}"] = b
    return out


def build() -> None:
    base = _load()
    root = WEB_DATA / DIR
    if root.exists():
        shutil.rmtree(root)
    levels_out = []
    workers = max(1, min(8, (os.cpu_count() or 2) - 1))
    with ProcessPoolExecutor(max_workers=workers, initializer=_init) as ex:
        for lv in LEVELS:
            tile_km = TILE_PX * lv["px_km"]
            jobs = [(lv, tx, ty) for ty in range(math.ceil(base["H"] / tile_km)) for tx in range(math.ceil(base["W"] / tile_km))]
            out_dir = root / lv["id"]
            out_dir.mkdir(parents=True)
            bearings = _road_bearings(tile_km) if lv.get("mask") else {}
            index = {}
            total = 0
            for key, png, mpng in ex.map(_tile, jobs, chunksize=2):
                if png is None:
                    continue
                (out_dir / f"{key}.png").write_bytes(png)
                total += len(png)
                index[key] = [len(png), hashlib.sha256(png).hexdigest()[:10]]
                if mpng:  # the cover mask, for the browser's field and forest textures, and the fields' direction
                    (out_dir / f"{key}.m.png").write_bytes(mpng)
                    total += len(mpng)
                    index[key] += [hashlib.sha256(mpng).hexdigest()[:10], bearings.get(key, 0.0)]
            levels_out.append({"id": lv["id"], "px_km": lv["px_km"], "tile_km": tile_km, "min_rpx": lv["min_rpx"],
                               "tiles": index})
            print(f"    {lv['id']}: {len(index)} tiles of {tile_km:.0f} km ({lv['px_km']:g} km pixels), {total / 1e6:.1f} MB")
    write_web("land_tiles.json", {
        "version": 1,
        "vintage": base["vintage"],
        "sources": ["landcover", "mrdem"],
        "rule": RULE,
        "tile_px": TILE_PX,
        "dir": DIR,
        "levels": levels_out,
    })


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "land_tiles.json"
    if not path.exists():
        return [("NOTE", "land_tiles.json not built (optional; run: build land_tiles)")]
    doc = json.loads(path.read_text())
    out = []
    for lv in doc.get("levels", []):
        d = Path(web_dir) / doc.get("dir", DIR) / lv["id"]
        missing = [k for k in lv["tiles"] if not (d / f"{k}.png").exists()]
        if missing:
            out.append(("FAIL", f"land_tiles.json {lv['id']}: {len(missing)} tile files missing, e.g. {missing[:3]}"))
        sizes = [v[0] for v in lv["tiles"].values()]
        out.append(("PASS", f"land_tiles.json {lv['id']}: {len(sizes)} tiles, {sum(sizes) / 1e6:.1f} MB, largest "
                            f"{max(sizes, default=0) / 1e3:.0f} kB"))
    return out
