// Bridges: wherever a road crosses the water at the city zooms (a local street, a collector, an arterial, a highway,
// on its real line), a bridge deck over the river: its shadow on the water, piers, a concrete deck with dark parapets
// and railing posts along both edges, and for a local street its asphalt (the street itself is drawn under the river;
// the arterials and highways are drawn over their bridges by their own layers).
//
// A road segment's stretch over the water is found by stepping along it with realGeo.cityWaterTester (the lakes and
// wide rivers by the water raster, a river line at its drawn width), then reaches over the banks to land on dry ground.
// The stretches are kept per segment (the same segment in the next render costs a lookup), and forgotten when the
// water's tiles or the zoom change.
import { roadWidths, smoothRoads } from "../../render/art/improvements.js";

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const STEP_PX = 2.5; // sampling step along a road (css px)
const spans = new Map(); // "class|ax,ay,bx,by" → [[t0, t1], …] (along the segment, 0..1)
let spansKey = "";
const lineBox = new WeakMap(); // highway line → its bbox

// the unit normal of a→b on the side facing the lower right of the screen (where its shadow and side show)
function side(ax, ay, bx, by) {
  const len = Math.hypot(bx - ax, by - ay) || 1e-9;
  let nx = -(by - ay) / len, ny = (bx - ax) / len;
  if (nx + 2 * ny < 0) { nx = -nx; ny = -ny; }
  return [nx, ny];
}

// Does a road over the water at (mx, my), heading (ux, uy), over `wetLen` km of it, cross it (a bridge), rather than
// run along it (a street beside a river whose drawn water it grazes)? The water's width across the road there is
// measured; a crossing's wet stretch is at most a few times that (a skewed bridge is longer than the river is wide).
function crosses(water, mx, my, ux, uy, wetLen, s) {
  const nx = -uy, ny = ux;
  const step = STEP_PX / s, max = wetLen * 2 + step;
  let across = 0;
  for (const sd of [1, -1]) {
    for (let d = step; d <= max; d += step) {
      if (!water(mx + nx * d * sd, my + ny * d * sd)) break;
      across += step;
    }
  }
  return wetLen <= across * 2.5 + 3 * step;
}

// the stretches of segment a→b over the water: [t0, t1, wet at its start, wet at its end] (t along the segment,
// from the first to the last wet sample)
function wetSpans(water, ax, ay, bx, by, s) {
  const len = Math.hypot(bx - ax, by - ay);
  if (len < 1e-6) return [];
  const n = Math.max(2, Math.ceil((len * s) / STEP_PX));
  const out = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const wet = water(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n);
    if (wet && start < 0) start = i;
    if ((!wet || i === n) && start >= 0) {
      const end = wet ? n : i - 1;
      out.push([start / n, end / n, start === 0, wet && i === n]);
      start = -1;
    }
  }
  return out;
}

