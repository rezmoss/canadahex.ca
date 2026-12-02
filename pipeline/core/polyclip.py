"""Polygons and lines cut into square map tiles, and simplified first (standard library only).

Rings are lists of (x, y) without the closing point repeated. A ring is cut by splitting it recursively along
tile-aligned lines (one Sutherland–Hodgman half-plane pass per side), so a ring of n points costs about n·log(tiles)
however many tiles it spans: the ocean's 80,000-point outline is cut into thousands of tiles in seconds. A cut leaves
zero-width "bridges" along the cut line where one ring became several pieces; they fill as nothing (no area) and lie
exactly on a tile edge, so a renderer that strokes the shore skips edges running along its tile's border.
Orientation is preserved: a hole stays opposite to its outer ring, so non-zero filling keeps islands and lake holes.
"""

from __future__ import annotations

import math


def simplify_line(pts, tol):
    """Douglas–Peucker with both end points pinned."""
    if len(pts) < 3 or tol <= 0:
        return list(pts)
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        ax, ay = pts[a]
        dx, dy = pts[b][0] - ax, pts[b][1] - ay
        L = math.hypot(dx, dy)
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            px, py = pts[i][0] - ax, pts[i][1] - ay
            d = abs(px * dy - py * dx) / L if L > 1e-12 else math.hypot(px, py)
            if d > best:
                best, bi = d, i
        if best > tol:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]


def simplify_ring(ring, tol):
    """A closed ring simplified as two open halves, split at the point farthest from the first one."""
    if len(ring) < 5 or tol <= 0:
        return list(ring)
    x0, y0 = ring[0]
    k = max(range(len(ring)), key=lambda i: (ring[i][0] - x0) ** 2 + (ring[i][1] - y0) ** 2)
    if k == 0:
        return list(ring)
    a = simplify_line(ring[: k + 1], tol)
    b = simplify_line(ring[k:] + [ring[0]], tol)
    return a[:-1] + b[:-1]


def ring_area(ring) -> float:
    """Signed area (shoelace)."""
    s = 0.0
    n = len(ring)
    for i in range(n):
        x0, y0 = ring[i]
        x1, y1 = ring[(i + 1) % n]
        s += x0 * y1 - x1 * y0
    return s / 2


def _cut_ring(ring, axis, c, below):
    """The part of the ring on one side of the line coord[axis] = c (below: coord <= c)."""
    out = []
    n = len(ring)
    if not n:
        return out
    inside = (lambda p: p[axis] <= c) if below else (lambda p: p[axis] >= c)
    prev = ring[-1]
    pin = inside(prev)
    for cur in ring:
        cin = inside(cur)
        if cin != pin:
            t = (c - prev[axis]) / (cur[axis] - prev[axis])
            x = prev[0] + (cur[0] - prev[0]) * t
            y = prev[1] + (cur[1] - prev[1]) * t
            out.append((c, y) if axis == 0 else (x, c))
        if cin:
            out.append(cur)
        prev, pin = cur, cin
    return out


def _cut_line(pts, axis, c, below):
    """The runs of a polyline on one side of the line coord[axis] = c."""
    runs, run = [], []
    inside = (lambda p: p[axis] <= c) if below else (lambda p: p[axis] >= c)
    prev = None
    for cur in pts:
        cin = inside(cur)
        if prev is not None and cin != inside(prev):
            t = (c - prev[axis]) / (cur[axis] - prev[axis])
            x = prev[0] + (cur[0] - prev[0]) * t
            y = prev[1] + (cur[1] - prev[1]) * t
            ip = (c, y) if axis == 0 else (x, c)
            if cin:
                run = [ip]
            else:
                run.append(ip)
                if len(run) >= 2:
                    runs.append(run)
                run = []
        if cin:
            run.append(cur)
        prev = cur
    if len(run) >= 2:
        runs.append(run)
    return runs


def _bbox(pts):
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return min(xs), min(ys), max(xs), max(ys)


def _tile_range(pts, tile, limit):
    x0, y0, x1, y1 = _bbox(pts)
    tx0, ty0, tx1, ty1 = limit
    return (max(tx0, math.floor(x0 / tile)), max(ty0, math.floor(y0 / tile)),
            min(tx1, math.floor(x1 / tile) + 1), min(ty1, math.floor(y1 / tile) + 1))


def clip_ring_to_tiles(ring, tile, limit, out, payload=None, min_area=1e-9):
    """Cut a ring into the tiles (tile km) of limit = (tx0, ty0, tx1, ty1) (tile indices, end exclusive); appends
    (payload, piece) to out[(tx, ty)] for every piece with some area."""
    def rec(r, rng):
        tx0, ty0, tx1, ty1 = rng
        if tx1 <= tx0 or ty1 <= ty0 or len(r) < 3:
            return
        if tx1 - tx0 == 1 and ty1 - ty0 == 1:
            if abs(ring_area(r)) > min_area:
                out.setdefault((tx0, ty0), []).append((payload, r))
            return
        axis = 0 if tx1 - tx0 >= ty1 - ty0 else 1
        if axis == 0:
            m = (tx0 + tx1) // 2
            a, b = (tx0, ty0, m, ty1), (m, ty0, tx1, ty1)
        else:
            m = (ty0 + ty1) // 2
            a, b = (tx0, ty0, tx1, m), (tx0, m, tx1, ty1)
        c = m * tile
        for part, sub in ((_cut_ring(r, axis, c, True), a), (_cut_ring(r, axis, c, False), b)):
            if len(part) >= 3:
                rec(part, _tile_range(part, tile, sub))

    if len(ring) >= 3:
        rec(list(ring), _tile_range(ring, tile, limit))


def clip_line_to_tiles(pts, tile, limit, out, payload=None):
    """Cut a polyline into the tiles of limit; appends (payload, run) to out[(tx, ty)]."""
    def rec(runs, rng):
        tx0, ty0, tx1, ty1 = rng
        if tx1 <= tx0 or ty1 <= ty0:
            return
        if tx1 - tx0 == 1 and ty1 - ty0 == 1:
            for r in runs:
                out.setdefault((tx0, ty0), []).append((payload, r))
            return
        axis = 0 if tx1 - tx0 >= ty1 - ty0 else 1
        if axis == 0:
            m = (tx0 + tx1) // 2
            a, b = (tx0, ty0, m, ty1), (m, ty0, tx1, ty1)
        else:
            m = (ty0 + ty1) // 2
            a, b = (tx0, ty0, tx1, m), (tx0, m, tx1, ty1)
        c = m * tile
        for below, sub in ((True, a), (False, b)):
            parts = [q for r in runs for q in _cut_line(r, axis, c, below)]
            if parts:
                rec(parts, _tile_range([p for q in parts for p in q], tile, sub))

    if len(pts) >= 2:
        rec([list(pts)], _tile_range(pts, tile, limit))
