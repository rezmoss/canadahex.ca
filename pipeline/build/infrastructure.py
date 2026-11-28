"""Tile improvements: the Trans-Canada and other major highways and railroads rasterised onto hex links, plus ports and
airports.

Lines are never shipped as polylines. Each Natural Earth 1:10m line is sampled every SAMPLE_KM along its length,
each sample is mapped to its hex, repeats in a row are dropped, a cell whose neighbours on the line already touch is
dropped (the line only clipped its corner; this keeps a road along a row boundary from zigzagging), and every step
between two cells becomes a link between neighbouring cells (a step that skips cells is filled with a hex line walk).
The browser draws a link as a road or rail segment from hex centre to hex centre.

Natural Earth's road "level" for Canada does not follow Canadian route classes: it tags the Trans-Canada Highway and
other national routes "Federal" (and a few Trans-Canada stretches "Interstate"), Québec's autoroutes "Interstate",
and provincial highways "State". Class 0 ("Trans-Canada & freeway") is every road tagged Federal or Interstate plus
every road Natural Earth marks as an expressway (the 400-series, the QEW, the autoroutes); class 1 is every other road
at scale rank <= MAJOR_MAX_SCALERANK or typed "Major Highway"/"Beltway". A class-1 link that already carries a class-0
road is dropped. Rail is kept at scale rank <= RAIL_MAX_SCALERANK (tier 0 at <= RAIL_MAIN_SCALERANK); rail samples
inside the United States or Greenland are dropped (the rail layer has no country field).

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
from .resources import Metros

REQUIRES = ["_world", "natural_earth_roads", "natural_earth", "canada_ports", "statcan_airports", "statcan_boundaries",
            "cities.json", "port_tonnage"]
PRODUCES = ["infrastructure.json"]

SAMPLE_KM = 4.0
MAJOR_MAX_SCALERANK = 6
MAJOR_TYPES = {"Major Highway", "Beltway"}
TOP_LEVELS = {"Federal", "Interstate"}
US_INTERSTATES = {"75", "90", "95", "190", "29", "87", "89", "91", "93"}  # border stubs NE files under Canada
RAIL_MAX_SCALERANK = 8  # Canada's network is sparse: one rank deeper than the US map
RAIL_MAIN_SCALERANK = 5
SITE_RINGS = 2
PORT_MAX_SCALERANK = 7
MIN_BOARDINGS = 10_000
HUB_SHARE = [("L", 0.01), ("M", 0.0025), ("S", 0.0005)]  # hub-class shares (the US FAA's), applied to Canada's boardings
ROAD_CLASSES = [{"id": "trans_canada", "name": "Trans-Canada & freeway"}, {"id": "major", "name": "Major highway"}]
RAIL_TIERS = [{"id": "main", "name": "Main line"}, {"id": "secondary", "name": "Secondary line"}]
HUBS = {"L": "Large hub (1%+ of Canada's boardings)", "M": "Medium hub (0.25–1%)", "S": "Small hub (0.05–0.25%)",
        "N": f"Nonhub ({MIN_BOARDINGS:,}+ boardings a year)"}

RULES = {
    "roads": "Natural Earth 1:10m roads in Canada, sampled every 4 km and snapped to hex-centre links. Class 0: every "
             "road Natural Earth files as a national route (the Trans-Canada Highway, the Yellowhead and other "
             "national highways) and every expressway (Ontario's 400-series and the QEW, Québec's autoroutes). "
             f"Class 1: other highways at Natural Earth scale rank {MAJOR_MAX_SCALERANK} or less or typed as a major "
             "highway, where no class-0 road already joins the same two hexes. Ferry routes are left out.",
    "rail": f"Natural Earth 1:10m railroads at scale rank {RAIL_MAX_SCALERANK} or less, sampled every 4 km and snapped "
            f"to hex-centre links; tier 0 (main line) is scale rank {RAIL_MAIN_SCALERANK} or less. Lines in the United "
            "States are clipped. Natural Earth's rail is a simplified network with no owner or traffic data.",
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


def _route_name(level: str | None, name: str | None) -> str | None:
    """Display name: 'A-20' (Québec autoroutes, which Natural Earth files as Interstates), 'Hwy 401', 'QEW'."""
    if not name:
        return None
    name = name.strip()
    if not any(ch.isdigit() for ch in name):
        return name
    if level == "Interstate" and name != "1":
        return f"I-{name}" if name in US_INTERSTATES else f"A-{name}"
    return f"Hwy {name}"


def _route_key(name: str) -> tuple:
    digits = "".join(ch for ch in name if ch.isdigit())
    return (len(digits) or 9, int(digits) if digits else 999, name)


def road_class(f: dict) -> int | None:
    if f["level"] in TOP_LEVELS or f["expressway"]:
        return 0
    sr = f["scalerank"] if f["scalerank"] is not None else 99
    if sr <= MAJOR_MAX_SCALERANK or f["type"] in MAJOR_TYPES:
        return 1
    return None


def build_roads(grid, proj, owner, ne):
    cls_of = defaultdict(lambda: 9)
    names = defaultdict(Counter)
    for f in ne["roads"]:
        cls = road_class(f)
        if cls is None:
            continue
        name = _route_name(f["level"], f["name"])
        for line in f["lines"]:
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


def build_road_lines(grid, proj, owner, ne, foreign_idx, cities):
    """The roads as real lines (Natural Earth 1:10m, simplified to 0.4 km), Canadian parts only, plus a short spur from
    each city's real position on a road to its tile at the hex centre, so every road visibly reaches the city."""
    out = []
    for f in ne["roads"]:
        cls = road_class(f)
        if cls is None:
            continue
        name = _route_name(f["level"], f["name"])
        for line in f["lines"]:
            run = []
            for lon, lat in line:
                x, y = proj(lon, lat)
                c = grid.cell_at(x, y)
                inside = c >= 0 and foreign_idx.locate(x, y) < 0
                if inside:
                    run.append((x, y))
                elif run:
                    if len(run) > 1:
                        out.append([cls, name, run])
                    run = []
            if len(run) > 1:
                out.append([cls, name, run])
    lines = [[cls, nm, [round(v, 2) for p in _simplify(pts, 0.4) for v in p]] for cls, nm, pts in out]
    roads_only = len(lines)
    spurs = 0
    for c in cities:
        if c.get("cell") is None:
            continue
        tx, ty = grid.center(*grid.col_row(c["cell"]))
        best = None  # (distance, line index, segment index, x, y): the nearest point ON a road, not just a vertex
        for li in range(roads_only):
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


