"""Landmark points (landmark_points.json): each city landmark's real point in map km, so the painted landmark stands
there at the closest zooms (ext/citytiles). From the curated landmark_points source.

{version, sources, points: {city id: [x, y, landmark, "centre"?]}, centres: {city id: [x, y]}} (centres: the downtown core, where
the towers crowd); famous: [[x, y, name, sprite]], other well-known buildings drawn as their pictures. A city with a downtown tile but no curated centre takes the gazetteer's point for its name (the
CGNDB's city, town or community point, usually at the old town centre), the one nearest its downtown tile and within
a tile of its tiles; a few amalgamated cities are looked up by their core's name (ALIAS).
"""

from __future__ import annotations

import json
import math
from pathlib import Path

from ..core.geo import MapProjection
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["_world", "landmark_points", "cgndb_places", "city_tiles.json"]
PRODUCES = ["landmark_points.json"]


# amalgamated cities named for a region: the name of their old core
ALIAS = {"Cape Breton": "Sydney", "Wood Buffalo": "Fort McMurray", "Kawartha Lakes": "Lindsay", "Centre Wellington":
         "Fergus", "Essa": "Angus", "Chatham-Kent": "Chatham", "Norfolk": "Simcoe", "Quispamsis - Rothesay": "Quispamsis",
         "Keswick - Elmhurst Beach": "Keswick", "Welland - Pelham": "Welland", "Innisfil": "Alcona"}
CODE_RANK = {"CITY": 0, "TOWN": 1, "VILG": 2, "UNP": 3}
# landmarks that stand in town (a city hall, a church, a statue): without a point of their own they are drawn at the
# city's downtown centre; natural sites, bridges, dams, lighthouses and mines keep their spot on the downtown tile
IN_TOWN = {"clock_tower_hall", "cathedral_spires", "figure_statue", "obelisk", "giant_figure", "domed_legislature",
           "statue_sculpture", "water_tower", "totem_pole", "giant_animal", "giant_fish", "university_tower",
           "giant_fiddle", "swan", "needle_tower", "giant_statue", "giant_coin", "signpost", "giant_can", "haul_truck"}
LANDMARKS_JS = Path(__file__).resolve().parents[2] / "static" / "js" / "ext" / "landmarks" / "data.js"


def _gazetteer_centres(proj, have):
    ct = json.loads((WEB_DATA / "city_tiles.json").read_text())["cities"]
    by_name = {}
    for p in load_interim_payload("cgndb_places")["data"]["places"]:
        by_name.setdefault(p["name"], []).append(p)
    out = {}
    for cid, c in ct.items():
        if cid in have:
            continue
        dts = [t for t in c["tiles"] if t["t"] == "downtown"]
        if not dts:
            continue
        T = c["tile_km"]
        names = [ALIAS.get(c["name"], c["name"])] + [n.strip() for n in c["name"].split(" - ")]
        best = None
        for nm in names:
            for p in by_name.get(nm, ()):
                if p.get("code") not in CODE_RANK:
                    continue
                x, y = proj(p["lon"], p["lat"])
                if not any(abs(x - t["x"]) <= T * 1.5 and abs(y - t["y"]) <= T * 1.5 for t in c["tiles"]):
                    continue
                d = min(math.hypot(x - t["x"], y - t["y"]) for t in dts)
                rank = (CODE_RANK[p["code"]], d)
                if best is None or rank < best[0]:
                    best = (rank, x, y)
            if best:
                break
        if best:
            out[cid] = [round(best[1], 3), round(best[2], 3)]
    return out


def build() -> None:
    proj = MapProjection(**load_interim("_world")["projection"])
    data = load_interim_payload("landmark_points")["data"]
    pts = data["points"]
    centres = {}
    for cid, p in sorted(data.get("centres", {}).items()):
        x, y = proj(p["lon"], p["lat"])
        centres[cid] = [round(x, 3), round(y, 3)]
    n_cur = len(centres)
    centres.update(_gazetteer_centres(proj, centres))
    out = {}
    for cid, p in sorted(pts.items()):
        x, y = proj(p["lon"], p["lat"])
        out[cid] = [round(x, 3), round(y, 3), p["landmark"]]
    # in-town landmarks without a point: at the downtown centre (marked "centre")
    if LANDMARKS_JS.exists():
        src = LANDMARKS_JS.read_text()
        lms = json.loads(src[src.index("{"):src.rindex("}") + 1])
        for cid, lm in lms.items():
            if cid not in out and lm.get("motif") in IN_TOWN and cid in centres:
                out[cid] = [*centres[cid], lm["landmark"], "centre"]
    famous = []
    for f in data.get("famous", []):
        x, y = proj(f["lon"], f["lat"])
        famous.append([round(x, 3), round(y, 3), f["name"], f["sprite"]])
    write_web("landmark_points.json", {"version": 1, "sources": ["landmark_points"], "points": out, "centres": centres,
                                       "famous": famous})
    print(f"    {len(out)} landmark points, {len(centres)} downtown centres ({n_cur} curated, "
          f"{len(centres) - n_cur} from the gazetteer)")


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "landmark_points.json"
    if not path.exists():
        return [("NOTE", "landmark_points.json not built")]
    pts = json.loads(path.read_text())["points"]
    ct = json.loads((Path(web_dir) / "city_tiles.json").read_text())["cities"]
    off = []
    for cid, (x, y, name, *_rest) in pts.items():
        c = ct.get(cid)
        # drawn when within a tile of the city's tiles (a bridge over the water, a lookout on the edge of town)
        if c and not any(abs(x - t["x"]) <= c["tile_km"] * 1.5 and abs(y - t["y"]) <= c["tile_km"] * 1.5 for t in c["tiles"]):
            off.append(name)
    return [("PASS", f"landmark_points.json: {len(pts)} points"
             + (f"; {len(off)} more than a tile from their city (not drawn in it): {', '.join(off[:6])}" if off else ""))]
