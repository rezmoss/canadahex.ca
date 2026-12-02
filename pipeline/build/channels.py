"""Straits between Canada's large islands and the land around them, as hex edges (a helper of world.py).

A 25 km hex can't show Johnstone Strait (2-5 km wide) or the Strait of Belle Isle (~15 km): the hexes on both shores
are land, so Vancouver Island, Newfoundland or Prince Edward Island would read as part of the mainland. Instead of
turning shore hexes into water (which would take land, people and divisions off the map), the edge between a hex of
an island and a hex of other land is marked as a channel; the browser draws a narrow strait along those edges
(render/art/water.js). owner / water / county are not changed by this: lenses, cities and counts are as before.

Which islands: every island of the curated list (islands.json, "large": the Atlas of Canada's largest islands down to
about 2,000 km²). Each island's outline is the Statistics Canada ring containing its point (plus the matching ring in
the neighbouring territory, e.g. Victoria Island in the NWT and Nunavut, and rings inside it: its lakes and their
islets). A land hex belongs to the island when more of its sample points fall on the island than on other land.
"""

from __future__ import annotations

import math
from collections import defaultdict

from ..core.hexgrid import SQRT3, HexGrid

SAMPLE_STEP_KM = 4.0  # lattice inside each hex (about 100 points) for the island / other-land shares
BAND_KM = 5.0  # edge bands for fast point-in-ring tests
NEAR_KM = 1.0  # rings of two territories that come this close belong to the same island (a territorial border)
MAX_AREA_RATIO = 1.6  # an island ring much bigger than the island's published area is joined to other land: skipped


