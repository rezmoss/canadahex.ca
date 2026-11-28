"""Military layer: Canadian Armed Forces properties as forts, the largest ranges as restricted ground, serving members
and veterans by province (2021 Census), and the Encampment rule for cities. Writes web/data/military.json (loaded
eagerly, so kept small).

* Installations: the National Defence properties of the Directory of Federal Real Property whose primary use is
  "Military" (the Coast Guard sites the department took over in 2025 are filed under other uses and left out). The
  DFRP has a point and a land area per property, no boundary and no headcount, so the `tier` comes from land area
  and service, plus a short published list of flagship bases (CFB Esquimalt, CFB Halifax ...), flagged `curated`.
  Reserve armouries and naval reserve divisions are never 'major'. Small properties (under 1 km²) that share a hex
  and service with a larger installation are folded into it (`parts`).
* Ranges: the largest properties (air weapons ranges, training areas), drawn as restricted ground. With no outline
  published, a range covers a disk of hexes around its point sized by its land area.
* Provinces: residents currently serving in the Canadian Armed Forces and veterans (2021 Census, by residence).
  No open table of defence spending by province exists, so `spending` is null.
* Cities: the Encampment tier from installations in the CMA/CA plus serving residents.

Also home to `Locator` (lon/lat → map km, Canadian land cell, census division, CMA/CA), shared with wonders.py.
The contract vocabulary of the US original is kept: "state" = province or territory, "county" = census division
(CDUID), "cbsa" = CMA/CA id from cities.json.
"""

from __future__ import annotations

import json
import math
import re
from collections import Counter, defaultdict
from pathlib import Path

from ..core.geo import MapProjection, Shape, ShapeIndex
from ..core.hexgrid import HexGrid
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["_world", "dnd_property", "statcan_military", "statcan_boundaries", "cities.json"]
PRODUCES = ["military.json"]

COMPONENTS = [
    {"id": "army", "name": "Canadian Army", "codes": ["army"]},
    {"id": "navy", "name": "Royal Canadian Navy", "codes": ["navy"]},
    {"id": "air_force", "name": "Royal Canadian Air Force", "codes": ["air_force"]},
    {"id": "army_reserve", "name": "Army Reserve (armouries)", "codes": ["army_reserve"]},
    {"id": "navy_reserve", "name": "Naval Reserve (divisions)", "codes": ["navy_reserve"]},
    {"id": "other", "name": "Joint and other (CF stations, radar and communications sites)", "codes": ["other"]},
]
COMPONENT_IDS = [c["id"] for c in COMPONENTS]
SHORT = {"army": "army", "navy": "rcn", "air_force": "rcaf", "army_reserve": "res", "navy_reserve": "nres",
         "other": "caf"}  # id suffixes
RESERVE = {"army_reserve", "navy_reserve"}
NAVAL = {"navy", "navy_reserve"}
STATUSES = ["act", "semi", "care", "clsd", "excs"]  # "act", or "care" for a former base still held
TIERS = ["major", "base", "site"]

MAJOR_KM2 = 100.0  # 10,000 ha
BASE_KM2 = 10.0
PARCEL_KM2 = 1.0
HA_PER_KM2 = 100.0
USE = "Military"

# Flagship bases: the main Canadian Forces Bases and stations, which hold far more people than their land suggests
# (fleet bases, wings) or whose DFRP name is not their base name. Editorial: DND publishes no per-base headcount to
# rank them by. (DFRP property number, current name, service)
FLAGSHIPS = [
    ("17403", "CFB Esquimalt", "navy"), ("02919", "CFB Halifax", "navy"),
    ("09540", "CFB Trenton", "air_force"), ("15684", "CFB Cold Lake", "air_force"),
    ("07930", "CFB Bagotville", "air_force"), ("12579", "CFB Winnipeg", "air_force"),
    ("02717", "CFB Greenwood", "air_force"), ("17970", "CFB Comox", "air_force"),
    ("02863", "CFB Shearwater", "air_force"), ("01822", "CFB Goose Bay", "air_force"),
    ("13820", "CFB Moose Jaw", "air_force"), ("11378", "CFB North Bay", "air_force"),
    ("11347", "CFB Petawawa", "army"), ("05906", "CFB Valcartier", "army"), ("15531", "CFB Edmonton", "army"),
    ("04089", "CFB Gagetown", "army"), ("09406", "CFB Kingston", "army"), ("12448", "CFB Shilo", "army"),
    ("15305", "CFB Wainwright", "army"), ("14976", "CFB Suffield", "army"), ("14121", "CFB Dundurn", "army"),
    ("11022", "CFB Borden", "army"), ("07221", "CFB Montreal", "army"), ("06679", "Saint-Jean Garrison", "army"),
    ("58321", "CFB Ottawa", "other"), ("20247", "CFS Alert", "other"),
]
# One installation filed as several DFRP properties: child property number → the property it belongs to.
ALIASES = {
    "15730": "14876",  # the Alberta half of the Cold Lake Air Weapons Range (DFRP: "Military Facility Site")
    "15304": "15305",  # the Wainwright training area (DFRP: "Training Site", Wainwright)
    "12439": "12448",  # the Shilo training area (DFRP: "Training Site", Shilo)
    "69634": "09540",  # CFB Trenton North
    "09407": "09406",  # CFB Kingston Vimy Barracks
    "69674": "58321",  # CFB Ottawa South
}
ALIAS_TEXT = ("the Alberta half of the Cold Lake Air Weapons Range, the Wainwright and Shilo training areas, and the "
              "second sites of CFB Trenton, CFB Kingston and CFB Ottawa are folded into their base")

