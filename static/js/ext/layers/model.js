// The map-art model: turns the optional map-layer files (infrastructure, military, wonders, trade) into what the layers
// draw, once per data arrival, and decides where each site stands inside its hex so sites never sit on a city tile
// or on each other.
//
//   createModel(w) → model; model.setData(name, data) (re-runs the placement); model.version (bumps on change)
//   model fields: net, ports, airports, installations, ranges (cell sets), parks (cell sets), wonders, routes, data
//   each site item: {kind, data, cell, x, y (km, where it is drawn), size(Rpx) → css px, minRpx, prio}
//   visibleSites(model, layerId, Rpx) → items drawn at this zoom (decluttered, cached per zoom bucket)
//   wonderMotif(wonder) → the sprite motif for a wonders.json row (WONDER_MOTIF_BY_ID, else a generic one by kind)
//
// Sites whose true hex is a city tile (or a big metro's spill tile, or the hexes its banner covers) are drawn on the
// nearest free hex one ring out, leaning toward their true point; item.cell stays the true hex and item.drawCell is
// where the glyph stands (item.nudged = true). Tooltips always describe the true site.
import { prepareNetwork, prepareRoutes, portTier, airportTier } from "../../render/art/improvements.js";
import { prepareMigration } from "./migration.js";
import { prepareEnergy } from "./energy.js";
import { prepareIndigenous } from "./indigenous.js";
import { prepareCellSet, fortKind, isAirfieldName } from "../../render/art/sites.js";
import { setTileAirport } from "../../render/art/city.js";

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/**
 * What each wonder looks like, by wonders.json id: the motif names a sprite in render/art/sites.js WONDER_MOTIFS.
 * Picked by hand from what the site is (a peak, a forest, a coast, an old quarter, …); ids not listed get a generic motif for
 * their kind (see sites.js drawWonder).
 */
export const WONDER_MOTIF_BY_ID = {
  // national parks
  "pc-BANF": "peak", "pc-JASP": "peak", "pc-YOHO": "peak", "pc-WATE": "peak", "pc-REVE-GLAC": "forest",
  "pc-KOOT": "geyser", "pc-ELKI": "forest", "pc-RIDM": "forest", "pc-PALB": "forest",
  "pc-PRIM": "coast", "pc-PEIS": "coast", "pc-PELE": "coast", "pc-bruce-peninsula": "coast", "pc-FUND": "coast", "pc-CBHI": "coast",
  // national historic sites and marine parks
  "pc-fortifications-of-quebec": "quarter", "pc-halifax-citadel": "brickhall", "pc-cave-and-basin": "geyser",
  "pc-SAGU": "coast", "pc-fathom-five": "coast",
  // UNESCO World Heritage Sites
  "whc-1686": "coast", "whc-71": "canyon", "whc-419": "peak", "whc-158": "mound", "whc-1285": "coast", "whc-72": "peak",
  "whc-1404": "mission", "whc-4": "mound", "whc-686": "coast", "whc-1497": "coast", "whc-24": "canyon", "whc-741": "quarter",
  "whc-1415": "forest", "whc-1412": "coast", "whc-1221": "dam", "whc-1564": "quarter", "whc-256": "forest", "whc-1597": "carved",
};
const UNI_MOTIFS = ["hall", "redhall", "spire"];

export function wonderMotif(x) {
  const m = WONDER_MOTIF_BY_ID[x?.id];
  if (m) return m;
  if (x?.kind === "university") return UNI_MOTIFS[hashStr(x.id) % 3];
  return null; // drawWonder falls back to a generic motif by kind and variant
}

// Zoom rules (hex radius in css px) and sizes (css px), per site kind. Exported for the gallery and the docs.
export const SITE_RULES = {
  port: {
    minRpx: (p) => (p.authority || p.rank <= 12 ? 10 : p.rank <= 35 ? 22 : 40),
    size: (tier, Rpx) => clamp(Rpx * [1.0, 0.86, 0.72][tier], 13, [66, 58, 50][tier]),
  },
  airport: {
    minRpx: (tier) => [10, 15, 22, 36, 36][tier],
    size: (tier, Rpx) => clamp(Rpx * [1.0, 0.86, 0.72, 0.62, 0.62][tier], 12, [62, 54, 46, 40, 40][tier]),
  },
  fort: {
    minRpx: (f) => (f.tier === "major" ? 8 : f.tier === "base" ? 22 : 40),
    size: (tier, Rpx) => clamp(Rpx * (tier === "major" ? 1.0 : tier === "base" ? 0.8 : 0.62), 12, tier === "major" ? 66 : 52),
  },
  wonder: {
    minRpx: () => 2.4,
    size: (rank, Rpx) => clamp(Rpx * 1.3, rank <= 5 ? 15 : 13, 88),
  },
};

