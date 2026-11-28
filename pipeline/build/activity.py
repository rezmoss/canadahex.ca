"""What is happening now, and how busy the docks are (activity.json), for the ambient animation:

* hotspots: satellite fire detections in the last 24 hours before the build (CWFIS), placed on the map: a flicker and
  a smoke plume at each (several detections in one hex count once, with their total fire radiative power).
* aurora: NOAA's OVATION forecast of the chance of visible aurora overhead, per hex (the 1° cells averaged), for
  the shimmer over the north; with the Kp index.
* quakes: earthquakes located by Earthquakes Canada in the 30 days before the build, for a ripple at each.
* ports: each port authority's latest annual cargo tonnage (their own reports): ships leave busier ports more often.
* fishing: commercial sea-fisheries landings by province (DFO): the share of fishing boats off each coast, and their
  kind (lobster and crab boats where shellfish lead, trawlers for groundfish, seiners for herring and other pelagics).
"""

from __future__ import annotations

import datetime as dt
import json
import math
from collections import defaultdict

from ..core.geo import MapProjection
from ..core.hexgrid import HexGrid
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["_world", "cwfis_hotspots", "swpc_aurora", "nrcan_earthquakes", "port_tonnage", "dfo_landings", "infrastructure.json"]
PRODUCES = ["activity.json"]

RULE = ("Fires and smoke at the satellite fire hotspots of the last 24 hours; northern lights where NOAA's forecast gives "
        "a chance of aurora overhead in a dark sky; a ripple at each earthquake (and mining or suspected induced event) "
        "of the last 30 days, blasts left out; ships leaving ports with a published tonnage as often as its square "
        "root; fishing boats placed off each province in proportion to its landings, their gear after its most "
        "valuable species. The animation is a decorative proxy, not fleet or traffic counts.")


def sun_elevation(lon: float, lat: float, when: dt.datetime) -> float:
    """Solar elevation in degrees (NOAA's low-precision formulas; good to a fraction of a degree)."""
    day = when.timetuple().tm_yday
    hour = when.hour + when.minute / 60
    g = 2 * math.pi / 365 * (day - 1 + (hour - 12) / 24)
    decl = (0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g) - 0.006758 * math.cos(2 * g)
            + 0.000907 * math.sin(2 * g) - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g))
    eqt = 229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g) - 0.014615 * math.cos(2 * g)
                    - 0.040849 * math.sin(2 * g))
    tst = hour * 60 + eqt + 4 * lon  # true solar time, minutes
    ha = math.radians(tst / 4 - 180)
    phi = math.radians(lat)
    cz = math.sin(phi) * math.sin(decl) + math.cos(phi) * math.cos(decl) * math.cos(ha)
    return 90 - math.degrees(math.acos(max(-1, min(1, cz))))


