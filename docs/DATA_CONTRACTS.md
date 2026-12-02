# Data contracts (v2)

> **Key names.** The file layout and key names are shared with the browser code, so a few names are generic rather
> than Canadian: `state` = province or territory (`fips` = 2-digit province code such as `35`, `abbr` = postal
> abbreviation such as `ON`), `county` = census division (`geoid` = 4-digit CDUID such as `3520`), `cbsa` and a city's
> `id` = 3-digit CMA or CA code (`535` = Toronto), `metro: true` = census metropolitan area (CMA), `false` = census
> agglomeration (CA). Money keys keep `usd` in their names (`gold` unit `usd`, `value_musd`, `rd_usd`) but hold
> **Canadian dollars**; keys that say `cad` are Canadian dollars too. disasters.json keeps `fema` / `noaa` as container
> names for the Canadian Disaster Database blocks. Units are metric (`tons_k` = thousand tonnes, `tkm_m` = million
> tonne-km, km, km², hectares).

The pipeline (Python) and the browser (static/js) agree on these files in `static/data/`. Change a contract here first, then on
both sides. All coordinates are **map km**: Albers equal-area (standard parallels 50° and 70° N, origin 40° N 96° W),
origin top-left, y **down** (see `pipeline/core/geo.py`). Per-cell arrays have length `grid.cols * grid.rows`, with index
`row * cols + col` (pointy-top, odd-r layout, see `pipeline/core/hexgrid.py` ⇄ `static/js/hex.js`). `null` always means
"no data". Never write `0` as a stand-in for "unknown".

## Pipeline conventions

* **Sources** (`pipeline/sources/*.py`) are discovered automatically: any `Source` subclass with `info = SourceInfo(...)`.
  `process()` returns a dict. It may include `"vintage"` (str) and `"_files"` (list of raw-file paths relative to
  `data/raw/<id>/` that this processing actually used; the Almanac cites only those). One module may hold several
  sources (`statcan_tables.py`: `statcan_popest`, `statcan_gdp`; `transport_hubs.py`: `canada_ports`, `statcan_airports`).
* **Builders** (`pipeline/build/*.py`) are discovered automatically: a module with `REQUIRES`, `PRODUCES` and `build()`.
  They run in dependency order. Interims made by builders start with `_` (`_world`, `_cities`, `_county_weights`,
  `_hazards`). Helpers without `build()` (e.g. `yields.py`) are fine.
* The **`_world` interim** (made by `world`) holds: `grid`, `projection` (`MapProjection` kwargs), `owner`, `county`,
  `county_samples` (7 census-division indices per Canadian land cell, `-1` for a sample outside every division, `[]` for
  other cells; sample 0 = centre), `states` (fips list, same order as world.json states), `counties` (CDUID list),
  `water`, `cover`, `pct` (same as world.json). Builders that need to know whether a cell is land must use
  `owner[cell] >= 0`.
* Python is **standard library only**. Downloads go through `Source.download()` (or `Source.download_prefix()` for the
  leading block of a big sorted file), which cache them and record provenance in `data/raw/<id>/manifest.json`;
  `Source.discard(rel_path)` forgets a cached file that turned out to be bad. All three wrap `core.fetch`.
* Under `--offline` (`core.fetch.OFFLINE`, `Source.offline`) sources skip discovery requests and use the newest complete
  cached data; a download of a file that is not cached raises `OfflineError`.
