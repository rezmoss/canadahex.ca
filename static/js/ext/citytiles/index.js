// Real city tiles (city_tiles.json, pipeline/build/city_tiles.py): at the region zooms a city with real tiles is
// drawn as its 1–20 square tiles on its real built-up area instead of one hex sprite. Ground and streets go under the
// real roads (z 52), the buildings over them (z 56); render/map.js leaves out the hex sprite of such a city while the
// real geography is drawn (w.realCityIds). Hover a tile for its type and the numbers behind it.
import { drawCityGround, drawBuildings, cityFrame, builtAt } from "../../render/art/citytiles.js";
import { setChunkDeferHook, loadCitySprites, spriteZoomSoon, spriteMode, streetZoom, realStreetZoom, drawIsoStreets, drawIsoLots, hasSprites, siteSprite, spriteByName } from "../../render/art/citysprites.js";
import { makeStreets } from "./streets.js";
import { drawBridges } from "./bridges.js";
import { LANDMARKS } from "../landmarks/data.js";

// Landmarks that are part of the land and water itself (a waterfall, a dam, a bridge, a gorge, a mountain): the real
// geography already draws them, so on the real map they get their name at the real point, never a picture on a plaza
// (which would float on the river)
const NATURAL = new Set(["waterfall", "dam", "suspension_bridge", "arch_bridge", "trestle_viaduct", "covered_bridge",
  "fjord_cliffs", "mountain_peak", "rock_formation", "flat_topped_mesa", "lift_lock", "ship_lock_canal"]);
import { asset } from "../../assets.js";
import { tileLandmarkImage } from "../../render/art/city.js";
import { esc } from "../../format.js";
import { LANG, t as tr } from "../../i18n.js";

const NF = new Intl.NumberFormat(LANG === "fr" ? "fr-CA" : "en-CA", { maximumFractionDigits: 0 });
const fmt = (n) => NF.format(Number(n));

