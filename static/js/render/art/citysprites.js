// The city at close zoom as a city-builder scene: painted isometric building sprites (static/img/sprites/city/,
// index.json) on diamond lots of an isometric lattice, blocks of 3 × 3 lots between isometric streets. The lattice
// covers only the city's real built-up area (citytiles.js builtAt) and skips every lot a real highway, railway or
// arterial crosses (clear) or that lies on water (wet); the real roads, drawn by their own layers, run through the gaps.
// The building on each lot is chosen by the real tile type under it (a category with no sprites yet keeps the drawn
// art of citytiles.js). The lot size steps with the zoom so a lot stays LOT_PX css px wide.
//
//   loadCitySprites(asset) → Promise           once
//   spriteMode(s) → bool                        sprites are drawn at this zoom
//   drawIsoStreets(ctx, city, s)                 the streets between the blocks (ground layer, world transform)
//   drawIsoLots(ctx, city, s, clear, wet, builtAt, tileAt) → list of tiles left for the drawn art
import { hash01 } from "../../hex.js";

const LOT_PX = [30, 88]; // a lot's width on screen stays in this range (from far out the buildings are small)
const LOT_STEPS = [0.08, 0.12, 0.16, 0.32, 0.64, 1.28, 2.56]; // km
const MIN_LOT_KM = 0.08;
const CORE_KM = 2.5; // a downtown's tower core: its radius around the downtown tile's centre
const STREET_LOT_KM = 0.16; // at this lot size and smaller, the lots line the real streets
const REAL_LOT_KM = 0.32; // up to this lot size the real streets are drawn (no made-up grid): lots packed between them
const BLOCK = 3; // lots per block side
const STREET = 0.7; // street width in lot widths
// What stands on a lot, by the real tile type under it: weights per sprite category (house, apt, tower, shop,
// industry, civic, park). A category with no sprites falls back to houses.
const MIX = {
  downtown: { tower: 55, shop: 22, apt: 14, civic: 5, park: 4 },
  dense: { apt: 52, shop: 22, house: 12, civic: 6, park: 8 },
  residential: { house: 72, apt: 10, shop: 6, civic: 4, park: 8 },
  suburban: { house: 82, park: 8, shop: 4, civic: 3, apt: 3 },
  industrial: { industry: 76, shop: 10, park: 6, civic: 2, apt: 6 },
  port: { industry: 90, shop: 5, park: 5 },
  airport: { industry: 80, shop: 10, park: 10 },
  open: { park: 82, house: 12, civic: 6 },
};
// The tile type and closeness to the downtown core (0…1) of a lot: around the city's real downtown centre (centre, map
// km) when known, where a dense tile near it counts as downtown and a downtown tile far from it as dense; else around
// the downtown tile's centre.
function typeCore(city, t, x, y, centre) {
  if (!centre) return [t.t, Math.max(0, 1 - Math.hypot(x - t.x, y - t.y) / Math.min(CORE_KM, city.tile_km * 0.75))];
  const core = Math.max(0, 1 - Math.hypot(x - centre[0], y - centre[1]) / CORE_KM);
  if (core > 0 && (t.t === "downtown" || t.t === "dense")) return ["downtown", core];
  return [t.t === "downtown" ? "dense" : t.t, core];
}
function chooseCategory(type, r, core) {
  const mix = { ...(MIX[type] || MIX.residential) };
  // the towers crowd the core of downtown and thin out over CORE_KM; beyond it mid-rises, shops and houses
  if (type === "downtown") {
    mix.tower = (mix.tower || 0) * (0.04 + core * core * 1.8);
    mix.apt = (mix.apt || 0) * (1.6 - core * 0.6);
    mix.house = (mix.house || 0) + 40 * (1 - core) ** 2;
  }
  let tot = 0;
  for (const v of Object.values(mix)) tot += v;
  let x = r * tot;
  for (const [k, v] of Object.entries(mix)) { if ((x -= v) <= 0) return k; }
  return "house";
}

// A picture made smaller ahead of time for the size it is drawn at (device px wide, in steps of 2^(1/4)), halving
// at most at a time for a clean result: thousands of big pictures shrunk on the fly every render were slow to paint
// and shimmered. The picture itself when it is drawn near its own size or larger.
const SHRUNK = new WeakMap(); // img → Map(step → canvas)
const SHRUNK_STEPS = 4;
function shrunk(img, wpx) {
  const nw = img.naturalWidth || img.width;
  if (!nw || wpx >= nw * 0.7) return img;
  const step = Math.max(2, Math.ceil(Math.log2(wpx) * SHRUNK_STEPS));
  let byStep = SHRUNK.get(img);
  if (!byStep) SHRUNK.set(img, (byStep = new Map()));
  let c = byStep.get(step);
  if (c) return c;
  const tw = Math.max(4, Math.ceil(2 ** (step / SHRUNK_STEPS))), th = Math.max(4, Math.round((tw * (img.naturalHeight || img.height)) / nw));
  let src = img, sw = nw, sh = img.naturalHeight || img.height;
  while (sw / 2 > tw) { // halve, then the last step to the size
    const h2 = document.createElement("canvas");
    h2.width = Math.ceil(sw / 2); h2.height = Math.ceil(sh / 2);
    const g = h2.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(src, 0, 0, h2.width, h2.height);
    src = h2; sw = h2.width; sh = h2.height;
  }
  c = document.createElement("canvas");
  c.width = tw; c.height = th;
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(src, 0, 0, tw, th);
  byStep.set(step, c);
  return c;
}

