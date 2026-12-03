// Ambient animation: small moving things that belong where they are drawn. Everything is a world-space overlay drawn
// over the cached static map each frame (z 60: over roads, sites and resources, under the city banners), and a gentle
// ~30 fps ticker keeps frames coming only while the switch is on, the tab is visible and the map is in view.
// Off by default for prefers-reduced-motion; the "Animation" switch in the Map menu turns it on or off.
//
//   * Airplanes take off from and land at the airports on the map, as often as the square root of their passengers
//     (2025 enplanements) allows: every 7 s at Pearson, up to 90 s at the quietest.
//   * Ships sail out of the ports (more often from ports that move more cargo: each authority's own tonnage) and along
//     coasts and the Great Lakes; fishing boats placed off each province in proportion to its landings (DFO), with
//     traps, trawls or seines after its most valuable species. A decorative proxy, not fleet counts.
//   * Now (activity.json, fetched when the site was built): flames and smoke at the last 24 hours' satellite fire
//     hotspots, northern lights where NOAA forecasts a chance of aurora under a dark sky, a ripple at each earthquake
//     (mining and suspected induced events in violet; blasts left out) of the last 30 days.
//   * In season: seeders and combines on cropland (spring, late summer), hikers and campfires in the most visited
//     national parks (summer). ?month=7 previews another month.
//   * Animals (whales, seals, moose, geese...) are the wildlife extension's: placed by GBIF records (ext/wildlife).
//   * Smoke rises from the coal, gas, oil and biomass plants and steam from the oil sands; spray at hydro dams, a little
//     dust at coal, potash and iron mines; wind-farm rotors turn and gas-field flares flicker. Nuclear plants stay still
//     (Canada's reactors use lake or sea water, not cooling towers).
//   * Kept sparse on purpose: a few ships at a time, light traffic.
//   * Cars and trucks drive the drawn highways, on the right; trains run the drawn rail lines.
// The moving things are drawings; where they go and how often follows the data above.

import { esc } from "../../format.js";
import { smoothRoads, roadWidths, MINOR_MIN_RPX } from "../../render/art/improvements.js";
import { airportSpot } from "../../render/art/city.js";
import { LANG, t as tt } from "../../i18n.js";
import { asset } from "../../assets.js";