* **Builder checks.** Any module in `pipeline/build/` may define `check(web_dir: Path) -> list[(level, message)]`, level one
  of `PASS`, `NOTE`, `WARN`, `FAIL`. `pipeline check` discovers and runs them after its own checks (section "builder
  checks", each line prefixed with the module name), so a new builder never edits `pipeline/check.py`. Rules: read only
  `web_dir` (tests point it at a tiny synthetic dataset); report a **missing output as a NOTE** (never WARN/FAIL: the unit
  tests run every discovered check against a dataset without your files); a check that raises is reported as a FAIL.
  Validate your file's shape against this document (keys, types, null rules, cell ranges against world.json) and add a
  short data-quality summary (counts, coverage) as PASS/NOTE lines. Today `citizens`, `disasters`, `infrastructure`,
  `military`, `resources`, `trade` and `wonders` have one; world, cities, states, nation, lenses, counties and sources
  are validated in `pipeline/check.py` itself.
* **Census interim.** `statcan_census` reads the 2021 Census data tables (98-10-xxxx, listed in
  `pipeline/sources/statcan_census.py`) into one flat profile per geography, `geos["<level>:<code>"]`: `canada:01`,
  `pr:35`, `cma:535`, `ca:556`, `cd:3520`. Profile fields include `population`, `land_km2`, `employed` (employed labour
  force 15+; CMAs, CAs, provinces) or `workers` (worked in the reference year; divisions), `jobs` {sector: people},
  `occupations` {`noc0`…`noc9`}, `median_income`, `poverty`, `unemployment`, `homeownership`, `rent_burden`,
  `median_rent`, `median_age`, `age` {child, young, midlife, elder}, `education` {no_certificate, high_school,
  trades_college, bachelors, graduate} and `bachelors_share` (adults 25–64), `origin` {non_immigrant, immigrant_old,
  immigrant_recent, non_permanent}, `immigrants_share`, `recent_immigrants_share`, `visible_minority_share`,
  `indigenous_share`, mother-tongue and official-language shares, `religion` {group: people} and `religion_total`,
  `commute` {drove, passenger, transit, walk, bike, other}, `commuters`, `commute_minutes`, and the military counts.
  The interim also has `industry_groups` {"<level>:<code>": {4-digit NAICS 2017: workers}} (Canada, CMAs and CAs only)
  and `industry_group_names`. A figure Statistics Canada suppressed is missing from the profile (treat as null).
  Census counts are randomly rounded to multiples of 5, so parts may not add exactly to totals.
* **Other interims used across builders:** `statcan_popest` (`series["<level>:<code>"] = {year: population}`, July 1
  estimates from 2016 on 2021 boundaries), `statcan_gdp` (`cma` by CMA, `rest_of_province` by province name,
  `provinces` by industry), `statcan_boundaries` (`states`, `counties`, `metros` with CMA/CA type `B` = CMA, and
  population `centres`).

## world.json

```jsonc
{
  "version": 2,
  "grid": {"radius": 25, "cols": 135, "rows": 132},
  "width": 5793.1, "height": 4903.6, "margin": 200,
  "projection": {"min_x": -2308.76, "max_y": 4802.23, "margin": 200},   // MapProjection kwargs
  "owner":  [int],   // -1 water, -2 foreign land (the United States, Greenland), >=0 index into states
  "county": [int],   // index into counties, -1 if none
  "elev":   [int],   // metres. Land: mean of land samples only. Water: mean of the hex's ETOPO1 samples below sea
                     // level (its depth, <= 0); lakes: min(mean, 0); -4000 where ETOPO1 has no samples
  "elev_max": [int], // optional: metres, the highest land sample in the hex (0 for water); the art uses it for snow
  "water":  [int],   // 0 land, 1 ocean, 2 coast (next to land or shallower than 200 m), 3 lake
  "relief": [int],   // 0 flat, 1 hills, 2 mountains, 3 peaks (alpine). 0 for water. A hex whose lower 60% of land
                     // samples is flat lowland (spread < 60 m, under 400 m) is eased one class (valley floors)
  "cover":  [int],   // land-cover id (see tables.cover). 0 = unknown/none (water, foreign land, no land-cover pixels)
  "pct": {           // share of the cell's land samples, 0..100 ints (Canadian cells; 0 elsewhere)
    "forest": [int], "crop": [int], "pasture": [int], "grass": [int], "shrub": [int],
    "wetland": [int], "developed": [int], "tundra": [int]
  },
  "tables": {
    "water":  [{"id": 0, "name": "Land", "rule": "..."}, {"id": 1, "name": "Ocean", "color": "#1b4266", "rule": "..."}, ...],
    "relief": [{"id": 0, "name": "Flat", "rule": "..."}, ...],
    "cover":  [{"id": 2, "key": "forest_evergreen", "name": "Conifer forest", "color": "#2f5a3a", "nlcd": [42], "rule": "..."}, ...],
    "notes":  {"water": "...", "relief": "...", "cover": "..."}   // how each table was derived, quotable in the UI
  },
  "states":   [{"fips": "35", "abbr": "ON", "name": "Ontario", "name_fr": "Ontario"}],   // 13, sorted by name
  "counties": [{"geoid": "3520", "name": "Toronto"}],                                     // 293, sorted by CDUID
  "rivers":   [{"name": "St. Lawrence", "rank": 2, "pts": [x0, y0, x1, y1, ...]}]   // Natural Earth rank <= 8, clipped to
                                                                                    // the map (US rivers inside it too);
                                                                                    // name may be null
  "channels": {      // straits narrower than a hex, drawn along hex edges (render/art/water.js drawChannels)
    "edges":   [int],  // flat [cell, d, cell, d, ...]: the edge from corner d to d+1 of cell (d: 0 E … 5 NE, hex.js),
                       // listed once, from the lower-numbered of its two cells. Both cells are land and keep their
                       // owner, water, county and cover: only the drawing shows water there
    "islands": [{"id": "vancouver_island", "name": "Vancouver Island", "cells": [int], "edges": int}],  // islands.json
                       // "large" islands found in the outlines: their land hexes and how many edges cut them off
    "skipped": [{"id": "cape_breton", "name": "Cape Breton Island", "reason": "..."}]  // outline joined to other land
  }
}
```

**Channels.** A large island (islands.json `kind: "large"`) is found in the Statistics Canada outlines from its point
(the ring holding it, its part in the neighbouring territory, and the rings inside it). A land hex is the island's when
more of its sample points (4 km lattice) fall on the island than on other land; every edge between such a hex and a hex
of other land (Canadian or foreign) is a channel. `tables.notes.channels` says so for the Almanac.

Cover ids (fixed; `pipeline/check.py` `COVER_KEYS`): 0 none · 1 forest_deciduous · 2 forest_evergreen · 3 forest_mixed ·
4 scrub · 5 grassland · 6 pasture · 7 cropland · 8 wetland · 9 urban · 10 barren · 11 ice · 12 tundra.

Land cover is the **2020 Land Cover of Canada** (CCRS, 30 m, NALCMS legend; source `landcover`), read from the file's
~1.9 km overview and sampled on a 2 km lattice inside each Canadian hex (about 400 points). Water and no-data pixels
are ignored; shares are of the remaining land points. The source maps each NALCMS class to one NLCD-style code, which
is what `tables.cover[].nlcd` lists:

| NALCMS class | code | cover group | `pct` key |
|---|---|---|---|
| 1 temperate/sub-polar needleleaf, 2 sub-polar taiga needleleaf | 42 | forest (→ id 2) | forest |
| 5 temperate/sub-polar broadleaf deciduous | 41 | forest (→ id 1) | forest |
| 6 mixed forest | 43 | forest (→ id 3) | forest |
| 8 temperate/sub-polar shrubland | 52 | scrub (4) | shrub |
| 10 temperate/sub-polar grassland | 71 | grassland (5) | grass |
| 11 polar shrubland-lichen-moss, 12 polar grassland-lichen-moss, 13 polar barren-lichen-moss | 91, 92, 93 | tundra (12) | tundra |
| 14 wetland | 90 | wetland (8) | wetland |
| 15 cropland | 82 | cropland (7) | crop |
| 16 barren lands | 31 | barren (10) | — |
| 17 urban | 23 | urban (9) | developed |
| 18 water | 11 | ignored | — |
| 19 snow and ice | 12 | ice (11) | — |

A cell is **urban** if urban land is ≥ 30% of its land samples (after rounding, the same value as `pct.developed`).
Otherwise the dominant cover is the largest group; forest is split into ids 1–3 by its largest forest type. The 2020
land cover has no pasture class, so cover id 6 never occurs and `pct.pasture` is always 0 (both stay for the shared
contract). Foreign hexes have cover 0 and all `pct` 0.

## cities.json

A list of the 152 CMAs (41) and CAs (111) that have 2021 Census data, sorted by population, descending:

```jsonc
{
  "id": "535",                    // 3-digit CMA/CA code
  "name": "Toronto", "full": "Toronto (CMA)",   // name: first part of the census name ("Ottawa - Gatineau" → "Ottawa")
  "states": ["ON"], "metro": true, "capital": false,   // capital: the national capital (Ottawa – Gatineau, 505)
  "x": 3843.5, "y": 4427.3,       // centre of the largest 2021 population centre inside the CMA/CA (map km)
  "cell": 16019,                  // land cell (owner >= 0), unique per city where possible; banners anchor here.
                                  // A city whose hex a bigger one holds moves to a free neighbouring hex whose
                                  // centre is within 40 km of it (cities.py MOVE_MAX_KM), else shares the hex: then
                                  // the bigger city's tile is drawn there and this city's banner stands at its x, y
  "population": 6202225, "employed": 2903480,          // 2021 Census; employed labour force 15+
  "yields": {"food": 9400, "production": 437715, "gold": 522379000000, "science": 476315, "culture": 39445},  // any may be null
  "jobs": {"agriculture": 9400, "mining": 4190, "...": null},   // employed residents by NAICS 2017 sector
  "median_income": 97000, "median_rent": 1540, "home_value": 980000, "homeownership": 0.651,
  "unemployment": 0.133, "rent_burden": 0.305,
  "gdp": 522379000000, "gdp_year": 2022,                 // CAD, current dollars; null if unavailable
  "gdp_by_industry": null,          // always null for cities (no GDP by industry below the province)
  "gdp_undisclosed": null,          // always null
  "gdp_estimated": null,            // ["total"] for a CA, whose GDP is estimated; null for a CMA
  "growth": 0.0982, "growth_years": [2021, 2025],         // population change, see below
  "counties": ["3518", "3519", "3520", "3521", "3522", "3524", "3543"],   // census divisions it touches, sorted
  "footprint": [15883, 16018, 16019],                     // Canadian land cells of the city, sorted (see below)
  "pop_series": {"2016": 6122329, "...": null, "2025": 7108874},   // July 1 estimates, or null
  "ranks": {"population": 1, "gdp": 1, "gdp_per_capita": 37, "growth": 38,
            "food": 3, "production": 1, "gold": 1, "science": 1, "culture": 1},     // 1 = top; null if value null
  "peers": ["462", "933", "505", "825", "835"]            // ids of the 5 cities closest in population
}
```

* **Economic fields** (shared with states and `nation.nation`, `pipeline/build/yields.py` `economy`): `median_income`
  = median total income of households in 2020; `median_rent` = median monthly shelter cost of renter households;
  `homeownership` = owner households ÷ private households; `unemployment` = unemployment rate in May 2021 (0..1);
  `rent_burden` = share of households spending 30%+ of income on shelter (0..1); `home_value` = median owner-estimated
  dwelling value (table 98-10-0256; CMAs, CAs, provinces and Canada). Yields: food, production, science and culture count
  employed residents in their sectors (`nation.json` `yields[].industries`), gold is GDP.
* **GDP**: a CMA's `gdp` is Statistics Canada table 36-10-0468 (latest year, `gdp_year`). Ottawa – Gatineau's Ontario
  and Quebec parts are summed. A CA has no published GDP: it is estimated as its share of the employed residents of its
  province outside the CMAs, times that remainder's GDP (table 36-10-0468's "non-CMA" rows; in Prince Edward Island and
  the territories, which have no CMA, the whole province's GDP), and `gdp_estimated` is `["total"]`. Ottawa – Gatineau's
  workers are split 76.24% / 23.76% between Ontario and Quebec for that remainder. Ranks use estimated values too.
* **Multi-province cities**: Ottawa – Gatineau and three CAs (Lloydminster, Campbellton, Hawkesbury) span two
  provinces: `states` lists the province of the largest part first, and `name` / `full` follow that part's census name.
* **`footprint`**: the hexes that make up the city on the map (City view). A Canadian land cell belongs to a city when
  at least 4 of its 7 sample points fall inside the CMA/CA's 2021 boundary. The city's own `cell` is always included,
  even when it fails that test (a small CA, or a banner cell nudged away), so `footprint` is never empty. A city's own
  `cell` may also sit in a bigger neighbour's footprint.
* **`counties`**: every census division that one of the city's in-boundary sample points falls in (land cells only).
* **`pop_series`**: `{year (string): population}` for 2016 … 2025 (`statcan_popest`, table 17-10-0148, 2021
  boundaries). `null` when the CMA/CA is not in the estimates. These are estimates, so 2021 will not equal the census
  `population`.
* **`ranks`**: rank among all cities in cities.json (CMAs and CAs), 1 = highest, for `population`, `gdp`,
  `gdp_per_capita` (`gdp / population`), `growth` (1 = fastest growing) and each yield key. `null` where the value is
  null; non-null ranks are a permutation of 1..N.
* **`peers`**: the 5 other cities whose population is closest to this one's, by ratio (|log(p / q)|), nearest first.

**Growth** (cities, states and `nation.nation`): `growth = population(2025) / population(2021) - 1`, a fraction
(0.0982 = +9.82%), over `growth_years = [2021, end]`, where `end` is nation.json `growth_end`. Both populations are
July 1 estimates from one release (`statcan_popest`: tables 17-10-0148 for CMAs/CAs, 17-10-0005 for provinces and
Canada), all on 2021 boundaries, so growth is like for like. `population` itself stays the 2021 Census count; the panels
show the census year while growth runs to the latest estimate. `growth` is **null** (never a guess) when either year is
missing or |growth| > 25% (a sanity cap; see `growth_of` in `pipeline/build/cities.py`). The same `growth_years` is used
in every file. Currently every city, every province and the nation have a rate. `check` fails if a province or the
nation has none while `growth_years` is set, if rows disagree on `growth_years`, or if it does not end at nation.json
`growth_end`.

## states.json

A list of the 13 provinces and territories in the same order as world.json `states`, each with the same economic
fields as a city (`population`, `employed`, `yields`, `jobs`, medians, `homeownership`, `unemployment`, `rent_burden`,
`gdp`, …) plus `fips`, `abbr`, `name`, `name_fr`, `growth`/`growth_years` (as above), `ranks: {yieldKey: 1..13}`
(1 = largest), and `label: {x, y, angle, size}` (null for a province without hexes; none today). `label` is an optional
suggested anchor for the big name: `angle` in degrees clockwise, `size` a suggested font height in map km, clamped to
14..110 km. The frontend should still clamp or hide labels that do not fit (very small provinces), and may compute its
own.

GDP: `gdp` and `gdp_by_industry` (all 20 sector keys of nation.json `gdp_industries`) come from table 36-10-0711
(current dollars, `gdp_year` = its latest complete year, 2023); `gdp_estimated` and `gdp_undisclosed` are null.

Also, per province:

```jsonc
"land": {"forest": 0.653, "crop": 0.066, "pasture": 0.0, "grass": 0.015, "shrub": 0.018, "wetland": 0.24,
         "developed": 0.007, "tundra": 0.0},   // or null (no hexes)
"energy": {"unit": "MW", "total": 28616,
           "by_type": {"nuclear": 12510, "hydro": 4313, "coal_plant": 0, "gas_plant": 6334, "oil_plant": 0,
                       "pumped_storage": 174, "wind": 3816, "solar": 1057, "biomass": 412},
           "sites": {"nuclear": 4, "hydro": 7, "...": 0},
           "note": "Only the power plants and wind/solar/battery clusters mapped as resources ... not the province's total generating capacity."}
```

* **`land`**: land-cover shares as **0..1 fractions**: the mean of world.json `pct` over the province's cells
  (`owner == index`) that have land-cover samples (`cover > 0`). Keys are world.json `pct` keys. `null` for a province
  without such cells.
* **`energy`**: MW summed from resources.json items whose `state` is the province, for every resource type with unit
  `MW` that resources.json lists (`0` = no mapped site, a real zero for the map, not for the province). **It only counts
  the mapped sites above each type's threshold** (e.g. hydro ≥ 250 MW, gas plants ≥ 500 MW, wind ≥ 200 MW per hex; see
  the types' `description`), so it is **not** the province's total generating capacity; `note` says so for the UI.
  `sites` = number of mapped sites per type. `energy` is `null` if resources.json was not built.

## nation.json

```jsonc
{
  "vintage": "2021 Census of Population", "year": 2021,   // the census year the panels show
  "growth_end": 2025,                                    // growth runs past the census year, to this estimate year
  "gdp_vintage": "GDP by CMA 2022; by province and industry 2023",
  "currency": "CAD", "country": "Canada",
  "nation": { /* same economic shape as a province */ },
  "yields": [{"key": "food", "icon": "y-food", "emoji": "🌾", "label": "Food", "color": "#7fbf3f",
              "unit": "workers|usd", "industries": ["agriculture"], "description": "..."}],
  "industries": {"agriculture": "Agriculture, forestry, fishing & hunting"},      // the 20 NAICS 2017 sectors
  "gdp_industries": {"agriculture": "Agriculture, forestry, fishing & hunting"}   // the gdp_by_industry keys (same set)
}
```

`nation.gdp` and `nation.gdp_by_industry` are the sums of the 13 provinces and territories (table 36-10-0711 has no
Canada row). Yields: food = agriculture; production = manufacturing + construction + mining; science = professional +
information; culture = arts; gold = GDP (unit `usd`, holding CAD).

## lenses.json

Produced by `pipeline/build/lenses.py`. Every lens is built from 2021 Census division data, the land cover, or the
hazard interim; values are null on every non-Canadian cell.

```jsonc
{
  "vintage": "2021 Census of Population",
  "groups": [{"id": "people", "name": "People"}, {"id": "prosperity", "name": "Prosperity"},
             {"id": "knowledge", "name": "Knowledge"}, {"id": "life", "name": "Daily life"},
             {"id": "faith", "name": "Faith"}, {"id": "hazards", "name": "Hazards"}, {"id": "land", "name": "Land"}],
  "lenses": [{
    "id": "density", "group": "people", "name": "Population", "icon": "l-people", "emoji": "👥",
    "unit": "people / km²", "format": "int|usd|pct|float|minutes|years|category",   // pct values are 0..1 fractions
    "scale": "log|linear", "domain": [0.01, 30],   // 2nd–98th percentile of the hex values, computed at build time
    "ramp": ["#..", "..."], "higher_is": "good|bad|neutral",
    "source": "statcan_census", "description": "...",
    "values": [number|null],       // per cell; null on non-Canadian cells
    "note": "...",                 // optional: a short caveat the legend always shows
    "frames": {"labels": ["2017", …], "values": [[…], …], "default": 8},  // optional: the year slider; values == the
                                   // default frame; labels are years or windows ("2020–25")
    "scopes": ["CMA, 2025", "province or territory total, 2025"], "value_scope": [0|1|null],  // optional: what each
                                   // hex's value stands for, shown in the tooltip (crime)
    "sparse": true                 // optional: null by design where nothing is measured (broadband); check only notes it
  }]
}
```

Lenses beyond the census: `growth` (population estimates, frames 2017–2025), `wildfire` (NBAC, frames = windows
back to 1972), `election`, `election_margin`, `turnout` (Elections Canada, `_election_hex`), `crime` (CSI: CMA hexes
take the CMA's index, others the province's), `broadband` (ISED pseudo-households, 50/10 Mbps).

**Spreading divisions onto hexes.** Each Canadian hex has 7 sample points (`_world.county_samples`). A division's
population is spread over the hexes in proportion to how many of all its sample points fall in each hex, so every
division's people are counted once; a division no sample hits is added in full to the hex holding its centre (or the
nearest land hex). Density = those people ÷ the hex's land area. Every other census lens is the mean of the divisions'
values in the hex, weighted by those people (`_county_weights` interim; counties.json uses the same division values).
A lens whose `domain` is computed gets a sentence appended to its `description` saying colours span the 2nd–98th
percentile.

**Lenses, in file order** (ids are a contract with the frontend, which may link to them):

| id | group | format | division value (2021 Census unless noted) |
|---|---|---|---|
| `density` | people | float, log | residents per km² of land |
| `income` | prosperity | usd | median total income of households, 2020 |
| `poverty` | prosperity | pct | prevalence of low income after tax (LIM-AT) |
| `unemployment` | prosperity | pct | unemployment rate, 15+, May 2021 |
| `rent_burden` | prosperity | pct | households spending 30%+ of income on shelter |
| `age` | people | years | median age (hex: weighted mean of medians) |
| `foreign_born` | people | pct | immigrants ÷ residents |
| `recent_immigrants` | people | pct | immigrated 2016–2021 ÷ residents |
| `visible_minority` | people | pct | visible minority population ÷ residents |
| `indigenous` | people | pct | Indigenous identity ÷ residents |
| `french` | people | pct | French mother tongue (multiple answers shared equally) |
| `bilingual` | knowledge | pct | can converse in English and French |
| `bachelors` | knowledge | pct | adults 25–64 with a bachelor's degree or higher |
| `commute` | life | minutes | average one-way commuting time (the Census commuting table for census divisions; see the lens `description`) |
| `transit` | life | pct | commuters whose main mode is public transit ÷ commuters |
| `homeownership` | life | pct | owner households ÷ private households |
| `forest` | land | pct | world.json `pct.forest` (source `landcover`) |
| `farmland` | land | pct | `pct.crop + pct.pasture` (pasture is always 0) |
| `developed` | land | pct | `pct.developed` (urban land) |
| `tundra` | land | pct | `pct.tundra` |
| `faith` | faith | pct, domain fixed `[0, 1]` | share of residents who report a religion: `1 − none / religion_total` |
| `faith_tradition` | faith | category | the largest religious group (below) |
| `disasters` | hazards | int | CDD natural-disaster events naming the division (source `cdd`) |
| `wildfire` | hazards | pct | share of the division's land burned in the NBAC window (source `nbac`) |