// The waterfront. A lot whose footprint or bank is on the water is left empty (the bank shows); a lot facing the water
// (shore(): the water just off its front-left or front-right edge) is a house with its own dock now and then
// (WATER_HOUSE, its dock painted at its front-left: mirrored for water at the front-right) or a riverside park, and the
// lots a row back lean to parkland too, so a river runs through green banks like a city-builder's, not through yards.
const WATER_HOUSE = "house16";
const RIVER_GREEN = [["green0", 3], ["green7", 3], ["green8", 2.2], ["park0", 1.6], ["green2", 1.4]];
const RIVER_PLAZA = [["park4", 2], ["park0", 1.5], ["green7", 2], ["green8", 1]]; // downtown: plazas and a riverwalk
const inlandPools = new WeakMap();
function inland(pool) { // a pool without the dock house
  let p = inlandPools.get(pool);
  if (!p) inlandPools.set(pool, (p = pool.filter((q) => q.n !== WATER_HOUSE)));
  return p.length ? p : pool;
}
// a small grove or a willow on a bank where a lot is too near the water for a building (a half-size lot that clears
// it), or null
const BANK_TREES = [["green0", 3], ["green8", 1.5], ["green1", 1.2], ["green2", 1]];
function bankTree(shore, x, y, L, r1, r2) {
  if (r1 < 0.3 || shore(x, y, L * 0.5, true) === "wet") return null;
  const sp = byName(pickW(BANK_TREES, r2));
  return sp ? [x, y, sp, 0.5, null, 0] : null;
}
// The waterfront lots (water0-8, their water along the lot's front-left edge like WATER_HOUSE's): 0 wooden house
// with a deck, dock and canoe, 1 brick cottage with a boat dock, 2 riverside path with benches and willows, 3
// boathouse with kayaks and a launch ramp, 4 marina, 5 riverwalk promenade, 6 fishing pier with a gazebo, 7 riverside
// cafe terrace, 8 natural bank with willows and birches. By what the shore is: homes with their docks where people
// live, a riverwalk, cafe and marina downtown.
const FRONT_HOME = [["water0", 3], ["water1", 3], [WATER_HOUSE, 2.5], ["water3", 1], ["water6", 0.8], ["water2", 1.2], ["water8", 1]];
const FRONT_DOWNTOWN = [["water5", 3], ["water7", 2], ["water4", 1.6], ["water2", 1.2]];
const FRONT_OTHER = [["water4", 1.5], ["water3", 1.5], ["water2", 2], ["water8", 1.5], ["water6", 1]];
const FRONT_PARK = [["water2", 3], ["water8", 3], ["water6", 1.2]];
// [sprite, mirrored] for a lot by the water, or null for an ordinary building
function riverPick(side, type, r1, r2) {
  const facing = side === "LL" || side === "LR";
  if (facing) {
    const list = type === "residential" || type === "suburban" ? FRONT_HOME
      : type === "downtown" || type === "dense" ? FRONT_DOWNTOWN : FRONT_OTHER;
    const sp = byName(pickW(list, r2)) || byName(WATER_HOUSE);
    if (sp) return [sp, side === "LR"];
  }
  if (!facing && r1 > 0.55) return null; // a row back: an ordinary building about half the time
  const list = type === "downtown" || type === "dense" ? RIVER_PLAZA : RIVER_GREEN;
  const sp = byName(pickW(list, r2)) || byName("green0");
  return sp ? [sp, false] : null;
}

let sprites = null; // prefix → [{img, w, h}]
export function loadCitySprites(asset) {
  if (sprites) return Promise.resolve(sprites);
  return fetch(asset("img/sprites/city/index.json")).then((r) => r.json()).then((d) => {
    const out = {};
    const loads = Object.entries(d.sprites).map(([name, [w, h]]) => new Promise((res) => {
      const img = new Image();
      img.onload = () => (img.decode ? img.decode().catch(() => {}) : Promise.resolve()).then(() => { (out[name.replace(/\d+$/, "")] ||= []).push({ img, w, h, n: name }); res(); });
      img.onerror = () => res();
      img.src = asset(`img/sprites/city/${name}.webp`);
    }));
    // each pool in name order, not in the order the pictures happened to arrive: a lot picks its picture by index
    const num = (n) => Number(n.match(/\d+$/)?.[0] ?? 0);
    return Promise.all(loads).then(() => {
      for (const pool of Object.values(out)) pool.sort((p, q) => num(p.n) - num(q.n));
      return (sprites = out);
    });
  });
}
export const spritesReady = () => !!sprites;
/** A sprite by its name ("famous3"), or null. */
export const spriteByName = (n) => byName(n);
const byName = (n) => { const pre = n.replace(/\d+$/, ""); return sprites?.[pre]?.find((p) => p.n === n) || null; };
const pickBy = (pool, id) => {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return pool[h % pool.length];
};
/** A painted campus for a university (by its id), or null when the campus art is not loaded. */
export function campusSprite(id) {
  const pool = sprites?.campus;
  if (!pool?.length) return null;
  // a few campuses picked for the look of the real one (campus0 gothic quad, 1 domed sandstone, 2 brick clock tower,
  // 3 modern glass, 4 gothic library, 5 stadium, 6 concrete tower, 7 domed rotunda, 8 brick halls); else by the id
  const FIT = {
    "univ-university-of-toronto": 7, // Convocation Hall's rotunda
    "univ-the-university-of-british-columbia": 3, // glass and concrete
    "univ-mcgill-university": 1, // grey limestone, the Arts Building's cupola
    "univ-university-of-alberta": 8, // red-brick halls round the quad
    "univ-universite-de-montreal": 6, // the Roger-Gaudry tower
    "univ-university-of-calgary": 3,
    "univ-university-of-ottawa": 1, // Tabaret Hall's dome
    "univ-mcmaster-university": 4, // collegiate gothic University Hall
    "univ-universite-laval": 6, // concrete pavilions
    "univ-western-university": 0, // University College's gothic tower
    "univ-university-of-waterloo": 3,
    "univ-university-of-manitoba": 5, // the stadium on campus
    "univ-dalhousie-university": 2, // the Henry Hicks building's tower
    "univ-queen-s-university": 2, // Grant Hall's clock tower
    "univ-simon-fraser-university": 6, // concrete on Burnaby Mountain
    "univ-universite-de-sherbrooke": 3,
    "univ-university-of-saskatchewan": 4, // collegiate gothic greystone
    "univ-york-university": 3,
    "univ-university-of-victoria": 8,
    "univ-university-of-guelph": 0, // stone Johnston Hall
  };

  return (FIT[id] !== undefined && byName(`campus${FIT[id]}`)) || pickBy(pool, id);
}
// site0 star citadel, 1 walled old town with a chateau hotel, 2 colourful heritage waterfront, 3 brick armoury,
// 4 naval dockyard, 5 air base hangars, 6 army barracks, 7 blockhouse fort, 8 classical museum
const SITE_FIT = { "pc-halifax-citadel": 0, "pc-fortifications-of-quebec": 1, "whc-741": 2 };
// port0 container terminal, 1 grain terminal, 2 bulk ore and coal, 3 car ferry, 4 fishing harbour, 5 oil terminal,
// 6 cruise terminal, 7 lake freighter warehouses, 8 shipyard
const PORT_FIT = [
  [/vancouver|montr|halifax|prince rupert|saint john/i, 0], [/thunder bay|churchill/i, 1], [/sept-îles|port-cartier|baie-comeau/i, 2],
  [/port hawkesbury|come by chance/i, 5], [/victoria|nanaimo/i, 6], [/charlottetown|powell river|campbell river/i, 3],
  [/hamilton|windsor|owen sound|oshawa|toronto/i, 7], [/trois-rivi|québec|quebec|bathurst/i, 8],
];
/**
 * The painted picture for a site standing in a city at the city zooms, or null (it keeps its badge):
 * kind "wonder" (a heritage site; universities: campusSprite), "fort" (a military site) or "port"; d its data;
 * coastal: the site is on the sea or a big lake (a naval reserve inland drills in an armoury, not at a dockyard).
 */
