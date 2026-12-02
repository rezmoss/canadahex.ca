// Real city tiles (city_tiles.json), painted in a city-builder style. The data stays real: the city's ground covers
// exactly its real built-up area (each tile's 16 × 16 built mask: inside the 2021 population centre or built-up land
// cover, and on land), its streets run along the real street direction, and the real highways, railways and
// arterials (drawn by other layers) cross it with the buildings kept clear of them. What stands on each block follows
// the tile's real type and density; the buildings themselves are art, not surveyed.
//
// Look: one soft lawn under the whole city with a feathered edge (no squares), pale streets with kerbs and darker
// avenues on one grid for the whole city, then pitched-roof houses on their lots with back-yard trees, brick and glass
// towers with window bands and rooftop units, sawtooth-roofed industry with tanks; parks with tree clumps. Everything
// is drawn back to front with soft shadows.
//
//   drawCityGround(ctx, city, s)                       the city's ground and streets (world transform, km)
//   drawBuildings(ctx, tile, T, s, seed, landmark?, cityPop?, clear?, frame?)
import { hash01 } from "../../hex.js";

const rgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const shade = (c, k) => c.map((v) => Math.max(0, Math.min(255, k >= 0 ? v + (255 - v) * k : v * (1 + k))));
const pick = (list, r) => list[Math.floor(r * list.length) % list.length];

export const STYLE = {
  downtown: { kind: "tower", paved: 0.9 },
  dense: { kind: "midrise", paved: 0.55 },
  residential: { kind: "houses", apts: 0.16, paved: 0 },
  suburban: { kind: "houses", apts: 0.04, paved: 0 },
  industrial: { kind: "sheds", paved: 0.55 },
  port: { kind: "port", paved: 0.6 },
  airport: { kind: "sheds", paved: 0.4, airfield: true },
  open: { kind: "park", paved: 0 },
};
const LAWN = [156, 190, 116], LAWN_EDGE = [132, 170, 98];
const STREET = [218, 214, 204], STREET_EDGE = [160, 154, 142], AVENUE = [128, 126, 124];
const PAVED = [208, 202, 190];
const GLASS = [[124, 172, 206], [104, 140, 178], [160, 190, 212], [210, 186, 128], [132, 182, 186], [186, 190, 200]];
const BRICK = [[196, 118, 92], [214, 196, 170], [184, 150, 122], [222, 214, 198], [168, 112, 96], [232, 226, 212]];
const ROOFS = [[196, 88, 66], [148, 98, 72], [104, 112, 132], [204, 128, 76], [84, 100, 124], [164, 76, 62], [120, 134, 96]];
const WALLS = [[246, 238, 220], [250, 246, 236], [236, 220, 188], [240, 228, 206], [226, 234, 238], [244, 226, 214]];
const STREET_KM = 0.3;
const MIN_BLOCK_PX = 14;

