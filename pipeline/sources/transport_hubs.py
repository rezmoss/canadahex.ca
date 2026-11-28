"""Transport hubs as tile improvements: Canada's principal ports and its busiest airports.

Two sources:

* `canada_ports`     – the 17 Canada Port Authorities (the federal ports named under the Canada Marine Act), placed
                       with Natural Earth's 1:10m ports where it has the harbour, plus the other Canadian harbours in
                       that Natural Earth layer. No tonnage: Transport Canada's per-port statistics cannot be read by
                       a script, and no figure is invented in their place.
* `statcan_airports` – Statistics Canada table 23-10-0253 (air passenger traffic at Canadian airports, annual):
                       passengers enplaned per airport, placed with the public-domain OurAirports airport list
                       (matched by name, municipality and province; a fixed table pins the busiest airports).
"""

from __future__ import annotations

import csv
import io
import re
import unicodedata
import zipfile
from collections import defaultdict

from ..core import statcan
from ..core.geo import load_geojson
from ..core.source import Source, SourceInfo

NE_TAG = "v5.1.2"
NE_PORTS = f"https://raw.githubusercontent.com/nvkelso/natural-earth-vector/{NE_TAG}/geojson/ne_10m_ports.geojson"
CAN_BOX = (-142.0, 41.6, -52.0, 84.0)

# The 17 Canada Port Authorities: id, name, province, port type, Natural Earth port name (None: not in that layer)
# and the harbour's position (used when Natural Earth has no point for it).
CPA = [
    ("vancouver_fraser", "Vancouver Fraser Port Authority", "BC", "coastal", "Vancouver", (-123.07, 49.30)),
    ("prince_rupert", "Prince Rupert Port Authority", "BC", "coastal", "Prince Rupert", (-130.34, 54.31)),
    ("nanaimo", "Nanaimo Port Authority", "BC", "coastal", "Nanaimo", (-123.93, 49.17)),
    ("port_alberni", "Port Alberni Port Authority", "BC", "coastal", "Port Alberni", (-124.82, 49.23)),
    ("thunder_bay", "Thunder Bay Port Authority", "ON", "great_lakes", None, (-89.22, 48.43)),
    ("windsor", "Windsor Port Authority", "ON", "great_lakes", "Windsor", (-83.03, 42.31)),
    ("hamilton_oshawa", "Hamilton-Oshawa Port Authority", "ON", "great_lakes", "Hamilton", (-79.85, 43.27)),
    ("toronto", "Toronto Port Authority (PortsToronto)", "ON", "great_lakes", "Toronto", (-79.36, 43.64)),
    ("montreal", "Montreal Port Authority", "QC", "inland", "Montreal", (-73.52, 45.54)),
    ("trois_rivieres", "Trois-Rivières Port Authority", "QC", "inland", "Trois-Rivieres (Three Rivers)", (-72.54, 46.34)),
    ("quebec", "Québec Port Authority", "QC", "coastal", "Quebec", (-71.21, 46.81)),
    ("saguenay", "Saguenay Port Authority", "QC", "coastal", None, (-70.86, 48.32)),
    ("sept_iles", "Sept-Îles Port Authority", "QC", "coastal", "Sept-Iles", (-66.38, 50.21)),
    ("belledune", "Belledune Port Authority", "NB", "coastal", None, (-65.84, 47.91)),
    ("saint_john", "Saint John Port Authority", "NB", "coastal", "Saint-John", (-66.06, 45.27)),
    ("halifax", "Halifax Port Authority", "NS", "coastal", "Halifax", (-63.57, 44.66)),
    ("st_johns", "St. John's Port Authority", "NL", "coastal", "Saint-John's", (-52.69, 47.56)),
]
GREAT_LAKES_BOX = (-92.5, 41.6, -76.0, 49.5)  # other NE harbours here are Great Lakes ports
ST_LAWRENCE_INLAND = (-76.0, 45.0, -72.0, 46.6)  # above Lac Saint-Pierre: river ports


def _box(lon, lat, b) -> bool:
    return b[0] <= lon <= b[2] and b[1] <= lat <= b[3]