export function siteSprite(kind, d, coastal = true) {
  if (!sprites) return null;
  if (kind === "wonder") {
    if (d.kind === "university") return campusSprite(d.id);
    if (d.kind === "natural" || d.kind === "coastal") return null;
    if (SITE_FIT[d.id] !== undefined) return byName(`site${SITE_FIT[d.id]}`);
    return byName(d.kind === "monument" ? "site7" : "site8");
  }
  if (kind === "fort") {
    const n = d.name || "";
    const k = /HMCS|naval|dock|esquimalt|CFB Halifax/i.test(n) ? (coastal ? 4 : 3)
      : /CFB (winnipeg|shearwater|comox|greenwood|trenton|bagotville|cold lake|moose jaw)|air|hangar|hanger/i.test(n) ? 5
        : /armou?ry|drill hall/i.test(n) ? 3
          : /museum|college|staff|militaire/i.test(n) ? 8
            : 6;
    return byName(`site${k}`);
  }
  if (kind === "port") {
    const n = d.name || "";
    for (const [re, k] of PORT_FIT) if (re.test(n)) return byName(`port${k}`);
    return byName(d.type === "great_lakes" || d.type === "inland" ? "port7" : "port4");
  }
  return null;
}
/** Does this tile type have building sprites (so the drawn art of citytiles.js is not needed)? */
export const hasSprites = () => !!sprites?.house?.length;

/** The lot size (km) for this zoom (css px per km), or 0 when the lots would be too small to show. */
export function lotKm(s) {
  // the smallest lot that is at least LOT_PX[0] wide, but never under MIN_LOT_KM: zoomed in past that, the lots (and
  // their buildings) simply grow on screen
  for (const L of LOT_STEPS) if (L >= MIN_LOT_KM && L * s >= LOT_PX[0]) return L * s <= LOT_PX[1] * 1.0001 || L === MIN_LOT_KM ? L : L;
  return 0;
}
export const spriteMode = (s) => !!sprites && lotKm(s) > 0;
/** Is the zoom within SOON_ZOOM of the painted city? (its pictures, ~4 MB, are fetched only then) */
const SOON_ZOOM = 3;
export const spriteZoomSoon = (s) => lotKm(s * SOON_ZOOM) > 0;

// lattice: iso coordinates (u, v) in lot widths → world km. A lot diamond is L wide, L / 2 tall.
const pitch = 1; // lot to lot
const blockSpan = BLOCK + STREET;
const isoToWorld = (o, L, u, v) => [o[0] + ((u - v) * L) / 2, o[1] + ((u + v) * L) / 4];
const worldToIso = (o, L, x, y) => {
  const a = (x - o[0]) / (L / 2), b = (y - o[1]) / (L / 4);
  return [(a + b) / 2, (b - a) / 2];
};
// a lot's position: block index and slot within the block → lattice coordinate of its centre
// dense: the lots one after the other (the real streets are drawn instead of the made-up ones)
const slot = (k, dense) => (dense ? k + 0.5 : Math.floor(k / BLOCK) * blockSpan + (k % BLOCK) + 0.5);
/** Do the lots of this zoom stand between the real streets (when the city has them)? */
export const streetZoom = (s) => { const L = lotKm(s); return L > 0 && L <= STREET_LOT_KM; };
/** Are the real streets drawn at this zoom (when the city has them)? */
export const realStreetZoom = (s) => { const L = lotKm(s); return L > 0 && L <= REAL_LOT_KM; };

