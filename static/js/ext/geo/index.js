// Real geography at the region zooms: the ocean, lakes, rivers and borders on their real outline (geo_tiles.json and
// its tiles in data/geo/<level>/, CanVec 1:1,000,000), painted in the map's own water style. From GEO level g0's
// min_rpx up, render/map.js hands the water to this layer (see `geo` below): it paints the land colour of the hexes
// everywhere, then pours the real ocean and lakes over it (shallows along the coast, a foam line, the lake shore),
// clips the hex grid and the terrain glyphs to the real land, and draws the real rivers and borders instead of the
// hex ones. Zoomed out further the hex map stays as it is.
//
// Levels: g0 (400 km tiles, for the first region zooms), g1 (200 km), g2 (100 km, full detail). The finest level for
// the zoom is loaded; while its tiles arrive the map draws a coarser level whose tiles are all here, or the hex map.
import { drawFalls, drawRapids } from "../../render/art/falls.js";
import { LAKE_RGB } from "../../render/art/water.js";
import { drawOceanTexture } from "../../render/art/water.js";
import { maskCanvases, drawTextures } from "../../render/art/landtex.js";
import { shape, fillPath, strokePath, dashRuns, strokeDashed, polyDist, segPolyDist } from "./clip.js";

const MAX_LOADS = 6;
// one Chaikin corner-cutting pass over a polyline [x, y, …], its two ends kept
function chaikin(p) {
  if (p.length < 6) return p;
  const out = [p[0], p[1]];
  for (let i = 0; i + 3 < p.length; i += 2) {
    const ax = p[i], ay = p[i + 1], bx = p[i + 2], by = p[i + 3];
    if (i > 0) out.push(0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by);
    if (i + 4 < p.length) out.push(0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by);
  }
  out.push(p[p.length - 2], p[p.length - 1]);
  return out;
}
const decoded = (img) => (img.decode ? img.decode().catch(() => {}) : Promise.resolve());
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const mix = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);

