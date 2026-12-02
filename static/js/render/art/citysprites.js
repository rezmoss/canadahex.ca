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

let sprites = null; // prefix → [{img, w, h}]
export function loadCitySprites(asset) {
  if (sprites) return Promise.resolve(sprites);
  return fetch(asset("img/sprites/city/index.json")).then((r) => r.json()).then((d) => {
    const out = {};
    const loads = Object.entries(d.sprites).map(([name, [w, h]]) => new Promise((res) => {
      const img = new Image();
      img.onload = () => { (out[name.replace(/\d+$/, "")] ||= []).push({ img, w, h, n: name }); res(); };
      img.onerror = () => res();
      img.src = asset(`img/sprites/city/${name}.webp`);
    }));
    return Promise.all(loads).then(() => (sprites = out));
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
// water or a real road, which tile and which building; a render only visits the chunks in view. version: changes when
// the roads or water used by the checks change (tiles arriving), which recomputes a chunk when next drawn.
const CHUNK = 16;
const chunkCache = new Map(); // "cityKey|L|ci|cj" → {ver, lots: [[x, y, sprite, k2]]}
const MAX_CHUNKS = 3000;
function chunkLots(city, key, L, o, ci, cj, ver, { clear, wet, built, tileAt, landmarks, centre, dense }) {
  const id = `${key}|${L}|${ci}|${cj}|${dense ? "d" : ""}`;
  let c = chunkCache.get(id);
  if (c && c.ver === ver) return c.lots;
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
      const cat = chooseCategory(type, hash01(k * 131 + l * 977 + 5, 4), core);
      const pool = sprites[cat]?.length ? sprites[cat] : sprites.house;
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
function streetChunkLots(city, key, L, ci, cj, ver, { clear, wet, built, tileAt, landmarks, streets, arterials, collectors, centre, s }) {
  const id = `${key}|${L}|s${ci}|${cj}`;
  let c = chunkCache.get(id);
  if (c && c.ver === ver) return c.lots;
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
            const cat = chooseCategory(type, hash01(k * 131 + l * 977 + 5, 4), core);
            const pool = sprites[cat]?.length ? sprites[cat] : sprites.house;
            if (!pool) continue;
            const gk = Math.floor(x / G) * 100003 + Math.floor(y / G);
            let cell = taken.get(gk);
            if (!cell) taken.set(gk, (cell = []));
            cell.push([x, y]);
            lots.push([x, y, pool[Math.floor(hash01(k * 31 + l * 57, 3) * pool.length)], 1]);
          }
        }
      }
    }
  }
  if (chunkCache.size > MAX_CHUNKS) chunkCache.delete(chunkCache.keys().next().value);
  chunkCache.set(id, { ver, lots });
  return lots;
}

export function drawIsoLots(ctx, city, s, vp, { clear, wet, built, tileAt, landmarks = [], key = "", version = 0, streets = null, arterials = null, collectors = null, centre = null, dense = false }) {
  const L = lotKm(s);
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
    const CW = L * SCHUNK, opts = { clear, wet, built, tileAt, landmarks, streets, arterials, collectors, centre, s };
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
    const opts = { clear, wet, built, tileAt, landmarks, centre, dense };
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
  for (const m of landmarks) list.push([m.x, m.y, null, 1, m]);
  const labels = [];
  list.sort((p, q) => p[1] - q[1]);
  for (const [x, y, sp, k2, m] of list) {
    if (m && !m.img) { // a name only (a natural landmark: the map itself draws it)
      labels.push([x, y, m.label, true]);
      continue;
    }
    if (m) {
      const h = m.w * (m.img.naturalHeight / m.img.naturalWidth);
      // a campus sprite stands on its diamond like the lots (its bottom w / 4 below the centre); a landmark picture
      // on its base
      const top = m.lots ? y + m.w / 4 - h : y - h * 0.9;
      ctx.drawImage(m.img, x - m.w / 2, top, m.w, h);
      if (m.label) labels.push([x, y + m.w / 4, m.label]);
      continue;
    }
    const w = L * 0.98 * k2, h = (w * sp.h) / sp.w;
    // the lot diamond's centre sits w / 4 above the sprite's bottom edge
    ctx.drawImage(sp.img, x - w / 2, y + w / 4 - h, w, h);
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
