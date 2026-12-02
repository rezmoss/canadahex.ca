"""Indigenous lands (CLSS) on the hex map: indigenous.json.

Each land hex is sampled on a 2 km lattice; the share of its points inside any parcel is the hex's covered share, and
the group with more of those points is its group. Every parcel also gets a marker point inside its own outline (the
inside sample nearest the middle of its inside samples), so the many reserves far smaller than a 1,600 km² hex can be
found and named; every marker is at its real point (one that falls off the old hex map's land is filed under the
nearest land hex, for the hex lens).

Two groups, from an explicit list of CLSS types (an unknown type stops the build so it gets a reviewed label):
reserves and other First Nations lands (Indian reserves; Kanesatake's interim land base; Sechelt lands) and lands
under modern land claim and self-government agreements.
"""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

from ..core.geo import MapProjection, Shape, ShapeIndex
from ..core.hexgrid import HexGrid
from ..core.store import load_interim, load_interim_payload, write_web
from .cities import nearest_land
from .world import hex_lattice

REQUIRES = ["_world", "clss_indigenous"]
PRODUCES = ["indigenous.json", "indigenous_shapes.json"]

STEP_KM = 2.0
GROUP_OF = {"IR": "reserve", "IL": "reserve", "SHL": "reserve",
            "IOL": "agreement", "INV": "agreement", "GWN": "agreement", "STU": "agreement", "TLC": "agreement",
            "YFN": "agreement", "CRN": "agreement", "SRN": "agreement"}
GROUPS = [{"id": "reserve", "name": "Reserves and other First Nations lands"},
          {"id": "agreement", "name": "Lands under land claim and self-government agreements"}]
# Outlines left out, with the reason (shown in the note). Salt River First Nation Indian Reserve No. 195 comes as a
# coarse 10-point ring of about 17,000 km², some 42 times the reserve's registered area (about 404 km², Indigenous
# Services Canada): drawing it would paint a large false region.
QUARANTINE = {"SALT RIVER FIRST NATION INDIAN RESERVE NO. 195": "coarse outline about 42 times its registered area"}
RULE = ("Hexes are tinted by the share of their area inside a parcel (sampled every 2 km): the paler the tint, the "
        "smaller the share. Every parcel also has a marker inside its own outline, so reserves much smaller than a "
        "hex still show.")
NOTE = ("Canada Lands Survey System parcels: Indian reserves (the legal category under the Indian Act), other First "
        "Nations lands and lands under modern agreements that are surveyed as Canada Lands. This dataset excludes "
        "Nisg̱a’a lands and many other Indigenous lands. It is not a comprehensive map of Indigenous territories, "
        "rights or title.{extra}")


def title(name: str) -> str:
    """'BERENS RIVER 13' → 'Berens River 13'. Words with digits (159AA, 82(CC)) and initials (I.R.) keep their case;
    MC- names get Mc + capital (Fort McKay); apostrophes don't start a new capital (Gwich'in)."""
    small = {"of", "and", "the"}
    out = []
    for i, w in enumerate(name.split(" ")):
        if w.upper() == "NO.":
            out.append("No.")
            continue
        if any(c.isdigit() for c in w) or (len(w) > 1 and "." in w and w.replace(".", "").isalpha() and len(w.replace(".", "")) <= 3):
            out.append(w)
            continue
        t = w.lower()
        if i and t in small:
            out.append(t)
            continue
        t = "-".join(seg[:1].upper() + seg[1:] for seg in t.split("-"))
        if t.startswith("Mc") and len(t) > 2:
            t = "Mc" + t[2].upper() + t[3:]
        if t.startswith("(") and len(t) > 1:
            t = "(" + t[1].upper() + t[2:]
        out.append(t)
    return " ".join(out)


def marker(shape: Shape) -> tuple[float, float]:
    """A point inside the outline: of a grid of samples over its bounding box, the inside one nearest the centre of
    all inside samples. Falls back to vertices for slivers the grid misses."""
    x0, y0, x1, y1 = shape.bbox
    n = 24
    pts = [(x0 + (x1 - x0) * (i + 0.5) / n, y0 + (y1 - y0) * (j + 0.5) / n) for i in range(n) for j in range(n)]
    inside = [q for q in pts if shape.contains(*q)]
    if not inside:
        ring = max(shape.rings, key=len)
        mx, my = sum(q[0] for q in ring) / len(ring), sum(q[1] for q in ring) / len(ring)
        return (mx, my) if shape.contains(mx, my) else ring[0]
    mx, my = sum(q[0] for q in inside) / len(inside), sum(q[1] for q in inside) / len(inside)
    return min(inside, key=lambda q: (q[0] - mx) ** 2 + (q[1] - my) ** 2)


