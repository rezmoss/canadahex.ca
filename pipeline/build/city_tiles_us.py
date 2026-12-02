"""City tiles for the American side of the border cities (city_tiles_us.json), in the format of city_tiles.json, so
the painted city goes on across the river (Detroit from Windsor, Niagara Falls NY and Buffalo, Port Huron …).

From us_border: the 2020 Census urban areas near a Canadian city are the built-up ground; only the part within the
source's areas (a Canadian city's box grown by about 20 km) is laid. Squares of TILE_KM (4 km for a big urban area, 2
km for a small one) on the national grid, each with the 16 × 16 land and built masks of city_tiles (land: not the
water of geo_tiles' finest level; built: inside the urban area and on land), never over a Canadian city's built cells. No
dwelling counts: a tile's type comes from the length of its real streets (TIGER/Line) per km² of built land
(STREET_TYPES); the tile holding a city's curated downtown (DOWNTOWNS) is its downtown.

{version, rule, sources, cities: {"us<UACE>": {name, us: true, pop: 0, tile_km, centre?, tiles: [{x, y, t, land,
built, urban, street_km, mask, bmask, rot}]}}}
"""

from __future__ import annotations

import json
import math
from pathlib import Path

from ..core.geo import MapProjection, ring_contains
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["_world", "us_border", "city_tiles.json", "geo_tiles.json"]
PRODUCES = ["city_tiles_us.json"]

SAMPLES = 16
MIN_BUILT = 0.12
BIG_KM2 = 300.0
STREET_TYPES = [(24.0, "dense"), (15.0, "residential"), (0.0, "suburban")]  # km of streets per km² of built land
# downtowns (city hall or the main business street), by urban area name
DOWNTOWNS = {"Detroit, MI": (42.3314, -83.0458), "Buffalo, NY": (42.8864, -78.8784),
             "Port Huron, MI": (42.9709, -82.4249), "Bellingham, WA": (48.7519, -122.4787),
             "Sault Ste. Marie, MI": (46.4953, -84.3453)}
# second centres inside a big urban area (their own little downtowns)
CORES = {"Buffalo, NY": [(43.0896, -79.0567)]}  # Niagara Falls, New York
RULE = ("Across the border, the 2020 US Census urban areas near a Canadian city as city tiles: squares on their real "
        "built-up outline, typed by the length of their real streets (TIGER/Line) per km² (24+ dense, 15+ residential, "
        "else suburbs); the tile holding the city's downtown is its downtown. No dwelling counts.")


def _water_test():
    gidx = json.loads((WEB_DATA / "geo_tiles.json").read_text())
    levels = {lv["id"]: lv for lv in gidx["levels"]}
    gu = gidx["unit_km"]
    cache = {}

    def tile(level, tx, ty):
        key = (level, tx, ty)
        if key in cache:
            return cache[key]
        lv = levels[level]
        k = f"{tx}_{ty}"
        val = None
        if k in lv["tiles"]:
            d = json.loads((WEB_DATA / gidx["dir"] / level / f"{k}.json").read_text())
            val = {}
            for kind, rings in (("o", d.get("o", []) + d.get("of", [])), ("l", [r[1:] for r in d.get("l", [])]),
                                ("i", d.get("i", []))):
                bands = {}
                for a in rings:
                    x, y = a[0], a[1]
                    pts = [(x * gu, y * gu)]
                    for i in range(2, len(a) - 1, 2):
                        x += a[i]
                        y += a[i + 1]
                        pts.append((x * gu, y * gu))
                    for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]):
                        if y0 != y1:
                            for b in range(math.floor(min(y0, y1)), math.floor(max(y0, y1)) + 1):
                                bands.setdefault(b, []).append((x0, y0, x1, y1))
                val[kind] = bands
        cache[key] = val
        return val

    def is_water(x, y):
        tx, ty = math.floor(x / 100), math.floor(y / 100)
        t = tile("g3", tx, ty) if "g3" in levels else None
        if t is None:
            t = tile("g2", tx, ty)
        if not t:
            return False

        def within(kind):
            ins = False
            for x0, y0, x1, y1 in t[kind].get(math.floor(y), ()):
                if (y0 > y) != (y1 > y) and x < x0 + (y - y0) * (x1 - x0) / (y1 - y0):
                    ins = not ins
            return ins
        return within("o") or (within("l") and not within("i"))
    return is_water


