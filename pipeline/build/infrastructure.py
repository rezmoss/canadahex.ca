"""Tile improvements: the Trans-Canada and other major highways and railroads rasterised onto hex links, plus ports and
airports.

Roads come from the National Road Network (NRN, source nrn_roads), joined into chains between real junctions.
Class 0 ("Trans-Canada & freeway") is every freeway and every road named the Trans-Canada Highway (NRN's
"Expressway / Highway" class is used for ordinary two-lane highways in the Prairies, so it is not class 0); class 1
is every other provincial or territorial highway number (see nrn_roads.route_number; ramps excepted). They ship two ways: `road_lines`, the real lines
simplified to NATIONAL_SIMPLIFY_KM with junctions pinned as shared end points (what the map draws), and `roads`, hex
links for older consumers: each line sampled every SAMPLE_KM, each sample mapped to its hex, repeats dropped, corner
clips dropped, and every step between two cells made a link (gaps filled with a hex line walk). A class-1 link that
already carries a class-0 road is dropped. NRN ferry connections ship as `ferry_lines`.

Rail comes from the National Railway Network (NRWN, source nrwn_rail): operational main and connecting track, tier 0
for Class I and passenger lines, tier 1 for the rest; hex links the same way as roads, and real lines plus passenger
stations in roads.json.

Ports: the 17 Canada Port Authorities, then the other Canadian harbours in Natural Earth's 1:10m ports layer up to
PORT_MAX_SCALERANK; no tonnage (none is machine-readable, and none is invented). Airports: every airport with at least
MIN_BOARDINGS passengers enplaned in its latest published year (Statistics Canada table 23-10-0253), classed by its
share of Canada's boardings that year with fixed hub shares (large 1%, medium 0.25%, small 0.05%, as US hub classes use). A site's `cell` is the Canadian land cell at its
point, or the nearest one up to SITE_RINGS hexes away; x/y stay the true position. `cbsa` is the city whose 2021
CMA/CA boundary holds the point (else the city whose hex footprint holds the cell).
"""

from __future__ import annotations

import json
import math
from collections import Counter, defaultdict
from pathlib import Path

from ..core.geo import MapProjection, Shape, ShapeIndex
from ..core.hexgrid import HexGrid
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web
from ..core.roadnet import bridge_gaps, collapse_carriageways, node_key
from ..sources.nrn_roads import chain_segments
from .resources import Metros

REQUIRES = ["_world", "nrn_roads", "nrwn_rail", "natural_earth", "canada_ports", "statcan_airports",
            "statcan_boundaries", "cities.json", "port_tonnage", "islands.json"]
PRODUCES = ["infrastructure.json", "roads.json"]

SAMPLE_KM = 4.0
SITE_RINGS = 2
PORT_MAX_SCALERANK = 7
MIN_BOARDINGS = 10_000
HUB_SHARE = [("L", 0.01), ("M", 0.0025), ("S", 0.0005)]  # hub-class shares (the US FAA's), applied to Canada's boardings
ROAD_CLASSES = [{"id": "trans_canada", "name": "Trans-Canada & freeway"}, {"id": "major", "name": "Major highway"},
                {"id": "secondary", "name": "Secondary highway"}]
RAIL_TIERS = [{"id": "main", "name": "Main line"}, {"id": "secondary", "name": "Secondary line"}]
HUBS = {"L": "Large hub (1%+ of Canada's boardings)", "M": "Medium hub (0.25–1%)", "S": "Small hub (0.05–0.25%)",
        "N": f"Nonhub ({MIN_BOARDINGS:,}+ boardings a year)"}

BRIDGE_KM = 12.0  # how far a highway dead end may search the real network for the road that continues it

RULES = {
    "roads": "The National Road Network (NRN, GeoBase; Statistics Canada with the provinces and territories) on its "
             "real centrelines, joined into lines between real junctions and simplified to 100 m with every junction "
             "kept. Class 0: every freeway segment and every segment named the Trans-Canada Highway. Class 1: every "
             "other road on its province's main highway series; class 2: its secondary series (Québec 200–399, "
             "Ontario 500+, Alberta 500+, Saskatchewan 3-digit, Manitoba provincial roads, New Brunswick 100+, Nova "
             "Scotia 200+, PEI 5+, Newfoundland and Labrador 101+). Classes 1–2 are roads that carry a provincial "
             "or territorial highway number (a plain number such as 11, 11A or "
             "the QEW; NRN's local road ids and placeholders are not highway numbers; in Ontario, county and regional "
             "roads are left out by their jurisdiction), ramps excepted. Where a highway seems to stop (it meets "
             "another through ramps, runs through a town on unnumbered streets, or crosses a provincial border), "
             f"the real roads that continue it, found within {BRIDGE_KM:.0f} km along the network, are drawn in its "
             "class. The two carriageways of a divided highway are drawn as one road on their centreline. Hex "
             "links are the same lines sampled every 4 km and snapped to hex centres. Ferry connections come from "
             "the NRN ferry layer and are drawn as sea routes, not roads.",
    "rail": "The National Railway Network (NRWN, GeoBase; NRCan): operational main and connecting track on its real "
            "centrelines (yards, spurs and sidings left out), joined between real junctions and simplified to 100 m. "
            "Tier 0 (main line): track run by the Class I railways (CN, CPKC) or carrying passengers (VIA Rail, GO, "
            "exo and others named on the track); tier 1: other lines (short lines, tourist lines). The national "
            "file was last revised 2014–2017, so a few operators have since changed. Hex links are the same lines "
            "sampled every 4 km.",
    "ports": "The 17 Canada Port Authorities (the federal commercial ports under the Canada Marine Act), then the "
             f"other Canadian harbours in Natural Earth's 1:10m ports layer at scale rank {PORT_MAX_SCALERANK} or less. "
             "Rank orders them by Natural Earth's scale rank (its map prominence), port authorities first; it is not "
             "a tonnage rank. Tonnage is not shown: Transport Canada's per-port figures are not machine-readable.",
    "airports": f"Every airport with at least {MIN_BOARDINGS:,} passengers enplaned in its latest year published since "
                "2019 (Statistics Canada table 23-10-0253; some airports are suppressed in some years, so a few show "
                "an older year). Hub classes take shares of Canada's total boardings that year: large 1% "
                "or more, medium 0.25–1%, small 0.05–0.25%, nonhub below. Placed with OurAirports positions.",
}