// The city's grid: one direction (the median of its tiles' real street directions) and one origin, so streets run on
// across tile edges. Cached per city.
const frames = new WeakMap();
export function cityFrame(city) {
  let f = frames.get(city);
  if (f) return f;
  const rots = city.tiles.map((t) => t.rot || 0).sort((a, b) => a - b);
  const rot = rots[Math.floor(rots.length / 2)] || 0;
  const a = (rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const ox = city.tiles[0].x, oy = city.tiles[0].y;
  f = {
    a, ox, oy,
    toW: (u, v) => [ox + u * c - v * s, oy + u * s + v * c],
    toL: (x, y) => [(x - ox) * c + (y - oy) * s, -(x - ox) * s + (y - oy) * c],
  };
  frames.set(city, f);
  return f;
}
const blockKm = (s) => { let b = STREET_KM; while (b * s < MIN_BLOCK_PX) b *= 2; return b; };

function bit(m, i, j) {
  return ((parseInt(m.substr(j * 4, 4), 16) >> (15 - i)) & 1) === 1;
}
// The city's built cells (T / 16 km squares on one grid), its fringe thinned: a cell one step from the edge is kept
// with chance about 0.3, then 0.55, 0.75, 0.9 four steps in (blob noise), so the town frays into the country instead of ending on a straight tile edge.
// Cached per city: Map "gi,gj" → true.
const cellsCache = new WeakMap();
function cityCells(city) {
  let m = cellsCache.get(city);
  if (m) return m;
  const T = city.tile_km, c = T / 16;
  const raw = new Set(), water = new Set();
  for (const t of city.tiles) {
    const msk = t.bmask || t.mask;
    const gi0 = Math.round((t.x - T / 2) / c), gj0 = Math.round((t.y - T / 2) / c);
    for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) {
      if (!msk || bit(msk, i, j)) raw.add(`${gi0 + i},${gj0 + j}`);
      else if (t.mask && !bit(t.mask, i, j)) water.add(`${gi0 + i},${gj0 + j}`);
    }
  }
  // steps from the edge (1, 2, 3+): the edge onto open land or out of the city's tiles; a shore is not an edge (a
  // city on a narrow peninsula keeps its blocks to the water)
  const dist = new Map();
  let front = [];
  for (const k of raw) {
    const [i, j] = k.split(",").map(Number);
    const edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => { const n = `${i + a},${j + b}`; return !raw.has(n) && !water.has(n); });
    if (edge) { dist.set(k, 1); front.push(k); }
  }
  for (let d = 2; d <= 4 && front.length; d++) {
    const next = [];
    for (const k of front) {
      const [i, j] = k.split(",").map(Number);
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const n = `${i + a},${j + b}`;
        if (raw.has(n) && !dist.has(n)) { dist.set(n, d); next.push(n); }
      }
    }
    front = next;
  }
  m = new Map();
  for (const k of raw) {
    const d = dist.get(k) || 9;
    const [i, j] = k.split(",").map(Number);
    // a smooth noise (on 3-cell blobs) so whole clusters of blocks drop out together, not single cells
    const nz = (hash01(Math.floor(i / 3) * 92821 + Math.floor(j / 3) * 68917, 3) + hash01(i * 92821 + j * 68917, 6)) / 2;
    const keep = d >= 5 || nz < [0, 0.32, 0.55, 0.75, 0.9][d];
    if (keep) m.set(k, d);
  }
  cellsCache.set(city, m);
  return m;
}
/** Is (x, y) built-up ground of the city (its real built-up area, the fringe thinned)? */
export function builtAt(city, x, y) {
  const c = city.tile_km / 16;
  return cityCells(city).has(`${Math.floor(x / c)},${Math.floor(y / c)}`);
}

// The city's ground shape: one disc per built cell, a little wider than the cell, all in one path, so the edge is
// round and soft and neighbouring cells merge. Cached per city.
const shapes = new WeakMap();
function cityShape(city) {
  let p = shapes.get(city);
  if (p) return p;
  const c = city.tile_km / 16;
  p = { core: new Path2D(), halo: new Path2D() };
  for (const [k, d] of cityCells(city)) {
    const [i, j] = k.split(",").map(Number);
    const cx = (i + 0.5) * c, cy = (j + 0.5) * c;
    const rr = d === 1 ? 0.62 + hash01(i * 31 + j * 57, 4) * 0.25 : 0.82; // the fringe a little ragged
    p.core.moveTo(cx + c * rr, cy); p.core.arc(cx, cy, c * rr, 0, Math.PI * 2);
    p.halo.moveTo(cx + c * (rr + 0.4), cy); p.halo.arc(cx, cy, c * (rr + 0.4), 0, Math.PI * 2);
  }
  shapes.set(city, p);
  return p;
}
export const cityClip = (city) => cityShape(city).core;

const tileAt = (city, x, y) => {
  const h = city.tile_km / 2;
  for (const t of city.tiles) if (Math.abs(x - t.x) <= h && Math.abs(y - t.y) <= h) return t;
  return null;
};