# DFRP names that describe a kind of site rather than name it: shown with the DFRP place name in brackets.
GENERIC = re.compile(r"^(Military (Facility Site|Operations Facility|Training (Area|Site)|Camp|Base)|Training "
                     r"(Area|Site)|Private Married Quarters|Parking|Vehicle Parking|Water Lot|Warehouse Storage|"
                     r"Rifle Range|Range|Camp Site|Garrison Site|Monument|Armoury|Airport|Radar Site|Radio Station "
                     r"Site|Transmitter Site|Receiver Site|Cadet Camp|Survival Camp)$", re.I)
# Generic names that say nothing about the service: they take the service of a flagship base in the same hex.
INHERIT = re.compile(r"^(Military (Facility Site|Operations Facility|Training (Area|Site)|Camp|Base)|Training "
                     r"(Area|Site)|Private Married Quarters|Parking|Vehicle Parking|Water Lot|Warehouse Storage|"
                     r"Camp Site|Garrison Site|Monument)$", re.I)
FORMER = re.compile(r"^Former\b", re.I)  # former bases the department still holds: shown muted (status "care")
SERVICE_RULES = [  # (component, pattern), first match wins
    ("navy", re.compile(r"\bHMCS (Dockyard|Naden)\b|Dockyard|\bNaval (Armament|Radio|Engineering|Facility)|\bCFAD\b|"
                        r"Degaussing|Seaward Defence|Fleet", re.I)),
    ("navy_reserve", re.compile(r"^HMCS\b|Naval Reserve", re.I)),
    ("army_reserve", re.compile(r"Armou?r(y|ies)|Militia|Reserve", re.I)),
    ("air_force", re.compile(r"\bWing\b|Air Weapons Range|Tactical Air|Bombing Range|\bAir(port|field| Base)\b|"
                             r"Hangar|Radar|Tacan|\bILS\b|Beacon|Marker Site|Semi Automatic Ground|Goose Bay|"
                             r"Cold Lake|Trenton|Comox|Greenwood|Bagotville|Winnipeg|Moose Jaw|North Bay|Shearwater",
                             re.I)),
    ("other", re.compile(r"^CFS\b|Canadian Forces Station|Radio|Transmitter|Receiver|HF/DF|Communications|"
                         r"Operations Facility|College|Staff College|Medical|Headquarters", re.I)),
]
SERVICE_RULE = ("The service comes from the property name: the flagship list first; then generic names (Military "
                "Facility Site, Training Area, Private Married Quarters ...) take the service of a flagship base in the same hex; "
                "then keywords: dockyards, naval depots and HMCS Dockyard/Naden → Navy; other HMCS units and naval "
                "reserve sites → Naval Reserve; armouries and militia sites → Army Reserve; wings, air weapons and "
                "bombing ranges, airfields, radar, navigation aids and the names of the air bases (Goose Bay, Cold "
                "Lake, Trenton, Comox, Greenwood, Bagotville, Winnipeg, Moose Jaw, North Bay, Shearwater) → Air "
                "Force; CF stations, radio, transmitter and receiver sites, operations facilities (mostly radar sites "
                "in the North), colleges and headquarters → joint and other; everything else → Army.")

TIER_RULE = (f"No per-installation headcount is published, so size comes from the DFRP land area and service: "
             f"'major' = a Regular Force site (Army, Navy, Air Force, or joint) with at least {MAJOR_KM2:.0f} km² "
             f"(10,000 ha), or one of {len(FLAGSHIPS)} flagship bases picked by this project (fleet bases, wings, "
             f"the main army bases and CFS Alert; flagged curated); 'base' = any other Regular Force site of at least "
             f"{PARCEL_KM2:g} km², or a reserve armoury or naval reserve division of at least {BASE_KM2:.0f} km² "
             f"(reserve sites are never 'major'); 'site' = everything else. Properties under {PARCEL_KM2:g} km² that "
             f"share a hex and service with a larger installation are folded into the nearest one and listed as its "
             f"parts; {ALIAS_TEXT}.")
