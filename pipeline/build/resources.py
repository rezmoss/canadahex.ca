"""Tile resources: Canada's real power plants, mines, oil sands and oil & gas fields, placed on the hex map.

Like strategic resources on a Civ tile, but only meaningful sites; each type states its rule in its description.

* Power plants come from NRCan's NACEI layers (data compiled around 2017). Nuclear, hydro, coal, gas, oil-fired and
  pumped-storage plants are single plants from the "100 MW or more" layer, each over its type's threshold. Wind,
  solar and biomass come from the "renewable plants of 1 MW or more" layer and are summed per hex first (a wind
  region is many small farms). A few large plants known to have closed or stopped burning coal since the data were
  compiled are left out (RETIRED, stated in the descriptions).
* Mines, oil sands mines and oil & gas fields come from NRCan map 900A, which lists the principal producing
  operations only and gives no size. A mine's type is its first-listed commodity; the item's value is the number of
  operations of that type in the hex (operations of one type in one hex are combined).

Each item is tagged with its province ("state" in the shared vocabulary) and, if any, the cities.json city whose
2021 boundary holds its point; `summary` totals the mapped sites per type, nationally and per province.
`types` is listed in rank order (rarest/most significant first); the frontend uses that order when one icon fits.
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from collections import defaultdict
from pathlib import Path

from ..core.geo import MapProjection, Shape, ShapeIndex
from ..core.hexgrid import HexGrid
from ..core.paths import WEB_DATA
from ..core.store import load_interim, load_interim_payload, write_web

REQUIRES = ["_world", "nrcan_energy", "nrcan_mines", "statcan_boundaries", "cities.json"]
PRODUCES = ["resources.json"]

ENERGY_SRC, MINES_SRC = "nrcan_energy", "nrcan_mines"

# --- thresholds (MW = the plant's capacity as NACEI lists it) ---------------------------------------------------
PLANT_MIN = {"hydro": 250, "coal": 100, "gas": 500, "oil": 100, "pumped_storage": 100}  # single plants, by fuel
CLUSTER_MIN = {"wind": 200, "solar": 50, "biomass": 50}  # summed per hex
OFFSHORE_KM = 400  # offshore oil fields (Hibernia, Hebron) are shown on the nearest land hex up to this far away

# Large plants in the 2017 data that no longer run as listed (name, province abbr) → why they are left out.
ALBERTA_COAL = "Alberta ended coal-fired power in 2024; the plant's coal units were converted to natural gas or closed"
RETIRED = {
    ("Sundance", "AB"): ALBERTA_COAL, ("Genesee", "AB"): ALBERTA_COAL, ("Keephills", "AB"): ALBERTA_COAL,
    ("Sheerness", "AB"): ALBERTA_COAL, ("Battle River", "AB"): ALBERTA_COAL, ("H R Milner", "AB"): ALBERTA_COAL,
    ("Pickering A", "ON"): "Pickering A's last reactors were shut down in 2024",
    ("Annapolis Tidal", "NS"): "the Annapolis tidal station stopped generating in 2019",
}

DATA_2017 = ("NRCan's NACEI power-plant layers, compiled from provincial and utility sources around 2017; plants "
             "built since are missing.")
CLUSTER = "Plants are summed per hex (a wind or solar region is many separate farms), counting this source's capacity."
ONE_ICON = "A plant is shown once, as its largest qualifying source; the tooltip lists its other sources."
MAP_900A = ("From NRCan map 900A, which lists Canada's principal producing operations and no production or size "
            "figures, so the value is the number of operations; operations of the same type in one hex are combined.")


def _t(id, name, category, emoji, color, unit, description, source, icon=None):
    return {"id": id, "name": name, "category": category, "emoji": emoji, "icon": icon or f"r-{id}", "color": color,
            "unit": unit, "description": description, "source": source}


def _mine(id, name, emoji, color, what, icon=None):
    return _t(id, name, "mineral", emoji, color, "producing mines",
              f"{what} Every producing mine of this kind on the map, classed by its first-listed commodity. {MAP_900A}",
              MINES_SRC, icon)


def _retired(pred) -> str:
    names = sorted({n for (n, _), why in RETIRED.items() if pred(why)})
    return ", ".join(names)


TYPES = [
    _t("nuclear", "Nuclear plant", "energy", "☢️", "#e8d44d", "MW",
       f"Every nuclear generating station. Value is the station's capacity. {DATA_2017} "
       f"Left out: {_retired(lambda w: 'reactor' in w)} (its last reactors were shut down in 2024).", ENERGY_SRC),
    _t("hydro", "Hydroelectric dam", "energy", "💧", "#3fa7d6", "MW",
       f"Hydro stations of at least {PLANT_MIN['hydro']:,} MW. Value is the station's capacity. {DATA_2017}", ENERGY_SRC),
    _t("oil_sands", "Oil sands", "energy", "🛢️", "#7a5a2a", "operations",
       "Alberta's oil sands: every producing oil sands mine and every bitumen (in-situ) field on NRCan map 900A. "
       "Map 900A gives no output figures, so the value is the number of mines and fields in the hex.",
       MINES_SRC, "r-oil"),
    _t("coal_mine", "Coal mine", "mineral", "⛏️", "#4a4038", "producing mines",
       f"Every producing coal mine (metallurgical or thermal; the tooltip says which). {MAP_900A}", MINES_SRC),
    _mine("gold", "Gold mine", "🥇", "#d4af37", "Mines whose first-listed commodity is gold."),
    _mine("nickel", "Nickel mine", "🪙", "#8f9a7a",
          "Nickel-copper mines and their mills (Sudbury, Voisey's Bay, Thompson, Raglan), usually with cobalt and "
          "platinum-group metals.", "r-silver"),
    _mine("copper", "Copper mine", "🥉", "#b87333", "Mines whose first-listed commodity is copper (without nickel)."),
    _mine("iron", "Iron mine", "⛓️", "#8a4b2a", "Iron-ore mines (the Labrador Trough, Baffin Island)."),
    _mine("uranium", "Uranium mine/mill", "⚛️", "#6fcf3f", "Uranium mines and mills (Saskatchewan's Athabasca Basin)."),
    _mine("potash", "Potash mine", "🧂", "#d98c8c", "Potash mines (conventional and solution mining), mostly in "
          "Saskatchewan.", "r-molybdenum"),
    _mine("diamonds", "Diamond mine", "💎", "#9fd3e6", "Diamond mines (Northwest Territories, Ontario's north).",
          "r-platinum"),
    _mine("platinum", "Platinum-group mine", "💍", "#9fb4c7", "Mines whose first-listed product is platinum-group metals."),
    _mine("silver", "Silver mine", "🥈", "#b8c0c8", "Mines whose first-listed commodity is silver."),
    _mine("lead_zinc", "Zinc-lead mine", "🪨", "#7d8a99", "Mines whose first-listed commodity is zinc or lead."),
    _mine("critical", "Critical-mineral mine", "🧲", "#b05fc7",
          "Mines whose first-listed commodity is a critical mineral other than the above: niobium, lithium, "
          "cesium and tantalum, titanium (ilmenite) or graphite.", "r-rare_earths"),
    _t("coal_plant", "Coal power plant", "energy", "🏭", "#5a5a5a", "MW",
       f"Coal plants of at least {PLANT_MIN['coal']} MW of coal capacity. Value is the plant's capacity. {ONE_ICON} "
       f"{DATA_2017} Alberta's coal plants ({_retired(lambda w: w == ALBERTA_COAL)}) are left out: {ALBERTA_COAL}.",
       ENERGY_SRC),
    _t("gas_plant", "Gas power plant", "energy", "⚡", "#f08a24", "MW",
       f"Plants with at least {PLANT_MIN['gas']} MW of natural-gas capacity. Value is the plant's capacity. "
       f"{ONE_ICON} {DATA_2017}", ENERGY_SRC),
    _t("oil_plant", "Oil-fired power plant", "energy", "🛢️", "#8a5a3a", "MW",
       f"Plants burning heavy fuel oil or diesel, of at least {PLANT_MIN['oil']} MW. Value is the plant's capacity. "
       f"{DATA_2017}", ENERGY_SRC, "r-gas_plant"),
    _t("pumped_storage", "Pumped-storage hydro", "energy", "🔄", "#2f7fb8", "MW",
       f"Pumped-storage plants of at least {PLANT_MIN['pumped_storage']} MW: grid batteries made of two reservoirs. "
       f"{DATA_2017}", ENERGY_SRC),
    _t("wind", "Wind farms", "energy", "🌬️", "#9fd8cb", "MW",
       f"Wind capacity, shown where a hex totals at least {CLUSTER_MIN['wind']} MW. {CLUSTER} {DATA_2017}", ENERGY_SRC),
    _t("solar", "Solar farms", "energy", "☀️", "#ffc93c", "MW",
       f"Utility-scale solar capacity (1 MW+ plants; rooftop solar is not included), shown where a hex totals at "
       f"least {CLUSTER_MIN['solar']} MW. {CLUSTER} {DATA_2017}", ENERGY_SRC),
    _t("biomass", "Biomass plants", "energy", "🌲", "#6f9a4a", "MW",
       f"Biomass capacity (mostly pulp-mill and wood-waste plants), shown where a hex totals at least "
       f"{CLUSTER_MIN['biomass']} MW. {CLUSTER} {DATA_2017}", ENERGY_SRC, "r-coal_plant"),
    _t("oil", "Oil fields", "energy", "🛢️", "#3a2f2a", "fields",
       "Oil fields on NRCan map 900A (fields listed as oil, or as oil and gas with oil first). Map 900A gives no "
       "output, so the value is the number of fields in the hex; offshore fields (Hibernia, Hebron) are shown on the "
       f"nearest coast hex (up to {OFFSHORE_KM} km away). Not summed: a count of named fields is not a measure "
       "of output.", MINES_SRC),
    _t("gas", "Natural gas fields", "energy", "🔥", "#8fb3c9", "fields",
       "Gas fields on NRCan map 900A (fields listed as gas, or as gas and oil with gas first). The value is the "
       "number of fields in the hex; offshore fields are shown on the nearest coast hex. Not summed: a count of "
       "named fields is not a measure of output.", MINES_SRC),
]
RANK = {t["id"]: i for i, t in enumerate(TYPES)}
PLANT_TYPE = {"coal": "coal_plant", "gas": "gas_plant", "oil": "oil_plant"}
NOT_ADDITIVE = {"oil", "gas"}  # pipeline/check.py expects a null summary value for these
SUMMARY_NOTE = ("Totals of the mapped sites only: each type has a threshold (see its description), so these are not a "
                "province's or the country's full capacity. Power plants are NRCan data compiled around 2017. Mines, "
                "oil sands and oil & gas fields count operations (map 900A has no output figures); oil and gas field "
                "counts are not summed.")
CRITICAL = ("niobium", "lithium", "cesium", "tantalum", "titanium", "graphite", "rare earth", "scandium", "vanadium")


def _fmt(n: float) -> str:
    return f"{n:,.0f}"


def _n(n: int, word: str) -> str:
    return f"{n} {word}" if n == 1 else f"{n} {word}s"


def _plain(s: str) -> str:
    return unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower().strip()


def _dist2(a, b) -> float:
    return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2


class Placer:
    """lon/lat → (x, y, Canadian land cell). Points just offshore snap to a nearby land hex."""

    def __init__(self, world):
        self.proj = MapProjection(**world["projection"])
        self.grid = HexGrid(**world["grid"])
        self.owner = world["owner"]

    def land_cell(self, x, y, rings: int = 1) -> int:
        cell = self.grid.cell_at(x, y)
        if cell < 0:
            return -1
        if self.owner[cell] >= 0:
            return cell
        seen, frontier = {cell}, [cell]
        for _ in range(rings):
            ring = []
            for c in frontier:
                for n in self.grid.neighbours(c):
                    if n not in seen:
                        seen.add(n)
                        ring.append(n)
            land = [n for n in ring if self.owner[n] >= 0]
            if land:
                return min(land, key=lambda n: _dist2(self.grid.center(*self.grid.col_row(n)), (x, y)))
            frontier = ring
        return -1

    def __call__(self, lon, lat, rings: int = 1):
        x, y = self.proj(lon, lat)
        return x, y, self.land_cell(x, y, rings)

    def nearest_land(self, lon, lat, max_km: float) -> tuple[float, float, int]:
        """The land cell nearest to an offshore point (which may lie beyond the grid's edge), or -1."""
        x, y = self.proj(lon, lat)
        if not hasattr(self, "_land"):
            self._land = [(c, self.grid.center(*self.grid.col_row(c))) for c, o in enumerate(self.owner) if o >= 0]
        cell, ctr = min(self._land, key=lambda lc: _dist2(lc[1], (x, y)))
        return (x, y, cell) if _dist2(ctr, (x, y)) <= max_km ** 2 else (x, y, -1)


class Provinces:
    """Province names (English or French, as the sources spell them) → world.json abbr."""

    def __init__(self):
        states = json.loads((WEB_DATA / "world.json").read_text())["states"]
        self.abbrs = [s["abbr"] for s in states]
        self.by_name = {}
        for s in states:
            for k in (s["abbr"], s.get("name"), s.get("name_fr")):
                if k:
                    self.by_name[_plain(k)] = s["abbr"]

    def __call__(self, name) -> str | None:
        return self.by_name.get(_plain(name or ""))


def _item(type_id, name, x, y, cell, value, detail, prov=None):
    """`_prov`: the province the source files the site under (abbr), used by locate(); not published."""
    return {"type": type_id, "name": " ".join((name or "").split()) or "Unnamed site", "x": x, "y": y, "cell": cell,
            "value": value, "detail": detail, "_prov": prov}


def _wmean(group, weight) -> tuple[float, float]:
    total = sum(weight(g[0]) for g in group) or 1
    return (sum(g[1] * weight(g[0]) for g in group) / total, sum(g[2] * weight(g[0]) for g in group) / total)


def _cluster_name(group: list[tuple[str, float]]) -> str | None:
    """A shared name for several plants in one hex: the first word(s) holding most of the MW, used when at least two
    plants and 40% of the capacity carry it ('Seigneurie de Beaupré 2', '... 3' → 'Seigneurie de Beaupré')."""
    generic = {"wind", "solar", "farm", "energy", "project", "power", "park", "the", "de", "du", "la", "le", "des",
               "centre", "center", "phase", "parc", "eolien", "éolien", "station", "generating"}
    by_prefix = defaultdict(lambda: [0, 0.0])
    for name, mw in group:
        words = re.sub(r"\s+(\d+|[IVX]+|[A-Z])$", "", name).split()[:3]
        for k in (3, 2):
            if len(words) >= k and any(w.lower() not in generic for w in words[:k]):
                key = " ".join(words[:k])
                by_prefix[key][0] += 1
                by_prefix[key][1] += mw
                break
    if not by_prefix:
        return None
    prefix, (n, mw) = max(by_prefix.items(), key=lambda kv: (kv[1][0] >= 2, kv[1][1]))
    total = sum(mw for _, mw in group)
    return prefix if n >= 2 and mw >= 0.4 * total else None


def _also(fuels: dict, main: str) -> str:
    rest = [f"{k.replace('_', ' ')} {_fmt(v)} MW" for k, v in fuels.items() if k != main and v >= 1]
    return f"; also {', '.join(rest)}" if rest else ""


def power_plants(place: Placer, prov_of: Provinces) -> tuple[list[dict], list[str]]:
    energy = load_interim("nrcan_energy")
    items, dropped = [], []
    for p in energy["large"]:
        prov = prov_of(p["prov"])
        if (p["name"], prov) in RETIRED:
            dropped.append(p["name"])
            continue
        fuels = p["fuels"]
        if "nuclear" in fuels:
            fuel = "nuclear"
        else:  # the largest fuel meeting its threshold
            fuel = next((k for k, mw in fuels.items() if k in PLANT_MIN and mw >= PLANT_MIN[k]), None)
        if not fuel:
            continue
        x, y, cell = place(p["lon"], p["lat"])
        if cell < 0:
            continue
        owner = _owner(p["owner"]) or "operator not listed"
        detail = f"{owner}, {p['city'] + ', ' if p['city'] else ''}{prov or p['prov']}{_also(fuels, fuel)}" \
                 f" (NACEI {p['period'][:4] if p['period'] else 'n.d.'})"
        items.append(_item(PLANT_TYPE.get(fuel, fuel), p["name"], x, y, cell, round(p["mw"]), detail, prov))

    clusters = defaultdict(list)  # (category, cell) → [(plant, x, y)]
    for p in energy["renewable"]:
        prov = prov_of(p["prov"])
        if (p["name"], prov) in RETIRED:
            dropped.append(p["name"])
            continue
        cats = CLUSTER_MIN.keys() & p["fuels"].keys()
        if not cats:
            continue
        x, y, cell = place(p["lon"], p["lat"])
        if cell < 0:
            continue
        for cat in cats:
            clusters[(cat, cell)].append((p, x, y))
    for (cat, cell), group in clusters.items():
        mw = sum(p["fuels"][cat] for p, _, _ in group)
        if mw < CLUSTER_MIN[cat]:
            continue
        group.sort(key=lambda g: -g[0]["fuels"][cat])
        x, y = _wmean(group, lambda p: p["fuels"][cat])
        lead = group[0][0]
        prov = prov_of(lead["prov"])
        if len(group) == 1:
            name = lead["name"]
            detail = f"{_owner(lead['owner']) or 'operator not listed'}, {lead['city'] + ', ' if lead['city'] else ''}" \
                     f"{prov or lead['prov']}"
        else:
            name = _cluster_name([(p["name"], p["fuels"][cat]) for p, _, _ in group]) \
                or f"{lead['name']} (+{len(group) - 1})"
            owners = list(dict.fromkeys(_owner(p["owner"]) for p, _, _ in group if _owner(p["owner"])))
            ops = ", ".join(owners[:2]) + (f" and {len(owners) - 2} more" if len(owners) > 2 else "")
            detail = f"{len(group)} plants incl. {lead['name']} ({_fmt(lead['fuels'][cat])} MW)" \
                     f"{'; ' + ops if ops else ''}; {prov or lead['prov']}"
        items.append(_item(cat, name, x, y, cell, round(mw), detail, prov))
    return items, dropped


def mine_type(m: dict) -> str | None:
    if m["layer"] == "coal":
        return "coal_mine"
    if m["layer"] == "oil_sands":
        return "oil_sands"
    parts = [s.strip() for s in _plain(m["commodities"]).split(",") if s.strip()]
    if not parts:
        return None
    first, second = parts[0], parts[1] if len(parts) > 1 else ""
    if m["layer"] == "nonmetal":
        if first.startswith("potash"):
            return "potash"
        if first.startswith("diamond"):
            return "diamonds"
        if any(first.startswith(c) for c in CRITICAL):
            return "critical"
        return None  # limestone, salt, gypsum and other industrial minerals are left out
    if first.startswith("uranium"):
        return "uranium"
    if first.startswith("nickel") or (first.startswith("copper") and second.startswith("nickel")):
        return "nickel"
    if first.startswith("platinum"):
        return "platinum"
    for key in ("gold", "copper", "iron", "silver"):
        if first.startswith(key):
            return key
    if first.startswith(("zinc", "lead")):
        return "lead_zinc"
    if any(first.startswith(c) for c in CRITICAL):
        return "critical"
    return None


def _product(s: str) -> str:
    """'Oil, gas, sulfur' → 'Oil, gas and sulphur'."""
    parts = [p.strip().replace("sulfur", "sulphur") for p in s.split(",") if p.strip()]
    return parts[0] if len(parts) == 1 else ", ".join(parts[:-1]) + " and " + parts[-1]


def _owner(s: str | None) -> str | None:
    """Drop editorial notes in parentheses from an owner field (shares such as '(50%)' stay)."""
    if not s:
        return None
    s = re.sub(r"\s*\((?![^)]*%)[^)]*\)", "", s).strip(" ,;")
    return s or None


def _town(prov, town):
    return f"near {town}, {prov}" if town else prov


def mines(place: Placer, prov_of: Provinces) -> tuple[list[dict], list[str]]:
    data = load_interim("nrcan_mines")
    groups = defaultdict(list)  # (type, cell) → [(record, x, y, label)]
    skipped = []
    for m in data["mines"]:
        t = mine_type(m)
        if t is None:
            skipped.append(m["commodities"] or "?")
            continue
        x, y, cell = place(m["lon"], m["lat"])
        if cell >= 0:
            groups[(t, cell)].append((m, x, y, "mine"))
    sands_mines = {_plain(m["name"]) for m in data["mines"] if m["layer"] == "oil_sands" and m["name"]}
    for f in data["fields"]:
        kind, product = _plain(f["kind"]), _plain(f["product"])
        if kind == "bitumen":
            if any(n.startswith(_plain(f["name"])) for n in sands_mines):
                continue  # the same operation as an oil sands mine already on the map (Fort Hills, Horizon)
            t = "oil_sands"
        elif kind == "oil":
            t = "oil"
        elif kind == "gas":
            t = "gas"
        else:
            t = "gas" if product.startswith("gas") else "oil"
        x, y, cell = place(f["lon"], f["lat"])
        offshore = False
        if cell < 0:
            x, y, cell = place.nearest_land(f["lon"], f["lat"], OFFSHORE_KM)
            offshore = True
        if cell >= 0:
            groups[(t, cell)].append(({**f, "offshore": offshore}, x, y, "field"))

    items = []
    for (t, cell), group in groups.items():
        group.sort(key=lambda g: g[3] != "mine")  # mines before fields
        lead, x, y, what = group[0]
        prov = prov_of(lead["prov"])
        x = sum(g[1] for g in group) / len(group)
        y = sum(g[2] for g in group) / len(group)
        if what == "mine" and len(group) == 1:
            m = lead
            detail = "; ".join(s for s in (m["facilities"], m["commodities"], m["operator"],
                                           _town(prov or m["prov"], m["town"])) if s)
            name = m["name"]
        elif what == "field" and len(group) == 1:
            f = lead
            detail = f"{_product(f['product'] or f['kind'])} field, {prov or f['prov']}" + \
                     ("; offshore, shown on the nearest coast hex" if f["offshore"] else "")
            name = f"{f['name']} field" if f["name"] and "field" not in f["name"].lower() else f["name"]
        else:
            names = [g[0]["name"] for g in group if g[0]["name"]]
            n_mines = sum(1 for g in group if g[3] == "mine")
            n_fields = len(group) - n_mines
            parts = ([_n(n_mines, "mine")] if n_mines else []) + ([_n(n_fields, "field")] if n_fields else [])
            ops = list(dict.fromkeys(g[0].get("operator") for g in group if g[0].get("operator")))
            detail = f"{' and '.join(parts)}: {', '.join(names[:5])}{' and more' if len(names) > 5 else ''}" + \
                     (f"; {', '.join(ops[:2])}{' and others' if len(ops) > 2 else ''}" if ops else "") + \
                     f"; {prov or lead['prov']}" + \
                     ("; offshore, shown on the nearest coast hex" if any(g[0].get("offshore") for g in group) else "")
            name = f"{names[0]} (+{len(group) - 1})" if names else "Unnamed sites"
        items.append(_item(t, name, x, y, cell, len(group), detail, prov))
    return items, skipped


def _settle(items: list[dict], grid: HexGrid) -> int:
    """Round x/y. A point outside its cell (a shore plant or an offshore field whose spot is a water hex; its cell is
    the nearest land hex, which holds it for counts and lenses) keeps its real position: the map draws it there."""
    world = json.loads((WEB_DATA / "world.json").read_text())
    W, H = world["width"], world["height"]

    def on_map(px, py):
        return grid.cell_at(px, py) >= 0 and 0 <= px <= W and 0 <= py <= H

    off = 0
    for it in items:
        x, y = round(it["x"], 1), round(it["y"], 1)
        if grid.cell_at(x, y) != grid.cell_at(it["x"], it["y"]):
            # a point on a hex edge that rounding pushed over it: 0.3 km toward its own hex's centre
            cx, cy = grid.center(*grid.col_row(grid.cell_at(it["x"], it["y"])))
            d = max(((cx - it["x"]) ** 2 + (cy - it["y"]) ** 2) ** 0.5, 1e-9)
            x, y = round(it["x"] + (cx - it["x"]) * 0.3 / d, 1), round(it["y"] + (cy - it["y"]) * 0.3 / d, 1)
        if not on_map(x, y):
            # beyond the map's edge (the Grand Banks fields): at the edge, on the line from its hex toward it
            cx, cy = grid.center(*grid.col_row(it["cell"]))
            lo, hi = 0.0, 1.0
            for _ in range(30):
                mid = (lo + hi) / 2
                if on_map(cx + (x - cx) * mid, cy + (y - cy) * mid):
                    lo = mid
                else:
                    hi = mid
            ex, ey = round(cx + (x - cx) * lo * 0.97, 1), round(cy + (y - cy) * lo * 0.97, 1)
            it["edge_km"] = round(((x - ex) ** 2 + (y - ey) ** 2) ** 0.5)
            x, y = ex, ey
        off += grid.cell_at(x, y) != it["cell"]
        it["x"], it["y"] = x, y
    return off


def city_of_cell(path: Path = WEB_DATA / "cities.json") -> dict[int, str]:
    """cell → cities.json id: the most populous city whose hex footprint (or banner cell) holds the cell."""
    cities = json.loads(path.read_text())
    out, pop = {}, {}
    for c in cities:
        p = c.get("population") or 0
        for cell in set(c.get("footprint") or []) | ({c["cell"]} if isinstance(c.get("cell"), int) else set()):
            if cell not in out or p > pop[cell]:
                out[cell], pop[cell] = c["id"], p
    return out


class Metros:
    """The cities.json city (CMA/CA) a map point lies in: its 2021 boundary polygon holds the point; for a point in
    no polygon (offshore, or snapped), the city whose hex footprint holds the cell. Shared with infrastructure.py."""

    def __init__(self, proj: MapProjection):
        city_ids = {c["id"] for c in json.loads((WEB_DATA / "cities.json").read_text())}
        parts = defaultdict(list)
        for m in load_interim("statcan_boundaries")["metros"]:
            if m["id"] in city_ids:
                parts[m["id"]].extend(m["rings"])
        self.ids = list(parts)
        self.index = ShapeIndex([Shape([[proj(lon, lat) for lon, lat in r] for r in rings]) for rings in parts.values()],
                                60.0)
        self.by_cell = city_of_cell()

    def __call__(self, x: float, y: float, cell: int) -> str | None:
        k = self.index.locate(x, y)
        return self.ids[k] if k >= 0 else self.by_cell.get(cell)


def locate(items: list[dict], world: dict, prov_of: Provinces, metros: Metros) -> None:
    """Set each item's `state` (the province the source files it under, else the cell owner's) and `cbsa`."""
    owner = world["owner"]
    known = set(prov_of.abbrs)
    for it in items:
        c = it["cell"]
        filed = it.pop("_prov", None)
        it["state"] = filed if filed in known else (prov_of.abbrs[owner[c]] if owner[c] >= 0 else None)
        it["cbsa"] = metros(it["x"], it["y"], c)


def summarize(items: list[dict], types: list[dict]) -> dict:
    def blank(t):
        return {"count": 0, "value": None if t["id"] in NOT_ADDITIVE else 0, "unit": t["unit"]}

    by_id = {t["id"]: t for t in types}
    national = {t["id"]: blank(t) for t in types}
    states: dict[str, dict] = {}
    for it in items:
        t = by_id[it["type"]]
        rows = [national[t["id"]]]
        if it["state"]:
            rows.append(states.setdefault(it["state"], {}).setdefault(t["id"], blank(t)))
        for row in rows:
            row["count"] += 1
            if row["value"] is not None and it["value"] is not None:
                row["value"] += it["value"]
    for row in [*national.values(), *(r for st in states.values() for r in st.values())]:
        if row["value"] is not None:
            row["value"] = round(row["value"])
    return {"note": SUMMARY_NOTE, "national": national, "states": dict(sorted(states.items()))}


def build() -> None:
    world = load_interim("_world")
    place, prov_of = Placer(world), Provinces()
    items, dropped = power_plants(place, prov_of)
    mine_items, skipped = mines(place, prov_of)
    items += mine_items
    items.sort(key=lambda it: (RANK[it["type"]], -(it["value"] or 0), it["name"]))
    locate(items, world, prov_of, Metros(place.proj))  # from the source position, before display snapping
    moved = _settle(items, place.grid)
    present = {it["type"] for it in items}
    types = [t for t in TYPES if t["id"] in present]
    write_web("resources.json", {
        "types": types, "items": items, "summary": summarize(items, types),
        "vintage": {"power": load_interim_payload("nrcan_energy")["vintage"],
                    "mines": load_interim_payload("nrcan_mines")["vintage"]},
        "sources": [ENERGY_SRC, MINES_SRC],
    })
    counts = defaultdict(int)
    for it in items:
        counts[it["type"]] += 1
    print("    " + ", ".join(f"{t['id']} {counts[t['id']]}" for t in TYPES))
    print(f"    {len(items)} items; {moved} on the water off their (land) hex, drawn at their real point; left out as retired: {sorted(set(dropped))}; "
          f"{len(skipped)} industrial-mineral mines not mapped")


# ------------------------------------------------------------------ check


def check(web_dir: Path) -> list[tuple[str, str]]:
    path = Path(web_dir) / "resources.json"
    if not path.exists():
        return [("NOTE", "resources.json not built (optional; run: build resources)")]
    doc = json.loads(path.read_text())
    out = []
    for k in ("types", "items", "summary"):
        if k not in doc:
            out.append(("FAIL", f"resources.json lacks '{k}'"))
    if out:
        return out
    wpath = Path(web_dir) / "world.json"
    world = json.loads(wpath.read_text()) if wpath.exists() else None
    if not world or "grid" not in world:
        return [("NOTE", "resources.json: world.json unavailable, cell checks skipped")]
    g = world["grid"]
    grid = HexGrid(g["radius"], g["cols"], g["rows"])
    owner = world.get("owner") or []
    abbrs = {s.get("abbr") for s in world.get("states", [])}
    cpath = Path(web_dir) / "cities.json"
    city_ids = {c["id"] for c in json.loads(cpath.read_text())} if cpath.exists() else None
    type_ids = {t["id"] for t in doc["types"]}
    probs = []
    for it in doc["items"]:
        c = it.get("cell")
        if it.get("type") not in type_ids:
            probs.append(f"{it.get('name')}: unknown type {it.get('type')}")
        if not isinstance(c, int) or not 0 <= c < grid.size or (len(owner) == grid.size and owner[c] < 0):
            probs.append(f"{it.get('name')}: cell {c!r} is not Canadian land")
            continue
        at = grid.cell_at(it["x"], it["y"])
        if at != c and not (at >= 0 and len(owner) == grid.size and owner[at] < 0):
            # off its cell is fine on the water (a shore plant, an offshore field: drawn at its real point)
            probs.append(f"{it.get('name')}: x/y on another land cell ({at}) than its cell")
        if it.get("state") not in abbrs:
            probs.append(f"{it.get('name')}: state {it.get('state')!r}")
        if it.get("cbsa") is not None and city_ids is not None and it["cbsa"] not in city_ids:
            probs.append(f"{it.get('name')}: unknown city {it['cbsa']}")
        if it.get("value") is not None and (not isinstance(it["value"], (int, float)) or it["value"] < 0
                                            or math.isnan(it["value"])):
            probs.append(f"{it.get('name')}: bad value {it['value']!r}")
    if probs:
        out.append(("FAIL", f"resources.json: {len(probs)} item problems, e.g. {probs[:3]}"))
    else:
        out.append(("PASS", f"resources.json: {len(doc['items'])} items of {len(type_ids)} types on Canadian land"))
    nat = doc["summary"].get("national", {})
    mw = sum(v["value"] or 0 for k, v in nat.items() if v.get("unit") == "MW")
    in_city = sum(1 for it in doc["items"] if it.get("cbsa"))
    out.append(("NOTE", f"resources.json: {mw:,.0f} MW of mapped power capacity; {in_city} sites in a mapped city; "
                        + ", ".join(f"{k} {v['count']}" for k, v in nat.items())))
    return out