# ------------------------------------------------------------------ hex helpers


def _axial(grid: HexGrid, cell: int) -> tuple[int, int]:
    col, row = grid.col_row(cell)
    return col - (row - (row & 1)) // 2, row


def _from_axial(grid: HexGrid, q: int, r: int) -> int:
    col = q + (r - (r & 1)) // 2
    if 0 <= col < grid.cols and 0 <= r < grid.rows:
        return grid.index(col, r)
    return -1


def hex_distance(grid: HexGrid, a: int, b: int) -> int:
    (q1, r1), (q2, r2) = _axial(grid, a), _axial(grid, b)
    return (abs(q1 - q2) + abs(r1 - r2) + abs((q1 + r1) - (q2 + r2))) // 2


def hex_walk(grid: HexGrid, a: int, b: int) -> list[int]:
    """Cells on the hex line from a to b, both included (cube lerp with a tiny nudge to break ties)."""
    n = hex_distance(grid, a, b)
    if n <= 1:
        return [a, b] if a != b else [a]
    (q1, r1), (q2, r2) = _axial(grid, a), _axial(grid, b)
    out = []
    for i in range(n + 1):
        t = i / n
        x = q1 + (q2 - q1) * t + 1e-6
        z = r1 + (r2 - r1) * t + 1e-6
        y = -x - z
        rx, ry, rz = round(x), round(y), round(z)
        dx, dy, dz = abs(rx - x), abs(ry - y), abs(rz - z)
        if dx > dy and dx > dz:
            rx = -ry - rz
        elif dy <= dz:
            rz = -rx - ry
        c = _from_axial(grid, rx, rz)
        if c >= 0 and (not out or out[-1] != c):
            out.append(c)
    return out


def sample_cells(grid: HexGrid, pts: list[tuple[float, float]], keep=None) -> list[list[int]]:
    """Runs of distinct consecutive cells along a projected line, sampled every SAMPLE_KM. `keep(x, y)` False
    breaks the run (the sample is dropped)."""
    runs, run = [], []

    def add(x, y):
        nonlocal run
        if keep is not None and not keep(x, y):
            if len(run) > 1:
                runs.append(run)
            run = []
            return
        c = grid.cell_at(x, y)
        if c < 0:
            return
        if not run or run[-1] != c:
            run.append(c)

    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        steps = max(1, math.ceil(math.hypot(x1 - x0, y1 - y0) / SAMPLE_KM))
        for i in range(steps):
            t = i / steps
            add(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)
    if pts:
        add(*pts[-1])
    if len(run) > 1:
        runs.append(run)
    return runs


def straighten(grid: HexGrid, run: list[int]) -> list[int]:
    """Drop detour cells: where the cells before and after a cell are neighbours themselves, the line only clipped
    that cell's corner."""
    out = []
    for c in run:
        while len(out) >= 2 and c in grid.neighbours(out[-2]):
            out.pop()
        if not out or out[-1] != c:
            out.append(c)
    return out


def links_of(grid: HexGrid, run: list[int]) -> list[tuple[int, int]]:
    out = []
    run = straighten(grid, [c for path in ([run[0]], *(hex_walk(grid, a, b)[1:] for a, b in zip(run, run[1:])))
                            for c in path])
    for a, b in zip(run, run[1:]):
        path = hex_walk(grid, a, b)
        for u, v in zip(path, path[1:]):
            if u != v:
                out.append((u, v) if u < v else (v, u))
    return out


# ------------------------------------------------------------------ roads and rail


def _route_key(name: str) -> tuple:
    digits = "".join(ch for ch in name if ch.isdigit())
    return (len(digits) or 9, int(digits) if digits else 999, name)


TCH_NAMES = ("trans-canada", "transcanadienne", "trans canada")
NATIONAL_SIMPLIFY_KM = 0.1


# Highest route number of each province's main highway series; numbers above are its secondary series
# (Québec routes régionales 200–399; Ontario secondary 500–699 and tertiary 7000s; Alberta secondary 500–986;
# Saskatchewan 3-digit minor and northern highways; Manitoba provincial roads 200+; New Brunswick collector 100s and
# local 200+; Nova Scotia trunk 1–99 and 100-series vs collector 200–399; PEI's four main highways; Newfoundland and
# Labrador 1–100). British Columbia, Yukon and Northwest Territories number only their main highways.
MAJOR_MAX_ROUTE = {"QC": 199, "ON": 449, "AB": 216, "SK": 99, "MB": 199, "NB": 99, "NS": 199, "PE": 4, "NL": 100,
                   "BC": 9999, "YT": 9999, "NT": 9999, "NU": 9999}