function range(city, o, L, dense = false) {
  const span = dense ? 1 : blockSpan, per = dense ? 1 : BLOCK;
  const T = city.tile_km;
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (const t of city.tiles) for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const [u, v] = worldToIso(o, L, t.x + (dx * T) / 2, t.y + (dy * T) / 2);
    u0 = Math.min(u0, u); v0 = Math.min(v0, v); u1 = Math.max(u1, u); v1 = Math.max(v1, v);
  }
  const kOf = (u) => Math.floor(u / span) * per;
  return [kOf(u0) - per, kOf(u1) + 2 * per, kOf(v0) - per, kOf(v1) + 2 * per];
}
const origin = (city) => [Math.round(city.tiles[0].x), Math.round(city.tiles[0].y)];
const bounds = new WeakMap();
function cityBounds(city) {
  let b = bounds.get(city);
  if (!b) {
    const h = city.tile_km / 2;
    b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const t of city.tiles) { b[0] = Math.min(b[0], t.x - h); b[1] = Math.min(b[1], t.y - h); b[2] = Math.max(b[2], t.x + h); b[3] = Math.max(b[3], t.y + h); }
    bounds.set(city, b);
  }
  return b;
}

/** The isometric streets between the blocks, clipped by the caller to the city's ground. */
export function drawIsoStreets(ctx, city, s, inView) {
  const L = lotKm(s);
  if (!L) return;
  const o = origin(city);
  const [k0, k1, l0, l1] = range(city, o, L);
  const w = STREET;
  ctx.save();
  // streets along u (between rows of blocks in v) and along v
  const strip = (a0, a1, b) => {
    // a strip of lattice b (centre) from a0 to a1 along the other axis, width w; along = "u" or "v"
    return [a0, a1, b];
  };
  void strip;
  const road = "rgb(118,120,124)", kerb = "rgb(222,218,206)";
  const strips = [];
  for (const pass of [0, 1]) {
    ctx.fillStyle = pass ? road : kerb;
    const grow = pass ? -0.1 : 0;
    for (let kb = Math.floor(k0 / BLOCK); kb <= Math.ceil(k1 / BLOCK); kb++) {
      const c = kb * blockSpan - STREET / 2; // the street centre in u
      const uA = c - w / 2 - grow, uB = c + w / 2 + grow;
      const vA = l0 * 1 - 2, vB = l1 * 1 + 2;
      const p = [isoToWorld(o, L, uA, vA), isoToWorld(o, L, uB, vA), isoToWorld(o, L, uB, vB), isoToWorld(o, L, uA, vB)];
      if (inView && !inView(p)) continue;
      ctx.beginPath(); p.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.fill();
      if (pass) strips.push([isoToWorld(o, L, c, vA), isoToWorld(o, L, c, vB)]);
    }
    for (let lb = Math.floor(l0 / BLOCK); lb <= Math.ceil(l1 / BLOCK); lb++) {
      const c = lb * blockSpan - STREET / 2;
      const vA = c - w / 2 - grow, vB = c + w / 2 + grow;
      const uA = k0 - 2, uB = k1 + 2;
      const p = [isoToWorld(o, L, uA, vA), isoToWorld(o, L, uB, vA), isoToWorld(o, L, uB, vB), isoToWorld(o, L, uA, vB)];
      if (inView && !inView(p)) continue;
      ctx.beginPath(); p.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.fill();
      if (pass) strips.push([isoToWorld(o, L, uA - 2, c), isoToWorld(o, L, uB + 2, c)]);
    }
  }
  // the centre line: white dashes
  ctx.strokeStyle = "rgba(246,244,236,.85)";
  ctx.lineWidth = 1.4 / s;
  ctx.setLineDash([5 / s, 5 / s]);
  ctx.beginPath();
  for (const [a, b] of strips) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
  void pitch;
}

/** The building sprites on the lots in view. Returns the tiles (by identity) that had lots with no sprite category. */
// Lots are worked out per chunk (CHUNK × CHUNK lots of one lot size) and kept: whether a lot is built-up ground, on
// water or a real road, which tile and which building; a render only visits the chunks in view. A chunk is worked out
// once, when everything it depends on has loaded (ready(x0, y0, x1, y1): the streets, roads and water over it), and is
// then never placed again: a chunk worked out with half its data would be placed differently when the rest arrived, and
// its buildings would swap and blink. Until it is ready it draws nothing. version: the inputs that do not load per area
// (the highway network, the landmarks).
const CHUNK = 16;
// Working chunks out has a time budget per render (budgetMs, from the caller: small while the map moves, so a fast pan
// into new ground never stalls a frame); a chunk past it draws nothing this time and onDeferred() is called (once, a
// moment later) for another render, which goes on with the next ones.
let budgetVp = null, budgetEnd = Infinity, deferTimer = 0, deferHook = null;
export const setChunkDeferHook = (fn) => { deferHook = fn; };
function overBudget() {
  if (performance.now() <= budgetEnd) return false;
  if (!deferTimer) deferTimer = setTimeout(() => { deferTimer = 0; deferHook?.(); }, 40);
  return true;
}
const chunkCache = new Map(); // "cityKey|L|ci|cj" → {ver, lots: [[x, y, sprite, k2]]}
const MAX_CHUNKS = 8000;
function chunkLots(city, key, L, o, ci, cj, ver, { clear, wet, built, tileAt, landmarks, centre, dense, ready, shore }) {
  const id = `${key}|${L}|${ci}|${cj}|${dense ? "d" : ""}`;
  let c = chunkCache.get(id);
  if (c && c.ver === ver) return c.lots;
  if (overBudget()) return [];
  if (ready) {
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const [a, b] of [[ci, cj], [ci + 1, cj], [ci, cj + 1], [ci + 1, cj + 1]]) {
      const [x, y] = isoToWorld(o, L, slot(a * CHUNK, dense), slot(b * CHUNK, dense));
      bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y);
    }
    if (!ready(bx0 - 0.1, by0 - 0.1, bx1 + 0.1, by1 + 0.1)) return [];
  }
  const lots = [];
  for (let k = ci * CHUNK; k < (ci + 1) * CHUNK; k++) {
    const u = slot(k, dense);
    for (let l = cj * CHUNK; l < (cj + 1) * CHUNK; l++) {
      const v = slot(l, dense);
      const [x, y] = isoToWorld(o, L, u, v);
      if (!built(x, y)) continue;
      const t = tileAt(x, y);
      if (!t) continue;
      // beside a real road or river: a smaller building, set back from it; on it: nothing. Dense (the real streets
      // drawn, arterials everywhere): only a highway, a railway or a river gives way
      let k2 = 1;
      if (dense) {
        if (clear && !clear(x, y, -0.025)) continue;
      } else if (clear && !clear(x, y, 0.045)) {
        if (!clear(x, y, 0.012)) continue;
        k2 = 0.55;
      }
      if (wet && wet(x, y)) continue;
      if (landmarks.some((m) => Math.hypot(x - m.x, (y - m.y) * 1.6) < m.w * 0.42)) continue; // its plaza
      const r = hash01(k * 7919 + l * 104729 + 17, 2);
      if (t.t === "suburban" && r < 0.06) continue; // an empty lot now and then
      const [type, core] = typeCore(city, t, x, y, centre);
      const side = shore ? shore(x, y, L * 0.98 * k2) : "";
      if (side === "wet") { // too near the water for a building: trees on the bank where a smaller lot clears it
        const tree = bankTree(shore, x, y, L, hash01(k * 211 + l * 137 + 9, 23), hash01(k * 41 + l * 389 + 2, 24));
        if (tree) lots.push(tree);
        continue;
      }
      const rp = side ? riverPick(side, type, hash01(k * 613 + l * 409 + 7, 21), hash01(k * 89 + l * 271 + 3, 22)) : null;
      if (rp) { lots.push([x, y, rp[0], k2, null, 0, rp[1]]); continue; }
      const cat = chooseCategory(type, hash01(k * 131 + l * 977 + 5, 4), core);
      const pool = sprites[cat]?.length ? inland(sprites[cat]) : sprites.house && inland(sprites.house);
      if (!pool) continue;
      lots.push([x, y, pool[Math.floor(hash01(k * 31 + l * 57, 3) * pool.length)], k2]);
    }
  }
  if (chunkCache.size > MAX_CHUNKS) chunkCache.delete(chunkCache.keys().next().value);
  chunkCache.set(id, { ver, lots });
  return lots;
}