const FPS = 30;
const TAU = Math.PI * 2;
const H = Math.sqrt(3) / 2;
const DIR_COS = [0, 1, 2, 3, 4, 5].map((d) => Math.cos((d * Math.PI) / 3));
const DIR_SIN = [0, 1, 2, 3, 4, 5].map((d) => Math.sin((d * Math.PI) / 3));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hash = (s) => { let h = 2166136261; for (const ch of String(s)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return (h >>> 0) / 4294967296; };
const pick = (arr) => arr[(Math.random() * arr.length) | 0];
const weighted = (pairs) => { let r = Math.random() * pairs.reduce((a, p) => a + p[1], 0); for (const [v, w] of pairs) { if ((r -= w) <= 0) return v; } return pairs[0][0]; };

const SMOKE = {
  coal_plant: { color: [70, 66, 62], rate: 0.9, size: 1.1, alpha: 0.5 },
  oil_plant: { color: [80, 74, 68], rate: 0.7, size: 1, alpha: 0.45 },
  gas_plant: { color: [210, 210, 210], rate: 0.6, size: 0.8, alpha: 0.4 },
  biomass: { color: [175, 170, 155], rate: 0.6, size: 0.85, alpha: 0.4 },
  oil_sands: { color: [228, 228, 225], rate: 0.9, size: 1.1, alpha: 0.45 }, // steam from upgraders and in-situ plants
  hydro: { color: [235, 245, 255], rate: 0.8, size: 0.6, alpha: 0.35, rise: 0.35, drift: 0.3 }, // spray below the dam
  coal_mine: { color: [120, 105, 85], rate: 0.25, size: 0.7, alpha: 0.3, rise: 0.4 }, // dust
  potash: { color: [200, 175, 165], rate: 0.2, size: 0.6, alpha: 0.3, rise: 0.4 },
  iron: { color: [150, 95, 70], rate: 0.2, size: 0.6, alpha: 0.3, rise: 0.4 },
};
// Painted sprites: top-down vehicles (rotate with the road) and ships (drawn level, flipped to their heading).
const PICS = new Map();
function pic(dir, name) {
  const key = `${dir}/${name}`;
  let im = PICS.get(key);
  if (!im) { im = new Image(); im.decoding = "async"; im.src = asset(`img/sprites/${dir}/${name}.webp`); PICS.set(key, im); }
  return im.complete && im.naturalWidth ? im : null;
}
// Length in css px at the base zoom.
// Where the funnel is along the ship (from the centre, in lengths; stern is −0.5), for the smoke.
const FUNNEL = { container: -0.34, tanker: -0.36, laker: -0.38, bulk: -0.36, cruise: -0.18, ferry: 0.05, icebreaker: 0.08, tug: 0.02 };
const SHIP_LEN = { container: 64, tanker: 66, laker: 60, bulk: 58, cruise: 62, ferry: 40, trawler: 22, lobster: 15, sailboat: 13,
  yacht: 18, tug: 13, icebreaker: 36, seiner: 20 };
const VEH = [["sedan", 4, 9], ["suv", 4, 10], ["pickup", 3, 10.5], ["minivan", 1.5, 10], ["semi", 2.5, 23], ["box_truck", 1, 13],
  ["tanker_truck", 0.6, 20], ["car_carrier", 0.3, 21], ["bus", 0.5, 17], ["school_bus", 0.3, 16], ["police", 0.2, 9.5]];
const CAR_COLORS = ["#d94a3a", "#e8e2d0", "#3b6fd1", "#2b2b2b", "#9aa3ad", "#e0b43a", "#4f9a5a"];

export function install(app) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let on = !reduce.matches;
  const w = app.w;
  const { grid } = w;
  const R = grid.R;
  const owner = w.raw.owner;
  const water = w.raw.water || w.water || [];
  const states = w.raw.states;

  // --- data ------------------------------------------------------------------------------------------------------
  let infra = null, roadAdj = null, railAdj = null, railOffset = null, activity = null, parks = [], maxEnp = 1;
  const qMonth = Number(new URLSearchParams(location.search).get("month"));
  const month = Number.isInteger(qMonth) && qMonth >= 1 && qMonth <= 12 ? qMonth - 1 : new Date().getMonth(); // ?month=7 previews July
  app.loadData("activity").then((d) => { activity = d; }, () => {});
  app.loadData("wonders").then((d) => {
    parks = (d?.wonders || []).filter((p) => p.rule === "national_park" && p.metrics?.visits > 0 && p.cell != null)
      .map((p) => ({ ...p, cells: p.cells?.length ? p.cells : [p.cell] }));
  }, () => {});
  let roadLines = null, railLines = null; // roads.json: the real road and rail lines traffic runs on (null until loaded)
  app.loadData("roads").then((d) => {
    roadLines = d?.road_lines || null; roadNet = null;
    railLines = d?.rail_lines || null; railNet = null; trains = [];
  }, () => {});
  app.loadData("infrastructure").then((d) => {
    infra = d;
    if (!d) return;
    maxEnp = Math.max(1, ...(d.airports || []).map((a) => a.enplanements || 0));
    const roadLinks = new Set();
    roadAdj = new Map();
    for (const [a, b, cls] of d.roads || []) {
      link(roadAdj, a, b, cls);
      roadLinks.add(a < b ? `${a},${b}` : `${b},${a}`);
    }
    railAdj = new Map();
    railOffset = new Map(); // "a,b" (ordered) → [vx, vy] sideways shift, the same rule as the static rail art
    for (const [a, b, tier] of d.rail || []) {
      link(railAdj, a, b, tier);
      const dd = dirTo(a, b);
      if (dd < 0) continue;
      const off = roadLinks.has(a < b ? `${a},${b}` : `${b},${a}`) ? 0.2 * R : 0;
      let px = -DIR_SIN[dd], py = DIR_COS[dd];
      if (py + 0.3 * px < 0) { px = -px; py = -py; }
      railOffset.set(`${a},${b}`, [off * px, off * py]);
      railOffset.set(`${b},${a}`, [off * px, off * py]);
    }
  }, () => {});
  function link(adj, a, b, cls) {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push({ to: b, cls });
    adj.get(b).push({ to: a, cls });
  }
  function dirTo(a, b) {
    for (let d = 0; d < 6; d++) if (grid.neighbour(a, d) === b) return d;
    return -1;
  }
  const quebecY = app.data.cities.find((c) => c.id === "421")?.y ?? Infinity;

  // Which sea a water hex belongs to: a walk through the water from seed points (Pacific off Vancouver Island, the
  // Atlantic off Nova Scotia, Hudson Bay, the Beaufort Sea, Baffin Bay); each cell takes the nearest seed by water.
  // The St. Lawrence estuary (within ~220 km of Saguenay) is its own region: belugas and minkes live there.
  const SEEDS = [["pacific", 520, 3700], ["atlantic", 5450, 4050], ["arctic", 3450, 3000], ["arctic", 1900, 1700], ["arctic", 4300, 1500]];
  const saguenay = app.data.cities.find((c) => c.id === "408");
  let seaMap = null;
  function buildSeas() {
    seaMap = new Int8Array(grid.size).fill(-1);
    const sea = (c) => c >= 0 && owner[c] < 0 && (water[c] === 1 || water[c] === 2);
    let front = [];
    SEEDS.forEach(([, x, y], k) => {
      let best = -1, bd = Infinity;
      for (let c = 0; c < grid.size; c++) if (sea(c)) { const d = Math.hypot(grid.cx(c) - x, grid.cy(c) - y); if (d < bd) { bd = d; best = c; } }
      if (best >= 0 && seaMap[best] < 0) { seaMap[best] = k; front.push(best); }
    });
    while (front.length) {
      const next = [];
      for (const c of front) for (let d = 0; d < 6; d++) { const j = grid.neighbour(c, d); if (j >= 0 && seaMap[j] < 0 && sea(j)) { seaMap[j] = seaMap[c]; next.push(j); } }
      front = next;
    }
  }
  const seaOf = new Map();
  function seaRegion(cell) {
    if (seaOf.has(cell)) return seaOf.get(cell);
    if (!seaMap) buildSeas();
    let abbr = null;
    outer: for (let r = 1; r <= 5; r++) {
      for (const c of ring(cell, r)) if (owner[c] >= 0) { abbr = states[owner[c]]?.abbr || null; break outer; }
    }
    let region = seaMap[cell] >= 0 ? SEEDS[seaMap[cell]][0] : "open";
    if (region === "atlantic" && saguenay && Math.hypot(grid.cx(cell) - saguenay.x, grid.cy(cell) - saguenay.y) < 220) region = "estuary";
    const out = { region, abbr };
    seaOf.set(cell, out);
    return out;
  }
  function ring(cell, r) {
    // cells at hex distance r (walk r steps in direction 4, then around)
    let c = cell;
    for (let k = 0; k < r; k++) { c = grid.neighbour(c, 4); if (c < 0) return []; }
    const out = [];
    for (let d = 0; d < 6; d++) {
      for (let k = 0; k < r; k++) {
        out.push(c);
        c = grid.neighbour(c, d);
        if (c < 0) return out;
      }
    }
    return out;
  }
  const isWater = (c) => c >= 0 && owner[c] < 0 && water[c] > 0;

  // --- agent state (declared before the switch: restoring it from the URL calls reset() right away) ------------
  let ships = [], smoke = [], cars = [], trains = [], steam = [], fireSmoke = [], machines = [], walkers = [];
  let lastT = 0, busy = true;
  const smokeClock = new Map();
  function reset() { ships = []; smoke = []; cars = []; trains = []; steam = []; fireSmoke = []; machines = []; walkers = []; smokeClock.clear(); }

  // --- ticker ----------------------------------------------------------------------------------------------------
  let raf = 0, lastTick = 0;
  const active = () => on && !document.hidden;
  function tick(now) {
    raf = 0;
    if (!active()) return;
    const every = busy ? 1000 / FPS - 2 : 700; // nothing in view: just look again now and then
    if (now - lastTick >= every) { lastTick = now; (app.requestAnim || app.requestDraw)(); }
    raf = requestAnimationFrame(tick);
  }
  const kick = () => { if (!raf && active()) raf = requestAnimationFrame(tick); };
  document.addEventListener("visibilitychange", kick);
  reduce.addEventListener?.("change", () => { if (reduce.matches && on) { on = false; reset(); } });

  app.ui.addMapToggle({
    id: "motion", label: "Animation", icon: "t-trade", default: !reduce.matches,
    title: "Planes, ships, whales, smoke, traffic and trains moving where they belong on the map (decoration, not data)",
    get: () => on,
    set: (v) => { on = !!v; if (!on) reset(); kick(); app.requestDraw(); },
  });

  // --- agents ----------------------------------------------------------------------------------------------------

  function view(cam) {
    const s = cam.scale;
    return { s, x0: cam.x - cam.w / 2 / s, x1: cam.x + cam.w / 2 / s, y0: cam.y - cam.h / 2 / s, y1: cam.y + cam.h / 2 / s, Rpx: R * s };
  }
  // Visible cells passing a test, cached per view (the spawners ask often; the view changes rarely).
  const cellCache = new Map();
  function cachedCells(v, key, test) {
    const sig = `${key}|${Math.round(v.x0)},${Math.round(v.y0)},${Math.round(v.x1)},${Math.round(v.y1)}`;
    let hit = cellCache.get(key);
    if (!hit || hit.sig !== sig) { hit = { sig, cells: visibleCells(v, test) }; cellCache.set(key, hit); }
    return hit.cells;
  }
  const inView = (v, x, y, pad = 0) => x > v.x0 - pad && x < v.x1 + pad && y > v.y0 - pad && y < v.y1 + pad;
  function visibleCells(v, test) {
    const out = [];
    const c0 = Math.max(0, Math.floor(v.x0 / grid.W) - 1), c1 = Math.min(grid.cols - 1, Math.ceil(v.x1 / grid.W) + 1);
    const r0 = Math.max(0, Math.floor(v.y0 / (1.5 * R)) - 1), r1 = Math.min(grid.rows - 1, Math.ceil(v.y1 / (1.5 * R)) + 1);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) { const i = r * grid.cols + c; if (test(i)) out.push(i); }
    return out;
  }

  app.registerOverlay({
    id: "ambient", z: 60, space: "world", snapshot: false, live: true,
    draw(ctx, cam) {
      if (!active()) return;
      kick();
      const t = performance.now() / 1000;
      const dt = clamp(t - (lastT || t), 0, 0.1);
      lastT = t;
      const v = view(cam);
      if (v.Rpx < 2.5) { busy = false; return; }
      const n0 = ships.length + smoke.length + cars.length + trains.length;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      drawShips(ctx, v, dt);
      if (infra && app.mapArt?.on?.roads !== false) drawTraffic(ctx, v, dt);
      if (infra && app.mapArt?.on?.rail !== false) drawTrains(ctx, v, dt);
      drawSmoke(ctx, v, t, dt);
      const live = activity ? drawLive(ctx, v, t, dt) : 0;
      const land = drawFarmsAndParks(ctx, v, t, dt);
      const planes = infra && app.mapArt?.on?.hubs !== false ? drawPlanes(ctx, v, t) : 0;
      busy = planes + live + land + n0 + ships.length + smoke.length + cars.length + trains.length > 0;
    },
  });
  kick();
  app.ambient = {
    get counts() { return { ships: ships.length, smoke: smoke.length, cars: cars.length, trains: trains.length }; },
  };

  // --- airplanes -------------------------------------------------------------------------------------------------
  // Seconds between a plane's takeoff and the next landing: 7 s at the busiest airport (Toronto Pearson), longer as
  // the square root of the passengers (2025 enplanements, Statistics Canada) falls; at most 90 s.
  const periodOf = (a) => (a.enplanements > 0 ? clamp(7 * Math.sqrt(maxEnp / a.enplanements), 7, 90) : 60);
  const RUNWAY = -0.42; // the airport glyph's runway angle (render/art/improvements.js paintAirport)
  function drawPlanes(ctx, v, t) {
    let n = 0;
    for (const it of app.mapArt?.model?.airports || []) {
      const a = it.data;
      if (!a?.hub || !Number.isFinite(it.x) || v.Rpx < (it.minRpx ?? 10) || !inView(v, it.x, it.y, 120)) continue;
      const P = periodOf(a);
      // an airport built into a city tile: its runway there, along the tile's street axis
      let spot = null;
      if (it.onTile && !app.realGeo?.active(v.Rpx)) {
        const b = Math.round(Math.log2(v.Rpx) * 4);
        if (it._spotB !== b) { it._spot = airportSpot(it.onTile, R, v.Rpx); it._spotB = b; }
        spot = it._spot;
      }
      const ax = spot ? grid.cx(it.onTile.cell) + spot.x : it.x, ay = spot ? grid.cy(it.onTile.cell) + spot.y : it.y;
      const runway = spot ? spot.ang : RUNWAY;
      const tt = t + hash(a.id) * P;
      const k = Math.floor(tt / P), u = tt - k * P;
      const D = Math.min(P * 0.85, 8);
      if (u > D) continue;
      n++;
      const p = u / D;
      const takeoff = k % 2 === 0;
      const end = hash(a.id + k) < 0.5 ? 0 : Math.PI; // either end of the runway, depending on the wind
      const hd = runway + end;
      const dist = 90 * (takeoff ? p * p : (1 - p) * (1 - p));
      const alt = takeoff ? p : 1 - p;
      const x = ax + Math.cos(hd) * dist, y = ay + Math.sin(hd) * dist;
      const fade = takeoff ? clamp((1 - p) * 4, 0, 1) : clamp(p * 4, 0, 1);
      const size = (7 + 7 * alt) * clamp(v.Rpx / 18, 0.6, 1.5) / v.s;
      const dir = takeoff ? hd : hd + Math.PI;
      ctx.globalAlpha = 0.35 * fade; // shadow on the ground, further off the higher it flies
      plane(ctx, x + alt * size * 1.4, y + alt * size * 1.8, dir, size * 0.95, "#000", null);
      ctx.globalAlpha = fade;
      plane(ctx, x, y, dir, size, "#f4f1ea", "rgba(20,24,30,.85)", v.s);
    }
    ctx.globalAlpha = 1;
    return n;
  }
  function plane(ctx, x, y, ang, L, fill, stroke, s = 1) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    ctx.beginPath();
    ctx.moveTo(L * 0.5, 0);
    ctx.quadraticCurveTo(L * 0.44, -L * 0.07, L * 0.3, -L * 0.07);
    ctx.lineTo(L * 0.06, -L * 0.07);
    ctx.lineTo(-L * 0.12, -L * 0.48);
    ctx.lineTo(-L * 0.22, -L * 0.48);
    ctx.lineTo(-L * 0.1, -L * 0.07);
    ctx.lineTo(-L * 0.36, -L * 0.07);
    ctx.lineTo(-L * 0.46, -L * 0.22);
    ctx.lineTo(-L * 0.52, -L * 0.22);
    ctx.lineTo(-L * 0.48, 0);
    ctx.lineTo(-L * 0.52, L * 0.22);
    ctx.lineTo(-L * 0.46, L * 0.22);
    ctx.lineTo(-L * 0.36, L * 0.07);
    ctx.lineTo(-L * 0.1, L * 0.07);
    ctx.lineTo(-L * 0.22, L * 0.48);
    ctx.lineTo(-L * 0.12, L * 0.48);
    ctx.lineTo(L * 0.06, L * 0.07);
    ctx.lineTo(L * 0.3, L * 0.07);
    ctx.quadraticCurveTo(L * 0.44, L * 0.07, L * 0.5, 0);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 0.8 / s; ctx.stroke(); }
    ctx.restore();
  }

  // --- ships -----------------------------------------------------------------------------------------------------
  const shipWater = (c) => isWater(c) && (water[c] === 3 || (water[c] === 2 && ["pacific", "atlantic", "estuary"].includes(seaRegion(c).region)));
  // On the real map a ship also keeps to the real water (the sea and lakes the map draws), not just to water hexes.
  const realWet = (x, y) => !app.realGeo?.active(R * app.cam.scale) || app.realGeo.isWater(x, y);
  function clearLine(x0, y0, x1, y1) {
    const n = Math.max(8, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (R * 0.04))); // dense enough to catch a corner
    for (let k = 1; k <= n; k++) {
      const x = x0 + ((x1 - x0) * k) / n, y = y0 + ((y1 - y0) * k) / n;
      if (!shipWater(grid.cellAt(x, y))) return false;
      if ((k % 3 === 0 || k === n) && !realWet(x, y)) return false;
    }
    return true;
  }
  // What kind of ship: lakers and small craft on the Great Lakes; container ships, bulk carriers, tankers and tugs out
  // of the sea ports; cruise ships, sailboats and yachts only from May to October; icebreakers in winter in the Gulf,
  // the St. Lawrence and the Arctic; ferries everywhere there is traffic.
  const SUMMER = month >= 4 && month <= 9, WINTER = month >= 11 || month <= 3;
  function shipKind(lake, port, c) {
    if (lake) return weighted([["laker", 4], ["ferry", 1], ["tug", 0.5], ["sailboat", SUMMER ? 2 : 0], ["yacht", SUMMER ? 1 : 0]]);
    const region = seaRegion(c).region;
    if (port) return weighted([["container", port.tons > 2e7 ? 3 : 0.5], ["bulk", 3], ["tanker", 2], ["tug", 1], ["ferry", 1],
      ["cruise", SUMMER && port.tons > 5e6 ? 1.5 : 0], ["icebreaker", WINTER && region !== "pacific" ? 0.8 : 0]]);
    return weighted([["ferry", 2], ["bulk", 1], ["tanker", 1], ["container", 1], ["sailboat", SUMMER ? 1.5 : 0], ["yacht", SUMMER ? 0.8 : 0],
      ["icebreaker", WINTER && (region === "estuary" || region === "arctic") ? 1.5 : 0], ["cruise", SUMMER ? 0.5 : 0]]);
  }
  // Gear after each province's most valuable species (DFO landed value): traps for lobster and crab, trawls for
  // groundfish, seines for herring and other pelagics; otherwise a generic boat.
  const GEAR = { Lobster: "trap", "Snow crab": "trap", "Other crabs": "trap", Herring: "seiner", Mackerel: "seiner", Capelin: "seiner",
    Cod: "trawler", Haddock: "trawler", Hake: "trawler", Pollock: "trawler", "Redfish spp.": "trawler", "Greenland halibut/turbot": "trawler", Shrimp: "trawler" };
  function fishingSpot(cells) {
    const prov = activity?.fishing?.provinces;
    if (!prov) return null;
    const p = weighted(Object.entries(prov).map(([k, f]) => [k, f.tonnes]));
    const here = cells.filter((c) => water[c] !== 3 && seaRegion(c).abbr === p);
    if (!here.length) return null; // that coast is not in view: no boat this time
    return { cell: pick(here), gear: GEAR[prov[p].top_species] || "generic", prov: p };
  }
  // The next leg: a point 3 to 5 hexes on, through clear water, keeping as close to the current course as it can
  // (ships hold a course; they don't wander).
  function newLeg(sh) {
    const here = grid.cellAt(sh.x, sh.y);
    let best = null, bd = Infinity;
    for (const r of [4, 3, 5, 2]) {
      for (const c of ring(here, r)) {
        if (!shipWater(c)) continue;
        const tx = grid.cx(c), ty = grid.cy(c);
        const turn = sh.ang == null ? Math.random() : Math.abs(Math.atan2(Math.sin(Math.atan2(ty - sh.y, tx - sh.x) - sh.ang), Math.cos(Math.atan2(ty - sh.y, tx - sh.x) - sh.ang)));
        const score = turn + Math.random() * 0.35;
        if (score < bd && clearLine(sh.x, sh.y, tx, ty)) { bd = score; best = [tx, ty]; }
      }
      if (best && bd < 1.2) break;
    }
    if (!best) return false;
    [sh.tx, sh.ty] = best;
    return true;
  }
  function drawShips(ctx, v, dt) {
    if (v.Rpx < 6) { ships = []; return; }
    const pad = 4 * R;
    ships = ships.filter((sh) => sh.life > 0 && inView(v, sh.x, sh.y, pad));
    const cells = ships.length < 3 && Math.random() < 0.1 ? cachedCells(v, "ship", shipWater) : null;
    const want = cells ? clamp(Math.round(cells.length / 18), 0, 7) : ships.length;
    if (cells && cells.length && ships.length < want) {
      // most ships start at a port in view, the rest anywhere on the water
      // Ships leave a port in view as often as the square root of its cargo tonnage (each authority's own figure);
      // ports without a verified total only send ships when no port with one is in view.
      const ports = (infra?.ports || []).filter((p) => inView(v, p.x, p.y));
      const known = ports.filter((p) => p.tons > 0);
      const fromPort = ports.length && Math.random() < 0.5 ? (known.length ? weighted(known.map((p) => [p, Math.sqrt(p.tons)])) : pick(ports)) : null;
      // Fishing boats: a province picked in proportion to its landings (DFO), then open water off its coast in view.
      const fish = !fromPort && Math.random() < 0.35 ? fishingSpot(cells) : null;
      let start = fromPort ? ring(fromPort.cell, 1).concat(ring(fromPort.cell, 2)).filter(shipWater) : fish ? [fish.cell] : cells;
      if (!start.length) start = cells;
      const c = pick(start);
      const lake = water[c] === 3;
      const sh = { x: grid.cx(c), y: grid.cy(c), life: 40 + Math.random() * 60,
        ok: realWet(grid.cx(c), grid.cy(c)),
        kind: fish ? ({ trap: "lobster", trawler: "trawler", seiner: "seiner" }[fish.gear] || "trawler") : shipKind(lake, fromPort, c),
        speed: 0 };
      if (fish) sh.gear = fish.gear;
      sh.speed = ({ container: 7, tanker: 6, laker: 6, bulk: 6, cruise: 7, ferry: 8, icebreaker: 5, tug: 5, yacht: 7, sailboat: 4,
        trawler: 5, lobster: 5, seiner: 5 }[sh.kind] || 6) * (0.8 + Math.random() * 0.4);
      if (sh.ok && newLeg(sh)) ships.push(sh);
    }
    for (const sh of ships) {
      sh.life -= dt;
      const dx = sh.tx - sh.x, dy = sh.ty - sh.y, d = Math.hypot(dx, dy);
      if (d < 3) { if (!newLeg(sh)) sh.life = 0; continue; }
      // turn gently toward the next point, then sail along the heading
      const want = Math.atan2(dy, dx);
      if (sh.ang == null) sh.ang = want;
      const diff = Math.atan2(Math.sin(want - sh.ang), Math.cos(want - sh.ang));
      sh.ang += clamp(diff, -0.5 * dt, 0.5 * dt);
      const step = Math.min(d, sh.speed * 0.5 * dt * (Math.abs(diff) > 1 ? 0.5 : 1)); // half the old pace; slower in a turn
      const nx = sh.x + Math.cos(sh.ang) * step, ny = sh.y + Math.sin(sh.ang) * step;
      if (shipWater(grid.cellAt(nx, ny)) && realWet(nx, ny)) { sh.x = nx; sh.y = ny; } else if (!newLeg(sh)) sh.life = 0;
      ship(ctx, sh, v);
    }
  }
  function ship(ctx, sh, v) {
    const im = pic("ships", `top_${sh.kind}`);
    if (im) {
      // A ship seen from above, turned to its heading, rolling a little; its wake is a trail of foam it leaves behind,
      // with a bow wave, and big ships smoke from the funnel.
      const Lpx = SHIP_LEN[sh.kind] || 30;
      const L = Lpx * clamp(v.Rpx / 22, 0.6, 1.8) / v.s;
      const H = (L * im.naturalHeight) / im.naturalWidth;
      const t = performance.now() / 1000;
      // foam: drop a puff at the stern every so often; puffs spread and fade
      sh.foam = sh.foam || [];
      if (!sh.lastFoam || t - sh.lastFoam > 0.12) {
        sh.lastFoam = t;
        sh.foam.push({ x: sh.x - Math.cos(sh.ang) * L * 0.5, y: sh.y - Math.sin(sh.ang) * L * 0.5, t0: t, ang: sh.ang });
      }
      sh.foam = sh.foam.filter((f) => t - f.t0 < 3.2);
      for (const f of sh.foam) {
        const q = (t - f.t0) / 3.2, spread = H * (0.3 + q * 0.9);
        const px = -Math.sin(f.ang), py = Math.cos(f.ang);
        ctx.fillStyle = `rgba(240,248,255,${0.35 * (1 - q)})`;
        for (const side of [-1, 1]) { ctx.beginPath(); ctx.ellipse(f.x + px * spread * side * 0.5, f.y + py * spread * side * 0.5, H * (0.07 + q * 0.12), H * (0.05 + q * 0.06), f.ang, 0, TAU); ctx.fill(); }
        ctx.fillStyle = `rgba(225,240,250,${0.35 * (1 - q)})`;
        ctx.beginPath(); ctx.ellipse(f.x, f.y, H * (0.1 + q * 0.15), H * (0.06 + q * 0.08), f.ang, 0, TAU); ctx.fill();
      }
      ctx.save();
      ctx.translate(sh.x, sh.y);
      ctx.rotate(sh.ang);
      // bow wave
      ctx.strokeStyle = `rgba(245,250,255,${0.55 + 0.2 * Math.sin(t * 5 + sh.x)})`; ctx.lineWidth = H * 0.08;
      ctx.beginPath(); ctx.moveTo(L * 0.5, 0); ctx.quadraticCurveTo(L * 0.35, -H * 0.75, L * 0.15, -H * 0.85); ctx.moveTo(L * 0.5, 0); ctx.quadraticCurveTo(L * 0.35, H * 0.75, L * 0.15, H * 0.85); ctx.stroke();
      ctx.fillStyle = "rgba(10,30,50,.28)"; // shadow on the water
      ctx.beginPath(); ctx.ellipse(H * 0.12, H * 0.18, L * 0.5, H * 0.45, 0, 0, TAU); ctx.fill();
      ctx.scale(1, 1 + Math.sin(t * 1.3 + sh.x) * 0.025); // roll
      ctx.drawImage(im, -L / 2, -H / 2, L, H);
      ctx.restore();
      if (FUNNEL[sh.kind] != null) { // smoke from the funnel, drifting aft
        const fx = sh.x + Math.cos(sh.ang) * L * FUNNEL[sh.kind], fy = sh.y + Math.sin(sh.ang) * L * FUNNEL[sh.kind];
        for (let j = 0; j < 4; j++) {
          const q = ((t * 0.5 + j / 4) % 1);
          ctx.fillStyle = `rgba(120,120,125,${0.3 * (1 - q)})`;
          ctx.beginPath(); ctx.arc(fx - Math.cos(sh.ang) * L * q * 0.5 + q * H * 0.6, fy - Math.sin(sh.ang) * L * q * 0.5 - q * H * 1.2, H * (0.12 + q * 0.35), 0, TAU); ctx.fill();
        }
      }
      return;
    }
    const L = ({ cargo: 13, freighter: 14, ferry: 10, fishing: 7, sail: 6 }[sh.kind]) * clamp(v.Rpx / 22, 0.6, 1.5) / v.s;
    ctx.save();
    ctx.translate(sh.x, sh.y);
    ctx.rotate(sh.ang);
    // wake
    ctx.strokeStyle = "rgba(235,245,255,.55)";
    ctx.lineWidth = 1 / v.s;
    ctx.beginPath();
    ctx.moveTo(-L * 0.5, -L * 0.12); ctx.lineTo(-L * 1.9, -L * 0.45);
    ctx.moveTo(-L * 0.5, L * 0.12); ctx.lineTo(-L * 1.9, L * 0.45);
    ctx.stroke();
    const hull = { cargo: "#8c2f2a", freighter: "#3f3a36", ferry: "#f1efe8", fishing: "#2f5f8a", sail: "#f6f4ee" }[sh.kind];
    ctx.beginPath();
    ctx.moveTo(L * 0.5, 0);
    ctx.lineTo(L * 0.3, -L * 0.17);
    ctx.lineTo(-L * 0.5, -L * 0.17);
    ctx.lineTo(-L * 0.5, L * 0.17);
    ctx.lineTo(L * 0.3, L * 0.17);
    ctx.closePath();
    ctx.fillStyle = hull;
    ctx.fill();
    ctx.strokeStyle = "rgba(10,14,20,.8)";
    ctx.lineWidth = 0.7 / v.s;
    ctx.stroke();
    if (sh.kind === "cargo") { // container stacks
      const cols = ["#d8a03a", "#3a7fc0", "#c9483a", "#5a9a5a"];
      for (let k = 0; k < 4; k++) { ctx.fillStyle = cols[k]; ctx.fillRect(-L * 0.38 + k * L * 0.17, -L * 0.11, L * 0.14, L * 0.22); }
    } else if (sh.kind === "freighter") { // a laker: long deck, bridge at the stern
      ctx.fillStyle = "#e9e4d6"; ctx.fillRect(-L * 0.47, -L * 0.12, L * 0.14, L * 0.24);
    } else if (sh.kind === "ferry") {
      ctx.fillStyle = "#2c5fa0"; ctx.fillRect(-L * 0.35, -L * 0.1, L * 0.55, L * 0.2);
    } else if (sh.kind === "fishing") {
      ctx.fillStyle = "#f2efe6"; ctx.fillRect(L * 0.05, -L * 0.1, L * 0.22, L * 0.2); // wheelhouse forward
      if (sh.gear === "trap") { // traps stacked on the stern
        ctx.fillStyle = "#c9a040"; for (let k = 0; k < 3; k++) ctx.fillRect(-L * 0.42 + k * L * 0.13, -L * 0.09, L * 0.1, L * 0.18);
      } else if (sh.gear === "trawler") { // stern gantry and warps to the net
        ctx.strokeStyle = "#e0a020"; ctx.lineWidth = 0.9 / v.s; ctx.beginPath(); ctx.moveTo(-L * 0.45, -L * 0.17); ctx.lineTo(-L * 0.45, L * 0.17); ctx.stroke();
        ctx.strokeStyle = "rgba(240,240,230,.6)"; ctx.lineWidth = 0.6 / v.s; ctx.beginPath(); ctx.moveTo(-L * 0.5, -L * 0.1); ctx.lineTo(-L * 1.6, -L * 0.05); ctx.moveTo(-L * 0.5, L * 0.1); ctx.lineTo(-L * 1.6, L * 0.05); ctx.stroke();
      } else if (sh.gear === "seiner") { // seiner: a ring of net floats beside it
        ctx.fillStyle = "#f0c040"; for (let k = 0; k < 10; k++) { const a = (k / 10) * TAU; ctx.beginPath(); ctx.arc(-L * 0.9 + Math.cos(a) * L * 0.5, Math.sin(a) * L * 0.5, L * 0.04, 0, TAU); ctx.fill(); }
      }
    } else if (sh.kind === "sail") {
      ctx.fillStyle = "rgba(255,255,255,.95)";
      ctx.beginPath(); ctx.moveTo(L * 0.25, 0); ctx.lineTo(-L * 0.3, -L * 0.55); ctx.lineTo(-L * 0.3, 0); ctx.closePath(); ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // --- smoke -----------------------------------------------------------------------------------------------------
  function drawSmoke(ctx, v, t, dt) {
    const hits = app.resourceHits?.() || [];
    if (!app.state.showResources || v.Rpx < 5) { smoke = []; return; }
    for (const h of hits) {
      const st = SMOKE[h.item?.type];
      if (!st || !inView(v, h.x, h.y, 20)) continue;
      const key = h.item;
      const next = smokeClock.get(key) ?? t + Math.random();
      if (t >= next && smoke.length < 400) {
        const low = st.rise != null; // spray and dust start at the foot of the icon and stay low
        smoke.push({ x: h.x + (Math.random() - 0.5) * h.r * (low ? 1.2 : 0.3) / v.s, y: h.y - (h.r * (low ? -0.4 : 0.75)) / v.s, t0: t, st,
          life: (low ? 2 : 3.5) + Math.random() * 1.5, drift: (st.drift ?? 1) * (0.6 + Math.random() * 0.8) });
        smokeClock.set(key, t + 1 / st.rate * (0.6 + Math.random() * 0.8));
      } else if (!smokeClock.has(key)) smokeClock.set(key, next);
    }
    const k = 1 / v.s;
    for (const h of hits) {
      const type = h.item?.type;
      if ((type !== "wind" && type !== "gas") || !inView(v, h.x, h.y, 20)) continue;
      if (type === "wind") rotor(ctx, h.x, h.y, h.r / v.s, t * 2.2 + hash(h.item.name || "") * TAU, v.s);
      else flare(ctx, h.x + (h.r * 0.6) / v.s, h.y - (h.r * 0.95) / v.s, (h.r * 0.38) / v.s, t + hash(h.item.name || "") * 10);
    }
    smoke = smoke.filter((p) => t - p.t0 < p.life);
    for (const p of smoke) {
      const a = (t - p.t0) / p.life;
      const x = p.x + a * 16 * k * p.drift, y = p.y - a * 22 * k * (p.st.rise ?? 1); // rise, drifting east on the westerlies
      const r = (2.5 + a * 9) * k * p.st.size * clamp(v.Rpx / 22, 0.8, 1.8);
      const [cr, cg, cb] = p.st.color;
      ctx.fillStyle = `rgba(${cr},${cg},${cb},${(p.st.alpha ?? 0.5) * (1 - a) * Math.min(1, a * 6)})`;
      ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
    }
  }

  // A wind turbine's three blades turning (over the wind-farm icon); a gas field's flare flickering.
  function rotor(ctx, x, y, r, ang, s) {
    const u = (2 * r * 0.62) / 24; // icon units: the 24-unit glyph fills ~62% of the medallion
    const hx = x, hy = y - 3 * u;
    ctx.save();
    ctx.beginPath(); ctx.arc(x, y, r * 0.86, 0, TAU); ctx.clip();
    ctx.fillStyle = "#2f6b62"; // the icon's background: paints out the still blades
    ctx.beginPath(); ctx.arc(hx, hy, 9 * u, 0, TAU); ctx.fill();
    ctx.fillStyle = "rgba(244,240,230,.95)";
    ctx.beginPath(); ctx.moveTo(x - 0.7 * u, y + 9 * u); ctx.lineTo(x + 0.7 * u, y + 9 * u); ctx.lineTo(x + 0.35 * u, hy); ctx.lineTo(x - 0.35 * u, hy); ctx.fill(); // mast
    for (let j = 0; j < 3; j++) {
      const a = ang + (j * TAU) / 3;
      ctx.save(); ctx.translate(hx, hy); ctx.rotate(a);
      ctx.beginPath(); ctx.moveTo(-1.3 * u, 0); ctx.lineTo(-0.5 * u, -8.2 * u); ctx.lineTo(0.6 * u, -8.4 * u); ctx.lineTo(1.3 * u, 0); ctx.fill();
      ctx.restore();
    }
    ctx.beginPath(); ctx.arc(hx, hy, 1.8 * u, 0, TAU); ctx.fill();
    ctx.restore();
  }
  function flare(ctx, x, y, r, t) {
    const f = 0.75 + 0.25 * Math.sin(t * 9) * Math.sin(t * 5.3);
    ctx.fillStyle = `rgba(255,170,60,${0.75 * f})`;
    ctx.beginPath();
    ctx.moveTo(x - r * 0.5, y);
    ctx.quadraticCurveTo(x - r * 0.4, y - r * 1.6 * f, x, y - r * 2.4 * f);
    ctx.quadraticCurveTo(x + r * 0.4, y - r * 1.6 * f, x + r * 0.5, y);
    ctx.fill();
    ctx.fillStyle = `rgba(255,235,150,${0.85 * f})`;
    ctx.beginPath(); ctx.ellipse(x, y - r * 0.6 * f, r * 0.22, r * 0.7 * f, 0, 0, TAU); ctx.fill();
  }

  // --- traffic and trains: along the drawn road and rail lines --------------------------------------------------
  // A vehicle in cell b came from a and goes to c, on links of class cls. Inside b it follows the static art
  // (render/art/improvements.js buildPieces): where exactly two links of that class meet, one quadratic from the
  // shared edge midpoint with a, controlled by the hub (the centre plus the mean sideways shift), to the edge midpoint
  // with c; at a junction or dead end, straight spokes edge → hub → edge.
  function edgePoint(cell, other, off) {
    const d = dirTo(cell, other);
    const [vx, vy] = off ? (off.get(`${cell},${other}`) || [0, 0]) : [0, 0];
    return [grid.cx(cell) + R * H * DIR_COS[d] + vx, grid.cy(cell) + R * H * DIR_SIN[d] + vy];
  }
  const linksOf = (adj, cell, cls) => (adj.get(cell) || []).filter((e) => e.cls === cls);
  function hub(cell, adj, off, cls) {
    if (!off) return [grid.cx(cell), grid.cy(cell)];
    let hx = 0, hy = 0, n = 0;
    for (const e of linksOf(adj, cell, cls)) { const o = off.get(`${cell},${e.to}`) || [0, 0]; hx += o[0]; hy += o[1]; n++; }
    return [grid.cx(cell) + (n ? hx / n : 0), grid.cy(cell) + (n ? hy / n : 0)];
  }
  // The next cell: a link of the same class if there is one; else another class that is drawn at this zoom (the
  // vehicle takes that class); else turn round.
  function nextLink(adj, from, at, cls, maxCls) {
    const all = (adj.get(at) || []).filter((e) => e.to !== from && e.cls <= maxCls);
    const same = all.filter((e) => e.cls === cls);
    const pickFrom = same.length ? same : all;
    return pickFrom.length ? pick(pickFrom) : { to: from, cls };
  }
  function setSeg(vh, adj, off) {
    vh.p0 = edgePoint(vh.b, vh.a, off);
    vh.h = hub(vh.b, adj, off, vh.cls);
    vh.p1 = edgePoint(vh.b, vh.c, off);
    // the static art curves only where both links are this class and the cell has exactly two of them
    vh.curve = vh.inCls === vh.cls && linksOf(adj, vh.b, vh.cls).length === 2 && vh.a !== vh.c;
    const l0 = Math.hypot(vh.h[0] - vh.p0[0], vh.h[1] - vh.p0[1]), l1 = Math.hypot(vh.p1[0] - vh.h[0], vh.p1[1] - vh.h[1]);
    vh.len = Math.max(1e-6, vh.curve ? (l0 + l1) * 0.9 : l0 + l1);
    vh.split = l0 / Math.max(1e-6, l0 + l1);
  }
  function posOn(vh) {
    const u = vh.u;
    if (vh.curve) {
      const m = 1 - u;
      return [m * m * vh.p0[0] + 2 * m * u * vh.h[0] + u * u * vh.p1[0], m * m * vh.p0[1] + 2 * m * u * vh.h[1] + u * u * vh.p1[1],
        Math.atan2(2 * m * (vh.h[1] - vh.p0[1]) + 2 * u * (vh.p1[1] - vh.h[1]), 2 * m * (vh.h[0] - vh.p0[0]) + 2 * u * (vh.p1[0] - vh.h[0]))];
    }
    const [A, B] = u < vh.split ? [vh.p0, vh.h] : [vh.h, vh.p1];
    const f = u < vh.split ? u / Math.max(1e-6, vh.split) : (u - vh.split) / Math.max(1e-6, 1 - vh.split);
    return [A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f, Math.atan2(B[1] - A[1], B[0] - A[0])];
  }
  function advance(vh, adj, off, dist, maxCls) {
    vh.u += dist / vh.len;
    while (vh.u >= 1) {
      const left = (vh.u - 1) * vh.len; // km already run into the next cell
      const e = nextLink(adj, vh.b, vh.c, vh.cls, maxCls);
      vh.inCls = vh.cls; // the class of the link it arrives on
      vh.a = vh.b; vh.b = vh.c; vh.c = e.to; vh.cls = e.cls;
      setSeg(vh, adj, off);
      vh.u = left / vh.len;
    }
  }
  function spawnOn(adj, off, v, maxCls, key) {
    const cells = cachedCells(v, key + maxCls, (i) => (adj.get(i) || []).some((e) => e.cls <= maxCls));
    if (!cells.length) return null;
    const b = pick(cells);
    const e = pick(adj.get(b).filter((q) => q.cls <= maxCls));
    const vh = { a: e.to, b, cls: e.cls, inCls: e.cls, u: Math.random() };
    vh.c = nextLink(adj, vh.a, b, vh.cls, maxCls).to;
    setSeg(vh, adj, off);
    return vh;
  }
  // Traffic on the real road lines (roads.json road_lines): a graph of their vertices, lines joined where
  // they share a point. Cars, SUVs, pickups, trucks, buses… pick a way at each junction; right-hand lane.
  const TRAFFIC_RPX = 28; // below this the roads are too thin for a car to sit on them
  let roadNet = null;
  function roadGraph() {
    const lines = roadLines || infra?.road_lines;
    if (roadNet || !lines) return roadNet;
    const nodes = new Map(); // "x,y" → {x, y, nb: [{to, cls}]}
    const node = (x, y) => { const k = `${x},${y}`; let n = nodes.get(k); if (!n) nodes.set(k, (n = { x, y, nb: [] })); return n; };
    for (const [cls, , f] of smoothRoads(lines)) { // the same smoothed lines the map draws
      for (let i = 0; i + 3 < f.length; i += 2) {
        const a = node(f[i], f[i + 1]), b = node(f[i + 2], f[i + 3]);
        if (a === b) continue;
        a.nb.push({ to: b, cls }); b.nb.push({ to: a, cls });
      }
    }
    roadNet = { nodes: [...nodes.values()] };
    roadNet.grid = nodeGrid(roadNet.nodes);
    return roadNet;
  }
  // the nodes on a NODE_CELL km grid, so picking one in view looks at the view's cells, not every road in Canada
  const NODE_CELL = 40;
  function nodeGrid(list) {
    const g = new Map();
    for (const n of list) {
      const k = Math.floor(n.x / NODE_CELL) * 100003 + Math.floor(n.y / NODE_CELL);
      let l = g.get(k);
      if (!l) g.set(k, (l = []));
      l.push(n);
    }
    return g;
  }
  function nodesIn(net, v, keep) {
    const out = [];
    for (let gx = Math.floor(v.x0 / NODE_CELL); gx <= Math.floor(v.x1 / NODE_CELL); gx++) {
      for (let gy = Math.floor(v.y0 / NODE_CELL); gy <= Math.floor(v.y1 / NODE_CELL); gy++) {
        for (const n of net.grid.get(gx * 100003 + gy) || []) if (inView(v, n.x, n.y) && keep(n)) out.push(n);
      }
    }
    return out;
  }
  // built in idle time once the view nears the zoom with traffic (~150 ms of work for the whole country), a slice of
  // lines at a time so no single task holds up the page
  let netAsked = false;
  function roadGraphSoon() {
    if (roadNet || netAsked) return;
    const lines = roadLines || infra?.road_lines;
    if (!lines) return;
    netAsked = true;
    const smooth = smoothRoads(lines);
    const nodes = new Map();
    const node = (x, y) => { const k = `${x},${y}`; let n = nodes.get(k); if (!n) nodes.set(k, (n = { x, y, nb: [] })); return n; };
    let li = 0;
    const later = (fn) => (typeof requestIdleCallback === "function" ? requestIdleCallback(fn, { timeout: 1000 }) : setTimeout(() => fn({ timeRemaining: () => 8 }), 50));
    const slice = (deadline) => {
      const t0 = performance.now();
      while (li < smooth.length && performance.now() - t0 < Math.min(10, Math.max(4, deadline.timeRemaining()))) {
        const [cls, , f] = smooth[li++];
        for (let i = 0; i + 3 < f.length; i += 2) {
          const a = node(f[i], f[i + 1]), b = node(f[i + 2], f[i + 3]);
          if (a === b) continue;
          a.nb.push({ to: b, cls }); b.nb.push({ to: a, cls });
        }
      }
      if (li < smooth.length) return later(slice);
      if (!roadNet) {
        roadNet = { nodes: [...nodes.values()] };
        roadNet.grid = nodeGrid(roadNet.nodes);
      }
    };
    later(slice);
  }
  // Trains on the real track (roads.json rail_lines): the same kind of vertex graph as the roads. A train keeps to the
  // straightest way on at each junction (trains do not take sharp turns), and turns back at the end of a line.
  let railNet = null;
  function railGraph() {
    if (railNet || !railLines) return railNet;
    const nodes = new Map();
    const node = (x, y) => { const k = `${x},${y}`; let n = nodes.get(k); if (!n) nodes.set(k, (n = { x, y, nb: [] })); return n; };
    for (const [cls, , f] of smoothRoads(railLines)) {
      for (let i = 0; i + 3 < f.length; i += 2) {
        const a = node(f[i], f[i + 1]), b = node(f[i + 2], f[i + 3]);
        if (a === b) continue;
        a.nb.push({ to: b, cls }); b.nb.push({ to: a, cls });
      }
    }
    railNet = { nodes: [...nodes.values()] };
    railNet.grid = nodeGrid(railNet.nodes);
    return railNet;
  }
  const lineRail = {
    spawn(net, v, maxCls) {
      const vis = nodesIn(net, v, (n) => n.nb.some((e) => e.cls <= maxCls));
      if (!vis.length) return null;
      const a = pick(vis), e = pick(a.nb.filter((q) => q.cls <= maxCls));
      return { line: true, a, b: e.to, cls: e.cls, u: 0 };
    },
    advance(tr, dist, maxCls) {
      while (dist > 0) {
        const seg = Math.hypot(tr.b.x - tr.a.x, tr.b.y - tr.a.y) || 1e-6;
        const left = (1 - tr.u) * seg;
        if (dist < left) { tr.u += dist / seg; return; }
        dist -= left;
        const hx = (tr.b.x - tr.a.x) / seg, hy = (tr.b.y - tr.a.y) / seg;
        let best = null, bestDot = -2;
        for (const e of tr.b.nb) {
          if (e.to === tr.a || e.cls > maxCls) continue;
          const L = Math.hypot(e.to.x - tr.b.x, e.to.y - tr.b.y) || 1e-6;
          const dot = ((e.to.x - tr.b.x) * hx + (e.to.y - tr.b.y) * hy) / L;
          if (dot > bestDot) { bestDot = dot; best = e; }
        }
        const e = best || { to: tr.a, cls: tr.cls }; // end of the line: back the way it came
        tr.a = tr.b; tr.b = e.to; tr.cls = e.cls; tr.u = 0;
      }
    },
    pos(tr) {
      return [tr.a.x + (tr.b.x - tr.a.x) * tr.u, tr.a.y + (tr.b.y - tr.a.y) * tr.u, Math.atan2(tr.b.y - tr.a.y, tr.b.x - tr.a.x)];
    },
  };
  function drawTraffic(ctx, v, dt) {
    if (v.Rpx < TRAFFIC_RPX) { cars = []; if (v.Rpx >= TRAFFIC_RPX * 0.5) roadGraphSoon(); return; }
    if (!roadNet) { cars = []; roadGraphSoon(); return; } // the cars start once it is built, in idle time
    const net = roadNet;
    const maxCls = v.Rpx >= MINOR_MIN_RPX ? 2 : 1; // only on roads drawn at this zoom
    cars = cars.filter((c) => c.cls <= maxCls);
    const pad = R;
    cars = cars.filter((c) => inView(v, c.b.x, c.b.y, pad) || inView(v, c.a.x, c.a.y, pad));
    const want = clamp(Math.round(((v.x1 - v.x0) * (v.y1 - v.y0)) / (R * R * 5)), 3, 22);
    if (cars.length < want && Math.random() < 0.3) {
      const vis = nodesIn(net, v, (n) => n.nb.some((q) => q.cls <= maxCls));
      if (vis.length) {
        const a = pick(vis), e = pick(a.nb.filter((q) => q.cls <= maxCls));
        const [kind, , len] = weighted(VEH.map((q) => [q, q[1]]));
        // half the earlier pace: about 4 km per second of animation for cars, 3 for heavy trucks and buses
        const heavy = len > 14;
        cars.push({ a, b: e.to, cls: e.cls, u: Math.random(), kind, len, speed: (heavy ? 3 : 4.5) * (0.8 + Math.random() * 0.4), color: pick(CAR_COLORS) });
      }
    }
    const W = roadWidths(v.Rpx), RW = { 0: W.inter, 1: W.major, 2: W.minor }; // road widths in css px
    for (const c of cars) {
      let d = c.speed * dt;
      while (d > 0) {
        const seg = Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y) || 1e-6;
        const left = (1 - c.u) * seg;
        if (d < left) { c.u += d / seg; d = 0; break; }
        d -= left;
        const next = c.b.nb.filter((e) => e.to !== c.a && e.cls <= maxCls);
        const e = next.length ? (next.find((q) => q.cls === c.cls && Math.random() < 0.7) || pick(next)) : { to: c.a, cls: c.cls };
        c.a = c.b; c.b = e.to; c.cls = e.cls; c.u = 0;
      }
      const x = c.a.x + (c.b.x - c.a.x) * c.u, y = c.a.y + (c.b.y - c.a.y) * c.u;
      const ang = Math.atan2(c.b.y - c.a.y, c.b.x - c.a.x);
      if (w.cityByCell.has(grid.cellAt(x, y))) continue; // on a city tile its own streets carry the traffic
      const rw = RW[c.cls] ?? RW[0];
      const k = 1 / v.s;
      // a vehicle a bit narrower than half the road, its length from its kind
      const L = Math.min(c.len * clamp(v.Rpx / 40, 0.7, 2.2), rw * 3.2 * (c.len / 9)) * k;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang);
      ctx.translate(0, rw * k * 0.25); // the right-hand lane
      const im = pic("vehicles", `td_${c.kind}`);
      if (im) {
        const H = (L * im.naturalHeight) / im.naturalWidth;
        ctx.fillStyle = "rgba(0,0,0,.3)"; ctx.fillRect(-L / 2 + 0.6 * k, -H / 2 + 0.8 * k, L, H);
        ctx.drawImage(im, -L / 2, -H / 2, L, H);
      } else {
        ctx.fillStyle = c.color; ctx.fillRect(-L / 2, -L * 0.22, L, L * 0.44);
      }
      ctx.restore();
    }
  }
  // Trains: a steam locomotive and its tender pulling a consist, drawn top-down in code. Passenger trains carry a
  // baggage car and coaches in one livery; freight trains run blocks of boxcars, reefers, tank cars, hoppers (coal,
  // grain, potash, sulphur), log and container flats, with a caboose at the end. Steam puffs from the stack.
  // Lengths in "units" (1 unit = k world km; a car is ~3 units wide). Sized against the road traffic, which scales the
  // same way with zoom: the locomotive about as long as a semi-trailer truck, a boxcar about four-fifths of one.
  const CAR_LEN = { loco: 13, tender: 7, baggage: 10, coach: 11.5, boxcar: 9.5, reefer: 9.5, tanker: 9, hopper: 8.5, logs: 10,
    container: 11, caboose: 6.5 };
  const LIVERY = [["#6e2320", "#c9a043"], ["#2f4f3a", "#d8c27a"], ["#1f3c5c", "#d9d2b8"], ["#4a2a1c", "#d0a55a"]];
  const BOX = ["#7b3a26", "#8a5a2b", "#3f5f7a", "#5b2f2a", "#6a6f3a"];
  const TANK = [["#1f1f22", "#3a3a40"], ["#c9ccd1", "#eef0f2"], ["#e6e2d6", "#fbf8ee"], ["#2c3f57", "#4b6383"]];
  const LOAD = [["#1c1a19", "#3d3935"], ["#d9b45a", "#efd38a"], ["#d79b8a", "#efc2b4"], ["#e8d24a", "#f6e98e"]];
  const BOXES = ["#b8322a", "#2f6fae", "#e0a030", "#3c7a4a", "#7a7f86", "#e8e2d0"];
  function consist() {
    const cars = [{ kind: "loco" }, { kind: "tender" }];
    if (Math.random() < 0.3) {
      const [body, trim] = pick(LIVERY);
      cars[0].trim = body;
      cars.push({ kind: "baggage", body, trim });
      for (let n = 2 + ((Math.random() * 4) | 0); n > 0; n--) cars.push({ kind: "coach", body, trim });
      return { cars, speed: 3 };
    }
    cars[0].trim = pick(LIVERY)[0];
    // freight: blocks of the same kind of car, as yards make them up
    let n = 4 + ((Math.random() * 5) | 0);
    while (n > 0) {
      const kind = weighted([["boxcar", 3], ["tanker", 2], ["hopper", 3], ["logs", 1.5], ["container", 2], ["reefer", 1]]);
      const blk = Math.min(n, 1 + ((Math.random() * 4) | 0));
      const color = kind === "tanker" ? pick(TANK) : kind === "hopper" ? pick(LOAD) : pick(BOX);
      for (let i = 0; i < blk; i++) cars.push({ kind, color, boxes: [pick(BOXES), pick(BOXES)], seed: Math.random() });
      n -= blk;
    }
    cars.push({ kind: "caboose" });
    return { cars, speed: 2.2 };
  }
  function rrect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  const box = (ctx, x, y, w, h, r, fill) => { ctx.fillStyle = fill; rrect(ctx, x, y, w, h, r); ctx.fill(); };
  // One car, centred on the origin, front towards +x, in units.
  function paintCar(ctx, c, L) {
    const h = L / 2;
    switch (c.kind) {
      case "loco": {
        box(ctx, -h, -1.5, L - 1.2, 3, 0.4, "#2b2b2e"); // frame and running boards
        ctx.fillStyle = "#b3322a"; // pilot (cowcatcher)
        ctx.beginPath(); ctx.moveTo(h - 1.4, -1.5); ctx.lineTo(h + 0.4, -0.35); ctx.lineTo(h + 0.4, 0.35); ctx.lineTo(h - 1.4, 1.5); ctx.fill();
        box(ctx, -h + 2.5, -1.1, L - 3.9, 2.2, 1, "#1b1b1e"); // boiler
        box(ctx, h - 2.6, -1.1, 1.2, 2.2, 0.5, "#38393e"); // smokebox
        ctx.fillStyle = "rgba(255,255,255,.22)"; ctx.fillRect(-h + 2.7, -0.75, L - 4.5, 0.35); // shine along the boiler
        ctx.fillStyle = "#b8913a"; for (const bx of [-h + 4.6, -h + 6.6, -0.4, 2.2]) ctx.fillRect(bx, -1.1, 0.22, 2.2); // brass bands
        ctx.fillStyle = "#c9a043"; ctx.beginPath(); ctx.arc(0.6, 0, 0.6, 0, TAU); ctx.fill(); // steam dome
        ctx.fillStyle = "#f0d78a"; ctx.beginPath(); ctx.arc(0.45, -0.18, 0.2, 0, TAU); ctx.fill();
        ctx.fillStyle = "#111"; ctx.beginPath(); ctx.arc(-1.2, 0, 0.45, 0, TAU); ctx.fill(); // sand dome
        ctx.fillStyle = "#0b0b0c"; ctx.beginPath(); ctx.arc(h - 2.1, 0, 0.7, 0, TAU); ctx.fill(); // stack
        ctx.fillStyle = "#555"; ctx.beginPath(); ctx.arc(h - 2.1, 0, 0.7, 0, TAU); ctx.arc(h - 2.1, 0, 0.42, 0, TAU, true); ctx.fill();
        ctx.fillStyle = "rgba(255,236,160,.35)"; ctx.beginPath(); ctx.arc(h - 1.2, 0, 0.75, 0, TAU); ctx.fill(); // headlight
        ctx.fillStyle = "#fff1b8"; ctx.beginPath(); ctx.arc(h - 1.2, 0, 0.3, 0, TAU); ctx.fill();
        box(ctx, -h - 0.1, -1.6, 2.8, 3.2, 0.45, c.trim || "#6e2320"); // cab roof
        ctx.fillStyle = "rgba(255,255,255,.18)"; ctx.fillRect(-h + 0.2, -1.35, 2.2, 0.35);
        return;
      }
      case "tender":
        box(ctx, -h, -1.45, L, 2.9, 0.5, "#1d1d20");
        box(ctx, -h + 1.5, -1.05, L - 2, 2.1, 0.7, "#2c2826"); // coal
        ctx.fillStyle = "#4f4842";
        for (let i = 0; i < 6; i++) ctx.fillRect(-h + 1.8 + i * 0.55, (i % 3 - 1) * 0.55 - 0.1, 0.25, 0.22);
        ctx.fillStyle = "#3a3b40"; ctx.beginPath(); ctx.arc(-h + 0.8, 0, 0.45, 0, TAU); ctx.fill(); // water hatch
        return;
      case "baggage":
      case "coach": {
        box(ctx, -h, -1.45, L, 2.9, 0.6, c.body); // car side in the livery, seen past the roof
        ctx.fillStyle = c.trim; ctx.fillRect(-h + 0.4, -1.45, L - 0.8, 0.18); ctx.fillRect(-h + 0.4, 1.27, L - 0.8, 0.18);
        box(ctx, -h + 0.3, -0.95, L - 0.6, 1.9, 0.5, "#55575c"); // roof
        if (c.kind === "coach") {
          box(ctx, -h + 0.9, -0.42, L - 1.8, 0.84, 0.3, "#6d7076"); // clerestory
          ctx.fillStyle = "#f2dc92"; for (let x = -h + 1.3; x < h - 1.3; x += 0.9) ctx.fillRect(x, -0.32, 0.45, 0.16); // lit vents
        } else {
          ctx.fillStyle = "rgba(255,255,255,.14)"; ctx.fillRect(-h + 0.5, -0.9, L - 1, 0.35);
        }
        ctx.fillStyle = "#222"; ctx.fillRect(-h - 0.25, -0.75, 0.3, 1.5); ctx.fillRect(h - 0.05, -0.75, 0.3, 1.5); // diaphragms
        return;
      }
      case "boxcar":
      case "reefer": {
        const body = c.kind === "reefer" ? "#e9e2cf" : c.color;
        box(ctx, -h, -1.45, L, 2.9, 0.3, body);
        ctx.fillStyle = "rgba(0,0,0,.22)"; for (let x = -h + 0.8; x < h - 0.3; x += 0.85) ctx.fillRect(x, -1.45, 0.14, 2.9); // roof ribs
        ctx.fillStyle = c.kind === "reefer" ? "#c7472f" : "rgba(255,255,255,.15)"; ctx.fillRect(-h, -1.45, L, 0.4);
        ctx.fillStyle = "#b9a37e"; ctx.fillRect(-h + 0.2, -0.15, L - 0.4, 0.3); // walkway
        return;
      }
      case "tanker": {
        box(ctx, -h, -0.9, L, 1.8, 0.2, "#26262a"); // underframe at the ends
        box(ctx, -h + 0.3, -1.35, L - 0.6, 2.7, 1.3, c.color[0]);
        ctx.fillStyle = c.color[1]; rrect(ctx, -h + 0.9, -0.95, L - 1.8, 0.5, 0.25); ctx.fill(); // shine on the barrel
        ctx.fillStyle = "rgba(0,0,0,.25)"; ctx.fillRect(-h + 1.6, -1.35, 0.18, 2.7); ctx.fillRect(h - 1.8, -1.35, 0.18, 2.7);
        ctx.fillStyle = "#555a60"; ctx.beginPath(); ctx.arc(0, 0, 0.6, 0, TAU); ctx.fill(); // dome
        ctx.fillStyle = "#8a9098"; ctx.beginPath(); ctx.arc(-0.12, -0.12, 0.25, 0, TAU); ctx.fill();
        return;
      }
      case "hopper": {
        box(ctx, -h, -1.45, L, 2.9, 0.3, "#5d6066");
        const bay = (L - 1) / 3;
        for (let i = 0; i < 3; i++) {
          const x = -h + 0.5 + i * bay;
          box(ctx, x + 0.1, -1.1, bay - 0.2, 2.2, 0.5, c.color[0]); // load
          ctx.fillStyle = c.color[1]; ctx.beginPath(); ctx.ellipse(x + bay / 2 - 0.15, -0.15, bay * 0.28, 0.55, 0, 0, TAU); ctx.fill();
        }
        return;
      }
      case "logs": {
        box(ctx, -h, -1.3, L, 2.6, 0.2, "#4a3626"); // deck
        ctx.fillStyle = "#2a2a2a"; for (const x of [-h + 0.3, 0, h - 0.6]) { ctx.fillRect(x, -1.5, 0.3, 0.3); ctx.fillRect(x, 1.2, 0.3, 0.3); } // stakes
        for (let i = 0; i < 4; i++) {
          const y = -1.05 + i * 0.7, x0 = -h + 0.4 + (((c.seed * 7 + i) % 1) * 0.5);
          box(ctx, x0, y, L - 1.2, 0.62, 0.3, i % 2 ? "#8a6440" : "#9c7448");
          ctx.fillStyle = "#d7b98a"; ctx.beginPath(); ctx.arc(x0 + L - 1.2, y + 0.31, 0.28, 0, TAU); ctx.fill(); // cut ends
        }
        return;
      }
      case "container": {
        box(ctx, -h, -1.2, L, 2.4, 0.2, "#3a3a3e");
        const cw = (L - 0.8) / 2;
        for (let i = 0; i < 2; i++) {
          if (i === 1 && c.seed < 0.2) continue; // now and then a half-empty flat
          const x = -h + 0.3 + i * (cw + 0.2);
          box(ctx, x, -1.4, cw, 2.8, 0.15, c.boxes[i]);
          ctx.fillStyle = "rgba(0,0,0,.2)"; for (let r = x + 0.5; r < x + cw - 0.2; r += 0.5) ctx.fillRect(r, -1.4, 0.1, 2.8);
          ctx.fillStyle = "rgba(255,255,255,.2)"; ctx.fillRect(x, -1.4, cw, 0.35);
        }
        return;
      }
      case "caboose":
        box(ctx, -h, -1.45, L, 2.9, 0.4, "#b8322a");
        box(ctx, -h + 0.3, -1.15, L - 0.6, 2.3, 0.35, "#8e231d"); // roof
        box(ctx, -0.9, -1.0, 1.8, 2.0, 0.25, "#c94a3a"); // cupola
        ctx.fillStyle = "#f4e3a2"; ctx.fillRect(-0.7, -1.05, 0.5, 0.2); ctx.fillRect(0.2, -1.05, 0.5, 0.2);
        ctx.fillStyle = "#ffd36a"; ctx.beginPath(); ctx.arc(-h + 0.2, 0, 0.3, 0, TAU); ctx.fill(); // marker lamp
        return;
    }
  }
  const trainLen = (tr) => tr.cars.reduce((a, c) => a + CAR_LEN[c.kind] + 0.5, 0);
  const trainPos = (tr) => (tr.line ? lineRail.pos(tr) : posOn(tr));
  function runTrain(tr, dist, maxCls, min) {
    if (tr.line) lineRail.advance(tr, dist, maxCls);
    else advance(tr, railAdj, railOffset, dist, maxCls);
    const [x, y] = trainPos(tr);
    const last = tr.trail[tr.trail.length - 1];
    const step = Math.hypot(last[0] - x, last[1] - y);
    if (step > min) { tr.trail.push([x, y]); tr.trailLen += step; }
  }
  function drawTrains(ctx, v, dt) {
    if (v.Rpx < 14) { trains = []; steam = []; return; }
    const rnet = railGraph();
    if (!railAdj && !rnet) { trains = []; steam = []; return; }
    const maxCls = v.Rpx >= 18 ? 1 : 0;
    const pad = 4 * R;
    const k = (clamp(v.Rpx / 40, 0.7, 2.2) * 1.5) / v.s; // world km per unit: the vehicles' zoom scale (drawTraffic)
    const t = performance.now() / 1000;
    trains = trains.filter((c) => c.cls <= maxCls && (c.line ? inView(v, c.b.x, c.b.y, pad) : inView(v, grid.cx(c.b), grid.cy(c.b), pad)));
    const want = clamp(Math.round(((v.x1 - v.x0) * (v.y1 - v.y0)) / (R * R * 60)), 1, 4);
    if (trains.length < want && Math.random() < 0.2) {
      const tr = rnet ? lineRail.spawn(rnet, v, maxCls) : spawnOn(railAdj, railOffset, v, maxCls, "rail");
      if (tr) {
        const { cars, speed } = consist();
        tr.cars = cars;
        tr.speed = speed * (0.85 + Math.random() * 0.3); // km per second of animation; cars on the highway run ~4.5
        const [x0, y0] = trainPos(tr);
        tr.trail = [[x0, y0]]; // head positions, oldest first; cars are placed by distance back along it
        tr.trailLen = 0;
        tr.puff = 0;
        // run it in out of sight first, so the whole train shows at once rather than growing out of the head
        const need = trainLen(tr) * k * 1.05, stepD = 0.5 * k;
        for (let d = 0; d < need; d += stepD) runTrain(tr, stepD, maxCls, 0.4 * k);
        trains.push(tr);
      }
    }
    for (const tr of trains) {
      runTrain(tr, tr.speed * dt, maxCls, 0.4 * k);
      const [x, y, headAng] = trainPos(tr);
      const keep = (trainLen(tr) + 4) * k;
      while (tr.trail.length > 2 && tr.trailLen - Math.hypot(tr.trail[1][0] - tr.trail[0][0], tr.trail[1][1] - tr.trail[0][1]) > keep) {
        tr.trailLen -= Math.hypot(tr.trail[1][0] - tr.trail[0][0], tr.trail[1][1] - tr.trail[0][1]);
        tr.trail.shift();
      }
      // walk back from the head: each car's centre sits the lengths of the cars ahead (plus couplers) behind it
      const placed = [];
      let j = tr.trail.length - 1, acc = 0, off = 0;
      for (const c of tr.cars) {
        const L = CAR_LEN[c.kind];
        const need = (off + L / 2) * k;
        off += L + 0.5;
        // the pivot points of the car (its trucks), so it lies along the track like a chord, not a tangent
        const pts = [];
        for (const q of [need - L * 0.35 * k, need + L * 0.35 * k]) {
          if (q <= 0) { pts.push([x, y]); continue; }
          let jj = j, aa = acc, hit = null;
          while (jj > 0) {
            const seg = Math.hypot(tr.trail[jj][0] - tr.trail[jj - 1][0], tr.trail[jj][1] - tr.trail[jj - 1][1]);
            if (aa + seg >= q) {
              const f = (q - aa) / Math.max(1e-6, seg);
              hit = [tr.trail[jj][0] + (tr.trail[jj - 1][0] - tr.trail[jj][0]) * f, tr.trail[jj][1] + (tr.trail[jj - 1][1] - tr.trail[jj][1]) * f];
              break;
            }
            aa += seg; jj--;
          }
          if (!hit) break;
          pts.push(hit);
          if (pts.length === 1) { j = jj; acc = aa; } // the next car's search starts from here
        }
        if (pts.length < 2) break; // the rest of the train is beyond the trail
        const [fa, fb] = pts;
        const ang = fa[0] === fb[0] && fa[1] === fb[1] ? headAng : Math.atan2(fa[1] - fb[1], fa[0] - fb[0]);
        placed.push([c, L, (fa[0] + fb[0]) / 2, (fa[1] + fb[1]) / 2, ang]);
      }
      // shadows first, so no car's shadow falls on the one ahead
      ctx.fillStyle = "rgba(0,0,0,.32)";
      for (const [, L, px, py, ang] of placed) {
        ctx.save(); ctx.translate(px + 0.5 * k, py + 0.7 * k); ctx.rotate(ang); rrect(ctx, -L / 2 * k, -1.5 * k, L * k, 3 * k, 0.5 * k); ctx.fill(); ctx.restore();
      }
      for (const [c, L, px, py, ang] of placed) {
        ctx.save(); ctx.translate(px, py); ctx.rotate(ang); ctx.scale(k, k);
        paintCar(ctx, c, L);
        ctx.restore();
      }
      // chuff: a puff from the stack a few times a second
      const lo = placed[0];
      if (lo && t >= tr.puff && steam.length < 240) {
        const sx = lo[2] + Math.cos(lo[4]) * (lo[1] / 2 - 2.1) * k, sy = lo[3] + Math.sin(lo[4]) * (lo[1] / 2 - 2.1) * k;
        steam.push({ x: sx, y: sy, t0: t, life: 1.8 + Math.random() * 0.8, drift: 0.6 + Math.random() * 0.8 });
        tr.puff = t + 0.22 + Math.random() * 0.12;
      }
    }
    steam = steam.filter((p) => t - p.t0 < p.life);
    for (const p of steam) {
      const a = (t - p.t0) / p.life;
      const px = p.x + a * 5 * k * p.drift, py = p.y - a * 7 * k; // rise, drifting east on the westerlies
      const r = (0.9 + a * 3.4) * k;
      ctx.fillStyle = `rgba(238,238,240,${0.6 * (1 - a) * Math.min(1, a * 8)})`;
      ctx.beginPath(); ctx.arc(px, py, r, 0, TAU); ctx.fill();
      ctx.fillStyle = `rgba(255,255,255,${0.35 * (1 - a) * Math.min(1, a * 8)})`;
      ctx.beginPath(); ctx.arc(px - r * 0.3, py - r * 0.3, r * 0.5, 0, TAU); ctx.fill();
    }
  }

  // --- now: fire hotspots, northern lights, earthquakes (activity.json, fetched when the site was built) -----------
  const AURORA_RPX = 2.5, AURORA_MIN = 4; // the same thresholds draw and hover
  function drawLive(ctx, v, t, dt) {
    let n = 0;
    // northern lights: green curtains swaying over the hexes with a chance of aurora overhead
    const au = activity.aurora?.cells || [];
    if (v.Rpx >= AURORA_RPX && au.length) {
      const h = R * 1.6;
      const g = ctx.createLinearGradient(0, -h, 0, 0);
      g.addColorStop(0, "rgba(140,90,220,0)"); g.addColorStop(0.35, "rgba(120,255,170,.9)"); g.addColorStop(1, "rgba(60,255,140,0)");
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (const [c, p] of au) {
        if (p < AURORA_MIN) continue;
        const x = grid.cx(c), y = grid.cy(c);
        if (!inView(v, x, y, R * 2)) continue;
        // a few vertical rays per hex, their heights rippling along the oval like a curtain
        const base = clamp(p / 16, 0, 0.5);
        for (let j = 0; j < 3; j++) {
          const rx = x + (j - 1) * R * 0.55 + Math.sin(t * 0.4 + y * 0.03 + j) * R * 0.2;
          const hh = h * (0.55 + 0.45 * Math.sin(t * 0.9 + x * 0.013 + j * 2.1));
          const a = base * (0.55 + 0.45 * Math.sin(t * 1.3 + x * 0.02 + j));
          if (a < 0.03) continue;
          ctx.globalAlpha = a;
          ctx.fillStyle = g;
          ctx.save(); ctx.translate(rx, y + R * 0.3); ctx.scale(1, hh / h);
          ctx.fillRect(-R * 0.16, -h, R * 0.32, h);
          ctx.restore();
        }
        n++;
      }
      ctx.restore();
    }
    // fire hotspots: flames and a smoke plume
    for (const f of activity.hotspots?.cells || []) {
      if (!inView(v, f.x, f.y, 40)) continue;
      const k = clamp(v.Rpx / 16, 0.5, 2.2) / v.s * (1 + Math.min(1.5, Math.log10(1 + f.frp) * 0.4));
      if (Math.random() < dt * (1.2 + Math.min(4, f.n * 0.3)) && fireSmoke.length < 300)
        fireSmoke.push({ x: f.x + (Math.random() - 0.5) * 4 * k, y: f.y - 2 * k, t0: t, life: 3 + Math.random() * 2, k });
      for (let j = 0; j < 3; j++) {
        const fl = 0.7 + 0.3 * Math.sin(t * (9 + j * 3) + f.x);
        ctx.fillStyle = j === 1 ? `rgba(255,220,120,${0.9 * fl})` : `rgba(255,110,30,${0.85 * fl})`;
        const dx = (j - 1) * 2.2 * k, hh = (j === 1 ? 6 : 4.2) * k * fl;
        ctx.beginPath(); ctx.moveTo(f.x + dx - 1.6 * k, f.y); ctx.quadraticCurveTo(f.x + dx - 1.2 * k, f.y - hh * 0.6, f.x + dx, f.y - hh); ctx.quadraticCurveTo(f.x + dx + 1.2 * k, f.y - hh * 0.6, f.x + dx + 1.6 * k, f.y); ctx.fill();
      }
      n++;
    }
    fireSmoke = fireSmoke.filter((p) => t - p.t0 < p.life);
    for (const p of fireSmoke) {
      const a = (t - p.t0) / p.life;
      ctx.fillStyle = `rgba(110,105,100,${0.45 * (1 - a) * Math.min(1, a * 5)})`;
      ctx.beginPath(); ctx.arc(p.x + a * 14 * p.k, p.y - a * 20 * p.k, (2 + a * 7) * p.k, 0, TAU); ctx.fill();
    }
    // earthquakes: rings spreading from the epicentre, bigger for bigger magnitudes, each repeating on its own clock
    for (const e of activity.quakes?.events || []) {
      if (!inView(v, e.x, e.y, 60)) continue;
      const P = 6, ph = ((t + hash(e.time) * P) % P) / P;
      if (ph > 0.6) continue;
      const q = ph / 0.6;
      const r = (3 + Math.max(0, e.mag) * 4.5) * q * clamp(v.Rpx / 12, 0.7, 1.8) / v.s;
      ctx.strokeStyle = e.kind !== "earthquake" ? `rgba(200,140,255,${0.85 * (1 - q)})` : `rgba(255,150,60,${0.85 * (1 - q)})`;
      ctx.lineWidth = (1 + e.mag * 0.3) / v.s;
      ctx.beginPath(); ctx.ellipse(e.x, e.y, r, r * 0.75, 0, 0, TAU); ctx.stroke();
      n++;
    }
    return n;
  }

  // --- the land at work: farm machines on cropland in season, hikers and campfires in the busiest national parks --
  // Seeding in late April to June, harvest from August to October (Prairie calendar; Statistics Canada field crop
  // reports); park camping from June to September. Cropland is the land-cover class of the hex (AAFC/NALCMS).
  const cover = w.raw.cover || w.cover || [];
  const SEED_MONTHS = [3, 4, 5], HARVEST_MONTHS = [7, 8, 9], CAMP_MONTHS = [5, 6, 7, 8];
  function drawFarmsAndParks(ctx, v, t, dt) {
    if (v.Rpx < 16) { machines = []; walkers = []; return 0; }
    const season = SEED_MONTHS.includes(month) ? "seed" : HARVEST_MONTHS.includes(month) ? "harvest" : null;
    machines = machines.filter((m) => t - m.t0 < m.life && inView(v, m.x, m.y, R));
    if (season && machines.length < 4 && Math.random() < dt * 0.8) {
      const cells = cachedCells(v, "crop", (c) => owner[c] >= 0 && cover[c] === 7);
      if (cells.length) {
        const c = pick(cells);
        const ang = (hash(c) < 0.5 ? 0.52 : -0.52) + (Math.random() < 0.5 ? Math.PI : 0); // along the field stripes
        machines.push({ x: grid.cx(c) - Math.cos(ang) * R * 0.4, y: grid.cy(c) - Math.sin(ang) * R * 0.4, ang, t0: t, life: 12, kind: season });
      }
    }
    const k = clamp(v.Rpx / 12, 1.4, 4) / v.s;
    for (const m of machines) {
      const nx = m.x + Math.cos(m.ang) * 3 * k * dt, ny = m.y + Math.sin(m.ang) * 3 * k * dt;
      const nc = grid.cellAt(nx + Math.cos(m.ang) * 6 * k, ny + Math.sin(m.ang) * 6 * k);
      if (nc >= 0 && cover[nc] === 7) { m.x = nx; m.y = ny; } else m.ang += Math.PI; // turn at the end of the field
      const a = clamp(Math.min(t - m.t0, m.t0 + m.life - t), 0, 1);
      ctx.save(); ctx.globalAlpha = a; ctx.translate(m.x, m.y); ctx.rotate(m.ang);
      if (m.kind === "harvest") { // a combine: wide header in front, a dust cloud behind
        ctx.fillStyle = `rgba(200,180,120,${0.35})`; ctx.beginPath(); ctx.ellipse(-7 * k, 0, 5 * k, 3 * k, 0, 0, TAU); ctx.fill();
        ctx.fillStyle = "#2f7d32"; ctx.fillRect(-3 * k, -1.6 * k, 5 * k, 3.2 * k);
        ctx.fillStyle = "#d8b030"; ctx.fillRect(2 * k, -3 * k, 1.2 * k, 6 * k);
        ctx.fillStyle = "#e8e2d0"; ctx.fillRect(-1.5 * k, -1 * k, 1.8 * k, 2 * k);
      } else { // a tractor pulling an air seeder
        ctx.fillStyle = "#c84a2a"; ctx.fillRect(0, -1.1 * k, 3 * k, 2.2 * k);
        ctx.fillStyle = "#222"; ctx.fillRect(0.2 * k, -1.6 * k, 1.2 * k, 3.2 * k);
        ctx.fillStyle = "#e0c050"; ctx.fillRect(-6 * k, -3 * k, 3.5 * k, 6 * k);
        ctx.strokeStyle = "rgba(120,90,60,.5)"; ctx.lineWidth = 0.6 * k; ctx.beginPath(); ctx.moveTo(-6 * k, -2.5 * k); ctx.lineTo(-14 * k, -2.5 * k); ctx.moveTo(-6 * k, 2.5 * k); ctx.lineTo(-14 * k, 2.5 * k); ctx.stroke();
      }
      ctx.restore();
    }
    // national parks in summer: hikers on the trail and a campfire, more where Parks Canada counts more visits
    walkers = walkers.filter((h) => t - h.t0 < h.life && inView(v, h.x, h.y, R));
    if (CAMP_MONTHS.includes(month) && walkers.length < 5 && parks.length && Math.random() < dt * 0.7) {
      const seen = parks.filter((p) => p.cells.some((c) => inView(v, grid.cx(c), grid.cy(c))));
      if (seen.length) {
        const p = weighted(seen.map((q) => [q, Math.sqrt(q.metrics.visits)]));
        const c = pick(p.cells);
        if (owner[c] >= 0) walkers.push({ x: grid.cx(c) + (Math.random() - 0.5) * R, y: grid.cy(c) + (Math.random() - 0.5) * R * 0.8, dir: Math.random() < 0.5 ? 1 : -1, t0: t, life: 14, n: 1 + ((Math.random() * 3) | 0), fire: Math.random() < 0.5 });
      }
    }
    for (const h of walkers) {
      const a = clamp(Math.min(t - h.t0, h.t0 + h.life - t), 0, 1);
      ctx.save(); ctx.globalAlpha = a;
      if (h.fire) { // a campfire with a thread of smoke
        const fl = 0.7 + 0.3 * Math.sin(t * 11 + h.x);
        ctx.fillStyle = "#5a3a20"; ctx.fillRect(h.x - 2 * k, h.y - 0.4 * k, 4 * k, 0.8 * k);
        ctx.fillStyle = `rgba(255,150,40,${fl})`; ctx.beginPath(); ctx.moveTo(h.x - 1.2 * k, h.y - 0.3 * k); ctx.quadraticCurveTo(h.x, h.y - 4 * k * fl, h.x + 1.2 * k, h.y - 0.3 * k); ctx.fill();
        for (let j = 0; j < 4; j++) { const q = ((t * 0.4 + j / 4) % 1); ctx.fillStyle = `rgba(200,200,200,${0.35 * (1 - q)})`; ctx.beginPath(); ctx.arc(h.x + q * 4 * k, h.y - 4 * k - q * 12 * k, (0.8 + q * 2.5) * k, 0, TAU); ctx.fill(); }
      } else {
        h.x += h.dir * 1.2 * k * dt;
        for (let j = 0; j < h.n; j++) { // hikers in single file with packs
          const x = h.x - h.dir * j * 3 * k, y = h.y, sw = Math.sin(t * 6 + j) * 0.8 * k;
          ctx.strokeStyle = "#3a3026"; ctx.lineWidth = 0.6 * k; ctx.beginPath(); ctx.moveTo(x, y - 2.2 * k); ctx.lineTo(x - sw, y); ctx.moveTo(x, y - 2.2 * k); ctx.lineTo(x + sw, y); ctx.stroke();
          ctx.fillStyle = ["#d04a30", "#2f6fb0", "#e0b030"][j % 3]; ctx.fillRect(x - 0.7 * k, y - 4.2 * k, 1.4 * k, 2.2 * k);
          ctx.fillStyle = "#5a4a3a"; ctx.fillRect(x - h.dir * 1.4 * k, y - 4.2 * k, 0.9 * k, 1.8 * k);
          ctx.fillStyle = "#e8c8a8"; ctx.beginPath(); ctx.arc(x, y - 4.9 * k, 0.6 * k, 0, TAU); ctx.fill();
        }
      }
      ctx.restore();
    }
    return machines.length + walkers.length;
  }

  // --- hover: what the fire, quake or aurora is ----------------------------------------------------------------------
  const fmtN = (n, d = 0) => Number(n).toLocaleString(LANG === "fr" ? "fr-CA" : "en-CA", { maximumFractionDigits: d, minimumFractionDigits: d });
  app.registerStaticLayer({
    id: "ambient-hit", z: 63, minRpx: 2.5, // the overlay draws nothing below 2.5
    visible: () => on && !!activity,
    sig: () => "0",
    draw() {},
    hit(x, y, Rpx) {
      const tol = 10 / (Rpx / R);
      let best = null, bd = tol;
      for (const e of activity.quakes?.events || []) { const d = Math.hypot(x - e.x, y - e.y); if (d < bd) { bd = d; best = { kind: "quake", e }; } }
      for (const f of activity.hotspots?.cells || []) { const d = Math.hypot(x - f.x, y - f.y + 2 / (Rpx / R)); if (d < bd) { bd = d; best = { kind: "fire", f }; } }
      if (best) return best;
      const c = grid.cellAt(x, y);
      const a = (activity.aurora?.cells || []).find((q) => q[0] === c);
      return a && a[1] >= AURORA_MIN && Rpx >= AURORA_RPX ? { kind: "aurora", p: a[1] } : null;
    },
    tooltip(h) {
      const f = (str, ...v) => v.reduce((acc, x, k) => acc.replace(`{${k}}`, x), tt(str));
      if (h.kind === "quake") {
        const e = h.e;
        const what = { earthquake: "earthquake", industry: "suspected industry-related event", mining: e.suspected ? "suspected mining-related event" : "mining-related event" }[e.kind] || e.kind;
        return `<b>${esc(e.mag_type)} ${fmtN(e.mag, 1)} · ${esc(tt(what))}</b><br>${esc(e.place)}<br>` +
          `${esc(e.time.slice(0, 16).replace("T", " "))} UTC · ${esc(f("{0} km deep", fmtN(e.depth, 0)))}<br><span class="muted">${esc(tt("Earthquakes Canada (NRCan), last 30 days before this build"))}</span>`;
      }
      if (h.kind === "fire") {
        const fc = h.f, a = activity.hotspots;
        return `<b>${esc(fc.n > 1 ? f("Fire hotspots ({0})", fc.n) : tt("Fire hotspot"))}</b><br>${esc(f("Satellite heat detections in the 24 hours to {0}", a.fetched))}` +
          `<br><span class="muted">${esc(tt("CWFIS (NRCan). Includes wildfires, prescribed, slash-pile and crop burns, and industrial flares."))}</span>`;
      }
      const a = activity.aurora;
      return `<b>${esc(tt("Northern lights"))}</b><br>${esc(f("{0}% chance of aurora overhead (NOAA OVATION forecast for {1}; Kp {2})", fmtN(h.p, 0), a.forecast.replace("T", " ").replace(":00Z", " UTC"), fmtN(a.kp, 1)))}` +
        `<br><span class="muted">${esc(tt("A snapshot from when the site was built: shown only where the sky was dark at that time; seen only if it is also clear."))}</span>`;
    },
  });
}