def _route_int(route: str) -> int | None:
    digits = "".join(ch for ch in route if ch.isdigit())
    return int(digits) if digits else None


def nrn_class(r: dict) -> int | None:
    """National road class of an NRN chain: 0 Trans-Canada & freeway, 1 major highway (the province's main
    series), 2 secondary highway (its secondary series), None (regional roads)."""
    nm = (r.get("name") or "").lower()
    if r["cls"] == "ramp":
        return None
    if r["cls"] == "freeway" or any(t in nm for t in TCH_NAMES):
        return 0
    route = r.get("route")
    if route and r.get("juris") != "municipal":
        n = _route_int(route)
        if route == "QEW" or n is None or n <= MAJOR_MAX_ROUTE.get(r["prov"], 9999):
            return 1
        return 2
    return None


def nrn_name(r: dict) -> str | None:
    """'A-20' for Québec autoroutes, 'Hwy 401' for other numbered routes, else the road's own name (Gardiner Expy)."""
    route = r.get("route")
    if route:
        return f"A-{route}" if r["prov"] == "QC" and r["cls"] == "freeway" else f"Hwy {route}"
    return r.get("name")


def national_roads(nrn: dict) -> list[tuple[int, str | None, list[tuple[float, float]], bool]]:
    """NRN chains → (class, display name, [(lon, lat)…], may be one carriageway) for the national layer, re-joined on the national
    attributes only (a highway whose lanes or paving change stays one line), junctions kept as shared end points."""
    full, keep, cls_of = [], [], []
    for r in nrn["roads"]:
        f = r["pts"]
        full.append([(f[i], f[i + 1]) for i in range(0, len(f), 2)])
        c = nrn_class(r)
        keep.append(c is not None)
        cls_of.append(c)
    added, lines, snaps = bridge_gaps(full, keep, radius_km=BRIDGE_KM)
    segs = []
    for i, k in enumerate(keep):
        if k:
            r = nrn["roads"][i]
            segs.append(((cls_of[i], nrn_name(r), r.get("oneway") is not False), lines[i]))
    # the class of the highway at each subset node (the lowest, where several meet)
    node_cls = {}
    for i, k in enumerate(keep):
        if k:
            for p in (lines[i][0], lines[i][-1]):
                q = node_key(p)
                node_cls[q] = min(node_cls.get(q, 9), cls_of[i])
    for i, start in added.items():
        # a real road joining two highway pieces (a ramp, a town street a highway runs on, a border join): drawn in
        # the class of the highway it continues, under its own number or name when it has one
        r = nrn["roads"][i] if i < len(full) else None
        c = node_cls.get(start, 1) if start is not None else min(node_cls.get(node_key(lines[i][0]), 9),
                                                                 node_cls.get(node_key(lines[i][-1]), 9))
        segs.append(((c if c < 9 else 1, nrn_name(r) if r else None, bool(r) and r.get("oneway") is not False),
                     lines[i]))
    print(f"    national roads: {sum(keep)} highway chains + {len(added)} joining roads ({snaps} end-point snaps)")
    return [(cls, nm, pts, ow) for (cls, nm, ow), pts in chain_segments(segs)]


def build_roads(grid, proj, owner, items):
    cls_of = defaultdict(lambda: 9)
    names = defaultdict(Counter)
    for cls, name, line, _oneway in items:
        pts = [proj(lon, lat) for lon, lat in line]
        for run in sample_cells(grid, pts):
            for a, b in links_of(grid, run):
                if owner[a] < 0 and owner[b] < 0:
                    continue
                if owner[a] == -2 or owner[b] == -2:
                    continue  # into the United States
                if cls < cls_of[(a, b)]:
                    cls_of[(a, b)] = cls
                    names[(a, b)].clear()
                if cls == cls_of[(a, b)] and name:
                    names[(a, b)][name] += 1
    roads = []
    for (a, b), cls in sorted(cls_of.items()):
        nm = min(names[(a, b)], key=_route_key) if names[(a, b)] else None
        roads.append([a, b, cls, nm])
    return roads