NAME_RULE = ("Names follow the DFRP except the flagship bases, which carry their base name (DFRP 'HMCS Dockyard' is "
             "CFB Esquimalt, 'HMCS Scotian/Dockyard Site' CFB Halifax, 'Military Base' (Saguenay) CFB Bagotville, "
             "'Garnison Montréal' CFB Montreal, 'CFB Winnipeg - North Site' CFB Winnipeg ...); the DFRP name is kept "
             "alongside as name_dfrp. Generic DFRP names (Military Facility Site, Training Area ...) are shown with "
             "the DFRP place name in brackets.")

RANGES_N = 30
RANGE_MIN_KM2 = 200.0
RANGE_RULE = (f"The {RANGES_N} largest National Defence properties (by DFRP land area, at least "
              f"{RANGE_MIN_KM2:.0f} km²; the parts of one base summed). The DFRP publishes a point, not an outline, "
              "so a range is drawn on the Canadian land hexes nearest its point (the area-weighted centre of its "
              "parts), as many as its area fills (a hex is about 1,600 km², at least one): the disk shows the size, "
              "not the true shape or position of the ground. A range's province is its installation's province.")

AF_SHARE_MIN, AF_COUNT_MIN, AF_COUNT_SHARE, FORTRESS_SHARE = 0.01, 2000, 0.003, 0.03
TIER_WEIGHT = {"major": 4, "base": 1, "site": 0}
CITY_RULE = ("A city gets an Encampment when (a) a non-reserve National Defence installation of tier 'major' or "
             "'base' lies inside its CMA/CA (or on one of its hexes), or one of the restricted ranges covers one of "
             "its hexes, and (b) residents currently serving in the Canadian Armed Forces (Regular Force or Primary "
             "Reserve; 2021 Census table 98-10-0141, by place of residence) are at least "
             f"{AF_SHARE_MIN:.0%} of the population 17 and over, or at least {AF_COUNT_MIN:,} and at least "
             f"{AF_COUNT_SHARE:.1%}. Tier: 'fortress' at {FORTRESS_SHARE:.0%} or more, otherwise 'garrison'. 'naval' "
             "when the city holds a major Navy installation (a fleet base: CFB Esquimalt, CFB Halifax), or when its "
             "qualifying Navy installations outweigh its Army and Air Force ones (joint sites not "
             "counted), counting a "
             f"'major' installation as {TIER_WEIGHT['major']} and a 'base' as 1.")

CAVEATS = ("Installations: National Defence properties in the Directory of Federal Real Property with primary use "
           "'Military' (points and land areas; no outlines, no headcount), so bases are sized by land, plus a short "
           "curated list of flagship bases. Leased training land counts with the base it serves. Serving members "
           "and veterans are 2021 Census counts of residents 17 and over by place of residence (Regular Force and "
           "Primary Reserve together, not split by service), not posted strength by base. No open table of defence "
           "spending by province is published, so spending is left empty.")


# --- shared geography ----------------------------------------------------------------