// The crossings among a road class's segments: their wet stretches joined into runs where they meet at a shared
// point (a road is cut into segments anywhere, also mid-river), each run then judged whole: it must start and end on
// land (not at a road's dead end in the water or on the bank) and cross the water rather than follow it. Returns the
// accepted stretches, grown by `land` km at the run's two ends: [ax, ay, bx, by].
// box: the area the segments were fetched for (a run's end beyond it is not known to be a dead end)
function crossings(water, segs, s, land, gi, box) {
  const pt = (x, y) => `${x},${y}`;
  const degree = new Map();
  for (let i = 0; i + 3 < segs.length; i += 4) {
    for (const k of [pt(segs[i], segs[i + 1]), pt(segs[i + 2], segs[i + 3])]) degree.set(k, (degree.get(k) || 0) + 1);
  }
  const pieces = []; // {ax, ay, bx, by, len, t0, t1, a?: point key wet at its start, b?: at its end}
  const at = new Map(); // point key → pieces wet there
  for (let i = 0; i + 3 < segs.length; i += 4) {
    const ax = segs[i], ay = segs[i + 1], bx = segs[i + 2], by = segs[i + 3];
    const k = `${gi}|${ax},${ay},${bx},${by}`;
    let sp = spans.get(k);
    if (!sp) spans.set(k, (sp = wetSpans(water, ax, ay, bx, by, s)));
    const len = Math.hypot(bx - ax, by - ay);
    for (const [t0, t1, wa, wb] of sp) {
      const p = { ax, ay, bx, by, len, t0, t1, a: wa ? pt(ax, ay) : null, b: wb ? pt(bx, by) : null, run: null };
      pieces.push(p);
      for (const key of [p.a, p.b]) if (key) at.set(key, [...(at.get(key) || []), p]);
    }
  }
  // runs: the pieces joined through the points where they meet wet
  const runs = [];
  for (const p0 of pieces) {
    if (p0.run) continue;
    const run = [p0];
    p0.run = run;
    for (let q = 0; q < run.length; q++) {
      for (const key of [run[q].a, run[q].b]) {
        for (const o of key ? at.get(key) : []) if (!o.run) { o.run = run; run.push(o); }
      }
    }
    runs.push(run);
  }
  const out = [];
  for (const run of runs) {
    // its ends: a wet point no other piece of the run continues from is where the road stops in the water
    let deadEnd = false, wetLen = 0;
    for (const p of run) {
      wetLen += (p.t1 - p.t0) * p.len;
      for (const [key, x, y] of [[p.a, p.ax, p.ay], [p.b, p.bx, p.by]]) {
        if (!key) continue;
        const outside = x < box[0] || x > box[2] || y < box[1] || y > box[3]; // its road goes on beyond what was fetched
        if (!outside && (at.get(key).length < 2 || degree.get(key) < 2)) deadEnd = true;
      }
    }
    if (deadEnd) continue;
    // the run's direction (its two farthest points) and the middle of its longest piece
    const pts = run.flatMap((p) => [[p.ax + (p.bx - p.ax) * p.t0, p.ay + (p.by - p.ay) * p.t0], [p.ax + (p.bx - p.ax) * p.t1, p.ay + (p.by - p.ay) * p.t1]]);
    let A = pts[0], B = pts[0], far = -1;
    for (const u of pts) for (const v of pts) { const d = Math.hypot(u[0] - v[0], u[1] - v[1]); if (d > far) { far = d; A = u; B = v; } }
    const L = Math.max(far, 1e-9), ux = (B[0] - A[0]) / L, uy = (B[1] - A[1]) / L;
    const big = run.reduce((m, p) => ((p.t1 - p.t0) * p.len > (m.t1 - m.t0) * m.len ? p : m), run[0]);
    const tm = (big.t0 + big.t1) / 2;
    if (far > 1e-9 && !crosses(water, big.ax + (big.bx - big.ax) * tm, big.ay + (big.by - big.ay) * tm, ux, uy, wetLen, s)) continue;
    // drawn: each piece, grown onto the land at the run's own ends (not where it meets the next piece)
    for (const p of run) {
      const g = land / (p.len || 1e-9), step = STEP_PX / s / (p.len || 1e-9);
      const t0 = p.a ? p.t0 : Math.max(0, p.t0 - step - g), t1 = p.b ? p.t1 : Math.min(1, p.t1 + step + g);
      out.push([p.ax + (p.bx - p.ax) * t0, p.ay + (p.by - p.ay) * t0, p.ax + (p.bx - p.ax) * t1, p.ay + (p.by - p.ay) * t1]);
    }
  }
  return out;
}