def _simplify(pts, tol):
    """Douglas–Peucker on [(x, y), ...] (km)."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        L = math.hypot(dx, dy) or 1e-9
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            d = abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L
            if d > best:
                best, bi = d, i
        if best > tol:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]


def build_road_lines(grid, proj, items, cities):
    """The roads as real lines (NRN centrelines, simplified to NATIONAL_SIMPLIFY_KM with junctions pinned), plus a
    short spur from each city's real position on a road to its tile at the hex centre, so every road visibly reaches
    the city. NRN covers Canada only, so nothing needs clipping at the border."""
    proj_lines = [{"key": (cls, nm), "oneway": ow, "pts": [proj(lon, lat) for lon, lat in line]}
                  for cls, nm, line, ow in items]
    proj_lines, n_moved = collapse_carriageways(proj_lines)
    print(f"    divided highways: {n_moved} carriageways moved onto their pair's centreline")
    lines = []
    for ln in proj_lines:
        cls, nm = ln["key"]
        flat = [round(v, 2) for p in _simplify(ln["pts"], NATIONAL_SIMPLIFY_KM) for v in p]
        if len(flat) > 4 or (len(flat) == 4 and flat[:2] != flat[2:]):
            lines.append([cls, nm, flat])
    boxes = []
    for _cls, _nm, flat in lines:
        xs, ys = flat[0::2], flat[1::2]
        boxes.append((min(xs), min(ys), max(xs), max(ys)))
    roads_only = len(lines)
    spurs = 0
    for c in cities:
        if c.get("cell") is None:
            continue
        tx, ty = grid.center(*grid.col_row(c["cell"]))
        best = None  # (distance, line index, segment index, x, y): the nearest point ON a road, not just a vertex
        for li in range(roads_only):
            x0, y0, x1, y1 = boxes[li]
            if c["x"] < x0 - 20 or c["x"] > x1 + 20 or c["y"] < y0 - 20 or c["y"] > y1 + 20:
                continue
            flat = lines[li][2]
            for i in range(0, len(flat) - 2, 2):
                ax, ay, bx, by = flat[i], flat[i + 1], flat[i + 2], flat[i + 3]
                dx, dy = bx - ax, by - ay
                L2 = dx * dx + dy * dy or 1e-9
                t = max(0.0, min(1.0, ((c["x"] - ax) * dx + (c["y"] - ay) * dy) / L2))
                px, py = ax + t * dx, ay + t * dy
                d = math.hypot(px - c["x"], py - c["y"])
                if best is None or d < best[0]:
                    best = (d, li, i, round(px, 2), round(py, 2))
        if not best or best[0] >= 20:
            continue
        _d, li, i, px, py = best
        if math.hypot(px - tx, py - ty) <= 1.5:
            continue
        flat = lines[li][2]
        if (px, py) not in ((flat[i], flat[i + 1]), (flat[i + 2], flat[i + 3])):
            flat[i + 2:i + 2] = [px, py]  # split the road at the attachment, so the spur joins it there
        lines.append([1, None, [px, py, round(tx, 2), round(ty, 2)]])
        spurs += 1
    return lines, spurs


def build_rail(grid, proj, owner, tracks):
    """NRWN main and connecting track → hex links by tier (the lowest tier wins where two lines share a link)."""
    tier_of = {}
    for t in tracks:
        f = t["pts"]
        pts = [proj(f[i], f[i + 1]) for i in range(0, len(f), 2)]
        for run in sample_cells(grid, pts):
            for a, b in links_of(grid, run):
                if owner[a] == -2 or owner[b] == -2 or (owner[a] < 0 and owner[b] < 0):
                    continue
                tier_of[(a, b)] = min(t["tier"], tier_of.get((a, b), 9))
    return [[a, b, t] for (a, b), t in sorted(tier_of.items())]


def build_rail_lines(proj, tracks):
    """NRWN track as real lines, re-joined on tier alone so a line keeps going where only its operator or
    subdivision changes; junctions stay shared end points."""
    segs = []
    for t in tracks:
        f = t["pts"]
        segs.append(((t["tier"],), [(f[i], f[i + 1]) for i in range(0, len(f), 2)]))
    # double track (two main tracks side by side) moves onto its centreline like a divided highway
    lines = [{"key": (tier,), "oneway": True, "pts": [proj(lon, lat) for lon, lat in line]}
             for (tier,), line in chain_segments(segs)]
    lines, n_moved = collapse_carriageways(lines, max_sep=0.08)
    print(f"    rail: {n_moved} parallel tracks moved onto their pair's centreline")
    out = []
    for ln in lines:
        flat = [round(v, 2) for p in _simplify(ln["pts"], NATIONAL_SIMPLIFY_KM) for v in p]
        if len(flat) > 4 or (len(flat) == 4 and flat[:2] != flat[2:]):
            out.append([ln["key"][0], None, flat])
    return out


# ------------------------------------------------------------------ sites


class Locator:
    def __init__(self, world, grid, proj, foreign_idx):
        self.grid, self.proj, self.foreign = grid, proj, foreign_idx
        self.owner, self.county, self.geoids = world["owner"], world["county"], world["counties"]
        states = json.loads((WEB_DATA / "world.json").read_text())["states"]
        self.abbrs = [s["abbr"] for s in states]
        self.metros = Metros(proj)

    def land_cell(self, x, y, rings=SITE_RINGS) -> int:
        grid, owner = self.grid, self.owner
        cell = grid.cell_at(x, y)
        if cell < 0:
            return -1
        if owner[cell] >= 0:
            return cell
        seen, frontier = {cell}, [cell]
        for _ in range(rings):
            ring = [n for c in frontier for n in grid.neighbours(c) if n not in seen]
            ring = list(dict.fromkeys(ring))
            seen.update(ring)
            land = [n for n in ring if owner[n] >= 0]
            if land:
                return min(land, key=lambda n: math.dist(grid.center(*grid.col_row(n)), (x, y)))
            frontier = ring
        return -1

    def nearest_shore(self, x, y, rings=SITE_RINGS) -> int:
        """Owner of the land (Canadian >= 0, foreign -2) nearest to a point on the water, -1 if none in reach."""
        grid, owner = self.grid, self.owner
        cell = grid.cell_at(x, y)
        if cell < 0:
            return -1
        if owner[cell] != -1:
            return owner[cell]
        seen, frontier = {cell}, [cell]
        for _ in range(rings):
            ring = list(dict.fromkeys(n for c in frontier for n in grid.neighbours(c) if n not in seen))
            seen.update(ring)
            land = [n for n in ring if owner[n] != -1]
            if land:
                return owner[min(land, key=lambda n: math.dist(grid.center(*grid.col_row(n)), (x, y)))]
            frontier = ring
        return -1

    def place(self, lon, lat, *, canada_only=False) -> dict | None:
        """Site position; `canada_only` also rejects a point inside the United States or Greenland (Natural Earth
        harbours carry no country)."""
        if lon is None or lat is None:
            return None
        x, y = self.proj(lon, lat)
        if canada_only and (self.foreign.locate(x, y) >= 0 or self.nearest_shore(x, y) == -2):
            return None
        cell = self.land_cell(x, y)
        if cell < 0:
            return None
        ci = self.county[cell]
        geoid = self.geoids[ci] if ci >= 0 else None
        return {"x": round(x, 1), "y": round(y, 1), "cell": cell, "county": geoid,
                "cbsa": self.metros(x, y, cell), "state": self.abbrs[self.owner[cell]]}


def build_ports(loc: Locator, data: dict) -> list[dict]:
    rows = []
    for p in data["ports"]:
        if not p["authority"] and (p["scalerank"] is None or p["scalerank"] > PORT_MAX_SCALERANK):
            continue
        at = loc.place(p["lon"], p["lat"], canada_only=not p["authority"])
        if at is None:
            continue
        if p["prov"] and p["prov"] in loc.abbrs:
            at["state"] = p["prov"]
        rows.append((p, at))
    # Port authorities first; within each group by Natural Earth scale rank, then name.
    rows.sort(key=lambda r: (not r[0]["authority"], r[0]["scalerank"] if r[0]["scalerank"] is not None else 99,
                             r[0]["name"]))
    try:  # each port authority's own latest annual cargo figure (curated, with links)
        tonnage = {t["id"]: t for t in load_interim("port_tonnage")["ports"] if t.get("tonnes")}
    except FileNotFoundError:
        tonnage = {}
    out, taken = [], set()
    for p, at in rows:
        if not p["authority"] and at["cell"] in taken:
            continue  # another harbour already sits in this hex
        taken.add(at["cell"])
        t = tonnage.get(p["id"]) if p["authority"] else None
        out.append({"id": p["id"], "name": p["name"], "type": p["type"], "rank": len(out) + 1,
                    "authority": p["authority"], "tons": t["tonnes"] if t else None, "domestic": None, "foreign": None,
                    "imports": None, "exports": None, "year": t["year"] if t else None,
                    "tons_source": t["source"] if t else None, **at})
    return out


def hub_class(boardings: float, national: float | None) -> str | None:
    if not national:
        return None
    share = boardings / national
    return next((k for k, s in HUB_SHARE if share >= s), "N")


def build_airports(loc: Locator, data: dict) -> list[dict]:
    out = []
    for a in data["airports"]:
        if a["enplanements"] < MIN_BOARDINGS:
            continue
        at = loc.place(a["lon"], a["lat"])
        if at is None:
            continue
        if a["prov"] in loc.abbrs:
            at["state"] = a["prov"]
        out.append({"id": a["id"], "name": a["name"], "city": a["city"],
                    "hub": hub_class(a["enplanements"], a["national"]),
                    "enplanements": _int(a["enplanements"]), "enplanements_prev": _int(a["enplanements_prev"]),
                    "cargo_lbs": None, "year": a["year"], **at})
    out.sort(key=lambda a: -(a["enplanements"] or 0))
    return out


def put_on_islands(grid: HexGrid, sites: list[dict]) -> list[str]:
    """A port or airport on a small island that the map draws enlarged in the water (islands.json shape: Billy Bishop
    on the Toronto Islands) is drawn on that drawn island: island = its id, ix, iy = the same point of the drawn shape,
    icell = the hex under it. x, y and cell stay the real ones."""
    from ..core.geo import ring_contains

    path = WEB_DATA / "islands.json"
    if not path.exists():
        return []
    moved = []
    for isl in json.loads(path.read_text())["islands"]:
        sh = isl.get("shape")
        if not isl.get("drawn") or not sh:
            continue
        cx, cy = sh["real"]
        rings = [[(cx + f[k], cy + f[k + 1]) for k in range(0, len(f) - 1, 2)] for f in sh["rings"]]
        for site in sites:
            x, y = site.get("x"), site.get("y")
            if x is None or "island" in site:
                continue
            # on the island, or within ISLAND_SNAP_KM of its shore (the outlines are generalised); ports are on the
            # mainland harbour unless they are inside the outline itself
            inside = any(ring_contains(r, x, y) for r in rings) or "hub" in site and any(
                min(math.hypot(px - x, py - y) for px, py in r) <= ISLAND_SNAP_KM for r in rings)
            if not inside:
                continue
            ix, iy = isl["dx"] + sh["k"] * (x - cx), isl["dy"] + sh["k"] * (y - cy)
            site.update({"island": isl["id"], "island_name": isl["name"], "ix": round(ix, 2), "iy": round(iy, 2),
                         "icell": grid.cell_at(ix, iy)})
            moved.append(f"{site.get('name')} → {isl['name']}")
    return moved


ISLAND_SNAP_KM = 0.3


def _int(v):
    return None if v is None else int(round(v))


# ------------------------------------------------------------------ build


def build() -> None:
    world = load_interim("_world")
    grid, proj, owner = HexGrid(**world["grid"]), MapProjection(**world["projection"]), world["owner"]
    foreign = load_interim("natural_earth")["countries"]
    foreign_idx = ShapeIndex([Shape([[proj(lon, lat) for lon, lat in r] for r in c["rings"]]) for c in foreign],
                             cell_km=100)
    nrn_p = load_interim_payload("nrn_roads")
    nrn = nrn_p["data"]
    items = national_roads(nrn)
    roads = build_roads(grid, proj, owner, items)
    cities_doc = json.loads((WEB_DATA / "cities.json").read_text())
    road_lines, spurs = build_road_lines(grid, proj, items, cities_doc)
    ferry_lines = []
    for f in nrn["ferries"]:
        p = f["pts"]
        pts = [proj(p[i], p[i + 1]) for i in range(0, len(p), 2)]
        flat = [round(v, 2) for q in _simplify(pts, NATIONAL_SIMPLIFY_KM) for v in q]
        if len(flat) >= 4:
            ferry_lines.append([f.get("name") or (f"Hwy {f['route']}" if f.get("route") else None), flat])
    nrwn_p = load_interim_payload("nrwn_rail")
    tracks = nrwn_p["data"]["tracks"]
    rail = build_rail(grid, proj, owner, tracks)
    rail_lines = build_rail_lines(proj, tracks)
    stations = []
    for st in nrwn_p["data"]["stations"]:
        x, y = proj(st["lon"], st["lat"])
        stations.append({"name": st["name"], "x": round(x, 2), "y": round(y, 2), "services": st["services"]})

    loc = Locator(world, grid, proj, foreign_idx)
    ports_p = load_interim_payload("canada_ports")
    air_p = load_interim_payload("statcan_airports")
    ports = build_ports(loc, ports_p["data"])
    airports = build_airports(loc, air_p["data"])
    on_isl = put_on_islands(grid, ports + airports)

    doc = {
        "version": 1,
        "vintage": {"roads": nrn_p["vintage"], "rail": nrwn_p["vintage"], "ports": ports_p["vintage"],
                    "airports": air_p["vintage"]},
        "sources": ["nrn_roads", "nrwn_rail", "canada_ports", "statcan_airports"],
        "rules": RULES,
        "road_classes": ROAD_CLASSES,
        "rail_tiers": RAIL_TIERS,
        "hubs": HUBS,
        "roads": roads,
        "rail": rail,
        "ports": ports,
        "airports": airports,
    }
    write_web("infrastructure.json", doc)
    # The real lines are too big for the eager file: they load right after the first frame (the map draws the hex
    # links until then).
    write_web("roads.json", {
        "version": 1,
        "vintage": nrn_p["vintage"],
        "vintage_rail": nrwn_p["vintage"],
        "sources": ["nrn_roads", "nrwn_rail"],
        "rule": RULES["roads"],
        "rule_rail": RULES["rail"],
        "road_classes": ROAD_CLASSES,
        "rail_tiers": RAIL_TIERS,
        # lines: [… , flat] with flat encoded (LINE_UNIT_KM integers, first point absolute, then deltas); the app's
        # loadData decodes them back to map km
        "line_encoding": "delta",
        "unit_km": LINE_UNIT_KM,
        "road_lines": [ln[:-1] + [encode_flat(ln[-1])] for ln in road_lines],
        "ferry_lines": [ln[:-1] + [encode_flat(ln[-1])] for ln in ferry_lines],
        "rail_lines": [ln[:-1] + [encode_flat(ln[-1])] for ln in rail_lines],
        "stations": stations,
    })
    print(f"    roads.json: {len(road_lines)} lines ({spurs} city spurs), {len(ferry_lines)} ferry lines, "
          f"{len(rail_lines)} rail lines, {len(stations)} passenger stations")
    if on_isl:
        print(f"    drawn on their island: {', '.join(on_isl)}")
    road_cells = {c for a, b, *_ in roads for c in (a, b) if owner[c] >= 0}
    rail_cells = {c for a, b, _ in rail for c in (a, b) if owner[c] >= 0}
    land = sum(1 for o in owner if o >= 0)
    n0 = sum(1 for r in roads if r[2] == 0)
    hubs = Counter(a["hub"] for a in airports)
    print(f"    roads: {n0} Trans-Canada/freeway + {len(roads) - n0} major links on {len(road_cells)} of {land} land "
          f"hexes; rail: {len(rail)} links on {len(rail_cells)} hexes; {len(ports)} ports "
          f"({sum(p['authority'] for p in ports)} port authorities), {len(airports)} airports {dict(hubs)}")


# ------------------------------------------------------------------ check


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "infrastructure.json"
    if not path.exists():
        return [("NOTE", "infrastructure.json not built (optional; run: build infrastructure)")]
    out = []
    doc = json.loads(path.read_text())
    for k in ("version", "vintage", "sources", "road_classes", "roads", "rail", "ports", "airports"):
        if k not in doc:
            out.append(("FAIL", f"infrastructure.json lacks '{k}'"))
    if any(lv == "FAIL" for lv, _ in out):
        return out
    if doc["version"] != 1:
        out.append(("FAIL", f"infrastructure.json version {doc['version']!r} (expected 1)"))
    wpath = Path(web_dir) / "world.json"
    world = json.loads(wpath.read_text()) if wpath.exists() else None
    if not world or "grid" not in world:
        return out + [("NOTE", "infrastructure.json: world.json unavailable, cell checks skipped")]
    g = world["grid"]
    grid = HexGrid(g["radius"], g["cols"], g["rows"])
    owner = world.get("owner") or []
    n = grid.size
    county_ids = {c["geoid"] for c in world.get("counties", [])}
    abbrs = {s.get("abbr") for s in world.get("states", [])}
    cpath = Path(web_dir) / "cities.json"
    city_ids = {c["id"] for c in json.loads(cpath.read_text())} if cpath.exists() else None
    spath = Path(web_dir) / "sources.json"
    if spath.exists():
        src = json.loads(spath.read_text())
        ids = {s["id"] for s in (src.get("sources", src) if isinstance(src, dict) else src) if isinstance(s, dict)}
        miss = [s for s in doc["sources"] if s not in ids]
        if ids and miss:
            out.append(("WARN", f"infrastructure.json cites sources missing from sources.json: {miss}"))

    def bad_link(link, ncls):
        if not isinstance(link, list) or len(link) < 3:
            return "shape"
        a, b, c = link[:3]
        if not all(isinstance(v, int) for v in (a, b, c)):
            return "types"
        if not (0 <= a < b < n):
            return "order/range"
        if b not in grid.neighbours(a):
            return "not neighbours"
        if len(owner) == n and owner[a] < 0 and owner[b] < 0:
            return "no Canadian land end"
        if len(owner) == n and (owner[a] == -2 or owner[b] == -2):
            return "foreign land end"
        if not 0 <= c < ncls:
            return "class"
        return None

    for key, ncls in (("roads", len(doc["road_classes"])), ("rail", len(doc.get("rail_tiers") or [0, 1]))):
        links = doc[key]
        bad = [(l, why) for l in links if (why := bad_link(l, ncls))]
        pairs = [tuple(l[:2]) for l in links if isinstance(l, list)]
        dup = len(pairs) - len(set(pairs))
        if bad or dup:
            out.append(("FAIL", f"infrastructure.json {key}: {len(bad)} bad links (e.g. {bad[:2]}), {dup} duplicates"))
        else:
            cells = {c for l in links for c in l[:2]}
            out.append(("PASS", f"infrastructure.json {key}: {len(links)} neighbour links on {len(cells)} hexes"))
    if any(not (r[3] is None or isinstance(r[3], str)) for r in doc["roads"] if len(r) > 3):
        out.append(("FAIL", "infrastructure.json roads: route name must be a string or null"))

    def check_sites(key, num_keys):
        probs = []
        for s in doc[key]:
            c = s.get("cell")
            if not isinstance(c, int) or not 0 <= c < n or (len(owner) == n and owner[c] < 0):
                probs.append(f"{s.get('id')}: cell {c!r} is not Canadian land")
                continue
            if any(s.get(k) is not None and not isinstance(s.get(k), (int, float)) for k in num_keys):
                probs.append(f"{s.get('id')}: non-numeric value")
            if any(s.get(k) == 0 for k in ("tons", "enplanements")):
                probs.append(f"{s.get('id')}: a 0 where unknown should be null")
            cx, cy = grid.center(*grid.col_row(c))
            if not all(isinstance(s.get(k), (int, float)) for k in ("x", "y")) or \
                    math.dist((cx, cy), (s["x"], s["y"])) > (SITE_RINGS + 1) * g["radius"] * 2:
                probs.append(f"{s.get('id')}: x/y far from its cell")
            if s.get("county") is not None and county_ids and s["county"] not in county_ids:
                probs.append(f"{s.get('id')}: unknown county {s['county']}")
            if s.get("cbsa") is not None and city_ids is not None and s["cbsa"] not in city_ids:
                probs.append(f"{s.get('id')}: unknown city {s['cbsa']}")
            if abbrs and s.get("state") not in abbrs:
                probs.append(f"{s.get('id')}: unknown province {s.get('state')!r}")
        ids = [s.get("id") for s in doc[key]]
        if len(ids) != len(set(ids)):
            probs.append("duplicate ids")
        return probs

    for key, nums in (("ports", ("tons", "domestic", "foreign", "imports", "exports", "rank")),
                      ("airports", ("enplanements", "enplanements_prev", "cargo_lbs"))):
        probs = check_sites(key, nums)
        if probs:
            out.append(("FAIL", f"infrastructure.json {key}: {len(probs)} problems, e.g. {probs[:3]}"))
        else:
            metro = sum(1 for s in doc[key] if s.get("cbsa"))
            out.append(("PASS", f"infrastructure.json {key}: {len(doc[key])} sites, {metro} in a mapped city"))
    ranks = [p.get("rank") for p in doc["ports"]]
    if ranks != list(range(1, len(ranks) + 1)):
        out.append(("FAIL", "infrastructure.json ports: rank must run 1..n in list order"))
    tons = sum(1 for p in doc["ports"] if p.get("tons") is not None)
    out.append(("NOTE", f"infrastructure.json ports: {sum(1 for p in doc['ports'] if p.get('authority'))} Canada Port "
                        f"Authorities; {tons} with tonnage (from each port's own results; curated)"))
    hubs = Counter(a.get("hub") for a in doc["airports"])
    years = Counter(a.get("year") for a in doc["airports"])
    out.append(("NOTE", "infrastructure.json airports by hub: " + ", ".join(f"{k or 'none'} {v}" for k, v in
                                                                         sorted(hubs.items(), key=lambda kv: str(kv[0])))
                + "; by year: " + ", ".join(f"{k} {v}" for k, v in sorted(years.items()))))
    size = path.stat().st_size
    if size > 300_000:
        out.append(("WARN", f"infrastructure.json is {size / 1e3:.0f} kB (eager files should stay under ~300 kB)"))
    return out + check_roads(web_dir)


def road_components(lines: list, ferries: list, ferry_reach_km: float = 10.0):
    """Union-find over road vertices (lines join where they share a point); ferries join their pieces to each other
    and each ferry end to the nearest road vertex within `ferry_reach_km`. Returns (find, vertices, nearest)."""
    parent = {}

    def find(a):
        while parent.setdefault(a, a) != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def add(flat):
        first = (flat[0], flat[1])
        for i in range(2, len(flat), 2):
            parent[find((flat[i], flat[i + 1]))] = find(first)

    for _c, _n, flat in lines:
        add(flat)
    verts = list(parent)
    cell = 5.0
    grid = defaultdict(list)
    for p in verts:
        grid[(int(p[0] // cell), int(p[1] // cell))].append(p)

    def nearest(x, y, r):
        best, k = None, int(r // cell) + 1
        gx, gy = int(x // cell), int(y // cell)
        for dx in range(-k, k + 1):
            for dy in range(-k, k + 1):
                for p in grid[(gx + dx, gy + dy)]:
                    d = math.hypot(p[0] - x, p[1] - y)
                    if d <= r and (best is None or d < best[0]):
                        best = (d, p)
        return best

    for _n, flat in ferries:
        add(flat)
    for _n, flat in ferries:
        for ex, ey in ((flat[0], flat[1]), (flat[-2], flat[-1])):
            hit = nearest(ex, ey, ferry_reach_km)
            if hit:
                parent[find((ex, ey))] = find(hit[1])
    return find, verts, nearest


LINE_UNIT_KM = 0.01  # roads.json lines: integer 10 m units, the first point absolute, then deltas
LINE_FIELDS = ("road_lines", "ferry_lines", "rail_lines")


def encode_flat(f: list) -> list[int]:
    """[x0, y0, x1, y1 …] map km → [x0, y0, dx1, dy1 …] integers of LINE_UNIT_KM (smaller once compressed)."""
    q = [round(v / LINE_UNIT_KM) for v in f]
    return q[:2] + [q[i] - q[i - 2] for i in range(2, len(q))]


def decode_flat(e: list) -> list[float]:
    out, x, y = [], 0, 0
    for i in range(0, len(e) - 1, 2):
        x, y = (e[0], e[1]) if i == 0 else (x + e[i], y + e[i + 1])
        out += [round(x * LINE_UNIT_KM, 2), round(y * LINE_UNIT_KM, 2)]
    return out


def decode_roads(doc: dict) -> dict:
    """roads.json with its encoded lines (line_encoding "delta") turned back into flat km lists, in place."""
    if doc.get("line_encoding") == "delta":
        for k in LINE_FIELDS:
            doc[k] = [ln[:-1] + [decode_flat(ln[-1])] for ln in doc.get(k) or []]
        doc["line_encoding"] = None
    return doc


def check_roads(web_dir: Path) -> list[tuple[str, str]]:
    """roads.json: shape, and the network's connections: every city must reach the main network (by road, or by road
    and ferry), as it does in reality."""
    path = Path(web_dir) / "roads.json"
    if not path.exists():
        return [("NOTE", "roads.json not built (optional; run: build infrastructure)")]
    doc = decode_roads(json.loads(path.read_text()))
    out = []
    lines, ferries = doc.get("road_lines"), doc.get("ferry_lines")
    if not isinstance(lines, list) or not isinstance(ferries, list):
        return [("FAIL", "roads.json needs road_lines and ferry_lines lists")]
    ncls = len(doc.get("road_classes") or [])
    for ln in lines:
        if not (isinstance(ln, list) and len(ln) == 3 and ln[0] in range(ncls) and isinstance(ln[2], list)
                and len(ln[2]) >= 4 and len(ln[2]) % 2 == 0):
            out.append(("FAIL", f"roads.json: bad road line {str(ln)[:80]}"))
            break
    if any(lv == "FAIL" for lv, _ in out) or not lines:
        return out
    find, verts, nearest = road_components(lines, ferries)
    comps = Counter(find(p) for p in verts)
    main, main_n = comps.most_common(1)[0]
    out.append(("PASS" if main_n / len(verts) > 0.95 else "WARN",
                f"roads.json: {len(lines)} lines, {len(ferries)} ferry lines; {len(comps)} connected pieces, the main "
                f"one holds {main_n / len(verts):.1%} of road vertices"))
    cpath = Path(web_dir) / "cities.json"
    if cpath.exists():
        cities = json.loads(cpath.read_text())
        off = []
        for c in cities:
            hit = nearest(c["x"], c["y"], 25.0)
            if not hit or find(hit[1]) != main:
                off.append(c.get("name"))
        out.append(("PASS" if not off else "WARN",
                    f"roads.json: {len(cities) - len(off)} of {len(cities)} cities reach the main road network"
                    + (f"; not: {', '.join(map(str, off[:12]))}" if off else "")))
    return out
