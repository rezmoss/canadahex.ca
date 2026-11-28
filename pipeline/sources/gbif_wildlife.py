"""Wildlife sightings in Canada from GBIF (the Global Biodiversity Information Facility), with each species' Wikipedia
summary and picture.

GBIF gathers observation records from iNaturalist (research grade), eBird, provincial and federal surveys, museums and
many other datasets. For each species below, the GBIF maps API gives the human observations GBIF places in Canada (its land and marine waters:
GBIF fills a blank country from the coordinates) from 2015 to 2025 as point counts on a fine
grid (zoom 3 tiles in plate carrée, 512 pixels a tile: about 0.044°, 3 to 5 km); the occurrence search gives the same
records' counts by month. The Wikipedia REST API gives an English and French summary of each species and its lead
picture; the picture's author and licence come from Wikimedia Commons.

Counts are records, not animals: they follow where people look (cities, roads, parks and whale-watching tours) as much
as where the animals are.

process() → {"species": [{key, sci, taxon, group, motif, habitat, fr, months[12], points: [[lon, lat, n], ...],
                          total, wiki: {en: {...}, fr: {...}}, image: {...}}]}
"""

from __future__ import annotations

import json
import time
import urllib.parse

from ..core.source import Source, SourceInfo
from ._mvt import decode

YEARS = "2015,2025"
ZOOM = 3
TILES = [(x, y) for x in range(1, 6) for y in range(0, 3)]  # 22.5° tiles over Canada and its waters (lon −157.5…−45)
TILE_DEG = 180 / 2 ** ZOOM

# key, scientific name, group, how it is drawn, where it shows (land | sea | water | air), Canadian French name
SPECIES = [
    ("moose", "Alces alces", "mammal", "moose", "land", "Orignal"),
    ("white_tailed_deer", "Odocoileus virginianus", "mammal", "deer", "land", "Cerf de Virginie"),
    ("mule_deer", "Odocoileus hemionus", "mammal", "deer", "land", "Cerf mulet"),
    ("elk", "Cervus canadensis", "mammal", "elk", "land", "Wapiti"),
    ("caribou", "Rangifer tarandus", "mammal", "caribou", "land", "Caribou"),
    ("bison", "Bison bison", "mammal", "bison", "land", "Bison d'Amérique"),
    ("black_bear", "Ursus americanus", "mammal", "bear", "land", "Ours noir"),
    ("grizzly", "Ursus arctos", "mammal", "bear", "land", "Grizzli"),
    ("polar_bear", "Ursus maritimus", "mammal", "bear", "land", "Ours blanc"),
    ("wolf", "Canis lupus", "mammal", "canid", "land", "Loup gris"),
    ("coyote", "Canis latrans", "mammal", "canid", "land", "Coyote"),
    ("red_fox", "Vulpes vulpes", "mammal", "fox", "land", "Renard roux"),
    ("arctic_fox", "Vulpes lagopus", "mammal", "fox", "land", "Renard arctique"),
    ("beaver", "Castor canadensis", "mammal", "beaver", "land", "Castor du Canada"),
    ("mountain_goat", "Oreamnos americanus", "mammal", "goat", "land", "Chèvre de montagne"),
    ("bighorn", "Ovis canadensis", "mammal", "sheep", "land", "Mouflon d'Amérique"),
    ("muskox", "Ovibos moschatus", "mammal", "muskox", "land", "Bœuf musqué"),
    ("lynx", "Lynx canadensis", "mammal", "lynx", "land", "Lynx du Canada"),
    ("raccoon", "Procyon lotor", "mammal", "raccoon", "land", "Raton laveur"),
    ("canada_goose", "Branta canadensis", "bird", "goose", "air", "Bernache du Canada"),
    ("snow_goose", "Anser caerulescens", "bird", "goose", "air", "Oie des neiges"),
    ("loon", "Gavia immer", "bird", "loon", "water", "Plongeon huard"),
    ("bald_eagle", "Haliaeetus leucocephalus", "bird", "eagle", "air", "Pygargue à tête blanche"),
    ("puffin", "Fratercula arctica", "bird", "puffin", "sea", "Macareux moine"),
    ("sandhill_crane", "Antigone canadensis", "bird", "crane", "air", "Grue du Canada"),
    ("snowy_owl", "Bubo scandiacus", "bird", "owl", "air", "Harfang des neiges"),
    ("great_blue_heron", "Ardea herodias", "bird", "heron", "air", "Grand Héron"),
    ("gannet", "Morus bassanus", "bird", "gannet", "sea", "Fou de Bassan"),
    ("orca", "Orcinus orca", "marine", "orca", "sea", "Épaulard"),
    ("humpback", "Megaptera novaeangliae", "marine", "humpback", "sea", "Rorqual à bosse"),
    ("beluga", "Delphinapterus leucas", "marine", "beluga", "sea", "Béluga"),
    ("narwhal", "Monodon monoceros", "marine", "narwhal", "sea", "Narval"),
    ("bowhead", "Balaena mysticetus", "marine", "bowhead", "sea", "Baleine boréale"),
    ("minke", "Balaenoptera acutorostrata", "marine", "minke", "sea", "Petit rorqual"),
    ("fin_whale", "Balaenoptera physalus", "marine", "fin", "sea", "Rorqual commun"),
    ("right_whale", "Eubalaena glacialis", "marine", "right", "sea", "Baleine noire de l'Atlantique Nord"),
    ("gray_whale", "Eschrichtius robustus", "marine", "gray", "sea", "Baleine grise"),
    ("pws_dolphin", "Lagenorhynchus obliquidens", "marine", "dolphin", "sea", "Dauphin à flancs blancs du Pacifique"),
    ("harbour_seal", "Phoca vitulina", "marine", "seal", "sea", "Phoque commun"),
    ("sea_otter", "Enhydra lutris", "marine", "otter", "sea", "Loutre de mer"),
    ("walrus", "Odobenus rosmarus", "marine", "walrus", "sea", "Morse"),
    ("sockeye", "Oncorhynchus nerka", "fish", "salmon", "water", "Saumon rouge"),
    ("atlantic_salmon", "Salmo salar", "fish", "salmon", "water", "Saumon atlantique"),
]

