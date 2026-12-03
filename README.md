# Canada Hex

**The real Canada, drawn like a turn-based strategy map, built entirely from public data.**

[![Live site](https://img.shields.io/badge/live-canadahex.ca-c8102e)](https://canadahex.ca/)
[![License: MIT](https://img.shields.io/badge/code-MIT-blue)](LICENSE)
[![Data: Open Government Licence – Canada](https://img.shields.io/badge/data-OGL--Canada-green)](#credits-and-licence)

[![Canada Hex](static/og-image.png)](https://canadahex.ca/)

Canada Hex is a visualizer, not a game. It draws Canada like a 4X strategy map: hex terrain from elevation and land cover,
cities with yield banners built from GDP and census job counts, real power plants, mines and oil sands as resources,
roads, railways, ports, bases and wonders on the tiles, lenses, a City View with citizens and districts, and a council
of Advisors. Zoom in and the hexes give way to the real map: real coastlines, lakes and rivers, every road and railway,
every town and village, and each city painted as tiles on its real built-up area, with traffic on its real streets and
people in its parks. Every number traces back to a public source in the in-app **Almanac**.

It is a static site: plain ES modules and Canvas 2D, with no framework, no npm and no data API at runtime. The data is
built by a small Python pipeline that uses only the standard library, from public downloads that need no API keys.

Canada Hex is a Canadian adaptation of [usaciv](https://karpathy.ai/usaciv/) by Andrej Karpathy (MIT), which draws the
United States the same way. It was forked from `usaciv-source.zip` as downloaded on 2026-11-27 (SHA-256
`52b3b2c3cf189b8ceff2376c48188db7ec88634d6a0f73ae254077ed50306314`). The engine, art style and app come from usaciv;
the data pipeline is rewritten for Canadian sources.

**Contents:** [What's in it](#whats-in-it) · [Quick start](#quick-start) · [How it works](#how-it-works) ·
[Data sources](#data-sources) · [Français](#français) · [Reading the map honestly](#reading-the-map-honestly) ·
[Contributing](#contributing) · [Changelog](#changelog) · [Credits and licence](#credits-and-licence)

## What's in it

- **The map.** All 10 provinces and 3 territories on a 25 km hex grid (Canada Albers equal-area): Arctic islands,
  tundra, taiga and boreal forest, the Prairies' fields, the Rockies, the Great Lakes and Hudson Bay. The United
  States and Greenland are shown under a fog for context.
- **The real map up close.** From the region zooms in, the hex map hands over to real geography: the ocean, lakes,
  rivers, islands and borders on their real outlines (CanVec 1:1,000,000, in three levels of detail loaded as you
  zoom), detailed rivers and lakes under the cities (National Hydro Network 1:50,000), hill shading from the 30 m
  elevation model (MRDEM-30), and land cover painted from the 30 m land cover map. The hexes stay at the national zoom.
- **Real cities.** 1,026 cities and towns are drawn as 1 to 20 square tiles laid on their real built-up area (2021
  population centres) instead of one hex sprite. Each tile is typed from its dwellings per km² and land cover:
  downtown, apartments, residential, suburbs, industry and commerce, parks and open land, airport or port. The border
  cities continue across the river into 18 American neighbours (Detroit, Buffalo, Port Huron, Bellingham …). Hover a
  tile for its type and the numbers behind it. At the street zooms the city is drawn as isometric blocks on its real
  street network (National Road Network), with grass and water ground tiles, parks and bridge decks wherever a road
  crosses the water.
- **Places.** All 24,323 towns, villages, hamlets and First Nations reserves (Canadian Geographical Names Database,
  with 2021 populations) at their real point: towns as dots, villages and hamlets as clusters of houses sized by
  population, reserves with a small flag, fly-in and boat-in places with a small plane. Bigger places show from farther
  out, and every place is in search.
- **Cities.** The 41 census metropolitan areas (CMAs) and 111 census agglomerations (CAs), each placed at its largest
  built-up area. Yields: Food, Production, Science and Culture count employed residents by industry (2021 Census);
  **Gold is GDP** (Statistics Canada; estimated ≈ for CAs, which have no published GDP).
- **City View.** Citizens drawn as person icons by occupation (NOC 2021), age, commute, education and immigrant
  status; districts from real industry specialisation (location quotients of 4-digit NAICS groups), with city types
  such as Oil town (Calgary), Mining town (Sudbury), Aluminium town (Saguenay), Potash town (Saskatoon), Motor city
  (Windsor), Steel town (Hamilton), Military town (Kingston, Halifax) and Capital city (Ottawa – Gatineau).
- **Resources.** Hydro, nuclear, gas, coal, wind, solar and biomass power plants; gold, nickel, copper, iron, uranium,
  potash and diamond mines; oil sands; oil and gas fields.
- **Roads and rail.** Highways, regional roads and ferries on their real lines (National Road Network), with route
  shields (Hwy 401, A-20, the Trans-Canada …) along them; at close zooms the arterials, collectors, gravel and
  resource roads load in 100 km tiles. Railways on their real lines (National Railway Network) with passenger
  stations; hover a highway, railway or station for its name, class and services.
- **Tile improvements.** The 17 Canada Port Authorities and other harbours, and the busiest airports by passengers.
- **Military.** National Defence installations as forts by service, the largest ranges as restricted ground, and
  serving members and veterans by province and city (2021 Census).
- **Wonders.** The most-visited national parks, the universities with the most Canada Research Chairs, and Canada's
  UNESCO World Heritage Sites.
- **Trade routes.** The largest freight flows between metro areas and regions (Canadian Freight Analysis Framework).
- **Lenses.** Population, population change 2016–2025 (with a year slider), income, low income, unemployment, housing
  stress, age, immigrants, newcomers, visible minorities, Indigenous peoples, French, bilingualism, degrees, commute,
  transit, homeownership, broadband, crime severity, faith, largest religious group, the 2025 federal election
  (winning party, margin, turnout), disasters, wildfire (with a window slider back to 1972), forest, farmland,
  built-up land and tundra.
- **Map layers.** Migration routes (the largest net flows of people between cities), pipelines and power lines
  (historical CanVec mapping), and Indigenous lands in the Canada Lands Survey System, each with an on-map key.
- **Exports.** Domestic goods exports for each CMA in the city panel and the Commerce advisor.
- **Wildlife.** 43 animals (moose, bears, caribou, geese, loons, whales, seals, salmon…) appear where people have
  recorded them (GBIF observations, 2015–2025) and in the months they are seen. Click one for its card: names, Species
  at Risk Act status, the records behind it, its season, a Wikipedia excerpt and a photo.
- **Street life.** Zoomed right in on a city, the tile's mix of houses, plexes and towers follows the census dwelling
  types; traffic follows how people commute; cranes stand for housing starts (CMHC); police scenes play more often
  where vehicle theft, break-ins, robbery and theft are more frequent per person, their kind following the same rates
  (the scenes themselves are made up). The skyline is stylized: its share of tower blocks is influenced by, not
  counted from, the households living in high-rise apartments.
- **City life.** On a city drawn on its real streets, cars, SUVs, pickups, delivery trucks, buses, motorcycles and
  bicycles drive the real streets on the right in the city's commuting mix (2021 Census), people walk the sidewalks,
  children play in the parks, families picnic, joggers and dog walkers go round the paths, and canoes cross the
  rivers and lakes in town. Everything that moves is depth-sorted against the buildings, so nothing drives over a roof.
  Follows the "Street life" switch.
- **Islands.** Canada's largest islands are named on the map; well-known small islands too small for a hex (the
  Toronto Islands, Wolfe, Pelee, Grand Manan, Sable, Fogo …) are drawn with their real outline. Hover one for its area,
  population and a fact.
- **Wind turbines.** All 7,841 utility-scale wind turbines in Canada at their real positions (NRCan's Canadian Wind
  Turbine Database), rotors turning; hover one for its wind farm.
- **Art.** Terrain, glyphs and icons are drawn in code. Animals, vehicles, ships, city buildings and ground tiles, the
  people and traffic of City life, and each city's landmark are painted sprites (generated images, keyed to
  transparency, in `static/img/sprites/`); landmarks stand on their city tile as isometric buildings. Landmarks that
  are part of the land itself (waterfalls, dams, bridges, gorges, peaks) are named at their real point instead.
- **Fast at every zoom.** Moving things (traffic, people, animals, rotors) are drawn on their own canvas, so an
  animation tick repaints only what moves; panning slides the canvases instead of redrawing them and renders at one
  pixel per CSS pixel until the map stops; real-geography outlines are clipped to the view before they are drawn.
- **Living map.** Planes take off as often as each airport's passengers allow, ships leave ports by cargo tonnage,
  fishing boats work each coast by its landings; fires smoke at the last 24 hours' satellite hotspots, northern lights
  shimmer where NOAA forecasts aurora, quakes of the last 30 days ripple; combines and seeders work the Prairies in
  season and hikers walk the busiest national parks in summer.
- **Français.** A FR/EN switch in the top bar (or `?lang=fr`); see "French" below.
- **Exploring now.** A pill at the bottom of the map shows how many people are on Canada Hex right now and the flags
  of the countries they are visiting from; live bubbles say who just arrived and which city or province they are
  looking at ("Brave Loon 🇩🇪 is exploring Halifax"). Click a bubble, or open the list, to fly there. These are real
  visitors counted by a small presence service (`workers/presence/`); names are made up (an adjective and a Canadian
  animal) and nothing else about anyone is kept or shown.
- **Advisors and Explorer.** Docked dashboards by theme, and a table/scatter plot of any column for the provinces,
  cities or 293 census divisions, linked to the map.

## Quick start

You need [Hugo](https://gohugo.io/) to preview the site and Python 3.11+ (standard library only) to rebuild it.

```bash
git clone https://github.com/rezmoss/canadahex.ca.git
cd canadahex.ca
hugo server          # preview at http://localhost:1313/
```

The app is `static/` itself (committed, so previewing needs no data download). `hugo` builds `public/` for hosting
(Cloudflare Pages: build command `hugo`, output directory `public`).

### Working on the app or the data

Edit `static/` directly and keep `hugo server` running: there is no copy step. The pipeline writes its output straight
into `static/data/`, and `layouts/home.html` stamps cache-busting versions (content hashes) into the page every time Hugo
renders it, so a reload always shows the current files.

```bash
hugo server                          # the site at http://localhost:1313/ (static/dev/ too; `hugo` leaves it out)
python3 -m pipeline check            # validate static/data and print a data-quality report
python3 -m pipeline serve            # static/ as plain files at http://127.0.0.1:8765, no Hugo needed
```

To refresh the data from the original sources (downloads several GB into `data/raw/`, which is not committed):

```bash
python3 -m pipeline list             # every source and builder
python3 -m pipeline all              # fetch + process + build everything, then check
python3 -m pipeline fetch statcan_census && python3 -m pipeline process statcan_census
python3 -m pipeline build --deps cities   # one builder and what it depends on
```

Tests: `python3 -m unittest discover -s tests` (or `pytest`).

### The "exploring now" presence service

The live visitor count comes from a Cloudflare Worker with one Durable Object (`workers/presence/`, about 200 lines,
state in memory only). It answers on `canadahex.ca/api/presence`; without it (for example under `hugo server`) the
widget simply stays hidden.

```bash
cd workers/presence
npx wrangler deploy                  # needs Durable Objects on the Cloudflare account (the free plan has them)
npx wrangler dev                     # local; open the site with ?presence=http://localhost:8787/api/presence
```

Each open tab sends a heartbeat every 30 seconds while visible (about 120 requests an hour per visitor, so the free
Workers plan's 100,000 requests a day cover roughly 800 visitor-hours).

## How it works

The flow is **source → interim → builder → static/data**, as in usaciv. `docs/DATA_CONTRACTS.md` documents the shape of
every file; the contract keeps usaciv's vocabulary, so "state" means province or territory, "county" means census
division and "cbsa" means a CMA/CA code.

```
pipeline/
  core/       cached downloads with a provenance manifest, projection (Canada Albers; Lambert for rasters), hex grid,
              Statistics Canada table reader, ArcGIS REST paging, a cloud-optimised GeoTIFF reader (LZW), GeoPackage
              and shapefile readers, polygon clipping, a road-network graph and a small PNG writer
  sources/    one module per data source: fetch() raw files, process() → data/interim/<id>.json
  build/      builders that put the sources onto the hex map → static/data/*.json, and the close-zoom tiles
              (static/data/geo/, land/, rt/, cs/: real geography, land cover, regional roads, city streets) that
              the app loads as you zoom
  check.py    validates static/data and prints a data-quality report
  package.py  optional upload bundle (dist/canadahex/, canadahex.zip)
static/       the app, served by Hugo as is (index.html, js/, css/, img/, data/); static/dev/ holds art and trailer
              tools (kept off the public site)
layouts/      the Hugo template: static/index.html with cache-busting versions stamped in
tests/        unit tests for the pipeline
workers/      presence/: the Cloudflare Worker behind "exploring now" (deployed separately with wrangler)
tools/        development helpers: slice_sprites.py cuts a generated sprite sheet into WebP sprites (needs Pillow;
              the site and the pipeline do not)
docs/         DATA_CONTRACTS.md (every data file's shape) and PLAN_V3_REAL_MAP.md (the design of the real map)
```

The app (`static/js/`) is `main.js` and the hex renderer in `render/`, plus extensions in `static/js/ext/`, each a
folder whose `index.js` exports `install(app)`. They are listed in `static/js/ext/index.js`; a missing or failing
extension is logged and skipped, so the rest of the map still works.

To add a data source, drop a module in `pipeline/sources/` with a `Source` subclass and its `SourceInfo`; it is
discovered automatically and appears in the Almanac.

Two details specific to Canada:

- When this was built (November 2026), Statistics Canada's census profile and boundary pages answered scripted requests with a browser challenge (HTTP 403), so the pipeline reads
  the same figures from the census **data tables** (zipped CSVs at `www150.statcan.gc.ca/n1/tbl/csv/`) and the
  boundaries from Statistics Canada's ArcGIS map service.
- The 30 m land cover is a 2 GB file; the pipeline reads only one built-in ~1.9 km overview (about 30 tiles) with HTTP
  range requests.

## Data sources

All public, none needs a key. The in-app Almanac (generated into `static/data/sources.json`) lists the exact files, URLs,
retrieval dates, SHA-256 checksums, licences and caveats for each.

| Source | Publisher | Used for |
|---|---|---|
| 2021 Census of Population, data tables | Statistics Canada | City and province panels, yields, citizens, districts, division lenses |
| 2021 Census cartographic boundaries | Statistics Canada | Provinces, census divisions, CMA/CA footprints, city positions |
| Population estimates, July 1 | Statistics Canada | Growth 2021–2025, yearly population |
| GDP by CMA; GDP by industry and province | Statistics Canada | Gold (GDP), GDP by industry |
| Canadian Freight Analysis Framework (2017) | Statistics Canada | Trade routes |
| Air passenger traffic at Canadian airports | Statistics Canada (positions: OurAirports) | Airports |
| 2021 Census military service status | Statistics Canada | Serving members and veterans |
| 2020 Land Cover of Canada (30 m) | Natural Resources Canada | Land cover (per hex, and painted when zoomed in) |
| Power plants (NACEI) | Natural Resources Canada | Power plants (data as of about 2017) |
| Producing mines and oil & gas fields (map 900A, 2025) | Natural Resources Canada | Mines, oil sands, oil and gas fields |
| National Burned Area Composite | Natural Resources Canada (Canadian Forest Service) | Wildfire |
| National park boundaries (CLSS) | Natural Resources Canada | Park wonders |
| Directory of Federal Real Property | Treasury Board of Canada Secretariat | Military installations |
| Parks Canada attendance 2024-25 | Parks Canada | Park wonders by visitors |
| Canada Research Chairs 2025 allocations | Government of Canada | University wonders |
| Canadian Disaster Database | Public Safety Canada | Disasters |
| Canada Port Authorities | Transport Canada (positions: Natural Earth) | Ports |
| World Heritage List | UNESCO | Landmark wonders |
| 45th general election, official results and riding boundaries | Elections Canada | Election lenses |
| Interprovincial and intraprovincial migrants by CMA/CA (17-10-0154) | Statistics Canada | Migration routes |
| Trade by exporter characteristics, by CMA (12-10-0137) | Statistics Canada | City exports |
| Crime Severity Index (35-10-0026) | Statistics Canada | Crime severity lens and city panel |
| National Broadband Data (pseudo-household speeds) | Innovation, Science and Economic Development Canada | Broadband lens |
| CanVec 1:250 000, Resource Management | Natural Resources Canada | Pipelines and power lines |
| Aboriginal lands (CLSS) | Natural Resources Canada | Indigenous lands layer |
| Wildlife observations, 2015–2025 (GBIF); Wikipedia and Wikimedia Commons | GBIF; Wikimedia | Wildlife animation and cards |
| Species at Risk Act, Schedule 1 (consolidated) | Government of Canada | Wildlife cards |
| Dwelling types (98-10-0040); housing starts (34-10-0154) | Statistics Canada; CMHC | City tiles, cranes |
| Incidents by detailed violation (35-10-0177) | Statistics Canada | Police scenes |
| Port authority results (tonnage) | The 17 Canada Port Authorities | Ships, port tooltips |
| Commercial sea-fisheries landings | Fisheries and Oceans Canada | Fishing boats |
| Fire hotspots (CWFIS) | Natural Resources Canada | Fires and smoke (last 24 h) |
| OVATION aurora forecast, Kp index | NOAA Space Weather Prediction Center | Northern lights |
| Earthquakes (FDSN event service) | Natural Resources Canada, Earthquakes Canada | Quake ripples (last 30 days) |
| Canadian Wind Turbine Database | Natural Resources Canada | Wind turbines |
| ETOPO1 | NOAA NCEI | Relief, ocean depth |
| Natural Earth 1:50m and 1:10m | Natural Earth | Lakes and rivers in the whole-country view, neighbouring countries |
| National Road Network (NRN) | Statistics Canada (provinces, territories, NRCan) | Highways, regional roads, ferries, route numbers |
| National Railway Network (NRWN), GeoBase | Natural Resources Canada | Railways, trains, passenger stations |
| CanVec 1:1 000 000 (Admin, Hydro) | Natural Resources Canada | Real coastline, islands, lakes, rivers and borders when zoomed in |
| National Hydro Network (NHN), 1:50 000, work units under the cities | Natural Resources Canada | Detailed rivers, lakes and islands at city zoom |
| CanVec 1:50 000 Hydro | Natural Resources Canada | The ocean around the coastal cities |
| National Road Network (NRN): local streets under the cities | Statistics Canada (provinces, territories, NRCan) | City streets, city traffic, bridges |
| Population centres, 2021 (98-10-0011) and boundaries | Statistics Canada | Real city outlines and city tiles |
| National Broadband Data pseudo-household points (2021 dwellings) | Innovation, Science and Economic Development Canada | Dwelling density of city tiles |
| TIGER/Line urban areas and streets | U.S. Census Bureau | The American side of the border cities |
| Waterfalls across the border (Overpass API) | OpenStreetMap contributors | American Falls, Bridal Veil Falls and other US falls |
| Medium Resolution Digital Elevation Model (MRDEM-30) | Natural Resources Canada | Hill shading of the land when zoomed in |
| Canadian Geographical Names Database (CGNDB) | Natural Resources Canada | Every town, village, hamlet and reserve |
| Population and dwelling counts, 2021: census subdivisions (98-10-0002), designated places (98-10-0012) | Statistics Canada | Population of small places |
| Open Database of Educational Facilities (ODEF) v3.0 | Statistics Canada | Universities on their real campus |
| Large and notable islands (curated facts) | Natural Resources Canada (Atlas of Canada); Statistics Canada; others cited per island | Island cards |

## Français

The interface is written in English; `static/js/i18n.js` translates it in the browser from `static/data/i18n/fr.json`, a
dictionary of every string the interface shows (numbers become placeholders `{0}`, `{1}` and come back in French
format: 6,2 M, 16 136, 12,5 %). A string missing from the dictionary simply stays in English. Open the site with
`?lang=fr&i18n-debug` and read `window.__i18nMissing` to list what is missing. The dictionary was drafted by machine
translation and reviewed; corrections go straight into `fr.json`.

## Reading the map honestly

- **Yields are names given to real figures.** Gold is GDP; the other yields count employed residents by industry
  (2021 Census, counted where people live).
- **Years differ.** The census is 2021 (incomes 2020); city GDP is 2022 and provincial GDP 2023; growth runs to 2025;
  power plants are about 2017 and freight flows 2017; disasters run to 2022; pipelines and power lines were mapped up to
  2002; the election is 2025; exports and crime are 2025. Each figure says its year.
- **Estimates are marked.** GDP for census agglomerations is estimated (≈) from their share of their province's
  workers outside the CMAs. Suppressed census cells become null, and the census-derived shares stay null when a part
  they need is missing.
- **Positions are schematic at the national zoom, real up close.** Each hex is about 1,600 km², and districts show
  what a city specialises in, not where the jobs are. Zoomed in, coastlines, water, roads, railways, streets and
  places are on their real lines and points, simplified for the zoom. A city tile's type follows its real dwelling
  density and land cover, but the buildings drawn on it are illustrations, not a survey of what stands there.
- **The animation is drawn, the rules are data.** Where an animal, ship, crane, car or police scene shows and how often
  follows the published figures; the scenes themselves are illustrations, not events. City traffic follows the
  commuting mix, but where each car goes and the people in the parks are made up. Wildlife records follow where
  people look as much as where animals live. Fires, aurora and quakes are a snapshot taken when the site was built.
- **Explorers are real, their names are not.** The count, flags and places come from people who actually have the map
  open. The country is the one Cloudflare sees for the connection (a VPN shows the VPN's country). The IP address is
  used only in memory to stop one address adding many explorers, and is never stored or shown.
- **Selections are rules, not opinions.** Wonders, forts, districts and trade routes are picked by rules published in
  the data files and shown in the app.

## Contributing

Canada Hex is an open project and everyone is welcome to help. Ideas, new features, bug fixes and data corrections
are all welcome.

- **Spotted a wrong number?** [Open an issue](https://github.com/rezmoss/canadahex.ca/issues) with the city or
  province, what the map shows, and the source you think is right.
- **Have an idea?** Open an issue to discuss a new lens, layer, data source or improvement.
- **Want to code?** Fork the repo, make your change in `static/` or `pipeline/`, run `python3 -m pipeline check` and the
  tests, then [send a pull request](https://github.com/rezmoss/canadahex.ca/pulls). New interface text should get a
  French entry in `static/data/i18n/fr.json`.
- **Keep the docs current.** Every pull request that adds a feature, fixes a bug or changes behaviour adds an entry to
  [CHANGELOG.md](CHANGELOG.md) under "Unreleased", and updates this README when it changes what the map shows, a data
  source, a command or the project layout.

## Changelog

What changed and when, newest first, is in [CHANGELOG.md](CHANGELOG.md): every feature, fix and data update, each with
its date and time.

## Credits and licence

Made by [Rez Moss](https://rezmoss.com), adapted from [usaciv](https://karpathy.ai/usaciv/) by Andrej Karpathy.

**Code:** MIT, see [LICENSE](LICENSE). The licence covers the code only.

**Data:** contains information licensed under the
[Open Government Licence – Canada](https://open.canada.ca/en/open-government-licence-canada) and the
[Statistics Canada Open Licence](https://www.statcan.gc.ca/en/terms-conditions/open-licence) (adapted from Statistics
Canada, Natural Resources Canada, Parks Canada, Public Safety Canada, Transport Canada, Fisheries and Oceans Canada,
Innovation, Science and Economic Development Canada, Canada Mortgage and Housing Corporation and the Treasury Board
Secretariat). This does not constitute an endorsement by Statistics Canada or any other government body. Natural Earth
and OurAirports data are public domain; ETOPO1, the NOAA aurora forecast and the U.S. Census Bureau's TIGER/Line files
are U.S. Government works; waterfalls across the border are © OpenStreetMap contributors, available under the
[Open Database Licence](https://opendatacommons.org/licenses/odbl/); Elections Canada
data are used under its terms of use; UNESCO World Heritage data under UNESCO's terms; wildlife records come through
GBIF under each dataset's licence; Wikipedia text is CC BY-SA 4.0 and photos are under their Wikimedia Commons licences
(credited in the app).

The look is inspired by turn-based 4X strategy games, but the art is original. This project is not affiliated with or
endorsed by any game publisher or government.
