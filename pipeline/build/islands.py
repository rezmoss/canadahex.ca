"""Islands (islands.json): Canada's large islands (labelled) and notable small ones (drawn where the 25 km hexes show
only water, or marked where they fall on land), with area, population and a fact.
"""

from __future__ import annotations

from ..core.geo import MapProjection
from ..core.hexgrid import HexGrid
from ..core.store import load_interim, write_web

REQUIRES = ["_world", "islands"]
PRODUCES = ["islands.json"]
RULE = ("Islands of the Atlas of Canada's list of the largest down to about 2,000 km², labelled; and well-known small "
        "islands, drawn at their real position (small islands are too small for the 25 km hexes, so their outline is "
        "symbolic, sized by area).")


def build() -> None:
    world = load_interim("_world")
    proj, grid = MapProjection(**world["projection"]), HexGrid(**world["grid"])
    owner, water = world["owner"], world["water"]
    out = []
    for i in load_interim("islands")["islands"]:
        x, y = proj(i["lon"], i["lat"])
        c = grid.cell_at(x, y)
        if c < 0:
            continue
        on_water = owner[c] < 0 and water[c] > 0
        dx, dy, drawn = x, y, on_water and i["kind"] == "notable"  # big islands are on the map already: named, not drawn
        if not on_water and i["kind"] == "notable" and (i.get("area_km2") or 0) < 150:
            # a small island on a hex the map draws as land (a shore city's tile): drawn on the nearest water hex,
            # on the side facing its real position
            best = None
            for n in grid.neighbours(c):
                if n >= 0 and owner[n] < 0 and water[n] > 0:
                    nx, ny = grid.center(*grid.col_row(n))
                    d = (nx - x) ** 2 + (ny - y) ** 2
                    if best is None or d < best[0]:
                        best = (d, nx, ny)
            if best:
                dx, dy, drawn = x + (best[1] - x) * 0.32, y + (best[2] - y) * 0.32, True
        out.append({**{k: i.get(k) for k in ("id", "name", "name_fr", "prov", "area_km2", "area_note", "population",
                                            "population_year", "population_note", "kind", "fact", "fact_fr")},
                    "source": (i.get("sources") or [None])[0], "x": round(x, 1), "y": round(y, 1), "cell": c,
                    "on_water": on_water, "drawn": drawn, "dx": round(dx, 1), "dy": round(dy, 1)})
    write_web("islands.json", {"version": 1, "rule": RULE, "sources": ["islands"], "islands": out})
    print(f"    {len(out)} islands; {sum(o['drawn'] for o in out)} small ones drawn on water")


def check(web_dir):
    import json
    from pathlib import Path
    p = Path(web_dir) / "islands.json"
    if not p.exists():
        return [("NOTE", "islands.json not built")]
    d = json.loads(p.read_text())["islands"]
    bad = [i["id"] for i in d if not i.get("fact") or not i.get("name")]
    return [("FAIL" if bad else "PASS", f"islands.json: {len(d)} islands" + (f"; missing text: {bad}" if bad else ""))]
