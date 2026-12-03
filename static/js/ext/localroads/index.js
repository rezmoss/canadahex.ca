// Regional roads: the National Road Network below the highways (arterials and ramps, collectors such as the
// Prairies' grid roads, resource and winter roads), from road_tiles.json and its 100 km tiles in data/rt/. A tile is
// fetched the first time it comes into view at a close zoom and kept; the layer draws under the highways (roads.json,
// layers/) so the hierarchy reads at a glance: highways wide and dark, arterials lighter, collectors thin, gravel roads
// as faint tan tracks, resource roads as dashed dirt tracks. Follows the "Roads" switch of the Map menu.
const CLASS_MIN_RPX = [40, 52, 52, 60]; // arterial, collector, resource, gravel: from this zoom (hex radius in css px)
const MIN_RPX = Math.min(...CLASS_MIN_RPX);
const MAX_LOADS = 6; // tile requests in flight at once
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function install(app) {
  let index = null;
  let ver = 0;
  let inflight = 0;
  const tiles = new Map(); // key → {state: "loading" | "ready" | "failed", paths: [Path2D per class]}
  const queue = [];
  app.loadData("road_tiles").then((d) => { index = d; app.requestDraw(); }, () => {});

  const base = () => `data/${index.dir || "rt"}/`;
  function pump() {
    while (inflight < MAX_LOADS && queue.length) {
      const key = queue.shift();
      const meta = index.tiles[key];
      inflight++;
      fetch(`${base()}${key}.json?v=${meta[5]}`)
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .then((d) => {
          const u = index.unit_km || 0.01;
          const paths = index.classes.map(() => new Path2D());
          const art = [], col = []; // arterial and collector segments [x0, y0, x1, y1] km (city buildings line them)
          for (const ln of d.lines) {
            const p = paths[ln[0]];
            if (!p) continue;
            let x = ln[1], y = ln[2];
            p.moveTo(x * u, y * u);
            for (let i = 3; i + 1 < ln.length; i += 2) {
              const nx = x + ln[i], ny = y + ln[i + 1];
              if (ln[0] === 0) art.push(x * u, y * u, nx * u, ny * u);
              else if (ln[0] === 1) col.push(x * u, y * u, nx * u, ny * u);
              x = nx; y = ny;
              p.lineTo(x * u, y * u);
            }
          }
          tiles.set(key, { state: "ready", paths, art, col, box: meta.slice(0, 4) });
          ver++;
          app.requestDraw();
        })
        .catch((err) => { tiles.set(key, { state: "failed" }); console.warn(`road tile ${key} failed to load`, err); })
        .finally(() => { inflight--; pump(); });
    }
  }
  // Tiles whose box meets the view; missing ones are queued (nearest the view centre first).
  function inView(vp) {
    const out = [], want = [];
    const cx = (vp.x0 + vp.x1) / 2, cy = (vp.y0 + vp.y1) / 2;
    for (const [key, b] of Object.entries(index.tiles)) {
      if (b[2] < vp.x0 || b[0] > vp.x1 || b[3] < vp.y0 || b[1] > vp.y1) continue;
      const t = tiles.get(key);
      if (t?.state === "ready") out.push(t);
      else if (!t) want.push([Math.hypot((b[0] + b[2]) / 2 - cx, (b[1] + b[3]) / 2 - cy), key]);
    }
    want.sort((a, b) => a[0] - b[0]);
    for (const [, key] of want) {
      tiles.set(key, { state: "loading" });
      queue.push(key);
    }
    if (want.length) pump();
    return out;
  }

  // arterialsIn / collectorsIn(x0, y0, x1, y1) → flat [x0, y0, x1, y1, …] segments of the loaded tiles meeting the
  // box; version() changes as tiles arrive.
  // each tile's segments on a SEG_CELL km grid (made on first use), so a box looks only at the cells it covers
  const SEG_CELL = 2;
  function segGrid(t, which) {
    const key = `g${which}`;
    if (t[key]) return t[key];
    const a = t[which], cells = new Map();
    for (let i = 0; i < a.length; i += 4) {
      const gx0 = Math.floor(Math.min(a[i], a[i + 2]) / SEG_CELL), gx1 = Math.floor(Math.max(a[i], a[i + 2]) / SEG_CELL);
      const gy0 = Math.floor(Math.min(a[i + 1], a[i + 3]) / SEG_CELL), gy1 = Math.floor(Math.max(a[i + 1], a[i + 3]) / SEG_CELL);
      for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
        const k = gx * 100003 + gy;
        let l = cells.get(k);
        if (!l) cells.set(k, (l = []));
        l.push(i);
      }
    }
    return (t[key] = { cells, stamp: new Uint32Array(a.length / 4 + 1), gen: 0 });
  }
  const segsIn = (which, x0, y0, x1, y1) => {
    const out = [];
    for (const t of tiles.values()) {
      if (t.state !== "ready" || t.box[2] < x0 || t.box[0] > x1 || t.box[3] < y0 || t.box[1] > y1) continue;
      const a = t[which];
      if (!a.length) continue;
      const near = (i) => !(Math.max(a[i], a[i + 2]) < x0 || Math.min(a[i], a[i + 2]) > x1 || Math.max(a[i + 1], a[i + 3]) < y0 || Math.min(a[i + 1], a[i + 3]) > y1);
      if (((x1 - x0) / SEG_CELL + 1) * ((y1 - y0) / SEG_CELL + 1) > a.length / 4) { // a big box: every segment
        for (let i = 0; i < a.length; i += 4) if (near(i)) out.push(a[i], a[i + 1], a[i + 2], a[i + 3]);
        continue;
      }
      const g = segGrid(t, which);
      const gen = ++g.gen; // a segment in several cells is given once
      for (let gx = Math.floor(x0 / SEG_CELL); gx <= Math.floor(x1 / SEG_CELL); gx++) {
        for (let gy = Math.floor(y0 / SEG_CELL); gy <= Math.floor(y1 / SEG_CELL); gy++) {
          for (const i of g.cells.get(gx * 100003 + gy) || []) {
            if (g.stamp[i / 4] === gen) continue;
            g.stamp[i / 4] = gen;
            if (near(i)) out.push(a[i], a[i + 1], a[i + 2], a[i + 3]);
          }
        }
      }
    }
    return out;
  };
  app.localRoads = {
    version: () => ver,
    // are the regional road tiles over a box all loaded (or failed)? Missing ones are requested.
    readyIn(x0, y0, x1, y1) {
      if (!index) return false;
      let ok = true;
      for (const [key, b] of Object.entries(index.tiles)) {
        if (b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1) continue;
        const t = tiles.get(key);
        if (!t) { tiles.set(key, { state: "loading" }); queue.push(key); ok = false; } else if (t.state === "loading") ok = false;
      }
      if (!ok) pump();
      return ok;
    },
    // a fingerprint of the road tiles loaded over a box (changes only when one of them arrives)
    sigIn(x0, y0, x1, y1) {
      let n = 0;
      for (const t of tiles.values()) if (t.state === "ready" && !(t.box[2] < x0 || t.box[0] > x1 || t.box[3] < y0 || t.box[1] > y1)) n++;
      return n;
    },
    arterialsIn: (x0, y0, x1, y1) => segsIn("art", x0, y0, x1, y1),
    collectorsIn: (x0, y0, x1, y1) => segsIn("col", x0, y0, x1, y1),
  };

  app.registerStaticLayer({
    id: "localroads", z: 54, minRpx: MIN_RPX,
    visible: () => !!index && app.mapArt?.on?.roads !== false,
    sig: () => `rt${ver}`,
    draw(ctx, vp, w, o) {
      const list = inView(vp);
      if (!list.length) return;
      const Rpx = o.Rpx, s = vp.s;
      const fade = clamp((Rpx - MIN_RPX) / 8, 0.4, 1);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.globalAlpha *= (o.lens ? 0.5 : 1) * fade;
      const stroke = (cls, style, width, dash = null) => {
        ctx.strokeStyle = style;
        ctx.lineWidth = width / s;
        ctx.setLineDash(dash ? dash.map((v) => v / s) : []);
        for (const t of list) ctx.stroke(t.paths[cls]);
      };
      // resource and winter roads: a dashed dirt track
      if (Rpx >= CLASS_MIN_RPX[2]) {
        const wd = clamp(Rpx * 0.022, 0.7, 4);
        stroke(2, "rgba(120,92,58,.75)", wd, [wd * 2.6, wd * 1.8]);
      }
      // gravel roads (the Prairies' grid roads, most rural sideroads): a faint tan track that lets the fields show
      if (Rpx >= CLASS_MIN_RPX[3]) {
        const wd = clamp(Rpx * 0.014, 0.5, 3);
        stroke(3, "rgba(196,170,120,.55)", wd);
      }
      // collectors: a thin pale road with a soft kerb (the city-builder look of the city streets)
      if (Rpx >= CLASS_MIN_RPX[1]) {
        const wd = clamp(Rpx * 0.018, 0.6, 4);
        stroke(1, "rgba(120,110,96,.35)", wd + 1);
        stroke(1, "rgba(226,220,206,.95)", wd);
      }
      // arterials and ramps: a wider pale road on a warm kerb, lighter than the highways
      if (Rpx >= CLASS_MIN_RPX[0]) {
        const wd = clamp(Rpx * 0.032, 0.8, 7);
        stroke(0, "rgba(110,100,88,.55)", wd + 1.6);
        stroke(0, "#ece6d8", wd);
      }
      ctx.setLineDash([]);
    },
  });
}
