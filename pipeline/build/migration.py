"""Migration routes: the largest net flows of people between cities (CMAs and CAs), from table 17-10-0154.

For each pair of cities, the moves each way are summed over the table's July–June years; the net flow runs from the
city that lost people to the one that gained them. The ROUTES largest net flows become routes (an arrow between the
two cities' banners). Each city also gets its totals: people who moved in from, and out to, every other CMA/CA and
the areas outside them (so its net includes moves to and from small towns and the countryside).
"""

from __future__ import annotations

import json
import math
from collections import defaultdict
from pathlib import Path

from ..core.paths import WEB_DATA
from ..core.store import load_interim_payload, write_web

REQUIRES = ["statcan_migration", "cities.json"]
PRODUCES = ["migration.json"]

ROUTES = 40
RULE = ("The {n} largest net flows of people between census metropolitan areas and census agglomerations, "
        "{y0} to {y1} (July–June years, summed): for each pair of cities, moves one way minus moves the other way; the "
        "arrow points to the city that gained. Moves within and between provinces; international migration and moves "
        "within one metro area are not counted.")
NOTE = ("Statistics Canada estimates (table 17-10-0154), based mainly on the addresses of tax filers and their "
        "dependants from one year to the next (Quebec's moves within the province come from the Institut de la "
        "statistique du Québec). The arrow joins the two cities; it is not a travel route.")


def build() -> None:
    p = load_interim_payload("statcan_migration")
    m = p["data"]
    cities = {c["id"]: c for c in json.loads((WEB_DATA / "cities.json").read_text())}
    flows = m["flows"]
    years = m["years"]
    cid = lambda code: code.split(":")[1] if code.split(":")[0] in ("cma", "ca") else None

    tot = lambda d: sum(d.values())
    pair = defaultdict(lambda: [0, 0])  # (a, b) with a < b → [a→b, b→a]
    stats = defaultdict(lambda: {"in": 0, "out": 0})
    for o, dests in flows.items():
        for d, by_year in dests.items():
            n = tot(by_year)
            co, cd = cid(o), cid(d)
            if co in cities:
                stats[co]["out"] += n
            if cd in cities:
                stats[cd]["in"] += n
            if co in cities and cd in cities:
                a, b = sorted((co, cd))
                pair[(a, b)][0 if co == a else 1] += n
    routes = []
    for (a, b), (ab, ba) in pair.items():
        if ab == ba:
            continue
        src, dst, gross_fwd, gross_back = (a, b, ab, ba) if ab > ba else (b, a, ba, ab)
        ca, cb = cities[src], cities[dst]
        sa, sb = set(ca["states"]), set(cb["states"])
        # A city that spans two provinces (Ottawa – Gatineau, Lloydminster, Campbellton, Hawkesbury) makes some of the
        # moves cross a border and some not: the table has no split, so such a route is "mixed".
        kind = "inter" if not sa & sb else "intra" if len(sa) == len(sb) == 1 else "mixed"
        routes.append({"from": src, "to": dst, "net": gross_fwd - gross_back, "forward": gross_fwd, "back": gross_back,
                       "kind": kind,
                       "dist_km": round(math.hypot(ca["x"] - cb["x"], ca["y"] - cb["y"]))})
    routes.sort(key=lambda r: -r["net"])
    routes = routes[:ROUTES]
    for k, r in enumerate(routes, 1):
        r["rank"] = k
    y0, y1 = years[0], years[-1]
    out_cities = {c: {**s, "net": s["in"] - s["out"]} for c, s in sorted(stats.items())}
    write_web("migration.json", {
        "version": 1, "vintage": p["vintage"], "years": years, "sources": ["statcan_migration"],
        "rule": RULE.format(n=ROUTES, y0=y0, y1=y1), "note": NOTE,
        "routes": routes, "cities": out_cities})
    inter = sum(r["kind"] == "inter" for r in routes)
    print(f"    {len(routes)} routes ({inter} between provinces), largest {routes[0]['from']}→{routes[0]['to']} "
          f"net {routes[0]['net']:,}; {len(out_cities)} cities with totals")


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "migration.json"
    if not path.exists():
        return [("NOTE", "migration.json not built (optional; run: python -m pipeline build migration)")]
    doc = json.loads(path.read_text())
    cpath = Path(web_dir) / "cities.json"
    ids = {c["id"] for c in json.loads(cpath.read_text())} if cpath.exists() else None
    probs = []
    for r in doc.get("routes", []):
        if ids is not None and (r["from"] not in ids or r["to"] not in ids):
            probs.append(f"route {r.get('rank')}: unknown city")
        if not (r["net"] == r["forward"] - r["back"] and r["net"] > 0):
            probs.append(f"route {r.get('rank')}: net must be forward − back and positive")
    nets = [r["net"] for r in doc.get("routes", [])]
    if nets != sorted(nets, reverse=True):
        probs.append("routes are not ranked by net flow")
    if probs:
        return [("FAIL", f"migration.json: {p}") for p in probs[:10]]
    return [("PASS", f"migration.json: {len(nets)} routes, {len(doc.get('cities', {}))} cities ({doc.get('vintage')})")]