Land lenses are per hex (`pct` ÷ 100, 2 decimals) and null on Canadian cells without land-cover samples. pct census
lenses carry 4 decimals, other census lenses 1 (usd rounded to whole dollars), density 2.

**Categorical lenses** (`"format": "category"`): each value is an integer index into `categories` (or null);
`"categories": [{"id": "catholic", "name": "Catholic", "color": "#…", "description"?: "…"}]` (≥ 2), `ramp` = the
categories' colours in the same order, `"scale": "linear"`, `"domain": [0, n - 1]` (so the ramp stops land exactly on the
colours). The legend shows swatches (click one to show only it) and tooltips show the category name. `check` enforces all
of this.

**Faith** (source `statcan_census`, the Census religion question, long-form sample; both lenses carry the same `note`:
self-reported religion, not attendance or belief strength; "largest" can mean a plurality):

* `faith`: unit "share of residents who report a religion", 4 decimals, `domain` fixed `[0, 1]` (no percentile
  sentence). A hex is the population-weighted mean of its divisions.
* `faith_tradition` (name "Largest tradition", icon `l-faith-tradition`): categories in this order —
  `catholic` (Catholic), `protestant` (Anglican, United Church, Baptist, Pentecostal, Lutheran, Presbyterian,
  Anabaptist, Latter Day Saints, Jehovah's Witness, Reformed, Methodist, Christian n.o.s. and other Christian),
  `orthodox`, `muslim`, `sikh`, `hindu`, `other` (Buddhist, Jewish, traditional Indigenous spirituality, other
  religions) and `none` (no religion and secular perspectives). The hex value is the group with the most people after
  summing each division's counts × the share of the division in the hex; "no religion" competes like any group. Null
  where nothing was reported.

**Hazards** (from the `_hazards` interim written by `pipeline/build/disasters.py`; both have a `note`):

* `disasters`: Canadian Disaster Database natural events since 1980 that name the division, by the rule in
  disasters.json `fema.rule` (also quoted in the lens `description`). A hex is the population-weighted mean of its
  divisions, **rounded to a whole number** (`format: int`); 0 = no recorded event, a real zero. The note says CDD
  events are those that met its criteria, a count is not a measure of damage, and the database runs to 2022.
* `wildfire`: share of each division's land burned at least once in the NBAC window (disasters.json
  `wildfire.window`, now 2015–2025; a reburn counts once), 4 decimals. A hex is a weighted mean of its divisions'
  shares; the `description` states the weighting.
* Icons fall back to the emoji until `static/js/icons.js` has them: `l-faith` 🕍, `l-faith-tradition` ⛪, `l-disasters`
  🌪️ (Disasters) and 🔥 (Wildfire). Groups `faith` and `hazards` sit between `life` and `land`.

## resources.json

```jsonc
{
  "types": [{"id": "nuclear", "name": "Nuclear plant", "category": "energy|mineral|agri",
             "emoji": "☢️", "icon": "r-nuclear", "color": "#e8d44d",
             "unit": "MW", "description": "...", "source": "nrcan_energy"}],    // in rank order, only types present
  "items": [{"type": "nuclear", "name": "Darlington", "x": 3902.0, "y": 4401.8, "cell": 15885,
             "value": 3740, "detail": "Ontario Power Generation Inc, Hampton, ON (NACEI 2017)",
             "state": "ON", "cbsa": "532"}],   // x, y = its real point, where the map draws it (a shore plant
             // or offshore field may lie on the water off its land `cell`, which holds it for counts and lenses; one
             // beyond the map's edge is put at the edge toward it, with "edge_km" = how far it really is beyond)
  "summary": {...},
  "vintage": {"power": "NRCan NACEI power plants, data as of 2017 (rows dated 2000–2017)",
              "mines": "NRCan map 900A, 75th edition, 2025"},
  "sources": ["nrcan_energy", "nrcan_mines"]
}
```

Built by `pipeline/build/resources.py`. Items are the meaningful sites only; each type's `description` states its
rule. The frontend draws at most one icon per cell at low zoom (the type listed first in `types` wins) and may show more
when zoomed in. Types, in rank order:

| id | unit | rule (source) |
|---|---|---|
| `nuclear` | MW | every nuclear station (NACEI 100 MW+ layer; Pickering A left out) |
| `hydro` | MW | hydro stations ≥ 250 MW |
| `oil_sands` | operations | every oil sands mine and in-situ bitumen field on map 900A; value = count in the hex |
| `coal_mine`, `gold`, `nickel`, `copper`, `iron`, `uranium`, `potash`, `diamonds`, `platinum`, `silver`, `lead_zinc`, `critical` | producing mines | every producing mine on map 900A, typed by its first-listed commodity; value = operations of that type in the hex |
| `coal_plant` | MW | ≥ 100 MW of coal (Alberta's former coal plants left out) |
| `gas_plant` | MW | ≥ 500 MW of natural gas |
| `oil_plant` | MW | heavy fuel oil or diesel ≥ 100 MW |
| `pumped_storage` | MW | ≥ 100 MW |
| `wind` | MW | summed per hex (NACEI 1 MW+ renewables layer), shown where the hex totals ≥ 200 MW |
| `solar`, `biomass` | MW | summed per hex, shown where the hex totals ≥ 50 MW |
| `oil`, `gas` | fields | map 900A oil / gas fields; value = fields in the hex; offshore fields on the nearest land hex (up to 400 km) |

Power plants are NACEI data compiled around 2017; plants built since are missing, and a few known closures are left out
(named in the descriptions). A power plant is shown once, as its largest qualifying fuel.

Each item's `state` is the province the source files the site under, else the province owning its `cell`; `cbsa` is the
cities.json city whose 2021 CMA/CA boundary holds the site's point, else the city whose footprint holds the cell, else
`null`. `x`/`y` are the source position, moved to the cell centre only when rounding would leave the cell.

```jsonc
"summary": {
  "note": "Totals of the mapped sites only: each type has a threshold ... oil and gas field counts are not summed.",
  "national": {"nuclear": {"count": 5, "value": 13170, "unit": "MW"}, "oil": {"count": 123, "value": null, "unit": "fields"}},
  "states":   {"ON": {"nuclear": {"count": 4, "value": 12510, "unit": "MW"}, "...": {}}}   // only types present
}
```

`summary.national` has every type in `types`; `summary.states` has, per province abbr with at least one item, the types
present there. `count` = items; `value` = the sum of the items' `value` (nulls skipped), or `null` for `oil` and `gas`:
their values are counts of named fields per hex, which say nothing about output, so they are not summed
(`pipeline/check.py` `NOT_ADDITIVE`). The mine and oil-sands totals are counts of operations, not output.

## counties.json

One row per census division on the map (all 293, world.json `counties` order), **column-oriented**:

```jsonc
{
  "vintage": "2021 Census of Population",
  "fields": [{"key": "population", "label": "Population", "format": "int", "unit": "people", "higher_is": "neutral",
              "source": "statcan_census", "description": "..."}],    // one entry per column, in column order
  "columns": ["geoid", "name", "state", "population", "land_km2", "density",
              "income", "poverty", "unemployment", "rent_burden", "median_age", "foreign_born", "recent_immigrants",
              "visible_minority", "indigenous", "french", "bilingual", "bachelors", "commute", "transit",
              "homeownership", "forest", "crop", "developed", "tundra", "cbsa", "cell",
              "faith", "faith_tradition", "disasters", "wildfire"],
  "rows": [["3520", "Toronto", "ON", 2794356, 631.1, 4427.8, 84000, 0.132, 0.139, 0.325, 39.6, 0.4658, 0.0717,
            0.5567, 0.0083, 0.0152, 0.0854, 0.4938, 33.0, 0.2663, 0.5194, 0.02, 0.2, 0.78, 0.0, "535", 16019,
            0.6938, "none", 13, 0.0]]
}
```

`rows[i][j]` is column `columns[j]` of division i; `fields` describes each column (`fields[j].key == columns[j]`).
`format` is one of the lens formats except `category`, plus `text` (geoid, name, state, cbsa, faith_tradition) and
`km2`; as in lenses, `pct` values are **0..1 fractions**. The census metrics `income` … `homeownership` are the
division values behind the lenses of the same name (lens id `age` → column `median_age`), with the same formulas and
metadata (`pipeline/build/counties.py` `METRICS`). `population` is the 2021 Census count, `land_km2` the census land area
(else the boundary file's), `density` = population ÷ land area. Land shares (`forest`, `crop`, `developed`, `tundra`,
the world.json `pct` groups) are the mean of the hex shares over the division's sample points (a hex counts once per
sample of the division in it), `null` for a division no sample hits. `cbsa` is the cities.json id of the city whose
footprint holds more than half of the division's sample points, else `null` (most divisions). `cell` (format `int`) is
a representative Canadian land cell: the one nearest the division's centre, in its own province where possible, so a
division smaller than a hex can still be ringed and framed.

The last four columns: `faith` (pct, share reporting a religion, as the lens), `faith_tradition` (text: a
`faith_tradition` category id, the group with the most people in the division), `disasters` (int, CDD events naming
the division, the same count as the lens and disasters.json `fema.counties`) and `wildfire` (pct, share of land burned
in the NBAC window). A column whose source interim is missing is all null. `null` always means no data.

## Optional map-layer files

Every file below is **optional**: the app and `check` work without it, and each owning builder validates its own file with
a `check(web_dir)` (see Pipeline conventions). Shared rules:

* Top level always has `"version": 1`, `"vintage"` (a human string, or `{part: string}`), and `"sources": [source ids]`
  (sources.json ids, so the Almanac can cite them).
* `cell` = a world.json cell index (pointy-top odd-r, `row * cols + col`); a site's `cell` is a Canadian land cell
  (`owner >= 0`) unless stated. `x`, `y` = map km. `county` = 4-digit CDUID from world.json `counties` (or null),
  `cbsa` = a cities.json `id` (or null), `state` = province or territory postal abbr.
* Money is **Canadian dollars** (not thousands or millions) unless the key says otherwise (`_musd` = millions); shares
  are 0..1 fractions; `null` = unknown, never `0`. A value that is a **lower bound** (suppressed parts left out) says so
  (`lower_bound: true`, a `suppressed` count, or the rule text).
* Rules that pick things (districts, wonders, routes) are published inside the file as text (`rule` / `rules`) so the UI
  and the Almanac can quote them.
* **Loading** (browser): `infrastructure`, `military`, `wonders`, `trade`, `migration` load eagerly right after the first
  frame (keep each **under ~300 kB**); `citizens`, `districts`, `disasters` load on demand with `app.loadData(name)`;
  `energy_lines` and `indigenous` load the first time their map switch is turned on; `wildlife`, `streets` and
  `activity` load when the animation needs them.

### migration.json (eager)

`build/migration.py`, from table 17-10-0154: `{version, vintage, years: ["2021/2022", …], rule, note,
routes: [{from, to, net, forward, back, kind: "intra"|"inter"|"mixed", dist_km, rank}], cities: {id: {in, out, net}}}`.
`from`/`to` are cities.json ids; `net = forward − back > 0`; `kind` is "mixed" when a city spans two provinces.

### towns.json (eager, small)

