"""Election hexes: the 2025 federal election results spread onto the hex grid.

A hex overlaps several ridings in a city and part of one or two in the country. Each land hex is sampled on a 4 km
lattice; a riding contributes its votes in proportion to the share of its own lattice points that fall in the hex
(a riding no lattice point hits, such as a small downtown one, goes whole to the hex holding its centre). The hex's
party is the one with the most of those votes; its margin is that party's share minus the runner-up's; turnout is
ballots ÷ electors over the same shares. Produces the "_election_hex" interim that lenses.py turns into lenses.
"""

from __future__ import annotations

from collections import Counter, defaultdict

from ..core.geo import MapProjection, Shape, ShapeIndex
from ..core.hexgrid import HexGrid
from ..core.store import load_interim, save_interim
from .cities import nearest_land
from .world import hex_lattice

REQUIRES = ["_world", "elections_canada"]
PRODUCES = ["_election_hex"]

STEP_KM = 4.0
PARTIES = [
    {"id": "liberal", "name": "Liberal", "color": "#d71920"},
    {"id": "conservative", "name": "Conservative", "color": "#1a4782"},
    {"id": "bloc", "name": "Bloc Québécois", "color": "#33b2cc"},
    {"id": "ndp", "name": "New Democratic Party", "color": "#f37021"},
    {"id": "green", "name": "Green", "color": "#3d9b35"},
    {"id": "ppc", "name": "People's Party", "color": "#4b2a8a"},
    {"id": "independent", "name": "Independent", "color": "#8c8c8c"},
    {"id": "other", "name": "Other parties", "color": "#b5a58a"},
]
RULE = ("Each land hex is sampled on a 4 km lattice. A riding contributes its votes to a hex in proportion to the share "
        "of its own lattice points that fall in that hex (a riding too small to hold a lattice point goes whole to the "
        "hex holding its centre). The hex shows the party with the most of those votes, so a city hex sums several "
        "ridings. Margin = that party's share of the hex's votes minus the runner-up's. Turnout = ballots ÷ electors over "
        "the same shares.")


def build() -> None:
    world = load_interim("_world")
    el = load_interim("elections_canada")
    proj = MapProjection(**world["projection"])
    grid = HexGrid(**world["grid"])
    owner = world["owner"]
    ridings = [r for r in el["ridings"] if r["rings"]]
    shapes = [Shape([[proj(lon, lat) for lon, lat in ring] for ring in r["rings"]]) for r in ridings]
    index = ShapeIndex(shapes, cell_km=40)
    lattice = hex_lattice(grid.radius, STEP_KM)

    hits = [Counter() for _ in range(grid.size)]  # cell → riding index → lattice points
    total = Counter()
    for cell in range(grid.size):
        if owner[cell] < 0:
            continue
        cx, cy = grid.center(*grid.col_row(cell))
        for dx, dy in lattice:
            k = index.locate(cx + dx, cy + dy)
            if k >= 0:
                hits[cell][k] += 1
                total[k] += 1
    unplaced, small = 0, []
    for k, s in enumerate(shapes):
        if total[k]:
            continue
        x0, y0, x1, y1 = s.bbox
        x, y = (x0 + x1) / 2, (y0 + y1) / 2
        cell = grid.cell_at(x, y)
        if cell < 0 or owner[cell] < 0:
            cell = nearest_land(grid, owner, max(cell, 0), x, y, -1)  # a coastal riding whose box centre is at sea
        if cell >= 0:
            hits[cell][k] += 1
            total[k] += 1
            small.append(ridings[k]["name"])
        else:
            unplaced += 1

    results = el["results"]
    keys = [p["id"] for p in PARTIES]
    winner, margin, turnout = [None] * grid.size, [None] * grid.size, [None] * grid.size
    for cell, h in enumerate(hits):
        if not h:
            continue
        votes = defaultdict(float)
        ballots = electors = 0.0
        for k, n in h.items():
            r = results.get(ridings[k]["id"]) or {}
            share = n / total[k]
            for c in r.get("candidates", []):
                if c["votes"] is not None:
                    votes[c["party"] if c["party"] in keys else "other"] += c["votes"] * share
            if r.get("ballots") is not None and r.get("electors"):
                ballots += r["ballots"] * share
                electors += r["electors"] * share
        tv = sum(votes.values())
        if tv <= 0:
            continue
        ranked = sorted(votes.items(), key=lambda kv: -kv[1])
        winner[cell] = keys.index(ranked[0][0])
        margin[cell] = round((ranked[0][1] - (ranked[1][1] if len(ranked) > 1 else 0)) / tv, 4)
        turnout[cell] = round(ballots / electors, 4) if electors else None
    cover = Counter(keys[w] for w in winner if w is not None)
    print(f"    {sum(1 for w in winner if w is not None)} hexes; {len(small)} ridings placed whole at their centre "
          f"({', '.join(small[:6])}…); {unplaced} not placed; hexes by party {dict(cover)}")
    save_interim("_election_hex", {"parties": PARTIES, "winner": winner, "margin": margin, "turnout": turnout,
                                   "seats": el["seats"], "rule": RULE})
