"""Places (towns.json): every population centre of the 2021 Census (built-up areas of 1,000 people or more, from
Toronto down to Port Stanley), with its population, at its real position.

The 152 cities with banners are the CMAs and CAs; most towns and villages (St. Thomas, Port Stanley, Aylmer, Tofino …)
are inside one of them or in no CMA/CA at all, so without this layer they would not appear on the map. A place is not a
city: it has no yields, only its name and counts.

A place whose point falls on a hex the map draws as water (a shore town whose 25 km hex is mostly lake or sea) is
drawn inside the nearest land hex, on the side facing its real position; its real position is kept (rx, ry).
"""

from __future__ import annotations

import json
import math

from ..core.geo import MapProjection, Shape, ShapeIndex
from ..core.hexgrid import HexGrid
from ..core.paths import WEB_DATA
from ..core.store import load_interim, write_web
from .cities import area_name, ring_search, short_name

REQUIRES = ["_world", "statcan_boundaries", "statcan_popctr", "cities.json"]
PRODUCES = ["towns.json"]

ABBR = {"10": "NL", "11": "PE", "12": "NS", "13": "NB", "24": "QC", "35": "ON", "46": "MB", "47": "SK", "48": "AB",
        "59": "BC", "60": "YT", "61": "NT", "62": "NU"}
CLASS = {"2": "small", "3": "medium", "4": "large"}  # StatCan PCCLASS: 1,000–29,999 / 30,000–99,999 / 100,000+
SHORE_MAX_RINGS = 2
SHORE_INSET = 0.62  # a moved place sits at most this share of the hex radius from the land hex's centre
RULE = ("Every 2021 Census population centre (a built-up area of at least 1,000 people and 400 per km²), at a point "
        "inside its built-up area. Places on a hex the map draws as water are drawn on the nearest land hex, toward "
        "their real position. Places are not cities: the 152 cities with banners are the census metropolitan areas and "
        "agglomerations.")


def shore_point(grid: HexGrid, owner: list, cell: int, x: float, y: float) -> tuple[float, float, int] | None:
    """The nearest Canadian land hex to (x, y) within a few rings, and a point inside it toward (x, y)."""
    best = None
    for ring, c in ring_search(grid, max(cell, 0), SHORE_MAX_RINGS):
        if owner[c] < 0:
            continue
        cx, cy = grid.center(*grid.col_row(c))
        d = math.hypot(cx - x, cy - y)
        if best is None or d < best[0]:
            best = (d, c, cx, cy)
    if best is None:
        return None
    d, c, cx, cy = best
    lim = SHORE_INSET * grid.radius
    k = min(1.0, lim / d) if d > 1e-9 else 0.0
    return cx + (x - cx) * k, cy + (y - cy) * k, c


def build() -> None:
    world = load_interim("_world")
    proj, grid = MapProjection(**world["projection"]), HexGrid(**world["grid"])
    owner = world["owner"]
    bounds = load_interim("statcan_boundaries")
    counts = load_interim("statcan_popctr")["centres"]
    cities = json.loads((WEB_DATA / "cities.json").read_text())

    # CMA/CA polygons for each place's parent (Ottawa – Gatineau and a few CAs come in one part per province).
    parts: dict[str, list] = {}
    for m in bounds["metros"]:
        parts.setdefault(m["id"], []).append(m)
    ids = list(parts)
    metro_idx = ShapeIndex([Shape([[proj(lo, la) for lo, la in r] for p in parts[m] for r in p["rings"]]) for m in ids],
                           cell_km=60)
    metro_name = {m: short_name(area_name(parts[m][0]["name"])) for m in ids}
    city_ids = {c["id"] for c in cities}
    # The population centre a city's banner stands on: cities.py places each city at its main centre's vertex mean.
    banner_at = {(round(c["x"], 1), round(c["y"], 1)): c["id"] for c in cities}

    # One record per PCUID: a centre that crosses a provincial border (Ottawa – Gatineau, Lloydminster, Flin Flon,
    # Hawkesbury) comes in one part per province; the larger part places it.
    by_id: dict[str, list] = {}
    for pc in bounds["centres"]:
        by_id.setdefault(pc["id"], []).append(pc)

    out, moved, no_counts = [], [], []
    for pid, pcs in by_id.items():
        pc = max(pcs, key=lambda p: p.get("land_km2") or 0)
        cnt = counts.get(pid)
        if not cnt or cnt.get("pop") is None:
            no_counts.append(pc["name"])
            continue
        x, y = proj(pc.get("ilon", pc["lon"]), pc.get("ilat", pc["lat"]))
        cell = grid.cell_at(x, y)
        vx, vy = proj(pc["lon"], pc["lat"])
        city = next((cid for p in pcs for cid in [banner_at.get((round(proj(p["lon"], p["lat"])[0], 1),
                                                                   round(proj(p["lon"], p["lat"])[1], 1)))] if cid), None)
        k = metro_idx.locate(x, y)
        if k < 0:
            k = metro_idx.locate(vx, vy)
        cma = ids[k] if k >= 0 else None
        rec = {
            "id": pid,
            "name": pc["name"],
            "prov": [ABBR[f] for f in sorted({p["state_fips"] for p in pcs}, key=lambda f: f != pc["state_fips"])],
            "size": CLASS.get(str(pc.get("class")), "small"),
            "pop": cnt["pop"],
            "pop16": cnt.get("pop16"),
            "land_km2": cnt.get("land_km2"),
            "x": round(x, 1), "y": round(y, 1), "cell": cell,
            "cma": cma, "cma_name": metro_name.get(cma), "cma_is_city": cma in city_ids if cma else False,
            "city": city,
        }
        if cell < 0 or owner[cell] < 0:
            sp = shore_point(grid, owner, cell, x, y)
            if sp:
                rec.update({"rx": rec["x"], "ry": rec["y"], "x": round(sp[0], 1), "y": round(sp[1], 1), "cell": sp[2]})
                moved.append(pc["name"])
        out.append(rec)
    out.sort(key=lambda r: (-r["pop"], r["name"]))
    write_web("towns.json", {"version": 1, "vintage": "2021 Census of Population", "year": 2021, "rule": RULE, "sources": ["statcan_boundaries", "statcan_popctr"],
                             "towns": out})
    print(f"    {len(out)} places ({sum(1 for r in out if r['city'])} under a city banner); "
          f"{len(moved)} drawn on the nearest land hex: {', '.join(moved[:10])}{' …' if len(moved) > 10 else ''}")
    if no_counts:
        print(f"    {len(no_counts)} without 2021 counts: {', '.join(no_counts[:8])}")


def check(web_dir):
    from pathlib import Path
    p = Path(web_dir) / "towns.json"
    if not p.exists():
        return [("NOTE", "towns.json not built")]
    d = json.loads(p.read_text())["towns"]
    world = json.loads((Path(web_dir) / "world.json").read_text())
    owner = world["owner"]
    bad = [t["name"] for t in d if not t.get("pop") or t.get("x") is None or t.get("y") is None]
    wet = [t["name"] for t in d if not (0 <= t["cell"] < len(owner)) or owner[t["cell"]] < 0]
    res = [("FAIL" if bad else "PASS", f"towns.json: {len(d)} places" + (f"; missing population/position: {bad[:8]}" if bad else ""))]
    res.append(("WARN" if wet else "PASS", f"towns.json: {len(wet)} places on a water or foreign hex" + (f": {wet[:8]}" if wet else "")))
    return res