def build() -> None:
    world = load_interim("_world")
    p = load_interim_payload("clss_indigenous")
    lands, types = p["data"]["lands"], p["data"]["types"]
    unknown = {l["type"] for l in lands} - set(GROUP_OF)
    if unknown:
        raise ValueError(f"indigenous: CLSS types without a reviewed group: {sorted(unknown)}")
    left_out = [l for l in lands if l["name"] in QUARANTINE]
    lands = [l for l in lands if l["name"] not in QUARANTINE]
    proj = MapProjection(**world["projection"])
    grid = HexGrid(**world["grid"])
    owner = world["owner"]
    shapes = [Shape([[proj(lon, lat) for lon, lat in r] for r in l["rings"]]) for l in lands]
    index = ShapeIndex(shapes, cell_km=25)
    lattice = hex_lattice(grid.radius, STEP_KM)
    group_of = [GROUP_OF[l["type"]] for l in lands]

    hexes = []
    for cell in range(grid.size):
        if owner[cell] < 0:
            continue
        cx, cy = grid.center(*grid.col_row(cell))
        hit = Counter()
        for dx, dy in lattice:
            k = index.locate(cx + dx, cy + dy)
            if k >= 0:
                hit[k] += 1
        if not hit:
            continue
        share = sum(hit.values()) / len(lattice)
        by_group = Counter()
        for k, n in hit.items():
            by_group[group_of[k]] += n
        top = [k for k, _ in hit.most_common(4)]
        hexes.append([cell, round(min(share, 1.0), 3), by_group.most_common(1)[0][0], top])

    parcels, moved = [], 0
    for k, l in enumerate(lands):
        x, y = marker(shapes[k])
        cell = grid.cell_at(x, y)
        off = cell < 0 or owner[cell] < 0
        if off:  # on an islet or shore the hex map draws as water: filed under the nearest land hex, drawn at its point
            cell = nearest_land(grid, owner, max(cell, 0), x, y, -1)
            if cell >= 0:
                moved += 1
        parcels.append({"id": l["id"], "name": title(l["name"]), "type": l["type"], "group": group_of[k],
                        "province": l["province"], "area_km2": l["area_km2"], "x": round(x, 3), "y": round(y, 3),
                        "cell": cell if cell >= 0 else None, "moved": False})
    write_web("indigenous.json", {
        "version": 1, "vintage": p["vintage"], "sources": ["clss_indigenous"], "rule": RULE,
        "note": NOTE.format(extra="".join(f" Left out: {title(l['name'])} ({QUARANTINE[l['name']]})." for l in left_out)),
        "types": types, "groups": GROUPS, "parcels": parcels,
        "hex_columns": ["cell", "share", "group", "parcels"], "hexes": hexes})
    # the real outlines, for the real map (loaded when the layer is on): rings flat [x0, y0, dx, dy …] in 10 m units
    from ..core.polyclip import simplify_ring
    outlines = {}
    n_pts = 0
    for k, l in enumerate(lands):
        rings = []
        for r in shapes[k].rings:
            q = simplify_ring(r[:-1] if r[0] == r[-1] else r, 0.08)
            q = [(round(x * 100), round(y * 100)) for x, y in q]
            q = [pt for j, pt in enumerate(q) if j == 0 or pt != q[j - 1]]
            if len(q) >= 3:
                enc = [q[0][0], q[0][1]]
                for j in range(1, len(q)):
                    enc += [q[j][0] - q[j - 1][0], q[j][1] - q[j - 1][1]]
                rings.append(enc)
                n_pts += len(q)
        if rings:
            outlines[l["id"]] = rings
    write_web("indigenous_shapes.json", {"version": 1, "unit_km": 0.01, "sources": ["clss_indigenous"],
                                         "rule": "CLSS outlines simplified to 80 m.", "shapes": outlines})
    print(f"    real outlines: {len(outlines)} parcels, {n_pts} points")
    full = sum(1 for h in hexes if h[1] >= 0.5)
    print(f"    {len(parcels)} parcels; {len(hexes)} hexes touched, {full} at least half covered; "
          f"{moved} markers filed under the nearest land hex (drawn at their point); left out {[l['name'] for l in left_out]}")


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "indigenous.json"
    if not path.exists():
        return [("NOTE", "indigenous.json not built (optional; run: python -m pipeline build indigenous)")]
    doc = json.loads(path.read_text())
    n = len(doc.get("parcels", []))
    bad = [h for h in doc.get("hexes", []) if not (0 < h[1] <= 1 and all(0 <= k < n for k in h[3]))]
    if bad:
        return [("FAIL", f"indigenous.json: {len(bad)} malformed hexes")]
    return [("PASS", f"indigenous.json: {n} parcels on {len(doc['hexes'])} hexes ({doc.get('vintage')})")]
