"""Real province and territory outlines for the map's selection (provinces.json): Statistics Canada's 2021
cartographic boundaries, projected, simplified to SIMPLIFY_KM, islets under MIN_KM2 left out. Used to outline and
dim around the selected province on the real map (the hex outline is for the hex map).

provinces.json: {version, sources, rule, provinces: {abbr: [ring, …]}}, a ring flat [x0, y0, x1, y1, …] in map km
(one decimal).
"""

from __future__ import annotations

import json
from pathlib import Path

from ..core.geo import MapProjection
from ..core.polyclip import ring_area, simplify_ring
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["_world", "statcan_boundaries"]
PRODUCES = ["provinces.json"]

SIMPLIFY_KM = 1.5
MIN_KM2 = 25.0


def build() -> None:
    proj = MapProjection(**load_interim("_world")["projection"])
    states = load_interim_payload("statcan_boundaries")["data"]["states"]
    out, n_pts = {}, 0
    for st in states:
        rings = []
        for r in st["rings"]:
            pts = [proj(lon, lat) for lon, lat in r]
            if len(pts) > 1 and pts[0] == pts[-1]:
                pts.pop()
            if len(pts) < 3 or abs(ring_area(pts)) < MIN_KM2:
                continue
            q = simplify_ring(pts, SIMPLIFY_KM)
            if len(q) >= 3:
                rings.append([round(v, 1) for p in q for v in p])
                n_pts += len(q)
        out[st["abbr"]] = rings
    write_web("provinces.json", {
        "version": 1,
        "sources": ["statcan_boundaries"],
        "rule": f"Statistics Canada 2021 cartographic boundaries, simplified to {SIMPLIFY_KM:g} km; islands under "
                f"{MIN_KM2:g} km² left out.",
        "provinces": out,
    })
    print(f"    {len(out)} provinces and territories, {sum(len(v) for v in out.values())} rings, {n_pts} points")


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "provinces.json"
    if not path.exists():
        return [("NOTE", "provinces.json not built (optional; run: build provinces)")]
    doc = json.loads(path.read_text())
    n = len(doc.get("provinces", {}))
    return [("PASS" if n == 13 else "FAIL", f"provinces.json: {n} provinces and territories")]
