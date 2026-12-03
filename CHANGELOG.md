# Changelog

Everything that changes in Canada Hex, newest first: new features, bug fixes, data updates and changes to how the
project is built. Times are Eastern (Toronto). Entries go under **Unreleased** as they are made; when they reach the
live site at [canadahex.ca](https://canadahex.ca/) they move under a dated heading.

Each entry says what changed for someone using the map or working on the code, in one or two lines. Kinds:
**Added** (new features), **Changed** (existing behaviour), **Fixed** (bugs), **Data** (new or refreshed sources),
**Performance**, **Docs**, **Removed**.

## Unreleased

### Added
- 2026-12-02 21:00 — **Exploring now.** A live pill at the bottom of the map (top right on phones) with the number of
  people on the site, their countries' flags, and bubbles as people arrive or move ("Brave Loon 🇩🇪 is exploring
  Halifax"). Click a bubble or open the list to fly there. Real visitors only, from a new Cloudflare Worker
  (`workers/presence/`); names are made up in English and French, and no IP address is stored. Hidden when the
  service is not reachable.

### Fixed
- 2026-12-02 20:43 — Added files the previous release imported but did not include (`ext/geo/clip.js`,
  `ext/citytiles/bridges.js`, `ext/citylife/`, the City life sprites and the grass/water city tiles). Without them the
  real geography, real city tiles and City life did not load on the live site.

### Docs
- 2026-12-02 20:43 — README brought up to date with the real-map work: real geography at close zoom, real city
  tiles, places, route shields and stations, City life, bridges, islands and rendering speed-ups. Six data sources
  missing from the table added (CanVec 1:50,000 coast, NRN local streets, population centres, ISED dwellings for city
  tiles, U.S. Census TIGER/Line, OpenStreetMap waterfalls), with OpenStreetMap (ODbL) and TIGER credits. Project
  layout now covers `tools/`, `docs/` and the extension system.
- 2026-12-02 20:43 — This changelog added; the README links to it, and contributors add an entry with every change.

## 2026-12-02 20:34 — City life, bridges, park and water tiles, faster close zooms

### Added
- **City life.** On a city drawn on its real streets, traffic drives the real streets on the right in the city's
  commuting mix (cars, SUVs, pickups, delivery trucks, buses, motorcycles, bicycles), people walk the sidewalks,
  children play in the parks, families picnic, joggers and dog walkers go round the paths, and canoes cross the water
  in town. Painted isometric sprites in 8 directions, depth-sorted against the buildings. Follows "Street life".
- **Bridges.** Wherever a street, collector, arterial or highway crosses the water at the city zooms, a bridge deck
  with its shadow, piers, parapets and railings is drawn on the road's real line.
- **Park and water ground tiles.** New grass and water ground sprites (9 of each) for the city tiles.

### Performance
- Moving things (traffic, people, animals, wind rotors) are drawn on their own canvas, so an animation tick repaints
  only what moves instead of the whole map.
- Panning slides the canvases instead of redrawing them, and renders at one device pixel per CSS pixel until the map
  stops, so a pan on a retina screen no longer stalls.
- Real-geography outlines are clipped to the view before they are drawn; close-zoom city renders no longer stroke
  whole tiles of shoreline and border.
- Regional roads, places and wind turbines use spatial grids, cached formatters and pre-drawn rotor frames.

## 2026-12-01 20:59 — The real map

From the region zooms in, the hex map hands over to the real geography of Canada (see
[docs/PLAN_V3_REAL_MAP.md](docs/PLAN_V3_REAL_MAP.md)).

### Added
- **Real geography.** The ocean, lakes, rivers, islands and borders on their real outlines (CanVec 1:1,000,000) in
  three levels of detail loaded as you zoom; detailed water under the cities (NHN 1:50,000); hill shading (MRDEM-30);
  land cover painted from the 30 m map. Hexes stay at the national zoom.
- **Real city tiles.** 1,026 cities and towns drawn as 1–20 square tiles on their real built-up area, typed from
  dwelling density and land cover (downtown, apartments, residential, suburbs, industry, parks, airport, port), with
  isometric buildings on the real street network at the street zooms. Hover a tile for its numbers.
- **Border cities across the river.** 18 American neighbours (Detroit, Buffalo, Port Huron, Bellingham …) from U.S.
  Census TIGER/Line, with the American falls from OpenStreetMap.
- **Places.** All 24,323 towns, villages, hamlets and First Nations reserves at their real point with their 2021
  population, fly-in places marked with a plane, all in search ("Places" switch).
- **Real roads and rail.** Highways, regional roads and ferries from the National Road Network, with route shields;
  arterials, collectors, gravel and resource roads in 100 km tiles at close zooms; railways from the National Railway
  Network with passenger stations and hover tips.
- **Landmarks on the real map.** Natural landmarks (waterfalls, dams, bridges, gorges, peaks) named at their real point;
  universities placed on their real campus (ODEF).

### Changed
- The site is served by Hugo straight from `static/`: the separate `web/` source folder and its copy step are gone.
  `layouts/home.html` stamps content-hash versions into every asset URL, and `static/_headers` caches assets for a year
  on Cloudflare Pages while the page itself is always revalidated.
- `static/dev/` (art gallery, trailer maker, sprite tests) is left out of the public build.

### Data
- New sources: National Road Network (highways and local streets), National Railway Network, CanVec 1:1,000,000 and
  1:50,000 Hydro, National Hydro Network, MRDEM-30, CGNDB place names, 2021 population and dwelling counts for census
  subdivisions, designated places and population centres, ODEF, TIGER/Line, OpenStreetMap waterfalls.
- Natural Earth now only draws lakes and rivers in the whole-country view and the neighbouring countries.

### Developer
- Pipeline core gains GeoPackage and shapefile readers, polygon clipping, a road-network graph and a PNG writer, all in
  the standard library; new tests for channels, city tiles, coast and names, NRN GeoPackages, places, polygon clipping
  and cache busting.

## 2026-11-28 13:10 — Robots, sitemap and 404

### Added
- `robots.txt`, `sitemap.xml` and a 404 page.

## 2026-11-28 12:42 — First release

The first public version: a Canadian adaptation of [usaciv](https://karpathy.ai/usaciv/) by Andrej Karpathy, with the
data pipeline rewritten for Canadian public sources.

### Added
- The hex map of all 10 provinces and 3 territories on a 25 km grid (Canada Albers), with terrain from elevation and
  land cover.
- 41 CMAs and 111 CAs with yield banners (Gold is GDP; other yields count workers by industry), City View with
  citizens and districts, and the Advisors and Explorer dashboards.
- Resources (power plants, mines, oil sands, oil and gas fields), ports, airports, military installations, wonders
  and trade routes.
- Lenses for population, income, housing, language, immigration, Indigenous peoples, broadband, crime, faith, the 2025
  federal election, disasters, wildfire, land cover and more; map layers for migration, pipelines and power lines,
  and Indigenous lands.
- Wildlife (43 animals placed by GBIF records), street life, wind turbines, city landmarks, and the living map
  (planes, ships, fishing boats, fires, aurora, earthquakes, seasonal farm work and hikers).
- The in-app Almanac with every source, URL, checksum and licence, and a French interface (`?lang=fr`).