def build() -> None:
    world = load_interim("_world")
    proj = MapProjection(**world["projection"])
    grid = HexGrid(**world["grid"])

    hs = load_interim_payload("cwfis_hotspots")
    by_cell = defaultdict(lambda: {"n": 0, "frp": 0.0, "x": 0.0, "y": 0.0})
    for h in hs["data"]["hotspots"]:
        x, y = proj(h["lon"], h["lat"])
        c = grid.cell_at(x, y)
        if c < 0:
            continue
        b = by_cell[c]
        b["n"] += 1
        b["frp"] += h.get("frp") or 0
        b["x"] += x
        b["y"] += y
    fires = [{"cell": c, "x": round(b["x"] / b["n"], 1), "y": round(b["y"] / b["n"], 1), "n": b["n"], "frp": round(b["frp"], 1)}
             for c, b in sorted(by_cell.items())]

    au = load_interim_payload("swpc_aurora")
    when = dt.datetime.strptime(au["data"]["forecast"][:16], "%Y-%m-%dT%H:%M").replace(tzinfo=dt.timezone.utc)
    sums = defaultdict(list)
    where = {}
    for lon, lat, prob in au["data"]["cells"]:
        x, y = proj(lon, lat)
        c = grid.cell_at(x, y)
        if c >= 0:
            sums[c].append(prob)  # zeros too: average first, threshold after
            where.setdefault(c, (lon, lat))
    # Aurora is only seen in a dark sky: keep the hexes where the sun is at least 6° below the horizon at the
    # forecast time (civil twilight over).
    aurora = []
    for c, v in sorted(sums.items()):
        mean = sum(v) / len(v)
        if mean >= 3 and sun_elevation(*where[c], when) < -6:
            aurora.append([c, round(mean, 1)])

    eq = load_interim_payload("nrcan_earthquakes")
    quakes = []
    for e in eq["data"]["events"]:
        x, y = proj(e["lon"], e["lat"])
        if grid.cell_at(x, y) < 0:
            continue
        if e["kind"] == "blast":  # quarry and construction blasts are not earthquakes: left out
            continue
        quakes.append({"x": round(x, 1), "y": round(y, 1), "mag": e["mag"], "mag_type": e["mag_type"], "time": e["time"],
                       "depth": e["depth"], "place": e["place"], "kind": e["kind"], "suspected": e["suspected"]})

    infra = json.loads((WEB_DATA / "infrastructure.json").read_text())
    known = {p["id"] for p in infra.get("ports", [])}
    tons = load_interim("port_tonnage")["ports"]
    ports = {p["id"]: {"tonnes": p.get("tonnes"), "year": p.get("year"), "source": p.get("source")} for p in tons if p["id"] in known}
    missing = sorted({p["id"] for p in tons} - known)

    fl = load_interim_payload("dfo_landings")
    fishing = {k: {"tonnes": v["tonnes"], "value": v["value"], "groups": v["groups"], "top_species": v.get("top_species")}
               for k, v in fl["data"]["provinces"].items()}

    write_web("activity.json", {
        "version": 1, "rule": RULE,
        "sources": ["cwfis_hotspots", "swpc_aurora", "nrcan_earthquakes", "port_tonnage", "dfo_landings"],
        "hotspots": {"fetched": hs["data"]["fetched"], "count": len(hs["data"]["hotspots"]), "cells": fires},
        "aurora": {"forecast": au["data"]["forecast"], "kp": au["data"]["kp"], "kp_time": au["data"]["kp_time"],
                   "rule": "Chance of aurora overhead, averaged over the hex, where the sky is dark (sun 6° or more below the "
                           "horizon) at the forecast time; drawn from 4%.", "cells": aurora},
        "quakes": {"vintage": eq["vintage"], "events": quakes},
        "ports": ports, "fishing": {"year": fl["data"]["year"], "provinces": fishing}})
    print(f"    {len(fires)} fire hexes ({len(hs['data']['hotspots'])} hotspots, {hs['data']['fetched']}); aurora on "
          f"{len(aurora)} hexes (Kp {au['data']['kp']}); {len(quakes)} quakes; {sum(1 for p in ports.values() if p['tonnes'])} "
          f"ports with tonnage{'; not on the map: ' + ', '.join(missing) if missing else ''}; fishing {sorted(fishing)}")


def check(web_dir) -> list[tuple[str, str]]:
    import datetime as dt
    from pathlib import Path
    path = Path(web_dir) / "activity.json"
    if not path.exists():
        return [("NOTE", "activity.json not built (optional; run: python -m pipeline build activity)")]
    doc = json.loads(path.read_text())
    fetched = dt.datetime.strptime(doc["hotspots"]["fetched"], "%Y-%m-%d %H:%M UTC").replace(tzinfo=dt.timezone.utc)
    age = (dt.datetime.now(dt.timezone.utc) - fetched).days
    out = [("PASS" if age <= 7 else "WARN", f"activity.json: hotspots fetched {doc['hotspots']['fetched']} ({age} days ago); "
            f"{len(doc['hotspots']['cells'])} fire hexes, aurora on {len(doc['aurora']['cells'])} hexes, "
            f"{len(doc['quakes']['events'])} quakes" + ("" if age <= 7 else "; refresh: python -m pipeline fetch "
            "cwfis_hotspots swpc_aurora nrcan_earthquakes --force, then build activity --force"))]
    out.append(("NOTE", f"activity.json: {sum(1 for p in doc['ports'].values() if p['tonnes'])} ports with tonnage; "
                        f"fishing landings {doc['fishing']['year']} for {', '.join(sorted(doc['fishing']['provinces']))}"))
    return out
