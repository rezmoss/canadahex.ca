# Plan v3: a real map of Canada in our cartoon city-builder style

Prepared 2026-11-30, revised after review. **Decisions agreed:** tile count grows from 10 (100k) to 20 (Toronto), fewer
for small towns; keep hexes at the national zoom; pilot Toronto + Peterborough; a "place" is every incorporated place
and reserve plus any populated place with a 2021 dwelling within 2 km.

**Status**
- Phase 0: done. NRN GeoPackage schema confirmed; stdlib reader `pipeline/core/gpkg.py`.
- Phase 1 (real roads and rail): done.
  - **Highways:** NRN highways in three classes by each province's numbering (Trans-Canada & freeway, major,
    secondary), gaps repaired through the real network, divided highways on their centreline, ferries.
  - **Regional roads** in 580 tiles of 100 km, loaded at close zooms (arterials, collectors, resource and winter
    roads, gravel roads).
  - **Rail:** NRWN with double track merged; trains run on the real track; 603 passenger stations in the data, not yet
    drawn.
  - **Route shields** along highways.
  - **Connections:** 152/152 cities on the main network, checked by `pipeline check`.
- Phase 2 (real geography at region zoom): done.
  - **Source:** CanVec 1:1M (`canvec_geo`): coastline from the ocean polygons, 128,702 lakes, 226,024 river lines,
    real borders.
  - **Tiles:** `geo_tiles` cuts it into three levels (400 / 200 / 100 km tiles, 4 / 21 / 35 MB), each with its own
    simplification.
  - **Drawing:** from the region zoom (hex radius ≥ 10 px), `map.js` paints the hex land colours, pours the real ocean
    and lakes over them (shallows, foam line, lake rim), and clips the hex grid and glyphs to real land. Real rivers
    and borders replace the hex ones. Islands are named at their real place, not drawn enlarged.
  - **Switch:** "Real coastline" in the Map menu.
  - **Painted land** (`land_tiles`): land cover (2020, 1.9 km overview) with soft class edges plus hill shading from
    MRDEM-30 (960 m overview, new source `mrdem`), PNG tiles at 4 km and 1 km pixels (1.4 + 16.7 MB). Terrain view
    only; the lenses stay per hex. Over painted land the hex grid and the hex-shaped ground stamps are left out;
    trees, peaks and the other standing art stay.
  - **Still per hex:** the data overlays (Indigenous lands, military ranges, lenses), and things on the water (ships,
    whales, the shore towns workaround).
- Phase 3 (city tiles): done for every city on the map (152), not just the pilot.
  - **Builder:** `city_tiles` matches each city to its 2021 population centre and lays 1–20 square tiles of 2/4/8 km on
    a nationwide grid. Tiles grow from the densest square by dwellings; a square holding an airport comes first.
  - **Types:** downtown, apartments, residential, suburbs, industry, parks, airport and port, from ISED dwellings, land
    cover and airports/ports.
  - **Shape:** each tile's land mask follows the real coastline; its street grid turns with the real street
    direction measured from the regional roads.
  - **Art** (`render/art/citytiles.js`): top-down ground and streets under the real roads; standing 2.5D buildings
    over them. Downtown height scales with the city (a skyline for Toronto, a main street for Peterborough); the
    city's landmark (CN Tower …) stands downtown; the airport tile is an industrial district with the airfield at
    the real airport position. Hover a tile for its numbers.
  - **Zoom and old art:** the camera zooms to 160 px/km. The hex city sprite and street life are left out for
    these cities while the real map is shown.
  - **Real map fixes:** zoomed in, the map waits for the real tiles (up to 1.5 s for the painted land) instead of
    flashing the hex map. Islands in lakes and rivers (CanVec Land `island_2`: Montréal, Laval …) are painted back
    as land.
  - **Gaps:** 27 cities get fewer tiles than their rule (their built-up area runs out at that tile size; `pipeline
    check` lists them). Buildings can stand on a highway that crosses a tile. University and other wonder plaques
    still sit at the city's hex centre, not at the campus. Campus tiles need real facility positions.
- Old map retired: the real geography is drawn at every zoom, the country view included (a light level `gn`; the
  "Real coastline" switch still brings the hex map back). On a page load only the sea shows until the real map's
  layer is installed, never the hex map. Over painted land the hex terrain art (trees, barns, peaks) is left out;
  hex landmark drawings and the hex positions of shore towns are not used while the real map is shown.