// Street mode: the lots line the real streets. Along each street, collector and arterial, on its stretch in the chunk,
// a lot every FRONT_STEP lot widths on both sides, in two rows (the front row on the street, a second behind it where the
// block is deep enough); a lot nearer another street than its own row, on water, on a highway or too close to a lot
// already placed is left out. Chunks are SCHUNK lots square in world km.
const SCHUNK = 12, FRONT_STEP = 0.6;
function streetChunkLots(city, key, L, ci, cj, ver, { clear, wet, built, tileAt, landmarks, streets, arterials, collectors, centre, s, ready, shore }) {
  const id = `${key}|${L}|s${ci}|${cj}`;
  let c = chunkCache.get(id);
  if (c && c.ver === ver) return c.lots;
  if (overBudget()) return [];
  if (ready && !ready(ci * L * SCHUNK - 0.1, cj * L * SCHUNK - 0.1, (ci + 1) * L * SCHUNK + 0.1, (cj + 1) * L * SCHUNK + 0.1)) return [];
  const CW = L * SCHUNK, x0 = ci * CW, y0 = cj * CW, x1 = x0 + CW, y1 = y0 + CW;
  if (streets.state(x0, y0, x1, y1) === "loading") return [];
  const hw = streets.halfWidth(s);
  const segs = streets.segsIn(x0 - 0.05, y0 - 0.05, x1 + 0.05, y1 + 0.05);
  const art = arterials ? arterials(x0 - 0.05, y0 - 0.05, x1 + 0.05, y1 + 0.05) : [];
  const col = collectors ? collectors(x0 - 0.05, y0 - 0.05, x1 + 0.05, y1 + 0.05) : [];
  const ext = [[art, 0.018], [col, 0.01], [segs, hw]]; // half widths: arterials, collectors, local streets
  const lots = [], G = L * 0.5, taken = new Map();
  const near = (x, y) => {
    const gx = Math.floor(x / G), gy = Math.floor(y / G);
    for (let a = gx - 2; a <= gx + 2; a++) for (let b = gy - 2; b <= gy + 2; b++) {
      for (const [px, py] of taken.get(a * 100003 + b) || []) if (Math.hypot(px - x, (py - y) * 1.7) < L * 0.5) return true;
    }
    return false;
  };
  for (const [list, half] of ext) {
    for (let i = 0; i + 3 < list.length; i += 4) {
      const ax = list[i], ay = list[i + 1], bx = list[i + 2], by = list[i + 3];
      if (Math.max(ax, bx) < x0 || Math.min(ax, bx) >= x1 || Math.max(ay, by) < y0 || Math.min(ay, by) >= y1) continue;
      const len = Math.hypot(bx - ax, by - ay);
      if (len < L * 0.3) continue;
      // steps from a fixed point on the street, so a street crossing two chunks keeps one rhythm
      const ux = (bx - ax) / len, uy = (by - ay) / len, nx = -uy, ny = ux;
      const step = L * FRONT_STEP;
      for (let t = step / 2; t < len; t += step) {
        const px = ax + ux * t, py = ay + uy * t;
        if (px < x0 || px >= x1 || py < y0 || py >= y1) continue; // this chunk's stretch of the street
        for (const side of [1, -1]) {
          for (let row = 0; row < 2; row++) {
            const off = half + L * (0.32 + row * 0.62);
            const x = px + nx * side * off, y = py + ny * side * off;
            if (!built(x, y)) break;
            const tt = tileAt(x, y);
            if (!tt) break;
            if (streets.dist(x, y, hw + 0.012) < hw + 0.012) break; // another street is nearer: the block ends here
            if (clear && !clear(x, y, -0.012)) break;
            if (wet && wet(x, y)) break;
            if (landmarks.some((m) => Math.hypot(x - m.x, (y - m.y) * 1.6) < m.w * 0.42)) break;
            if (near(x, y)) continue;
            const k = Math.round(x / 0.02), l = Math.round(y / 0.02);
            if (tt.t === "suburban" && hash01(k * 7919 + l * 104729 + 17, 2) < 0.05) continue;
            const [type, core] = typeCore(city, tt, x, y, centre);
            const bank = shore ? shore(x, y, L * 0.98) : "";
            if (bank === "wet") { // the water (or its bank) here: the row ends at the river, with trees on the bank
              const tree = near(x, y) ? null : bankTree(shore, x, y, L, hash01(k * 211 + l * 137 + 9, 23), hash01(k * 41 + l * 389 + 2, 24));
              if (tree) lots.push(tree);
              break;
            }
            const rp = bank ? riverPick(bank, type, hash01(k * 613 + l * 409 + 7, 21), hash01(k * 89 + l * 271 + 3, 22)) : null;
            const cat = chooseCategory(type, hash01(k * 131 + l * 977 + 5, 4), core);
            const pool = sprites[cat]?.length ? inland(sprites[cat]) : sprites.house && inland(sprites.house);
            if (!pool && !rp) continue;
            const gk = Math.floor(x / G) * 100003 + Math.floor(y / G);
            let cell = taken.get(gk);
            if (!cell) taken.set(gk, (cell = []));
            cell.push([x, y]);
            if (rp) lots.push([x, y, rp[0], 1, null, 0, rp[1]]);
            else lots.push([x, y, pool[Math.floor(hash01(k * 31 + l * 57, 3) * pool.length)], 1]);
          }
        }
      }
    }
  }
  if (chunkCache.size > MAX_CHUNKS) chunkCache.delete(chunkCache.keys().next().value);
  chunkCache.set(id, { ver, lots });
  return lots;
}