class Locator:
    """lon/lat → (x, y, Canadian land cell) and map km → census division / CMA-CA id / province abbr."""

    def __init__(self, world: dict):
        self.world = world
        self.proj = MapProjection(**world["projection"])
        self.grid = HexGrid(**world["grid"])
        self.owner = world["owner"]
        bounds = load_interim("statcan_boundaries")
        abbr_of = {s["fips"]: s["abbr"] for s in bounds["states"]}
        self.abbrs = [abbr_of.get(f) for f in world["states"]]
        self.mapped = {a for a in self.abbrs if a}
        self.state_names = {s["name"].upper(): s["abbr"] for s in bounds["states"]}
        self.abbr_by_fips = abbr_of
        keep = self.county_set = set(world["counties"])
        self.county_ids, shapes = [], []
        for c in bounds["counties"]:
            if c["geoid"] in keep:
                self.county_ids.append(c["geoid"])
                shapes.append(Shape([[self.proj(lon, lat) for lon, lat in ring] for ring in c["rings"]]))
        self.county_index = ShapeIndex(shapes, 100.0)
        self.counties_by_name = bounds["counties"]
        cities = json.loads((WEB_DATA / "cities.json").read_text())
        self.cities = {c["id"]: c for c in cities}
        parts = defaultdict(list)
        for m in bounds["metros"]:
            if m["id"] in self.cities:
                parts[m["id"]].append(m)
        self.metro_ids = list(parts)
        self.metro_index = ShapeIndex([Shape([[self.proj(lon, lat) for lon, lat in r] for p in ps for r in p["rings"]])
                                       for ps in parts.values()], 60.0)

    def land_cell(self, x: float, y: float, rings: int = 1) -> int:
        """The Canadian land cell at x/y, else the nearest one within `rings` rings; -1 if none."""
        cell = self.grid.cell_at(x, y)
        if cell < 0:
            return -1
        if self.owner[cell] >= 0:
            return cell
        seen, frontier = {cell}, [cell]
        for _ in range(rings):
            ring = [n for c in frontier for n in self.grid.neighbours(c) if n not in seen]
            seen.update(ring)
            land = [n for n in ring if self.owner[n] >= 0]
            if land:
                return min(land, key=lambda n: _d2(self.grid.center(*self.grid.col_row(n)), (x, y)))
            frontier = ring
        return -1

    def place(self, lon: float, lat: float, rings: int = 1):
        x, y = self.proj(lon, lat)
        return x, y, self.land_cell(x, y, rings)

    def county_at(self, x: float, y: float, cell: int | None = None) -> str | None:
        k = self.county_index.locate(x, y)
        if k >= 0:
            return self.county_ids[k]
        if cell is not None and cell >= 0 and self.world["county"][cell] >= 0:  # just offshore: the hex's division
            return self.world["counties"][self.world["county"][cell]]
        return None

    def cbsa_at(self, x: float, y: float) -> str | None:
        k = self.metro_index.locate(x, y)
        return self.metro_ids[k] if k >= 0 else None

    def state_of(self, county: str | None, cell: int, filed: str | None = None) -> str | None:
        """The filed province if it is mapped, else the division's province, else the cell owner's."""
        if filed and filed in self.mapped:
            return filed
        if county and self.abbr_by_fips.get(county[:2]) in self.mapped:
            return self.abbr_by_fips[county[:2]]
        return self.abbrs[self.owner[cell]] if cell >= 0 and self.owner[cell] >= 0 else None

    def covered_cells(self, shapes: list[Shape]) -> list[int]:
        """Canadian land cells whose centre lies inside any of the shapes."""
        g, out = self.grid, set()
        dy = 1.5 * g.radius
        for s in shapes:
            x0, y0, x1, y1 = s.bbox
            for row in range(max(0, int(y0 / dy) - 1), min(g.rows, int(y1 / dy) + 2)):
                for col in range(g.cols):
                    cx, cy = g.center(col, row)
                    if x0 <= cx <= x1 and y0 <= cy <= y1 and s.contains(cx, cy):
                        idx = g.index(col, row)
                        if self.owner[idx] >= 0:
                            out.add(idx)
        return sorted(out)

    def disk_cells(self, x: float, y: float, n: int, max_rings: int = 6) -> list[int]:
        """The n Canadian land cells whose centres are nearest x/y (searched within max_rings of its hex)."""
        start = self.grid.cell_at(x, y)
        if start < 0:
            return []
        seen, frontier, cand = {start}, [start], [start]
        for _ in range(max_rings):
            frontier = [m for c in frontier for m in self.grid.neighbours(c) if m not in seen and not seen.add(m)]
            cand += frontier
        land = [c for c in cand if self.owner[c] >= 0]
        land.sort(key=lambda c: _d2(self.grid.center(*self.grid.col_row(c)), (x, y)))
        return sorted(land[:n])

    @property
    def hex_km2(self) -> float:
        return 1.5 * math.sqrt(3) * self.grid.radius ** 2

    def settle(self, x: float, y: float, cell: int) -> tuple[float, float]:
        """Rounded x/y, moved to the cell centre when the point is not inside its cell (snapped offshore sites)."""
        x, y = round(x, 1), round(y, 1)
        if self.grid.cell_at(x, y) != cell:
            x, y = (round(v, 1) for v in self.grid.center(*self.grid.col_row(cell)))
        return x, y


def _d2(a, b) -> float:
    return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:48] or "site"


# --- installations and ranges ------------------------------------------------------------


def _service(name: str) -> str | None:
    for comp, rx in SERVICE_RULES:
        if rx.search(name):
            return comp
    return None


def _tier(area: float | None, comp: str, flagship: bool) -> str:
    if comp in RESERVE:
        return "base" if area is not None and area >= BASE_KM2 else "site"
    if flagship or (area is not None and area >= MAJOR_KM2):
        return "major"
    return "base" if area is not None and area >= PARCEL_KM2 else "site"