export function createModel(w) {
  const m = {
    w, version: 0, data: {},
    net: null, ports: [], airports: [], installations: [], ranges: [], parks: [], wonders: [], routes: [], migration: [], energy: null, indigenous: null,
    rangeById: new Map(),
    _vis: new Map(),
  };
  m.setData = (name, data) => {
    m.data[name] = data || null;
    if (name === "roads" || name === "infrastructure") {
      // roads.json (the real NRN lines, loaded after the first frame) replaces the hex-link roads of
      // infrastructure.json as soon as both are here
      const infra = m.data.infrastructure, roads = m.data.roads;
      m.net = infra ? prepareNetwork(w, roads ? { ...infra, road_lines: roads.road_lines, ferry_lines: roads.ferry_lines, rail_lines: roads.rail_lines } : infra) : null;
    }
    if (name === "infrastructure") {
      m.ports = (data?.ports || []).filter(okCell(w)).map((p) => ({
        kind: "port", data: p, cell: p.cell, tier: portTier(p), prio: 300 + (p.rank || 999),
        minRpx: SITE_RULES.port.minRpx(p), pref: waterAngle(w, p),
      }));
      m.airports = (data?.airports || []).filter(okCell(w)).map((a, k) => {
        const tier = airportTier(a);
        return { kind: "airport", data: a, cell: a.cell, tier, prio: 400 + tier * 1000 + k, minRpx: SITE_RULES.airport.minRpx(tier), pref: towards(w, a, 30) };
      });
    } else if (name === "military") {
      m.installations = (data?.installations || []).filter(okCell(w)).map((f, k) => ({
        kind: "fort", data: f, cell: f.cell, tier: f.tier, fort: fortKind(f.component), prio: 200 + k,
        minRpx: SITE_RULES.fort.minRpx(f), pref: 150, muted: f.status && f.status !== "act", coastal: nearWater(w, f.cell), airfield: isAirfieldName(f.name),
      }));
      m.ranges = (data?.ranges || []).filter((r) => Array.isArray(r.cells) && r.cells.length).map((r) => ({ range: r, ...prepareCellSet(w, r.cells) }));
      m.rangeById = new Map(m.ranges.map((r) => [r.range.id, r]));
    } else if (name === "wonders") {
      m.wonders = (data?.wonders || []).filter(okCell(w)).map((x, k) => ({
        kind: "wonder", data: x, cell: x.cell, wkind: x.kind, prio: (x.rank || 99) * 4 + k * 0.01, minRpx: SITE_RULES.wonder.minRpx(),
        pref: 90, variant: hashStr(x.id) % 3, motif: wonderMotif(x),
      }));
      m.parks = (data?.wonders || []).filter((x) => x.kind === "natural" && Array.isArray(x.cells) && x.cells.length > 1)
        .map((x) => ({ wonder: x, ...prepareCellSet(w, x.cells) }));
    } else if (name === "trade") {
      m.routes = data ? prepareRoutes(w, data) : [];
    } else if (name === "indigenous") {
      m.indigenous = prepareIndigenous(w, data);
    } else if (name === "energy_lines") {
      m.energy = prepareEnergy(data);
    } else if (name === "migration") {
      m.migration = data ? prepareMigration(w, data, [...w.cityByCell.values()]) : [];
    }
    place(m);
    m._vis.clear();
    m.version++;
  };
  return m;
}

const okCell = (w) => (x) => x && Number.isInteger(x.cell) && x.cell >= 0 && x.cell < w.grid.size;