// Parkland: the land in a city's tiles that holds no buildings (a river valley, a ravine, a big park, the space behind
// the houses far from any street) as parkland on diamond lots: groves of trees (green0 deciduous, green1 spruce,
// green2 autumn maples) with open lawns between them, and near the homes now and then a playground (3), a soccer
// field (4), a ball diamond (5), a picnic area (6), a lawn with a footpath (7) or a pond with a footbridge (8). Never
// on water, a highway, a railway or a river line, nor next to a street (the buildings line the streets).
const GREEN_ACTIVITY = [[3, 3], [4, 2], [5, 1.4], [6, 2], [7, 2.6], [8, 1.4]];
const GREEN_GROVE = [[0, 5.5], [1, 2.5], [2, 2]];
// a riverside park: the footpath lawn (people stroll there), willows with a pond, groves
const RIVER_BANK = [["green7", 3], ["green8", 2.5], ["green0", 3], ["green2", 1.2], ["green1", 0.8]];
const pickW = (pairs, r) => { let t = 0; for (const [, w] of pairs) t += w; let x = r * t; for (const [v, w] of pairs) if ((x -= w) <= 0) return v; return pairs[0][0]; };
// bankOnly: only the riverside parks (a city without its real streets drawn: its other open land stays as it is)
function greenChunkLots(city, key, L, ci, cj, ver, { clear, wet, built, tileAt, streets, s, ready, shore, bankOnly = false }) {
  const id = `${key}|${L}|g${bankOnly ? "b" : ""}${ci}|${cj}`;
  let c = chunkCache.get(id);
  if (c && c.ver === ver) return c.lots;
  if (overBudget()) return [];
  if (ready && !ready(ci * L * SCHUNK - 0.1, cj * L * SCHUNK - 0.1, (ci + 1) * L * SCHUNK + 0.1, (cj + 1) * L * SCHUNK + 0.1)) return [];
  const pool = sprites?.green;
  if (!pool?.length) return [];
  const byIdx = (k) => pool.find((p) => p.n === `green${k}`) || pool[0];
  const CW = L * SCHUNK, x0 = ci * CW, y0 = cj * CW;
  if (streets && streets.state(x0, y0, x0 + CW, y0 + CW) === "loading") return [];
  const hw = streets ? streets.halfWidth(s) : 0;
  const lots = [];
  const rows = Math.round(CW / (L / 4)), cols = Math.round(CW / L);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      // the diamond lattice, each lot nudged a little so the groves do not line up in steps
      const jx = (hash01(ci * 7 + i * 131 + j * 977, 11) - 0.5) * L * 0.35, jy = (hash01(cj * 5 + i * 57 + j * 31, 12) - 0.5) * L * 0.18;
      const x = x0 + (i + 0.5 + (j % 2) * 0.5) * L + jx, y = y0 + (j + 0.5) * (L / 4) + jy;
      const t = tileAt(x, y);
      if (!t) continue;
      const home = built(x, y);
      if (wet && wet(x, y)) continue;
      if (clear && !clear(x, y, 0.012)) continue;
      const bank = shore ? shore(x, y, L) : "";
      const k = Math.round(x / 0.01), l = Math.round(y / 0.01);
      const r = hash01(k * 7919 + l * 104729 + 23, 2);
      const d = streets ? streets.dist(x, y, hw + L * 1.05) : Infinity;
      // too near the water for a park: a grove or willows on the bank (only its footprint off the water), off the street
      if (bank === "wet") {
        if (r < 0.3 || d < hw + L * 0.45 || shore(x, y, L * 0.7, true) === "wet") continue;
        const sp = byName(pickW(BANK_TREES, hash01(k * 31 + l * 57, 8)));
        if (sp) lots.push([x, y, sp, 0.7, null, 0]);
        continue;
      }
      // the street and the buildings along it: a lot away from it on built land (the first row's depth on a riverbank,
      // where the row ends at the water); off the built land the streets are not drawn and no building lines them, so a
      // riverbank there is planted whatever streets the data has along it
      if (!(bank && !home) && d < hw + (!home ? L * 0.45 : bank ? L * 0.85 : L * 1.0)) continue;
      // along a river or a lake: a riverside park (willows by the water, a footpath along it, groves), mostly planted
      if (bank) {
        if (r < 0.22) continue; // a little open lawn between
        // facing the water: a riverside path, a natural bank or a fishing pier, turned to the water
        if (bank === "LL" || bank === "LR") {
          const fp = byName(pickW(FRONT_PARK, hash01(k * 31 + l * 57, 8)));
          if (fp) { lots.push([x, y, fp, 1, null, fp.n === "water2" ? 7 : 0, bank === "LR"]); continue; }
        }
        const name = pickW(RIVER_BANK, hash01(k * 31 + l * 57, 8));
        const sp = pool.find((p) => p.n === name) || byIdx(0);
        const idx = Number(name.slice(5)) || 0;
        lots.push([x, y, sp, 0.9 + hash01(k * 17 + l * 3, 13) * 0.2, null, idx === 7 || idx === 8 ? idx : 0]);
        continue;
      }
      if (bankOnly) continue;
      // meadows between the groves: blobs ~4 lots across left open
      const blob = hash01(Math.floor(x / (L * 4)) * 92821 + Math.floor(y / (L * 2)) * 68917, 9);
      if (r < 0.28 + blob * 0.32) continue;
      // near the homes (a built cell within two lots): sometimes a place to play or sit
      const nearHome = home || built(x + L * 2, y) || built(x - L * 2, y) || built(x, y + L) || built(x, y - L);
      const act = nearHome && hash01(k * 131 + l * 977 + 41, 5) < 0.2;
      const idx = act ? pickW(GREEN_ACTIVITY, hash01(k * 31 + l * 57, 6)) : pickW(GREEN_GROVE, hash01(k * 31 + l * 57, 7));
      lots.push([x, y, byIdx(idx), act ? 1 : 0.85 + hash01(k * 17 + l * 3, 13) * 0.3, null, act ? idx : 0]);
    }
  }
  if (chunkCache.size > MAX_CHUNKS) chunkCache.delete(chunkCache.keys().next().value);
  chunkCache.set(id, { ver, lots });
  return lots;
}

