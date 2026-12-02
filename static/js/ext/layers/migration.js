// Migration routes (migration.json): the largest net flows of people between cities, drawn as curved arrows from the
// city that lost people to the one that gained them, between the two banner hexes. Width grows with the net flow
// (square root, so the 40th route still shows); teal = within a province, violet = between provinces, blue = mixed
// (one of the cities spans two provinces, so only some of the moves cross a border). Arrows stop short of the city
// banners (bannerRect) so the heads stay visible.
import { esc, int } from "../../format.js";

const COLOR = { intra: "#4fc7b5", inter: "#c58cf2", mixed: "#7fa6f0" };
export const MIGRATION_KINDS = { intra: "within a province", inter: "between provinces", mixed: "partly between provinces" };
const SAMPLES = 24;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** [{route, a, b, pts, bbox, weight}] for routes whose two cities are on the map. */
export function prepareMigration(w, data, cities) {
  if (!data?.routes?.length) return [];
  const byId = new Map((cities || []).map((c) => [c.id, c]));
  const { grid } = w;
  const max = Math.max(...data.routes.map((r) => r.net));
  const out = [];
  for (const r of data.routes) {
    const a = byId.get(r.from), b = byId.get(r.to);
    if (!a || !b || a.cell == null || b.cell == null) continue;
    // from each city's real downtown point (the map draws the real geography; the hex centre if a point is missing)
    const at = (c) => (Number.isFinite(c.x) ? [c.x, c.y] : [grid.cx(c.cell), grid.cy(c.cell)]);
    const [x0, y0] = at(a), [x1, y1] = at(b);
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1;
    // Bend to the right of travel, so the two directions between a pair never share a curve.
    const bend = clamp(len * 0.18, grid.R * 0.6, 260);
    const cx = (x0 + x1) / 2 - (dy / len) * bend, cy = (y0 + y1) / 2 + (dx / len) * bend;
    const pts = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const t = i / SAMPLES, u = 1 - t;
      pts.push(u * u * x0 + 2 * u * t * cx + t * t * x1, u * u * y0 + 2 * u * t * cy + t * t * y1);
    }
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (let k = 0; k < pts.length; k += 2) {
      bx0 = Math.min(bx0, pts[k]); bx1 = Math.max(bx1, pts[k]);
      by0 = Math.min(by0, pts[k + 1]); by1 = Math.max(by1, pts[k + 1]);
    }
    out.push({ route: r, a, b, pts, ctrl: [x0, y0, cx, cy, x1, y1], bbox: [bx0, by0, bx1, by1], weight: Math.sqrt(r.net / max) });
  }
  return out;
}

const widthPx = (rt, Rpx) => clamp(1.2 + rt.weight * 6.5 * clamp(Rpx / 12, 0.55, 1.6), 1.2, 12);

// The screen rect (css px) a city's banner plate may cover: the same stand-in the name plates use (layers.js).
function bannerRect(city, x, y, o) {
  const floor = o.Rpx < 40 ? 1e5 : o.Rpx < 70 ? 4e4 : 0;
  if (!(city.population >= floor)) return null;
  const [sx, sy] = o.toScreen(x, y);
  const half = Math.min(110, 40 + String(city.name || "").length * 4);
  return [sx - half, sy - o.Rpx * 0.75 - (o.Rpx > 24 ? 52 : 30), sx + half, sy - o.Rpx * 0.35];
}
const inRect = (r, [sx, sy], pad) => r && sx > r[0] - pad && sx < r[2] + pad && sy > r[1] - pad && sy < r[3] + pad;