def _display(p: dict) -> str:
    name = p["name"] or "Defence site"
    place = (p.get("place") or "").strip()
    if GENERIC.match(name) and place and place.upper() not in (p.get("province") or "").upper():
        return f"{name} ({place})"
    return name


def installations(loc: Locator, props: list[dict]):
    flag = {n: (name, comp) for n, name, comp in FLAGSHIPS}
    dropped = Counter()
    rows = []
    for p in props:
        if p["use"] != USE:
            continue
        if p["lat"] is None or p["lon"] is None:
            dropped["no location in the DFRP"] += 1
            continue
        x, y, cell = loc.place(p["lon"], p["lat"], rings=2)
        if cell < 0:
            dropped["off the map"] += 1
            continue
        rows.append((p, x, y, cell))
    flags_by_cell = defaultdict(list)  # cell → [(x, y, service)] of the flagship bases in it
    for p, x, y, cell in rows:
        if p["number"] in flag:
            flags_by_cell[cell].append((x, y, flag[p["number"]][1]))

    def flagship_service(cell, x, y):
        near = flags_by_cell.get(cell)
        return min(near, key=lambda f: _d2(f[:2], (x, y)))[2] if near else None

    out, ids, by_num = [], Counter(), {}
    for p, x, y, cell in rows:
        num = p["number"]
        curated = num in flag
        if curated:
            name, comp = flag[num]
        else:
            name = _display(p)
            inherited = flagship_service(cell, x, y) if INHERIT.match(p["name"] or "") else None
            comp = inherited or _service(p["name"] or "") or "army"
        area = round(p["area_ha"] / HA_PER_KM2, 3) if p.get("area_ha") else None
        area = float(f"{area:.3g}") if area else None
        county = loc.county_at(x, y, cell)
        base_id = slug(name)[:40].rstrip("-") + "-" + SHORT[comp]
        ids[base_id] += 1
        xs, ys = loc.settle(x, y, cell)
        rec = {
            "id": base_id if ids[base_id] == 1 else f"{base_id}-{ids[base_id]}",
            "name": name, "component": comp, "joint": False,
            "status": "care" if FORMER.match(p["name"] or "") else "act", "tier": None,
            "curated": curated, "area_km2": area, "cells": None, "x": xs, "y": ys, "cell": cell, "county": county,
            "cbsa": loc.cbsa_at(x, y), "state": loc.state_of(county, cell),
            "state_filed": loc.state_names.get((p.get("province") or "").upper()),
            "dfrp": num, "_x": x, "_y": y, "_own": area or 0.0,
        }
        rec["_gx"], rec["_gy"] = loc.proj(*p["centre"]) if p.get("centre") else (x, y)
        if name != p["name"] and curated:
            rec["name_dfrp"] = p["name"]
        out.append(rec)
        by_num[num] = rec
    missing = [n for n, _, _ in FLAGSHIPS if n not in by_num]
    if missing:
        print(f"    WARNING: flagship properties not found in the DFRP: {missing}")

    # fold: aliases first, then small parcels sharing a hex and service with a larger installation
    parent_of = {}
    for child, head in ALIASES.items():
        if child in by_num and head in by_num:
            parent_of[child] = by_num[head]
    by_cell = defaultdict(list)
    for i in out:
        if i["dfrp"] not in parent_of:
            by_cell[(i["cell"], i["component"])].append(i)
    for group in by_cell.values():
        big = [i for i in group if i["curated"] or (i["area_km2"] or 0) >= PARCEL_KM2]
        if not big:
            continue
        for i in group:
            if i not in big:
                parent_of[i["dfrp"]] = min(big, key=lambda h: _d2((h["_x"], h["_y"]), (i["_x"], i["_y"])))
    parts_xy = defaultdict(list)
    for i in out:
        head = parent_of.get(i["dfrp"])
        if head is None:
            continue
        head.setdefault("parts", []).append(i["name"])
        if i["area_km2"]:
            head["area_km2"] = float(f"{(head['area_km2'] or 0) + i['area_km2']:.3g}")
            parts_xy[head["dfrp"]].append((i["area_km2"], i["_gx"], i["_gy"]))
        if i["component"] != head["component"]:
            comps = head.setdefault("components", [head["component"]])
            if i["component"] not in comps:
                comps.append(i["component"])
    kept = [i for i in out if i["dfrp"] not in parent_of]
    for i in kept:
        if "parts" in i:
            i["parts"].sort()
        i["tier"] = _tier(i["area_km2"], i["component"], i["curated"])
        # the area-weighted centre of the installation and its parts (where its ground is)
        pts = [(i["_own"], i["_gx"], i["_gy"])] + parts_xy[i["dfrp"]]
        w = sum(a for a, _, _ in pts)
        i["_cx"], i["_cy"] = ((sum(a * x for a, x, _ in pts) / w, sum(a * y for a, _, y in pts) / w) if w
                              else (i["_x"], i["_y"]))
    dropped["folded into a larger installation"] = len(parent_of)
    kept.sort(key=lambda i: (TIERS.index(i["tier"]), -(i["area_km2"] or 0), i["name"]))
    return kept, dropped


