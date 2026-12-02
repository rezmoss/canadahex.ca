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

const MAX_LOADS = 6;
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
            mi.onload = () => { t.mask = { state: "ready", masks: maskCanvases(mi) }; ver++; app.invalidate?.(); };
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
            img.onload = () => { rec.state = "ready"; ver++; app.invalidate?.(); app.requestDraw(); };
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

  // ---- loading -------------------------------------------------------------------------------------------------
  function decode(lv, key, d) {
    const u = index.unit_km;
    const [tx, ty] = key.split("_").map(Number);
    const T = lv.tile_km / u; // tile size in units
    const X0 = tx * T, Y0 = ty * T, X1 = X0 + T, Y1 = Y0 + T;
    // a cut, not a shore: along the tile's edge, or (a level cut on a finer grid, g3) along a grid line
    const C = lv.cut_km ? Math.round(lv.cut_km / u) : 0;
    const onEdge = (ax, ay, bx, by) =>
      (ax === bx && (ax === X0 || ax === X1 || (C && ax % C === 0))) || (ay === by && (ay === Y0 || ay === Y1 || (C && ay % C === 0)));
    // A ring into a fill path, and its real edges (not the tile cuts) into a stroke path.
    const ring = (a, start, fill, stroke) => {
      let x = a[start], y = a[start + 1];
      const x0 = x, y0 = y;
      fill.moveTo(x * u, y * u);
      let pen = false;
      for (let i = start + 2; i <= a.length; i += 2) {
        const last = i >= a.length;
        const nx = last ? x0 : x + a[i], ny = last ? y0 : y + a[i + 1];
        if (!last) fill.lineTo(nx * u, ny * u);
        if (onEdge(x, y, nx, ny)) pen = false;
        else {
          if (!pen) stroke.moveTo(x * u, y * u);
          stroke.lineTo(nx * u, ny * u);
          pen = true;
        }
        x = nx; y = ny;
      }
      fill.closePath();
    };
    const line = (a, start, p, segs = null, rank = 0) => {
      let x = a[start], y = a[start + 1];
      p.moveTo(x * u, y * u);
      for (let i = start + 2; i + 1 < a.length; i += 2) {
        const nx = x + a[i], ny = y + a[i + 1];
        if (segs) segs.push(x * u, y * u, nx * u, ny * u, rank);
        x = nx; y = ny;
        p.lineTo(x * u, y * u);
      }
    };
    const t = {
      state: "ready",
      o: new Path2D(), oS: new Path2D(), l: [new Path2D(), new Path2D()], lS: new Path2D(), i: new Path2D(), iS: new Path2D(),
      r: [new Path2D(), new Path2D(), new Path2D()], b: [new Path2D(), new Path2D(), new Path2D()],
      hasO: !!(d.o?.length || d.of?.length), hasL: !!d.l?.length,
    };
    for (const a of d.o || []) ring(a, 0, t.o, t.oS);
    // g3 around a coastal city: the 1:50,000 sea, its fill (cut along map-sheet lines: never stroked) and its coast
    const none = new Path2D();
    for (const a of d.of || []) ring(a, 0, t.o, none);
    for (const a of d.oc || []) line(a, 0, t.oS);
    for (const a of d.l || []) ring(a, 1, t.l[a[0] ? 0 : 1], t.lS);
    for (const a of d.i || []) ring(a, 0, t.i, t.iS);
    // g3: rapids (filled, no shore) and falls crests (their points, km)
    t.rp = new Path2D();
    for (const a of d.rp || []) ring(a, 0, t.rp, none);
    t.f = (d.f || []).map((a) => {
      const pts = [a[0] * u, a[1] * u];
      let x = a[0], y = a[1];
      for (let i = 2; i + 1 < a.length; i += 2) { x += a[i]; y += a[i + 1]; pts.push(x * u, y * u); }
      return pts;
    });
    t.rseg = []; // river segments [x0, y0, x1, y1, rank], for keeping city buildings off the rivers
    t.box = [X0 * u, Y0 * u, X1 * u, Y1 * u];
    for (const a of d.r || []) line(a, 1, t.r[a[0]] || t.r[2], t.rseg, Math.min(2, a[0]));
    for (const a of d.b || []) line(a, 1, t.b[a[0]] || t.b[2]);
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
  void probe;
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
    g.fill(t.o);
    g.fill(t.l[0]);
    g.fill(t.l[1]);
    g.fillStyle = "#000";
    g.fill(t.i);
    const d = g.getImageData(0, 0, WATER_PX, WATER_PX).data;
    const m = new Uint8Array(WATER_PX * WATER_PX);
    for (let i = 0; i < m.length; i++) m[i] = d[i * 4] > 128 && d[i * 4 + 3] > 128 ? 1 : 0;
    t.wmask = m;
    return m;
  }
  app.realGeo = {
    active: (Rpx) => on() && Rpx >= minRpx(),
    clip: (ctx, vp) => geo.clipLand(ctx, vp),
    needProvinces,
    version: () => ver,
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
  const merged = (list, pick) => {
    const p = new Path2D();
    for (const t of list) p.addPath(pick(t));
    return p;
  };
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
      cur = { land: landGot, tiles: got, ocean: merged(got, (t) => t.o), lakes: merged(got, (t) => t.l[0]),
              dryLakes: merged(got, (t) => t.l[1]), coast: merged(got, (t) => t.oS), shore: merged(got, (t) => t.lS),
              islands: merged(got, (t) => t.i), islandShore: merged(got, (t) => t.iS) };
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
      ctx.fill(cur.ocean);
      ctx.save();
      ctx.clip(cur.ocean);
      drawOceanTexture(ctx, vp, { Rpx });
      o.world();
      const band = clamp(Rpx * 0.3, 5, 22);
      ctx.strokeStyle = rgb(coastRGB, 0.35);
      ctx.lineWidth = px(band);
      ctx.stroke(cur.coast);
      ctx.strokeStyle = rgb(mix(coastRGB, [150, 214, 220], 0.4), 0.35);
      ctx.lineWidth = px(band * 0.4);
      ctx.stroke(cur.coast);
      ctx.restore();
      o.world();
      // the waterline: a pale foam line
      ctx.strokeStyle = "rgba(238,246,242,.85)";
      ctx.lineWidth = px(clamp(Rpx * 0.035, 0.9, 2.6));
      ctx.stroke(cur.coast);
      // lakes: one bright lake blue, a lighter rim inside the shore, a thin darker outline
      ctx.fillStyle = rgb(LAKE_RGB);
      ctx.fill(cur.lakes);
      ctx.fillStyle = rgb(mix(LAKE_RGB, [190, 200, 170], 0.45), 0.8);
      ctx.fill(cur.dryLakes);
      ctx.save();
      ctx.clip(cur.lakes);
      ctx.strokeStyle = rgb(mix(LAKE_RGB, [200, 236, 250], 0.45), 0.6);
      ctx.lineWidth = px(clamp(Rpx * 0.3, 3, 22));
      ctx.stroke(cur.shore);
      ctx.restore();
      o.world();
      ctx.strokeStyle = rgb(mix(LAKE_RGB, [20, 50, 80], 0.45), 0.7);
      ctx.lineWidth = px(clamp(Rpx * 0.02, 0.6, 1.6));
      ctx.stroke(cur.shore);
      // islands in lakes and rivers (Montréal, Laval, the Thousand Islands …): land again, with a shore
      if (redrawLand) {
        ctx.save();
        ctx.clip(cur.islands);
        redrawLand(ctx);
        ctx.restore();
        o.world();
        ctx.strokeStyle = rgb(mix(LAKE_RGB, [200, 236, 250], 0.45), 0.6);
        ctx.lineWidth = px(clamp(Rpx * 0.03, 0.8, 2.2));
        ctx.stroke(cur.islandShore);
        ctx.strokeStyle = rgb(mix(LAKE_RGB, [20, 50, 80], 0.45), 0.7);
        ctx.lineWidth = px(clamp(Rpx * 0.02, 0.6, 1.6));
        ctx.stroke(cur.islandShore);
      }
    },
    // Clip to the real land (the view minus the ocean and lakes), for the hex grid and the terrain glyphs.
    clipLand(ctx, vp) {
      if (!cur) return;
      const p = new Path2D();
      p.rect(vp.x0 - 1, vp.y0 - 1, vp.x1 - vp.x0 + 2, vp.y1 - vp.y0 + 2);
      p.addPath(cur.ocean);
      p.addPath(cur.lakes);
      p.addPath(cur.islands);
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
      const river = [
        [0, 0, clamp(Rpx * 0.05, 1.3, 7)],
        [1, 28, clamp(Rpx * 0.03, 0.9, 4)],
        [2, 70, clamp(Rpx * 0.018, 0.6, 2.4)],
      ];
      for (const [rank, from, wd0] of river.slice().reverse()) {
        if (Rpx < from) continue;
        const wd = Math.max(wd0, RIVER_KM[rank] * s);
        const p = merged(cur.tiles, (t) => t.r[rank]);
        ctx.strokeStyle = rgb(mix(LAKE_RGB, [20, 50, 80], 0.5), 0.55);
        ctx.lineWidth = px(wd + 1.2);
        ctx.stroke(p);
        ctx.strokeStyle = rgb(LAKE_RGB);
        ctx.lineWidth = px(wd);
        ctx.stroke(p);
      }
      // rapids and waterfalls on their real shape (g3, the city zooms)
      const rp = cur.tiles.filter((t) => t.rp);
      if (rp.length) drawRapids(ctx, merged(rp, (t) => t.rp), s);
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
      geo.drawRivers(ctx, vp, w, o);
      // borders: provinces and territories as a dark dashed line on a pale halo, the international border in gold.
      // Over land and lakes only: the maritime boundaries out at sea are left off.
      const dash = (a) => a.map(px);
      ctx.save();
      const land = new Path2D();
      land.rect(vp.x0 - 1, vp.y0 - 1, vp.x1 - vp.x0 + 2, vp.y1 - vp.y0 + 2);
      land.addPath(cur.ocean);
      ctx.clip(land, "evenodd");
      const states = merged(cur.tiles, (t) => t.b[2]);
      ctx.setLineDash(dash([5, 4]));
      ctx.strokeStyle = "rgba(20,14,8,.28)";
      ctx.lineWidth = px(1);
      ctx.stroke(states);
      const prov = merged(cur.tiles, (t) => t.b[1]);
      const wd = clamp(Rpx * 0.06, 1.1, 2.6);
      ctx.setLineDash([]);
      ctx.strokeStyle = "rgba(255,248,225,.45)";
      ctx.lineWidth = px(wd + 2);
      ctx.stroke(prov);
      ctx.setLineDash(dash([wd * 4, wd * 2.4]));
      ctx.strokeStyle = "rgba(20,14,8,.7)";
      ctx.lineWidth = px(wd);
      ctx.stroke(prov);
      ctx.setLineDash([]);
      const intl = merged(cur.tiles, (t) => t.b[0]);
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