/** The city's ground: a feathered lawn over its real built-up area, its street grid, paved downtown blocks, parks. */
// instead(ctx): when given, drawn inside the city's ground in place of the street grid (the isometric streets of
// citysprites.js at the zooms where the city is drawn with building sprites).
export function drawCityGround(ctx, city, s, instead = null) {
  const T = city.tile_km;
  if (T * s < 10) return;
  const sh = cityShape(city);
  const px = (v) => v / s;
  ctx.save();
  ctx.fillStyle = rgb(LAWN_EDGE, 0.4);
  ctx.fill(sh.halo);
  ctx.fillStyle = rgb(LAWN);
  ctx.fill(sh.core);
  ctx.clip(sh.core);
  if (instead) {
    instead(ctx);
    ctx.restore();
    for (const t of city.tiles) if ((STYLE[t.t] || {}).airfield && t.ap_xy) drawAirfield(ctx, t, city.tile_km, s);
    return;
  }
  const f = cityFrame(city);
  const b = blockKm(s);
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (const t of city.tiles) for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const [u, v] = f.toL(t.x + (dx * T) / 2, t.y + (dy * T) / 2);
    u0 = Math.min(u0, u); v0 = Math.min(v0, v); u1 = Math.max(u1, u); v1 = Math.max(v1, v);
  }
  const k0 = Math.floor(u0 / b) - 1, k1 = Math.ceil(u1 / b) + 1, l0 = Math.floor(v0 / b) - 1, l1 = Math.ceil(v1 / b) + 1;
  ctx.translate(f.ox, f.oy);
  ctx.rotate(f.a);
  // blocks: paved downtown and in industry, parks here and there, a lighter lawn on house lots
  if (b * s >= 16) {
    for (let k = k0; k < k1; k++) for (let l = l0; l < l1; l++) {
      const t = tileAt(city, ...f.toW((k + 0.5) * b, (l + 0.5) * b));
      if (!t) continue;
      const st = STYLE[t.t] || STYLE.residential;
      const r = hash01(k * 7919 + l * 104729 + 13, 5);
      const park = st.kind === "park" ? r < 0.8 : r < 0.06;
      if (park) {
        ctx.fillStyle = "rgb(120,172,86)";
        ctx.fillRect(k * b + b * 0.1, l * b + b * 0.1, b * 0.8, b * 0.8);
        if (b * s >= 30) { // a path across the park
          ctx.strokeStyle = "rgba(232,220,186,.9)";
          ctx.lineWidth = px(1.4);
          ctx.beginPath();
          ctx.moveTo(k * b + b * 0.12, l * b + b * (0.2 + r * 0.6));
          ctx.quadraticCurveTo(k * b + b * 0.5, l * b + b * 0.5, k * b + b * 0.88, l * b + b * (0.8 - r * 0.6));
          ctx.stroke();
        }
      } else if (r < st.paved + 0.05) {
        ctx.fillStyle = rgb(PAVED);
        ctx.fillRect(k * b + b * 0.07, l * b + b * 0.07, b * 0.86, b * 0.86);
      } else if (st.kind === "houses" && b * s >= 26) {
        ctx.fillStyle = "rgba(176,204,132,.7)"; // the lots, lighter than the verge
        ctx.fillRect(k * b + b * 0.1, l * b + b * 0.1, b * 0.8, b * 0.8);
      }
    }
  }
  // streets: a pale road on a darker kerb; every fourth one an avenue with a centre line
  // zoomed out the blocks are small: minor streets thinner and without kerbs, so the lawn and roofs still show
  const small = b * s < 22;
  const lane = Math.max(px(small ? 1.2 : 2.2), Math.min(b * 0.13, 0.03));
  const uA = k0 * b, uB = k1 * b, vA = l0 * b, vB = l1 * b;
  for (const pass of [0, 1]) {
    for (let k = k0; k <= k1; k++) {
      if (small && !pass && k % 4) continue;
      const ave = k % 4 === 0, w = (ave ? lane * 1.8 : lane) + (pass ? 0 : px(1.8));
      ctx.fillStyle = pass ? rgb(ave ? AVENUE : STREET) : rgb(STREET_EDGE, 0.85);
      ctx.fillRect(k * b - w / 2, vA, w, vB - vA);
    }
    for (let l = l0; l <= l1; l++) {
      if (small && !pass && l % 4) continue;
      const ave = l % 4 === 0, w = (ave ? lane * 1.8 : lane) + (pass ? 0 : px(1.8));
      ctx.fillStyle = pass ? rgb(ave ? AVENUE : STREET) : rgb(STREET_EDGE, 0.85);
      ctx.fillRect(uA, l * b - w / 2, uB - uA, w);
    }
  }
  if (b * s >= 30) {
    ctx.strokeStyle = "rgba(250,232,160,.8)";
    ctx.lineWidth = px(0.9);
    ctx.setLineDash([px(4), px(4)]);
    ctx.beginPath();
    for (let k = k0; k <= k1; k++) if (k % 4 === 0) { ctx.moveTo(k * b, vA); ctx.lineTo(k * b, vB); }
    for (let l = l0; l <= l1; l++) if (l % 4 === 0) { ctx.moveTo(uA, l * b); ctx.lineTo(uB, l * b); }
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
  for (const t of city.tiles) if ((STYLE[t.t] || {}).airfield && t.ap_xy) drawAirfield(ctx, t, T, s);
}