- Real positions for everything on the real map: builders no longer move sites onto land hexes (military,
  wonders, Indigenous markers keep their real point); island airports stand on their real island; universities on
  their main campus (Statistics Canada ODEF, new source `statcan_odef`); banners over the real downtown; the selected
  city outlined along its tiles, the selected province along its real border (`provinces.json`); no hex outline under
  the mouse.
- Phase 4 (every place): done.
  - **Sources:** `cgndb_places` (CGNDB, 33,105 populated places and reserves), `statcan_popcounts` (2021 counts of
    5,161 census subdivisions and 1,685 designated places).
  - **Builder:** `places` keeps every population centre, every incorporated place and reserve, and every other named
    community with a 2021 dwelling within 2 km. Result: 24,323 places (4,167 towns, 5,114 villages, 11,975 hamlets,
    3,067 reserves). Populations come from the census where the name matches uniquely, else are estimated (≈) from
    dwellings. Road access is checked against the NRN: 1,130 places have no road, 61 only a winter road.
  - **No place lost:** `pipeline check` fails if a population centre or a kept place is missing.
  - **Towns:** every other population centre of 1,000+ (874 towns) now has real tiles too.
  - **Map:** the Places layer draws towns as dots, villages and hamlets as house clusters (kept off the water),
    reserves with a flag, and a plane for places without a road. Names show by size as you zoom; all are in search.
- Cleanup: done.
  - **Indigenous lands:** drawn from their surveyed outlines (`indigenous_shapes.json`, 3,375 parcels, 80 m); a marker
    only where a parcel is too small to see.
  - **Parks:** the real CLSS outline (`park_shapes.json`).
  - **Military ranges:** a circle of their real area around their base (DND publishes no outline; the tooltip says
    so).
  - **Click and hover:** pick the city by its real tiles and the province by its real border.
  - **Animation:** ships, whales, seals and land animals keep to the real water and land.
  - **Routes:** migration and trade routes start at real downtowns.
  - **Highlights:** the advisors' province highlights follow real borders.
  - **City tiles:** buildings keep clear of real highways, rail and arterials. A city whose built-up area is too
    spread out drops to a smaller tile size, so all cities and towns get their full count.
- Performance and transit: first load down from 4.7 to 3.7 MB compressed (roads.json lines delta-encoded, 987 →
  663 kB; provinces.json on first hover or selection; places.json a moment after start). The 603 passenger stations
  are drawn (ext/transit); hovering a highway or railway names it. The Roads and Railroads switch titles no longer
  cite Natural Earth.
- City-builder art pass:
  - **Cities:** one feathered lawn over each city's real built-up area (a new built mask per tile), its fringe frayed
    by blob noise; one street grid per city along the real street direction; houses with gable roofs, chimneys and
    back-yard trees on lots; brick and glass towers with window bands; sawtooth-roofed industry with tanks; parks
    with paths. Buildings are kept off real roads one by one.
  - **Country:** a brighter cover palette; a field patchwork over real farmland (turned to the real concession
    grid), farmsteads, and a tree canopy over real forest (cover masks `<tile>.m.png` from land_tiles).
  - **Labels and roads:** neighbourhood names as small district labels inside cities; arterials and collectors as
    pale roads.
- City art with painted sprites: 63 isometric buildings (houses, apartments, towers, shops, industry, civic, parks;
  generated in one camera and light, `static/img/sprites/city/`, cut by `tools/slice_sprites.py`) on diamond lots
  between isometric streets, chosen per lot by the real tile type; landmarks on their plaza; zoom to 900 px/km.
- Rivers through cities: drawn over the city ground; buildings kept off them; at city zoom the 1:50,000 NHN water
  (source `nhn_city`, geo level `g3`) replaces the 1:1M lakes, islands and rivers inside the cities.
- Remaining hex use (by design): the data lenses and the per-hex Indigenous and election statistics, which are
  aggregated per hex.
  - Leftovers: draw the stations; hover tooltips for roads; review the few small unconnected pieces.

## The goal, in one paragraph

When you look at the map it should read like a real map, the way Google Maps does: true coastlines, lakes, rivers,
real highways and how they connect, cities where they really are and the shape they really have. It should be drawn
in **our existing fun, cartoon, city-builder style**, not photographic and not street-to-house detail. Zoom into a city
and it becomes **about 10–20 city tiles** (more for a big city, fewer for a small one), each tile showing what that part
of the city really is: downtown towers, suburbs, industry, port, airport, university, parks. Hexes are optional; they
are not the goal. **Roads and connections must be real**: true courses, real junctions and interchanges, bridges and
ferries where they really are.

