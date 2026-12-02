// Waterfalls and rapids on their real shape (NHN obstacles, geo_tiles g3 "f" and "rp"), drawn over the water at the
// city zooms, in the world transform (km, y down):
//   * rapids: whitewater on the real rapids areas: a lighter, foamy water and short white streaks
//   * falls: a curtain of falling water hanging from the real crest towards the side the water drops (the crest line
//     runs with the drop on its right), streaked, white at its foot, with spray drifting downstream
//
//   drawRapids(ctx, path, s)      path: Path2D of the rapids rings; s: css px per km
//   drawFalls(ctx, lines, s)      lines: [[x0, y0, x1, y1, …]] crests in km
import { hash01 } from "../../hex.js";

const DROP_KM = 0.032; // the curtain's width on the map: seen from above, a falls is a narrow band along its lip
const MIN_DROP_PX = 6;

let foamTile = null;
function foam() {
  if (foamTile) return foamTile;
  const N = 96;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  g.lineCap = "round";
  for (let k = 0; k < 70; k++) {
    const x = hash01(k, 1) * N, y = hash01(k, 2) * N, len = 3 + hash01(k, 3) * 7, a = 0.35 + hash01(k, 4) * 0.5;
    g.strokeStyle = `rgba(255,255,255,${a.toFixed(2)})`;
    g.lineWidth = 0.8 + hash01(k, 5) * 1.2;
    for (const dx of [-N, 0, N]) for (const dy of [-N, 0, N]) {
      g.beginPath();
      g.moveTo(x + dx, y + dy);
      g.quadraticCurveTo(x + dx + len / 2, y + dy - 1.5, x + dx + len, y + dy);
      g.stroke();
    }
  }
  foamTile = c;
  return c;
}

export function drawRapids(ctx, path, s) {
  ctx.save();
  ctx.fillStyle = "rgba(214,240,244,.45)";
  ctx.fill(path);
  const pat = ctx.createPattern(foam(), "repeat");
  pat.setTransform(new DOMMatrix([1 / s, 0, 0, 1 / s, 0, 0])); // streaks a constant size on screen
  ctx.fillStyle = pat;
  ctx.fill(path);
  ctx.restore();
}

export function drawFalls(ctx, lines, s) {
  const H = Math.max(DROP_KM, MIN_DROP_PX / s);
  const u = 1 / s;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const f of lines) {
    const n = f.length / 2;
    if (n < 2) continue;
    // the right-hand normal at each point (averaged over its two segments): where the water falls
    const nx = new Float64Array(n), ny = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      const dx = f[2 * b] - f[2 * a], dy = f[2 * b + 1] - f[2 * a + 1];
      const L = Math.hypot(dx, dy) || 1;
      nx[i] = -dy / L; ny[i] = dx / L;
    }
    const P = (i, d) => [f[2 * i] + nx[i] * d, f[2 * i + 1] + ny[i] * d];
    // spray: one soft veil drifting downstream from the foot (a wide, faint band, not separate puffs)
    ctx.save();
    ctx.lineCap = "round";
    for (const [d, w, al] of [[H * 1.6, H * 1.6, 0.22], [H * 1.25, H * 0.9, 0.32]]) {
      ctx.strokeStyle = `rgba(255,255,255,${al})`;
      ctx.lineWidth = w;
      ctx.beginPath();
      for (let i = 0; i < n; i++) { const [x, y] = P(i, d); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.stroke();
    }
    ctx.restore();
    // the curtain: crest to foot, the green-blue of deep water going over, paling to white
    for (let i = 0; i + 1 < n; i++) {
      const [ax, ay] = P(i, 0), [bx, by] = P(i + 1, 0), [cx, cy] = P(i + 1, H), [dx, dy] = P(i, H);
      const mx = (ax + bx) / 2, my = (ay + by) / 2;
      const g = ctx.createLinearGradient(mx, my, mx + ((nx[i] + nx[i + 1]) / 2) * H, my + ((ny[i] + ny[i + 1]) / 2) * H);
      g.addColorStop(0, "rgb(96,176,170)");
      g.addColorStop(0.35, "rgb(186,228,226)");
      g.addColorStop(1, "rgb(250,253,253)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.lineTo(cx, cy); ctx.lineTo(dx, dy); ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = g; // no seams between the quads
      ctx.lineWidth = u * 0.8;
      ctx.stroke();
    }
    // streaks of falling water
    ctx.strokeStyle = "rgba(255,255,255,.75)";
    ctx.lineWidth = u * 0.9;
    ctx.beginPath();
    const step = 2.2 * u;
    for (let i = 0; i + 1 < n; i++) {
      const L = Math.hypot(f[2 * i + 2] - f[2 * i], f[2 * i + 3] - f[2 * i + 1]);
      for (let t = 0; t < L; t += step) {
        const q = t / L, k = Math.floor(t / step) + i * 31;
        const x0 = f[2 * i] + (f[2 * i + 2] - f[2 * i]) * q, y0 = f[2 * i + 1] + (f[2 * i + 3] - f[2 * i + 1]) * q;
        const ux = nx[i] + (nx[i + 1] - nx[i]) * q, uy = ny[i] + (ny[i + 1] - ny[i]) * q;
        const a = H * (0.08 + hash01(k, 3) * 0.2), b = H * (0.55 + hash01(k, 4) * 0.4);
        ctx.moveTo(x0 + ux * a, y0 + uy * a);
        ctx.lineTo(x0 + ux * b, y0 + uy * b);
      }
    }
    ctx.stroke();
    // the foot: a band of white water where it lands, ragged on its downstream side
    ctx.strokeStyle = "rgba(255,255,255,.92)";
    ctx.lineWidth = H * 0.4;
    ctx.beginPath();
    for (let i = 0; i < n; i++) { const [x, y] = P(i, H * 1.02); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,.55)";
    ctx.lineWidth = u * 1.4;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const [x, y] = P(i, H * (1.2 + hash01(i, 7) * 0.25));
      ctx.moveTo(x, y);
      const [x2, y2] = P(Math.min(n - 1, i + 1), H * (1.2 + hash01(i, 8) * 0.25));
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
    // the lip: the dark rock edge and the glassy water just going over
    ctx.strokeStyle = "rgba(48,60,52,.55)";
    ctx.lineWidth = u * 2.2;
    ctx.beginPath();
    for (let i = 0; i < n; i++) { const [x, y] = P(i, -u * 0.6); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.stroke();
    ctx.strokeStyle = "rgba(210,244,238,.95)";
    ctx.lineWidth = u * 1.3;
    ctx.beginPath();
    for (let i = 0; i < n; i++) { const [x, y] = P(i, u * 0.4); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.stroke();
  }
  ctx.restore();
}
