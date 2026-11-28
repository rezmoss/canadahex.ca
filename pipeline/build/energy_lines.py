"""Pipelines and power lines (CanVec 1:250 000) projected onto the map: energy_lines.json.

Each feature keeps its attributes and its parts as flat [x, y, x, y, …] lists in whole map km. Nothing is
selected or ranked: every pipeline and power line CanVec maps at this scale is drawn.
"""

from __future__ import annotations

import json
from pathlib import Path

from ..core.geo import MapProjection
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["_world", "canvec_energy"]
PRODUCES = ["energy_lines.json"]

NOTE = ("Historical line work: NRCan's CanVec 1:250 000 (2018 release) maps these lines from surveys dated "
        "{y0}–{y1}. Lines built since (for example Manitoba's Bipole III, 2018) are missing, some shown may have been "
        "removed or converted, and a pipeline's product is the one recorded then. CanVec gives no voltage, operator or "
        "capacity.")


def build() -> None:
    world = load_interim("_world")
    p = load_interim_payload("canvec_energy")
    proj = MapProjection(**world["projection"])

    def flat(parts):
        out = []
        for part in parts:
            xy = []
            for lon, lat in part:
                x, y = proj(lon, lat)
                pt = [round(x), round(y)]  # 1 km: a hex is 25 km across
                if xy[-2:] != pt:  # rounding can merge neighbours
                    xy += pt
            if len(xy) >= 4:  # a part shorter than 1 km collapses to a point: dropped
                out.append(xy)
        return out

    pipes = [{"product": f["product"], "underground": f["underground"], "lines": f["lines"], "mapped": f["mapped"],
              "parts": flat(f["parts"])} for f in p["data"]["pipelines"] if f["parts"]]
    power = [{"lines": f["lines"], "underwater": f["underwater"], "mapped": f["mapped"], "parts": flat(f["parts"])}
             for f in p["data"]["power_lines"] if f["parts"]]
    pipes = [f for f in pipes if f["parts"]]
    power = [f for f in power if f["parts"]]
    years = [int(y) for f in pipes + power for y in f["mapped"] if y.isdigit()]
    y0, y1 = min(years), max(years)
    write_web("energy_lines.json", {"version": 1, "vintage": p["vintage"], "sources": ["canvec_energy"],
                                    "mapped": [y0, y1], "note": NOTE.format(y0=y0, y1=y1),
                                    "pipelines": pipes, "power_lines": power})
    km = lambda fs: sum(sum(((pt[k] - pt[k - 2]) ** 2 + (pt[k + 1] - pt[k - 1]) ** 2) ** 0.5
                            for k in range(2, len(pt), 2)) for f in fs for pt in f["parts"])
    print(f"    {len(pipes)} pipelines ({km(pipes):,.0f} map km), {len(power)} power lines ({km(power):,.0f} map km)")


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "energy_lines.json"
    if not path.exists():
        return [("NOTE", "energy_lines.json not built (optional; run: python -m pipeline build energy_lines)")]
    doc = json.loads(path.read_text())
    bad = [f for f in doc.get("pipelines", []) + doc.get("power_lines", [])
           if not f.get("parts") or any(len(pt) < 4 or len(pt) % 2 for pt in f["parts"])]
    if bad:
        return [("FAIL", f"energy_lines.json: {len(bad)} features with malformed parts")]
    return [("PASS", f"energy_lines.json: {len(doc['pipelines'])} pipelines, {len(doc['power_lines'])} power lines "
                     f"({doc.get('vintage')})")]
