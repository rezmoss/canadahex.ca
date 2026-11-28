"""Parks Canada attendance by place (fiscal year), each place located through the Canadian Geographical Names
Database (CGNDB).

* Attendance: Parks Canada's yearly "Parks Canada attendance" table on open.canada.ca: one row per national park,
  national park reserve, national marine park or national historic site, with the attendance of the fiscal year
  (April to March). "UR" means unable to report and "TC" temporarily closed: both are kept as null, never 0.
* Location: the CGNDB entry of each place (a key-free NRCan service: name, generic "PARK", province and a
  representative point). A few places whose table name is not a geographical name are looked up under the name
  in QUERY.

process() → {"year": "2024-25", "places": [{place, visits, status, unit_type, cgndb: {id, name, lat, lon,
              province} | null}], "total": sum of reported attendance, "reported": n, "unreported": [place ...]}
"""

from __future__ import annotations

import csv
import io
import json
import re
import unicodedata
import urllib.parse

from ..core.source import Source, SourceInfo

ATTENDANCE_URL = ("https://open.canada.ca/data/dataset/59fb63af-67ae-4495-9c05-d121360aaeb4/resource/"
                  "35f76db5-3080-4b99-a343-884c221c9487/download")
ATTENDANCE = "attendance.csv"
CGNDB = "https://geogratis.gc.ca/services/geoname/en/geonames.json?"

# Table name → the geographical name to look up (combined or descriptive rows).
QUERY = {
    "Mount Revelstoke & Glacier National Parks": "Glacier National Park of Canada",
    "Gwaii Haanas National Park Reserve, National Marine Conservation Area Reserve, and Haida Heritage Site":
        "Gwaii Haanas National Park Reserve",
    "Kejimkujik National Park and Historic Site": "Kejimkujik National Park",
    "Kluane National Park and Reserve": "Kluane National Park of Canada",
    "Canso Islands & Grassy Island Fort National Historic Sites": "Canso Islands National Historic Site",
    "Fort Rodd Hill/Fisgard Lighthouse National Historic Sites": "Fort Rodd Hill National Historic Site",
    "Klondike National Historic Sites": "Dawson Historical Complex National Historic Site",
    "SGang Gwaay Llnagaay (Nan Sdins)": "SGang Gwaay",
    "Green Gables Heritage Place": "L.M. Montgomery's Cavendish National Historic Site",
    "Artillery Park Heritage Site": "Artillery Park National Historic Site",
    "Skmaqn–Port-la-Joye–Fort Amherst National Historic Site": "Port-la-Joye-Fort Amherst National Historic Site",
    "Obadjiwan–Fort Témiscamingue National Historic Site": "Fort Témiscamingue National Historic Site",
    "Fort Beauséjour - Fort Cumberland National Historic Site": "Fort Beauséjour National Historic Site",
}
STATUS = {"UR": "unable to report", "TC": "temporarily closed"}


def norm(s: str) -> str:
    """Lower case, accents and punctuation removed, '&' → 'and'."""
    s = unicodedata.normalize("NFKD", s.replace("&", " and ")).encode("ascii", "ignore").decode()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s.lower()).split())


def unit_type(place: str) -> str:
    p = place.lower()
    if "national park" in p:
        return "National Park"  # incl. park reserves and Kejimkujik's "National Park and Historic Site"
    if "marine park" in p:
        return "National Marine Park"
    return "National Historic Site"  # incl. Green Gables Heritage Place, Artillery Park, SGang Gwaay


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", norm(s)).strip("-")[:60]


class ParksCanada(Source):
    info = SourceInfo(
        id="parks_canada",
        title="Parks Canada attendance, with CGNDB place locations",
        publisher="Parks Canada; Natural Resources Canada (Canadian Geographical Names Database)",
        homepage="https://open.canada.ca/data/en/dataset/59fb63af-67ae-4495-9c05-d121360aaeb4",
        license="Open Government Licence - Canada",
        description="Attendance at each national park, park reserve, marine park and national historic site run by "
        "Parks Canada in the latest fiscal year (person-visits; 'unable to report' and 'temporarily closed' are "
        "kept as missing). Each place is located by its entry in the Canadian Geographical Names Database.",
        used_for=["Wonders: most-visited national parks and other Parks Canada places",
                  "Culture advisor: park attendance"],
    )

    def _rows(self) -> tuple[str, list[tuple[str, str]]]:
        text = (self.raw_dir / ATTENDANCE).read_text(encoding="utf-8-sig")
        rd = csv.reader(io.StringIO(text))
        header = next(rd)
        m = re.search(r"(\d{4}-\d{2})", header[1] if len(header) > 1 else "")
        rows = []
        for r in rd:
            if not r or not r[0].strip():
                break  # the legend follows a blank row
            rows.append((" ".join(r[0].split()), (r[1] if len(r) > 1 else "").strip()))
        return (m.group(1) if m else None), rows

    def fetch(self, force=False):
        self.download(ATTENDANCE_URL, ATTENDANCE, force=force)
        _, rows = self._rows()
        for place, _ in rows:
            q = QUERY.get(place, place)
            self.download(CGNDB + urllib.parse.urlencode({"q": q}), f"cgndb/{slug(place)}.json", force=force)

    @staticmethod
    def _pick(items: list[dict], query: str) -> dict | None:
        nq = norm(query)
        parks = [i for i in items if (i.get("concise") or {}).get("code") == "PARK"]
        for pool in (parks, items):
            for i in pool:
                if norm(i.get("name", "")).startswith(nq) or nq.startswith(norm(i.get("name", ""))):
                    return i
        return parks[0] if parks else None

    def process(self):
        year, rows = self._rows()
        places, files, unreported, total, missing = [], [ATTENDANCE], [], 0, []
        for place, raw in rows:
            digits = raw.replace(",", "")
            visits = int(digits) if digits.isdigit() else None
            status = None if visits is not None else STATUS.get(raw, raw or "missing")
            if visits is None:
                unreported.append(place)
            else:
                total += visits
            rel = f"cgndb/{slug(place)}.json"
            files.append(rel)
            items = json.loads((self.raw_dir / rel).read_text(encoding="utf-8")).get("items", [])
            hit = self._pick(items, QUERY.get(place, place))
            if hit is None:
                missing.append(place)
            places.append({
                "place": place, "visits": visits, "status": status, "unit_type": unit_type(place),
                "cgndb": None if hit is None else {
                    "id": hit.get("id"), "name": hit.get("name"), "lat": hit.get("latitude"), "lon": hit.get("longitude"),
                    "province": (hit.get("province") or {}).get("code")},
            })
        print(f"    {len(places)} places, {year}: {total:,} visits reported; not reported: {unreported}; "
              f"not found in CGNDB: {missing}")
        return {"vintage": f"Parks Canada attendance {year}", "_files": files, "year": year, "places": places,
                "total": total, "reported": len(places) - len(unreported), "unreported": unreported}