export function drawBridges(ctx, vp, o, app, streets) {
  const s = o.s, Rpx = o.Rpx;
  const pad = 40 / s;
  const x0 = vp.x0 - pad, y0 = vp.y0 - pad, x1 = vp.x1 + pad, y1 = vp.y1 + pad;
  const water = app.realGeo?.cityWaterTester?.(x0, y0, x1, y1, s);
  if (!water) return;
  const key = `${s}|${app.realGeo.tilesVersion?.() ?? 0}|${app.realGeo.curSig?.() ?? ""}`;
  if (key !== spansKey) { spans.clear(); spansKey = key; }
  if (spans.size > 200000) spans.clear();
  const land = ((app.realGeo.riverBankPx?.() ?? 5) + 3) / s; // over the bank onto the ground

  // the roads to look at, narrowest first (wider bridges drawn over narrower ones at a junction on the water):
  // [flat segments, road width km, its own surface drawn here?, surface colour]
  const groups = [];
  const streetW = Math.max(0.011, 2.2 / s);
  groups.push([streets.segsIn(x0, y0, x1, y1), streetW + 3.2 / s, streetW, "rgb(122,124,128)"]);
  // the regional roads and highways only while their layers show them (the Roads switch)
  const roadsOn = app.mapArt?.on?.roads !== false;
  const lr = roadsOn ? app.localRoads : null;
  if (lr) {
    groups.push([lr.collectorsIn(x0, y0, x1, y1), (clamp(Rpx * 0.018, 0.6, 4) + 1) / s, 0]);
    groups.push([lr.arterialsIn(x0, y0, x1, y1), (clamp(Rpx * 0.032, 0.8, 7) + 1.6) / s, 0]);
  }
  const majorW = Math.max(0.024, 4.5 / s);
  // the US highways and avenues: drawn with the streets, under the river, so their asphalt and centre line again here
  groups.push([streets.majorIn(x0, y0, x1, y1), majorW + 3 / s, majorW, "rgb(104,106,112)", "rgba(232,196,80,.9)"]);
  const net = roadsOn ? app.mapArt?.model?.net : null;
  if (net?.roadLines) {
    const { inter, major, minor } = roadWidths(Rpx);
    const wOf = [inter + 2.4, major + 1.6, minor + 1.2];
    const byCls = [[], [], []];
    for (const ln of smoothRoads(net.roadLines)) {
      const [cls, , f] = ln;
      let b = lineBox.get(ln);
      if (!b) {
        b = [Infinity, Infinity, -Infinity, -Infinity];
        for (let i = 0; i < f.length; i += 2) { b[0] = Math.min(b[0], f[i]); b[1] = Math.min(b[1], f[i + 1]); b[2] = Math.max(b[2], f[i]); b[3] = Math.max(b[3], f[i + 1]); }
        lineBox.set(ln, b);
      }
      if (b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1 || !byCls[cls]) continue;
      for (let i = 0; i + 3 < f.length; i += 2) {
        if (Math.max(f[i], f[i + 2]) < x0 || Math.min(f[i], f[i + 2]) > x1 || Math.max(f[i + 1], f[i + 3]) < y0 || Math.min(f[i + 1], f[i + 3]) > y1) continue;
        byCls[cls].push(f[i], f[i + 1], f[i + 2], f[i + 3]);
      }
    }
    for (const cls of [2, 1, 0]) groups.push([byCls[cls], wOf[cls] / s, 0]);
  }

  // the stretches over the water, every class (gathered first: each drawing pass then goes over all of them, so a
  // highway's shadow never falls on a street bridge drawn before it)
  const bridges = []; // [{found, wd, surface, colour}]
  for (let gi = 0; gi < groups.length; gi++) {
    const [segs, wd, surface, colour, line] = groups[gi];
    const found = crossings(water, segs, s, land, gi, [x0, y0, x1, y1]);
    if (found.length) bridges.push({ found, wd, surface, colour, line });
  }
  if (!bridges.length) return;
  const px = (v) => v / s;
  // a bridge's measures (km): its parapets, the deck's thickness, its height over the water
  for (const b of bridges) {
    b.rail = Math.max(px(2.6), b.wd * 0.16);
    b.thick = Math.max(px(2.5), b.wd * 0.2);
    b.lift = Math.max(px(5), b.wd * 0.55);
    // (dx, dy): shifted; k: and moved sideways by k km off each span to the side facing the lower right (away from
    // the sun), so a shadow or the deck's side shows whichever way the bridge runs
    b.path = (dx = 0, dy = 0, k = 0) => {
      const p = new Path2D();
      for (const [ax, ay, bx, by] of b.found) {
        const [nx, ny] = side(ax, ay, bx, by);
        p.moveTo(ax + dx + nx * k, ay + dy + ny * k); p.lineTo(bx + dx + nx * k, by + dy + ny * k);
      }
      return p;
    };
  }
  ctx.save();
  ctx.lineJoin = "round";
  // 1. the shadows on the water, below and a little right of each deck (the sun at the top-left)
  ctx.lineCap = "butt";
  ctx.strokeStyle = "rgba(4,24,44,.34)";
  for (const b of bridges) {
    ctx.lineWidth = b.wd + 2 * b.rail;
    ctx.stroke(b.path(b.lift * 0.25, b.lift * 0.45, b.lift * 0.6));
  }
  // 2. the piers: concrete columns from the deck down to the water, lit on the left, every PIER_PX or so
  for (const b of bridges) {
    const every = Math.max(px(46), 0.035), pw = Math.max(px(3), b.wd * 0.32), ph = b.thick + b.lift;
    for (const [ax, ay, bx, by] of b.found) {
      const len = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.round(len / every));
      const [nx, ny] = side(ax, ay, bx, by), e = b.wd / 2 + b.rail * 0.5; // under the deck's lower edge
      for (let k = 1; k < n; k++) {
        const x = ax + ((bx - ax) * k) / n + nx * e, y = ay + ((by - ay) * k) / n + ny * e;
        ctx.fillStyle = "rgba(4,24,44,.3)"; // its foot in the water
        ctx.beginPath();
        ctx.ellipse(x + pw * 0.15, y + ph, pw * 0.75, pw * 0.3, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "rgb(168,166,160)";
        ctx.fillRect(x - pw / 2, y, pw / 2, ph);
        ctx.fillStyle = "rgb(122,122,126)";
        ctx.fillRect(x, y, pw / 2, ph);
      }
    }
  }
  // 3. the deck's side, its thickness showing under the parapet
  ctx.lineCap = "butt";
  ctx.strokeStyle = "rgb(112,114,120)";
  for (const b of bridges) {
    ctx.lineWidth = b.wd + 2 * b.rail;
    ctx.stroke(b.path(0, b.thick * 0.5, b.thick * 0.7));
  }
  // 4. the deck: dark parapets, the concrete between them, white railing posts along both edges
  for (const b of bridges) {
    const deck = b.path();
    ctx.lineCap = "square";
    ctx.strokeStyle = "rgb(72,74,80)";
    ctx.lineWidth = b.wd + 2 * b.rail;
    ctx.stroke(deck);
    ctx.strokeStyle = "rgb(222,218,208)";
    ctx.lineWidth = b.wd + 2 * b.rail - px(2.4);
    ctx.stroke(deck);
    const posts = new Path2D();
    for (const [ax, ay, bx, by] of b.found) {
      const len = Math.hypot(bx - ax, by - ay) || 1e-9, nx = -(by - ay) / len, ny = (bx - ax) / len;
      const off = b.wd / 2 + b.rail * 0.5;
      for (const sd of [1, -1]) { posts.moveTo(ax + nx * off * sd, ay + ny * off * sd); posts.lineTo(bx + nx * off * sd, by + ny * off * sd); }
    }
    ctx.lineCap = "butt";
    ctx.strokeStyle = "rgba(250,250,246,.9)";
    ctx.lineWidth = Math.max(px(0.9), b.rail * 0.32);
    ctx.setLineDash([px(1.6), px(2.4)]);
    ctx.stroke(posts);
    ctx.setLineDash([]);
    // a local street's own asphalt (it is drawn under the river); the arterials and highways draw theirs over this
    if (b.surface) {
      ctx.strokeStyle = b.colour;
      ctx.lineWidth = b.surface;
      ctx.stroke(deck);
      if (b.line) {
        ctx.strokeStyle = b.line;
        ctx.lineWidth = px(1.2);
        ctx.stroke(deck);
      }
    }
  }
  ctx.restore();
}
