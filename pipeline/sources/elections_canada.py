"""Elections Canada: the 45th general election (April 28, 2025) on the 343 ridings of the 2023 Representation Order.

Boundaries: Elections Canada's federal electoral district file (KML inside a zip; the ".kmz" inside is plain KML),
simplified to about half a kilometre. Results: the official voting results, table 11 (votes, electors and turnout by
riding) and table 12 (every candidate's votes; the winner's "majority" is their lead over the runner-up).
"""

from __future__ import annotations

import csv
import io
import zipfile
import xml.etree.ElementTree as ET

from ..core.source import Source, SourceInfo
from .statcan_boundaries import MIN_RING_KM2, ring_area_km2, simplify_ring

BOUNDARIES = "https://www.elections.ca/res/cir/mapsCorner/edb/FederalElectoralDistricts_KMZ.zip"
RESULTS = "https://www.elections.ca/res/rep/off/ovrGE45/62/data_donnees/table_tableau{n}.csv"
KML = "{http://www.opengis.net/kml/2.2}"

# Party label as it ends each candidate cell ("Name Party/Parti") → key. Anything else is "other".
PARTIES = {
    "Liberal/Libéral": "liberal",
    "Conservative/Conservateur": "conservative",
    "NDP-New Democratic Party/NPD-Nouveau Parti démocratique": "ndp",
    "Bloc Québécois/Bloc Québécois": "bloc",
    "Green Party/Parti Vert": "green",
    "People's Party - PPC/Parti populaire - PPC": "ppc",
    "Independent/Indépendant(e)": "independent",
    "No Affiliation/Aucune appartenance": "independent",
}


def party_of(candidate: str) -> tuple[str, str]:
    """('liberal', 'Paul Connors') from 'Paul Connors Liberal/Libéral'."""
    for label, key in PARTIES.items():
        if candidate.endswith(" " + label):
            return key, candidate[: -len(label) - 1].strip()
    return "other", candidate


def _num(v: str) -> float | None:
    v = (v or "").strip()
    try:
        return float(v) if v else None
    except ValueError:
        return None


class ElectionsCanada(Source):
    info = SourceInfo(
        id="elections_canada",
        title="45th general election (2025): official voting results and riding boundaries",
        publisher="Elections Canada",
        homepage="https://www.elections.ca/content.aspx?section=res&dir=rep/off/45gedata&document=index&lang=e",
        license="Elections Canada data, reproduced under its terms of use (attribution required)",
        description="The 343 federal electoral districts (ridings) of the 2023 Representation Order and the official "
        "results of the April 28, 2025 general election: each candidate's votes (table 12) and each riding's electors, "
        "ballots and turnout (table 11). Boundaries simplified to about half a kilometre.",
        used_for=["Election lenses: winning party, margin, turnout"],
    )

    def fetch(self, force=False):
        self.download(BOUNDARIES, "FederalElectoralDistricts_KMZ.zip", force=force, expect_binary=True)
        for n in (11, 12):
            self.download(RESULTS.format(n=n), f"table_tableau{n}.csv", force=force)

    def _ridings(self) -> list[dict]:
        with zipfile.ZipFile(self.raw_dir / "FederalElectoralDistricts_KMZ.zip") as z:
            name = next(n for n in z.namelist() if n.lower().endswith((".kmz", ".kml")))
            data = z.read(name)
        if data[:2] == b"PK":  # a real KMZ: unwrap the KML inside
            with zipfile.ZipFile(io.BytesIO(data)) as k:
                data = k.read(next(n for n in k.namelist() if n.endswith(".kml")))
        out = []
        for _, el in ET.iterparse(io.BytesIO(data)):
            if el.tag != KML + "Placemark":
                continue
            props = {sd.get("name"): (sd.text or "") for sd in el.iter(KML + "SimpleData")}
            rings = []
            for poly in el.iter(KML + "Polygon"):
                for coords in poly.iter(KML + "coordinates"):  # outer and inner rings: even-odd rule downstream
                    pts = [tuple(round(float(v), 5) for v in tok.split(",")[:2]) for tok in (coords.text or "").split()]
                    if len(pts) >= 4 and ring_area_km2(pts) >= MIN_RING_KM2 / 4:
                        s = simplify_ring(pts)
                        if len(s) >= 4:
                            rings.append(s)
            out.append({"id": props.get("ED_CF_NUM"), "name": (el.findtext(KML + "name") or "").strip(),
                        "name_fr": props.get("CF_NOMF"), "rings": rings})
            el.clear()
        return out

    def process(self):
        ridings = self._ridings()
        res: dict[str, dict] = {}
        with open(self.raw_dir / "table_tableau11.csv", encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                rid = row["Electoral District Number/Numéro de circonscription"].strip()
                res[rid] = {
                    "province": row["Province"].split("/")[0],
                    "population": _num(row["Population"]),
                    "electors": _num(row["Electors/Électeurs"]),
                    "ballots": _num(row["Total Ballots Cast/Total des bulletins déposés"]),
                    "turnout": round(_num(row["Percentage of Voter Turnout/Pourcentage de la participation électorale"]) / 100, 4)
                    if _num(row["Percentage of Voter Turnout/Pourcentage de la participation électorale"]) is not None else None,
                    "candidates": [],
                }
        with open(self.raw_dir / "table_tableau12.csv", encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))
        for row in rows[1:]:
            if len(row) < 10 or not row[2].strip().isdigit():
                continue
            party, name = party_of(row[3])
            res.setdefault(row[2].strip(), {"candidates": []})["candidates"].append({
                "name": name, "party": party, "votes": _num(row[6]),
                "pct": round(_num(row[7]) / 100, 4) if _num(row[7]) is not None else None,
                "majority_pct": round(_num(row[9]) / 100, 4) if _num(row[9]) is not None else None,
            })
        for r in res.values():
            r["candidates"].sort(key=lambda c: -(c["votes"] or 0))
            win = r["candidates"][0] if r["candidates"] else None
            second = r["candidates"][1] if len(r["candidates"]) > 1 else None
            r["winner"] = win["party"] if win else None
            r["winner_name"] = win["name"] if win else None
            valid = sum(c["votes"] or 0 for c in r["candidates"])
            r["margin"] = (round((win["votes"] - second["votes"]) / valid, 6)
                           if win and second and valid and win["votes"] is not None and second["votes"] is not None else None)
        seats: dict[str, int] = {}
        for r in res.values():
            if r.get("winner"):
                seats[r["winner"]] = seats.get(r["winner"], 0) + 1
        if sum(seats.values()) != len(res) or {r["id"] for r in ridings} != set(res):
            raise ValueError(f"elections: {sum(seats.values())} seats for {len(res)} ridings; outlines and results ids differ")
        print(f"    {len(ridings)} riding outlines, {len(res)} results; seats {dict(sorted(seats.items(), key=lambda kv: -kv[1]))}")
        return {"vintage": "45th general election, April 28, 2025 (official results; 2023 Representation Order)",
                "_files": ["FederalElectoralDistricts_KMZ.zip", "table_tableau11.csv", "table_tableau12.csv"],
                "ridings": ridings, "results": res, "seats": seats}