Facts are marked **[verified]** (checked in this research) or **[unverified]** (check in Phase 0).

---

## 1. What changes, what stays

| | Today | v3 |
|---|---|---|
| Geography | Snapped to 25 km hexes (1,624 km² each); straits and shore towns need workarounds | **Real vector shapes**: coastline, lakes, rivers, islands at their true outline, painted in our style |
| Terrain | One terrain glyph per hex | Painted land-cover and relief from 30 m data, clipped to the real coastline. Hexes remain only as the zoomed-out look and as a lens grid |
| Roads | 845 hex-to-hex links, 2 classes (Natural Earth) | **Real road network** (NRN): true geometry, class hierarchy, real junctions, interchanges, bridges, tunnels, ferries |
| Rail | 731 hex links | Real rail lines (NRWN), stations |
| Cities | One banner hex + procedural City View | **10–20 real tiles per city**, placed on its real built-up area, typed from real data |
| Everything else (lenses, resources, wildlife, advisors, animation) | per hex / per point | Kept. Points now sit at their true position when zoomed in |

---

## 2. Zoom levels

| Zoom | Name | What you see |
|---|---|---|
| Whole country | **Nation** | Today's hex map (the "Canada Hex" look), but with the real coastline drawn over it and hex land/water derived from the real shapes, so the channel/island workarounds go away |
| A province / region | **Region** | Smooth real geography in cartoon paint, freeways and highways with true courses, rail, towns as small clusters of tiles, resources, parks |
| A city | **City** | The city's 10–20 tiles in isometric city-builder art on their real ground; freeways, arterials, rail, river and shoreline running through them for real; landmarks, airport, port |

The switch between levels uses the existing zoom measure (`Rpx`) and `layerActive()` in `static/js/render/map.js`.

---

## 3. City tiles: the rule

**How many tiles.** Scaled by population, 10 to 20 for cities of 100,000+, fewer for smaller places:

```
tiles = clamp(10 + 10 · log10(pop / 100,000) / log10(60), 10, 20)   for pop ≥ 100,000
tiles = clamp(round(pop / 10,000), 1, 9)                              for smaller places
```

**How big a tile is.** `sqrt(built-up area / tiles)`, rounded to **2, 4 or 8 km**. Fixed steps mean neighbouring cities
line up and the art scales cleanly (a 4 km tile is exactly four 2 km tiles). Real numbers from the 2021 population
centres already in `data/interim/statcan_popctr.json` **[verified]**:

| Place | Population | Built-up area | Tiles | Tile size |
|---|---|---|---|---|
| Toronto | 5,647,656 | 1,829 km² | 20 | 9.6 → **8 km** |
| Montréal | 3,675,219 | 1,382 km² | 19 | 8.5 → 8 km |
| Vancouver | 2,426,160 | 912 km² | 18 | 7.1 → 8 km |
| Calgary | 1,305,550 | 622 km² | 16 | 6.2 → 8 km |
| Winnipeg | 758,515 | 357 km² | 15 | 4.9 → 4 km |
| London ON | 423,369 | 245 km² | 14 | 4.2 → 4 km |
| Victoria | 363,222 | 223 km² | 13 | 4.1 → 4 km |
| Peterborough | 84,793 | 55 km² | 8 | 2.6 → 2 km |
| Fort Erie | 15,372 | 15 km² | 2 | 2.7 → 2 km |

34 centres have 100,000+ people and 185 have 10,000–100,000; 1,026 population centres in all.

**Where tiles go.** Lay a square grid of that size over the population centre's real boundary (StatCan population
centre polygons, already used). Keep the cells that are mostly built-up, best-covered first, until the tile count is
reached. The city therefore has its real shape: Toronto stretches along the lake, Montréal sits on its island, Vancouver
wraps around its inlets. Water cells are never city tiles. The shoreline cuts through edge tiles with the real
coastline.

**What a tile is.** Each tile gets one **type** (and a density tier) from real data inside its square, chosen by
published rules, shown in its tooltip with the numbers:

