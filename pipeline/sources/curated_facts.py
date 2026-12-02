"""Facts gathered by hand from their publishers, kept as reviewed JSON in sources/curated/ with a link and the quoted
figure for each entry (re-check them when a new year is published):

* port_tonnage: each Canada Port Authority's latest full-year cargo tonnage, from its own annual report, results page
  or news release (or the release as reprinted where the port's site blocks scripts; the note says so). Ports that
  publish no total (Saint John, Nanaimo, Port Alberni) have none.
* sara_status: each wildlife species' status on Schedule 1 of the Species at Risk Act (the consolidated Act), by
  population where they differ, with COSEWIC's newer assessment where it differs.
"""

from __future__ import annotations

import json
from pathlib import Path

from ..core.source import Source, SourceInfo

HERE = Path(__file__).parent / "curated"


class _Curated(Source):
    file = ""

    def fetch(self, force=False):
        pass  # nothing to download: the file is checked in

    def _load(self):
        return json.loads((HERE / self.file).read_text())


class PortTonnage(_Curated):
    file = "port_tonnage.json"
    info = SourceInfo(
        id="port_tonnage",
        title="Cargo tonnage of the Canada Port Authorities (their 2024–2025 results)",
        publisher="The Canada Port Authorities (annual reports and news releases)",
        homepage="https://tc.canada.ca/en/marine-transportation/ports-harbours-anchorages/canada-port-authorities",
        license="Facts quoted from public reports, with links",
        description="Each port authority's latest full-year total cargo, in tonnes, as the port published it "
        "(2025 for most, 2024 for Windsor). Saint John, Nanaimo and Port Alberni publish no total.",
        used_for=["How often ships leave each port in the animation", "Port tooltips"],
    )

    def process(self):
        rows = self._load()
        have = [r for r in rows if r.get("tonnes")]
        print(f"    {len(have)} of {len(rows)} ports with a tonnage; largest {max(have, key=lambda r: r['tonnes'])['id']}")
        return {"vintage": "Port authority results, 2024–2025", "_files": [], "ports": rows}


class SaraStatus(_Curated):
    file = "sara_status.json"
    info = SourceInfo(
        id="sara_status",
        title="Species at Risk Act Schedule 1 status of the wildlife species shown",
        publisher="Government of Canada (Species at Risk Act, consolidated); COSEWIC",
        homepage="https://laws-lois.justice.gc.ca/eng/acts/S-15.3/FullText.html",
        license="Open Government Licence – Canada (facts from the Act)",
        description="For each species in the wildlife animation, the populations listed on Schedule 1 of the Species "
        "at Risk Act and their status (Extirpated, Endangered, Threatened, Special Concern), and COSEWIC's assessment "
        "where it is newer.",
        used_for=["Wildlife cards: conservation status"],
    )

    def process(self):
        d = self._load()
        print(f"    {len(d)} species, {sum(1 for v in d.values() if v['sara'])} with listed populations")
        return {"vintage": "Species at Risk Act, Schedule 1 (consolidated to 2026-11-12)", "_files": [], "species": d}


class IslandsCurated(_Curated):
    file = "islands.json"
    info = SourceInfo(
        id="islands",
        title="Canada's large and notable islands: area, population and a fact",
        publisher="Natural Resources Canada (Atlas of Canada); Statistics Canada (2021 Census); others as cited per island",
        homepage="https://www150.statcan.gc.ca/n1/pub/11-402-x/2012000/chap/geo/tbl/tbl02-eng.htm",
        license="Facts from public sources, with links per island",
        description="Every island of the Atlas of Canada's list of the largest islands down to about 2,000 km², and "
        "about 30 small but well-known islands, each with its land area, 2021 population (or a cited estimate) and "
        "one fact, in English and French.",
        used_for=["Island labels and markers on the map, with their details"],
    )

    def process(self):
        d = self._load()
        print(f"    {len(d)} islands ({sum(i['kind'] == 'large' for i in d)} large)")
        return {"vintage": "Atlas of Canada islands; 2021 Census", "_files": [], "islands": d}


class LandmarkPoints(_Curated):
    file = "landmark_points.json"
    info = SourceInfo(
        id="landmark_points",
        title="Real points of the city landmarks",
        publisher="The landmarks' own sites and map listings",
        homepage="https://www.pc.gc.ca/en/lhn-nhs",
        license="Facts (coordinates)",
        description="Latitude and longitude of each city's best-known landmark, where the map stands its picture "
        "at the closest zooms, and of each big city's downtown core, where its towers crowd.",
        used_for=["City landmarks at their real points"],
    )

    def process(self):
        d = self._load()
        return {"vintage": "2026", "_files": [], "points": d["points"], "centres": d.get("centres", {}),
                "famous": d.get("famous", [])}