def build_rail(grid, proj, owner, ne, foreign_idx):
    tier_of = {}

    def keep(x, y):
        return foreign_idx.locate(x, y) < 0

    for f in ne["rail"]:
        sr = f["scalerank"] if f["scalerank"] is not None else 99
        if sr > RAIL_MAX_SCALERANK:
            continue
        tier = 0 if sr <= RAIL_MAIN_SCALERANK else 1
        for line in f["lines"]:
            pts = [proj(lon, lat) for lon, lat in line]
            for run in sample_cells(grid, pts, keep):
                for a, b in links_of(grid, run):
                    if owner[a] == -2 or owner[b] == -2 or (owner[a] < 0 and owner[b] < 0):
                        continue
                    tier_of[(a, b)] = min(tier, tier_of.get((a, b), 9))
    return [[a, b, t] for (a, b), t in sorted(tier_of.items())]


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


def _int(v):
    return None if v is None else int(round(v))


# ------------------------------------------------------------------ build


def build() -> None:
    world = load_interim("_world")
    grid, proj, owner = HexGrid(**world["grid"]), MapProjection(**world["projection"]), world["owner"]
    ne = load_interim("natural_earth_roads")
    foreign = load_interim("natural_earth")["countries"]
    foreign_idx = ShapeIndex([Shape([[proj(lon, lat) for lon, lat in r] for r in c["rings"]]) for c in foreign],
                             cell_km=100)
    roads = build_roads(grid, proj, owner, ne)
    cities_doc = json.loads((WEB_DATA / "cities.json").read_text())
    road_lines, spurs = build_road_lines(grid, proj, owner, ne, foreign_idx, cities_doc)
    rail = build_rail(grid, proj, owner, ne, foreign_idx)

    loc = Locator(world, grid, proj, foreign_idx)
    ports_p = load_interim_payload("canada_ports")
    air_p = load_interim_payload("statcan_airports")
    ports = build_ports(loc, ports_p["data"])
    airports = build_airports(loc, air_p["data"])

    ne_vintage = load_interim_payload("natural_earth_roads")["vintage"]
    doc = {
        "version": 1,
        "vintage": {"roads": ne_vintage, "rail": ne_vintage, "ports": ports_p["vintage"], "airports": air_p["vintage"]},
        "sources": ["natural_earth_roads", "canada_ports", "statcan_airports"],
        "rules": RULES,
        "road_classes": ROAD_CLASSES,
        "rail_tiers": RAIL_TIERS,
        "hubs": HUBS,
        "roads": roads,
        "road_lines": road_lines,
        "rail": rail,
        "ports": ports,
        "airports": airports,
    }
    write_web("infrastructure.json", doc)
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
    return out