def ranges(loc: Locator, inst: list[dict]) -> list[dict]:
    cand = [i for i in inst if (i["area_km2"] or 0) >= RANGE_MIN_KM2]
    cand.sort(key=lambda i: -i["area_km2"])
    out = []
    for i in cand[:RANGES_N]:
        n = max(1, round(i["area_km2"] / loc.hex_km2))
        cells = loc.disk_cells(i["_cx"], i["_cy"], n) or [i["cell"]]
        i["cells"] = cells
        states = Counter(loc.abbrs[loc.owner[c]] for c in cells)
        out.append({"id": i["id"], "name": i["name"], "component": i["component"], "area_km2": i["area_km2"],
                    "cells": cells, "state": i["state"] or states.most_common(1)[0][0],
                    "hex_state": states.most_common(1)[0][0], "installation": i["id"],
                    **({"components": i["components"]} if i.get("components") else {})})
    return out


# --- provinces ----------------------------------------------------------------------------


def _personnel(rec: dict | None) -> dict | None:
    if not rec or rec.get("serving") is None:
        return None
    serving = rec["serving"]
    return {"active": {"army": None, "navy": None, "air_force": None, "total": serving},
            "guard_reserve": {"total": None}, "civilian": {"total": None}, "total": serving}


def _census(rec: dict | None) -> dict | None:
    if not rec:
        return None
    pop, vu = rec.get("population_17"), rec.get("veteran_universe")
    return {"serving": rec.get("serving"), "veterans": rec.get("veterans"), "population_17": pop,
            "serving_share": round(rec["serving"] / pop, 4) if rec.get("serving") is not None and pop else None,
            "veteran_share": round(rec["veterans"] / vu, 4) if rec.get("veterans") is not None and vu else None}


def states_block(loc: Locator, geos: dict) -> dict:
    out = {}
    for fips, abbr in sorted(loc.abbr_by_fips.items(), key=lambda kv: kv[1]):
        rec = geos.get(f"pr:{fips}")
        out[abbr] = {"personnel": _personnel(rec), "spending": None, "census": _census(rec)}
    return out


# --- cities -------------------------------------------------------------------------------


def cities_block(loc: Locator, inst: list[dict], rngs: list[dict], geos: dict) -> dict:
    by_city = defaultdict(list)
    cell_city = defaultdict(set)
    for cid, city in loc.cities.items():
        for c in city.get("footprint") or [city["cell"]]:
            cell_city[c].add(cid)
    for i in inst:
        if i["component"] in RESERVE or i["tier"] == "site":
            continue
        cids = ({i["cbsa"]} if i["cbsa"] else set()) | cell_city.get(i["cell"], set())
        for cid in cids:
            by_city[cid].append(i)
    inst_by_id = {i["id"]: i for i in inst}
    range_cells = {c: r for r in rngs for c in r["cells"]}
    out = {}
    for cid, city in loc.cities.items():
        sites = list(by_city.get(cid, []))
        for c in city.get("footprint") or []:
            r = range_cells.get(c)
            if r and inst_by_id.get(r["installation"]) and inst_by_id[r["installation"]] not in sites:
                sites.append(inst_by_id[r["installation"]])
        if not sites:
            continue
        rec = geos.get(f"{'cma' if city.get('metro') else 'ca'}:{cid}") or {}
        af, pop = rec.get("serving"), rec.get("population_17")
        if af is None or not pop:
            continue
        share = af / pop
        if share < AF_SHARE_MIN and not (af >= AF_COUNT_MIN and share >= AF_COUNT_SHARE):
            continue
        sites.sort(key=lambda i: (TIERS.index(i["tier"]), -(i["area_km2"] or 0)))
        naval = sum(TIER_WEIGHT[i["tier"]] for i in sites if i["component"] in NAVAL)
        land_air = sum(TIER_WEIGHT[i["tier"]] for i in sites if i["component"] not in NAVAL and i["component"] != "other")
        out[cid] = {"tier": "fortress" if share >= FORTRESS_SHARE else "garrison", "armed_forces": int(af),
                    "share": round(share, 4), "naval": naval > land_air or any(i["component"] == "navy" and i["tier"] == "major" for i in sites),
                    "installations": [i["id"] for i in sites[:8]], "installation_count": len(sites)}
    return dict(sorted(out.items(), key=lambda kv: -kv[1]["share"]))


