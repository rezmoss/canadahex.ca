// The real geography's outlines as plain coordinate arrays, cut to the view before they become a Path2D.
//
// A geo tile covers tens of km, the view at the city zooms one or two: stroking a tile's whole shore or border (dashes
// above all, generated along every off-screen km at 1,600 px a km) is what made a city render slow. A shape here is
// {a: Float64Array [x, y, …] (km), x0, y0, x1, y1, cl?: Float64Array (lines: distance along the line at each point)}.
//
// fillPath(shapes, box): the rings cut to the box (Sutherland–Hodgman), for fills and clips: inside the box the same
// area as the whole rings (even-odd too). strokePath(shapes, box): the lines' segments that reach into the box.
// dashRuns(shapes, box): those segments as runs [{p, off}], off the distance along the line where the run starts, so
// a dash pattern stroked with lineDashOffset = off stays put on the ground whatever the view.

export function shape(pts, line) {
  const a = Float64Array.from(pts);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < a.length; i += 2) {
    const x = a[i], y = a[i + 1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const s = { a, x0, y0, x1, y1 };
  if (line) {
    const cl = new Float64Array(a.length / 2);
    for (let k = 1; k < cl.length; k++) cl[k] = cl[k - 1] + Math.hypot(a[2 * k] - a[2 * k - 2], a[2 * k + 1] - a[2 * k - 1]);
    s.cl = cl;
  }
  return s;
}

const meets = (s, b) => !b || (s.x1 >= b[0] && s.x0 <= b[2] && s.y1 >= b[1] && s.y0 <= b[3]);
const within = (s, b) => !b || (s.x0 >= b[0] && s.x1 <= b[2] && s.y0 >= b[1] && s.y1 <= b[3]);

function addRing(p, a) {
  if (a.length < 6) return;
  p.moveTo(a[0], a[1]);
  for (let i = 2; i < a.length; i += 2) p.lineTo(a[i], a[i + 1]);
  // back to the start (rings are only filled and clipped, which close them anyway): Path2D.closePath is far slower
  p.lineTo(a[0], a[1]);
}

// one Sutherland–Hodgman pass: keep the side where sign * (coord - v) <= 0 of axis (0 x, 1 y)
function cut(a, axis, v, sign) {
  const n = a.length;
  if (!n) return a;
  const out = [];
  let px = a[n - 2], py = a[n - 1];
  let pin = sign * ((axis ? py : px) - v) <= 0;
  for (let i = 0; i < n; i += 2) {
    const x = a[i], y = a[i + 1];
    const cin = sign * ((axis ? y : x) - v) <= 0;
    if (cin !== pin) {
      const t = ((axis ? py : px) - v) / ((axis ? py : px) - (axis ? y : x));
      out.push(px + (x - px) * t, py + (y - py) * t);
    }
    if (cin) out.push(x, y);
    px = x; py = y; pin = cin;
  }
  return out;
}

export function fillPath(shapes, box, p = new Path2D()) {
  for (const s of shapes) {
    if (!meets(s, box)) continue;
    if (within(s, box)) { addRing(p, s.a); continue; }
    let a = s.a;
    a = cut(a, 0, box[0], -1);
    a = cut(a, 0, box[2], 1);
    a = cut(a, 1, box[1], -1);
    a = cut(a, 1, box[3], 1);
    addRing(p, a);
  }
  return p;
}

const segIn = (b, ax, ay, bx, by) =>
  !b || !((ax < b[0] && bx < b[0]) || (ax > b[2] && bx > b[2]) || (ay < b[1] && by < b[1]) || (ay > b[3] && by > b[3]));

// the part of segment a→b inside box b (Liang–Barsky): [t0, t1] along it, or null
function clipT(box, ax, ay, bx, by) {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  for (const [p, q] of [[-dx, ax - box[0]], [dx, box[2] - ax], [-dy, ay - box[1]], [dy, box[3] - ay]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return [t0, t1];
}

export function strokePath(shapes, box, p = new Path2D()) {
  for (const s of shapes) {
    if (!meets(s, box)) continue;
    const a = s.a;
    if (within(s, box)) {
      p.moveTo(a[0], a[1]);
      for (let i = 2; i < a.length; i += 2) p.lineTo(a[i], a[i + 1]);
      continue;
    }
    // each segment cut to the box (a long straight one, a border across a whole tile, adds only its part in view)
    let pen = false;
    for (let i = 2; i < a.length; i += 2) {
      const ax = a[i - 2], ay = a[i - 1], bx = a[i], by = a[i + 1];
      const t = segIn(box, ax, ay, bx, by) && clipT(box, ax, ay, bx, by);
      if (!t) { pen = false; continue; }
      if (!pen || t[0] > 0) p.moveTo(ax + (bx - ax) * t[0], ay + (by - ay) * t[0]);
      p.lineTo(ax + (bx - ax) * t[1], ay + (by - ay) * t[1]);
      pen = t[1] === 1;
    }
  }
  return p;
}

// Runs that start where their line starts (offset 0) share one path, stroked once: the dash pattern starts again at
// every subpath, so each still begins at its own start.
export function dashRuns(shapes, box) {
  const head = new Path2D();
  const runs = [{ p: head, off: 0 }];
  for (const s of shapes) {
    if (!meets(s, box)) continue;
    const a = s.a, whole = within(s, box);
    let p = null;
    for (let i = 2; i < a.length; i += 2) {
      const ax = a[i - 2], ay = a[i - 1], bx = a[i], by = a[i + 1];
      const t = whole ? [0, 1] : segIn(box, ax, ay, bx, by) && clipT(box, ax, ay, bx, by);
      if (!t) { p = null; continue; }
      const sx = ax + (bx - ax) * t[0], sy = ay + (by - ay) * t[0];
      if (!p || t[0] > 0) {
        // the distance along the line where this run starts: the dash pattern carries on from there
        const off = s.cl[i / 2 - 1] + Math.hypot(sx - ax, sy - ay);
        if (off === 0) p = head;
        else runs.push({ p: (p = new Path2D()), off });
        p.moveTo(sx, sy);
      }
      p.lineTo(ax + (bx - ax) * t[1], ay + (by - ay) * t[1]);
      if (t[1] < 1) p = null;
    }
  }
  return runs;
}

// stroke dashed runs (dash lengths in the current units, the base offset added to each run's own)
export function strokeDashed(ctx, runs, dash, offset = 0) {
  ctx.setLineDash(dash);
  for (const r of runs) {
    ctx.lineDashOffset = r.off + offset;
    ctx.stroke(r.p);
  }
  ctx.setLineDash([]);
  ctx.lineDashOffset = 0;
}

// geometry of a convex polygon P [[x, y], …]: the distance from a point (0 inside), from a segment (0 when they meet)
export function polyDist(px, py, P) {
  let inside = true, best = Infinity;
  for (let i = 0; i < P.length; i++) {
    const [ax, ay] = P[i], [bx, by] = P[(i + 1) % P.length];
    const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    if (cross < 0) inside = false;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1e-12;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
    best = Math.min(best, Math.hypot(px - ax - t * dx, py - ay - t * dy));
  }
  return inside ? 0 : best;
}
export function segSegDist(ax, ay, bx, by, cx, cy, dx, dy) {
  const o = (px, py, qx, qy, rx, ry) => Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  if (o(ax, ay, bx, by, cx, cy) * o(ax, ay, bx, by, dx, dy) < 0 && o(cx, cy, dx, dy, ax, ay) * o(cx, cy, dx, dy, bx, by) < 0) return 0;
  const pd = (px, py, qx, qy, rx, ry) => {
    const ex = rx - qx, ey = ry - qy, L2 = ex * ex + ey * ey || 1e-12;
    const t = Math.max(0, Math.min(1, ((px - qx) * ex + (py - qy) * ey) / L2));
    return Math.hypot(px - qx - t * ex, py - qy - t * ey);
  };
  return Math.min(pd(ax, ay, cx, cy, dx, dy), pd(bx, by, cx, cy, dx, dy), pd(cx, cy, ax, ay, bx, by), pd(dx, dy, ax, ay, bx, by));
}
export function segPolyDist(ax, ay, bx, by, P) {
  if (polyDist(ax, ay, P) === 0 || polyDist(bx, by, P) === 0) return 0;
  let best = Infinity;
  for (let i = 0; i < P.length; i++) {
    const [cx, cy] = P[i], [dx, dy] = P[(i + 1) % P.length];
    best = Math.min(best, segSegDist(ax, ay, bx, by, cx, cy, dx, dy));
  }
  return best;
}