const airfieldKm = (T) => Math.min(T * 0.7, 3.4);
const onAirfield = (tile, T, x, y) => !!tile.ap_xy && Math.hypot(x - tile.ap_xy[0], y - tile.ap_xy[1]) < airfieldKm(T) * 0.62;

function drawAirfield(ctx, tile, T, s) {
  const px = (v) => v / s;
  const L = airfieldKm(T), W = Math.max(0.09, px(3));
  const base = ((tile.rot || 0) * Math.PI) / 180;
  const [ax, ay] = tile.ap_xy;
  ctx.fillStyle = "rgb(150,188,110)";
  ctx.beginPath();
  ctx.ellipse(ax, ay, L * 0.62, L * 0.55, base, 0, Math.PI * 2);
  ctx.fill();
  for (const a of [base + 0.25, base + Math.PI / 2 - 0.2]) {
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(a);
    ctx.fillStyle = "#4c4c50";
    ctx.fillRect(-L / 2, -W / 2, L, W);
    if (W * s > 4) {
      ctx.strokeStyle = "rgba(245,245,240,.9)";
      ctx.lineWidth = Math.max(px(0.8), W * 0.06);
      ctx.setLineDash([W * 1.4, W * 1.2]);
      ctx.beginPath();
      ctx.moveTo(-L / 2 + W, 0);
      ctx.lineTo(L / 2 - W, 0);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }
  ctx.fillStyle = "#9a978f";
  ctx.fillRect(ax - L * 0.22, ay + L * 0.12, L * 0.44, L * 0.16);
}

// --- buildings --------------------------------------------------------------------------------------------------
// A point at height z (km) on the map: up the screen and a little to the right (a gentle oblique view).
const P = (x, y, z) => [x + z * 0.32, y - z];
const poly = (ctx, pts) => { ctx.beginPath(); pts.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); };

// A soft shadow on the ground, to the lower right of a footprint.
function shadow(ctx, q, h) {
  poly(ctx, q.map(([x, y]) => [x + h * 0.55, y + h * 0.2]));
  ctx.fillStyle = "rgba(28,34,20,.22)";
  ctx.fill();
}

