"""Road network graph helpers: keep a subset of roads connected the way the real network is.

A map layer shows a subset of the road network (highways only, at the national zoom). A subset taken by attributes
alone breaks in places the real network does not: freeways meet through ramps, a numbered highway runs through a town
on streets that carry no number, and two provinces' files meet at the border with end points a few metres apart.
`bridge_gaps()` repairs this with the real network only: from every dead end of the subset it searches the full
network (shortest path, up to a radius) for the nearest point of the subset that is not already close to it along
the subset (another piece, or the far side of a gap the subset only closes the long way round), and adds the real
roads along that path. No line is invented; a dead end that is real (the end of the Dempster Highway)
finds nothing within the radius and stays a dead end.
"""

from __future__ import annotations

import heapq
import math
from collections import Counter, defaultdict

Pt = tuple[float, float]


def node_key(p: Pt) -> Pt:
    return (round(p[0], 5), round(p[1], 5))


def _km(a: Pt, b: Pt) -> float:
    """Distance in km between two lon/lat points (equirectangular; fine at these distances)."""
    k = math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot((a[0] - b[0]) * 111.32 * k, (a[1] - b[1]) * 110.57)


def line_km(pts: list[Pt]) -> float:
    return sum(_km(pts[i], pts[i + 1]) for i in range(len(pts) - 1))


def bridge_gaps(full: list[list[Pt]], keep: list[bool], *, radius_km: float = 8.0, snap_km: float = 0.03,
                local_km: float | None = None
                ) -> tuple[dict[int, Pt | None], list[list[Pt]], int]:
    """Lines to add to the subset (`keep[i]` True) so that its dead ends reach the rest of it.

    `full` is every line of the network as lon/lat points (lines meet at shared end points). Returns (added, lines,
    snaps): `lines` is `full` followed by two-point joins made by snapping a line end to another line end within
    `snap_km` (index >= len(full)); `added` maps each line index to add (into `lines`) to the subset dead end whose gap
    it fills (None for a snap join between two subset lines).
    """
    n = len(full)
    lines = list(full)
    local_km = 4 * radius_km if local_km is None else local_km
    # 1. Snap: a line end within snap_km of another line's end but not sharing it (province files meeting at a
    #    border, digitising slips) gets a two-point joining line.
    ends = defaultdict(list)
    for i, pts in enumerate(lines):
        ends[node_key(pts[0])].append(i)
        ends[node_key(pts[-1])].append(i)
    cell = snap_km / 111.0 * 2
    grid = defaultdict(list)
    for k in ends:
        grid[(int(k[0] / cell), int(k[1] / cell))].append(k)
    snaps = 0
    keep = list(keep)
    joined = set()
    for k, users in list(ends.items()):
        if len(users) != 1:
            continue
        gx, gy = int(k[0] / cell), int(k[1] / cell)
        best = None
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for q in grid[(gx + dx, gy + dy)]:
                    if q == k or (q, k) in joined:
                        continue
                    d = _km(k, q)
                    if d <= snap_km and (best is None or d < best[0]):
                        best = (d, q)
        if best:
            joined.add((k, best[1]))
            lines.append([k, best[1]])
            keep.append(any(keep[u] for u in users) and any(keep[u] for u in ends[best[1]]))
            snaps += 1

    # 2. Graph of the whole network: node → [(neighbour node, km, line index)]
    adj = defaultdict(list)
    for i, pts in enumerate(lines):
        a, b = node_key(pts[0]), node_key(pts[-1])
        if a == b:
            continue
        L = line_km(pts) if i < n else _km(a, b)
        adj[a].append((b, L, i))
        adj[b].append((a, L, i))

    # 3. Pieces of the subset, and its dead ends.
    deg = defaultdict(int)
    for i, pts in enumerate(lines):
        if keep[i]:
            a, b = node_key(pts[0]), node_key(pts[-1])
            deg[a] += 1
            deg[b] += 1
    dead = [k for k, d in deg.items() if d == 1]

    # Subset adjacency, grown as bridges are added.
    sadj = defaultdict(list)
    for i, pts in enumerate(lines):
        if keep[i]:
            a, b = node_key(pts[0]), node_key(pts[-1])
            L = line_km(pts) if i < n else _km(a, b)
            sadj[a].append((b, L))
            sadj[b].append((a, L))

    def dijkstra(src, graph, limit, stop=None):
        dist, via, heap = {src: 0.0}, {}, [(0.0, src)]
        while heap:
            d, u = heapq.heappop(heap)
            if d > dist.get(u, math.inf):
                continue
            if stop and u != src and stop(u):
                return u, via
            for e in graph[u]:
                v, L = e[0], e[1]
                nd = d + L
                if nd <= limit and nd < dist.get(v, math.inf):
                    dist[v] = nd
                    via[v] = (u, e[2] if len(e) > 2 else None)
                    heapq.heappush(heap, (nd, v))
        return (None, via) if stop else (dist, via)

    # From each dead end, find the nearest point of the subset (through the full network, within radius_km) that is
    # not already near it *along the subset* (within local_km): a different piece, or the far side of a gap that the
    # subset only closes the long way round (a highway through a town on unnumbered streets).
    added = {}  # line index → the dead end (node) whose gap it fills
    for start in dead:
        local, _ = dijkstra(start, sadj, local_km)
        hit, via = dijkstra(start, adj, radius_km, stop=lambda u: u in deg and u not in local)
        if hit is None:
            continue
        u = hit
        while u != start:
            u, i = via[u]
            if keep[i] or i in added:
                continue
            added[i] = start
            a, b = node_key(lines[i][0]), node_key(lines[i][-1])
            L = line_km(lines[i]) if i < n else _km(a, b)
            sadj[a].append((b, L))
            sadj[b].append((a, L))
            deg.setdefault(a, 0)
            deg.setdefault(b, 0)
    for i in range(n, len(lines)):
        if keep[i] and i not in added:
            added[i] = None  # a snap join between two subset lines
    return added, lines, snaps