export function drawMigration(ctx, routes, vp, o) {
  const s = vp.s, R = o.Rpx / s; // hex radius in km
  const pad = 40 / s;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (let k = routes.length - 1; k >= 0; k--) { // the largest last, on top
    const rt = routes[k];
    const [x0, y0, x1, y1] = rt.bbox;
    if (x1 < vp.x0 - pad || x0 > vp.x1 + pad || y1 < vp.y0 - pad || y0 > vp.y1 + pad) continue;
    const [ax, ay, cx, cy, bx, by] = rt.ctrl;
    const wpx = widthPx(rt, o.Rpx);
    // Stop short of the destination banner so the arrowhead shows, and start a little off the origin.
    const len = Math.hypot(bx - ax, by - ay);
    const cut = Math.min(0.35, (R * 0.55) / Math.max(len, 1e-6));
    let t0 = Math.min(0.2, (R * 0.35) / Math.max(len, 1e-6)), t1 = 1 - cut;
    const q = (t) => { const u = 1 - t; return [u * u * ax + 2 * u * t * cx + t * t * bx, u * u * ay + 2 * u * t * cy + t * t * by]; };
    // Pull both ends out from under the banners (the head needs its own length clear of the destination's).
    const head = widthPx(rt, o.Rpx) * 1.6 + 8;
    const ra = bannerRect(rt.a, ax, ay, o), rb = bannerRect(rt.b, bx, by, o);
    while (t1 > 0.45 && inRect(rb, o.toScreen(...q(t1)), head)) t1 -= 0.01;
    while (t0 < 0.4 && inRect(ra, o.toScreen(...q(t0)), 2)) t0 += 0.01;
    const path = new Path2D();
    const n = 20;
    rt.drawn = [];
    for (let i = 0; i <= n; i++) {
      const [x, y] = q(t0 + ((t1 - t0) * i) / n);
      i ? path.lineTo(x, y) : path.moveTo(x, y);
      rt.drawn.push(x, y);
    }
    const color = COLOR[rt.route.kind] || COLOR.intra;
    ctx.strokeStyle = "rgba(12,10,20,.55)";
    ctx.lineWidth = (wpx + 3) / s;
    ctx.stroke(path);
    ctx.strokeStyle = color;
    ctx.lineWidth = wpx / s;
    ctx.stroke(path);
    // arrowhead along the curve's end tangent
    const [ex, ey] = q(t1), [px, py] = q(t1 - 0.02);
    const ang = Math.atan2(ey - py, ex - px);
    const hl = (wpx * 1.6 + 6) / s, hw = (wpx * 1.1 + 4) / s;
    ctx.beginPath();
    ctx.moveTo(ex + Math.cos(ang) * hl * 0.6, ey + Math.sin(ang) * hl * 0.6);
    ctx.lineTo(ex - Math.cos(ang) * hl * 0.4 - Math.sin(ang) * hw, ey - Math.sin(ang) * hl * 0.4 + Math.cos(ang) * hw);
    ctx.lineTo(ex - Math.cos(ang) * hl * 0.4 + Math.sin(ang) * hw, ey - Math.sin(ang) * hl * 0.4 - Math.cos(ang) * hw);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.strokeStyle = "rgba(12,10,20,.7)";
    ctx.lineWidth = 1 / s;
    ctx.fill();
    ctx.stroke();
  }
}

export function hitMigration(routes, x, y, Rpx, s) {
  let best = null, bestD = Infinity;
  for (const rt of routes) {
    const tol = (widthPx(rt, Rpx) * 0.75 + 4) / s;
    const [x0, y0, x1, y1] = rt.bbox;
    if (x < x0 - tol || x > x1 + tol || y < y0 - tol || y > y1 + tol) continue;
    const p = rt.drawn || rt.pts; // what is on screen, trimmed at the banners
    for (let k = 2; k < p.length; k += 2) {
      const ax = p[k - 2], ay = p[k - 1], bx = p[k], by = p[k + 1];
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 ? clamp(((x - ax) * dx + (y - ay) * dy) / l2, 0, 1) : 0;
      const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
      if (d < tol && d < bestD) { bestD = d; best = rt; }
    }
  }
  return best;
}

const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + int(Math.abs(n));

export function migrationTip(rt, data) {
  const r = rt.route;
  const yrs = data?.years || [];
  const span = yrs.length ? `July ${yrs[0].slice(0, 4)} – June ${yrs[yrs.length - 1].slice(-4)}` : "";
  const muted = (s) => `<span class="muted">${s}</span>`;
  const city = (c) => {
    const t = data?.cities?.[c.id];
    return t ? `${esc(c.name)}: ${signed(t.net)} net (${int(t.in)} in, ${int(t.out)} out) with every other part of Canada` : "";
  };
  return [
    `<b>${esc(rt.a.name)} → ${esc(rt.b.name)}</b> ${muted(`migration route #${esc(r.rank)}, ${esc(MIGRATION_KINDS[r.kind] || "")}`)}`,
    `<b>${int(r.net)}</b> more people moved ${esc(rt.a.name)} → ${esc(rt.b.name)} than the other way, ${esc(span)}`,
    `${int(r.forward)} moved this way, ${int(r.back)} back`,
    city(rt.a), city(rt.b),
    muted(esc(data?.note || "")),
  ].filter(Boolean).join("<br>");
}

/** Key rows for the layer key box. */
export function migrationKey(data) {
  if (!data) return null;
  const yrs = data.years || [];
  const span = yrs.length ? ` (July ${yrs[0].slice(0, 4)} – June ${yrs[yrs.length - 1].slice(-4)})` : "";
  return {
    title: `Migration: largest net flows${span}`,
    rows: Object.entries(MIGRATION_KINDS).map(([k, label]) => ({ color: COLOR[k], label: label[0].toUpperCase() + label.slice(1) })),
    note: "Arrows point to the city that gained; width grows with the net flow.",
  };
}