class CanadaPorts(Source):
    info = SourceInfo(
        id="canada_ports",
        title="Principal ports: the Canada Port Authorities, placed with Natural Earth 1:10m ports",
        publisher="Transport Canada (list of port authorities); Natural Earth (positions)",
        homepage="https://tc.canada.ca/en/marine-transportation/ports-harbours-anchorages/canada-port-authorities",
        license="Public domain (Natural Earth); list of port authorities from the Canada Marine Act",
        description="The 17 Canada Port Authorities, which run the federally designated commercial ports, and the "
        "other Canadian harbours in Natural Earth's 1:10m ports layer. Tonnage is not shown: Transport Canada's "
        f"per-port statistics are not machine-readable. Natural Earth file pinned to {NE_TAG}.",
        used_for=["Ports on the map", "Commerce advisor"],
    )

    REL = f"{NE_TAG}/ne_10m_ports.geojson"

    def fetch(self, force=False):
        self.download(NE_PORTS, self.REL, force=force)

    def process(self):
        ne = []
        for f in load_geojson(self.raw_dir / self.REL):
            lon, lat = f["geometry"]["coordinates"][:2]
            if _box(lon, lat, CAN_BOX):
                ne.append({"name": f["properties"].get("name"), "scalerank": f["properties"].get("scalerank"),
                           "lon": lon, "lat": lat})
        by_name = {p["name"]: p for p in ne}
        ports, used = [], set()
        for pid, name, prov, kind, ne_name, (lon, lat) in CPA:
            hit = by_name.get(ne_name) if ne_name else None
            if hit:
                used.add(id(hit))
                lon, lat = hit["lon"], hit["lat"]
            ports.append({"id": pid, "name": name, "prov": prov, "type": kind, "authority": True,
                          "scalerank": hit["scalerank"] if hit else None, "placed": "natural_earth" if hit else "harbour",
                          "lon": round(lon, 4), "lat": round(lat, 4)})
        for p in ne:  # every other harbour in the window; the builder keeps those on Canadian land
            if id(p) in used:
                continue
            kind = "great_lakes" if _box(p["lon"], p["lat"], GREAT_LAKES_BOX) else \
                "inland" if _box(p["lon"], p["lat"], ST_LAWRENCE_INLAND) else "coastal"
            ports.append({"id": "ne_" + _slug(p["name"]) + f"_{abs(round(p['lon'] * 10))}", "name": p["name"],
                          "prov": None, "type": kind, "authority": False, "scalerank": p["scalerank"],
                          "placed": "natural_earth", "lon": round(p["lon"], 4), "lat": round(p["lat"], 4)})
        print(f"    {len(CPA)} port authorities ({sum(1 for p in ports if p['authority'] and p['placed'] == 'harbour')} "
              f"placed from the fixed table), {len(ports) - len(CPA)} other Natural Earth harbours in the window")
        return {"vintage": "Canada Port Authorities (Canada Marine Act); positions Natural Earth "
                           f"{NE_TAG} 1:10m ports", "_files": [self.REL], "ports": ports}


# --------------------------------------------------------------------------------------------------- airports