export function install(app) {
  let index = null;
  let ver = 0;
  let inflight = 0;
  const tiles = new Map(); // "level/key" → {state, ...paths}
  const queue = [];
  let cur = null; // the tiles chosen for this frame: [{...paths}]
  // Painted land (land_tiles.json, PNG tiles of land cover + hill shading), terrain view only.
  let land = null;
  const images = new Map(); // "level/key" → {state, img}
  app.loadData("land_tiles").then((d) => {
    land = d;
    land.levels.sort((a, b) => a.min_rpx - b.min_rpx);
    ver++;
    app.invalidate?.();
  }, () => {});
  function landTiles(lv, vp, request) {
    const T = lv.tile_km;
    const out = [];
    let missing = 0;
    for (let ty = Math.floor(vp.y0 / T); ty <= Math.floor(vp.y1 / T); ty++) {
      for (let tx = Math.floor(vp.x0 / T); tx <= Math.floor(vp.x1 / T); tx++) {
        const key = `${tx}_${ty}`;
        const meta = lv.tiles[key];
        if (!meta) continue;
        const id = `${lv.id}/${key}`;
        const t = images.get(id);
        if (t?.state === "ready") {
          // the cover mask (farmland, forest) for the textures: fetched with the tile, never waited for
          if (meta[2] && !t.mask && request) {
            t.mask = { state: "loading" };
            const mi = new Image();
            mi.onload = () => decoded(mi).then(() => { t.mask = { state: "ready", masks: maskCanvases(mi) }; ver++; app.invalidate?.(); });
            mi.onerror = () => { t.mask = { state: "failed" }; };
            mi.src = `data/${land.dir || "land"}/${lv.id}/${key}.m.png?v=${meta[2]}`;
          }
          out.push({ img: t.img, x: tx * T, y: ty * T, T, masks: t.mask?.masks || null, rot: meta[3] || 0 });
        }
        else if (t?.state !== "failed") {
          missing++;
          if (!t && request) {
            const img = new Image();
            const rec = { state: "loading", img };
            images.set(id, rec);
            // decoded off the main thread before it is drawn (a first drawImage would decode it there, mid-pan)
            img.onload = () => decoded(img).then(() => { rec.state = "ready"; ver++; app.invalidate?.(); app.requestDraw(); });
            img.onerror = (err) => { rec.state = "failed"; ver++; app.invalidate?.(); console.warn(`land tile ${id} failed to load`, err); };
            img.src = `data/${land.dir || "land"}/${lv.id}/${key}.png?v=${meta[1]}`;
          }
        }
      }
    }
    return missing ? null : out;
  }

  // Real province outlines (provinces.json) for the selected province and for picking the province under the
  // pointer, as Path2D per abbreviation on the world. Loaded on the first need (hover, click, a selection), not at start.
  let provincesAsked = false;
  const needProvinces = () => {
    if (provincesAsked) return;
    provincesAsked = true;
    loadProvinces();
  };
  const loadProvinces = () => app.loadData("provinces").then((d) => {
    const paths = {};
    for (const [abbr, rings] of Object.entries(d.provinces || {})) {
      const p = new Path2D();
      for (const f of rings) {
        p.moveTo(f[0], f[1]);
        for (let i = 2; i + 1 < f.length; i += 2) p.lineTo(f[i], f[i + 1]);
        p.closePath();
      }
      paths[abbr] = p;
    }
    app.w.provincePaths = paths;
    app.requestDraw();
  }, () => { provincesAsked = false; });

  app.loadData("geo_tiles").then((d) => {
    index = d;
    index.levels.sort((a, b) => a.min_rpx - b.min_rpx);
    ver++;
    app.invalidate?.();
    app.requestDraw();
  }, () => {});

  // ripples and sun glints on water in town (a tile of short light strokes, a constant size on screen)
  const CITY_WATER_RPX = 220;
  let rippleTile = null;
  function ripples() {
    if (rippleTile) return rippleTile;
    const N = 160, c = document.createElement("canvas");
    c.width = c.height = N;
    const g = c.getContext("2d");
    g.lineCap = "round";
    const h = (k, i) => { const x = Math.sin(k * 127.1 + i * 311.7) * 43758.5453; return x - Math.floor(x); };
    for (let k = 0; k < 46; k++) {
      const x = h(k, 1) * N, y = h(k, 2) * N, len = 5 + h(k, 3) * 9, glint = h(k, 4) < 0.18;
      g.strokeStyle = glint ? "rgba(255,255,255,.7)" : "rgba(214,238,246,.38)";
      g.lineWidth = glint ? 1.4 : 1;
      for (const dx of [-N, 0, N]) for (const dy of [-N, 0, N]) {
        g.beginPath();
        g.moveTo(x + dx, y + dy);
        g.quadraticCurveTo(x + dx + len / 2, y + dy - (glint ? 0 : 1.6), x + dx + len, y + dy);
        g.stroke();
      }
    }
    rippleTile = c;
    return c;
  }

  // ---- loading -------------------------------------------------------------------------------------------------
  let tileSeq = 0;
  const clipBoxes = new Map(); // "box|tiles" → the land clip of realGeo.clipBox
  function decode(lv, key, d) {
    const u = index.unit_km;
    const [tx, ty] = key.split("_").map(Number);
    const T = lv.tile_km / u; // tile size in units
    const X0 = tx * T, Y0 = ty * T, X1 = X0 + T, Y1 = Y0 + T;
    // a cut, not a shore: along the tile's edge, or (a level cut on a finer grid, g3) along a grid line
    const C = lv.cut_km ? Math.round(lv.cut_km / u) : 0;
    const onEdge = (ax, ay, bx, by) =>
      (ax === bx && (ax === X0 || ax === X1 || (C && ax % C === 0))) || (ay === by && (ay === Y0 || ay === Y1 || (C && ay % C === 0)));
    // A ring into a fill shape, and its real edges (not the tile cuts) into stroke lines (see clip.js).
    const ring = (a, start, fill, stroke) => {
      let x = a[start], y = a[start + 1];
      const x0 = x, y0 = y;
      const pts = [x * u, y * u];
      let run = null;
      for (let i = start + 2; i <= a.length; i += 2) {
        const last = i >= a.length;
        const nx = last ? x0 : x + a[i], ny = last ? y0 : y + a[i + 1];
        if (!last) pts.push(nx * u, ny * u);
        if (onEdge(x, y, nx, ny)) {
          if (run && stroke) stroke.push(shape(run, true));
          run = null;
        } else {
          run ||= [x * u, y * u];
          run.push(nx * u, ny * u);
        }
        x = nx; y = ny;
      }
      if (run && stroke) stroke.push(shape(run, true));
      fill.push(shape(pts, false));
    };
    // a river (segs given) is smoothed (Chaikin, its ends kept): its corners at the data's vertices made a creek in
    // town a jagged blue zigzag; the segments the buildings and bridges use are the smoothed ones, as drawn
    const line = (a, start, out, segs = null, rank = 0) => {
      let x = a[start], y = a[start + 1];
      let pts = [x * u, y * u];
      for (let i = start + 2; i + 1 < a.length; i += 2) {
        x += a[i]; y += a[i + 1];
        pts.push(x * u, y * u);
      }
      if (segs) {
        pts = chaikin(chaikin(pts));
        for (let i = 2; i < pts.length; i += 2) segs.push(pts[i - 2], pts[i - 1], pts[i], pts[i + 1], rank);
      }
      out.push(shape(pts, true));
    };
    // g: the tile's shapes by kind (o ocean, l0 lakes, l1 dry lakes, i islands, rp rapids: rings; oS coast, lS shore,
    // iS island shore, r0-r2 rivers by rank, b0-b2 borders: lines)
    const g = { o: [], l0: [], l1: [], i: [], rp: [], oS: [], lS: [], iS: [], r0: [], r1: [], r2: [], b0: [], b1: [], b2: [] };
    const t = { state: "ready", n: ++tileSeq, g, hasO: !!(d.o?.length || d.of?.length), hasL: !!d.l?.length };
    for (const a of d.o || []) ring(a, 0, g.o, g.oS);
    // g3 around a coastal city: the 1:50,000 sea, its fill (cut along map-sheet lines: never stroked) and its coast
    for (const a of d.of || []) ring(a, 0, g.o, null);
    for (const a of d.oc || []) line(a, 0, g.oS);
    for (const a of d.l || []) ring(a, 1, a[0] ? g.l0 : g.l1, g.lS);
    for (const a of d.i || []) ring(a, 0, g.i, g.iS);
    // g3: rapids (filled, no shore) and falls crests (their points, km)
    for (const a of d.rp || []) ring(a, 0, g.rp, null);
    t.rp = g.rp.length > 0;
    t.f = (d.f || []).map((a) => {
      const pts = [a[0] * u, a[1] * u];
      let x = a[0], y = a[1];
      for (let i = 2; i + 1 < a.length; i += 2) { x += a[i]; y += a[i + 1]; pts.push(x * u, y * u); }
      return pts;
    });
    t.rseg = []; // river segments [x0, y0, x1, y1, rank], for keeping city buildings off the rivers
    t.box = [X0 * u, Y0 * u, X1 * u, Y1 * u];
    for (const a of d.r || []) line(a, 1, g[`r${Math.min(2, a[0])}`] || g.r2, t.rseg, Math.min(2, a[0]));
    for (const a of d.b || []) line(a, 1, g[`b${a[0]}`] || g.b2);
    // the bounds of everything in the tile (a line may run a little past the tile's square)
    let gx0 = Infinity, gy0 = Infinity, gx1 = -Infinity, gy1 = -Infinity;
    for (const list of Object.values(g)) for (const q of list) {
      if (q.x0 < gx0) gx0 = q.x0;
      if (q.y0 < gy0) gy0 = q.y0;
      if (q.x1 > gx1) gx1 = q.x1;
      if (q.y1 > gy1) gy1 = q.y1;
    }
    t.gbox = gx0 <= gx1 ? [gx0, gy0, gx1, gy1] : null;
    return t;
  }
  // Decoding a tile (its rings into paths) is done a few at a time per frame (DECODE_MS budget), so a burst of
  // arriving tiles never blocks a frame for long.
  const DECODE_MS = 6;
  const toDecode = [];
  let decoding = false;
  function decodeLater(id, lv, key, d) {
    toDecode.push([id, lv, key, d]);
    if (!decoding) { decoding = true; requestAnimationFrame(decodeSome); }
  }
  function decodeSome() {
    const t0 = performance.now();
    while (toDecode.length && performance.now() - t0 < DECODE_MS) {
      const [id, lv, key, d] = toDecode.shift();
      tiles.set(id, decode(lv, key, d));
      ver++;
    }
    app.requestDraw();
    if (toDecode.length) requestAnimationFrame(decodeSome);
    else decoding = false;
  }
  function pump() {
    while (inflight < MAX_LOADS && queue.length) {
      const [lv, key] = queue.shift();
      const id = `${lv.id}/${key}`;
      inflight++;
      fetch(`data/${index.dir || "geo"}/${lv.id}/${key}.json?v=${lv.tiles[key][1]}`)
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .then((d) => { decodeLater(id, lv, key, d); })
        .catch((err) => { tiles.set(id, { state: "failed" }); console.warn(`geo tile ${id} failed to load`, err); })
        .finally(() => { inflight--; pump(); });
    }
  }
  // The level's tiles over the view: null while some are still loading (missing ones are queued, nearest first).
  function levelTiles(lv, vp, request) {
    const T = lv.tile_km;
    const tx0 = Math.floor(vp.x0 / T), ty0 = Math.floor(vp.y0 / T);
    const tx1 = Math.floor(vp.x1 / T), ty1 = Math.floor(vp.y1 / T);
    const out = [], want = [];
    let missing = 0;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = `${tx}_${ty}`;
        // a level with a fallback (g3, only around the cities) takes the fallback level's tile where it has none
        let L = lv;
        if (!lv.tiles[key] && lv.fallback) L = index.levels.find((x) => x.id === lv.fallback) || lv;
        if (!L.tiles[key]) continue; // nothing there: plain land
        const t = tiles.get(`${L.id}/${key}`);
        if (t?.state === "ready") out.push(t);
        else if (t?.state === "failed") continue;
        else {
          missing++;
          if (!t) want.push([Math.hypot(tx - (tx0 + tx1) / 2, ty - (ty0 + ty1) / 2), key, L]);
        }
      }
    }
    if (request && want.length) {
      want.sort((a, b) => a[0] - b[0]);
      for (const [, key, L] of want) {
        tiles.set(`${L.id}/${key}`, { state: "loading" });
        queue.push([L, key]);
      }
      pump();
    }
    return missing ? null : out;
  }

  const RIVER_KM = [0.07, 0.03, 0.012]; // drawn width of a major, named, other river when zoomed in (km)
  const RIVER_BANK_PX = { verge: 9, mud: 3.5, sand: 1.6 }; // the banks of a river line in town, each side
  const RIVER_FROM_RPX = [0, 28, 70]; // the zoom (hex radius px) a rank of river is drawn from
  // a river line's least drawn width (css px), by rank; drawn at least RIVER_KM wide when zoomed in
  const riverPx = (rank, Rpx) => [clamp(Rpx * 0.05, 1.3, 7), clamp(Rpx * 0.03, 0.9, 4), clamp(Rpx * 0.018, 0.6, 2.4)][rank];
  const GEO_MIN_RPX = 0; // the real map at every zoom (until geo_tiles.json says otherwise)
  const LAND_WAIT_MS = 1500;
  let waiting = false, waited = false; // the short wait for the painted land
  const minRpx = () => (index ? index.levels[0].min_rpx : GEO_MIN_RPX);
  let enabled = true; // the "Real coastline" switch of the Map menu
  const on = () => enabled;
  // Is the real geography drawn at this zoom? (other layers ask: the islands' enlarged outlines step aside)
  // clip(ctx, vp): clip to the real land of the current frame (after map.js chose the tiles); a no-op otherwise.
  // isWater(x, y): is this map point (km) in the sea or a lake (and not on one of its islands), by the real geography
  // of the last frame drawn; false when that is not known. version() changes when the loaded geography changes.
  const probe = (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas")).getContext("2d");
  // Is (x, y) on a tile's lakes, sea or wide rivers (and not on an island)? The water raster where it is sure (the
  // point's pixel and its eight neighbours agree); near a shore, where a raster pixel (~25 m at the city level) would
  // put the bank in the water, the real outlines themselves (isPointInPath).
  function polyWet(t, x, y) {
    const b = t.box, m = waterMask(t);
    const i = Math.floor(((x - b[0]) / (b[2] - b[0])) * WATER_PX), j = Math.floor(((y - b[1]) / (b[3] - b[1])) * WATER_PX);
    const v = m[j * WATER_PX + i];
    let sure = i > 0 && j > 0 && i < WATER_PX - 1 && j < WATER_PX - 1;
    for (let dj = -1; sure && dj <= 1; dj++) for (let di = -1; sure && di <= 1; di++) if (m[(j + dj) * WATER_PX + i + di] !== v) sure = false;
    if (sure) return v === 1;
    // near a shore: a fine raster of the FINE_KM block around the point (made once, from the outlines cut to it)
    const bx = Math.floor(x / FINE_KM), by = Math.floor(y / FINE_KM);
    const f = fineBlock(t, bx, by);
    const fi = Math.min(FINE_PX - 1, Math.floor(((x - bx * FINE_KM) / FINE_KM) * FINE_PX));
    const fj = Math.min(FINE_PX - 1, Math.floor(((y - by * FINE_KM) / FINE_KM) * FINE_PX));
    return f[fj * FINE_PX + fi] === 1;
  }
  const FINE_KM = 1, FINE_PX = 256; // ~4 m a pixel
  // exactly: is (x, y) in the water (sea, lakes, wide rivers, and not on an island)? The outlines cut to a few metres
  // round the point, then a point-in-path test (no raster: a pond smaller than a pixel counts)
  // (no water and no shore in its block of the conservative mask: dry at once; else nonzero ray casting against the
  // tile's rings, their edges filed once by BAND_KM rows: a ray to the east meets only its own row's edges)
  const BAND_KM = 0.1;
  function bandsOf(rings) {
    const bands = new Map();
    for (const sh of rings) {
      const v = sh.a, n = v.length;
      for (let i = 0; i < n; i += 2) {
        const ax = v[i], ay = v[i + 1], bx = v[(i + 2) % n], by = v[(i + 3) % n];
        if (ay === by) continue; // horizontal: never crossed by a horizontal ray (half-open rule)
        for (let k = Math.floor(Math.min(ay, by) / BAND_KM); k <= Math.floor(Math.max(ay, by) / BAND_KM); k++) {
          let l = bands.get(k);
          if (!l) bands.set(k, (l = []));
          l.push(ax, ay, bx, by);
        }
      }
    }
    return bands;
  }
  function inRings(bands, x, y) {
    const l = bands.get(Math.floor(y / BAND_KM));
    if (!l) return false;
    // the nonzero rule, as the canvas fills them (overlapping rings add up, never cancel)
    let wind = 0;
    for (let i = 0; i < l.length; i += 4) {
      const ax = l[i], ay = l[i + 1], bx = l[i + 2], by = l[i + 3];
      if ((ay > y) !== (by > y) && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) wind += by > ay ? 1 : -1;
    }
    return wind !== 0;
  }
  function exactWet(t, x, y) {
    if (!blocksWet(t, x, y, 0)) return false;
    t.wBands ||= bandsOf([...t.g.o, ...t.g.l0, ...t.g.l1]);
    if (!inRings(t.wBands, x, y)) return false;
    t.iBands ||= bandsOf(t.g.i);
    return !inRings(t.iBands, x, y);
  }
  // any water in the raster's NEAR_K blocks within r km of (x, y)? (a generous, cheap test)
  function blocksWet(t, x, y, r) {
    const b = t.box, W = WATER_PX / NEAR_K;
    if (!t.nearMask) {
      // conservative: every block the raster calls water, and every block any outline of the water passes through
      // (a lake narrower than a raster pixel, missing from the raster, still marks its blocks)
      const m = waterMask(t), nm = new Uint8Array(W * W);
      for (let j = 0; j < WATER_PX; j++) for (let i = 0; i < WATER_PX; i++) if (m[j * WATER_PX + i]) nm[Math.floor(j / NEAR_K) * W + Math.floor(i / NEAR_K)] = 1;
      const kx = W / (b[2] - b[0]), ky = W / (b[3] - b[1]);
      // every block an edge touches: of the blocks in its bounding box, those its line passes within (corners too)
      for (const kind of ["oS", "lS", "iS"]) {
        for (const sh of t.g[kind]) {
          const v = sh.a, n = v.length;
          for (let q = 0; q + 3 < n; q += 2) {
            const ax = (v[q] - b[0]) * kx, ay = (v[q + 1] - b[1]) * ky, ex = (v[q + 2] - b[0]) * kx, ey = (v[q + 3] - b[1]) * ky;
            const i0 = Math.max(0, Math.floor(Math.min(ax, ex))), i1 = Math.min(W - 1, Math.floor(Math.max(ax, ex)));
            const j0 = Math.max(0, Math.floor(Math.min(ay, ey))), j1 = Math.min(W - 1, Math.floor(Math.max(ay, ey)));
            const dx = ex - ax, dy = ey - ay;
            for (let j = j0; j <= j1; j++) {
              for (let i = i0; i <= i1; i++) {
                if (nm[j * W + i]) continue;
                // the line's side at the block's four corners: not all strictly on one side → it passes through
                const sd = (cx, cy) => dx * (cy - ay) - dy * (cx - ax);
                const c1 = sd(i, j), c2 = sd(i + 1, j), c3 = sd(i, j + 1), c4 = sd(i + 1, j + 1);
                if (!((c1 > 0 && c2 > 0 && c3 > 0 && c4 > 0) || (c1 < 0 && c2 < 0 && c3 < 0 && c4 < 0))) nm[j * W + i] = 1;
              }
            }
          }
        }
      }
      t.nearMask = nm;
    }
    const nm = t.nearMask, sx = W / (b[2] - b[0]), sy = W / (b[3] - b[1]);
    const i0 = Math.max(0, Math.floor((x - r - b[0]) * sx)), i1 = Math.min(W - 1, Math.floor((x + r - b[0]) * sx));
    const j0 = Math.max(0, Math.floor((y - r - b[1]) * sy)), j1 = Math.min(W - 1, Math.floor((y + r - b[1]) * sy));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (nm[j * W + i]) return true;
    return false;
  }
  const NEAR_K = 8; // cityWaterNear's blocks of the water raster (~200 m at the city level)
  let fineCanvas = null;
  function fineBlock(t, bx, by) {
    const fine = (t.fine ||= new Map());
    const key = bx * 100003 + by;
    let f = fine.get(key);
    if (f) return f;
    if (fine.size > 400) fine.clear();
    fineCanvas ||= (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(FINE_PX, FINE_PX) : Object.assign(document.createElement("canvas"), { width: FINE_PX, height: FINE_PX }));
    const g = fineCanvas.getContext("2d", { willReadFrequently: true });
    const x0 = bx * FINE_KM, y0 = by * FINE_KM, box = [x0 - 0.01, y0 - 0.01, x0 + FINE_KM + 0.01, y0 + FINE_KM + 0.01];
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, FINE_PX, FINE_PX);
    const k = FINE_PX / FINE_KM;
    g.setTransform(k, 0, 0, k, -x0 * k, -y0 * k);
    g.fillStyle = "#f00";
    g.fill(fillPath([...t.g.o, ...t.g.l0, ...t.g.l1], box));
    g.fillStyle = "#000";
    g.fill(fillPath(t.g.i, box));
    const d = g.getImageData(0, 0, FINE_PX, FINE_PX).data;
    f = new Uint8Array(FINE_PX * FINE_PX);
    for (let q = 0; q < f.length; q++) f[q] = d[q * 4] > 128 && d[q * 4 + 3] > 128 ? 1 : 0;
    fine.set(key, f);
    return f;
  }
  const WATER_PX = 1024;
  let maskCanvas = null;
  function waterMask(t) {
    if (t.wmask) return t.wmask;
    maskCanvas ||= (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(WATER_PX, WATER_PX) : Object.assign(document.createElement("canvas"), { width: WATER_PX, height: WATER_PX }));
    const g = maskCanvas.getContext("2d", { willReadFrequently: true });
    const [x0, y0, x1, y1] = t.box;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, WATER_PX, WATER_PX);
    const k = WATER_PX / (x1 - x0);
    g.setTransform(k, 0, 0, k, -x0 * k, -y0 * k);
    g.fillStyle = "#f00";
    g.fill(fillPath([...t.g.o, ...t.g.l0, ...t.g.l1], null));
    g.fillStyle = "#000";
    g.fill(fillPath(t.g.i, null));
    const d = g.getImageData(0, 0, WATER_PX, WATER_PX).data;
    const m = new Uint8Array(WATER_PX * WATER_PX);
    for (let i = 0; i < m.length; i++) m[i] = d[i * 4] > 128 && d[i * 4 + 3] > 128 ? 1 : 0;
    t.wmask = m;
    return m;
  }
  // a tile's river segments on a RIVER_CELL km grid, each in every cell within RIVER_REACH km of it (made once)
  const RIVER_CELL = 0.1, RIVER_REACH = 0.12;
  function riverGrid(t) {
    if (t.rgrid) return t.rgrid;
    const g = new Map(), a = t.rseg;
    for (let i = 0; i < a.length; i += 5) {
      const pad = RIVER_KM[a[i + 4]] / 2 + RIVER_REACH;
      for (let gx = Math.floor((Math.min(a[i], a[i + 2]) - pad) / RIVER_CELL); gx <= Math.floor((Math.max(a[i], a[i + 2]) + pad) / RIVER_CELL); gx++) {
        for (let gy = Math.floor((Math.min(a[i + 1], a[i + 3]) - pad) / RIVER_CELL); gy <= Math.floor((Math.max(a[i + 1], a[i + 3]) + pad) / RIVER_CELL); gy++) {
          const k = gx * 100003 + gy;
          let l = g.get(k);
          if (!l) g.set(k, (l = []));
          l.push(i);
        }
      }
    }
    return (t.rgrid = g);
  }
  // the city-level tiles (g3, its fallback where it has none) over a box, all loaded; null if one is not (not requested).
  // partial: the loaded ones (null only if none is)
  // memoised (the same few tiles answer thousands of queries placing a city's lots), per box grown to a Q km grid,
  // until a tile arrives
  const Q = 0.25;
  const tilesMemo = new Map();
  let tilesMemoSeq = -1;
  function cityTilesIn(x0, y0, x1, y1, partial = false) {
    if (tilesMemoSeq !== tileSeq || tilesMemo.size > 20000) { tilesMemo.clear(); tilesMemoSeq = tileSeq; }
    const a = Math.floor(x0 / Q), b = Math.floor(y0 / Q), c = Math.floor(x1 / Q), d = Math.floor(y1 / Q);
    const key = `${a},${b},${c},${d},${partial ? 1 : 0}`;
    let v = tilesMemo.get(key);
    if (v === undefined) {
      v = cityTilesInNow(a * Q, b * Q, (c + 1) * Q, (d + 1) * Q, partial);
      if (v) tilesMemo.set(key, v); // (not "not loaded yet": a tile can fail without a new one arriving)
    }
    return v;
  }
  function cityTilesInNow(x0, y0, x1, y1, partial) {
    if (!index) return null;
    const lv = index.levels.find((l) => l.id === "g3") || index.levels[index.levels.length - 1];
    const T = lv.tile_km, out = [];
    for (let ty = Math.floor(y0 / T); ty <= Math.floor(y1 / T); ty++) {
      for (let tx = Math.floor(x0 / T); tx <= Math.floor(x1 / T); tx++) {
        const key = `${tx}_${ty}`;
        let L = lv;
        if (!lv.tiles[key] && lv.fallback) L = index.levels.find((x) => x.id === lv.fallback) || lv;
        if (!L.tiles[key]) continue;
        const t = tiles.get(`${L.id}/${key}`);
        if (t?.state === "failed") continue;
        if (t?.state === "ready") out.push(t);
        else if (!partial) return null;
      }
    }
    return partial && !out.length ? null : out;
  }
  // the tiles of the finest level whose tiles over a box are all loaded (none requested), or null
  function fixedTiles(x0, y0, x1, y1) {
    if (!index) return null;
    for (let k = index.levels.length - 1; k >= 0; k--) {
      const got = levelTiles(index.levels[k], { x0, y0, x1, y1 }, false);
      if (got) return got;
    }
    return null;
  }
  app.realGeo = {
    active: (Rpx) => on() && Rpx >= minRpx(),
    clip: (ctx, vp) => geo.clipLand(ctx, vp),
    // clip to the real land inside a small box only (a city): the water cut to the box, a much lighter clip than the
    // whole view's (lakes hundreds of km round)
    // (made once per box and set of tiles: a city asks with the same box every frame)
    clipBox(ctx, x0, y0, x1, y1) {
      if (!cur) return;
      // keyed by the tiles under the box only (a pan bringing other tiles into the view keeps it)
      const under = cur.tiles.filter((t) => { const b = t.gbox; return b && !(b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1); });
      const key = `${x0},${y0},${x1},${y1}|${under.map((t) => t.n).join(",")}`;
      let p = clipBoxes.get(key);
      if (!p) {
        const box = [x0, y0, x1, y1];
        p = new Path2D();
        p.rect(x0, y0, x1 - x0, y1 - y0);
        for (const t of under) for (const k of ["o", "l0", "i"]) fillPath(t.g[k], box, p);
        if (clipBoxes.size > 400) clipBoxes.clear();
        clipBoxes.set(key, p);
      }
      ctx.clip(p, "evenodd");
    },
    needProvinces,
    version: () => ver,
    // the tiles this frame draws, as a fingerprint
    curSig: () => cur?.sig ?? "",
    // changes only when a geo tile is decoded (not when a land picture arrives, as version() does)
    tilesVersion: () => tileSeq,
    // The rivers over a box from the finest level whose tiles there are all loaded (whatever this frame draws: the
    // same answer from any render), and a key naming those tiles. riversKey alone is cheap (no segment looked at).
    riversKey(x0, y0, x1, y1) {
      const got = fixedTiles(x0, y0, x1, y1);
      return got ? got.map((t) => t.n).join(",") : "";
    },
    fixedRiversIn(x0, y0, x1, y1) {
      const out = [];
      for (const t of fixedTiles(x0, y0, x1, y1) || []) {
        const a = t.rseg;
        for (let i = 0; i < a.length; i += 5) {
          if (Math.max(a[i], a[i + 2]) < x0 || Math.min(a[i], a[i + 2]) > x1 || Math.max(a[i + 1], a[i + 3]) < y0 || Math.min(a[i + 1], a[i + 3]) > y1) continue;
          out.push(a[i], a[i + 1], a[i + 2], a[i + 3], RIVER_KM[a[i + 4]] / 2 + 0.01);
        }
      }
      return out;
    },
    // which city-level tiles cityRiversIn would read over a box (a cheap key: no segments looked at), or null
    cityTilesKey(x0, y0, x1, y1) {
      const list = cityTilesIn(x0, y0, x1, y1, true);
      return list ? list.map((t) => t.n).join(",") : null;
    },
    // are the city-zoom water tiles (g3, else g2) over a box all loaded? (the city lots wait for them: lots worked out
    // before the water arrives would be placed again, differently, when it does)
    readyIn(x0, y0, x1, y1) {
      if (!index) return false;
      const lv = index.levels.find((l) => l.id === "g3") || index.levels[index.levels.length - 1];
      return !!levelTiles(lv, { x0, y0, x1, y1 }, true);
    },
    // the geo tiles this frame draws over a box, as a fingerprint (the rivers of riversIn come from them)
    sigIn(x0, y0, x1, y1) {
      let k = "";
      for (const t of cur?.tiles || []) if (!(t.box[2] < x0 || t.box[0] > x1 || t.box[3] < y0 || t.box[1] > y1)) k += t.n + ",";
      return k;
    },
    // riversIn(x0, y0, x1, y1) → flat [x0, y0, x1, y1, halfWidthKm …] river segments of this frame's tiles in the box
    riversIn(x0, y0, x1, y1) {
      const out = [];
      for (const t of cur?.tiles || []) {
        if (!t.rseg || t.box[2] < x0 || t.box[0] > x1 || t.box[3] < y0 || t.box[1] > y1) continue;
        const a = t.rseg;
        for (let i = 0; i < a.length; i += 5) {
          if (Math.max(a[i], a[i + 2]) < x0 || Math.min(a[i], a[i + 2]) > x1 || Math.max(a[i + 1], a[i + 3]) < y0 || Math.min(a[i + 1], a[i + 3]) > y1) continue;
          out.push(a[i], a[i + 1], a[i + 2], a[i + 3], RIVER_KM[a[i + 4]] / 2 + 0.01);
        }
      }
      return out;
    },
    // The same at the city level (g3, else its fallback) whatever this frame draws, or null where that tile is not
    // loaded: the city's buildings are placed by these, so they come out the same on every visit and at every zoom.
    // (the loaded city-level tiles' rivers: a box only part loaded gets theirs; key: which tiles they came from)
    cityRiversIn(x0, y0, x1, y1) {
      const list = cityTilesIn(x0, y0, x1, y1, true);
      if (!list) return null;
      const out = [];
      for (const t of list) {
        const a = t.rseg;
        for (let i = 0; i < a.length; i += 5) {
          if (Math.max(a[i], a[i + 2]) < x0 || Math.min(a[i], a[i + 2]) > x1 || Math.max(a[i + 1], a[i + 3]) < y0 || Math.min(a[i + 1], a[i + 3]) > y1) continue;
          out.push(a[i], a[i + 1], a[i + 2], a[i + 3], RIVER_KM[a[i + 4]] / 2 + 0.01);
        }
      }
      out.key = list.map((t) => t.n).join(",");
      return out;
    },
    // Is (x, y) on the water, or a river line's water within pad km, by the city-level tiles (null where they are not
    // loaded)? The lakes and wide rivers by the water raster, a river line by its drawn width (RIVER_KM).
    // Is there possibly water within r km of (x, y) (city-level tiles)? A cheap, generous test (the coarse raster, the
    // river grid): false means certainly none; null where the tiles are not loaded.
    cityWaterNear(x, y, r) {
      const list = cityTilesIn(x - r, y - r, x + r, y + r, true);
      if (!list) return null;
      for (const t of list) {
        if (blocksWet(t, x, y, r)) return true; // the raster's water by blocks (a handful of lookups)
        const g = riverGrid(t);
        for (let gx = Math.floor((x - r) / RIVER_CELL); gx <= Math.floor((x + r) / RIVER_CELL); gx++) {
          for (let gy = Math.floor((y - r) / RIVER_CELL); gy <= Math.floor((y + r) / RIVER_CELL); gy++) if (g.has(gx * 100003 + gy)) return true;
        }
      }
      return false;
    },
    // Does the water of the city-level tiles come within pad km of the convex polygon P [[x, y], …] (a lot)? The
    // river lines at their width (RIVER_KM, less slack km), the lakes, sea and wide rivers by their outlines (any
    // outline within pad, or P inside the water): exact, so no channel slips between samples. null: not loaded.
    cityWaterTouches(P, pad = 0, slack = 0) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [px, py] of P) { x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py); }
      const r = pad + 0.08;
      const list = cityTilesIn(x0 - r, y0 - r, x1 + r, y1 + r, true);
      if (!list) return null;
      const bx0 = x0 - pad, by0 = y0 - pad, bx1 = x1 + pad, by1 = y1 + pad;
      const cx = P.reduce((v, p) => v + p[0], 0) / P.length, cy = P.reduce((v, p) => v + p[1], 0) / P.length;
      for (const t of list) {
        const b = t.box;
        // inside the water: a corner or the centre in it (with no outline near, the whole lot is)
        for (const [qx, qy] of [[cx, cy], ...P]) if (qx >= b[0] && qx < b[2] && qy >= b[1] && qy < b[3] && exactWet(t, qx, qy)) return true;
        // the rivers drawn as lines
        const a = t.rseg, g = riverGrid(t), seen = new Set();
        for (let gx = Math.floor(bx0 / RIVER_CELL); gx <= Math.floor(bx1 / RIVER_CELL); gx++) {
          for (let gy = Math.floor(by0 / RIVER_CELL); gy <= Math.floor(by1 / RIVER_CELL); gy++) {
            for (const i of g.get(gx * 100003 + gy) || []) {
              if (seen.has(i)) continue;
              seen.add(i);
              if (segPolyDist(a[i], a[i + 1], a[i + 2], a[i + 3], P) < RIVER_KM[a[i + 4]] / 2 - slack + 0.01 + pad) return true;
            }
          }
        }
        // the real shorelines of the sea, lakes, wide rivers and islands (the strokes: not the fill rings' cuts along the
        // tile and map-sheet edges, which run through dry land)
        if (!blocksWet(t, (bx0 + bx1) / 2, (by0 + by1) / 2, Math.max(bx1 - bx0, by1 - by0) / 2 + 0.03)) continue;
        for (const kind of ["oS", "lS", "iS"]) {
          for (const sh of t.g[kind]) {
            if (sh.x1 < bx0 || sh.x0 > bx1 || sh.y1 < by0 || sh.y0 > by1) continue;
            const v = sh.a;
            for (let i = 2; i < v.length; i += 2) {
              const ax = v[i - 2], ay = v[i - 1], ex = v[i], ey = v[i + 1];
              if (Math.max(ax, ex) < bx0 || Math.min(ax, ex) > bx1 || Math.max(ay, ey) < by0 || Math.min(ay, ey) > by1) continue;
              if (segPolyDist(ax, ay, ex, ey, P) <= pad) return true; // (0: a shore crossing the lot)
            }
          }
        }
      }
      return false;
    },
    cityWaterAt(x, y, pad = 0) {
      const list = cityTilesIn(x - pad - 0.08, y - pad - 0.08, x + pad + 0.08, y + pad + 0.08, true);
      if (!list) return null;
      for (const t of list) {
        const b = t.box;
        // the lakes and wide rivers: at the point and, with a pad, on rings of pad / 2 and pad round it (none of it where
        // the raster's blocks show no water that near)
        for (const r of pad > 0 && blocksWet(t, x, y, pad) ? [0, pad / 2, pad] : [0]) {
          for (let k = 0; k < (r ? 8 : 1); k++) {
            const px = x + r * Math.cos((k * Math.PI) / 4), py = y + r * Math.sin((k * Math.PI) / 4);
            if (px >= b[0] && px < b[2] && py >= b[1] && py < b[3] && polyWet(t, px, py)) return true;
          }
        }
        const g = riverGrid(t), a = t.rseg;
        for (const i of g.get(Math.floor(x / RIVER_CELL) * 100003 + Math.floor(y / RIVER_CELL)) || []) {
          const ax = a[i], ay = a[i + 1], dx = a[i + 2] - ax, dy = a[i + 3] - ay;
          const L2 = dx * dx + dy * dy || 1e-12;
          const q = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
          if (Math.hypot(x - ax - q * dx, y - ay - q * dy) < RIVER_KM[a[i + 4]] / 2 + pad) return true;
        }
      }
      return false;
    },
    // A fast test for a whole box at one zoom (the bridges): water(x, y) → true on the water this frame draws (its
    // tiles: the lakes and wide rivers, a river line at its drawn width at scale s), or null before a frame has chosen.
    cityWaterTester(x0, y0, x1, y1, s) {
      if (!cur) return null;
      const list = cur.tiles.filter((t) => { const b = t.gbox; return b && !(b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1); });
      const Rpx = app.w.grid.R * s;
      const half = [0, 1, 2].map((k) => (Rpx >= RIVER_FROM_RPX[k] ? Math.max(riverPx(k, Rpx) / s, RIVER_KM[k]) / 2 : -1));
      const masks = list.map((t) => [t, t.box, riverGrid(t), t.rseg]);
      return (x, y) => {
        for (const [t, b, g, a] of masks) {
          if (x >= b[0] && x < b[2] && y >= b[1] && y < b[3] && polyWet(t, x, y)) return true;
          for (const i of g.get(Math.floor(x / RIVER_CELL) * 100003 + Math.floor(y / RIVER_CELL)) || []) {
            const h = half[a[i + 4]];
            if (h < 0) continue;
            const ax = a[i], ay = a[i + 1], dx = a[i + 2] - ax, dy = a[i + 3] - ay;
            const L2 = dx * dx + dy * dy || 1e-12;
            const q = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
            if (Math.hypot(x - ax - q * dx, y - ay - q * dy) < h) return true;
          }
        }
        return false;
      };
    },
    // the banks drawn either side of a river line in town (css px): a bridge reaches over them
    riverBankPx: () => RIVER_BANK_PX.mud + RIVER_BANK_PX.sand,
    cityIsWater(x, y) {
      const list = cityTilesIn(x, y, x, y);
      if (!list) return null;
      for (const t of list) {
        const b = t.box;
        if (x < b[0] || x >= b[2] || y < b[1] || y >= b[3]) continue;
        return polyWet(t, x, y);
      }
      return false;
    },
    isWater: (x, y) => {
      if (!cur) return false;
      // a raster of the tile's water (WATER_PX² over the tile, made once): a lookup instead of a point-in-path test
      for (const t of cur.tiles) {
        const b = t.box;
        if (x < b[0] || x >= b[2] || y < b[1] || y >= b[3]) continue;
        const m = waterMask(t);
        const i = Math.floor(((x - b[0]) / (b[2] - b[0])) * WATER_PX), j = Math.floor(((y - b[1]) / (b[3] - b[1])) * WATER_PX);
        return m[j * WATER_PX + i] === 1;
      }
      return false;
    },
  };

  // ---- drawing -------------------------------------------------------------------------------------------------
  // This render's outlines, cut to its view (grown by MARGIN_PX, the widest stroke, and a km), made on first use:
  // fill(kind) and stroke(kind) Path2Ds, dashes(kind) runs (see clip.js; kinds as decode's t.g)
  const MARGIN_PX = 48;
  function view(got, landGot, vp, s) {
    const m = 1 + MARGIN_PX / s;
    const box = [vp.x0 - m, vp.y0 - m, vp.x1 + m, vp.y1 + m];
    const memo = new Map();
    // a tile wholly in the box: its whole outline, made once and kept on the tile; one across the box's edge: cut
    const part = (t) => {
      const b = t.gbox;
      if (!b || b[2] < box[0] || b[0] > box[2] || b[3] < box[1] || b[1] > box[3]) return 0;
      return b[0] >= box[0] && b[2] <= box[2] && b[1] >= box[1] && b[3] <= box[3] ? 2 : 1;
    };
    const whole = (t, key, make) => {
      const w = (t.whole ||= new Map());
      let v = w.get(key);
      if (v === undefined) w.set(key, (v = make()));
      return v;
    };
    const build = (kind, cutTo, key) => {
      const p = new Path2D();
      for (const t of got) {
        const k = part(t);
        if (!k || !t.g[kind].length) continue;
        if (k === 2) p.addPath(whole(t, key + kind, () => cutTo(t.g[kind], null)));
        else cutTo(t.g[kind], box, p);
      }
      return p;
    };
    const get = (key, make) => {
      let v = memo.get(key);
      if (v === undefined) memo.set(key, (v = make()));
      return v;
    };
    return {
      land: landGot, tiles: got, box,
      fill: (kind) => get(`f${kind}`, () => build(kind, fillPath, "f")),
      stroke: (kind) => get(`s${kind}`, () => build(kind, strokePath, "s")),
      dashes: (kind) => get(`d${kind}`, () => got.flatMap((t) => {
        const k = part(t);
        return !k ? [] : k === 2 ? whole(t, `d${kind}`, () => dashRuns(t.g[kind], null)) : dashRuns(t.g[kind], box);
      })),
      has: (kind) => got.some((t) => t.g[kind].length),
    };
  }
  const geo = {
    // Choose the tiles for this frame: true (draw the real geography), false (the hex map: zoomed out, or the switch
    // is off) or "pending" (zoomed in but the view's tiles are still loading: map.js then draws nothing but the sea
    // rather than flash the hex map first). Approaching the region zoom, the coarse tiles of the view are fetched
    // ahead so the switch is quick.
    ready(vp, Rpx, { lens = false } = {}) {
      cur = null;
      if (!on()) return false;
      if (Rpx < minRpx()) {
        if (index && Rpx >= minRpx() * 0.55) levelTiles(index.levels[0], vp, true);
        if (land && !lens && Rpx >= minRpx() * 0.55) landTiles(land.levels[0], vp, true);
        return false;
      }
      if (!index) return "pending";
      const lvs = index.levels.filter((l) => Rpx >= l.min_rpx);
      const fine = lvs[lvs.length - 1];
      const coarse = index.levels[0];
      let got = levelTiles(fine, vp, true);
      if (!got && fine !== coarse) got = levelTiles(coarse, vp, true);
      for (let k = lvs.length - 2; !got && k > 0; k--) got = levelTiles(lvs[k], vp, false);
      if (!got) return "pending";
      let landGot = null;
      if (!lens && land) {
        const ll = land.levels.filter((l) => Rpx >= l.min_rpx);
        landGot = landTiles(ll[ll.length - 1], vp, true);
        if (!landGot && ll.length > 1) landGot = landTiles(ll[0], vp, true);
      }
      // The painted land is worth a short wait (no flash of hex colours), not a blank map: after LAND_WAIT_MS the
      // real coastline and cities are drawn on the hex land colours, and the paint replaces them when it arrives.
      if (!lens && !landGot) {
        if (!waiting && !waited) {
          waiting = true;
          setTimeout(() => { waited = true; waiting = false; ver++; app.invalidate?.(); }, LAND_WAIT_MS);
        }
        if (!waited) return "pending";
      } else waited = false;
      cur = view(got, landGot, vp, vp.s);
      cur.sig = got.map((t) => t.n).join(",");
      return true;
    },
    // The painted land over the hex colours (terrain view): true when the whole view is covered by one level.
    paintLand(ctx, vp, w, o) {
      const got = cur?.land;
      if (!got) return false;
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      for (const t of got) ctx.drawImage(t.img, t.x, t.y, t.T, t.T);
      ctx.restore();
      if (got.some((t) => t.masks)) drawTextures(ctx, vp, got, o.s);
      return true;
    },
    // After the land colour: the ocean and the lakes on their real outline, then the islands in the lakes and rivers
    // painted back as land (redrawLand(ctx) repaints the land base inside the current clip). World transform on
    // entry and exit.
    paintWater(ctx, vp, w, o, redrawLand = null) {
      if (!cur) return;
      const { Rpx, s } = o;
      const px = (v) => v / s;
      const seaRGB = w.waterRGB?.[1] || [26, 74, 120];
      const coastRGB = w.waterRGB?.[2] || [52, 120, 160];
      const deep = mix(seaRGB, [13, 42, 71], 0.25);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      // the sea, its wave texture, then the shallows: two soft bands along the coast, inside the water only
      ctx.fillStyle = rgb(deep);
      ctx.fill(cur.fill("o"));
      ctx.save();
      ctx.clip(cur.fill("o"));
      drawOceanTexture(ctx, vp, { Rpx });
      o.world();
      const band = clamp(Rpx * 0.3, 5, 22);
      ctx.strokeStyle = rgb(coastRGB, 0.35);
      ctx.lineWidth = px(band);
      ctx.stroke(cur.stroke("oS"));
      ctx.strokeStyle = rgb(mix(coastRGB, [150, 214, 220], 0.4), 0.35);
      ctx.lineWidth = px(band * 0.4);
      ctx.stroke(cur.stroke("oS"));
      ctx.restore();
      o.world();
      // the waterline: a pale foam line
      ctx.strokeStyle = "rgba(238,246,242,.85)";
      ctx.lineWidth = px(clamp(Rpx * 0.035, 0.9, 2.6));
      ctx.stroke(cur.stroke("oS"));
      // lakes: one bright lake blue, a lighter rim inside the shore, a thin darker outline. At the city zooms a river
      // or lake in town gets a bank (a strip of reeds and mud, a darker grass verge), deeper water in its middle that
      // pales softly to the shallows, and ripples and glints on the surface
      const close = Rpx >= CITY_WATER_RPX;
      ctx.fillStyle = rgb(close ? mix(LAKE_RGB, [22, 70, 120], 0.32) : LAKE_RGB);
      ctx.fill(cur.fill("l0"));
      ctx.fillStyle = rgb(mix(LAKE_RGB, [190, 200, 170], 0.45), 0.8);
      ctx.fill(cur.fill("l1"));
      ctx.save();
      ctx.clip(cur.fill("l0"));
      if (close) {
        // shallows: three soft bands, widest faintest, so the water deepens gradually towards the middle
        for (const [wd, a] of [[30, 0.16], [16, 0.2], [7, 0.28]]) {
          ctx.strokeStyle = rgb(mix(LAKE_RGB, [168, 222, 232], 0.55), a);
          ctx.lineWidth = px(wd);
          ctx.stroke(cur.stroke("lS"));
        }
        ctx.strokeStyle = rgb(mix(LAKE_RGB, [120, 170, 150], 0.5), 0.55); // the sandy bottom right at the edge
        ctx.lineWidth = px(3);
        ctx.stroke(cur.stroke("lS"));
        const pat = ctx.createPattern(ripples(), "repeat");
        pat.setTransform(new DOMMatrix([1 / s, 0, 0, 1 / s, 0, 0]));
        ctx.fillStyle = pat;
        ctx.fill(cur.fill("l0"));
      } else {
        ctx.strokeStyle = rgb(mix(LAKE_RGB, [200, 236, 250], 0.45), 0.6);
        ctx.lineWidth = px(clamp(Rpx * 0.3, 3, 22));
        ctx.stroke(cur.stroke("lS"));
      }
      ctx.restore();
      o.world();
      ctx.strokeStyle = rgb(mix(LAKE_RGB, [20, 50, 80], 0.45), 0.7);
      ctx.lineWidth = px(clamp(Rpx * 0.02, 0.6, 1.6));
      ctx.stroke(cur.stroke("lS"));
      // islands in lakes and rivers (Montréal, Laval, the Thousand Islands …): land again, with a shore
      if (redrawLand) {
        ctx.save();
        ctx.clip(cur.fill("i"));
        redrawLand(ctx);
        ctx.restore();
        o.world();
        ctx.strokeStyle = rgb(mix(LAKE_RGB, [200, 236, 250], 0.45), 0.6);
        ctx.lineWidth = px(clamp(Rpx * 0.03, 0.8, 2.2));
        ctx.stroke(cur.stroke("iS"));
        ctx.strokeStyle = rgb(mix(LAKE_RGB, [20, 50, 80], 0.45), 0.7);
        ctx.lineWidth = px(clamp(Rpx * 0.02, 0.6, 1.6));
        ctx.stroke(cur.stroke("iS"));
      }
    },
    // Clip to the real land (the view minus the ocean and lakes), for the hex grid and the terrain glyphs.
    clipLand(ctx, vp) {
      if (!cur) return;
      const p = new Path2D();
      p.rect(vp.x0 - 1, vp.y0 - 1, vp.x1 - vp.x0 + 2, vp.y1 - vp.y0 + 2);
      p.addPath(cur.fill("o"));
      p.addPath(cur.fill("l0"));
      p.addPath(cur.fill("i"));
      ctx.clip(p, "evenodd");
    },
    // Rivers on their real courses (world transform): at least their real width (RIVER_KM) when zoomed in. Drawn again
    // over the city ground (layer geo-rivers), so a river through a city stays visible.
    drawRivers(ctx, vp, w, o) {
      if (!cur) return;
      const { Rpx, s } = o;
      const px = (v) => v / s;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      const river = [0, 1, 2].map((k) => [k, RIVER_FROM_RPX[k], riverPx(k, Rpx)]);
      const ranks = river.slice().reverse().filter(([, from]) => Rpx >= from);
      // in town, a river line gets banks like the lakes': a lusher verge, then a strip of mud and sand at the water,
      // all of them under all the water (a tributary's bank never crosses the main river)
      if (Rpx >= CITY_WATER_RPX) {
        for (const [band, style] of [[RIVER_BANK_PX.verge, "rgba(58,98,48,.3)"], [RIVER_BANK_PX.mud, "rgb(156,140,100)"], [RIVER_BANK_PX.sand, "rgb(196,182,140)"]]) {
          ctx.strokeStyle = style;
          for (const [rank, , wd0] of ranks) {
            ctx.lineWidth = px(Math.max(wd0, RIVER_KM[rank] * s) + 2 * band);
            ctx.stroke(cur.stroke(`r${rank}`));
          }
        }
      }
      for (const [rank, , wd0] of ranks) {
        const wd = Math.max(wd0, RIVER_KM[rank] * s);
        const p = cur.stroke(`r${rank}`);
        ctx.strokeStyle = rgb(mix(LAKE_RGB, [20, 50, 80], 0.5), 0.55);
        ctx.lineWidth = px(wd + 1.2);
        ctx.stroke(p);
        const close = Rpx >= CITY_WATER_RPX, banded = close && wd > 6;
        // in town: shallows pale at the banks, the water deepening to the middle (as the lakes)
        ctx.strokeStyle = rgb(banded ? mix(LAKE_RGB, [150, 210, 225], 0.3) : close ? mix(LAKE_RGB, [22, 70, 120], 0.32) : LAKE_RGB);
        ctx.lineWidth = px(wd);
        ctx.stroke(p);
        if (banded) {
          ctx.strokeStyle = rgb(mix(LAKE_RGB, [22, 70, 120], 0.16));
          ctx.lineWidth = px(wd * 0.7);
          ctx.stroke(p);
          ctx.strokeStyle = rgb(mix(LAKE_RGB, [22, 70, 120], 0.34));
          ctx.lineWidth = px(wd * 0.4);
          ctx.stroke(p);
        }
      }
      // the banks of the rivers and lakes in town, over the city's ground: a darker, lusher verge, then mud, sand and
      // stones at the waterline with tufts of reeds; outside the water only
      if (Rpx >= CITY_WATER_RPX && cur.has("l0")) {
        ctx.save();
        const outside = new Path2D();
        outside.rect(vp.x0 - 1, vp.y0 - 1, vp.x1 - vp.x0 + 2, vp.y1 - vp.y0 + 2);
        outside.addPath(cur.fill("l0"));
        ctx.clip(outside, "evenodd");
        ctx.strokeStyle = "rgba(58,98,48,.28)";
        ctx.lineWidth = px(18);
        ctx.stroke(cur.stroke("lS"));
        ctx.strokeStyle = "rgba(58,98,48,.3)";
        ctx.lineWidth = px(9);
        ctx.stroke(cur.stroke("lS"));
        ctx.strokeStyle = "rgb(156,140,100)";
        ctx.lineWidth = px(6);
        ctx.stroke(cur.stroke("lS"));
        ctx.strokeStyle = "rgba(118,104,74,.9)";
        ctx.lineWidth = px(1.2);
        strokeDashed(ctx, cur.dashes("lS"), [px(1.5), px(4)]);
        ctx.strokeStyle = "rgba(84,122,58,.95)";
        ctx.lineWidth = px(3);
        strokeDashed(ctx, cur.dashes("lS"), [px(2.5), px(6)], px(3));
        ctx.restore();
      }
      // rapids and waterfalls on their real shape (g3, the city zooms)
      if (cur.has("rp")) drawRapids(ctx, cur.fill("rp"), s);
      const falls = [];
      for (const t of cur.tiles) for (const f of t.f || []) falls.push(f);
      if (falls.length) drawFalls(ctx, falls, s);
    },
    // Rivers and borders on their real courses (world transform).
    drawLines(ctx, vp, w, o) {
      if (!cur) return;
      const { Rpx, s } = o;
      const px = (v) => v / s;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      // (the rivers themselves: the geo-rivers layer, drawn after the borders and the city ground, over both; drawing
      // them here too only painted the same strokes twice)
      // borders: provinces and territories as a dark dashed line on a pale halo, the international border in gold.
      // Over land and lakes only: the maritime boundaries out at sea are left off.
      const dash = (a) => a.map(px);
      ctx.save();
      const land = new Path2D();
      land.rect(vp.x0 - 1, vp.y0 - 1, vp.x1 - vp.x0 + 2, vp.y1 - vp.y0 + 2);
      land.addPath(cur.fill("o"));
      ctx.clip(land, "evenodd");
      ctx.strokeStyle = "rgba(20,14,8,.28)";
      ctx.lineWidth = px(1);
      strokeDashed(ctx, cur.dashes("b2"), dash([5, 4]));
      const prov = cur.stroke("b1");
      const wd = clamp(Rpx * 0.06, 1.1, 2.6);
      ctx.setLineDash([]);
      ctx.strokeStyle = "rgba(255,248,225,.45)";
      ctx.lineWidth = px(wd + 2);
      ctx.stroke(prov);
      ctx.strokeStyle = "rgba(20,14,8,.7)";
      ctx.lineWidth = px(wd);
      strokeDashed(ctx, cur.dashes("b1"), dash([wd * 4, wd * 2.4]));
      const intl = cur.stroke("b0");
      const wi = clamp(Rpx * 0.1, 1.6, 4);
      ctx.strokeStyle = "rgba(15,10,5,.6)";
      ctx.lineWidth = px(wi + 1.6);
      ctx.stroke(intl);
      ctx.strokeStyle = "rgba(255,232,160,.9)";
      ctx.lineWidth = px(wi);
      ctx.stroke(intl);
      ctx.restore();
    },
  };

  // the rivers again, over the city ground (z 52) and under the roads and buildings
  app.registerStaticLayer({
    id: "geo-rivers", z: 53,
    visible: () => on(),
    sig: () => `r${ver}`,
    draw(ctx, vp, w, o) { if (cur) geo.drawRivers(ctx, vp, w, o); },
  });

  app.registerStaticLayer({
    id: "geo", z: 0, geo,
    visible: () => on(),
    sig: () => `geo${ver}`,
    draw() {}, // map.js calls the geo hooks itself, at their places in the drawing order
  });

  app.ui.addMapToggle({
    id: "realGeo", label: "Real coastline", icon: "d-harbor", default: true,
    title: "Zoomed in, the coast, islands, lakes, rivers and borders on their real outline (NRCan CanVec); off, the hexes",
    get: () => enabled,
    set: (v) => { enabled = !!v; ver++; app.invalidate(); },
  });
}
