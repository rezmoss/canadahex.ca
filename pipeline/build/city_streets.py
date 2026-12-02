"""City streets (city_streets.json + data/cs/*.json): the real local streets under the cities, for the closest zooms.

The National Road Network's local streets inside the cities' boxes (nrn_streets), projected to map km, simplified to
SIMPLIFY_KM with end points pinned, and filed by the TILE_KM tile holding their first point. At the city zooms the
client draws them as the streets of the painted city (with the arterials of road_tiles and the highways of roads.json)
and stands the buildings on the land between them, so the blocks are the real blocks.

Tile file data/cs/<tx>_<ty>.json: {"lines": [[x0, y0, dx1, dy1, …]], "major"?: [[…]]} in integer units of UNIT_KM,
the first point absolute (map km / UNIT_KM) and the rest as deltas. Across the border (us_border, TIGER/Line) the
local streets are "lines" too and the primary and secondary roads "major" (the map's own highway layers are Canadian).
Index city_streets.json: {version, vintage, rule, tile_km, unit_km, dir, tiles: {"tx_ty": [x0, y0, x1, y1, n, hash]}}.
"""

from __future__ import annotations

import hashlib
import json
import shutil
from collections import defaultdict
from pathlib import Path

from ..core.geo import MapProjection
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web
from .infrastructure import _simplify

REQUIRES = ["_world", "nrn_streets", "us_border"]
PRODUCES = ["city_streets.json"]

TILE_KM = 10.0
UNIT_KM = 0.002
SIMPLIFY_KM = 0.004
TILE_DIR = "cs"
RULE = ("The local streets of the National Road Network inside the cities, simplified to "
        f"{SIMPLIFY_KM * 1000:.0f} m; drawn at the city zooms, where the buildings stand on the real blocks between them.")


def build() -> None:
    proj = MapProjection(**load_interim("_world")["projection"])
    p = load_interim_payload("nrn_streets")
    tiles = defaultdict(list)
    n = 0
    # the Canadian local streets, and across the border TIGER/Line's (local ones as streets, primary and secondary
    # roads as "major": the highways and avenues, drawn wider; the Canadian ones come from roads.json and road_tiles)
    lines = [(r["pts"], False) for r in p["data"]["streets"]]
    try:
        us = load_interim_payload("us_border")["data"]["roads"]
    except FileNotFoundError:
        us = []
    lines += [(r["pts"], r["cls"] < 2) for r in us]
    for f, major in lines:
        pts = _simplify([proj(f[i], f[i + 1]) for i in range(0, len(f), 2)], SIMPLIFY_KM)
        q = [(round(x / UNIT_KM), round(y / UNIT_KM)) for x, y in pts]
        q = [pt for k, pt in enumerate(q) if k == 0 or pt != q[k - 1]]
        if len(q) < 2:
            continue
        enc = [q[0][0], q[0][1]]
        for k in range(1, len(q)):
            enc += [q[k][0] - q[k - 1][0], q[k][1] - q[k - 1][1]]
        tiles[f"{int(pts[0][0] // TILE_KM)}_{int(pts[0][1] // TILE_KM)}"].append((enc, q, major))
        n += 1
    out_dir = WEB_DATA / TILE_DIR
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)
    index, total = {}, 0
    for key in sorted(tiles):
        items = tiles[key]
        xs = [x for _e, q, _m in items for x, _y in q]
        ys = [y for _e, q, _m in items for _x, y in q]
        doc = {"lines": [e for e, _q, m in items if not m]}
        major = [e for e, _q, m in items if m]
        if major:
            doc["major"] = major
        text = json.dumps(doc, separators=(",", ":"))
        (out_dir / f"{key}.json").write_text(text)
        total += len(text)
        index[key] = [round(min(xs) * UNIT_KM, 3), round(min(ys) * UNIT_KM, 3), round(max(xs) * UNIT_KM, 3),
                      round(max(ys) * UNIT_KM, 3), len(items), hashlib.sha256(text.encode()).hexdigest()[:10]]
    write_web("city_streets.json", {
        "version": 1, "vintage": p["vintage"], "sources": ["nrn_streets"], "rule": RULE,
        "tile_km": TILE_KM, "unit_km": UNIT_KM, "dir": TILE_DIR, "tiles": index,
    })
    print(f"    {n} streets in {len(index)} tiles in static/data/{TILE_DIR}/ ({total / 1e6:.1f} MB)")


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "city_streets.json"
    if not path.exists():
        return [("NOTE", "city_streets.json not built (optional; run: build city_streets)")]
    doc = json.loads(path.read_text())
    tiles = doc.get("tiles") or {}
    d = Path(web_dir) / doc.get("dir", TILE_DIR)
    missing = [k for k in tiles if not (d / f"{k}.json").exists()]
    out = []
    if missing:
        out.append(("FAIL", f"city_streets.json: {len(missing)} tile files missing, e.g. {missing[:3]}"))
    sizes = [(d / f"{k}.json").stat().st_size for k in tiles if k not in missing]
    big = max(sizes) if sizes else 0
    out.append(("PASS" if big < 1_500_000 else "WARN",
                f"city_streets.json: {len(tiles)} tiles, {sum(v[4] for v in tiles.values())} streets, "
                f"{sum(sizes) / 1e6:.1f} MB, largest tile {big / 1e3:.0f} kB"))
    return out