def build() -> None:
    proj = MapProjection(**load_interim("_world")["projection"])
    data = load_interim_payload("us_border")["data"]
    is_water = _water_test()
    canada = json.loads((WEB_DATA / "city_tiles.json").read_text())["cities"]
    # the Canadian cities' built cells (their tiles' bmask), on a 1 km index: the US side never draws over them (a
    # Canadian square reaching over the river leaves the far bank free)
    ca_idx = {}
    for c in canada.values():
        T_ = c["tile_km"]
        for t in c["tiles"]:
            ca_idx.setdefault((math.floor(t["x"]), math.floor(t["y"])), [])
            for a in range(math.floor(t["x"] - T_ / 2), math.floor(t["x"] + T_ / 2) + 1):
                for b in range(math.floor(t["y"] - T_ / 2), math.floor(t["y"] + T_ / 2) + 1):
                    ca_idx.setdefault((a, b), []).append((t, T_))

    def canadian(x, y):
        for t, T_ in ca_idx.get((math.floor(x), math.floor(y)), ()):
            i = math.floor((x - (t["x"] - T_ / 2)) / T_ * SAMPLES)
            j = math.floor((y - (t["y"] - T_ / 2)) / T_ * SAMPLES)
            if 0 <= i < SAMPLES and 0 <= j < SAMPLES and (int(t["bmask"][j * 4:j * 4 + 4], 16) >> (15 - i)) & 1:
                return True
        return False
    areas = []
    for q in data["areas"]:
        pts = [proj(lon, lat) for lon in (q[0], q[2]) for lat in (q[1], q[3])]
        areas.append((min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts)))
    # streets, projected, on a 1 km grid: length per cell
    street_len = {}
    for r in data["roads"]:
        f = r["pts"]
        pts = [proj(f[i], f[i + 1]) for i in range(0, len(f), 2)]
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            k = (math.floor((x0 + x1) / 2), math.floor((y0 + y1) / 2))
            street_len[k] = street_len.get(k, 0.0) + math.hypot(x1 - x0, y1 - y0)
    out = {}
    for u in data["urban"]:
        rings = [[proj(r[i], r[i + 1]) for i in range(0, len(r), 2)] for r in u["rings"]]
        boxes = [(min(p[0] for p in r), min(p[1] for p in r), max(p[0] for p in r), max(p[1] for p in r)) for r in rings]
        area = sum(abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(r, r[1:] + r[:1]))) / 2 for r in rings)
        T = 4.0 if area >= BIG_KM2 else 2.0

        def inside(x, y):
            near = [r for r, b in zip(rings, boxes) if b[0] <= x <= b[2] and b[1] <= y <= b[3]]
            return sum(ring_contains(r, x, y) for r in near) % 2 == 1
        X0 = min(b[0] for b in boxes)
        Y0 = min(b[1] for b in boxes)
        X1 = max(b[2] for b in boxes)
        Y1 = max(b[3] for b in boxes)
        tiles = []
        for i in range(math.floor(X0 / T), math.floor(X1 / T) + 1):
            for j in range(math.floor(Y0 / T), math.floor(Y1 / T) + 1):
                cx, cy = (i + 0.5) * T, (j + 0.5) * T
                if not any(a[0] - T <= cx <= a[2] + T and a[1] - T <= cy <= a[3] + T for a in areas):
                    continue
                mask, bmask = [], []
                land = built = 0
                for sj in range(SAMPLES):
                    row = brow = 0
                    for si in range(SAMPLES):
                        x = (i + (si + 0.5) / SAMPLES) * T
                        y = (j + (sj + 0.5) / SAMPLES) * T
                        ca = canadian(x, y)
                        in_area = any(a[0] <= x <= a[2] and a[1] <= y <= a[3] for a in areas)
                        on_land = not ca and not is_water(x, y)
                        b_ = on_land and in_area and inside(x, y)
                        land += on_land
                        built += b_
                        row = (row << 1) | (1 if on_land else 0)
                        brow = (brow << 1) | (1 if b_ else 0)
                    mask.append(f"{row:04x}")
                    bmask.append(f"{brow:04x}")
                s2 = SAMPLES * SAMPLES
                if built / s2 < MIN_BUILT:
                    continue
                km = sum(street_len.get((a, b), 0.0) for a in range(math.floor(i * T), math.floor((i + 1) * T))
                         for b in range(math.floor(j * T), math.floor((j + 1) * T)))
                per = km / max(built / s2 * T * T, 0.1)
                t = next(name for lim, name in STREET_TYPES if per >= lim)
                tiles.append({"x": round(cx, 2), "y": round(cy, 2), "t": t, "land": round(land / s2, 3),
                              "built": round(built / s2, 3), "urban": round(built / s2, 3), "street_km": round(per, 1),
                              "mask": "".join(mask), "bmask": "".join(bmask), "rot": 0.0})
        if not tiles:
            continue
        city = {"name": u["name"], "us": True, "pop": 0, "tile_km": T, "tiles": tiles}
        if u["name"] in DOWNTOWNS:
            lat, lon = DOWNTOWNS[u["name"]]
            x, y = proj(lon, lat)
            city["centre"] = [round(x, 3), round(y, 3)]
            for t in tiles:
                if abs(x - t["x"]) <= T / 2 and abs(y - t["y"]) <= T / 2:
                    t["t"] = "downtown"
        for lat, lon in CORES.get(u["name"], []):
            x, y = proj(lon, lat)
            for t in tiles:
                if abs(x - t["x"]) <= T / 2 and abs(y - t["y"]) <= T / 2:
                    t["t"] = "dense"
        out[f"us{u['id']}"] = city
    write_web("city_tiles_us.json", {"version": 1, "rule": RULE, "sources": ["us_border"], "cities": out})
    print(f"    {len(out)} US cities, {sum(len(c['tiles']) for c in out.values())} tiles: "
          + ", ".join(f"{c['name']} {len(c['tiles'])}" for c in out.values()))


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "city_tiles_us.json"
    if not path.exists():
        return [("NOTE", "city_tiles_us.json not built (optional)")]
    d = json.loads(path.read_text())["cities"]
    return [("PASS" if d else "WARN", f"city_tiles_us.json: {len(d)} US border cities, "
             f"{sum(len(c['tiles']) for c in d.values())} tiles")]