export function install(app) {
  let doc = null;
  const types = new Map();
  let spritesOn = 0;
  let chunkWave = 0; // chunks put off by their time budget: a new render takes them up
  setChunkDeferHook(() => { chunkWave++; app.requestDraw(); });
  // the painted buildings (~4 MB of pictures) are fetched once the view comes near the zoom that shows them
  let spritesAsked = false;
  const wantSprites = (s) => {
    if (spritesAsked || !spriteZoomSoon(s)) return;
    spritesAsked = true;
    loadCitySprites(asset).then(() => { spritesOn = 1; app.invalidate?.(); }, (err) => { spritesAsked = false; console.warn("city sprites failed to load", err); });
  };
  app.on?.("camera", () => wantSprites(app.cam.scale));
  // the Canadian cities and, across the border, the American side of the border cities (city_tiles_us.json)
  Promise.all([app.loadData("city_tiles"), app.loadData("city_tiles_us").catch(() => null)]).then(([d, us]) => {
    if (us) for (const [id, c] of Object.entries(us.cities)) d.cities[id] = { ...c, id };
    doc = d;
    for (const t of d.types || []) types.set(t.id, t);
    app.w.realCityIds = new Set(Object.keys(d.cities));
    app.w.realCityTiles = d.cities; // the selected city's outline (render/map.js)
    app.invalidate?.();
  }, () => {});

  const active = (Rpx) => !!doc && !!app.realGeo?.active(Rpx);
  // the city landmarks' real points (landmark_points.json); a city without one keeps its landmark on the downtown tile
  let lmPoints = {}, centres = {}, famous = [], lmVer = 0;
  app.loadData("landmark_points").then((d) => {
    lmPoints = d.points || {}; centres = d.centres || {}; famous = d.famous || []; lmVer++; app.invalidate?.();
  }, () => {});
  // the real local streets, at the closest zooms (streets.js); a city with none keeps the drawn street grid
  const streets = makeStreets(app);
  const boxCache = new Map();
  const cityBox = (c) => {
    let b = boxCache.get(c);
    if (!b) {
      const h = c.tile_km / 2;
      b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const t of c.tiles) { b[0] = Math.min(b[0], t.x - h); b[1] = Math.min(b[1], t.y - h); b[2] = Math.max(b[2], t.x + h); b[3] = Math.max(b[3], t.y + h); }
      boxCache.set(c, b);
    }
    return b;
  };
  const realStreets = (c, s) => realStreetZoom(s) && streets.state(...cityBox(c)) !== "none";
  // Sites in a city drawn as painted pictures at the sprite zooms (heritage sites, campuses, military sites, ports):
  // [{img, x, y, km, label, it, hidden}] for a city, at their real points; one picture per spot (the first in priority
  // order), the others at that spot hidden (no picture, no badge: hover still finds them).
  function citySites(c) {
    const m = app.mapArt?.model;
    if (!m) return [];
    const h = c.tile_km / 2, b = cityBox(c);
    const out = [];
    const groups = [["wonder", m.wonders, 0.45], ["fort", m.installations, 0.36], ["port", m.ports, 0.5]];
    for (const [kind, list, km] of groups) {
      for (const it of list || []) {
        const x = it.x0 ?? it.x, y = it.y0 ?? it.y;
        if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
        if (!c.tiles.some((t) => Math.abs(x - t.x) <= h && Math.abs(y - t.y) <= h)) continue;
        const sp = siteSprite(kind, it.data, it.coastal !== false);
        if (!sp) continue;
        const hidden = out.some((o) => !o.hidden && Math.hypot(o.x - x, o.y - y) < (o.km + km) * 0.45);
        const label = kind === "wonder" ? (it.data.short || it.data.name) : null;
        out.push({ img: sp.img, x, y, km, lots: 2.2, label, it, hidden });
      }
    }
    // other well-known buildings (landmark_points.json famous), at their real points, named
    for (const [x, y, name, sprite] of famous) {
      if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
      if (!c.tiles.some((t) => Math.abs(x - t.x) <= h && Math.abs(y - t.y) <= h)) continue;
      const sp = spriteByName(sprite);
      if (sp) out.push({ img: sp.img, x, y, km: 0.2, lots: 1.6, label: name, it: null, hidden: false });
    }
    return out;
  }
  const paintedCache = new WeakMap();
  // is this site (a layers item) drawn as a picture by the city layer at this zoom? (layers/ then draws no badge)
  app.cityArt = {
    streets, // the real streets (streets.js): ext/citylife drives on them
    // the parks a render drew (vp: that render's view, as drawnFor; else the last render's, which may be a share image's)
    parks: (vp) => (vp ? drawnByVp.get(vp)?.parks : parkSpots) || [],
    // the pictures the render of view vp drew (exactly what is on screen), or null: {lots, inBox(x0, y0, x1, y1)}
    drawnFor(vp) {
      const d = vp && drawnByVp.get(vp);
      if (!d) return null;
      return {
        lots: d.lots,
        inBox(x0, y0, x1, y1) {
          const out = new Set();
          for (let gx = Math.floor(x0 / DRAWN_CELL); gx <= Math.floor(x1 / DRAWN_CELL); gx++) {
            for (let gy = Math.floor(y0 / DRAWN_CELL); gy <= Math.floor(y1 / DRAWN_CELL); gy++) {
              for (const i of d.grid.get(gx * 100003 + gy) || []) out.add(i);
            }
          }
          return out;
        },
      };
    },
    cityAt(x, y) { // {city, tile} under a point, or null
      if (!doc) return null;
      for (const [id, c] of Object.entries(doc.cities)) {
        const b = cityBox(c);
        if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
        const h = c.tile_km / 2;
        for (const t of c.tiles) if (Math.abs(x - t.x) <= h && Math.abs(y - t.y) <= h) return { id, city: c, tile: t };
      }
      return null;
    },
    painted(it, o) {
      if (!active(o.Rpx) || !spriteMode(o.s)) return false;
      const m = app.mapArt?.model;
      if (!m) return false;
      const key = `${spritesOn}|${m.wonders?.length}|${m.installations?.length}|${m.ports?.length}`;
      let set = paintedCache.get(m);
      if (!set || set.key !== key) {
        set = new Set();
        set.key = key;
        for (const c of Object.values(doc.cities)) for (const p of citySites(c)) if (p.it) set.add(p.it);
        paintedCache.set(m, set);
      }
      return set.has(it);
    },
  };
  // tiles in the view: [{city id, city, tile, k}]
  function inView(vp) {
    const out = [];
    for (const [id, c] of Object.entries(doc.cities)) {
      const T = c.tile_km;
      c.tiles.forEach((t, k) => {
        if (t.x + T / 2 + T < vp.x0 || t.x - T / 2 - T > vp.x1 || t.y + T / 2 + T < vp.y0 || t.y - T / 2 > vp.y1) return;
        out.push({ id, c, t, k, T });
      });
    }
    return out;
  }
  const seedOf = (id, k) => (Number(id) || 1) * 101 + k;
  // Keep-clear lines for a tile: the real highways and rail (roads.json) and arterials (regional road tiles) across it.
  // clear(x, y, r) → false where a building of radius r (km) at (x, y) would stand on one. Cached per tile until the
  // roads change.
  const clearCache = new Map();
  const READY_KM = 0.5;
  const clearFast = new Map(); // "city|tile" → {gv, fn}: the last answer while nothing has changed
  // All highway and rail segments on a NET_CELL km grid, built once per network (an index into a flat array).
  const NET_CELL = 4;
  let netIx = null, netOf = null;
  function netIndex(net) {
    if (!net) return null;
    if (netOf === net) return netIx;
    const segs = [], cells = new Map();
    const add = (lines, half) => {
      for (const [, , f2] of lines || []) {
        for (let i = 0; i + 3 < f2.length; i += 2) {
          const ax = f2[i], ay = f2[i + 1], bx = f2[i + 2], by = f2[i + 3];
          const at = segs.length;
          segs.push(ax, ay, bx, by, half);
          const gx0 = Math.floor(Math.min(ax, bx) / NET_CELL), gx1 = Math.floor(Math.max(ax, bx) / NET_CELL);
          const gy0 = Math.floor(Math.min(ay, by) / NET_CELL), gy1 = Math.floor(Math.max(ay, by) / NET_CELL);
          for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
            const k = gx * 100003 + gy;
            let l = cells.get(k);
            if (!l) cells.set(k, (l = []));
            l.push(at);
          }
        }
      }
    };
    add(net.roadLines, 0.07);
    add(net.railLines, 0.035);
    netIx = { segs, cells };
    netOf = net;
    return netIx;
  }
  // changes whenever any data a clearance reads loads anywhere (a cheap check before the per-tile ones)
  const clearGv = () => `${streets.version()}|${app.localRoads?.version?.() ?? 0}|` +
    `${app.realGeo?.tilesVersion?.() ?? app.realGeo?.version?.() ?? 0}|${app.mapArt?.model?.net ? 1 : 0}`;
  // the box a tile's clearance reads (its square grown by half a km) and a key of the data in it: the street and road
  // tiles loaded there, the network, and which water tiles its rivers come from (the city level when loaded, else the
  // finest level loaded over the box)
  function clearKeyOf(it) {
    const T = it.T, x0 = it.t.x - T / 2 - 0.5, y0 = it.t.y - T / 2 - 0.5, x1 = x0 + T + 1, y1 = y0 + T + 1;
    const geoTiles = app.realGeo?.cityTilesKey?.(x0, y0, x1, y1);
    const key = `${streets.sigIn(x0, y0, x1, y1)}|${app.localRoads?.sigIn?.(x0, y0, x1, y1) ?? 0}|${app.mapArt?.model?.net ? 1 : 0}|` +
      `${geoTiles ? "c" + geoTiles : "f" + (app.realGeo?.riversKey?.(x0, y0, x1, y1) ?? "")}`;
    return { key, geoTiles, x0, y0, x1, y1 };
  }
  function clearFor(it) {
    const net = app.mapArt?.model?.net;
    // nothing loaded or changed anywhere since this tile last asked: its function as it was (no per-tile checks)
    const gv = clearGv();
    const fk = `${it.id}|${it.k}`;
    const fast = clearFast.get(fk);
    if (fast && fast.gv === gv) return fast.fn;
    // rebuilt only when the data over this tile changes (not on every tile arriving anywhere on the map)
    const { key, geoTiles, x0, y0, x1, y1 } = clearKeyOf(it);
    const ck = `${it.id}|${it.k}|${key}`;
    const f = clearCache.get(ck);
    if (f) { clearFast.set(fk, { gv, fn: f }); return f; }
    const segs = []; // [x0, y0, x1, y1, halfWidthKm]
    // highways and rail from the network index (built once), only the cells this tile covers
    const ix = netIndex(net);
    if (ix) {
      const seen = new Set();
      for (let gx = Math.floor(x0 / NET_CELL); gx <= Math.floor(x1 / NET_CELL); gx++) {
        for (let gy = Math.floor(y0 / NET_CELL); gy <= Math.floor(y1 / NET_CELL); gy++) {
          for (const i of ix.cells.get(gx * 100003 + gy) || []) {
            if (seen.has(i)) continue;
            seen.add(i);
            segs.push(ix.segs[i], ix.segs[i + 1], ix.segs[i + 2], ix.segs[i + 3], ix.segs[i + 4]);
          }
        }
      }
    }
    const riv = (geoTiles ? app.realGeo.cityRiversIn(x0, y0, x1, y1) : app.realGeo?.fixedRiversIn?.(x0, y0, x1, y1)) || [];
    for (let i = 0; i < riv.length; i += 5) segs.push(riv[i], riv[i + 1], riv[i + 2], riv[i + 3], riv[i + 4]);
    const art = [...(app.localRoads?.arterialsIn?.(x0, y0, x1, y1) || []), ...(streets.majorIn(x0, y0, x1, y1))];
    for (let i = 0; i < art.length; i += 4) segs.push(art[i], art[i + 1], art[i + 2], art[i + 3], 0.03);
    const col = app.localRoads?.collectorsIn?.(x0, y0, x1, y1) || [];
    for (let i = 0; i < col.length; i += 4) segs.push(col[i], col[i + 1], col[i + 2], col[i + 3], 0.016);
    // bucket the segments on a 0.5 km grid (each in every cell its widened box meets), so a block checks a few
    const G = 0.5, grid = new Map();
    for (let i = 0; i < segs.length; i += 5) {
      const pad = segs[i + 4] + 0.35;
      const gx0 = Math.floor((Math.min(segs[i], segs[i + 2]) - pad) / G), gx1 = Math.floor((Math.max(segs[i], segs[i + 2]) + pad) / G);
      const gy0 = Math.floor((Math.min(segs[i + 1], segs[i + 3]) - pad) / G), gy1 = Math.floor((Math.max(segs[i + 1], segs[i + 3]) + pad) / G);
      for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
        const k = gx * 100003 + gy;
        let l = grid.get(k);
        if (!l) grid.set(k, (l = []));
        l.push(i);
      }
    }
    const fn = (x, y, r) => {
      const l = grid.get(Math.floor(x / G) * 100003 + Math.floor(y / G));
      if (!l) return true;
      for (const i of l) {
        const ax = segs[i], ay = segs[i + 1], dx = segs[i + 2] - ax, dy = segs[i + 3] - ay;
        const L2 = dx * dx + dy * dy || 1e-9;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
        if (Math.hypot(x - ax - t * dx, y - ay - t * dy) < r + segs[i + 4]) return false;
      }
      return true;
    };
    if (clearCache.size > 20000) { clearCache.clear(); clearFast.clear(); }
    clearCache.set(ck, fn);
    clearFast.set(fk, { gv, fn });
    return fn;
  }

  // A city's ground (lawn, blocks, streets, airfield) at the zooms of the drawn city, painted once per zoom into a
  // picture and stamped on every render after: hundreds of little circles and a clip by them, per city per render,
  // were most of a render's GPU time at the region zooms. Not at the sprite zooms (the city is far bigger than the
  // screen there, and the real streets are drawn per render).
  const groundMargin = (c, s) => Math.max(2 / s, c.tile_km * 0.4);
  // The same for its drawn buildings (the zooms between the ground's and the building sprites'): one picture of all its
  // tiles' buildings, keyed by the data they keep clear of (roads, rivers) and its landmark picture.
  // Pictures are painted in idle time (a render that finds none draws the city directly, the same), the buildings a
  // few tiles per idle slice, so neither a render nor an idle task grows long; kept least recently used first within
  // PIC_BUDGET device pixels.
  const PIC_MAX_PX = 4096; // a side larger than this: always drawn directly
  const PIC_BUDGET = 48e6; // device pixels kept (~190 MB at most; far less in practice)
  const pics = new Map(); // key → {cv, x0, y0, w, h, px}
  const cityKeys = new WeakMap();
  let picPx = 0, cityN = 0;
  const cityKey = (c) => { let id = cityKeys.get(c); if (id == null) cityKeys.set(c, (id = ++cityN)); return id; };
  function picGet(key) {
    const g = pics.get(key);
    if (g) { pics.delete(key); pics.set(key, g); } // most recently used last
    return g || null;
  }
  function picPut(key, g) {
    const old = pics.get(key);
    if (old) { picPx -= old.px; pics.delete(key); }
    pics.set(key, g);
    picPx += g.px;
    for (const [k, v] of pics) { // the least recently used go first
      if (picPx <= PIC_BUDGET) break;
      pics.delete(k); picPx -= v.px;
    }
  }
  // a canvas over the box [x0, y0, w, h] (km) at scale s, or null when it would be too big
  function picCanvas(x0, y0, w, h, s, dpr) {
    const W = Math.ceil(w * s * dpr), H = Math.ceil(h * s * dpr);
    if (W > PIC_MAX_PX || H > PIC_MAX_PX || W < 1 || H < 1) return null;
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const g = cv.getContext("2d");
    g.setTransform(W / w, 0, 0, H / h, (-x0 * W) / w, (-y0 * H) / h);
    return { cv, g, x0, y0, w, h, px: W * H };
  }
  const picJobs = new Map(); // key → step(deadline) → true when done
  let picHandle = 0;
  const idle = typeof requestIdleCallback === "function"
    ? (fn) => requestIdleCallback(fn, { timeout: 1500 })
    : (fn) => setTimeout(() => fn({ timeRemaining: () => 8, didTimeout: false }), 120);
  function queuePic(key, step) {
    if (picJobs.has(key) || pics.has(key)) return;
    picJobs.set(key, step);
    if (!picHandle) picHandle = idle(runPics);
  }
  function runPics(deadline) {
    picHandle = 0;
    const t0 = performance.now();
    for (const [key, step] of picJobs) {
      if (performance.now() - t0 > 10 || (deadline.timeRemaining() < 3 && performance.now() - t0 > 2)) break;
      if (pics.has(key)) { picJobs.delete(key); continue; } // painted meanwhile (a warm-up)
      if (step(t0)) picJobs.delete(key);
    }
    if (picJobs.size) picHandle = idle(runPics);
  }

  function groundKey(c, s, dpr) { return `g|${cityKey(c)}|${dpr}|${s}`; } // the backdrop, quick and sharp renders: each theirs
  // now: paint it at once if missing (idle-time callers); else only queue it
  function groundPicture(c, s, dpr, now = false) {
    if (c.tile_km * s < 10) return null; // too small for any ground (drawCityGround draws nothing)
    const key = groundKey(c, s, dpr);
    const got = picGet(key);
    if (got) return got;
    const make = () => {
      const b = cityBox(c), m = groundMargin(c, s);
      const pc = picCanvas(b[0] - m, b[1] - m, b[2] - b[0] + 2 * m, b[3] - b[1] + 2 * m, s, dpr);
      if (pc) { drawCityGround(pc.g, c, s, null); picPut(key, { cv: pc.cv, x0: pc.x0, y0: pc.y0, w: pc.w, h: pc.h, px: pc.px }); }
      return true;
    };
    if (now) { picJobs.delete(key); make(); return picGet(key); }
    queuePic(key, make);
    return null;
  }

  // the data a city's buildings depend on: its landmark picture and every one of its tiles' clearance keys (the very
  // keys clearFor uses), hashed; worked out again only when some data has loaded since (clearGv)
  const sigOf = new WeakMap(); // city → {gv, lm, sig}
  function buildingsSig(c, items) {
    const lm = items.some((it) => it.t.t === "downtown" && tileLandmarkImage(it.id)) ? 1 : 0;
    const gv = clearGv();
    const got = sigOf.get(c);
    if (got && got.gv === gv && got.lm === lm) return got.sig;
    let h = 2166136261;
    for (const it of items) for (const ch of clearKeyOf(it).key + ";") h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    const sig = `${lm}|${(h >>> 0).toString(36)}|${items.length}`;
    sigOf.set(c, { gv, lm, sig });
    return sig;
  }
  const BUILD_UP_KM = 3.2, BUILD_SIDE_KM = 0.3; // the tallest tower or a landmark picture rises this far above its lot
  // the city's buildings picture if painted, else null (and it is queued); all: every tile of the city, [{id, c, t, k, T}]
  function buildingsPicture(c, all, s, dpr) {
    const key = `b|${cityKey(c)}|${dpr}|${s}|${buildingsSig(c, all)}`;
    const got = picGet(key);
    if (got) return got;
    const b = cityBox(c), side = BUILD_SIDE_KM + 2 / s;
    const x0 = b[0] - side, y0 = b[1] - BUILD_UP_KM, w = b[2] - b[0] + 2 * side, h = b[3] - b[1] + BUILD_UP_KM + side;
    if (Math.ceil(w * s * dpr) > PIC_MAX_PX || Math.ceil(h * s * dpr) > PIC_MAX_PX) return null;
    const order = all.slice().sort((p, q) => p.t.y - q.t.y);
    let pc = null, i = 0;
    queuePic(key, (t0) => {
      pc ||= picCanvas(x0, y0, w, h, s, dpr);
      if (!pc) return true;
      for (; i < order.length && performance.now() - t0 < 10; i++) drawTileBuildings(pc.g, order[i], s);
      if (i < order.length) return false;
      picPut(key, { cv: pc.cv, x0, y0, w, h, px: pc.px });
      return true;
    });
    return null;
  }
  function drawTileBuildings(ctx, it, s) {
    const lm = it.t.t === "downtown" ? tileLandmarkImage(it.id) : null;
    // (the keep-off-the-roads test made only if the tile is big enough on screen for buildings to be drawn)
    let cf = null;
    drawBuildings(ctx, it.t, it.T, s, seedOf(it.id, it.k), lm, it.c.pop, (x, y, r) => (cf ||= clearFor(it))(x, y, r), cityFrame(it.c), it.c);
  }
  // Where a lot of width w (km) centred on (x, y) stands against the water (rivers and lakes of the city level):
  // "wet" water under its footprint or on its bank (nothing is built there), "LL" / "LR" the water just off its
  // front-left / front-right edge only (a waterfront lot, facing the water), "near" water within two lots, else "".
  const BANK_K = 0.14; // the bank kept clear of buildings, as a share of the lot's width
  const WATER_SIDE = 0.4; // the share of a waterfront lot along its water side that its picture paints as bank and water
  function waterAt(x, y, pad) {
    const r = app.realGeo?.cityWaterAt?.(x, y, pad);
    return r ?? !!app.realGeo?.isWater?.(x, y);
  }
  // Does any water come within pad km of polygon P (a lot's footprint)? The river lines (each at its width, less
  // slack) and the lakes and wide rivers (their outlines), exactly (realGeo.cityWaterTouches); unknown counts as dry.
  function footprintWet(P, pad, slack = 0) {
    return !!app.realGeo?.cityWaterTouches?.(P, pad, slack);
  }
  // trees: for a grove or a willow, which may stand on a bank (no setback): only its footprint off the water ("wet"
  // or "")
  function shore(x, y, w, trees = false) {
    const hx = w / 2, hy = w / 4, pad = Math.min(0.1, w * BANK_K);
    if (app.realGeo?.cityWaterNear?.(x, y, hx * 2.45 + pad) === false) return ""; // clearly inland: no sampling (its farthest probe: 2.4 hx)
    const at = (dx, dy, k, p = 0) => waterAt(x + dx * k, y + dy * k, p);
    // the diamond: left, top, right, bottom corners
    const Lc = [x - hx, y], T = [x, y - hy], R = [x + hx, y], B = [x, y + hy];
    if (trees) return footprintWet([Lc, T, R, B], 0, 0.01) ? "wet" : "";
    // its front sides: water on the edge itself qualifies the lot as a waterfront one (its picture's own strip of water,
    // along the front-left edge, mirrored for the front-right, joins the real water); never both sides
    const edge = (cx) => at(cx / 2, hy / 2, 1) || at(cx * 0.75, hy * 0.25, 1) || at(cx * 0.25, hy * 0.75, 1);
    const LL = edge(-hx), LR = edge(hx);
    if (LL && LR) return "wet";
    // the rest must be dry and clear of the bank: a waterfront lot's building part (without the WATER_SIDE share
    // along its water side, which its picture paints as its own bank and water) with half the bank, its own bank
    // being in the picture
    const mv = (p, q, k) => [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k];
    const P = LL ? [mv(Lc, T, WATER_SIDE), T, R, mv(B, R, WATER_SIDE)] : LR ? [Lc, T, mv(R, T, WATER_SIDE), mv(B, Lc, WATER_SIDE)] : [Lc, T, R, B];
    if (LL || LR ? footprintWet(P, pad * 0.5, 0.01) : footprintWet(P, pad)) return "wet";
    if (LL || LR) return LL ? "LL" : "LR";
    // dry: by the water (within about two lots) or inland
    for (const [dx, dy] of [[-hx, 0], [hx, 0], [0, -hy], [0, hy], [-hx / 2, hy / 2], [hx / 2, hy / 2], [-hx / 2, -hy / 2], [hx / 2, -hy / 2]]) {
      if (at(dx, dy, 1.7) || at(dx, dy, 2.4)) return "near";
    }
    return "";
  }
  // every tile of a city as inView items (made once per city)
  const allItems = new WeakMap();
  function cityItems(id, c) {
    let a = allItems.get(c);
    if (!a) allItems.set(c, (a = c.tiles.map((t, k) => ({ id, c, t, k, T: c.tile_km }))));
    return a;
  }

  // the bridges: over the rivers (z 53) and under the arterials and highways (54, 55) that run across them
  app.registerStaticLayer({
    id: "citytiles-bridges", z: 53.5, minRpx: 0,
    visible: () => !!doc,
    sig: () => `br|${streets.version()}|${app.localRoads?.version?.() ?? 0}|${app.realGeo?.tilesVersion?.() ?? 0}`,
    draw(ctx, vp, w, o) {
      if (o.quick || !active(o.Rpx) || !realStreetZoom(o.s)) return;
      drawBridges(ctx, vp, o, app, streets);
    },
  });

  app.registerStaticLayer({
    id: "citytiles-ground", z: 52, minRpx: 0,
    visible: () => !!doc,
    sig: () => (doc ? `ct2|${spritesOn}|${streets.version()}` : "none"),
    draw(ctx, vp, w, o) {
      wantSprites(o.s);
      if (!active(o.Rpx)) return;
      const list = inView(vp);
      if (!list.length) return;
      // each city's ground once (one lawn, one street grid, no seams between its tiles), never on the water: clipped
      // to the land within the city's own box (the part of it in view)
      const iso = spriteMode(o.s);
      if (iso && realStreetZoom(o.s)) streets.want(vp);
      for (const c of new Set(list.map((it) => it.c))) {
        const b = cityBox(c), m = groundMargin(c, o.s); // the lawn's soft edge and an airfield reach past the tiles
        const x0 = b[0] - m, y0 = b[1] - m, x1 = b[2] + m, y1 = b[3] + m; // the whole city's box: its clip is kept
        if (x1 < vp.x0 || x0 > vp.x1 || y1 < vp.y0 || y0 > vp.y1) continue;
        ctx.save();
        if (app.realGeo.clipBox) app.realGeo.clipBox(ctx, x0, y0, x1, y1); else app.realGeo.clip?.(ctx, vp);
        const real = iso && realStreets(c, o.s);
        const pic = iso ? null : groundPicture(c, o.s, vp.dpr);
        if (pic) ctx.drawImage(pic.cv, pic.x0, pic.y0, pic.w, pic.h);
        else drawCityGround(ctx, c, o.s, iso ? (g) => (real ? streets.draw(g, vp, o.s) : drawIsoStreets(g, c, o.s)) : null);
        ctx.restore();
      }
    },
  });

  let placed = [];
  // the places to play and walk the last render drew (parkland and park lots): ext/citylife puts people there
  let parkSpots = [];
  // every picture the last render drew: [x, y (its foot), img, left, top, w, h] in km, on a grid of DRAWN_CELL km cells
  const DRAWN_CELL = 0.1;
  // kept per render (its vp object), so a warm-up render at another zoom never replaces what the screen shows
  let drawnLots = [];
  const drawnByVp = new WeakMap();
  // the grid is made on the first look-up (only ext/citylife asks, at the street zooms): zoomed out a picture covers
  // hundreds of cells and thousands are drawn, which made indexing every render the slowest part of it
  function indexDrawn(vp) {
    const lots = drawnLots;
    let grid = null;
    drawnByVp.set(vp, {
      lots,
      parks: parkSpots,
      get grid() {
        if (grid) return grid;
        grid = new Map();
        lots.forEach((d, i) => {
          for (let gx = Math.floor(d[3] / DRAWN_CELL); gx <= Math.floor((d[3] + d[5]) / DRAWN_CELL); gx++) {
            for (let gy = Math.floor(d[4] / DRAWN_CELL); gy <= Math.floor((d[4] + d[6]) / DRAWN_CELL); gy++) {
              const k = gx * 100003 + gy;
              let l = grid.get(k);
              if (!l) grid.set(k, (l = []));
              l.push(i);
            }
          }
        });
        return grid;
      },
    });
  }
  app.registerStaticLayer({
    id: "citytiles-buildings", z: 56, minRpx: 0,
    visible: () => !!doc,
    // idle time before a pan: the tiles' keep-off-the-roads tests and the cities' ground shapes for the view around
    warm(ctx, vp, w, o) {
      if (!active(o.Rpx)) return;
      const t0 = performance.now();
      const list = inView(vp);
      // the cities' ground pictures for this zoom and resolution (see groundPicture)
      if (!spriteMode(o.s)) {
        for (const c of new Set(list.map((it) => it.c))) {
          if (c.tile_km * o.s >= 10) groundPicture(c, o.s, vp.dpr, true);
          if (performance.now() - t0 > 8) return; // idle time: a few at a time (the rest are made when drawn)
        }
      }
      for (const it of list) {
        if (it.T * o.s < 24) continue; // no buildings drawn on it at this zoom
        clearFor(it);
        if (performance.now() - t0 > 8) break;
      }
    },
    sig: () => (doc ? `ct1|${app.localRoads?.version?.() ?? 0}|${spritesOn}|${streets.version()}|${chunkWave}` : "none"),
    draw(ctx, vp, w, o) {
      if (o.quick) return; // the backdrop: no buildings
      placed = [];
      parkSpots = [];
      drawnLots = [];
      if (!active(o.Rpx)) return;
      const list = inView(vp).sort((a, b) => a.t.y - b.t.y);
      const iso = spriteMode(o.s);
      if (iso) {
        // the sprite lots, city by city; tile types without sprites keep the drawn art below
        for (const c of new Set(list.map((it) => it.c))) {
          const items = list.filter((it) => it.c === c);
          // every tile of the city (a chunk reaches past the view, and is kept): each lot checked against its own tile's roads
          const byTile = new Map(cityItems(items[0].id, c).map((it) => [it.t, it]));
          const h = c.tile_km / 2;
          const tileAt = (x, y) => { for (const t of c.tiles) if (Math.abs(x - t.x) <= h && Math.abs(y - t.y) <= h) return t; return null; };
          // the city's landmark picture stands on its own plaza in the downtown, sized like a big block
          const landmarks = [];
          // at its real point whenever that is near the view (not only when the downtown tile is: Horseshoe Falls is
          // 15 km from downtown St. Catharines); without one, on the downtown tile
          const cid = items[0].id;
          const lmImg = tileLandmarkImage(cid);
          const natural = NATURAL.has(LANDMARKS[cid]?.motif);
          if (natural) {
            const pt = lmPoints[cid];
            if (pt) landmarks.push({ img: null, x: pt[0], y: pt[1], lots: 0.01, label: LANDMARKS[cid].landmark });
          } else if (lmImg) {
            const pt = lmPoints[cid];
            const near = pt && c.tiles.some((t) => Math.abs(pt[0] - t.x) <= c.tile_km * 1.5 && Math.abs(pt[1] - t.y) <= c.tile_km * 1.5);
            const dt = c.tiles.find((t) => t.t === "downtown"); // the city's, in view or not (the lots must not depend on the view)
            // a landmark whose real point is far from the city (Kirkfield's lift lock, 31 km from Lindsay) is not drawn
            // in it; one with no known point stands on the downtown tile
            if (near) landmarks.push({ img: lmImg, x: pt[0], y: pt[1], km: 0.3 });
            else if (!pt && dt) landmarks.push({ img: lmImg, x: dt.x + c.tile_km * 0.08, y: dt.y + c.tile_km * 0.22 });
          }
          // the city's heritage sites, campuses, military sites and ports: painted pictures at their real points
          // (layers/ draws no badge for them here)
          for (const p of citySites(c)) if (!p.hidden) landmarks.push(p);
          const real = realStreets(c, o.s);
          drawIsoLots(ctx, c, o.s, vp, {
            landmarks, key: c.name + c.tiles[0].x, streets: real && streetZoom(o.s) ? streets : null, dense: real && !streetZoom(o.s),
            realStreets: real ? streets : null, spots: parkSpots, drawn: drawnLots, centre: centres[items[0].id] || c.centre || null, arterials: (a, b, c2, d) => [...(app.localRoads?.arterialsIn?.(a, b, c2, d) || []), ...streets.majorIn(a, b, c2, d)],
            collectors: (a, b, c2, d) => app.localRoads?.collectorsIn?.(a, b, c2, d) || [],
            // the lots keep off the plazas: placed again (once) when a landmark or site picture arrives, never otherwise
            version: `${app.mapArt?.model?.net ? 1 : 0}|${lmVer}|${landmarks.map((m) => `${m.x.toFixed(3)},${m.y.toFixed(3)},${m.img ? 1 : 0}`).join(";")}`,
            // a block is placed once all it depends on has loaded: the streets, the regional roads, the water
            // (grown by READY_KM: a road or river that close to the block's edge still moves its buildings)
            ready: (a, b, c2, d) => (a -= READY_KM, b -= READY_KM, c2 += READY_KM, d += READY_KM,
              !!app.mapArt?.model?.net && (!real || (streets.want({ x0: a, y0: b, x1: c2, y1: d }), streets.state(a, b, c2, d) !== "loading")) &&
              (app.localRoads?.readyIn?.(a, b, c2, d) ?? true) && (app.realGeo?.readyIn?.(a, b, c2, d) ?? true)),
            built: (x, y) => builtAt(c, x, y),
            wet: (x, y) => !!(app.realGeo?.cityIsWater?.(x, y) ?? app.realGeo?.isWater?.(x, y)),
            shore,
            // new chunks: a little per render while the map moves; a share image (rendered once) all of them
            budgetMs: o.snapshot ? Infinity : app.inMotion?.() ? 12 : 60,
            tileAt,
            clear: (x, y, r) => { const t = tileAt(x, y), it = t && byTile.get(t); return !it || clearFor(it)(x, y, r); },
          });
        }
      }
      indexDrawn(vp);
      // the drawn buildings: a city's picture once painted (see buildingsPicture), else tile by tile as before
      const stamped = new Map(); // city → its picture, or null (drawn directly)
      for (const it of list) {
        placed.push(it);
        if (iso && hasSprites(it.t.t)) continue;
        if (!iso && it.T * o.s >= 24 && !o.quick) {
          if (!stamped.has(it.c)) {
            const pic = buildingsPicture(it.c, cityItems(it.id, it.c), o.s, vp.dpr);
            stamped.set(it.c, pic);
            if (pic) ctx.drawImage(pic.cv, pic.x0, pic.y0, pic.w, pic.h);
          }
          if (stamped.get(it.c)) continue;
        }
        drawTileBuildings(ctx, it, o.s);
      }
    },
    hit(x, y) {
      for (const it of placed) if (Math.abs(x - it.t.x) <= it.T / 2 && Math.abs(y - it.t.y) <= it.T / 2) return it;
      return null;
    },
    tooltip(it) {
      const ty = types.get(it.t.t) || { name: it.t.t, rule: "" };
      const t = it.t;
      if (it.c.us) {
        return `<b>${esc(it.c.name)}</b> · ${esc(tr(ty.name))} <span class="muted">${tr("United States")}</span><br>` +
          `${Math.round(t.built * 100)}% ${tr("built up")} · ${t.street_km} ${tr("km of streets per km²")}` +
          `<br><span class="muted">${esc(tr("US Census Bureau TIGER/Line: 2020 urban area and its streets. Buildings are drawn to match, not surveyed."))}</span>`;
      }
      const extra = [t.airport ? `${tr("airport")} ${esc(t.airport)}` : "", t.port ? tr("port authority") : ""].filter(Boolean).join(" · ");
      return `<b>${esc(it.c.name)}</b> · ${esc(tr(ty.name))} <span class="muted">${tr("tile")} ${it.k + 1}/${it.c.tiles.length}, ${it.T} × ${it.T} km</span><br>` +
        `${fmt(t.dw)} ${tr("dwellings")} · ${fmt(t.den)} ${tr("per km² of land")} · ${Math.round(t.urban * 100)}% ${tr("built up")}` +
        (extra ? `<br>${extra}` : "") +
        `<br><span class="muted">${esc(tr(ty.rule))} ${esc(tr("Buildings and small streets are drawn to match these numbers, not surveyed."))}</span>`;
    },
  });
}