function hashStr(s) {
  let h = 2166136261;
  for (const ch of String(s)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

// Preferred direction (deg, y down) toward the site's true position, or `def` when it sits at the centre.
function towards(w, it, def) {
  const { grid } = w;
  if (!Number.isFinite(it.x) || !Number.isFinite(it.y)) return def;
  const dx = it.x - grid.cx(it.cell), dy = it.y - grid.cy(it.cell);
  if (Math.hypot(dx, dy) < 0.2 * grid.R) return def;
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

// A port leans toward open water: its true point if it is off the centre, else the first water neighbour.
function waterAngle(w, p) {
  const a = towards(w, p, null);
  if (a != null) return a;
  for (let d = 0; d < 6; d++) {
    const j = w.grid.neighbour(p.cell, d);
    if (j >= 0 && w.water?.[j]) return d * 60;
  }
  return 90;
}

function nearWater(w, cell) {
  if (w.water?.[cell]) return true;
  for (let d = 0; d < 6; d++) {
    const j = w.grid.neighbour(cell, d);
    if (j >= 0 && w.water?.[j]) return true;
  }
  return false;
}

/**
 * Where each site is drawn: at its real point (x, y), or for a site on a small island that the map draws enlarged in
 * the water, at the same point of the drawn island (ix, iy). Sites on a city tile stand over the tile at their real
 * point too (the city's busiest airport is built into the tile as its runway, see layers.js). Sites whose glyphs would
 * cover each other even at the closest zoom (an armoury and a recruiting office in one building) are spread apart just
 * enough, so every site is drawn at some zoom and none is more than a few km off.
 */
const SPREAD_RPX = 40000; // the closest zoom (camera maxScale 1600 css px/km × R 25 km)
function place(m) {
  const { grid } = m.w;
  const all = [...m.wonders, ...m.installations, ...m.ports, ...m.airports].sort((a, b) => a.prio - b.prio);
  const claimed = new Set(); // city ids whose tile already shows an airport
  for (const it of all) {
    // The map draws the real coastline and islands now, so a site on a small island (Billy Bishop on the Toronto
    // Islands) stands at its real point too, not on the old enlarged island in the water (ix, iy).
    const isl = false;
    it.drawCell = isl && it.data.icell >= 0 ? it.data.icell : it.cell;
    it.nudged = false;
    it.slot = -1;
    it.x = isl ? it.data.ix : Number.isFinite(it.data.x) ? it.data.x : grid.cx(it.cell);
    it.y = isl ? it.data.iy : Number.isFinite(it.data.y) ? it.data.y : grid.cy(it.cell);
    it.x0 = it.x; it.y0 = it.y;
    const city = isl ? null : m.w.cityByCell.get(it.drawCell);
    it.k = city ? (it.kind === "airport" ? 0.95 : 0.72) : 1;
    it.onTile = null;
    if (it.kind === "airport" && city && !claimed.has(city.id) && !m.w.realCityIds) {
      // the city's busiest airport (sites go in priority order) is built into the tile: a runway facing it
      claimed.add(city.id);
      const toward = Math.hypot(it.x - grid.cx(it.drawCell), it.y - grid.cy(it.drawCell)) > 1
        ? Math.atan2(it.y - grid.cy(it.drawCell), it.x - grid.cx(it.drawCell)) : 0.5;
      it.onTile = city;
      setTileAirport(city.id, { toward, tier: it.tier, id: it.data.id });
    }
  }
  // Spread per layer (each layer declutters on its own, see visibleSites): at the closest zoom no two glyphs may
  // overlap enough for visibleSites to drop one. Greedy in priority order; a site that collides moves to the nearest
  // free point on rings around its real point.
  const s = SPREAD_RPX / grid.R;
  for (const group of [[...m.ports, ...m.airports], m.installations, m.wonders]) {
    const kept = [];
    for (const it of [...group].sort((a, b) => a.prio - b.prio)) {
      const r = siteSize(it, SPREAD_RPX) / 2 / s; // km
      const clear = (x, y) => kept.every(([kx, ky, kr]) => (kx - x) ** 2 + (ky - y) ** 2 >= ((kr + r) * 0.66) ** 2);
      if (!clear(it.x, it.y)) {
        let done = false;
        for (let step = 1; step <= 80 && !done; step++) {
          const d = step * r * 0.35, n = Math.max(8, Math.round(step * 6));
          for (let a = 0; a < n; a++) {
            const ang = (a / n) * Math.PI * 2 + step * 0.37;
            const x = it.x0 + Math.cos(ang) * d, y = it.y0 + Math.sin(ang) * d;
            if (clear(x, y)) { it.x = x; it.y = y; done = true; break; }
          }
        }
      }
      kept.push([it.x, it.y, r]);
    }
  }
}

/** Glyph size (css px) of a site at a zoom. */
export function siteSize(it, Rpx) {
  const k = Rpx >= 16 ? it.k ?? 1 : 1; // zoomed out only one site per hex shows anyway
  if (it.kind === "port") return k * SITE_RULES.port.size(it.tier, Rpx);
  if (it.kind === "airport") return k * SITE_RULES.airport.size(it.tier, Rpx);
  if (it.kind === "fort") return k * SITE_RULES.fort.size(it.tier, Rpx);
  return k * SITE_RULES.wonder.size(it.data.rank || 99, Rpx);
}

/**
 * The items of a layer drawn at this zoom: passing their zoom rule, then decluttered greedily by priority (a site is
 * skipped when it would cover more than ~40% of one already kept). Depends only on the zoom (not the viewport), so
 * hit tests agree with what was drawn; cached per 0.25 px bucket.
 */
export function visibleSites(m, layerId, items, Rpx) {
  const b = Math.round(Rpx * 4) / 4;
  const key = `${layerId}|${b}`;
  let out = m._vis.get(key);
  if (out) return out;
  const s = b / m.w.grid.R; // css px per km
  const cand = items.filter((it) => b >= it.minRpx).sort((p, q) => p.prio - q.prio);
  out = [];
  const kept = [];
  for (const it of cand) {
    const r = siteSize(it, b) / 2;
    const x = it.x * s, y = it.y * s;
    let ok = true;
    for (const [kx, ky, kr] of kept) {
      if ((kx - x) ** 2 + (ky - y) ** 2 < ((kr + r) * 0.62) ** 2) { ok = false; break; }
    }
    if (!ok) continue;
    kept.push([x, y, r]);
    out.push(it);
  }
  if (m._vis.size > 400) m._vis.clear();
  m._vis.set(key, out);
  return out;
}

/** The topmost item of `list` under (x, y) km at this zoom, or null. */
export function hitSites(list, x, y, Rpx, grid) {
  const s = Rpx / grid.R;
  for (let k = list.length - 1; k >= 0; k--) {
    const it = list[k];
    const r = (siteSize(it, Rpx) / 2) * 0.85 / s;
    if ((it.x - x) ** 2 + (it.y - y) ** 2 <= r * r) return it;
  }
  return null;
}