export function drawIsoLots(ctx, city, s, vp, { clear, wet, built, tileAt, landmarks = [], key = "", version = 0, streets = null, arterials = null, collectors = null, centre = null, dense = false, realStreets = null, spots = null, drawn = null, ready = null, shore = null, budgetMs = Infinity }) {
  const L = lotKm(s);
  if (vp !== budgetVp) { budgetVp = vp; budgetEnd = performance.now() + budgetMs; } // one budget for the render's cities
  if (!L) return;
  const o = origin(city);
  const street = !!streets;
  const [k0, k1, l0, l1] = range(city, o, L, dense);
  // a landmark stands on a plaza of about three lots, at least m.km wide
  for (const m of landmarks) m.w = Math.max(L * (m.lots || 2.8), m.km || 0);
  // the lots whose building can show in the view: below the view by up to a tall tower's height
  const pad = L, below = L * 6;
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (const [x, y] of [[vp.x0 - pad, vp.y0 - pad], [vp.x1 + pad, vp.y0 - pad], [vp.x1 + pad, vp.y1 + below], [vp.x0 - pad, vp.y1 + below]]) {
    const [u, v] = worldToIso(o, L, x, y);
    a0 = Math.min(a0, u); a1 = Math.max(a1, u); b0 = Math.min(b0, v); b1 = Math.max(b1, v);
  }
  const list = [];
  if (street) {
    const CW = L * SCHUNK, opts = { clear, wet, built, tileAt, landmarks, streets, arterials, collectors, centre, s, ready, shore };
    const cb = cityBounds(city);
    const X0 = Math.max(vp.x0 - pad, cb[0]), X1 = Math.min(vp.x1 + pad, cb[2]), Y0 = Math.max(vp.y0 - pad, cb[1]), Y1 = Math.min(vp.y1 + below, cb[3]);
    for (let ci = Math.floor(X0 / CW); ci <= Math.floor(X1 / CW); ci++) {
      for (let cj = Math.floor(Y0 / CW); cj <= Math.floor(Y1 / CW); cj++) {
        for (const lot of streetChunkLots(city, key, L, ci, cj, version, opts)) {
          if (lot[0] < vp.x0 - pad || lot[0] > vp.x1 + pad || lot[1] < vp.y0 - pad || lot[1] > vp.y1 + below) continue;
          list.push(lot);
        }
      }
    }
  } else {
    const span = dense ? 1 : blockSpan, per = dense ? 1 : BLOCK;
    const lotOf = (u) => Math.floor(u / span) * per;
    const ka = Math.max(k0, lotOf(a0) - per), kb = Math.min(k1, lotOf(a1) + 2 * per);
    const la = Math.max(l0, lotOf(b0) - per), lb = Math.min(l1, lotOf(b1) + 2 * per);
    const opts = { clear, wet, built, tileAt, landmarks, centre, dense, ready, shore };
    for (let ci = Math.floor(ka / CHUNK); ci <= Math.floor((kb - 1) / CHUNK); ci++) {
      for (let cj = Math.floor(la / CHUNK); cj <= Math.floor((lb - 1) / CHUNK); cj++) {
        for (const lot of chunkLots(city, key, L, o, ci, cj, version, opts)) {
          const [x, y] = lot;
          if (x < vp.x0 - pad || x > vp.x1 + pad || y < vp.y0 - pad || y > vp.y1 + below) continue;
          list.push(lot);
        }
      }
    }
  }
  // parkland on the land without buildings (cities with their real streets drawn; and along the water in all). A
  // park lot whose diamond would overlap a building lot of this render's is left out (the two passes are placed
  // apart, by different rules).
  const W0 = L * 0.98, cell = L;
  const taken = new Map(); // grid cell → [[x, y, width km]]: the building lots and the pictured landmarks (their plazas)
  const take = (x, y, w) => {
    const k = Math.floor(x / cell) * 100003 + Math.floor(y / cell);
    let l = taken.get(k);
    if (!l) taken.set(k, (l = []));
    l.push([x, y, w]);
  };
  for (const lot of list) take(lot[0], lot[1], W0 * lot[3]);
  for (const m of landmarks) if (m.img) take(m.x, m.y, m.w);
  const reach = Math.max(2, ...landmarks.map((m) => Math.ceil((m.w || 0) / cell) + 1)); // the widest picture's cells
  const overlaps = (x, y, w) => {
    const gx = Math.floor(x / cell), gy = Math.floor(y / cell);
    for (let a = gx - reach; a <= gx + reach; a++) for (let b = gy - reach; b <= gy + reach; b++) {
      for (const q of taken.get(a * 100003 + b) || []) {
        const ws = (w + q[2]) / 2; // half the two widths: the diamonds touch at |dx| / ws + |dy| / (ws / 2) = 1
        if (Math.abs(q[0] - x) / ws + Math.abs(q[1] - y) / (ws / 2) < 0.97) return true;
      }
    }
    return false;
  };
  if ((realStreets || shore) && sprites?.green?.length) {
    const CW = L * SCHUNK, opts = { clear, wet, built, tileAt, streets: realStreets || streets, s, ready, shore, bankOnly: !realStreets };
    const cb = cityBounds(city);
    const X0 = Math.max(vp.x0 - pad, cb[0]), X1 = Math.min(vp.x1 + pad, cb[2]), Y0 = Math.max(vp.y0 - pad, cb[1]), Y1 = Math.min(vp.y1 + below, cb[3]);
    for (let ci = Math.floor(X0 / CW); ci <= Math.floor(X1 / CW); ci++) {
      for (let cj = Math.floor(Y0 / CW); cj <= Math.floor(Y1 / CW); cj++) {
        for (const lot of greenChunkLots(city, key, L, ci, cj, version, opts)) {
          if (lot[0] < vp.x0 - pad || lot[0] > vp.x1 + pad || lot[1] < vp.y0 - pad || lot[1] > vp.y1 + below) continue;
          if (overlaps(lot[0], lot[1], W0 * lot[3])) continue;
          list.push(lot);
          if (spots && lot[5]) spots.push({ x: lot[0], y: lot[1], kind: lot[5], L });
        }
      }
    }
  }
  // the town's own parks (park lots) are places to play too
  if (spots) for (const lot of list) if (lot[2]?.n?.startsWith("park")) spots.push({ x: lot[0], y: lot[1], kind: 7, L });
  for (const m of landmarks) list.push([m.x, m.y, null, 1, m]);
  const labels = [];
  list.sort((p, q) => p[1] - q[1]);
  for (const [x, y, sp, k2, m, , mirror] of list) {
    if (m && !m.img) { // a name only (a natural landmark: the map itself draws it)
      labels.push([x, y, m.label, true]);
      continue;
    }
    if (m) {
      const h = m.w * (m.img.naturalHeight / m.img.naturalWidth);
      // a campus sprite stands on its diamond like the lots (its bottom w / 4 below the centre); a landmark picture
      // on its base
      const top = m.lots ? y + m.w / 4 - h : y - h * 0.9;
      ctx.drawImage(shrunk(m.img, m.w * s * (vp.dpr || 1)), x - m.w / 2, top, m.w, h);
      if (drawn) drawn.push([x, y, m.img, x - m.w / 2, top, m.w, h]);
      if (m.label) labels.push([x, y + m.w / 4, m.label]);
      continue;
    }
    const w = L * 0.98 * k2, h = (w * sp.h) / sp.w;
    // the lot diamond's centre sits w / 4 above the sprite's bottom edge
    if (mirror) { // turned to face water at its front-right
      ctx.save();
      ctx.translate(x, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(shrunk(sp.img, w * s * (vp.dpr || 1)), -w / 2, y + w / 4 - h, w, h);
      ctx.restore();
    } else ctx.drawImage(shrunk(sp.img, w * s * (vp.dpr || 1)), x - w / 2, y + w / 4 - h, w, h);
    // what was drawn where (ext/citylife hides what stands behind a building); [7]: drawn mirrored
    if (drawn) drawn.push([x, y, sp.img, x - w / 2, y + w / 4 - h, w, h, !!mirror]);
  }
  // names of the campuses, under them: small serif caps on a soft light halo, like the district names
  // drawn in screen pixels (a tiny world-unit font size is rounded by the browser), at the campus's foot
  const m0 = ctx.getTransform();
  // a natural landmark's name (water, rock): italic in the water-name blue, set off to the right of its point so it
  // reads over the river, clear of the district names on the shore
  for (const [x, y, text, natural] of labels) {
    const sx = m0.a * x + m0.e, sy = m0.d * y + m0.f, d = m0.a * (1 / s); // device px per css px
    ctx.save();
    ctx.setTransform(d, 0, 0, d, sx, sy);
    ctx.font = natural ? 'italic 700 13px Georgia, "Times New Roman", serif' : '700 12px Georgia, "Times New Roman", serif';
    ctx.textAlign = natural ? "left" : "center";
    ctx.textBaseline = natural ? "middle" : "top";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = "rgba(255,252,240,.95)";
    const tx = natural ? 14 : 0, ty = natural ? 0 : 4;
    ctx.strokeText(text, tx, ty);
    ctx.fillStyle = natural ? "rgba(22,74,128,.98)" : "rgba(40,32,22,.95)";
    ctx.fillText(text, tx, ty);
    ctx.restore();
  }

}