# --- build --------------------------------------------------------------------------------


def build() -> None:
    world = load_interim("_world")
    loc = Locator(world)
    dfrp_p = load_interim_payload("dnd_property")
    mil_p = load_interim_payload("statcan_military")
    geos = mil_p["data"]["geos"]

    inst, dropped = installations(loc, dfrp_p["data"]["properties"])
    rngs = ranges(loc, inst)
    for i in inst:
        for k in ("_x", "_y", "_cx", "_cy", "_gx", "_gy", "_own"):
            i.pop(k, None)
    states = states_block(loc, geos)
    cities = cities_block(loc, inst, rngs, geos)
    ca = geos.get("canada:01") or {}
    doc = {
        "version": 1,
        "vintage": {"installations": dfrp_p.get("vintage") or "Directory of Federal Real Property",
                    "personnel": f"{mil_p.get('vintage') or '2021 Census'} (May 2021, by residence)",
                    "spending": None, "acs": f"{mil_p.get('vintage') or '2021 Census'}"},
        "sources": ["dnd_property", "statcan_military"],
        "rule": CITY_RULE,
        "rules": {"tier": TIER_RULE, "ranges": RANGE_RULE, "encampment": CITY_RULE,
                  "installations": "National Defence properties in the Directory of Federal Real Property (Treasury "
                                   "Board) with primary use 'Military' and a published location; the Coast Guard "
                                   "sites the department became custodian of in 2025 (lights, fog signals, search and "
                                   "rescue stations) are filed under other uses and left out. A point just offshore is "
                                   "placed on the nearest Canadian land hex. Each site is placed in the province where "
                                   "its point lies. Ranges (200 km² or more) also list the hexes drawn for them. "
                                   "Properties named 'Former ...' (former bases the department still holds) have "
                                   "status 'care' and are drawn muted.",
                  "service": SERVICE_RULE, "names": NAME_RULE},
        "flagships": [n for _, n, _ in FLAGSHIPS],
        "caveats": CAVEATS,
        "components": COMPONENTS,
        "installations": inst,
        "ranges": rngs,
        "states": states,
        "national": {
            "personnel": _personnel(ca),
            "personnel_scope": "Canada: residents 17 and over currently serving in the Canadian Armed Forces (Regular "
                               "Force or Primary Reserve), 2021 Census, by place of residence; not split by service",
            "spending": {"total": None, "contracts": None, "grants": None, "payroll": None, "pct_gdp": None,
                         "per_resident": None,
                         "scope": "Not published: no open table of defence spending by province exists"},
            "veterans": ca.get("veterans"),
            "armed_forces_resident": ca.get("serving"),
            "acs_scope": "Canada, 2021 Census (tables 98-10-0141 and 98-10-0142): veterans are residents 17+ who "
                         "served in the Canadian Armed Forces before; serving members are residents 17+ in the "
                         "Regular Force or Primary Reserve",
        },
        "cities": cities,
    }
    write_web("military.json", doc)
    tiers = Counter(i["tier"] for i in inst)
    comps = Counter(i["component"] for i in inst)
    print(f"    {len(inst)} installations ({', '.join(f'{v} {k}' for k, v in tiers.items())}; {dict(comps)}); "
          f"left out: {dict(dropped)}")
    print(f"    {len(rngs)} ranges ({sum(len(r['cells']) for r in rngs)} hexes); {len(cities)} Encampment cities "
          f"({sum(c['tier'] == 'fortress' for c in cities.values())} fortress)")


# --- check --------------------------------------------------------------------------------


def _load(web_dir: Path, name: str):
    p = Path(web_dir) / name
    return json.loads(p.read_text()) if p.exists() else None


