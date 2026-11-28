"""Natural Resources Canada: the Canadian Wind Turbine Database, every utility-scale wind turbine in Canada with its
project, position, rated capacity, rotor diameter, hub height, make, model and commissioning year (XLSX on the NRCan
FTP site; read with the standard library).

process() → {"turbines": [{project, id, lat, lon, kw, rotor_m, hub_m, maker, model, year, prov}]}
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
import zipfile

from ..core.source import Source, SourceInfo

URL = "https://ftp.cartes.canada.ca/pub/nrcan_rncan/Wind-energy_Energie-eolienne/wind_turbines_database/Wind_Turbine_Database_en.xlsx"
NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
COLS = {"Province_Territory": "prov", "Project Name": "project", "Total Project Capacity (MW)": "project_mw",
        "Turbine Identifier": "id", "Turbine Rated Capacity (kW)": "kw", "Rotor Diameter (m)": "rotor_m",
        "Hub Height (m)": "hub_m", "Manufacturer": "maker", "Model": "model", "Commissioning": "year",
        "Latitude": "lat", "Longitude": "lon"}


def _num(v):
    """A number, or the mean of a range ('1800-2300', '1815/1950') as the database gives for mixed ratings."""
    try:
        return float(v)
    except (TypeError, ValueError):
        parts = re.findall(r"\d+(?:\.\d+)?", str(v or ""))
        return sum(map(float, parts)) / len(parts) if parts else None


def read_xlsx(path) -> list[list]:
    """The first sheet's cells as rows of strings (shared strings resolved; column letters respected)."""
    with zipfile.ZipFile(path) as z:
        ss = []
        if "xl/sharedStrings.xml" in z.namelist():
            for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", NS):
                ss.append("".join(t.text or "" for t in si.iter(f"{{{NS['m']}}}t")))
        sheet = ET.fromstring(z.read("xl/worksheets/sheet1.xml"))
    out = []
    for row in sheet.findall(".//m:row", NS):
        cells = {}
        for c in row.findall("m:c", NS):
            col = re.match(r"[A-Z]+", c.get("r")).group(0)
            idx = 0
            for ch in col:
                idx = idx * 26 + ord(ch) - 64
            v = c.find("m:v", NS)
            if v is None:
                t = c.find(".//m:t", NS)
                val = t.text if t is not None else None
            else:
                val = ss[int(v.text)] if c.get("t") == "s" else v.text
            cells[idx - 1] = val
        out.append([cells.get(k) for k in range(max(cells) + 1)] if cells else [])
    return out


class NrcanWind(Source):
    info = SourceInfo(
        id="nrcan_wind",
        title="Canadian Wind Turbine Database",
        publisher="Natural Resources Canada",
        homepage="https://open.canada.ca/data/en/dataset/79fdad93-9025-49ad-ba16-c26d718cc070",
        license="Open Government Licence – Canada",
        description="Every utility-scale wind turbine in Canada: project, position, rated capacity, rotor diameter, hub "
        "height, manufacturer, model and commissioning year.",
        used_for=["Wind turbines on the map, turning, with each wind farm's details"],
    )

    def fetch(self, force=False):
        self.download(URL, "Wind_Turbine_Database_en.xlsx", force=force, expect_binary=True)

    def process(self):
        rows = read_xlsx(self.raw_dir / "Wind_Turbine_Database_en.xlsx")
        head = rows[0]
        ix = {COLS[h]: k for k, h in enumerate(head) if h in COLS}
        missing = set(COLS.values()) - set(ix)
        if missing:
            raise RuntimeError(f"wind turbine database: columns missing {sorted(missing)}")
        out = []
        for r in rows[1:]:
            g = lambda k: r[ix[k]] if ix[k] < len(r) else None
            lat, lon = _num(g("lat")), _num(g("lon"))
            if lat is None or lon is None:
                continue
            yrs = [int(y) for y in re.findall(r"\d{4}", str(g("year") or ""))]
            out.append({"project": (g("project") or "").strip(), "id": g("id"), "lat": round(lat, 5), "lon": round(lon, 5),
                        "kw": _num(g("kw")), "rotor_m": _num(g("rotor_m")), "hub_m": _num(g("hub_m")),
                        "maker": g("maker"), "model": g("model"), "year": min(yrs) if yrs else None, "year_last": max(yrs) if yrs else None,
                        "prov": g("prov"), "project_mw": _num(g("project_mw"))})
        mw = sum(t["kw"] or 0 for t in out) / 1000
        print(f"    {len(out)} turbines in {len({t['project'] for t in out})} projects, {mw:,.0f} MW; "
              f"latest commissioning {max((t['year'] or 0) for t in out)}")
        return {"vintage": f"Canadian Wind Turbine Database ({len(out)} turbines)", "_files": ["Wind_Turbine_Database_en.xlsx"],
                "turbines": out}
