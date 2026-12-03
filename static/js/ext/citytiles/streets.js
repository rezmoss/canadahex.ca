// The real local streets of the cities (city_streets.json + data/cs/<tx>_<ty>.json, pipeline/build/city_streets.py),
// for the closest zooms: fetched per 10 km tile as the view needs them and kept; drawn as the painted city's streets
// (asphalt with a light kerb) and indexed on a fine grid so the building lots can stand on the real blocks between
// them.
//
//   const st = makeStreets(app)
//   st.want(vp)                 fetch the tiles over the view (call when drawing at a street zoom)
//   st.draw(ctx, vp, s)         the streets in view (world transform)
//   st.dist(x, y, R)            distance (km) to the nearest street within R, else Infinity
//   st.segsIn(x0, y0, x1, y1)   the street segments in a box, flat [ax, ay, bx, by, …]
//   st.state(x0, y0, x1, y1)    over a box: "none" (no streets there), "loading" or "ready"
//   st.version()                changes when tiles arrive
const CELL = 0.1; // km: the index grid
const MAX_LOADS = 6;
const STREET_KM = 0.011; // a local street's paved width
const KERB_PX = 1.6;
const MAJOR_KM = 0.024; // a US highway or avenue

export function makeStreets(app) {
  let index = null, ver = 0, inflight = 0;
  const tiles = new Map(); // key → {state, path, segs}
  const queue = [];
  const grid = new Map(); // cell → [seg offsets into segs]
  const segs = []; // ax, ay, bx, by
  const majorSegs = []; // the major roads across the border (TIGER primary and secondary): ax, ay, bx, by
  app.loadData("city_streets").then((d) => { index = d; ver++; app.invalidate?.(); }, () => {});

  function addLine(path, pts, major = false) {
    path.moveTo(pts[0], pts[1]);
    for (let i = 2; i + 1 < pts.length; i += 2) {
      path.lineTo(pts[i], pts[i + 1]);
      const ax = pts[i - 2], ay = pts[i - 1], bx = pts[i], by = pts[i + 1];
      if (major) { majorSegs.push(ax, ay, bx, by); continue; }
      const at = segs.length;
      segs.push(ax, ay, bx, by);
      const gx0 = Math.floor(Math.min(ax, bx) / CELL), gx1 = Math.floor(Math.max(ax, bx) / CELL);
      const gy0 = Math.floor(Math.min(ay, by) / CELL), gy1 = Math.floor(Math.max(ay, by) / CELL);
      for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
        const k = gx * 1000003 + gy;
        let l = grid.get(k);
        if (!l) grid.set(k, (l = []));
        l.push(at);
      }
    }
  }
  function pump() {
    while (inflight < MAX_LOADS && queue.length) {
      const key = queue.shift();
      const meta = index.tiles[key];
      const tile = tiles.get(key);
      inflight++;
      fetch(`data/${index.dir || "cs"}/${key}.json?v=${meta[5]}`)
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .then((d) => {
          const u = index.unit_km;
          const path = new Path2D(), major = new Path2D();
          const decode = (ln) => {
            const pts = new Array(ln.length);
            let x = ln[0], y = ln[1];
            pts[0] = x * u; pts[1] = y * u;
            for (let i = 2; i + 1 < ln.length; i += 2) { x += ln[i]; y += ln[i + 1]; pts[i] = x * u; pts[i + 1] = y * u; }
            return pts;
          };
          for (const ln of d.lines) addLine(path, decode(ln));
          for (const ln of d.major || []) addLine(major, decode(ln), true);
          tile.path = path;
          tile.major = d.major?.length ? major : null;
          tile.state = "ready";
        })
        .catch(() => { tile.state = "failed"; })
        .finally(() => { inflight--; ver++; app.invalidate?.(); pump(); });
    }
  }
  const overlaps = (m, x0, y0, x1, y1) => !(m[2] < x0 || m[0] > x1 || m[3] < y0 || m[1] > y1);
  // the index's tiles on a grid of TILE_KM squares, each under every square its box covers (a street is filed by its
  // first point, so a tile's box can reach far past its own square): a box looks at its own squares only
  let byCell = null;
  function near(x0, y0, x1, y1) {
    const T = index.tile_km || 10;
    if (!byCell) {
      byCell = new Map();
      for (const [key, m] of Object.entries(index.tiles)) {
        for (let tx = Math.floor(m[0] / T); tx <= Math.floor(m[2] / T); tx++) {
          for (let ty = Math.floor(m[1] / T); ty <= Math.floor(m[3] / T); ty++) {
            const k = tx * 100003 + ty;
            let l = byCell.get(k);
            if (!l) byCell.set(k, (l = []));
            l.push(key);
          }
        }
      }
    }
    const out = new Set();
    for (let tx = Math.floor(x0 / T); tx <= Math.floor(x1 / T); tx++) {
      for (let ty = Math.floor(y0 / T); ty <= Math.floor(y1 / T); ty++) for (const key of byCell.get(tx * 100003 + ty) || []) out.add(key);
    }
    return out;
  }
  function want(vp) {
    if (!index) return;
    for (const key of near(vp.x0 - 0.5, vp.y0 - 0.5, vp.x1 + 0.5, vp.y1 + 1)) {
      const m = index.tiles[key];
      if (tiles.has(key) || !overlaps(m, vp.x0 - 0.5, vp.y0 - 0.5, vp.x1 + 0.5, vp.y1 + 1)) continue;
      tiles.set(key, { state: "loading" });
      queue.push(key);
    }
    pump();
  }
  function draw(ctx, vp, s) {
    if (!index) return;
    const list = [];
    for (const [key, m] of Object.entries(index.tiles)) {
      const t = tiles.get(key);
      if (t?.state === "ready" && overlaps(m, vp.x0 - 0.1, vp.y0 - 0.1, vp.x1 + 0.1, vp.y1 + 0.1)) list.push(t.path);
    }
    if (!list.length) return;
    const w = Math.max(STREET_KM, 2.2 / s);
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgb(226,222,208)"; // the kerb and sidewalk
    ctx.lineWidth = w + (2 * KERB_PX) / s;
    for (const p of list) ctx.stroke(p);
    ctx.strokeStyle = "rgb(122,124,128)"; // asphalt
    ctx.lineWidth = w;
    for (const p of list) ctx.stroke(p);
    // across the border, the highways and avenues (TIGER primary and secondary): wider, with a centre line
    const majors = [];
    for (const [key, m] of Object.entries(index.tiles)) {
      const t = tiles.get(key);
      if (t?.major && overlaps(m, vp.x0 - 0.1, vp.y0 - 0.1, vp.x1 + 0.1, vp.y1 + 0.1)) majors.push(t.major);
    }
    if (majors.length) {
      const W = Math.max(MAJOR_KM, 4.5 / s);
      ctx.strokeStyle = "rgb(210,204,186)";
      ctx.lineWidth = W + 3 / s;
      for (const p of majors) ctx.stroke(p);
      ctx.strokeStyle = "rgb(104,106,112)";
      ctx.lineWidth = W;
      for (const p of majors) ctx.stroke(p);
      ctx.strokeStyle = "rgba(232,196,80,.9)";
      ctx.lineWidth = 1.2 / s;
      for (const p of majors) ctx.stroke(p);
    }
    ctx.restore();
  }
  // the major road segments in a box (flat [ax, ay, bx, by, …]): buildings keep off them
  function majorIn(x0, y0, x1, y1) {
    const out = [];
    for (let i = 0; i < majorSegs.length; i += 4) {
      const ax = majorSegs[i], ay = majorSegs[i + 1], bx = majorSegs[i + 2], by = majorSegs[i + 3];
      if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1 || Math.max(ay, by) < y0 || Math.min(ay, by) > y1) continue;
      out.push(ax, ay, bx, by);
    }
    return out;
  }
  function dist(x, y, R) {
    let best = Infinity;
    const gx0 = Math.floor((x - R) / CELL), gx1 = Math.floor((x + R) / CELL);
    const gy0 = Math.floor((y - R) / CELL), gy1 = Math.floor((y + R) / CELL);
    for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
      const l = grid.get(gx * 1000003 + gy);
      if (!l) continue;
      for (const i of l) {
        const ax = segs[i], ay = segs[i + 1], dx = segs[i + 2] - ax, dy = segs[i + 3] - ay;
        const L2 = dx * dx + dy * dy || 1e-12;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
        const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
        if (d < best) best = d;
      }
    }
    return best <= R ? best : Infinity;
  }
  // the street segments in a box: a flat [ax, ay, bx, by, …] (each once)
  function segsIn(x0, y0, x1, y1) {
    const out = [], seen = new Set();
    for (let gx = Math.floor(x0 / CELL); gx <= Math.floor(x1 / CELL); gx++) for (let gy = Math.floor(y0 / CELL); gy <= Math.floor(y1 / CELL); gy++) {
      for (const i of grid.get(gx * 1000003 + gy) || []) {
        if (seen.has(i)) continue;
        seen.add(i);
        out.push(segs[i], segs[i + 1], segs[i + 2], segs[i + 3]);
      }
    }
    return out;
  }
  // over a box: the index tiles that meet it (a street is filed by its first point, so several can)
  function state(x0, y0, x1, y1) {
    if (!index) return "loading";
    let any = false;
    for (const [key, m] of Object.entries(index.tiles)) {
      if (!overlaps(m, x0, y0, x1, y1)) continue;
      any = true;
      const t = tiles.get(key);
      if (!t || t.state === "loading") return "loading";
    }
    return any ? "ready" : "none";
  }
  // a fingerprint of the street tiles loaded over a box (changes only when one of them arrives)
  function sigIn(x0, y0, x1, y1) {
    let n = 0;
    for (const [key, t] of tiles) if (t.state !== "loading" && overlaps(index.tiles[key], x0, y0, x1, y1)) n++;
    return n;
  }
  return { want, draw, dist, segsIn, majorIn, state, sigIn, version: () => ver, halfWidth: (s) => Math.max(STREET_KM, 2.2 / s) / 2 };
}
