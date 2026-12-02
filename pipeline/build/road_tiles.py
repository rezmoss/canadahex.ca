"""Regional roads (road_tiles.json + data/rt/*.json): the roads below the national layer, for the closer zooms.

Every NRN chain that roads.json does not draw: arterials and ramps, collectors (the Prairies' grid roads among them),
and resource, recreation and winter roads, plus municipal roads that carry a county or regional number. Local streets
are not here; they belong to the city level. Lines are simplified to SIMPLIFY_KM with end points pinned (so junctions
stay shared), then filed by the 100 km tile holding their first point; a tile's bounding box covers all of its lines,
so a line crossing a tile edge is drawn whenever any part of it is in view.

Tile file data/rt/<tx>_<ty>.json: {"lines": [[class, x0, y0, dx1, dy1, …]]}, coordinates in integer units of 10 m
(0.01 km), the first point absolute (map km × 100) and the rest as deltas from the point before. Classes: 0 arterial
(and ramps), 1 collector, 2 resource / winter road, 3 gravel road (an unpaved arterial or collector).
Index road_tiles.json: {version, vintage, rule, classes, tile_km, unit_km, tiles: {"tx_ty": [x0, y0, x1, y1, n, hash]}}
(bbox in map km, number of lines, content hash for cache-busting).
"""

from __future__ import annotations

import hashlib
import json
import shutil
from collections import Counter, defaultdict
from pathlib import Path

from ..core.geo import MapProjection
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web
from .infrastructure import _simplify, nrn_class

REQUIRES = ["_world", "nrn_roads", "infrastructure.json"]
PRODUCES = ["road_tiles.json"]

TILE_KM = 100.0
UNIT_KM = 0.01
SIMPLIFY_KM = 0.015
TILE_DIR = "rt"
CLASSES = [{"id": "arterial", "name": "Arterial road"}, {"id": "collector", "name": "Collector road"},
           {"id": "resource", "name": "Resource or winter road"}, {"id": "gravel", "name": "Gravel road"}]
RULE = ("National Road Network roads below the highways: arterials and ramps, collectors (the Prairies' grid roads "
        "among them), and resource, recreation and winter roads, plus municipal roads with a county or regional "
        f"number. Simplified to {SIMPLIFY_KM * 1000:.0f} m with junctions kept; shown when zoomed in. Local streets "
        "are left for the city level.")


def tile_class(r: dict) -> int | None:
    if nrn_class(r) is not None:
        return None  # drawn by the national layer (roads.json)
    c = r["cls"]
    if c in ("arterial", "collector", "local_route") and r.get("paved") is False:
        return 3  # gravel: most of the Prairies' grid roads
    if c in ("arterial", "ramp", "expressway", "freeway", "local_route"):
        return 0
    if c == "collector":
        return 1
    if c in ("resource", "winter"):
        return 2
    return None


def build() -> None:
    world = load_interim("_world")
    proj = MapProjection(**world["projection"])
    nrn_p = load_interim_payload("nrn_roads")
    tiles = defaultdict(list)
    counts = Counter()
    for r in nrn_p["data"]["roads"]:
        tc = tile_class(r)
        if tc is None:
            continue
        f = r["pts"]
        pts = _simplify([proj(f[i], f[i + 1]) for i in range(0, len(f), 2)], SIMPLIFY_KM)
        q = [(round(x / UNIT_KM), round(y / UNIT_KM)) for x, y in pts]
        q = [p for k, p in enumerate(q) if k == 0 or p != q[k - 1]]
        if len(q) < 2:
            continue
        enc = [tc, q[0][0], q[0][1]]
        for k in range(1, len(q)):
            enc += [q[k][0] - q[k - 1][0], q[k][1] - q[k - 1][1]]
        key = f"{int(pts[0][0] // TILE_KM)}_{int(pts[0][1] // TILE_KM)}"
        tiles[key].append((enc, q))
        counts[tc] += 1
    out_dir = WEB_DATA / TILE_DIR
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)
    index = {}
    total = 0
    for key in sorted(tiles):
        items = tiles[key]
        xs = [x for _e, q in items for x, _y in q]
        ys = [y for _e, q in items for _x, y in q]
        text = json.dumps({"lines": [e for e, _q in items]}, separators=(",", ":"))
        (out_dir / f"{key}.json").write_text(text)
        total += len(text)
        index[key] = [round(min(xs) * UNIT_KM, 2), round(min(ys) * UNIT_KM, 2), round(max(xs) * UNIT_KM, 2),
                      round(max(ys) * UNIT_KM, 2), len(items), hashlib.sha256(text.encode()).hexdigest()[:10]]
    write_web("road_tiles.json", {
        "version": 1,
        "vintage": nrn_p["vintage"],
        "sources": ["nrn_roads"],
        "rule": RULE,
        "classes": CLASSES,
        "tile_km": TILE_KM,
        "unit_km": UNIT_KM,
        "dir": TILE_DIR,
        "tiles": index,
    })
    print(f"    {len(index)} tiles in static/data/{TILE_DIR}/ ({total / 1e6:.1f} MB): "
          + ", ".join(f"{CLASSES[c]['id']} {n}" for c, n in sorted(counts.items())))


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "road_tiles.json"
    if not path.exists():
        return [("NOTE", "road_tiles.json not built (optional; run: build road_tiles)")]
    doc = json.loads(path.read_text())
    out = []
    tiles = doc.get("tiles") or {}
    missing = [k for k in tiles if not (Path(web_dir) / doc.get("dir", TILE_DIR) / f"{k}.json").exists()]
    if missing:
        out.append(("FAIL", f"road_tiles.json: {len(missing)} tile files missing, e.g. {missing[:3]}"))
    sizes = [(Path(web_dir) / doc.get("dir", TILE_DIR) / f"{k}.json").stat().st_size for k in tiles if k not in missing]
    big = max(sizes) if sizes else 0
    out.append(("PASS" if big < 2_000_000 else "WARN",
                f"road_tiles.json: {len(tiles)} tiles, {sum(v[4] for v in tiles.values())} lines, "
                f"{sum(sizes) / 1e6:.1f} MB, largest tile {big / 1e3:.0f} kB"))
    return out