def _is_num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def check(web_dir) -> list[tuple[str, str]]:
    path = Path(web_dir) / "military.json"
    if not path.exists():
        return [("NOTE", "military.json not built (optional)")]
    out: list[tuple[str, str]] = []
    bad = []
    d = json.loads(path.read_text())
    world = _load(web_dir, "world.json") or {}
    cities = _load(web_dir, "cities.json") or []
    g = world.get("grid") or {}
    n_cells = (g.get("cols") or 0) * (g.get("rows") or 0)
    owner = world.get("owner") or []
    counties = {c["geoid"] for c in world.get("counties") or []}
    abbrs = {s["abbr"] for s in world.get("states") or []}
    city_ids = {c["id"] for c in cities}

    def cell_ok(c):
        return isinstance(c, int) and not isinstance(c, bool) and (not n_cells or 0 <= c < n_cells) and \
            (not owner or (c < len(owner) and owner[c] >= 0))

    if d.get("version") != 1:
        bad.append("version must be 1")
    if not isinstance(d.get("sources"), list) or not d.get("sources"):
        bad.append("sources must be a non-empty list")
    if not isinstance(d.get("rule"), str):
        bad.append("rule (Encampment rule text) missing")
    comp_ids = [c.get("id") for c in d.get("components") or []]
    if not comp_ids:
        bad.append("components missing")
    ids = set()
    for i in d.get("installations") or []:
        tag = f"installation {i.get('id')!r}"
        if not isinstance(i.get("id"), str) or i["id"] in ids:
            bad.append(f"{tag}: missing or duplicate id")
        ids.add(i.get("id"))
        if i.get("component") not in comp_ids:
            bad.append(f"{tag}: unknown component {i.get('component')!r}")
        if i.get("status") not in STATUSES or i.get("tier") not in TIERS or not isinstance(i.get("joint"), bool):
            bad.append(f"{tag}: bad status/tier/joint")
        if i.get("area_km2") is not None and not (_is_num(i["area_km2"]) and i["area_km2"] > 0):
            bad.append(f"{tag}: area_km2 must be > 0 or null")
        if i.get("cells") is not None and (not isinstance(i["cells"], list) or not i["cells"]
                                           or not all(cell_ok(c) for c in i["cells"])):
            bad.append(f"{tag}: cells must be null or a non-empty list of Canadian land cells")
        if not cell_ok(i.get("cell")) or not _is_num(i.get("x")) or not _is_num(i.get("y")):
            bad.append(f"{tag}: bad cell/x/y")
        if i.get("county") is not None and counties and i["county"] not in counties:
            bad.append(f"{tag}: county {i['county']} not in world.json")
        if i.get("cbsa") is not None and city_ids and i["cbsa"] not in city_ids:
            bad.append(f"{tag}: cbsa {i['cbsa']} not in cities.json")
        if abbrs and i.get("state") not in abbrs:
            bad.append(f"{tag}: state {i.get('state')!r} not a province in world.json")
    for r in d.get("ranges") or []:
        if not r.get("cells") or not all(cell_ok(c) for c in r["cells"]) or not _is_num(r.get("area_km2")):
            bad.append(f"range {r.get('id')!r}: needs area_km2 and non-empty Canadian land cells")
        if r.get("installation") is not None and r["installation"] not in ids:
            bad.append(f"range {r.get('id')!r}: unknown installation")
    for abbr, st in (d.get("states") or {}).items():
        if abbrs and abbr not in abbrs:
            bad.append(f"state {abbr}: not a province in world.json")
        p = st.get("personnel")
        if p is not None:
            for grp in ("active", "guard_reserve", "civilian"):
                vals = (p.get(grp) or {}).values()
                if not all(v is None or (isinstance(v, int) and v >= 0) for v in vals):
                    bad.append(f"state {abbr}: personnel.{grp} must be ints >= 0 or null")
        s = st.get("spending")
        if s is not None and s.get("total") is not None and not (_is_num(s["total"]) and s["total"] >= 0):
            bad.append(f"state {abbr}: spending.total must be >= 0 (Canadian dollars)")
    for cid, c in (d.get("cities") or {}).items():
        if city_ids and cid not in city_ids:
            bad.append(f"city {cid}: not in cities.json")
        if c.get("tier") not in ("garrison", "fortress") or not (_is_num(c.get("share")) and 0 <= c["share"] <= 1):
            bad.append(f"city {cid}: bad tier/share")
        if not all(x in ids for x in c.get("installations") or []):
            bad.append(f"city {cid}: unknown installation id")
    for m in bad[:12]:
        out.append(("FAIL", f"military.json: {m}"))
    if len(bad) > 12:
        out.append(("FAIL", f"military.json: … and {len(bad) - 12} more problems"))
    size = path.stat().st_size
    out.append(("WARN" if size > 300_000 else "PASS", f"military.json {size / 1e3:.0f} kB (eager budget ~300 kB)"))
    if not bad:
        inst = d.get("installations") or []
        tiers = Counter(i["tier"] for i in inst)
        cs = d.get("cities") or {}
        out.append(("PASS", f"military.json: {len(inst)} installations ({tiers.get('major', 0)} major, "
                            f"{tiers.get('base', 0)} base, {tiers.get('site', 0)} site), {len(d.get('ranges') or [])} "
                            f"ranges, {len(d.get('states') or {})} provinces, {len(cs)} Encampment cities "
                            f"({sum(c['tier'] == 'fortress' for c in cs.values())} fortress)"))
        out.append(("NOTE", "military.json: no open defence spending by province; states[*].spending is null"))
    return out
