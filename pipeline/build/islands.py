"""Islands (islands.json): Canada's large islands (labelled) and notable small ones (drawn where the 25 km hexes show
only water, or next to the shore where they fall on land), with area, population and a fact.

A small island is drawn with its real shape (the Statistics Canada outline rings around its point, islets included),
enlarged by one factor per island so it reads next to 43 km hexes: its longest side becomes about 40% of a hex width
(never shrunk, at most SCALE_MAX times). It is placed where the whole enlarged shape lies on water hexes with a
margin, as close as possible to its real position, so it never sits on the land it is offshore of.
"""

from __future__ import annotations

import math

from ..core.geo import MapProjection
from ..core.hexgrid import HexGrid
from ..core.store import load_interim, write_web

REQUIRES = ["_world", "islands", "statcan_boundaries"]
PRODUCES = ["islands.json"]
RULE = ("Islands of the Atlas of Canada's list of the largest down to about 2,000 km², labelled; and well-known small "
        "islands, drawn with their real outline (Statistics Canada), enlarged so their longest side is about 40% "
        "of a hex width (small islands are too small for the 25 km hexes) and placed on the water nearest their real position.")

DRAWN_MAX_KM2 = 150  # notable islands up to this size are drawn; bigger ones are land hexes already (named only)
TARGET_FRAC = 0.7  # an enlarged island's longest side, as a share of the hex radius (~0.4 of the hex width)
SCALE_MAX = 8.0
CLEAR_KM = 1.5  # margin between the drawn island and the land hexes
SIMPLIFY_KM = 0.08


def _area(r):
    return abs(sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(r, r[1:] + r[:1]))) / 2


def _bbox_dist(r, x, y):
    xs, ys = [p[0] for p in r], [p[1] for p in r]
    dx = max(min(xs) - x, 0, x - max(xs))
    dy = max(min(ys) - y, 0, y - max(ys))
    return math.hypot(dx, dy)


def outline(rings, x, y, area_km2, mine):
    """The outline rings (map km) of the island at (x, y): rings near its point, not much bigger than it, and nearer
    to it than to any other listed small island (`mine(ring)`; Deer Island must not take Campobello's outline)."""
    rad = 0.5 * math.sqrt(area_km2) + 2.2 if area_km2 else 4.0  # an islet farther off is another island's
    cap = 2.5 * area_km2 if area_km2 else 40.0
    return [r for r in rings if _bbox_dist(r, x, y) <= rad and _area(r) <= cap and mine(r)]


def build() -> None:
    world = load_interim("_world")
    proj, grid = MapProjection(**world["projection"]), HexGrid(**world["grid"])
    owner, water = world["owner"], world["water"]
    bounds = load_interim("statcan_boundaries")
    R = grid.radius

    def wet(px, py):
        c = grid.cell_at(px, py)
        return c >= 0 and owner[c] < 0 and water[c] > 0

    # Candidate outlines near any notable island: islets (0.2-4 km²) and the province rings (from 4 km²).
    notable = [i for i in load_interim("islands")["islands"] if i["kind"] == "notable"]
    pts = {i["id"]: proj(i["lon"], i["lat"]) for i in notable}

    def owner_of(r):
        """The listed small island whose point is nearest this ring."""
        return min(pts, key=lambda k: _bbox_dist(r, *pts[k]))

    def close_to_any(lonlat_ring):
        lo, la = lonlat_ring[0]
        return any(abs(la - i["lat"]) < 0.4 and abs(lo - i["lon"]) < 0.6 for i in notable)

    rings = [[proj(lo, la) for lo, la in it["ring"]] for it in bounds.get("islets", []) if close_to_any(it["ring"])]
    rings += [[proj(lo, la) for lo, la in r] for s in bounds["states"] for r in s["rings"]
              if len(r) < 400 and close_to_any(r)]

    out = []
    for i in load_interim("islands")["islands"]:
        x, y = proj(i["lon"], i["lat"])
        c = grid.cell_at(x, y)
        if c < 0:
            continue
        on_water = owner[c] < 0 and water[c] > 0
        area = i.get("area_km2") or 0
        drawn = i["kind"] == "notable" and (on_water or area < DRAWN_MAX_KM2)
        rec = {**{k: i.get(k) for k in ("id", "name", "name_fr", "prov", "area_km2", "area_note", "population",
                                       "population_year", "population_note", "kind", "fact", "fact_fr")},
               "source": (i.get("sources") or [None])[0], "x": round(x, 1), "y": round(y, 1), "cell": c,
               "on_water": on_water, "drawn": drawn, "dx": round(x, 1), "dy": round(y, 1)}
        if drawn:
            shape = place_shape(grid, wet, outline(rings, x, y, area, lambda r, k=i["id"]: owner_of(r) == k), x, y, R)
            if shape:
                rec.update(shape)
            elif not on_water:
                # no outline found: the old symbol, nudged onto the nearest water hex
                best = None
                for n in grid.neighbours(c):
                    if owner[n] < 0 and water[n] > 0:
                        nx, ny = grid.center(*grid.col_row(n))
                        d = (nx - x) ** 2 + (ny - y) ** 2
                        if best is None or d < best[0]:
                            best = (d, nx, ny)
                if best:
                    rec["dx"], rec["dy"] = round(x + (best[1] - x) * 0.32, 1), round(y + (best[2] - y) * 0.32, 1)
                else:
                    rec["drawn"] = False
        out.append(rec)
    write_web("islands.json", {"version": 2, "rule": RULE, "sources": ["islands", "statcan_boundaries"], "islands": out})
    shaped = [o for o in out if o.get("shape")]
    print(f"    {len(out)} islands; {sum(o['drawn'] for o in out)} small ones drawn, {len(shaped)} with their outline: "
          + ", ".join(f"{o['name']} ×{o['shape']['k']:g} moved {o['shape']['moved_km']:g} km" for o in shaped))