TABLE = "23100253"
OURAIRPORTS = "https://davidmegginson.github.io/ourairports-data/airports.csv"
FIRST_YEAR = 2019  # an airport's latest published year must be this or later
PROV_CODE = {
    "Newfoundland and Labrador": "NL", "Prince Edward Island": "PE", "Nova Scotia": "NS", "New Brunswick": "NB",
    "Quebec": "QC", "Ontario": "ON", "Manitoba": "MB", "Saskatchewan": "SK", "Alberta": "AB",
    "British Columbia": "BC", "Yukon": "YT", "Northwest Territories": "NT", "Nunavut": "NU",
}
# The busiest airports (and a few names the matcher would get wrong), pinned: StatCan name before the province → IATA.
PINNED = {
    "Toronto/Lester B Pearson International": "YYZ", "Vancouver International": "YVR",
    "Montréal/Pierre Elliott Trudeau International": "YUL", "Calgary International": "YYC",
    "Edmonton International": "YEG", "Ottawa/Macdonald-Cartier International": "YOW",
    "Winnipeg/James Armstrong Richardson International": "YWG", "Halifax/Robert L Stanfield International": "YHZ",
    "Kelowna": "YLW", "Victoria International": "YYJ", "Québec/Jean Lesage International": "YQB",
    "Saskatoon/John G Diefenbaker International": "YXE", "St John's International": "YYT",
    "Regina International": "YQR", "Abbotsford": "YXX", "Thunder Bay": "YQT",
    "Moncton/Greater Moncton International": "YQM", "Yellowknife": "YZF", "Prince George": "YXS",
    "Comox": "YQQ", "Fredericton International": "YFC", "Terrace": "YXT", "Nanaimo": "YCD",
    "Fort McMurray": "YMM", "Hamilton": "YHM", "London": "YXU", "Kamloops": "YKA",
    "Toronto/Billy Bishop Toronto City": "YTZ", "Whitehorse/Erik Nielsen International": "YXY",
    "Charlottetown": "YYG", "Iqaluit": "YFB", "Saint John": "YSJ", "Sydney": "YQY",
    "Gander International": "YQX", "Windsor": "YQG", "Sudbury": "YSB", "Timmins": "YTS",
    "Montréal (St-Hubert)/Montréal Metropolitan": "YHU", "Fort MacKay/Firebag": "YFI",
}
TYPE_SCORE = {"large_airport": 3, "medium_airport": 2, "small_airport": 1, "seaplane_base": 0}


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\b(airport|international|intl|regional|municipal|aerodrome|water|the)\b", " ", s)
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s).split())


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()).strip("_")


def split_geo(geo: str) -> tuple[str, str | None, str | None]:
    """'Toronto/Lester B Pearson International, Ontario' → ('Toronto/Lester B Pearson International', 'ON', ...)."""
    label, _, prov = geo.rpartition(", ")
    return (label, PROV_CODE.get(prov), prov) if label else (geo, None, None)


def match_airport(label: str, prov: str, candidates: list[dict], by_iata: dict) -> dict | None:
    """The OurAirports row for a StatCan airport label in province `prov` (2-letter), or None."""
    pinned = by_iata.get(PINNED.get(label, ""))
    if pinned and pinned["region"] == prov:
        return pinned
    place, _, apt = label.partition("/")
    place_n, apt_n = _norm(re.sub(r"\(.*?\)", "", place)), _norm(apt)
    harbour = "harbour" in label.lower()
    best, best_score = None, 0.0
    for c in candidates:
        if c["region"] != prov:
            continue
        if harbour != (c["type"] == "seaplane_base"):
            continue
        name_n, muni_n = _norm(c["name"]), _norm(c["municipality"])
        score = 0.0
        if place_n and muni_n == place_n:
            score += 3
        if place_n and (name_n == place_n or name_n.startswith(place_n + " ") or f" {place_n} " in f" {name_n} "):
            score += 3
        if apt_n:  # 'Toronto/Buttonville Municipal' must not match Pearson
            toks = set(apt_n.split())
            shared = len(toks & set(name_n.split()))
            if not shared:
                continue
            score += 2 * shared / len(toks)
        if score < 3:
            continue
        score += TYPE_SCORE.get(c["type"], 0) * 0.5 + (0.5 if c["scheduled"] else 0)
        if score > best_score:
            best, best_score = c, score
    return best