API = "https://api.gbif.org"
FILTER = f"year={YEARS}&basisOfRecord=HUMAN_OBSERVATION"
# Records GBIF places in Canada: GBIF fills a blank country from the coordinates, its land and marine (EEZ) areas
# included, so whales and seals offshore count when they are in Canadian waters.
COUNTRY = "&country=CA"
WIKI = "https://{lang}.wikipedia.org/api/rest_v1/page/summary/{title}"
LANGLINK = "https://en.wikipedia.org/w/api.php?action=query&format=json&prop=langlinks&lllang=fr&redirects=1&titles={title}"
COMMONS = ("https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=extmetadata|url"
           "&iiurlwidth=360&titles=File:{name}")


class GbifWildlife(Source):
    info = SourceInfo(
        id="gbif_wildlife",
        title="Wildlife observations in Canada, 2015–2025 (GBIF), with Wikipedia summaries",
        publisher="GBIF (Global Biodiversity Information Facility); Wikipedia and Wikimedia Commons",
        homepage="https://www.gbif.org/occurrence/search?country=CA&basis_of_record=HUMAN_OBSERVATION",
        license="GBIF records CC0 / CC BY / CC BY-NC (per dataset, cited through GBIF); Wikipedia text CC BY-SA 4.0; "
        "pictures under their Commons licences (credited)",
        description=f"Human observation records of {len(SPECIES)} Canadian mammals, birds, whales and fish, 2015–2025, "
        "counted on a ~4 km grid and by month, from the GBIF maps and occurrence APIs (iNaturalist research-grade "
        "observations, eBird, government surveys and other datasets). Records follow where people look as well as "
        "where animals live. Each species' summary and picture come from Wikipedia and Wikimedia Commons.",
        used_for=["Wildlife animation (where each animal appears, and in which months)", "Wildlife cards"],
    )

    def _json(self, url, rel, force):
        p = self.download(url, rel, force=force)
        return json.loads(p.read_text())

    def fetch(self, force=False):
        for key, sci, group, *_ in SPECIES:
            m = self._json(f"{API}/v1/species/match?strict=true&name={urllib.parse.quote(sci)}", f"match/{key}.json", force)
            taxon = m.get("usageKey")
            if not taxon:
                raise RuntimeError(f"GBIF has no match for {sci}")
            for x, y in TILES:
                self.download(f"{API}/v2/map/occurrence/density/{ZOOM}/{x}/{y}.mvt?srs=EPSG:4326&taxonKey={taxon}&{FILTER}{COUNTRY}",
                              f"tiles/{key}_{x}_{y}.mvt", force=force, expect_binary=True)
            # months: the same filter (the same records, counted by month)
            self.download(f"{API}/v1/occurrence/search?taxonKey={taxon}&{FILTER}{COUNTRY}&limit=0&facet=month&month.facetLimit=12",
                          f"months/{key}.json", force=force)
            title = urllib.parse.quote(sci.replace(" ", "_"))
            en = self._json(WIKI.format(lang="en", title=title), f"wiki/{key}.en.json", force)
            ll = self._json(LANGLINK.format(title=urllib.parse.quote(en["title"])), f"wiki/{key}.ll.json", force)
            pages = ll.get("query", {}).get("pages", {})
            fr_title = next((l["*"] for p in pages.values() for l in p.get("langlinks", [])), None)
            if fr_title:
                self.download(WIKI.format(lang="fr", title=urllib.parse.quote(fr_title.replace(" ", "_"))), f"wiki/{key}.fr.json", force=force)
            img = (en.get("originalimage") or {}).get("source")
            if img:
                parts = img.split("?", 1)[0].split("/")
                name = urllib.parse.unquote(parts[-2] if "/thumb/" in img else parts[-1])  # thumb/a/ab/<file>/<w>px-<file>
                self.download(COMMONS.format(name=urllib.parse.quote(name)), f"wiki/{key}.img.json", force=force)
            if not self.offline:
                time.sleep(1.0)

    def _points(self, key: str, tag: str) -> dict:
        pts = {}
        for x, y in TILES:
            for _layer, extent, gtype, ps, props in decode((self.raw_dir / f"tiles/{key}_{x}_{y}{tag}.mvt").read_bytes()):
                if gtype != 1:
                    continue
                for px, py in ps:
                    if not (0 <= px < extent and 0 <= py < extent):  # the tile buffer repeats its neighbours' points
                        continue
                    lon = -180 + (x + (px + 0.5) / extent) * TILE_DEG
                    lat = 90 - (y + (py + 0.5) / extent) * TILE_DEG
                    k = (round(lon, 3), round(lat, 3))
                    pts[k] = pts.get(k, 0) + int(props.get("total", 0))
        return pts

    def process(self):
        out = []
        for key, sci, group, motif, habitat, fr in SPECIES:
            match = json.loads((self.raw_dir / f"match/{key}.json").read_text())
            pts = self._points(key, "")
            facets = json.loads((self.raw_dir / f"months/{key}.json").read_text())
            months = [0] * 12
            for f in facets.get("facets", []):
                for c in f["counts"]:
                    months[int(c["name"]) - 1] = c["count"]
            wiki = {}
            for lang in ("en", "fr"):
                p = self.raw_dir / f"wiki/{key}.{lang}.json"
                if p.exists():
                    s = json.loads(p.read_text())
                    wiki[lang] = {"title": s.get("title"), "extract": s.get("extract"),
                                  "url": (s.get("content_urls") or {}).get("desktop", {}).get("page")}
            image = None
            ip = self.raw_dir / f"wiki/{key}.img.json"
            if ip.exists():
                pages = json.loads(ip.read_text()).get("query", {}).get("pages", {})
                for p in pages.values():
                    ii = (p.get("imageinfo") or [None])[0]
                    if not ii:
                        continue
                    md = ii.get("extmetadata", {})
                    val = lambda k: (md.get(k) or {}).get("value")
                    lic = val("LicenseShortName") or ""
                    if val("NonFree") or not lic or "fair use" in lic.lower():
                        continue
                    image = {"thumb": ii.get("thumburl"), "page": ii.get("descriptionurl"), "license": lic,
                             "file": p.get("title"),
                             "license_url": val("LicenseUrl"), "artist": val("Artist"), "credit": val("Credit")}
            out.append({"key": key, "sci": sci, "taxon": match["usageKey"], "group": group,  "motif": motif,
                        "habitat": habitat, "fr": fr, "months": months, "total": sum(pts.values()),
                        "points": [[lo, la, n] for (lo, la), n in sorted(pts.items())],
                        "match": {"status": match.get("status"), "rank": match.get("rank"), "name": match.get("scientificName"),
                                  "accepted": match.get("acceptedUsageKey")},
                        "wiki": wiki, "image": image})
            print(f"    {key:18s} {out[-1]['total']:>8,} records at {len(pts):>6,} points")
        return {"vintage": f"GBIF human observations in Canada, {YEARS.replace(',', '–')}",
                "_files": ["match", "tiles", "months", "wiki"], "years": YEARS, "species": out}
