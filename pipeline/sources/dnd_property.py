"""National Defence real property from the Treasury Board's Directory of Federal Real Property (DFRP).

The DFRP lists every property the federal government owns or leases, with its custodian department, primary use,
land area and a point per parcel. The open data export is one XML file (about 140 MB, zipped to about 6 MB),
refreshed daily; it is streamed with iterparse and only the properties whose custodian is National Defence are
kept. Since 2025 the department is also custodian of the Canadian Coast Guard's sites (lights, fog signals, search
and rescue stations), which the DFRP files under other primary uses ("Transportation Marine" ...).

process() → {"properties": [{number, name, name_fr, use, use_code, interest, area_ha, buildings, floor_m2,
              parcels, lat, lon, province, place, sgc, centre, parcel_points}], "uses": {use: count}}
lat/lon are those of the parcel with the most buildings (then the largest; where the base's buildings are), area_ha
sums every parcel, centre = [lon, lat] the land-area-weighted centre of the located parcels (where its ground is),
parcel_points = [[lon, lat, area_ha, buildings], ...] when a property has more than one located parcel.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from datetime import datetime, timezone

from ..core import fetch
from ..core.source import Source, SourceInfo

URL = "https://map-carte.tbs-sct.gc.ca/dfrp-rbif/oddo/dfrp-rbif.zip"
ZIP = "dfrp-rbif.zip"
CUSTODIAN = "National Defence"


def _num(text):
    try:
        return float(text) if text not in (None, "") else None
    except ValueError:
        return None


class DndProperty(Source):
    info = SourceInfo(
        id="dnd_property",
        title="Directory of Federal Real Property (National Defence properties)",
        publisher="Treasury Board of Canada Secretariat",
        homepage="https://www.tbs-sct.canada.ca/dfrp-rbif/home-accueil-eng.aspx",
        license="Open Government Licence - Canada",
        description="Every federal property in Canada with its custodian, primary use, interest (owned, leased ...), "
        "land area and parcel locations. The National Defence properties are the bases, ranges, armouries, radar "
        "and communications sites of the Canadian Armed Forces. Land area is the only size published: there is "
        "no per-base headcount.",
        used_for=["Military layer: forts and restricted ground", "Military advisor: installations"],
    )

    def fetch(self, force=False):
        self.download(URL, ZIP, force=force, expect_binary=True)

    def process(self):
        path = self.raw_dir / ZIP
        props, uses = [], Counter()
        with zipfile.ZipFile(path) as z:
            name = next(n for n in z.namelist() if n.lower().endswith(".xml"))
            with z.open(name) as f:
                for _, el in ET.iterparse(f):
                    if el.tag != "Property":
                        continue
                    if (el.findtext("Custodian/Name_E") or "").strip() == CUSTODIAN:
                        props.append(self._property(el))
                        uses[props[-1]["use"]] += 1
                    el.clear()
        props.sort(key=lambda p: p["number"])
        retrieved = fetch.read_manifest(self.id).get(ZIP, {}).get("retrieved") or datetime.now(timezone.utc).isoformat()
        day = retrieved[:10]
        print(f"    {len(props)} National Defence properties; by primary use: {dict(uses.most_common())}")
        return {"vintage": f"DFRP extract of {day}", "_files": [ZIP], "as_of": day, "properties": props,
                "uses": dict(uses.most_common())}

    @staticmethod
    def _property(el) -> dict:
        use = el.find("Primary_Use_E")
        area, best, buildings, floor, n, pts = 0.0, None, 0, 0.0, 0, []
        for p in el.findall("Parcels/Parcel"):
            n += 1
            a = _num(p.findtext("Land_Area")) or 0.0
            b = int(_num(p.findtext("Building_Count")) or 0)
            area += a
            buildings += b
            floor += _num(p.findtext("Floor_Area")) or 0.0
            loc = p.find("Location")
            if loc is None:
                continue
            lat, lon = _num(loc.findtext("Latitude")), _num(loc.findtext("Longitude"))
            if lat is None or lon is None:
                continue
            pts.append([lon, lat, round(a, 2), b])
            if best is None or (b, a) > best[0]:
                best = ((b, a), lat, lon, loc)
        rec = {
            "number": (el.findtext("Property_Number") or "").strip(),
            "name": " ".join((el.findtext("Property_Name_E") or "").split()),
            "name_fr": " ".join((el.findtext("Property_Name_F") or "").split()),
            "use": (use.text or "").strip() if use is not None else "",
            "use_code": use.get("code") if use is not None else None,
            "interest": (el.findtext("Interest_Type_E") or "").strip(),
            "area_ha": round(area, 2) if area else None,
            "buildings": buildings,
            "floor_m2": round(floor) if floor else None,
            "parcels": n,
            "lat": None, "lon": None, "province": None, "place": None, "sgc": None, "centre": None,
            "parcel_points": pts if len(pts) > 1 else None,
        }
        w = sum(q[2] for q in pts)
        if pts:
            rec["centre"] = ([round(sum(q[0] * q[2] for q in pts) / w, 6), round(sum(q[1] * q[2] for q in pts) / w, 6)]
                             if w else [pts[0][0], pts[0][1]])
        if best:
            _, lat, lon, loc = best
            rec.update(lat=lat, lon=lon, province=(loc.findtext("Province_E") or "").strip() or None,
                       place=(loc.findtext("Place_Name_EN") or loc.findtext("Municipality_E") or "").strip() or None,
                       sgc=loc.get("sgc"))
        return rec
