"""Wind turbines (wind.json): every turbine of the Canadian Wind Turbine Database placed on the map, grouped by wind
farm. The map draws each turbine with its rotor turning once zoomed in, one marker per farm further out.
"""

from __future__ import annotations

from collections import defaultdict

from ..core.geo import MapProjection
from ..core.store import load_interim, load_interim_payload, write_web
from ..core.hexgrid import HexGrid

REQUIRES = ["_world", "nrcan_wind"]
PRODUCES = ["wind.json"]
RULE = ("Every utility-scale wind turbine in Canada at its own position (Natural Resources Canada's Canadian Wind "
        "Turbine Database), grouped by wind farm; the rotor turns as decoration, not at measured speed.")


def build() -> None:
    world = load_interim("_world")
    proj, grid = MapProjection(**world["projection"]), HexGrid(**world["grid"])
    p = load_interim_payload("nrcan_wind")
    farms, turbines = {}, []
    for t in p["data"]["turbines"]:
        x, y = proj(t["lon"], t["lat"])
        if grid.cell_at(x, y) < 0:
            continue
        key = (t["project"], t["prov"])
        f = farms.get(key)
        if f is None:
            f = farms[key] = {"name": t["project"], "prov": t["prov"], "mw": t["project_mw"], "n": 0, "kw": 0.0,
                              "years": set(), "models": defaultdict(int), "rotor_m": t["rotor_m"], "hub_m": t["hub_m"], "sx": 0.0, "sy": 0.0}
        f["n"] += 1
        f["kw"] += t["kw"] or 0
        f["sx"] += x
        f["sy"] += y
        if t["year"]:
            f["years"].add(t["year"])
            f["years"].add(t.get("year_last") or t["year"])
        f["mw_pub"] = max(f.get("mw_pub") or 0, t["project_mw"] or 0)
        m = " ".join(x for x in (t["maker"], t["model"]) if x)
        f["models"][m] += 1
        f.setdefault("dims", {}).setdefault(m, (t["rotor_m"], t["hub_m"]))
        turbines.append((round(x, 2), round(y, 2), key))
    keys = list(farms)
    index = {k: i for i, k in enumerate(keys)}
    out_farms = []
    for k in keys:
        f = farms[k]
        ys = sorted(f["years"])
        model = max(f["models"], key=f["models"].get) if f["models"] else None
        rotor, hub = f.get("dims", {}).get(model, (f["rotor_m"], f["hub_m"]))  # the dimensions of that model
        # the project's published capacity where the database gives one, else the sum of its turbines' ratings
        out_farms.append({"name": f["name"], "prov": f["prov"], "mw": f["mw_pub"] or round(f["kw"] / 1000, 1), "turbines": f["n"],
                          "years": [ys[0], ys[-1]] if ys else None, "model": model, "models": len(f["models"]),
                          "rotor_m": rotor, "hub_m": hub, "x": round(f["sx"] / f["n"], 1), "y": round(f["sy"] / f["n"], 1)})
    rows = [[x, y, index[k]] for x, y, k in turbines]
    write_web("wind.json", {"version": 1, "vintage": p["vintage"], "sources": ["nrcan_wind"], "rule": RULE,
                            "farms": out_farms, "turbine_columns": ["x", "y", "farm"], "turbines": rows})
    print(f"    {len(rows)} turbines in {len(out_farms)} wind farms; {sum(f['mw'] or 0 for f in out_farms):,.0f} MW")


def check(web_dir):
    import json
    from pathlib import Path
    path = Path(web_dir) / "wind.json"
    if not path.exists():
        return [("NOTE", "wind.json not built (optional; run: python -m pipeline build wind)")]
    d = json.loads(path.read_text())
    bad = [t for t in d["turbines"] if not 0 <= t[2] < len(d["farms"])]
    return [("FAIL" if bad else "PASS", f"wind.json: {len(d['turbines'])} turbines, {len(d['farms'])} farms, "
             f"{path.stat().st_size / 1e3:.0f} kB" + (f"; {len(bad)} with a bad farm index" if bad else ""))]