def place_shape(grid, wet, rings, x, y, R):
    """Outline (relative to its centroid), enlargement and position for a small island, or None without an outline."""
    if not rings:
        return None
    a_sum = cx = cy = 0.0
    for r in rings:
        a = _area(r)
        a_sum += a
        cx += a * sum(p[0] for p in r) / len(r)
        cy += a * sum(p[1] for p in r) / len(r)
    cx, cy = cx / a_sum, cy / a_sum
    rel = [[(px - cx, py - cy) for px, py in r] for r in rings]
    xs = [p[0] for r in rel for p in r]
    ys = [p[1] for r in rel for p in r]
    length = max(max(xs) - min(xs), max(ys) - min(ys), 0.5)
    k0 = min(SCALE_MAX, max(1.0, TARGET_FRAC * R / length))
    # Test points: every vertex, and a ring of points CLEAR_KM around each, must be on water hexes.
    probe = [(px, py) for r in rel for px, py in r]
    ring8 = [(CLEAR_KM * math.cos(a * math.pi / 4), CLEAR_KM * math.sin(a * math.pi / 4)) for a in range(8)]

    def fits(ax, ay, k):
        return all(wet(ax + k * px + ox, ay + k * py + oy) for px, py in probe for ox, oy in [(0, 0), *ring8])

    # Candidate anchors: the real centroid, then points on spirals around it out to about one hex, nearest first.
    cands = [(0.0, cx, cy)]
    for step in range(1, 25):
        d = step * R / 10
        for a in range(0, 360, 15):
            ax, ay = cx + d * math.cos(math.radians(a)), cy + d * math.sin(math.radians(a))
            cands.append((d, ax, ay))
    for k in (k0, max(1.0, k0 * 0.75), max(1.0, k0 * 0.5), 1.0):
        for d, ax, ay in cands:
            if fits(ax, ay, k):
                return {"dx": round(ax, 2), "dy": round(ay, 2),
                        "shape": {"rings": [[round(v, 3) for p in simplify(r, SIMPLIFY_KM) for v in p] for r in rel],
                                  "k": round(k, 2), "len_km": round(length, 2), "moved_km": round(d, 1),
                                  "real": [round(cx, 2), round(cy, 2)]}}
    return None


def simplify(r, tol):
    out = [r[0]]
    for p in r[1:]:
        if math.dist(p, out[-1]) >= tol:
            out.append(p)
    return out if len(out) >= 3 else r


def check(web_dir):
    import json
    from pathlib import Path
    p = Path(web_dir) / "islands.json"
    if not p.exists():
        return [("NOTE", "islands.json not built")]
    d = json.loads(p.read_text())["islands"]
    bad = [i["id"] for i in d if not i.get("fact") or not i.get("name")]
    res = [("FAIL" if bad else "PASS", f"islands.json: {len(d)} islands" + (f"; missing text: {bad}" if bad else ""))]
    drawn = [i for i in d if i.get("drawn")]
    shaped = [i for i in drawn if i.get("shape")]
    res.append(("PASS" if len(shaped) == len(drawn) else "NOTE",
                f"islands.json: {len(shaped)} of {len(drawn)} drawn small islands have their real outline"
                + (f" (symbol for: {[i['id'] for i in drawn if not i.get('shape')]})" if len(shaped) < len(drawn) else "")))
    return res