# ------------------------------------------------------------------ divided highways

def _nearest_on(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    L2 = dx * dx + dy * dy
    t = 0.0 if L2 <= 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
    qx, qy = ax + t * dx, ay + t * dy
    return math.hypot(px - qx, py - qy), qx, qy, t


def collapse_carriageways(lines: list[dict], max_sep: float = 0.15, min_paired: float = 0.6, min_km: float = 0.4
                          ) -> tuple[list[dict], int]:
    """Draw a divided highway as one road. `lines`: [{"key": attrs that must match (class, name), "oneway": may be a
    carriageway (one-way or of unknown direction), "pts": [(x, y)…] in km}], lines meeting only at shared end points.

    A candidate line at least `min_km` long, most of whose points lie within `max_sep` km of a parallel same-key
    candidate, is one carriageway of a pair (NRN's direction of digitising is not reliable, so parallel either way
    counts). Both carriageways move onto their centreline: each of their points moves halfway to the nearest point of
    its partner. Nothing is dropped, and a point moves once wherever it appears, so every line that shared a point with
    a carriageway (the next piece of it, a ramp, a joining road) still shares it: connections cannot break. The two
    carriageways end up a few metres apart and draw as one road. Returns (lines, number of carriageways moved)."""
    cell = max(max_sep, 0.25)
    grid = defaultdict(list)  # cell → [(line, segment)]
    for li, ln in enumerate(lines):
        if not ln["oneway"]:
            continue
        p = ln["pts"]
        for j in range(len(p) - 1):
            x0, x1 = sorted((p[j][0], p[j + 1][0]))
            y0, y1 = sorted((p[j][1], p[j + 1][1]))
            for gx in range(int((x0 - max_sep) // cell), int((x1 + max_sep) // cell) + 1):
                for gy in range(int((y0 - max_sep) // cell), int((y1 + max_sep) // cell) + 1):
                    grid[(gx, gy)].append((li, j))

    def partner(li, k):
        """Nearest point (within max_sep) on another parallel same-key candidate line, at vertex k of line li."""
        p = lines[li]["pts"]
        a, b = p[max(0, k - 1)], p[min(len(p) - 1, k + 1)]
        hx, hy = b[0] - a[0], b[1] - a[1]
        hl = math.hypot(hx, hy) or 1e-9
        x, y = p[k]
        best = None
        for mi, j in grid[(int(x // cell), int(y // cell))]:
            if mi == li or lines[mi]["key"] != lines[li]["key"]:
                continue
            q = lines[mi]["pts"]
            sx, sy = q[j + 1][0] - q[j][0], q[j + 1][1] - q[j][1]
            sl = math.hypot(sx, sy) or 1e-9
            if abs(hx * sx + hy * sy) / (hl * sl) < 0.8:
                continue
            d, qx, qy, _t = _nearest_on(x, y, q[j][0], q[j][1], q[j + 1][0], q[j + 1][1])
            if d <= max_sep and (best is None or d < best[0]):
                best = (d, qx, qy)
        return best

    moved = {}
    n_moved = 0
    for li, ln in enumerate(lines):
        p = ln["pts"]
        if not ln["oneway"] or len(p) < 2:
            continue
        if sum(math.hypot(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]) for i in range(len(p) - 1)) < min_km:
            continue  # short pieces (inside interchanges) stay where they are
        hits = [partner(li, k) for k in range(len(p))]
        if sum(1 for h in hits if h) < min_paired * len(hits):
            continue
        n_moved += 1
        for (x, y), h in zip(p, hits):
            if h and (x, y) not in moved:
                moved[(x, y)] = ((x + h[1]) / 2, (y + h[2]) / 2)
    for ln in lines:
        ln["pts"] = [moved.get(q, q) for q in ln["pts"]]
    return [ln for ln in lines if len(ln["pts"]) > 2 or ln["pts"][0] != ln["pts"][-1]], n_moved