| Tile type | Rule (draft) | Data |
|---|---|---|
| Downtown / high-rise | Highest jobs + dwellings density; high share of apartments 5+ storeys | Dwellings (ISED pseudo-household points, **already downloaded**), dwelling types, building footprint density |
| Residential: low / mid / high | Dwellings per km² tiers | Pseudo-household points (2021 dwellings per point) |
| Industrial | Most businesses in manufacturing / transport / warehousing; large footprints with no dwellings | Open Database of Businesses (NAICS), building footprints |
| Commercial | Retail / office / food-service business share | Open Database of Businesses |
| Port | A port authority or harbour inside | Already in `infrastructure.json` |
| Airport | A ranked airport inside | Already in `infrastructure.json` |
| University / hospital campus | A major facility inside (Canada Research Chairs universities, large hospitals) | Already have universities; healthcare facilities from StatCan's open facilities databases |
| Park | Mostly park / green space | Parks + land cover |
| Landmark | The city's existing landmark sprite (CN Tower, etc.) | Already in the app |

Inside a tile, the cartoon buildings, lots and small streets are **art**: their density, height mix and street
orientation follow the real numbers (dwellings, apartment share, the dominant real street bearing), but individual
houses are not real houses. That matches what you asked for and the existing "Reading the map honestly" principle.
**Freeways, arterials, rail, rivers and shorelines that cross a tile are real** and drawn on top, with the tile art
cut around them.

---

## 3b. Every place on the map: no town, village or hamlet missed

The 2021 population centres used for city tiles only cover places of **1,000+ people** (1,026 of them). Most of
Canada's communities are smaller: villages, hamlets, northern communities, First Nations reserves, outport fishing
villages. **All of them must be on the map.**