class Ring:
    """A projected ring with its edges bucketed by y band, for fast crossing-number tests."""

    def __init__(self, pts, key):
        self.pts = pts
        self.key = key
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        self.bbox = (min(xs), min(ys), max(xs), max(ys))
        self.area = abs(sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]))) / 2
        self.bands: dict[int, list] = defaultdict(list)
        for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]):
            if y0 == y1:
                continue
            for b in range(int(min(y0, y1) // BAND_KM), int(max(y0, y1) // BAND_KM) + 1):
                self.bands[b].append((x0, y0, x1, y1))

    def contains(self, x, y) -> bool:
        x0, y0, x1, y1 = self.bbox
        if x < x0 or x > x1 or y < y0 or y > y1:
            return False
        inside = False
        for ax, ay, bx, by in self.bands.get(int(y // BAND_KM), ()):
            if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
                inside = not inside
        return inside


class RingSet:
    """Rings bucketed by 100 km square; parity(x, y, keys) is the even-odd count over the rings whose key is in keys
    (or not in keys, with exclude=True)."""

    CELL = 100.0

    def __init__(self, rings: list[Ring]):
        self.rings = rings
        self.buckets: dict[tuple, list[int]] = defaultdict(list)
        for k, r in enumerate(rings):
            x0, y0, x1, y1 = r.bbox
            for gx in range(int(x0 // self.CELL), int(x1 // self.CELL) + 1):
                for gy in range(int(y0 // self.CELL), int(y1 // self.CELL) + 1):
                    self.buckets[(gx, gy)].append(k)

    def inside(self, x, y, members: set[int]) -> tuple[bool, bool]:
        """(on the island = odd count over `members`, on other land = odd count over the rest)."""
        a = b = False
        for k in self.buckets.get((int(x // self.CELL), int(y // self.CELL)), ()):
            if self.rings[k].contains(x, y):
                if k in members:
                    a = not a
                else:
                    b = not b
        return a, b


def lattice(radius: float, step: float) -> list[tuple[float, float]]:
    half_w = SQRT3 / 2 * radius
    n = int(radius // step) + 1
    return [((ix + 0.5) * step, (iy + 0.5) * step) for iy in range(-n, n + 1) for ix in range(-n, n + 1)
            if abs((ix + 0.5) * step) <= half_w and abs((iy + 0.5) * step) <= radius - abs((ix + 0.5) * step) / SQRT3]


def _close(a: Ring, b: Ring, tol: float) -> bool:
    """Do two rings come within tol km of each other (vertex to vertex, after a bbox test)?"""
    if a.bbox[0] > b.bbox[2] + tol or b.bbox[0] > a.bbox[2] + tol or a.bbox[1] > b.bbox[3] + tol or b.bbox[1] > a.bbox[3] + tol:
        return False
    cell: dict[tuple, list] = defaultdict(list)
    for p in b.pts:
        cell[(int(p[0] // tol), int(p[1] // tol))].append(p)
    for x, y in a.pts:
        gx, gy = int(x // tol), int(y // tol)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for q in cell.get((gx + dx, gy + dy), ()):
                    if (q[0] - x) ** 2 + (q[1] - y) ** 2 <= tol * tol:
                        return True
    return False


def island_members(rs: RingSet, seed: tuple[float, float], area_km2: float | None) -> tuple[set[int] | None, str]:
    """Ring indices making up the island whose point is `seed`, or (None, reason)."""
    # The island's point is a label position and can fall in an inlet: try points around it, out to 40 km.
    tries = [seed] + [(seed[0] + rad * math.cos(a * math.pi / 6), seed[1] + rad * math.sin(a * math.pi / 6))
                      for rad in (10, 20, 30, 40) for a in range(12)]
    hits = []
    for x, y in tries:
        hits = [k for k in rs.buckets.get((int(x // rs.CELL), int(y // rs.CELL)), ()) if rs.rings[k].contains(x, y)]
        if any(not area_km2 or rs.rings[k].area >= 0.3 * area_km2 for k in hits):
            break
    if not hits:
        return None, "its point is not on any outline"
    # The smallest ring holding the point that is not much smaller than the island (a lake or an islet in a lake
    # under the point would be smaller; the island's ring is the one of its size).
    hits.sort(key=lambda k: rs.rings[k].area)
    big = [k for k in hits if not area_km2 or rs.rings[k].area >= 0.3 * area_km2]
    if not big:
        return None, "no outline of its size holds its point"
    outer = big[0]
    members = {outer}
    # The same island in the neighbouring territory (Victoria, Melville, Mackenzie King and Borden islands).
    o = rs.rings[outer]
    for k, r in enumerate(rs.rings):
        if k != outer and r.key != o.key and r.key[0] != "foreign" and r.area > 0.02 * o.area and _close(o, r, NEAR_KM):
            members.add(k)
    total = sum(rs.rings[k].area for k in members)
    if area_km2 and total > MAX_AREA_RATIO * area_km2:
        return None, f"its outline ({total:,.0f} km²) is joined to other land"
    # Rings inside the island (its lakes, and islets in them) count with it.
    for k in list(members):
        m = rs.rings[k]
        for j, r in enumerate(rs.rings):
            if j in members or r.area >= m.area:
                continue
            bx0, by0, bx1, by1 = r.bbox
            if bx0 >= m.bbox[0] and by0 >= m.bbox[1] and bx1 <= m.bbox[2] and by1 <= m.bbox[3] and m.contains(*r.pts[0]):
                members.add(j)
    return members, ""


def find_channels(grid: HexGrid, proj, water: list, rings: list[tuple[tuple, list]], islands: list[dict], land_id: int = 0):
    """Hex edges to draw as straits.

    rings: [(key, [(lon, lat), ...])] for every land outline (key = ("pr", abbr) or ("foreign", name)).
    islands: [{"id", "name", "lat", "lon", "area_km2"}].
    Returns (edges, report): edges = sorted [(cell, direction)] with the edge from corner d to d+1 of `cell`,
    report = [{"id", "name", "cells": [...], "edges": n}] plus skipped islands with "skipped": reason.
    """
    rs = RingSet([Ring([proj(lon, lat) for lon, lat in pts], key) for key, pts in rings])
    offsets = lattice(grid.radius, SAMPLE_STEP_KM)
    share_cache: dict[tuple[int, int], tuple[int, int]] = {}
    edges: set[tuple[int, int]] = set()
    report = []
    for isl in islands:
        seed = proj(isl["lon"], isl["lat"])
        members, why = island_members(rs, seed, isl.get("area_km2"))
        if members is None:
            report.append({"id": isl["id"], "name": isl["name"], "skipped": why})
            continue
        x0 = min(rs.rings[k].bbox[0] for k in members) - 2 * grid.radius
        y0 = min(rs.rings[k].bbox[1] for k in members) - 2 * grid.radius
        x1 = max(rs.rings[k].bbox[2] for k in members) + 2 * grid.radius
        y1 = max(rs.rings[k].bbox[3] for k in members) + 2 * grid.radius
        mkey = min(members)

        def shares(i):
            """(island points, other-land points) of land hex i."""
            ck = (mkey, i)
            if ck not in share_cache:
                cx, cy = grid.center(*grid.col_row(i))
                a = b = 0
                for dx, dy in offsets:
                    on_isl, on_other = rs.inside(cx + dx, cy + dy, members)
                    a += on_isl
                    b += on_other and not on_isl
                share_cache[ck] = (a, b)
            return share_cache[ck]

        cells = []
        r0 = max(0, int(y0 / (1.5 * grid.radius)))
        r1 = min(grid.rows - 1, int(y1 / (1.5 * grid.radius)) + 1)
        c0 = max(0, int(x0 / (SQRT3 * grid.radius)))
        c1 = min(grid.cols - 1, int(x1 / (SQRT3 * grid.radius)) + 1)
        for row in range(r0, r1 + 1):
            for col in range(c0, c1 + 1):
                i = grid.index(col, row)
                if water[i] != land_id:
                    continue
                a, b = shares(i)
                if a and a >= b:
                    cells.append(i)
        cell_set = set(cells)
        own: set[tuple[int, int]] = set()
        for i in cells:
            for d, j in enumerate(direction_neighbours(grid, i)):
                if j < 0 or water[j] != land_id or j in cell_set:
                    continue
                if shares(j)[1] == 0 and shares(j)[0] == 0:
                    continue  # no outline at all under it (a reclaimed sliver): nothing to separate
                own.add(canonical(grid, i, d))
        edges |= own
        report.append({"id": isl["id"], "name": isl["name"], "cells": sorted(cells), "edges": len(own)})
    return sorted(edges), report


def direction_neighbours(grid: HexGrid, i: int) -> list[int]:
    """Neighbour in each direction E, SE, SW, W, NW, NE (-1 off the grid), matching static/js/hex.js."""
    from ..core.hexgrid import _NEIGHBOURS

    col, row = grid.col_row(i)
    out = []
    for dc, dr in _NEIGHBOURS[row & 1]:
        c, r = col + dc, row + dr
        out.append(grid.index(c, r) if 0 <= c < grid.cols and 0 <= r < grid.rows else -1)
    return out


def canonical(grid: HexGrid, i: int, d: int) -> tuple[int, int]:
    """The same edge seen from the lower-numbered of its two cells."""
    j = direction_neighbours(grid, i)[d]
    if j < 0 or i < j:
        return i, d
    return j, (d + 3) % 6