`build/towns.py`, from `statcan_boundaries` (population centre outlines) and `statcan_popctr` (table 98-10-0011):
`{version, vintage, year: 2021, rule, sources, towns: [{id (PCUID), name, prov: [abbr, …] (main part first), size:
"small"|"medium"|"large" (PCCLASS), pop, pop16, land_km2, x, y, cell, rx?, ry?, cma, cma_name, cma_is_city, city}]}`,
biggest first. `x, y` is a point inside the centre's largest part; when its hex is water (`owner < 0`) the place is
drawn on the nearest land hex toward it and `rx, ry` keep the real point, so `cell` is always a land cell. `cma` = the
CMA/CA id whose outline holds the point (null outside every CMA/CA); `city` = the cities.json id whose banner stands on
this centre (the Places layer doesn't repeat it). Loaded by the Places extension at start (search lists the places).

### energy_lines.json (on demand)

`build/energy_lines.py`, from CanVec 1:250 000: `{version, vintage, mapped: [y0, y1], note, pipelines: [{product,
underground, lines, mapped, parts: [[x, y, …]]}], power_lines: [{lines, underwater, mapped, parts}]}` (whole map km).

### indigenous.json (on demand)

`build/indigenous.py`, from the CLSS Aboriginal lands layer: `{version, vintage, rule, note, types, groups,
parcels: [{id, name, type, group, province, area_km2, x, y, cell, moved}], hex_columns: ["cell", "share", "group",
"parcels"], hexes: [[cell, share 0..1, group, [parcel indexes]]]}`. `moved` = the marker was put on the nearest land hex.

### wildlife.json (on demand)

`build/wildlife.py`, from GBIF (`gbif_wildlife`) and the curated `sara_status`: `{version, vintage, rule, note,
species: [{key, sci, taxon, group, motif, habitat: "land"|"sea"|"water"|"air", name, name_fr, season: [12 shares of the
peak month], records, hexes, dropped, moved, match, about, about_fr, wiki, wiki_fr, image: {src, page, license,
license_url, artist, credit, file}, status: {sara, populations, cosewic, source}, gbif}], cells: [[cell, species index,
records, species index, records, …]]}`. Loaded when the Wildlife switch is on and the map is zoomed in.

### streets.json (on demand)

`build/streets.py`: `{version, rule, note, crime_year, rates_year, starts_window, canada: {csi, clearance, rates,
commute}, cities: {id: {commute: {car, transit, walk, bike, other}, starts?: {units, per_1000}, crime?: {year, csi,
clearance, rates_year, rates: {vehicle_theft, break_enter, robbery, theft_under, violent, property}}}}}` (rates per
100,000). Loaded when the map is zoomed right in on a city.

### wind.json (on demand)

`build/wind.py`, from `nrcan_wind`: `{version, vintage, rule, farms: [{name, prov, mw, turbines, years: [first, last],
model, rotor_m, hub_m, x, y}], turbine_columns: ["x", "y", "farm"], turbines: [[x, y, farm index]]}`.

### infrastructure.json road_lines

`road_lines: [[class, name|null, [x, y, x, y, …]]]`: National Road Network (NRN) roads as real lines (km), joined into
lines between real junctions and simplified to 0.1 km with every junction pinned: two lines that meet in reality share
exactly the same end coordinates. Class 0 freeway / expressway / Trans-Canada, 1 other numbered highway; plus a short
class-1 spur from each city's real position on a road to its tile at the hex centre. `name` is `Hwy 401`, `A-20`
(Québec autoroutes) or the road's own name. The map draws these; `roads` (hex links) stays for older consumers.

`ferry_lines: [[name|null, [x, y, …]]]`: NRN ferry connections (km, simplified to 0.1 km). Drawn as sea lanes, never
part of the road traffic graph.

### roads.json (loaded after the first frame)

Its line lists (`road_lines`, `ferry_lines`, `rail_lines`) are stored compactly: `line_encoding: "delta"`, `unit_km:
0.01`, each line's last item `[x0, y0, dx1, dy1, …]` in integers of 10 m (first point absolute, then differences).
`loadData` in main.js (and `decode_roads` in pipeline/build/infrastructure.py) turn them back into flat map-km lists,
so every reader sees `[x, y, …]` km as before. `stations` are drawn by ext/transit (from the region zoom).

The real lines are too big for the eager infrastructure.json, which keeps only the hex links (`roads`, `rail`).
`{version, vintage, vintage_rail, sources, rule, rule_rail, road_classes, rail_tiers, road_lines, ferry_lines,
rail_lines, stations}`:

* `road_lines` (above): classes 0 Trans-Canada & freeway, 1 major highway (the province's main series), 2 secondary
  highway (its secondary series, drawn from a closer zoom). A dead end of the highway subset is continued by the real
  roads that join it to the rest within 12 km (ramps, town streets, border joins), drawn in its class. The two
  carriageways of a divided highway are moved onto their centreline. `pipeline check` FAILs nothing but WARNs if a
  city does not reach the main network (by road, or road and ferry).
* `rail_lines: [[tier, null, [x, y, …]]]`: NRWN operational main and connecting track, 0 main line (CN, CPKC or a
  passenger service), 1 other; double track moved onto its centreline. Trains run on these.
* `stations: [{name, x, y, services: [str]}]`: NRWN passenger (and mixed) stations.

### road_tiles.json and data/rt/ (loaded at close zooms)

`road_tiles.json`: `{version, vintage, sources, rule, classes, tile_km: 100, unit_km: 0.01, dir: "rt", tiles:
{"tx_ty": [x0, y0, x1, y1, lines, hash]}}`. Each tile `data/rt/<tx>_<ty>.json` is `{"lines": [[class, x0, y0, dx1,
dy1, …]]}` in integer 10 m units (first point absolute, then deltas). Classes: 0 arterial and ramps, 1 collector, 2
resource / winter road, 3 gravel road. A line is filed under the tile holding its first point; the tile box covers its
lines whole. The packager leaves data/rt/ out of `window.__v`: the browser adds `?v=<hash>` from the index.

### geo_tiles.json and data/geo/ (loaded from the region zooms)

`geo_tiles.json`: `{version, vintage, sources: ["canvec_geo"], rule, unit_km: 0.01, dir: "geo", levels: [{id, tile_km,
min_rpx, tiles: {"tx_ty": [bytes, hash]}}]}`. Three levels: `g0` (400 km tiles, from `min_rpx` 10), `g1` (200 km, 28),
`g2` (100 km, 70, full CanVec 1:1M detail); each simplifies whole rings first, drops lakes and islets too small for its
zoom, then cuts everything at its tile edges (`pipeline/core/polyclip.py`). A tile `data/geo/<level>/<tx>_<ty>.json`
is `{"o": [ring…], "l": [[perm, ring…]], "i": [ring…], "r": [[rank, line…]], "b": [[kind, line…]]}`, every ring or line in integer
10 m units (first point absolute, then deltas; rings closed implicitly):
- `o`: the ocean, filled non-zero (islands are holes running the other way); its edges are the coastline.
- `l`: lakes and wide rivers (perm 1, or 0 for intermittent).
- `i`: islands in lakes and rivers (CanVec keeps them apart from the water: Montréal, Laval, the Thousand Islands),
  painted back as land over the lakes.
- `r`: rivers, rank 0 major (CanVec map selection "Sparse"), 1 named, 2 other.
- `b`: borders, kind 0 international, 1 provincial or territorial, 2 US state.
Level `g3` (city zoom, from `min_rpx` 220) has the same 100 km grid as `g2` but only around the 152 cities; its
level entry carries `cut_km: 2` and `fallback: "g2"`: inside the cities' boxes its lakes, islands and rivers are the
1:50,000 NHN ones (big lakes stay from g2), and where it has no tile the browser uses g2's. Around a coastal city the
sea is CanVec's 1:50,000 too (source `canvec_coast`): in the `cut_km` cells where it has Ocean polygons, g2's `o` is
left out and the tile carries `of` (the sea's rings, filled like `o` but never stroked: CanVec cuts its polygons along
the map-sheet lines) and `oc` (the coast as lines `x0, y0, dx1, dy1, …`, the polygons' edges without those cuts).
Edges along any `cut_km` grid line are cuts too. Edges whose two ends lie on the same tile edge are cuts, not shore: the browser leaves them out of the shore stroke.
A tile missing from the index is plain land. Like data/rt/, data/geo/ is left out of `window.__v`; the browser adds
`?v=<hash>`.

### city_tiles_us.json (loaded with city_tiles.json)

`city_tiles_us.json`: `{version, rule, sources: ["us_border"], cities: {"us<UACE>": {name, us: true, pop: 0, tile_km,
centre?, tiles: [{x, y, t, land, built, urban, street_km, mask, bmask, rot}]}}}`: the American side of the border
cities, in city_tiles.json's format so the browser merges them into its cities. Squares of 2 or 4 km on the 2020 US
Census urban areas within about 20 km of a Canadian city's box, never over a Canadian city's built cells; no dwelling
counts: `t` comes from `street_km`, the km of TIGER/Line streets per km² of built land (24+ dense, 15+ residential,
else suburban); the tile holding the curated downtown `centre` is `downtown`.

Level g3 of geo_tiles also carries `f` (waterfall crests as lines, the water dropping to the line's right: the NHN's
falls, and across the border OpenStreetMap's, source `osm_falls`) and `rp` (rapids rings, NHN), drawn at the city
zooms by render/art/falls.js.

### city_streets.json and data/cs/ (loaded at the city zooms)

`city_streets.json`: `{version, vintage, sources: ["nrn_streets"], rule, tile_km: 10, unit_km: 0.002, dir: "cs", tiles:
{"tx_ty": [x0, y0, x1, y1, streets, hash]}}`. Each tile `data/cs/<tx>_<ty>.json` is `{"lines": [[x0, y0, dx1, dy1,
…]], "major"?: [[…]]}` in integer 2 m units (first point absolute, then deltas): the National Road Network's local streets ("Local /
Street", "Local / Strata", "Local / Unknown") that start inside a city's box, simplified to 4 m. A street is filed
under the tile holding its first point; the tile box covers it whole. At the closest zooms (building lots of 120 m
and less) the city layer draws these streets and stands its buildings along them and along the arterials and
collectors of road_tiles; a city with no tiles here keeps the drawn street grid. Across the border the streets are
TIGER/Line's (us_border): local ones in `lines`, primary and secondary roads in `major` (drawn wider; buildings keep
off them). Left out of `window.__v` like
data/rt/; the browser adds `?v=<hash>`.

### landmark_points.json (loaded at start)

`landmark_points.json`: `{version, sources: ["landmark_points"], points: {city id: [x, y, landmark]}, centres: {city
id: [x, y]}}` in map km, from the curated `pipeline/sources/curated/landmark_points.json` (latitude and longitude).
`points`: the real point of the city's landmark picture (ext/landmarks), drawn there at the city zooms when it lies
within one tile of the city's tiles; a city without one keeps it on its downtown tile. `centres`: the downtown core
(city hall or main business street), around which the towers crowd (2.5 km); a city without one has them around its
downtown tile. A city with a downtown tile but no curated centre takes the gazetteer's (CGNDB) point for its name.
`famous`: `[[x, y, name, sprite]]`, other well-known buildings (Toronto City Hall, BC Place …) drawn as their pictures
(`static/img/sprites/city/<sprite>.webp`) at their real points, with their names.

### land_tiles.json and data/land/ (loaded from the region zooms, terrain view)

`land_tiles.json`: `{version, vintage, sources: ["landcover", "mrdem"], rule, tile_px: 256, dir: "land", levels:
[{id, px_km, tile_km, min_rpx, tiles: {"tx_ty": [bytes, hash]}}]}`. Two levels: `l0` (4 km pixels, 1,024 km tiles,
from `min_rpx` 10) and `l1` (1 km pixels, 256 km tiles, from 22). A tile `data/land/<level>/<tx>_<ty>.png` is a 256 ×
256 RGBA image covering map km [tx·tile_km, (tx+1)·tile_km) × [ty·tile_km, (ty+1)·tile_km): land-cover colours (the
world.json cover table) blended softly between classes, high ground paler, hill shading from MRDEM lit from the
north-west. Open water takes the nearest land colour (the vector water of geo_tiles paints over it); pixels far from
Canadian land are transparent. Tiles with no land are left out of the index.

### city_tiles.json (loaded at start; drawn from the region zooms)

`city_tiles.json`: `{version, rule, types: [{id, name, rule}], sources, cities: {city id: {name, pc, pc_name, pop,
built_km2, tile_km, tiles: [{x, y, t, dw, land, built, urban, den, rot, mask, airport?, ap_xy?, port?}]}}}`. Every
city of cities.json, matched to its 2021 population centre; 1–20 square tiles of `tile_km` (2, 4 or 8) on one
nationwide grid, centred at `x, y` (map km). `t` is a `types` id (downtown, airport, port, dense, residential,
suburban, industrial, open); `dw` dwellings (ISED pseudo-households), `den` per km² of land, `land` / `built` / `urban`
shares of the square (land: not the ocean or a lake of geo_tiles; built: inside the population centre and on land;
urban: built-up land cover), `rot` the real street grid's direction in degrees (-45..45, from the regional roads),
`mask` 16 × 16 land cells (64 hex digits, row by row, high bit west), `ap_xy` the real position of the airport inside.
`pipeline check` warns when a city got fewer tiles than its rule (its built-up area ran out).

### places.json (loaded after the first frame) and provinces.json (on the first province selection)

`places.json`: `{version, rule, sources, columns, kinds, kept_cgndb, places: [[…]]}` with columns `id, name, kind,
pop, src, x, y, prov, term, road, city`: every population centre (id `pc<PCUID>`) and every CGNDB place the rule keeps
(id = CGNDB id), at its real point (map km), largest first. `kind` 0 town (1,000+), 1 village (200–999), 2 hamlet
(< 200 or unknown), 3 reserve; `src` "pc" population centre, "csd" census subdivision, "dpl" designated place, "est"
estimate from dwellings within 1.5 km (2.4 per dwelling), null unknown (not published); `road` 1 road within 3 km, 2
winter road only, 0 none; `city` the city or town (city_tiles key) whose tiles the place lies in. `pipeline check`
fails if a population centre is missing.

`provinces.json`: `{version, sources, rule, provinces: {abbr: [ring…]}}`, rings flat `[x, y, …]` map km, simplified to
1.5 km: the real outline of the selected province.

`city_tiles.json` also holds every other population centre of 1,000+ as a town, keyed `pc<PCUID>`.

### activity.json (on demand)

`build/activity.py`: `{version, rule, sources, hotspots: {fetched, count, cells: [{cell, x, y, n, frp}]}, aurora:
{forecast, kp, kp_time, cells: [[cell, chance %]]}, quakes: {vintage, events: [{x, y, mag, mag_type, time, depth, place,
industry}]}, ports: {id: {tonnes, year, source}}, fishing: {year, provinces: {NS: {tonnes, value, groups}}}}`. The
hotspot, aurora and quake parts are snapshots from the build: refresh them before a deploy.

### cities.json additions

`exports` (CMAs; table 12-10-0137): `{year, value, establishments, multi_share, per_person, series: {year: value}}`;
`crime` (CMAs; table 35-10-0026): `{year, csi, violent, nonviolent, clearance, caveat?}` or `{year, csi: null,
unpublished: true}`; `dwell` (98-10-0040): shares of households `{house, attached, low_apt, high_apt}`, which set the city
tile's mix of houses, mid-rise and towers. nation.json carries Canada's `exports` and `crime` with their `rule`.

### i18n/fr.json

English UI string (numbers as `{0}`, `{1}` …, tokenized only between non-letters) → French. Used by `static/js/i18n.js`.

### citizens.json (lazy)

Per city, the citizen mix for the City View's person icons, from the 2021 Census (`statcan_census`), built by
`pipeline/build/citizens.py`. Figures are computed in the pipeline with **largest-remainder rounding** (each row's
figures sum exactly to its `figures` count), so the frontend only draws icons. About 270 kB: load on demand.

```jsonc
{
  "version": 1, "vintage": "2021 Census of Population", "year": 2021, "sources": ["statcan_census"],
  "figures": {"workforce": 20, "age": 10, "commute": 10},   // icons per row (education/nativity have no figures)
  "rows": {"workforce": "Employed residents 15+ by occupation", "age": "Residents by age",
           "commute": "Commuters by main mode (people working at home are not in this table)",
           "education": "Adults 25-64 by highest certificate, diploma or degree", "nativity": "Residents by immigrant status"},
  "groups": {   // the categories of each row, in display order
    "workforce": [{"key": "executive", "label": "Senior managers & legislators", "icon": "c-executive", "lines": "NOC 0"},
                  {"key": "engineer"}, {"key": "scholar"}, {"key": "healer"}, {"key": "service"}, {"key": "clerk"},
                  {"key": "farmer"}, {"key": "builder"}, {"key": "maker"}],
    "age": [{"key": "child"}, {"key": "young"}, {"key": "midlife"}, {"key": "elder"}],
    "commute": [{"key": "drove_alone"}, {"key": "carpool"}, {"key": "transit"}, {"key": "walk"}, {"key": "other"}],
    "education": [{"key": "less_than_hs"}, {"key": "high_school"}, {"key": "some_college"}, {"key": "bachelors"}, {"key": "graduate"}],
    "nativity": [{"key": "born_in_state"}, {"key": "other_state"}, {"key": "foreign_born"}, {"key": "native_abroad"}]
  },   // every entry has "label", "lines" (the census categories it sums) and a suggested "icon" id (c-*)
  "rule": {"specialist_high": 1.5, "specialist_low": 0.67, "min_share": 0.01, "max_high": 4, "max_low": 2, "text": "…"},
  "national": { /* a row for Canada (geos canada:01); "specialists": [] and no "reliable" */ },
  "cities": {"535": { /* a row */ }}   // every cities.json id; a city with none of the five rows → null
}
// a row:
{
  "workforce": {"total": 2903475, "counts": {"executive": 49920, …}, "shares": {"executive": 0.017, …},
                "figures": {"executive": 0, …}} | null,
  "age": {"total": …, "counts": {…}, "shares": {…}, "figures": {…}, "median": 39.6 /* or null */} | null,
  "commute": {"total": …, "counts": {…}, "shares": {…}, "figures": {…}} | null,   // commuters with a usual place of work
  "education": {"total": …, "counts": {…}, "shares": {…}, "bachelors_plus": 0.4649} | null,  // adults 25–64
  "nativity": {"total": …, "counts": {…}, "shares": {…}, "foreign_born": 0.466, "born_in_state": 0.493} | null,
  "specialists": [{"row": "nativity", "key": "other_state", "share": 0.402, "national": 0.194, "ratio": 2.08}],
  "reliable": true   // every Census row is reliable (no sampling-size split between CMAs and CAs)
}
```

* `counts` are whole people (census counts, randomly rounded); `total` = the sum of the row's counts (so it can differ
  by a few people from the table's own total); `shares` = count ÷ `total`, 3 decimals; every category of a row is
  present (a category can be 0). A row is null when the census has no figure for one of its categories in that city,
  never zeros (today every city has all five rows).
* `specialists`: categories of any row whose share is ≥ 1.5× (up to 4, strongest first) or ≤ 0.67× (up to 2,
  strongest first) the national share; categories under 1% both in the city and nationally are skipped as noise.
  Ratios are computed from unrounded shares. Use them for the up/down chevrons and the "great person" call-out.

Category keys keep their original names so the figure art applies; the labels say what each holds in Canada.

* **Workforce** (NOC 2021 broad categories, employed labour force 15+): executive = NOC 0 (legislative and senior
  management); clerk = NOC 1 (business, finance and administration); engineer = NOC 2 (natural and applied sciences);
  healer = NOC 3 (health); scholar = NOC 4 + NOC 5 (education, law, social, community and government services; art,
  culture, recreation and sport); service = NOC 6 (sales and service); builder = NOC 7 (trades, transport and equipment
  operators); farmer = NOC 8 (natural resources and agriculture); maker = NOC 9 (manufacturing and utilities).
* **Age**: child 0–14, young 15–34, midlife 35–64, elder 65+; `median` = census median age.
* **Commute** (main mode): drove_alone = car, truck or van as a driver; carpool = as a passenger; transit = public
  transit; walk = walked; other = bicycle + motorcycle, scooter or moped + other method. There is no work-at-home
  category: the census commuting universe leaves out people who work at home.
* **Education** (highest certificate, adults 25–64): less_than_hs = no certificate, diploma or degree; high_school =
  secondary diploma or equivalent; some_college = apprenticeship or trades, college or CEGEP, university below
  bachelor; bachelors = bachelor's degree; graduate = university above bachelor, medicine/dentistry/veterinary/optometry,
  master's, earned doctorate. `bachelors_plus` = (bachelors + graduate) ÷ total.
* **Nativity** (immigrant status): born_in_state = non-immigrants (almost all born in Canada); other_state = immigrants
  who arrived before 2016; foreign_born = immigrants who arrived 2016–2021; native_abroad = non-permanent residents
  (work and study permits, asylum claimants). The row-level `foreign_born` figure is **all immigrants** ÷ total
  (other_state + foreign_born); `born_in_state` = the non-immigrant share.

### districts.json (lazy)

Real industry specialisation as strategy-game districts, built by `pipeline/build/districts.py` from the 2021 Census
employed labour force by **industry group (4-digit NAICS 2017, table 98-10-0531)**, counted where workers live. The table
covers Canada, the CMAs and the CAs only, so districts exist **for cities only** (`counties` is `{}`). Nothing is
withheld (counts are randomly rounded to 5) and there are no wages. LQ = (city workers in the district's industries ÷
city total workers) ÷ (the same Canadian ratio); totals are the sums of the city's industry-group counts. About 240 kB:
load on demand.

```jsonc
{
  "version": 1, "vintage": "2021 Census, employed labour force by industry group (NAICS 2017), table 98-10-0531",
  "year": 2021, "sources": ["statcan_census"],
  "rule": {"min_lq": 1.25, "min_jobs": 500, "min_share": 0.01, "specialty_lq": 3.0, "specialty_jobs": 2000,
           "specialty_share": 0.005, "max_per_city": 5, "harbor_needs_water": true, "badge_lq": 6.0, "badge_share": 0.03,
           "text": "…(quote this in the UI)…",
           "county_note": "Census divisions have no industry-group table, so districts are shown for cities only."},
  "catalog": [{
    "id": "campus", "name": "Campus", "icon": "d-campus", "color": "#4a7bd0",
    "naics": ["5417", "6113", "5415", "5112", "5182"],   // 4-digit groups or 2-digit sector prefixes, summed
    "own": [],                                            // unused (no ownership split in the census)
    "sub": {"5417": "Research labs", "6113": "Universities", "5112": "Software", …},  // the listed specialities
    "badge": {"id": "scientific", "label": "Knowledge city", "labels": {"6113": "College town", "5112": "Tech city", …}},
    "description": "…", "caveat": null        // e.g. harbor: "Only for cities with a hex on or next to water …"
  }],
  "industries": {"3361": {"title": "Motor vehicle manufacturing", "us_emp": 45250}},  // every 4-digit group; us_emp =
                                                                                     // Canada's workers in it
  "national": {"emp": 17321695, "avg_pay": null},
  "cities": {"535": {
    "emp": 2903435, "avg_pay": null, "counties": null,
    "top": [{"naics": "5261", "emp": 2115, "lq": 4.28, "avg_pay": null, "oty_pct": null,
             "suppressed": 0, "lower_bound": false}],           // up to 8 industry groups by LQ (≥ 200 workers)
    "districts": [{"id": "commercial_hub", "lq": 1.88, "emp": 249610, "share": 0.086, "avg_pay": null,
                   "sub": "5221", "sub_lq": 2.2, "sub_emp": 115395,  // strongest speciality (null if none ≥ 500 workers, LQ > 1)
                   "sub_lower_bound": false,
                   "via": "broad",            // "broad" (the district passes) | "specialty" (only a speciality does)
                   "strength": 116943,        // workers above the national norm, emp − emp/LQ: the ranking key
                   "suppressed": 0, "lower_bound": false}],   // passing the rule, strongest first, ≤ 5
    "badge": {"id": "commercial", "label": "Finance city", "district": "commercial_hub", "basis": "census",
              "text": "Commercial hub: 1.9× Canada's share of workers"} | null
  } | null},                                                    // null: no industry-group row for the city
  "counties": {}
}
```

`avg_pay`, `oty_pct` are always null; `suppressed` is 0 and `lower_bound` / `sub_lower_bound` false (kept for the
shared contract).

Districts (fixed ids, in this order; NAICS 2017):

| id | name | summed NAICS | specialities (`sub`) | badge id |
|---|---|---|---|---|
| campus | Campus | 5417, 6113, 5415, 5112, 5182 | research labs, universities, software, computer services, data hosting | scientific |
| commercial_hub | Commercial hub | 52 | 5231 securities, 5241 insurance, 5221 banking | commercial |
| industrial_zone | Industrial zone | 31-33, 2111, 2121, 2122, 2123, 1133 | 3361 motor vehicles, 3363 auto parts, 3364 aerospace, 3254 pharma, 3241 refining, 3311 steel, 3313 aluminium, 2111 oil & gas, 2121 coal, 2122 metal mining, 2123 potash & quarrying, 3221 pulp & paper, 3211 sawmills, 1133 logging, 3117 seafood, 3116 meat packing | industrial |
| harbor | Harbor | 4831, 4832, 4883, 1141 | shipping lines, port services, fishing | maritime |
| theater_square | Theater square | 7111-7115, 5121, 5122, 5151, 5152 | performing arts, film & video, broadcasting | cultural |
| entertainment_complex | Entertainment complex | 7131, 7132, 7139, 7211, 7212 | casinos, ski & recreation, hotels & resorts | entertainment |
| aerodrome | Aerodrome | 4811, 4812, 4881, 3364 | airlines, airport services, aerospace | aviation |
| government_plaza | Government plaza | 9119 (other federal), 9120 (provincial/territorial), 9141 (Indigenous), 9191 (international) | federal, provincial, Indigenous governments | governmental |
| encampment | Encampment | 9111 | defence services (Canadian Armed Forces and DND, uniformed members included) | militaristic |
| aqueduct | Aqueduct & dam | 22 | 2211 power, 2213 water & sewer | utility |

* **Rule** (also in `rule.text`): a district appears when its summed LQ ≥ 1.25 and it has ≥ 500 workers or ≥ 1% of the
  city's workers (`via: "broad"`), or when one of its specialities has LQ ≥ 3 with ≥ 2,000 workers or ≥ 0.5% of the
  city's workers, never under 500 (`via: "specialty"`; `lq` may then be below 1.25). Districts are ranked by
  `strength` (workers above the national norm, the larger of the district's and its qualifying speciality's); up to 5.
  Harbor needs a footprint hex that is water or next to water, or that a world.json river crosses.
* **Badge** = the strongest district's `badge`, unless a listed district has LQ ≥ `badge_lq` (6) and ≥ `badge_share`
  (3%) of the city's workers, in which case the strongest such district. So `badge.district` is one of the city's
  `districts`, not always the first. The label is the speciality's nickname (`labels[sub]`) when that speciality has
  LQ ≥ 3, else the district's generic nickname (Knowledge city, Finance city, Factory town, Port city, Arts city,
  Resort town, Air hub, Government town, Military town, Utility town). A Government plaza badge reads "Capital city"
  for Ottawa – Gatineau (whose badge always comes from its Government plaza when it has one) and "Seat of government"
  for the cities holding a provincial or territorial capital. `basis` is always `"census"`. `badge` is null when no
  district passes ("diversified").
* Encampment here is census NAICS 9111 workers by residence. military.json `cities` adds the installation test: the City
  View shows an Encampment when either file has one, with military.json's tier label.

### infrastructure.json (eager)

Tile improvements: roads and rail rasterised onto hex links (no polylines), plus ports and airports as sites. Built by
`pipeline/build/infrastructure.py` from `natural_earth_roads` (NE 1:10m roads + railroads, pinned v5.1.2),
`canada_ports` and `statcan_airports` (both in `pipeline/sources/transport_hubs.py`). About 60 kB.

```jsonc
{
  "version": 1,
  "vintage": {"roads": "Natural Earth v5.1.2 (1:10m)", "rail": "…",
              "ports": "Canada Port Authorities (Canada Marine Act); positions Natural Earth v5.1.2 1:10m ports",
              "airports": "Statistics Canada table 23-10-0253, passengers enplaned, 2019–2025 (each airport's latest published year); positions OurAirports"},
  "sources": ["natural_earth_roads", "canada_ports", "statcan_airports"],
  "rules": {"roads": "…", "rail": "…", "ports": "…", "airports": "…"},   // selection rules, quotable in the UI
  "road_classes": [{"id": "trans_canada", "name": "Trans-Canada & freeway"}, {"id": "major", "name": "Major highway"}],
  "rail_tiers": [{"id": "main", "name": "Main line"}, {"id": "secondary", "name": "Secondary line"}],
  "hubs": {"L": "Large hub (1%+ of Canada's boardings)", "M": "Medium hub (0.25–1%)", "S": "Small hub (0.05–0.25%)",
           "N": "Nonhub (10,000+ boardings a year)"},
  "roads": [[5285, 5420, 1, "Hwy 5"]],  // [cell a, cell b, class index, route name or null]; a < b, neighbours, unique pair
  "rail": [[7572, 7707, 1]],            // [a, b, tier index]; a < b, neighbours, unique pair
  "ports": [{"id": "toronto", "name": "Toronto Port Authority (PortsToronto)", "type": "coastal|great_lakes|inland",
             "rank": 1, "authority": true,
             "tons": null, "domestic": null, "foreign": null, "imports": null, "exports": null, "year": null,
             "x": 3857.1, "y": 4442.7, "cell": 16019, "county": "3520", "cbsa": "535", "state": "ON"}],  // sorted by rank
  "airports": [{"id": "YYZ", "name": "Lester B Pearson International", "city": "Toronto", "hub": "L|M|S|N",
                "enplanements": 22934955, "enplanements_prev": 22765151 | null, "cargo_lbs": null, "year": 2025,
                "x": 3835.6, "y": 4440.6, "cell": 16153, "county": "3524", "cbsa": "535", "state": "ON"}]
                // sorted by enplanements, desc
}
```

* **Links** join **neighbouring** cells, at least one end on Canadian land (`owner >= 0`) and neither end foreign land
  (`owner == -2`). Each line is sampled every 4 km, gaps are filled by a hex line walk, and a cell the line only clips
  at a corner is dropped (so a road along a row boundary does not zigzag). A pair appears once, with its best class
  (a class-0 link is never also a class-1 link). Rail samples inside the United States or Greenland are dropped.
* **Road classes**: 0 = every NE road filed as `Federal` or `Interstate` (the Trans-Canada, the Yellowhead and other
  national routes; Natural Earth files Québec's autoroutes as Interstates) plus every NE expressway (the 400-series,
  the QEW); 1 = other roads at NE scale rank ≤ 6 or typed "Major Highway"/"Beltway". Ferry routes are left out. Route
  names: `Hwy 401`, `A-20` (Québec autoroutes), `QEW`, `I-xx` for the few US Interstate stubs at the border; where several
  routes share a link the lowest number wins. **Rail tiers**: 0 = NE scale rank ≤ 5, 1 = 6–8. Natural Earth road and
  rail work is map art, not statistics.
* **Ports** (47 today): the 17 Canada Port Authorities (`authority: true`), then other Canadian harbours in Natural
  Earth's 1:10m ports layer at scale rank ≤ 7, at most one per hex. `rank` orders authorities first, then by NE scale
  rank (map prominence), not tonnage. Tonnage fields and `year` are always `null` (no machine-readable per-port figures).
  `type` is `great_lakes` (Great Lakes), `inland` (St. Lawrence ports above the estuary), else `coastal`.
* **Airports** (61 today): every airport with at least 10,000 passengers enplaned in its latest year published since
  2019 (table 23-10-0253; suppressed years make a few airports show an older `year`), placed with OurAirports.
  `hub` is the airport's share of Canada's boardings that year: L ≥ 1%, M ≥ 0.25%, S ≥ 0.05%, else N.
  `enplanements_prev` = the year before (null if not published). `cargo_lbs` is always `null`.
* A site's `cell` is the Canadian land cell at its point, else the nearest within 2 hexes; `x`/`y` stay the true position
  (a port's may be on water). `county` = that cell's census division; `cbsa` = the city whose 2021 CMA/CA boundary holds
  the point, else the city whose footprint holds the cell; `state` = the province the source lists, else the cell owner.

**Where sites are drawn** (ports, airports, military installations, wonders: ext/layers/model.js `place`): at their
real `x, y`, over a city tile too; the city's busiest airport is also built into the tile as its runway (its glyph is
left out zoomed in only when the tile really paints it). Sites whose glyphs would overlap even at the closest zoom are
spread apart just enough that every one is drawn there.

**On a drawn island.** A port or airport whose real point lies on a small island that islands.json draws enlarged in
the water (Billy Bishop on the Toronto Islands) also has `island` (islands.json id), `island_name`, `ix, iy` (the same
point of the drawn shape: island anchor + `shape.k` × offset from its real centroid) and `icell` (the hex under it); the
Places/sites layer draws it there. `x, y, cell` stay the real ones.

### trade.json (eager)

Freight "trade routes" between Canadian Freight Analysis Framework zones (`statcan_freight`, table 23-10-0142),
domestic flows only, CFAF year 2017. Built by `pipeline/build/trade.py` (after infrastructure, whose road links the drawn
paths follow). About 30 kB.

```jsonc
{
  "version": 1, "vintage": "Canadian Freight Analysis Framework, 2017 (table 23-10-0142)", "year": 2017,
  "sources": ["statcan_freight"],
  "rule": "The 40 largest domestic freight flows by value between zones of the Canadian Freight Analysis Framework …",
  "path_note": "The CFAF gives a shipment's start and end zones, not its route: …",       // quote both in the UI
  "units": {"value_musd": "million current Canadian dollars", "tons_k": "thousand tonnes",
            "tkm_m": "million tonne-kilometres"},
  "modes": [{"id": "truck", "name": "Truck (for-hire)"}, {"id": "rail", "name": "Rail"}, {"id": "air", "name": "Air"}],
  "commodities": {"42": "Miscellaneous products"},        // CFAF commodity group → name, only the codes used in routes
  "commodity_groups": {"01": "Agricultural products", …},  // all 12 CFAF commodity groups
  "national_musd": {"domestic": 1916288.8, "import": 316201.1, "export": 424246.1},
  "coverage": {"suppressed_value_cells": 258, "published_value_cells": 8254,
               "not_covered": ["marine", "pipeline", "own-account (private) trucking"]},
  "zones": [{"id": "535", "name": "Toronto, Ontario", "short": "Toronto", "kind": "metro|rest_of_state|state",
             "states": ["ON"], "cma": "535" | null, "cities": ["535"],        // cities.json ids, population order
             "counties": 7,                                                   // member census divisions on the map
             "anchor": {"cell": 16019, "x": 3843.5, "y": 4427.3, "city": "535" | null} | null,
             "partners": [["ON-rest", 109872.0, "truck"]],   // top 5 partner zones: [zone, value_musd, top mode]
             "totals_musd": {"within": 198010.0, "other_zones": 334019.2, "import": 104627.5, "export": 114216.6}}],
                                                                              // sorted by id
  "routes": [{"a": "462", "b": "535", "rank": 1, "value_musd": 57699.7, "tons_k": 12863.7, "tkm_m": 7153.1,
              "modes": {"truck": 0.7913, "rail": 0.0952, "air": 0.1135}, "top_mode": "truck", "top_commodity": "42",
              "dist_km": 496, "path": [14948, 14947, "…", 16019]}]      // rank order (value, desc)
}
```

* **Zones** (25): the 12 CFAF census metropolitan areas (`kind: "metro"`, `id` = CMA code, e.g. `535`), the rest of each
  province holding one of them (`rest_of_state`, `id` like `ON-rest`), and the other provinces and the territories
  (`state`, `id` = abbr, e.g. `NB`, `YT`). The United States, Mexico and other countries are not zones; their flows are
  the `import` / `export` totals. A metro zone holds its own city and its census divisions; every other city joins its
  (first) province's non-metro zone. `anchor` = the zone's biggest city's banner cell (for a rest-of-province zone, the
  province's biggest city outside the CFAF metros, e.g. Ottawa for the rest of Ontario), or with no city the land cell
  nearest the middle of the zone's cells; `null` only if neither exists.
* **Routes**: only domestic flows between two different zones count, both directions summed; a metro and the rest of its
  own province are never paired (that zone surrounds the metro); the two anchors must be **≥ 200 km apart**; the 40
  largest by value are kept. `modes` are value shares (sum to 1). `top_commodity` is the largest commodity group by
  value. `path` is a chain of neighbouring cells from `a`'s anchor to `b`'s along the cheapest infrastructure links
  (class-0 road 1, major road 1.4, rail 1.8, cross-country land 4, water 10 per step): a drawing aid, not data.
* Values are Statistics Canada model estimates in **million current Canadian dollars** (`value_musd`), **thousand
  tonnes** (`tons_k`) and **million tonne-km** (`tkm_m`), for air, rail and for-hire truck only (marine, pipeline and
  own-account trucking are not covered) and with suppressed cells left out, so they are lower bounds; say so in the UI.

### military.json (eager)

Built by `pipeline/build/military.py` from `dnd_property` (`sources/dnd_property.py`, the Directory of Federal Real
Property) and `statcan_military` (`sources/statcan_military.py`, 2021 Census tables 98-10-0141 and 98-10-0142). About
160 kB (mostly installations).

```jsonc
{
  "version": 1,
  "vintage": {"installations": "DFRP extract of 2026-11-27", "personnel": "2021 Census of Population (May 2021, by residence)",
              "spending": null, "acs": "2021 Census of Population"},
  "sources": ["dnd_property", "statcan_military"],
  "rule": "A city gets an Encampment when …",           // the Encampment rule, quotable as is
  "rules": {"tier": "…", "ranges": "…", "encampment": "…", "installations": "…", "service": "…", "names": "…"},
  "flagships": ["CFB Esquimalt", "CFB Halifax", …],     // the curated flagship list (26 bases)
  "caveats": "…",                                       // show where installation/personnel numbers appear
  "components": [{"id": "army", "name": "Canadian Army", "codes": ["army"]}, {"id": "navy"}, {"id": "air_force"},
                 {"id": "army_reserve"}, {"id": "navy_reserve"}, {"id": "other"}],   // other = joint, CF stations, radar
  "installations": [{"id": "cold-lake-air-weapons-range-rcaf", "name": "Cold Lake Air Weapons Range",
                     "component": "air_force", "joint": false,
                     "name_dfrp": "…",                  // optional: the DFRP name when a flagship carries its base name
                     "status": "act|care",              // care = a "Former …" base the department still holds (drawn muted)
                     "tier": "major|base|site",         // rules.tier: by DFRP land area and service, never headcount
                     "curated": false,                  // true: a flagship base made 'major' by the published list
                     "area_km2": 11800.0 | null,        // DFRP land area (parts included); null if not given
                     "parts": ["Military Facility Site (Primrose Lake)"],   // optional: small properties folded in
                     "components": ["air_force", "army"],                   // optional: when the folded parts span services
                     "cells": [..] | null,              // ranges only: the hexes drawn for it
                     "x": …, "y": …, "cell": …, "county": "4718" | null, "cbsa": null,
                     "state": "SK",                     // where the point lies (its division's province, else the hex owner)
                     "state_filed": "SK" | null,        // the province the DFRP files it under
                     "dfrp": "14876"}],                 // DFRP property number
                                                        // sorted major → base → site, then by area
  "ranges": [{"id": "cold-lake-air-weapons-range-rcaf", "name": "Cold Lake Air Weapons Range", "component": "air_force",
              "area_km2": 11800.0, "cells": [..],       // never empty (see rules.ranges)
              "state": "SK", "hex_state": "SK",         // its installation's province; the province holding most hexes
              "installation": "cold-lake-air-weapons-range-rcaf",
              "components": ["air_force", "army"]}],    // optional
  "states": {"ON": {                                     // all 13 provinces and territories
    "personnel": {"active": {"army": null, "navy": null, "air_force": null, "total": 34535},
                  "guard_reserve": {"total": null}, "civilian": {"total": null}, "total": 34535} | null,
    "spending": null,                                    // no open table of defence spending by province
    "census": {"serving": 34535, "veterans": 142360, "population_17": 11465035,
               "serving_share": 0.003, "veteran_share": 0.0124} | null}},
  "national": {"personnel": {…same shape…}, "personnel_scope": "Canada: residents 17 and over currently serving …",
               "spending": {"total": null, "contracts": null, "grants": null, "payroll": null, "pct_gdp": null,
                            "per_resident": null, "scope": "Not published: …"},
               "veterans": 444520, "armed_forces_resident": 97625, "acs_scope": "Canada, 2021 Census …"},
  "cities": {"516": {"tier": "garrison|fortress", "armed_forces": 3895, "share": 0.2996, "naval": false,
                     "installations": ["cfb-petawawa-army"],   // up to 8 ids, largest first
                     "installation_count": 1}}                // only cities that pass the Encampment rule, by share desc
}
```

* **Installations**: DFRP National Defence properties with primary use "Military" and a location (464 today); the Coast
  Guard sites the department took over are filed under other uses and left out. `id` = slug of the name + a service
  suffix (`army`, `rcn`, `rcaf`, `res`, `nres`, `caf`). The service comes from the flagship list, then generic names
  inherit a flagship's service in the same hex, then name keywords (`rules.service`). `joint` is always false.
* **Tiers**: `major` = a Regular Force site (Army, Navy, Air Force or joint) of ≥ 100 km², or one of the curated
  `flagships` (`curated: true`); reserve armouries and naval reserve divisions are never `major` (`base` from 10 km²,
  else `site`); other Regular Force sites are `base` from 1 km², else `site`. Properties under 1 km² sharing a hex and
  service with a larger installation are folded into the nearest one (`parts`), and a few named second sites are folded
  into their base (`rules.tier`).
* **Ranges**: the 30 largest properties of ≥ 200 km² (12 qualify today). The DFRP gives a point, not an outline, so a
  range covers the Canadian land hexes nearest its point, as many as its area fills (at least one): the disk shows size,
  not true shape.
* **Personnel**: 2021 Census residents 17+ currently serving (Regular Force or Primary Reserve together) and veterans,
  by place of residence, **not split by service**: the per-service fields, `guard_reserve` and `civilian` are null,
  and `spending` is null everywhere. Installation headcounts are not published; never invent them.
* **Encampment** (cities): (a) a non-reserve installation of tier `major` or `base` inside the CMA/CA (or on one of its
  hexes), or a range covering one of its hexes, **and** (b) serving residents ≥ 1% of the population 17+, or ≥ 2,000
  **and** ≥ 0.3%: `fortress` at ≥ 3%, else `garrison`. `naval` when the city holds a major Navy installation, or when its
  qualifying Navy installations outweigh its Army and Air Force ones (joint sites not counted), a `major` counting 4
  and a `base` 1.

### wonders.json (eager)

Built by `pipeline/build/wonders.py` from `parks_canada` (attendance, placed with CGNDB), `clss_parks` (national park
outlines), `crc_chairs` (Canada Research Chairs) and `unesco_whc` (World Heritage List). About 25 kB, 58 wonders.

```jsonc
{
  "version": 1,
  "vintage": {"parks": "Parks Canada attendance 2024-25", "boundaries": "CLSS legislative boundaries (NRCan map service)",
              "universities": "Canada Research Chairs 2025 allocations", "landmarks": "UNESCO World Heritage List (data.unesco.org)"},
  "sources": ["parks_canada", "clss_parks", "crc_chairs", "unesco_whc"],
  "rules": [{"id": "national_park", "kind": "natural", "kinds": ["natural", "recreation", "coastal", "monument"],
             "year": "2024-25", "text": "The 15 national parks and national park reserves with the most attendance …"},
            {"id": "park_unit", "kind": "natural", "kinds": […same…], "year": "2024-25", "text": "The 5 most-visited other …"},
            {"id": "research_university", "kind": "university", "year": 2025, "text": "The 20 universities holding the most Canada Research Chairs …"},
            {"id": "landmark", "kind": "landmark", "kinds": ["landmark", "natural"], "curated": true,
             "text": "Every UNESCO World Heritage Site in Canada (18 shown) …"}],
  "national": {"park_visits": 23225829, "park_visits_year": "2024-25", "park_places": 124, "park_places_unreported": 5,
               "r1_universities": null, "research_chairs": 2285, "chair_universities": 82, "world_heritage_sites": 22},
  "wonders": [{"id": "pc-BANF", "name": "Banff National Park", "short": "Banff",
               "kind": "natural|recreation|coastal|monument|university|landmark",   // must be in its rule's `kinds`
               "rule": "national_park", "rank": 1,   // rank within its rule
               "metrics": {…},                       // see below; unknown values are null
               "x": …, "y": …, "cell": …, "cells": [..] | null,   // cells: hexes a park's outline covers (protected land)
               "county": "4815" | null, "cbsa": "…" | null, "state": "AB", "curated": false,
               "listed_as": "…",                     // landmarks only: the name on the UNESCO list
               "state_note": "…"}]                   // optional: transboundary UNESCO sites (point on the Canadian side)
}
```

* **Rules.** `national_park`: the 15 national parks and park reserves with the most Parks Canada attendance in the
  latest fiscal year (parks Parks Canada could not report are left out). `park_unit`: the 5 most-visited other Parks
  Canada places (national historic sites, marine parks), leaving out canals, waterways, trails and Rogers Pass, whose
  counts are mostly people passing through. `research_university`: the 20 universities holding the most Canada Research
  Chairs after the latest reallocation, at most 2 per city (chairs follow federal research funding, standing in for
  research spending). `landmark`: every UNESCO World Heritage Site in Canada that a park rule does not already show,
  except sites with no Canadian land hex within two rings (named in the rule text).
* **`metrics`** by rule. Parks: `{visits, year, area_km2, unit_type}` (`year` is the fiscal year string, `visits` are
  person-visits; `area_km2` from the CLSS outline, or null). Universities: `{chairs, tier1, tier2, nserc, cihr, sshrc,
  special, year}` plus `rd_usd`, `federal_usd`, `enrollment`, `enrollment_year`, `r1`, `med_school`, all null (no open
  per-university figures). Landmarks: `{inscribed, unesco_id, category, area_km2, transboundary}`.
* **`kind`** follows what the place is: national parks → `natural`, national marine parks → `coastal`, national
  historic sites → `monument`, universities → `university`; landmarks are `natural` for Natural and Mixed sites, else
  `landmark`. Readers should key on `rule` (national_park, park_unit), not `kind`, for visits and protected land.
* **Placement.** Parks use their CGNDB point (else the outline's) and their filed province unless the point clearly lies
  in another; `cells` = the land hexes whose centre a CLSS outline covers (parks, and natural landmarks with a known
  outline). A university is shown on its city's banner cell (`cbsa` = that city; the city is this project's assignment
  of the main campus). Landmarks use UNESCO's coordinates.
* `rank` is 1-based within the wonder's rule; landmarks are ranked alphabetically (not by importance). Wonders are in
  rule order: national_park, park_unit, research_university, landmark. Ids: `pc-<CLSS ids or slug>`, `univ-<slug>`,
  `whc-<UNESCO id>`.

### disasters.json (lazy)

Built by `pipeline/build/disasters.py` from `cdd` (`pipeline/sources/cdd.py`, the Canadian Disaster Database 2022
open-data extract, with the annual CPI, table 18-10-0005) and `nbac` (`pipeline/sources/nbac.py`, the National Burned
Area Composite). It keeps the shared layout: `fema` holds CDD event counts, `noaa` the costliest CDD events, `wildfire`
the burned area. About 40 kB.

```jsonc
{
  "version": 1, "sources": ["cdd", "nbac"],
  "vintage": {"cdd": "Canadian Disaster Database, 2022 extract (events to 2022-12-22)",
              "nbac": "NBAC 1972–2025 (release 2026-05-13)", "cpi": "Consumer price index, annual average, 2025"},
  "fema": {
    "window": ["1980-01-01", "2022-12-22"], "as_of": "2022-12-22",   // as_of = the latest event start in the extract
    "rule": "Natural disasters in the Canadian Disaster Database …",   // full text, quote it in the UI
    "types": [{"id": "hurricane", "name": "Hurricanes & tropical storms", "incident_types": ["HU"]},
              {"id": "flood", "incident_types": ["FL", "SS"]}, {"id": "fire", "incident_types": ["WF"]},
              {"id": "severe_storm", "incident_types": ["ST", "TO", "SO"]}, {"id": "winter", "incident_types": ["SW", "CE"]},
              {"id": "other", "incident_types": []}],          // other = every CDD event type not listed above
    "counties": {"columns": ["geoid", "total", "hurricane", "flood", "fire", "severe_storm", "winter", "other", "last_date"],
                 "rows": [["3520", 13, 0, 3, 1, 4, 4, 1, "2020-01-10"]]},   // world.json counties order; 0 = none; last_date null if none
    "cities": {"columns": ["id", "total", "hurricane", "...", "last_date"], "rows": [["535", 20, 0, 4, 1, 8, 6, 1, "2020-11-15"]],
               "rule": "…"},                                   // every cities.json id
    "states": {"ON": {"total": 146, "statewide": 51, "by_type": {"hurricane": 1, "...": 0}}},   // every province an event lists
    "recent_days": 365,
    "recent": [{"disaster": 1588, "type": "winter", "incident_type": "Winter Storm", "title": "Eastern Canada",
                "date": "2022-12-22", "state": "NS", "states": ["NS", "NB", "NL", "PE", "ON", "QC"],
                "counties": [], "statewide": true, "areas": 0}]
                // started within recent_days of as_of, newest first; counties = the divisions it names (CDUIDs),
                // areas = their count; statewide = it names no division
  },
  "noaa": {
    "years": [1990, 2022], "final": false, "unit": "CAD, 2025 dollars (CPI-adjusted)",
    "threshold_cad": 500000000, "cpi_year": 2025, "rule": "…",
    "types": [{"id": "hurricane", "name": "…"}, …],              // the same six types as fema.types
    "states": {"ON": {"count": {"flood": 1, "...": 0}, "cost_cad": {"winter": 8337188336, "...": 0}}},
    "national": {"events": 17, "cost_cad": 31491344331, "deaths": 54,
                 "by_year": [{"year": 1990, "events": 1, "cost_cad": 1218706527}],   // every year in `years`
                 "costliest": [{"id": 277, "name": "Winter Storm, Ontario, Quebec and New Brunswick (January 1998)",
                                "type": "winter", "type_name": "Winter Storm", "begin": "1998-01-04",
                                "states": ["NB", "ON", "QC"], "cost_cad": 8337188336,
                                "cost_cad_nominal": 4635720433, "deaths": 35}]},   // top 10 by CPI-adjusted cost
    "events": [ /* every event at or above the threshold, same shape as costliest, cost order */ ]
  },
  "wildfire": {
    "years": [1972, 2025], "window": [2015, 2025], "unit": "hectares", "rule": "…",
    "agencies": {"PC": "Parks Canada", "DND": "National Defence"},
    "states": {"ON": {"window_ha": 2277177, "by_year": [24218, 2232, …]}},   // provinces plus PC and DND, one value per year
    "national": {"by_year": [{"year": 1972, "burned_ha": 587967}], "window_ha": 43538630,
                 "burned_once_ha": 40659244, "off_division_ha": 285731}
  }
}
```

* **Events** (`fema`): CDD natural disasters (meteorological, hydrological, geological; biological events, technological
  incidents and conflicts excluded) that started on or after 1980-01-01. `fema.rule` states exactly when an event names a
  census division (its CDD polygon covers one of the division's hexes, or its CDD point lies inside the division, with
  the province conditions in the rule; whole-degree points and events listing many provinces count for the provinces
  only). One count per event. The CDD records significant events only, so a count is a record of reported disasters,
  not a measure of risk or damage. `fema.states[abbr]` counts selected events per province (`total`, `by_type`);
  `statewide` = those that name none of its divisions. `fema.cities` follows `fema.cities.rule` (point in the CMA/CA,
  polygon over its centre, or the CDD place text naming a CMA).
* **Costliest** (`noaa`): natural disasters of any year whose CDD total cost, restated with the CPI in dollars of
  `cpi_year`, is at least C$500 million (`threshold_cad`). `cost_cad` is CPI-adjusted, `cost_cad_nominal` as the CDD
  gives it. CDD costs are gathered from many sources without a common standard and are preliminary for recent events.
  A province's figure is the whole cost of each event that touched it: events span provinces, so **never add province
  costs together** into a national figure (use `national`).
* **Wildfire**: NBAC yearly burned area by agency (`states`: provinces and territories plus Parks Canada and National
  Defence lands, which NBAC reports apart) and nationally; `window_ha` sums the yearly values over `window`;
  `burned_once_ha` = area burned at least once in the window from the 250 m most-recent-burn raster (a reburn counts
  once), `off_division_ha` = the part that fell outside every census division. The per-division shares behind the
  `wildfire` lens and counties.json column come from the same raster (`rule`).
* The shared helper `disasters.county_events(cdd, world, bounds)` gives the per-division counts used by the `disasters`
  lens (via the `_hazards` interim), the counties.json column and this file, so the three always agree.

## sources.json

A list of `{id, title, publisher, homepage, license, description, used_for, vintage, files: [{file, url, retrieved, sha256, bytes}]}`,
one per registered source (21 today: `canada_ports`, `cdd`, `clss_parks`, `crc_chairs`, `dnd_property`, `etopo`,
`landcover`, `natural_earth`, `natural_earth_roads`, `nbac`, `nrcan_energy`, `nrcan_mines`, `parks_canada`,
`statcan_airports`, `statcan_boundaries`, `statcan_census`, `statcan_freight`, `statcan_gdp`, `statcan_military`,
`statcan_popest`, `unesco_whc`). Built by `pipeline/build/catalog.py` (runs last). `files` lists only files the latest
`process()` used (`_files`), or every manifest entry if the source didn't say. A file saved by `download_prefix()` has a
`partial` note in the manifest, and its `sha256`/`bytes` describe the saved part.

## Browser module boundaries (static/js)

* `world.js`: `prepareWorld(world, cities, extras) → w` with `w.grid`, `w.raw`, `w.stateColor[]`, `w.cityByCell: Map<cell, city>`;
  `applyLens(w, lens, band = null)` sets `w.colors`/`w.rgb`; exports `WATER = -1`, `FOREIGN = -2`.
* `camera.js`: `Camera` with `fit()`, `toScreen()`, `toWorld()`, `zoomAt()`, `panBy()`, `centerOn()`, `flyTo(x, y, scale, ms)`,
  `step(dt) → bool stillMoving`, `view()`.
* `render/*`: map drawing and banners. `main.js` owns input, state and wiring. `ui/*` owns DOM panels.
* The `state` object (owned by `main.js`, read by `render/*`): `cities`, `lens` (a lenses.json lens or null = terrain),
  `band` (`[t0, t1]` in normalised lens units 0..1, or null: cells outside are dimmed, see `applyLens`), `hoverCell`,
  `selectedCity` (a city object or null), `selectedState` (a state index, abbr, fips or `{index|abbr|fips}`, or null;
  resolved with `world.js` `stateIndex(w, ref)`), `showResources`.
* `render/snapshot.js`: `renderToCanvas(target, cam, w, state, nation, opts) → {cam, hits}` draws a full frame off-screen
  (share images, OG cards) without touching the on-screen cache. `target` is a canvas, OffscreenCanvas or 2D context;
  `opts`: `banners = true`, `overlay = true`, `dpr = 1`, `fit = "contain"|"cover"|"same"`, or an explicit `scale`, `x`, `y`.

## Browser extension API (window.__app; main.js "extension API", app/api.js)

Extensions live in `static/js/ext/<name>/index.js` and export `install(app)`; `ext/index.js` loads `cityView`, `advisors` and
`layers` (roads, rail, forts, ports, airports, wonders and trade routes). The API:

**Data.**
* `app.data.<name>`: the core files (`world`, `cities`, `states`, `nation`, `lenses`, `resources`, `sources`) are loaded
  before anything runs. Optional files: `undefined` until loaded, `null` when missing (404) or invalid.
* `app.loadData(name) → Promise<data | null>`: loads `data/<name>.json` once (cached promise; later calls return the same
  promise) and sets `app.data[name]`. Emits `"data"` `{name, data}` when it arrives. `infrastructure`, `military`,
  `wonders`, `trade` are requested automatically right after the first frame; `citizens`, `districts`, `disasters` (and
  `counties`) only when something calls `loadData`. `app.loadCounties()` = `app.loadData("counties")`.

**Static map layers** (art that belongs in the cached map, drawn once per cache render):

```js
const off = app.registerStaticLayer({
  id: "roads",                 // unique; registering the same id again replaces the layer
  z: 55,                       // where it draws among the built-in steps (app.layerZ / render/map.js Z)
  draw(ctx, vp, w, o) {},      // required. ctx starts in world km (saved/restored around the call)
  visible() { return on; },    // optional; false = not drawn, not hit-tested (part of the cache key)
  sig() { return "v1"; },      // optional; any string that changes when the art must re-render (cache key)
  minRpx: 6, maxRpx: Infinity, // optional zoom range in hex radius css px (drawn when minRpx <= Rpx < maxRpx)
  hit(xKm, yKm, Rpx) { return item | null; },   // optional hover / click test, pointer in world km
  tooltip(item) { return "<b>html</b>" | {text: "plain"} | null; },  // optional; a string is HTML: escape data yourself
  click(item, ev) { return true; },             // optional; true consumes the click (see below)
  warm(ctx, vp, w, o) {},      // optional; paint sprites for vp's zoom in idle time (stamps may land anywhere)
  snapshot: true,              // default true: drawn into share images too
});
off();   // or app.unregisterStaticLayer("roads" | layer)
```

* `o` = `{Rpx, s, dpr, lod, lens, selectedCity, showResources, snapshot, app, cells, range: {r0, r1, c0, c1},
  world(), screen(), toScreen(x, y) → [css px]}`. `cells` are the visible cell indices; `o.screen()` switches ctx to
  screen css px of the cache canvas (use `o.toScreen`), `o.world()` back. Use sprites (`render/art/sprites.js`
  getSprite/drawSprite) for anything richer than a few paths.
* Built-in z steps: `WATER 10`, `LAND 20` (land tiles), `GRID 30`, `GLYPHS 40` (terrain), `RIVERS_BORDERS 50`, `CITIES 60`
  (city tiles), `FOG 70` (edge mist), `RESOURCES 80` (screen-space icons), `LABELS 90` (province names). A layer with z
  between two steps draws after the lower one; equal to a step = right after it. Suggested slots: 45 terrain
  improvements, **55 roads and rail**, 58 restricted ground / protected land hatching, **65 sites** (ports, airports,
  forts, wonders, plaques), **85 trade routes** (above resources, under province names).
* The cache key includes every layer's id, `visible()` and `sig()`, so toggling or restyling re-renders the cache and
  nothing else does. Errors in `draw`/`hit`/`sig`/... are logged once per layer and the layer is skipped.
* **Performance**: nothing may animate continuously (an idle map draws no frames); keep each layer under ~3 ms per cache
  render at typical zooms (time it with `drawStatic(..., {layers: app.staticLayers(), timings: T})`: it reports
  `layer:<id>`); precompute geometry once (not per draw); cull to `vp`.
* `app.staticLayers()` lists the registered layers; `app.hitLayer(mx, my)` (screen css px) → `{layer: id, item} | null`.
* `app.bannerHits()` → the city banners the last frame drew, `[{x, y, w, h (screen css px), city}]`: a screen overlay
  at z ≥ 100 (drawn after the banners) can keep its labels off them (the Places extension does).
* `app.search.addEntries([{name, full?, sub, pop, kind?, pick()}])` adds results to the top-bar search; choosing one
  calls its `pick()` (the Places extension adds the towns and villages).

**Hover and click.** The hover tooltip asks the layers (highest z first, only those drawn at the current zoom) after the
city banners: the first non-null `hit()` wins and its `tooltip(item)` is shown (the cell tooltip otherwise). The
`"hover"` event payload is `{cell, city, resource, x, y, layer, item}` (`layer` = id or null). A click builds
`ev = {cell, city, resource, state, x, y, pointerType, layer, item}`; outside a mode the layer's `click(item, ev)` goes
first (true consumes it), then the `"mapclick"` handlers, then the default (select city/province). While a mode is active
(City View, advisors) the `"mapclick"` handlers go first and the layer's `click` only after them.

**Map toggles.** `app.ui.addMapToggle({id, label, icon, get() → bool, set(on), title?, default?}) → remove()`: a switch
in the "Map" menu next to the Resources toggle in the lens dock (one button + a small menu, so it fits phones). `set` is
yours (flip the state your layer's `visible()` reads); main redraws. The hash key `layers` lists the switches that are on
(`#layers=roads,rail,military`, `layers=none`) and is written only while some switch differs from its default; switches
added after load are set from it, and ids whose extension has not loaded yet stay in the URL. `app.ui.mapToggles()` →
`[{id, label, on}]`. `app.ui.setMapToggle(id, on) → bool` switches one from code exactly as the menu would (redraw,
hash), e.g. an advisor's "show roads, rail and forts" button; false if no toggle has that id (yet).

**URL.** Core keys: `lens`, `city` (CMA/CA id), `state`, `at`, plus extension keys (`advisor`, `layers`, ...).
* `#state=` accepts a 2-digit province code (`35`), a postal code (`ON`, `on`) or a province name (`Ontario`); a link
  keeps the form it was opened with.
* `at=x,y,z`: `x`, `y` = the map-km point at the centre of the screen (rounded), and `z` = **log2(camera scale ÷
  home-fit scale)**, the zoom relative to the "whole country fits" view: `0` = home framing, `1` = twice as close,
  negative = zoomed out past it. It is relative so a link frames the same area on any screen size; it is *not* the
  absolute scale (css px per km) that `app.flyTo(x, y, scale)` and `camera.scale` use. Convert with
  `scale = fitScale × 2^z`. `at` is written only once the user (or an extension) has moved the camera.
* When the hash is written: during a fly-to the link names the **destination** right away (within one 350 ms debounce
  of the flight starting); after a pan or wheel zoom it catches up 350 ms after the camera settles; `app.setMode`
  writes it on the next task. Lens, selection and mode changes push a history entry (Back undoes them); camera moves
  replace the current one. `app.hash.flush()` writes immediately (Share calls it before copying).

**Optional state and debug handles** (not data contracts; don't rely on them from other extensions without asking):
* `state.cityBadges`: an optional `Map<city id, {label, color: "#rrggbb"}>` that `render/banners.js` reads to draw a
  city-type tab on banners that show their yield row. Filled by `ext/cityView` from districts.json; absent = no tabs.
* `app.cityView.model`: read-only getter on the City View's current model (debugging).
* `app.mapArt = {model, on, layers}`: added by `ext/layers` for debugging. `model` holds `installations`, `ports`,
  `airports`, `wonders`, each item `{data (the json row), cell, x, y}`. The layers' hit items have the shape
  `{kind: "fort"|"range"|"port"|"airport"|"wonder"|"route", data}` (route items: `data.route` with `a`/`b`); the
  advisors rely on that shape for map-to-dashboard links, so keep it.

**Who reads which fields.** The advisors read every counties.json column after `cell`, military.json `states`, districts.json
`cities` and `counties`, and citizens.json `cities`; the City View reads citizens.json, districts.json, military.json
`cities`, trade.json zones and infrastructure.json `cbsa`. Update `static/js/ext/advisors` and `static/js/ext/cityView`
when renaming a field in those files.

**Lenses.** Legend ticks print numbers only (plus short units: %, $, min, /km²); a longer `unit` is printed once under
the ticks, so keep `unit` a plain phrase ("share of residents who report a religion"), not part of the number.
`lens.note` is shown in the legend; `format: "category"` lenses get a swatch legend (see lenses.json).