**Master list of places = Canadian Geographical Names Database (CGNDB), NRCan.** It has nearly 350,000 approved names,
regenerated weekly, OGL-Canada, with Canada-wide and per-province **CSV** downloads
([download page](https://natural-resources.canada.ca/maps-tools-publications/maps/geographical-names-canada/download-geographical-names-data),
[open.canada.ca e27c6eba…](https://open.canada.ca/data/en/dataset/e27c6eba-3c5d-4051-9db2-082dc6411c2c)) **[verified
pages; exact CSV columns unverified]**. Keep every **populated place** by generic code, e.g.:

- incorporated: City, Town, Village (`VILG`: Village, Summer/Resort/Northern Village, Quebec municipalité types),
  Hamlet (`HAM`: Hamlet, Organized/Northern Hamlet, Charter Community, Northern Settlement);
- unincorporated (`UNP`: unincorporated Hamlet / Village / Settlement / Locality);
- Indigenous communities (reserves and settlements; cross-checked with the CLSS Indigenous lands already in the
  pipeline).

The exact generic-code list is decided in Phase 0 and published as a rule in the Almanac. Ghost towns and
"former populated place" codes are excluded unless you want them.

**Population for each place**, best available, never invented:
1. Population centre (1,000+) → its 2021 count (already have).
2. Else the 2021 Census **subdivision** (municipality, reserve, unorganized area) or **designated place** it matches by
   name + location → that count **[DPL/CSD tables to verify]**.
3. Else population **from the ISED pseudo-household points within ~2 km** (2021 dwellings × persons per household of
   its census division), marked "estimated ≈".
4. Else unknown: still drawn, as the smallest hamlet glyph, with the tooltip saying "population not published".

**How small places are drawn:**

| Size | Drawing |
|---|---|
| 1,000+ (population centre) | City tiles (section 3), 1–20 tiles |
| 200–999 | A **village glyph**: a cluster of 4–12 cartoon houses (count scales with dwellings), a church/store/school when one is there, on its real point, oriented to its real road |
| < 200 / unknown | A **hamlet glyph**: 1–3 houses + a dot, on its real point |
| Northern / fly-in communities | Same glyphs + an airstrip / sealift dock marker when one exists (no road), so "how you get there" is real |

**Labels.** All places get a label; which labels show depends on zoom, with priority by population and a collision
check (like Google Maps). Every place shows by the region/close zoom at the latest; nothing is dropped because it is
small. Search (`static/js/app/search.js`) indexes all of them.

**Guarantee, enforced by `pipeline check`:**
- Count of CGNDB populated places kept = count of places in `places/*.json` (FAIL if any is lost).
- Every place has a zoom where it is drawn and labelled.
- Every place is connected to the road network or flagged "no road access" (verified against NRN: a place with no
  road within ~2 km). Flagged places are listed in the data-quality report so a wrong snap gets noticed.

---

## 4. Roads and connections must be real

Source: **National Road Network (NRN), GeoBase**. 13 province/territory GeoPackages, updated 2024-12-18 **[verified]**:
`https://geo.statcan.gc.ca/nrn_rrn/{pt}/nrn_rrn_{pt}_GPKG.zip`. GeoPackage is SQLite, so the stdlib `sqlite3` can read
it. Fields such as road class, lanes, pavement, route numbers, names, structure type (bridge/tunnel), and ferry
segments **[unverified field names; check the NRN Reference Guide in the same dataset]**.

What "realistic" means in the build:

1. **True course.** Lines follow the real centreline, simplified only as much as the zoom allows (Douglas–Peucker
   with a tolerance under half a pixel at each zoom band).
2. **Real connections.** Simplification is **topology-preserving**: junction nodes (where 3+ segments meet), route
   ends, bridge ends and ferry landings are pinned and never moved or merged. Two roads touch on the map only where
   they connect in reality. Overpasses stay overpasses: no false intersections.
3. **Hierarchy by zoom.**
   - Nation: freeways + numbered highways (the Trans-Canada and the National Highway System).
   - Region: + arterials and other paved highways, gravel resource roads in the north.
   - City: + collectors where they cross tiles.

   Local streets are tile art (see above), never fake "real" roads.
4. **Route identity.** Hwy 401, QEW, A-20, Trans-Canada 1/16/17 … keep their numbers and names across segments for
   labels, shields and hover.
5. **Interchanges and bridges.** NRN structure types draw bridges over water, tunnels as dashed, and interchanges
   as cartoon cloverleaf/ramp glyphs at the real junction.
6. **Ferries.** NRN ferry connections (e.g. Horseshoe Bay–Nanaimo, Tsawwassen–Swartz Bay, Wood Islands–Caribou,
   North Sydney–Port aux Basques) drawn as dashed sea routes with the existing ship animation.
7. **Winter / ice roads** in the north drawn as seasonal dashed roads, if NRN marks them **[unverified]**.
8. **Rail** from the National Railway Network (NRWN) the same way: real lines, junctions pinned, stations
   **[unverified format]**.
9. **Checks.** `pipeline check` verifies the drawn network at each zoom band against the full one:
   - every NRN junction kept at the band where its roads are shown;
   - no new crossings introduced by simplification;
   - major city pairs (Toronto–Montréal, Calgary–Edmonton, Vancouver–Kamloops …) still connected along numbered
     highways, by a graph search on the simplified network.

Street-life animation (cars, buses, trucks) then drives on the real highway graph, so traffic between cities follows
real routes. The freight trade routes can follow real highways and rail too.

---

## 5. Real geography sources

| Layer | Source | Notes |
|---|---|---|
| Coastline, islands, provinces | StatCan 2021 cartographic boundaries (already used) | Real outlines; replaces hex-majority land at every zoom |
| Lakes, rivers | National Hydro Network / CanVec hydro **[unverified format]**; Natural Earth 10m as fallback (have) | Rivers ranked by size for each zoom band |
| Relief | **NRCan MRDEM-30** national Cloud-Optimised GeoTIFF **[verified]**: `https://canelevation-dem.s3.ca-central-1.amazonaws.com/mrdem-30/mrdem-30-dtm.tif`; read one overview by HTTP range | Cartoon hill shading + mountains. `core/cog.py` needs float32 + predictor support |
| Land cover | 2020 Land Cover of Canada 30 m (already used), read at a finer overview | Forest, prairie fields, tundra, wetland paint |
| Built-up shape | StatCan population centres (already used) | City tile placement |
| Dwellings | ISED pseudo-household points (already downloaded for broadband) | Residential density per tile |
| Building footprints (density only) | StatCan Open Database of Buildings v3.0, per-province GeoPackage **[verified page]**; no NT/NU files listed | Footprint coverage + large-footprint share per tile. Optional: the tile types work without it |
| Businesses | StatCan Open Database of Businesses (~450k with NAICS + lat/lon) **[verified fields; URL unverified]** | Industrial / commercial tile types |
| Facilities | StatCan open databases of healthcare and educational facilities **[unverified URLs]** | Campus tiles |

All OGL-Canada / StatCan Open Licence. No OpenStreetMap (its ODbL licence would mix share-alike into our data files).

---

## 6. Data files and app work

**Files (static, loaded on demand):**
- `geo/region_{x}_{y}.pbf`: real geography + roads + rail per ~256 km tile, three simplification levels. A few
  hundred files.
- `cities/{id}.json`: a city's tiles (cell size, positions, type, tier, the numbers behind each), real roads clipped to
  the city at full detail. ~1,000 small files for all population centres.
- Within Cloudflare Pages limits: 20,000 files, 25 MiB per file **[verified]**.

**Renderer:**
- Region level: draw vector geography and roads with the existing cartoon palette and line art (`render/art/water.js`
  and `improvements.js` already paint water and roads in-style). Cache each region tile as a bitmap per zoom band;
  decode in a Web Worker.
- City level: reuse the City View / `render/art/city.js` building art, now laid out on the real tiles instead of a
  procedural grid. Real roads are drawn on top in the same isometric projection.
- Nation level: unchanged, plus the real coastline stroke and true-course highways.

**Pipeline (stays standard-library-only):**
- `core/gpkg.py`: read GeoPackage (sqlite3 + WKB parser + R-tree bbox filter). Unlocks NRN, NRWN, ODB, NHN.
- `core/simplify.py`: topology-preserving simplification (pinned junctions, crossing check).
- `core/cog.py`: add float32 + predictor.
- Sources: `nrn_roads`, `nrwn_rail`, `nhn_hydro`, `mrdem`, `odb_buildings` (optional), `odbus_businesses`,
  `lode_facilities`.
- Builders: `geo_tiles`, `road_network` (also rebuilds L0 roads in `infrastructure.json` from NRN), `city_tiles`.

---

## 7. Phases

0. **Verify + spike (small).** Read NRN Prince Edward Island (smallest) with `core/gpkg.py`; confirm road class,
   structure and ferry fields; confirm the ODBus / facilities URLs; ODB coverage by province.
1. **Real roads first** (your top priority). NRN → topology-preserving network at three zoom bands; rebuild the
   national highway layer from it; real bridges, ferries, route names; connection checks. Visible on today's map
   right away.
2. **Real geography at region zoom.** Coastline, lakes, rivers, relief, land cover painted in style; towns at their
   real points. Retire the hex channel/island/shore-town workarounds.
3. **City tiles pilot: Toronto** (20 tiles, 8 km), plus one small city (e.g. Peterborough, 8 tiles, 2 km) to prove
   the scaling. Tile typing from dwellings, businesses, port, airport, universities; real freeways (401, QEW, DVP,
   Gardiner) and rail through the tiles.
4. **All cities, towns, villages and hamlets.** 1,026 population centres as tiles, plus every CGNDB populated place
   as a village or hamlet glyph, with labels, search, and the "no place lost" check. Art for each tile type × density
   tier, original sprites.
5. **Polish.** Animation on real roads, French strings, Almanac entries and rules, `pipeline check` rules, tests,
   README "Reading the map honestly" update.

---

## 8. Open questions

- **Q1. Tile count rule.** Is "10 for a 100k city up to 20 for Toronto, fewer for small towns" right, or should every
  city have at least 10?
- **Q2. Nation zoom.** Keep the hex look when fully zoomed out (the site's identity), or go hex-free everywhere?
  (Recommendation: keep hexes only at nation zoom.)
- **Q3. Pilot.** Toronto + Peterborough?
- **Q4. What counts as a place.** All CGNDB populated places including unincorporated localities (tens of
  thousands; some are just a crossroads name), or only incorporated places + Indigenous communities + unincorporated
  places with any dwellings nearby? (Recommendation: everything with at least one 2021 dwelling within 2 km, plus all
  incorporated places and reserves, so a "place" always has people.)

---

## Appendix: ISED Hexagonal Grid of Canada (CHX)

Reviewed and **not used for drawing**. 516,382 hexes of 25 km² **[verified]**, attributes only an ID and a centroid.
The hexes are regular only in a Gall–Peters-like projection (0.080° of longitude wide everywhere), so on a
shape-preserving map they become slivers in the north: 5.4 × 6.1 km at 50°N, 1.3 × 25.5 km at 80°N. Coverage follows
jurisdiction (it includes all of Hudson Bay, excludes the Great Lakes). See `docs/img/chx_in_albers.png`
(reproduce with `docs/tools/chx_in_albers.py`). Useful only as a join key if we ever show ISED per-hex figures
(e.g. broadband).