class StatcanAirports(Source):
    info = SourceInfo(
        id="statcan_airports",
        title="Air passenger traffic at Canadian airports (table 23-10-0253), placed with OurAirports",
        publisher="Statistics Canada; OurAirports (positions)",
        homepage=statcan.page(TABLE),
        license="Statistics Canada Open Licence; OurAirports data are public domain",
        description="Passengers enplaned (boardings) per airport and year, from Statistics Canada's annual air "
        "passenger traffic table. Statistics Canada suppresses some airports in some years (confidentiality), so "
        "each airport shows its latest published year. Positions come from the OurAirports list, matched by name.",
        used_for=["Airports on the map", "Commerce advisor"],
    )

    def fetch(self, force=False):
        self.download(statcan.url(TABLE), f"{TABLE}-eng.zip", force=force, expect_binary=True)
        self.download(OURAIRPORTS, "airports.csv", force=force)

    def process(self):
        series: dict[str, dict[int, float]] = defaultdict(dict)
        national: dict[int, float] = {}
        for r in _rows(self.raw_dir / f"{TABLE}-eng.zip"):
            if r["measure"] != "Passengers enplaned" or r["value"] is None:
                continue
            if r["geo"] == "Canada":
                national[r["year"]] = r["value"]
            elif ", " in r["geo"]:
                series[r["geo"]][r["year"]] = r["value"]
        cands, by_iata = [], {}
        text = (self.raw_dir / "airports.csv").read_text(encoding="utf-8")
        for row in csv.DictReader(io.StringIO(text)):
            if row["iso_country"] != "CA" or row["type"] not in TYPE_SCORE:
                continue
            c = {"ident": row["ident"], "iata": row["iata_code"] or None, "name": row["name"],
                 "municipality": row["municipality"], "region": row["iso_region"].removeprefix("CA-"),
                 "type": row["type"], "scheduled": row["scheduled_service"] == "yes",
                 "lon": float(row["longitude_deg"]), "lat": float(row["latitude_deg"])}
            cands.append(c)
            if c["iata"]:
                by_iata[c["iata"]] = c
        airports, unmatched = [], []
        for geo, ys in series.items():
            years = [y for y in ys if y >= FIRST_YEAR]
            if not years:
                continue
            year = max(years)
            label, prov, _ = split_geo(geo)
            if not prov:
                continue  # a province total
            hit = match_airport(label, prov, cands, by_iata)
            if hit is None:
                unmatched.append(geo)
                continue
            place, _, apt = label.partition("/")
            city = re.sub(r"\s*\(.*?\)|\s+International$", "", place).strip()
            airports.append({
                "id": hit["iata"] or hit["ident"], "icao": hit["ident"], "statcan_name": geo,
                "name": apt.strip() if len(apt.split()) >= 2 else hit["name"], "city": city, "prov": prov,
                "lon": round(hit["lon"], 5), "lat": round(hit["lat"], 5),
                "year": year, "enplanements": ys[year], "enplanements_prev": ys.get(year - 1),
                "national": national.get(year),
            })
        airports.sort(key=lambda a: -a["enplanements"])
        keep, seen, dup = [], set(), []
        for a in airports:  # two StatCan rows on one airport: keep the busier, report the other
            if a["id"] not in seen:
                seen.add(a["id"])
                keep.append(a)
            else:
                dup.append(a["statcan_name"])
        airports = keep
        if dup:
            print(f"    ! {len(dup)} StatCan rows matched an airport already taken (dropped): {dup[:6]}")
        print(f"    {len(airports)} airports with a published year since {FIRST_YEAR} "
              f"(latest {max(a['year'] for a in airports)}); {len(unmatched)} unmatched: {unmatched[:8]}")
        latest = max(national)
        return {"vintage": f"Statistics Canada table 23-10-0253, passengers enplaned, {FIRST_YEAR}–{latest} "
                           f"(each airport's latest published year); positions OurAirports",
                "_files": [f"{TABLE}-eng.zip", "airports.csv"], "latest": latest,
                "national": {str(k): v for k, v in sorted(national.items())}, "airports": airports,
                "unmatched": unmatched}


def _rows(path):
    """(geo, year, measure, value) rows of table 23-10-0253 (long layout), straight from the zip."""
    with zipfile.ZipFile(path) as z:
        with z.open(f"{TABLE}.csv") as raw:
            for r in csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig")):
                v = (r.get("VALUE") or "").strip()
                bad = (r.get("STATUS") or "").strip() in ("x", "F", "..", "...")
                yield {"geo": r["GEO"], "year": int(r["REF_DATE"][:4]), "measure": r["Air passenger traffic"],
                       "value": float(v) if v and not bad else None}