// A box: footprint corners q (world, going round), height h. Walls facing the viewer (sunlit south faces lighter),
// window bands, then the roof with an optional rooftop unit.
function box(ctx, q, h, wall, roof, lw, opts = {}) {
  if (opts.shadow !== false) shadow(ctx, q, h);
  const top = q.map(([x, y]) => P(x, y, h));
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  for (let k = 0; k < 4; k++) {
    const p = q[k], n = q[(k + 1) % 4];
    let nx = n[1] - p[1], ny = -(n[0] - p[0]);
    if (nx * ((p[0] + n[0]) / 2 - cx) + ny * ((p[1] + n[1]) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
    if (ny <= 0 && nx * 0.32 - ny <= 0) continue; // faces away from the viewer
    const sunny = ny > 0 && ny >= Math.abs(nx) * 0.5;
    poly(ctx, [p, n, top[(k + 1) % 4], top[k]]);
    ctx.fillStyle = rgb(shade(wall, sunny ? -0.04 : -0.26));
    ctx.fill();
    if (opts.windows && h > opts.windows * 3) {
      ctx.strokeStyle = rgb(shade(wall, sunny ? -0.32 : -0.45), 0.7);
      ctx.lineWidth = lw * 0.9;
      ctx.beginPath();
      const nb = Math.min(48, Math.floor(h / opts.windows));
      for (let i = 1; i < nb; i++) {
        const t = i / nb;
        const a = P(p[0], p[1], h * t), c = P(n[0], n[1], h * t);
        ctx.moveTo(a[0], a[1]); ctx.lineTo(c[0], c[1]);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = "rgba(40,32,26,.5)";
    ctx.lineWidth = lw;
    poly(ctx, [p, n, top[(k + 1) % 4], top[k]]);
    ctx.stroke();
  }
  poly(ctx, top);
  ctx.fillStyle = rgb(roof);
  ctx.fill();
  ctx.strokeStyle = "rgba(40,32,26,.6)";
  ctx.lineWidth = lw;
  ctx.stroke();
  if (opts.unit) { // a rooftop unit
    const m = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const a = m(top[0], top[2], 0.35), b = m(top[0], top[2], 0.6);
    ctx.fillStyle = rgb(shade(roof, -0.22));
    ctx.fillRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]) * 0.8 + lw, Math.abs(b[1] - a[1]) * 0.8 + lw);
  }
}

// A house: walls of height hw on footprint (u along the ridge), a gable roof rising rh; the slope facing the viewer
// lit, the other in shade, gable ends, a chimney on some.
function house(ctx, f, u, v, w, d, hw, rh, wall, roof, lw, chimney) {
  const q = [f.toW(u, v), f.toW(u + w, v), f.toW(u + w, v + d), f.toW(u, v + d)];
  shadow(ctx, q, hw + rh * 0.7);
  box(ctx, q, hw, wall, wall, lw, { shadow: false });
  const r0 = f.toW(u, v + d / 2), r1 = f.toW(u + w, v + d / 2);
  const ridge = [P(r0[0], r0[1], hw + rh), P(r1[0], r1[1], hw + rh)];
  const eN = [P(q[0][0], q[0][1], hw), P(q[1][0], q[1][1], hw)];
  const eS = [P(q[3][0], q[3][1], hw), P(q[2][0], q[2][1], hw)];
  const nY = (eN[0][1] + eN[1][1]) / 2, sY = (eS[0][1] + eS[1][1]) / 2;
  const back = nY < sY ? eN : eS, front = nY < sY ? eS : eN;
  ctx.strokeStyle = "rgba(40,28,20,.6)";
  ctx.lineWidth = lw;
  poly(ctx, [back[0], back[1], ridge[1], ridge[0]]);
  ctx.fillStyle = rgb(shade(roof, -0.3));
  ctx.fill(); ctx.stroke();
  for (const [a, c, r] of [[eN[0], eS[0], ridge[0]], [eN[1], eS[1], ridge[1]]]) { // gable ends
    poly(ctx, [a, c, r]);
    ctx.fillStyle = rgb(shade(wall, -0.14));
    ctx.fill(); ctx.stroke();
  }
  poly(ctx, [front[0], front[1], ridge[1], ridge[0]]);
  ctx.fillStyle = rgb(roof);
  ctx.fill(); ctx.stroke();
  if (chimney) {
    const c0 = f.toW(u + w * 0.75, v + d * 0.4);
    const p0 = P(c0[0], c0[1], hw + rh * 0.7), cw = w * 0.1;
    ctx.fillStyle = "#8a6a58";
    ctx.fillRect(p0[0] - cw / 2, p0[1] - rh * 0.55, cw, rh * 0.55);
    ctx.strokeRect(p0[0] - cw / 2, p0[1] - rh * 0.55, cw, rh * 0.55);
  }
}

function tree(ctx, x, y, r, tint = 0) {
  ctx.fillStyle = "rgba(28,44,18,.24)";
  ctx.beginPath(); ctx.ellipse(x + r * 0.75, y + r * 0.1, r * 1.05, r * 0.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = tint ? "#3f7a3a" : "#4c8a38";
  ctx.beginPath(); ctx.arc(x, y - r * 0.6, r, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = tint ? "#56984a" : "#68a448";
  ctx.beginPath(); ctx.arc(x - r * 0.25, y - r * 0.85, r * 0.62, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "rgba(196,236,150,.45)";
  ctx.beginPath(); ctx.arc(x - r * 0.4, y - r * 1.02, r * 0.26, 0, Math.PI * 2); ctx.fill();
}

/** The buildings of one tile, back to front. frame: the city's grid (cityFrame). */
export function drawBuildings(ctx, tile, T, s, seed = 0, landmark = null, cityPop = 1e6, clear = null, frame = null, city = null) {
  const st = STYLE[tile.t] || STYLE.residential;
  if (T * s < 24) return;
  city = city || { tile_km: T, tiles: [tile] };
  const f = frame || cityFrame(city);
  const b = blockKm(s);
  const zoomOut = b / STREET_KM;
  const H = (km) => km * Math.min(2, Math.sqrt(zoomOut)); // zoomed out a block stands for several: taller
  const px = (v) => v / s;
  const lw = px(0.6);
  const lane = Math.max(px(b * s < 22 ? 1.2 : 2.2), Math.min(b * 0.13, 0.03)) / 2 + px(1.5);
  const dens = Math.max(0.15, Math.min(1, (tile.den || 500) / 2500));
  const big = Math.max(0.12, Math.min(1, (Math.log10(cityPop) - 4.6) / 2.1));
  const items = [];
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy]) => f.toL(tile.x + (dx * T) / 2, tile.y + (dy * T) / 2));
  const k0 = Math.floor(Math.min(...corners.map((c) => c[0])) / b), k1 = Math.ceil(Math.max(...corners.map((c) => c[0])) / b);
  const l0 = Math.floor(Math.min(...corners.map((c) => c[1])) / b), l1 = Math.ceil(Math.max(...corners.map((c) => c[1])) / b);
  const yOf = (pts) => Math.max(...pts.map((p) => p[1]));
  for (let k = k0; k < k1; k++) for (let l = l0; l < l1; l++) {
    const u0 = k * b + lane, v0 = l * b + lane, bw = b - 2 * lane;
    const [cx, cy] = f.toW(u0 + bw / 2, v0 + bw / 2);
    if (Math.abs(cx - tile.x) > T / 2 || Math.abs(cy - tile.y) > T / 2) continue; // the next tile's block
    if (!builtAt(city, cx, cy) || (st.airfield && onAirfield(tile, T, cx, cy))) continue;
    // a real highway, railway or arterial through the block's middle: the block stays open; otherwise each building
    // is checked on its own (ok), so only the ones a real road crosses are left out
    if (clear && !clear(cx, cy, bw * 0.12)) continue;
    const ok = (pts) => {
      if (!clear) return true;
      const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length, my = pts.reduce((a, p) => a + p[1], 0) / pts.length;
      const rad = Math.max(...pts.map((p) => Math.hypot(p[0] - mx, p[1] - my)));
      return clear(mx, my, rad * 0.9);
    };
    const r = (salt) => hash01(k * 7919 + l * 104729 + 13, salt);
    const kind = st.kind;
    if (kind === "park" ? r(5) < 0.8 : r(5) < 0.06) {
      if (b * s >= 16) {
        const n = b * s >= 40 ? 7 : 4;
        for (let q = 0; q < n; q++) {
          const [tx, ty] = f.toW(u0 + (0.12 + r(10 + q) * 0.76) * bw, v0 + (0.12 + r(20 + q) * 0.76) * bw);
          items.push({ y: ty, draw: () => tree(ctx, tx, ty, Math.max(px(2.6), bw * (0.06 + r(30 + q) * 0.04)), q % 2) });
        }
      }
      continue;
    }
    if (kind === "tower" || kind === "midrise") {
      const dc = Math.hypot(cx - tile.x, cy - tile.y) / (T / 2);
      const core = kind === "tower" ? Math.max(0, 1 - dc * 1.1) : 0.1;
      const tall = kind === "tower" && r(4) < (0.3 + core * 0.6) * big;
      const n = tall ? 1 : r(3) < 0.5 ? 2 : 4;
      for (let q = 0; q < n; q++) {
        const g = n === 4 ? 2 : n;
        const w = (bw / g) * (n === 1 ? 0.62 : 0.78), d = (n === 4 ? bw / 2 : bw) * (n === 1 ? 0.62 : 0.7);
        const u = u0 + (n === 1 ? (bw - w) * (0.2 + r(6) * 0.6) : (q % g) * (bw / g) + (bw / g - w) / 2);
        const v = v0 + (n === 4 ? Math.floor(q / 2) * (bw / 2) + (bw / 2 - d) / 2 : (bw - d) * (0.2 + r(7 + q) * 0.6));
        const h = tall ? H(0.05 + big * (0.05 + core ** 1.3 * (0.15 + r(8) * 0.5)))
          : H(0.012 + r(9 + q) * (0.015 + 0.035 * dens * (kind === "tower" ? 1 : 0.7)));
        const glass = tall ? r(11) < 0.7 : r(11 + q) < 0.2;
        const wall = glass ? pick(GLASS, r(12 + q)) : pick(BRICK, r(12 + q));
        const q4 = [f.toW(u, v), f.toW(u + w, v), f.toW(u + w, v + d), f.toW(u, v + d)];
        if (!ok(q4)) continue;
        items.push({ y: yOf(q4), draw: () => box(ctx, q4, h, wall, shade(wall, 0.3), lw, { windows: h * s > 18 ? px(4) : 0, unit: h * s > 10 }) });
      }
      if (b * s >= 22 && r(30) < 0.45) {
        const [tx, ty] = f.toW(u0 + bw * 0.92, v0 + bw * 0.95);
        items.push({ y: ty, draw: () => tree(ctx, tx, ty, Math.max(px(2.2), bw * 0.06)) });
      }
    } else if (kind === "houses") {
      if (r(4) < st.apts * dens * 2.4) { // a low apartment block
        const q4 = [f.toW(u0 + bw * 0.12, v0 + bw * 0.2), f.toW(u0 + bw * 0.88, v0 + bw * 0.2), f.toW(u0 + bw * 0.88, v0 + bw * 0.75), f.toW(u0 + bw * 0.12, v0 + bw * 0.75)];
        const wall = pick(BRICK, r(5));
        const roof = pick([[178, 104, 84], [118, 128, 146], [150, 124, 102], [196, 186, 168]], r(6));
        if (ok(q4)) items.push({ y: yOf(q4), draw: () => box(ctx, q4, H(0.022), wall, roof, lw, { windows: px(4), unit: true }) });
        continue;
      }
      // houses on their lots along both long sides of the block; back-yard trees between the rows
      const per = b * s >= 64 ? 5 : b * s >= 40 ? 4 : b * s >= 24 ? 3 : 2;
      const lotW = bw / per;
      const rowD = bw * 0.26;
      for (const side of [0, 1]) {
        for (let q = 0; q < per; q++) {
          if (r(40 + side * 9 + q) < 0.08) continue;
          const w = lotW * (0.58 + r(50 + q + side * 5) * 0.16), d = rowD * (0.8 + r(55 + q + side * 5) * 0.2);
          const u = u0 + q * lotW + (lotW - w) / 2;
          const v = side ? v0 + bw - d - bw * 0.06 : v0 + bw * 0.06;
          const wall = pick(WALLS, r(60 + q + side * 7)), roof = pick(ROOFS, r(70 + q + side * 7));
          const hw = H(0.005 + r(80 + q) * 0.003), rh = Math.min(w, d) * 0.5;
          const turn = r(85 + q + side) < 0.25; // some houses turned end-on to the street
          if (!ok([f.toW(u, v), f.toW(u + w, v), f.toW(u + w, v + d), f.toW(u, v + d)])) continue;
          const yy = yOf([f.toW(u, v + d), f.toW(u + w, v + d)]);
          items.push({ y: yy, draw: () => (turn
            ? house(ctx, f, u + w * 0.15, v - d * 0.1, w * 0.7, d * 1.2, hw, Math.min(w * 0.7, d) * 0.5, wall, roof, lw, r(90 + q) < 0.3)
            : house(ctx, f, u, v, w, d, hw, rh, wall, roof, lw, r(90 + q) < 0.35)) });
        }
      }
      if (b * s >= 20) {
        const nt = b * s >= 40 ? 3 : 2;
        for (let q = 0; q < nt; q++) {
          if (r(95 + q) < 0.3) continue;
          const [tx, ty] = f.toW(u0 + bw * (0.1 + (q + r(97 + q) * 0.8) / nt * 0.85), v0 + bw * (0.46 + r(99 + q) * 0.1));
          items.push({ y: ty, draw: () => tree(ctx, tx, ty, Math.max(px(2.4), bw * (0.06 + r(101 + q) * 0.035)), q % 2) });
        }
      }
    } else if (kind === "sheds" || kind === "port") {
      const w = bw * (0.6 + r(4) * 0.3), d = bw * (0.5 + r(5) * 0.3);
      const u = u0 + (bw - w) / 2, v = v0 + (bw - d) / 2;
      const q4 = [f.toW(u, v), f.toW(u + w, v), f.toW(u + w, v + d), f.toW(u, v + d)];
      if (!ok(q4)) continue;
      const wall = pick([[214, 208, 196], [198, 204, 210], [222, 206, 178]], r(6));
      const hh = H(0.01 + r(12) * 0.006);
      items.push({ y: yOf(q4), draw: () => {
        box(ctx, q4, hh, wall, [182, 188, 192], lw);
        if (b * s >= 22) { // a sawtooth roof: lit strips across it
          ctx.strokeStyle = "rgba(244,248,250,.85)";
          ctx.lineWidth = px(1.3);
          ctx.beginPath();
          for (let i = 1; i < 6; i++) {
            const a = f.toW(u + (w * i) / 6, v), c = f.toW(u + (w * i) / 6, v + d);
            const pa = P(a[0], a[1], hh), pc = P(c[0], c[1], hh);
            ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pc[0], pc[1]);
          }
          ctx.stroke();
        }
      } });
      if (r(7) < 0.25) { // a storage tank
        const [tx, ty] = f.toW(u0 + bw * 0.14, v0 + bw * 0.86);
        const rr = bw * 0.09, th = H(0.009);
        items.push({ y: ty, draw: () => {
          ctx.fillStyle = "rgba(28,34,20,.2)"; ctx.beginPath(); ctx.ellipse(tx + th * 0.5, ty + rr * 0.1, rr * 1.1, rr * 0.5, 0, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = "#cfcac0"; ctx.fillRect(tx - rr, ty - th, rr * 2, th);
          ctx.beginPath(); ctx.ellipse(tx, ty - th, rr, rr * 0.45, 0, 0, Math.PI * 2); ctx.fillStyle = "#f0ece4"; ctx.fill();
          ctx.strokeStyle = "rgba(40,32,26,.5)"; ctx.lineWidth = lw; ctx.stroke();
        } });
      }
      if (r(8) < 0.12 && b * s >= 22) { // a chimney stack
        const [tx, ty] = f.toW(u0 + bw * 0.85, v0 + bw * 0.15);
        const cw = bw * 0.05, chh = H(0.04);
        items.push({ y: ty, draw: () => {
          ctx.fillStyle = "#9a6a54"; ctx.fillRect(tx - cw / 2, ty - chh, cw, chh);
          ctx.fillStyle = "#e8e4dc"; ctx.fillRect(tx - cw / 2, ty - chh, cw, chh * 0.12);
          ctx.strokeStyle = "rgba(40,32,26,.55)"; ctx.lineWidth = lw; ctx.strokeRect(tx - cw / 2, ty - chh, cw, chh);
        } });
      }
      if (kind === "port" && r(9) < 0.6) { // stacked containers
        const C = [[196, 72, 52], [52, 112, 170], [220, 170, 60], [72, 140, 90]];
        for (let q = 0; q < 4; q++) {
          const qq = [f.toW(u0 + bw * (0.08 + q * 0.22), v0 + bw * 0.86), f.toW(u0 + bw * (0.25 + q * 0.22), v0 + bw * 0.86),
            f.toW(u0 + bw * (0.25 + q * 0.22), v0 + bw * 0.94), f.toW(u0 + bw * (0.08 + q * 0.22), v0 + bw * 0.94)];
          items.push({ y: yOf(qq), draw: () => box(ctx, qq, H(0.006), C[q], shade(C[q], 0.2), lw) });
        }
      }
    }
  }
  if (landmark && st.kind === "tower") {
    const wd = Math.min(T * 0.2, 1.4);
    const [x, y] = [tile.x + T * 0.08, tile.y + T * 0.26];
    if (builtAt(city, x, y)) {
      items.push({ y: y + 1e-6, draw: () => {
        const hgt = wd * (landmark.naturalHeight / landmark.naturalWidth);
        ctx.drawImage(landmark, x - wd / 2, y - hgt * 0.92, wd, hgt);
      } });
    }
  }
  items.sort((p, q) => p.y - q.y);
  for (const it of items) it.draw();
}
