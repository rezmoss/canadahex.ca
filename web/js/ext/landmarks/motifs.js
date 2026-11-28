// Landmark motifs: small painted buildings and features drawn standing on a city's hex (world transform, km).
// Every motif is motif(ctx, x, y, u, c, lw): (x, y) is the ground point, u the size unit (about a hex radius), c the
// main colour and lw one css pixel in km. Shapes are simple: a lit face, a shaded face, a dark outline.

const shade = (hex, k) => {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(v * k)));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
};
const INK = "rgba(28,20,14,.9)";

function shape(ctx, pts, fill, lw) {
  ctx.beginPath();
  ctx.moveTo(pts[0], pts[1]);
  for (let k = 2; k < pts.length; k += 2) ctx.lineTo(pts[k], pts[k + 1]);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (lw) { ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke(); }
}
const box = (ctx, x, y, w, h, fill, lw) => shape(ctx, [x, y, x + w, y, x + w, y + h, x, y + h], fill, lw);
function disc(ctx, x, y, r, fill, lw) {
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill();
  if (lw) { ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke(); }
}
function line(ctx, pts, stroke, w) {
  ctx.beginPath(); ctx.moveTo(pts[0], pts[1]);
  for (let k = 2; k < pts.length; k += 2) ctx.lineTo(pts[k], pts[k + 1]);
  ctx.strokeStyle = stroke; ctx.lineWidth = w; ctx.stroke();
}
function shadow(ctx, x, y, rx, ry) {
  ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); ctx.fillStyle = "rgba(0,0,0,.22)"; ctx.fill();
}
// A gabled or flat block with a lit front and a shaded side.
function block(ctx, x, y, w, h, c, lw, roof = 0, roofC = null) {
  const d = Math.min(w, h) * 0.35;
  shape(ctx, [x + w, y, x + w + d, y - d * 0.5, x + w + d, y - h - d * 0.5, x + w, y - h], shade(c, 0.72), lw);
  box(ctx, x, y - h, w, h, c, lw);
  if (roof) shape(ctx, [x - w * 0.04, y - h, x + w / 2, y - h - roof, x + w * 1.04, y - h], roofC || shade(c, 0.6), lw);
  else shape(ctx, [x, y - h, x + d, y - h - d * 0.5, x + w + d, y - h - d * 0.5, x + w, y - h], shade(c, 1.12), lw);
}
function windows(ctx, x, y, w, h, cols, rows, col = "rgba(255,240,190,.85)") {
  ctx.fillStyle = col;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) ctx.fillRect(x + ((i + 0.3) * w) / cols, y + ((j + 0.25) * h) / rows, (w / cols) * 0.4, (h / rows) * 0.45);
}

export const MOTIFS = {
  needle_tower(ctx, x, y, u, c, lw) { // CN Tower, Calgary Tower: a tapering shaft, a pod, an antenna
    const h = u * 1.7;
    shadow(ctx, x + u * 0.2, y, u * 0.35, u * 0.08);
    shape(ctx, [x - u * 0.13, y, x - u * 0.04, y - h * 0.62, x + u * 0.04, y - h * 0.62, x + u * 0.13, y], c, lw);
    shape(ctx, [x + u * 0.02, y, x + u * 0.04, y - h * 0.62, x + u * 0.13, y], shade(c, 0.75), 0);
    shape(ctx, [x - u * 0.2, y - h * 0.6, x + u * 0.2, y - h * 0.6, x + u * 0.16, y - h * 0.7, x - u * 0.16, y - h * 0.7], shade(c, 0.85), lw);
    box(ctx, x - u * 0.15, y - h * 0.68, u * 0.3, h * 0.025, "rgba(255,240,190,.9)", 0);
    shape(ctx, [x - u * 0.04, y - h * 0.7, x - u * 0.025, y - h * 0.86, x + u * 0.025, y - h * 0.86, x + u * 0.04, y - h * 0.7], c, lw);
    disc(ctx, x, y - h * 0.82, u * 0.06, shade(c, 0.9), lw);
    line(ctx, [x, y - h * 0.86, x, y - h], INK, lw * 1.4);
    disc(ctx, x, y - h, u * 0.02, "#e84a3a", 0);
  },
  inclined_tower(ctx, x, y, u, c, lw) { // Montréal's Olympic Stadium: a leaning tower over a shell
    shadow(ctx, x, y, u * 0.6, u * 0.12);
    ctx.beginPath(); ctx.ellipse(x, y - u * 0.08, u * 0.55, u * 0.22, 0, Math.PI, 0); ctx.closePath();
    ctx.fillStyle = shade(c, 1.05); ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke();
    shape(ctx, [x - u * 0.45, y - u * 0.12, x - u * 0.3, y - u * 0.12, x + u * 0.25, y - u * 1.15, x + u * 0.12, y - u * 1.2], shade(c, 0.85), lw);
    line(ctx, [x + u * 0.18, y - u * 1.17, x + u * 0.05, y - u * 0.25], "rgba(40,40,40,.6)", lw * 0.8);
  },
  clock_spire_parliament(ctx, x, y, u, c, lw) { // Peace Tower over a long Gothic block
    shadow(ctx, x, y, u * 0.75, u * 0.12);
    block(ctx, x - u * 0.7, y, u * 1.4, u * 0.32, c, lw, u * 0.12, "#3f6f5a");
    windows(ctx, x - u * 0.65, y - u * 0.3, u * 1.3, u * 0.25, 9, 1);
    box(ctx, x - u * 0.12, y - u * 1.05, u * 0.24, u * 1.05, c, lw);
    box(ctx, x + u * 0.04, y - u * 1.05, u * 0.08, u * 1.05, shade(c, 0.78), 0);
    disc(ctx, x, y - u * 0.82, u * 0.07, "#f4eed8", lw);
    shape(ctx, [x - u * 0.14, y - u * 1.05, x, y - u * 1.45, x + u * 0.14, y - u * 1.05], "#3f6f5a", lw);
    line(ctx, [x, y - u * 1.45, x, y - u * 1.6], INK, lw);
    box(ctx, x, y - u * 1.6, u * 0.1, u * 0.06, "#d52b1e", 0);
  },
  chateau_hotel(ctx, x, y, u, c, lw) { // Château Frontenac, Hotel Bessborough: steep green roofs and turrets
    shadow(ctx, x, y, u * 0.7, u * 0.12);
    block(ctx, x - u * 0.55, y, u * 1.1, u * 0.55, c, lw, u * 0.35, "#4f8a6e");
    windows(ctx, x - u * 0.5, y - u * 0.52, u * 1.0, u * 0.45, 6, 3);
    box(ctx, x - u * 0.12, y - u * 1.0, u * 0.24, u * 0.5, c, lw);
    shape(ctx, [x - u * 0.15, y - u * 1.0, x, y - u * 1.35, x + u * 0.15, y - u * 1.0], "#4f8a6e", lw);
    for (const dx of [-0.55, 0.55]) {
      box(ctx, x + dx * u - u * 0.08, y - u * 0.8, u * 0.16, u * 0.8, shade(c, 0.95), lw);
      shape(ctx, [x + dx * u - u * 0.1, y - u * 0.8, x + dx * u, y - u * 1.05, x + dx * u + u * 0.1, y - u * 0.8], "#4f8a6e", lw);
    }
  },
  domed_legislature(ctx, x, y, u, c, lw, lm) { // lm.pediment: a classical front instead of a dome (Province House)
    shadow(ctx, x, y, u * 0.7, u * 0.12);
    block(ctx, x - u * 0.65, y, u * 1.3, u * 0.35, c, lw);
    windows(ctx, x - u * 0.6, y - u * 0.33, u * 1.2, u * 0.28, 8, 1);
    for (let k = 0; k < 6; k++) box(ctx, x - u * 0.27 + k * u * 0.1, y - u * 0.35, u * 0.04, u * 0.33, shade(c, 1.15), 0);
    if (lm?.pediment) { shape(ctx, [x - u * 0.32, y - u * 0.35, x, y - u * 0.58, x + u * 0.32, y - u * 0.35], shade(c, 1.1), lw); return; }
    box(ctx, x - u * 0.22, y - u * 0.62, u * 0.44, u * 0.27, c, lw);
    ctx.beginPath(); ctx.ellipse(x, y - u * 0.62, u * 0.24, u * 0.3, 0, Math.PI, 0); ctx.closePath();
    ctx.fillStyle = "#6fa79a"; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke();
    line(ctx, [x, y - u * 0.92, x, y - u * 1.05], INK, lw);
  },
  suspension_bridge(ctx, x, y, u, c, lw) { // two towers, a sagging main cable, a deck over water
    const L = u * 1.5;
    ctx.fillStyle = "rgba(70,140,200,.55)"; ctx.fillRect(x - L / 2, y - u * 0.05, L, u * 0.1);
    box(ctx, x - L / 2, y - u * 0.22, L, u * 0.05, shade(c, 0.8), lw);
    for (const dx of [-0.42, 0.42]) box(ctx, x + dx * L - u * 0.05, y - u * 0.75, u * 0.1, u * 0.75, c, lw);
    ctx.beginPath(); ctx.moveTo(x - L / 2, y - u * 0.25);
    ctx.lineTo(x - 0.42 * L, y - u * 0.73);
    ctx.quadraticCurveTo(x, y - u * 0.05, x + 0.42 * L, y - u * 0.73);
    ctx.lineTo(x + L / 2, y - u * 0.25);
    ctx.strokeStyle = shade(c, 0.7); ctx.lineWidth = lw * 1.6; ctx.stroke();
  },
  arch_bridge(ctx, x, y, u, c, lw) {
    const L = u * 1.5;
    ctx.fillStyle = "rgba(70,140,200,.55)"; ctx.fillRect(x - L / 2, y - u * 0.05, L, u * 0.1);
    ctx.beginPath(); ctx.moveTo(x - L * 0.45, y); ctx.quadraticCurveTo(x, y - u * 1.0, x + L * 0.45, y);
    ctx.strokeStyle = c; ctx.lineWidth = lw * 3; ctx.stroke();
    box(ctx, x - L / 2, y - u * 0.3, L, u * 0.06, shade(c, 0.8), lw);
    for (let k = -3; k <= 3; k++) line(ctx, [x + k * L * 0.1, y - u * 0.3, x + k * L * 0.1, y - u * 0.3 - Math.max(0, (1 - (k * 0.2) ** 2) * u * 0.25)], c, lw);
  },
  trestle_viaduct(ctx, x, y, u, c, lw) { // a long steel trestle (Lethbridge High Level Bridge)
    const L = u * 1.7;
    box(ctx, x - L / 2, y - u * 0.65, L, u * 0.07, shade(c, 0.85), lw);
    for (let k = 0; k < 7; k++) {
      const px = x - L / 2 + (k + 0.5) * (L / 7);
      shape(ctx, [px - u * 0.08, y, px - u * 0.03, y - u * 0.6, px + u * 0.03, y - u * 0.6, px + u * 0.08, y], c, lw);
      line(ctx, [px - u * 0.07, y - u * 0.1, px + u * 0.05, y - u * 0.5, px - u * 0.05, y - u * 0.5, px + u * 0.07, y - u * 0.1], shade(c, 0.7), lw * 0.7);
    }
  },
  lift_lock(ctx, x, y, u, c, lw) { // Peterborough: two towers, two water-filled caissons
    shadow(ctx, x, y, u * 0.7, u * 0.12);
    for (const dx of [-0.5, 0, 0.5]) box(ctx, x + dx * u - u * 0.1, y - u * 0.8, u * 0.2, u * 0.8, c, lw);
    box(ctx, x - u * 0.4, y - u * 0.55, u * 0.3, u * 0.15, "#4f8fc8", lw);
    box(ctx, x + u * 0.1, y - u * 0.25, u * 0.3, u * 0.15, "#4f8fc8", lw);
  },
  waterfall(ctx, x, y, u, c, lw) { // the Horseshoe: a curved brink, falling water, mist
    shape(ctx, [x - u * 0.8, y - u * 0.55, x + u * 0.8, y - u * 0.55, x + u * 0.8, y - u * 0.45, x - u * 0.8, y - u * 0.45], "#6a5a46", lw);
    ctx.fillStyle = "rgba(150,205,240,.95)";
    ctx.beginPath(); ctx.moveTo(x - u * 0.6, y - u * 0.5); ctx.quadraticCurveTo(x, y - u * 0.25, x + u * 0.6, y - u * 0.5);
    ctx.lineTo(x + u * 0.55, y); ctx.lineTo(x - u * 0.55, y); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.8)"; ctx.lineWidth = lw;
    for (let k = -4; k <= 4; k++) line(ctx, [x + k * u * 0.12, y - u * 0.45, x + k * u * 0.12, y - u * 0.05], "rgba(255,255,255,.7)", lw);
    for (let k = -3; k <= 3; k++) disc(ctx, x + k * u * 0.17, y - u * 0.02, u * 0.12, "rgba(245,250,255,.75)", 0);
  },
  star_fort(ctx, x, y, u, c, lw) { // a star-shaped citadel with a clock tower
    shadow(ctx, x, y, u * 0.7, u * 0.15);
    const pts = [];
    for (let k = 0; k < 10; k++) {
      const a = (k * Math.PI) / 5 - Math.PI / 2, r = (k % 2 ? 0.42 : 0.7) * u;
      pts.push(x + Math.cos(a) * r, y - u * 0.15 + Math.sin(a) * r * 0.35);
    }
    shape(ctx, pts, c, lw);
    box(ctx, x - u * 0.12, y - u * 0.65, u * 0.24, u * 0.45, "#f1ece0", lw);
    disc(ctx, x, y - u * 0.52, u * 0.07, "#fff", lw);
    shape(ctx, [x - u * 0.15, y - u * 0.65, x, y - u * 0.85, x + u * 0.15, y - u * 0.65], "#4f7a6a", lw);
  },
  blockhouse_bastion(ctx, x, y, u, c, lw) {
    shadow(ctx, x, y, u * 0.45, u * 0.1);
    box(ctx, x - u * 0.3, y - u * 0.4, u * 0.6, u * 0.4, c, lw);
    box(ctx, x - u * 0.38, y - u * 0.7, u * 0.76, u * 0.3, shade(c, 1.1), lw);
    shape(ctx, [x - u * 0.42, y - u * 0.7, x, y - u * 0.95, x + u * 0.42, y - u * 0.7], shade(c, 0.6), lw);
    box(ctx, x - u * 0.05, y - u * 0.55, u * 0.1, u * 0.08, INK, 0);
  },
  lighthouse(ctx, x, y, u, c, lw) {
    shadow(ctx, x, y, u * 0.3, u * 0.08);
    shape(ctx, [x - u * 0.14, y, x - u * 0.08, y - u * 0.9, x + u * 0.08, y - u * 0.9, x + u * 0.14, y], "#f6f2ea", lw);
    for (const t of [0.25, 0.6]) shape(ctx, [x - u * (0.14 - t * 0.06), y - u * t * 0.9, x + u * (0.14 - t * 0.06), y - u * t * 0.9, x + u * (0.14 - (t + 0.15) * 0.06), y - u * (t + 0.15) * 0.9, x - u * (0.14 - (t + 0.15) * 0.06), y - u * (t + 0.15) * 0.9], c, 0);
    box(ctx, x - u * 0.09, y - u * 1.05, u * 0.18, u * 0.15, "rgba(255,230,140,.95)", lw);
    shape(ctx, [x - u * 0.11, y - u * 1.05, x, y - u * 1.17, x + u * 0.11, y - u * 1.05], c, lw);
  },
  water_tower(ctx, x, y, u, c, lw, lm) { // a water tower: a tank on legs, or (lm.pedestal) on one column (Red Deer)
    shadow(ctx, x, y, u * 0.35, u * 0.08);
    if (lm?.pedestal) shape(ctx, [x - u * 0.09, y, x - u * 0.05, y - u * 0.75, x + u * 0.05, y - u * 0.75, x + u * 0.09, y], shade(c, 0.85), lw);
    else for (const dx of [-0.2, -0.07, 0.07, 0.2]) line(ctx, [x + dx * u, y, x + dx * u * 0.6, y - u * 0.75], "#6f7378", lw * 1.6);
    disc(ctx, x, y - u * 0.95, u * 0.3, c, lw);
    ctx.beginPath(); ctx.arc(x - u * 0.08, y - u * 1.03, u * 0.12, 0, Math.PI * 2); ctx.fillStyle = "rgba(255,255,255,.35)"; ctx.fill();
  },
  giant_coin(ctx, x, y, u, c, lw, lm) { // Sudbury's Big Nickel; Quesnel's gold pan (no number)
    shadow(ctx, x, y, u * 0.4, u * 0.08);
    box(ctx, x - u * 0.06, y - u * 0.25, u * 0.12, u * 0.25, "#7a6a58", lw);
    ctx.beginPath(); ctx.ellipse(x, y - u * 0.75, u * 0.42, u * 0.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = c; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke();
    ctx.beginPath(); ctx.ellipse(x, y - u * 0.75, u * 0.32, u * 0.4, 0, 0, Math.PI * 2); ctx.strokeStyle = shade(c, 0.7); ctx.stroke();
    ctx.fillStyle = shade(c, 0.65); ctx.font = `bold ${u * 0.32}px Georgia, serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    if (lm?.text) ctx.fillText(lm.text, x, y - u * 0.74);
  },
  giant_statue(ctx, x, y, u, c, lw) { // a roadside giant on a plinth (Mac the Moose and kin): a stylised moose
    shadow(ctx, x, y, u * 0.5, u * 0.1);
    box(ctx, x - u * 0.4, y - u * 0.12, u * 0.8, u * 0.12, "#9a8f80", lw);
    shape(ctx, [x - u * 0.35, y - u * 0.12, x - u * 0.3, y - u * 0.55, x + u * 0.2, y - u * 0.6, x + u * 0.3, y - u * 0.12, x + u * 0.2, y - u * 0.12, x + u * 0.15, y - u * 0.35, x - u * 0.2, y - u * 0.35, x - u * 0.25, y - u * 0.12], c, lw);
    shape(ctx, [x + u * 0.15, y - u * 0.55, x + u * 0.45, y - u * 0.75, x + u * 0.52, y - u * 0.6, x + u * 0.3, y - u * 0.45], c, lw);
    line(ctx, [x + u * 0.35, y - u * 0.75, x + u * 0.25, y - u * 1.0, x + u * 0.42, y - u * 0.9, x + u * 0.45, y - u * 1.05, x + u * 0.55, y - u * 0.85], shade(c, 1.3), lw * 2);
  },
  flat_topped_mesa(ctx, x, y, u, c, lw) { // the Sleeping Giant across the water
    ctx.fillStyle = "rgba(70,140,200,.5)"; ctx.fillRect(x - u * 0.9, y - u * 0.06, u * 1.8, u * 0.12);
    shape(ctx, [x - u * 0.85, y, x - u * 0.6, y - u * 0.35, x - u * 0.3, y - u * 0.42, x - u * 0.05, y - u * 0.38, x + u * 0.15, y - u * 0.55, x + u * 0.35, y - u * 0.45, x + u * 0.6, y - u * 0.4, x + u * 0.85, y], c, lw);
  },
  mountain_peak(ctx, x, y, u, c, lw, lm) { // lm.noSnow: a dry, rounded hill (Kamloops' Mount Paul)
    if (lm?.noSnow) { shape(ctx, [x - u * 0.85, y, x - u * 0.4, y - u * 0.45, x - u * 0.05, y - u * 0.62, x + u * 0.35, y - u * 0.5, x + u * 0.85, y], c, lw); return; }
    shape(ctx, [x - u * 0.8, y, x - u * 0.1, y - u * 1.1, x + u * 0.25, y - u * 0.6, x + u * 0.45, y - u * 0.8, x + u * 0.85, y], c, lw);
    shape(ctx, [x - u * 0.28, y - u * 0.85, x - u * 0.1, y - u * 1.1, x + u * 0.08, y - u * 0.85, x - u * 0.02, y - u * 0.9, x - u * 0.12, y - u * 0.82], "#f6f6f2", 0);
  },
  glass_pyramids(ctx, x, y, u, c, lw) { // Muttart Conservatory
    for (const [dx, s] of [[-0.45, 0.7], [0.4, 0.75], [-0.05, 1], [0.15, 0.6]]) {
      shape(ctx, [x + dx * u - u * 0.3 * s, y, x + dx * u, y - u * 0.75 * s, x + dx * u + u * 0.3 * s, y], c, lw);
      shape(ctx, [x + dx * u, y, x + dx * u, y - u * 0.75 * s, x + dx * u + u * 0.3 * s, y], shade(c, 0.78), 0);
    }
  },
  glass_museum_tower(ctx, x, y, u, c, lw) { // Canadian Museum for Human Rights: stone roots, glass cloud, Tower of Hope
    shadow(ctx, x, y, u * 0.7, u * 0.12);
    shape(ctx, [x - u * 0.7, y, x - u * 0.5, y - u * 0.35, x + u * 0.5, y - u * 0.3, x + u * 0.7, y], "#b9a98e", lw);
    ctx.beginPath(); ctx.ellipse(x - u * 0.05, y - u * 0.45, u * 0.55, u * 0.22, -0.1, 0, Math.PI * 2);
    ctx.fillStyle = c; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke();
    box(ctx, x + u * 0.12, y - u * 1.25, u * 0.12, u * 0.8, shade(c, 1.1), lw);
  },
  cathedral_spires(ctx, x, y, u, c, lw) {
    shadow(ctx, x, y, u * 0.55, u * 0.1);
    block(ctx, x - u * 0.35, y, u * 0.7, u * 0.45, c, lw, u * 0.25);
    for (const dx of [-0.42, 0.28]) {
      box(ctx, x + dx * u, y - u * 0.85, u * 0.16, u * 0.85, c, lw);
      shape(ctx, [x + dx * u - u * 0.02, y - u * 0.85, x + dx * u + u * 0.08, y - u * 1.3, x + dx * u + u * 0.18, y - u * 0.85], "#4f7a6a", lw);
    }
    disc(ctx, x, y - u * 0.45, u * 0.08, "rgba(170,120,200,.9)", lw);
  },
  clock_tower_hall(ctx, x, y, u, c, lw, lm) { // lm.noClock: a tower without a clock face (Port Alberni's Wolf Tower)
    shadow(ctx, x, y, u * 0.55, u * 0.1);
    block(ctx, x - u * 0.45, y, u * 0.9, u * 0.35, c, lw, u * 0.15);
    windows(ctx, x - u * 0.42, y - u * 0.33, u * 0.85, u * 0.28, 5, 1);
    box(ctx, x - u * 0.1, y - u * 0.95, u * 0.2, u * 0.95, c, lw);
    if (!lm?.noClock) disc(ctx, x, y - u * 0.78, u * 0.065, "#f6f2e4", lw);
    shape(ctx, [x - u * 0.12, y - u * 0.95, x, y - u * 1.2, x + u * 0.12, y - u * 0.95], shade(c, 0.6), lw);
  },
  tepee(ctx, x, y, u, c, lw) { // Saamis Tepee: a steel frame
    shadow(ctx, x, y, u * 0.5, u * 0.1);
    for (let k = -3; k <= 3; k++) line(ctx, [x + k * u * 0.14, y, x - k * u * 0.05, y - u * 1.25], c, lw * 2);
    line(ctx, [x - u * 0.28, y - u * 0.45, x + u * 0.28, y - u * 0.45], shade(c, 0.8), lw * 1.5);
  },
  totem_pole(ctx, x, y, u, c, lw) {
    shadow(ctx, x, y, u * 0.25, u * 0.06);
    const cols = [c, "#2e5c8a", "#c0392b", "#1f1f1f", c];
    for (let k = 0; k < 5; k++) {
      box(ctx, x - u * 0.12, y - u * 0.25 * (k + 1), u * 0.24, u * 0.25, cols[k], lw);
      disc(ctx, x - u * 0.05, y - u * 0.25 * (k + 0.6), u * 0.03, "#fff", 0);
      disc(ctx, x + u * 0.05, y - u * 0.25 * (k + 0.6), u * 0.03, "#fff", 0);
    }
    shape(ctx, [x - u * 0.35, y - u * 1.05, x + u * 0.35, y - u * 1.05, x + u * 0.12, y - u * 1.15, x - u * 0.12, y - u * 1.15], "#2e5c8a", lw);
  },
  mine_headframe(ctx, x, y, u, c, lw) {
    shadow(ctx, x, y, u * 0.45, u * 0.1);
    block(ctx, x - u * 0.45, y, u * 0.35, u * 0.3, "#9a8f80", lw);
    line(ctx, [x - u * 0.05, y, x + u * 0.12, y - u * 1.0, x + u * 0.3, y, x - u * 0.05, y], c, lw * 2);
    line(ctx, [x + u * 0.02, y - u * 0.4, x + u * 0.22, y - u * 0.4, x + u * 0.05, y - u * 0.7, x + u * 0.18, y - u * 0.7], c, lw);
    disc(ctx, x + u * 0.12, y - u * 1.0, u * 0.1, shade(c, 0.8), lw);
  },
  smelter_stacks(ctx, x, y, u, c, lw) {
    shadow(ctx, x, y, u * 0.6, u * 0.1);
    block(ctx, x - u * 0.55, y, u * 0.8, u * 0.35, "#8a8178", lw, u * 0.1);
    for (const [dx, h] of [[0.15, 1.3], [0.38, 0.95]]) {
      shape(ctx, [x + dx * u - u * 0.07, y, x + dx * u - u * 0.045, y - u * h, x + dx * u + u * 0.045, y - u * h, x + dx * u + u * 0.07, y], c, lw);
      box(ctx, x + dx * u - u * 0.05, y - u * h * 0.9, u * 0.1, u * 0.05, "#c0392b", 0);
    }
  },
  grain_elevator(ctx, x, y, u, c, lw) {
    shadow(ctx, x, y, u * 0.45, u * 0.1);
    block(ctx, x - u * 0.25, y, u * 0.45, u * 0.95, c, lw, u * 0.25);
    box(ctx, x - u * 0.05, y - u * 1.3, u * 0.12, u * 0.15, c, lw);
    ctx.fillStyle = "#fff"; ctx.font = `bold ${u * 0.1}px sans-serif`; ctx.textAlign = "center"; ctx.fillText("GRAIN", x - u * 0.02, y - u * 0.55);
  },
  sternwheeler(ctx, x, y, u, c, lw) { // SS Klondike, SS Sicamous
    ctx.fillStyle = "rgba(70,140,200,.55)"; ctx.fillRect(x - u * 0.8, y - u * 0.05, u * 1.6, u * 0.1);
    shape(ctx, [x - u * 0.7, y - u * 0.05, x + u * 0.55, y - u * 0.05, x + u * 0.7, y - u * 0.25, x - u * 0.7, y - u * 0.25], "#f4efe2", lw);
    box(ctx, x - u * 0.55, y - u * 0.45, u * 0.95, u * 0.2, "#f4efe2", lw);
    box(ctx, x - u * 0.3, y - u * 0.6, u * 0.45, u * 0.15, "#f4efe2", lw);
    box(ctx, x + u * 0.05, y - u * 0.9, u * 0.07, u * 0.3, INK, 0);
    box(ctx, x - u * 0.85, y - u * 0.35, u * 0.15, u * 0.3, c, lw);
  },
  haul_truck(ctx, x, y, u, c, lw) { // a giant oil-sands haul truck
    shadow(ctx, x, y, u * 0.6, u * 0.1);
    shape(ctx, [x - u * 0.6, y - u * 0.25, x + u * 0.25, y - u * 0.25, x + u * 0.35, y - u * 0.65, x - u * 0.65, y - u * 0.6], c, lw);
    box(ctx, x + u * 0.25, y - u * 0.55, u * 0.3, u * 0.3, shade(c, 0.9), lw);
    for (const dx of [-0.4, 0.35]) disc(ctx, x + dx * u, y - u * 0.15, u * 0.17, "#2a2a2a", lw);
  },
  fjord_cliffs(ctx, x, y, u, c, lw) {
    ctx.fillStyle = "rgba(60,120,180,.65)"; ctx.fillRect(x - u * 0.25, y - u * 0.1, u * 0.5, u * 0.15);
    shape(ctx, [x - u * 0.85, y, x - u * 0.75, y - u * 0.8, x - u * 0.3, y - u * 0.75, x - u * 0.25, y], c, lw);
    shape(ctx, [x + u * 0.25, y, x + u * 0.3, y - u * 0.7, x + u * 0.8, y - u * 0.85, x + u * 0.85, y], shade(c, 0.85), lw);
  },
  igloo_church(ctx, x, y, u, c, lw) { // St. Jude's, Iqaluit
    shadow(ctx, x, y, u * 0.55, u * 0.1);
    ctx.beginPath(); ctx.ellipse(x, y, u * 0.5, u * 0.55, 0, Math.PI, 0); ctx.closePath();
    ctx.fillStyle = c; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke();
    for (const r of [0.2, 0.38]) line(ctx, [x - u * 0.48 * Math.sqrt(1 - r * r), y - u * 0.55 * r, x + u * 0.48 * Math.sqrt(1 - r * r), y - u * 0.55 * r], "rgba(120,140,160,.7)", lw * 0.7);
    line(ctx, [x, y - u * 0.55, x, y - u * 0.85], INK, lw * 1.4);
    line(ctx, [x - u * 0.07, y - u * 0.76, x + u * 0.07, y - u * 0.76], INK, lw * 1.4);
  },
  wind_turbines(ctx, x, y, u, c, lw) {
    for (const [dx, s] of [[-0.35, 0.8], [0.25, 1]]) {
      line(ctx, [x + dx * u, y, x + dx * u, y - u * 0.9 * s], c, lw * 1.6);
      for (let k = 0; k < 3; k++) { const a = -Math.PI / 2 + (k * Math.PI * 2) / 3 + 0.3; line(ctx, [x + dx * u, y - u * 0.9 * s, x + dx * u + Math.cos(a) * u * 0.35 * s, y - u * 0.9 * s + Math.sin(a) * u * 0.35 * s], c, lw * 1.2); }
    }
  },
  fishing_boat(ctx, x, y, u, c, lw) {
    ctx.fillStyle = "rgba(70,140,200,.55)"; ctx.fillRect(x - u * 0.7, y - u * 0.05, u * 1.4, u * 0.1);
    shape(ctx, [x - u * 0.55, y - u * 0.3, x + u * 0.6, y - u * 0.3, x + u * 0.4, y, x - u * 0.45, y], c, lw);
    box(ctx, x - u * 0.15, y - u * 0.6, u * 0.35, u * 0.3, "#f4efe2", lw);
    line(ctx, [x + u * 0.35, y - u * 0.3, x + u * 0.35, y - u * 0.95, x - u * 0.5, y - u * 0.3], INK, lw);
  },
  covered_bridge(ctx, x, y, u, c, lw) {
    ctx.fillStyle = "rgba(70,140,200,.55)"; ctx.fillRect(x - u * 0.8, y - u * 0.05, u * 1.6, u * 0.1);
    box(ctx, x - u * 0.7, y - u * 0.45, u * 1.4, u * 0.35, c, lw);
    shape(ctx, [x - u * 0.75, y - u * 0.45, x, y - u * 0.65, x + u * 0.75, y - u * 0.45], shade(c, 0.65), lw);
    for (let k = 0; k < 5; k++) box(ctx, x - u * 0.55 + k * u * 0.25, y - u * 0.36, u * 0.12, u * 0.08, INK, 0);
  },
  rock_formation(ctx, x, y, u, c, lw) { // flowerpot rocks, a big glacial erratic
    shadow(ctx, x, y, u * 0.6, u * 0.12);
    shape(ctx, [x - u * 0.55, y, x - u * 0.6, y - u * 0.35, x - u * 0.3, y - u * 0.65, x + u * 0.25, y - u * 0.7, x + u * 0.55, y - u * 0.4, x + u * 0.6, y], c, lw);
    shape(ctx, [x + u * 0.05, y, x + u * 0.25, y - u * 0.7, x + u * 0.55, y - u * 0.4, x + u * 0.6, y], shade(c, 0.78), 0);
    line(ctx, [x - u * 0.2, y - u * 0.5, x - u * 0.05, y - u * 0.15], shade(c, 0.6), lw);
  },
  university_tower(ctx, x, y, u, c, lw) {
    shadow(ctx, x, y, u * 0.55, u * 0.1);
    block(ctx, x - u * 0.5, y, u * 1.0, u * 0.35, c, lw, u * 0.15);
    box(ctx, x - u * 0.11, y - u * 0.9, u * 0.22, u * 0.9, c, lw);
    for (let k = 0; k < 4; k++) box(ctx, x - u * 0.13 + k * u * 0.08, y - u * 0.98, u * 0.05, u * 0.08, c, lw * 0.6);
    windows(ctx, x - u * 0.08, y - u * 0.85, u * 0.16, u * 0.5, 1, 3);
  },
  observatory_dome(ctx, x, y, u, c, lw) {
    shadow(ctx, x, y, u * 0.45, u * 0.1);
    box(ctx, x - u * 0.35, y - u * 0.35, u * 0.7, u * 0.35, "#e9e3d4", lw);
    ctx.beginPath(); ctx.ellipse(x, y - u * 0.35, u * 0.35, u * 0.35, 0, Math.PI, 0); ctx.closePath();
    ctx.fillStyle = c; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke();
    box(ctx, x - u * 0.05, y - u * 0.7, u * 0.1, u * 0.35, INK, 0);
  },
  ferris_wheel(ctx, x, y, u, c, lw) {
    line(ctx, [x - u * 0.3, y, x, y - u * 0.6, x + u * 0.3, y], INK, lw * 1.4);
    ctx.beginPath(); ctx.arc(x, y - u * 0.6, u * 0.5, 0, Math.PI * 2); ctx.strokeStyle = c; ctx.lineWidth = lw * 2; ctx.stroke();
    for (let k = 0; k < 8; k++) { const a = (k * Math.PI) / 4; line(ctx, [x, y - u * 0.6, x + Math.cos(a) * u * 0.5, y - u * 0.6 + Math.sin(a) * u * 0.5], c, lw * 0.7); disc(ctx, x + Math.cos(a) * u * 0.5, y - u * 0.6 + Math.sin(a) * u * 0.5, u * 0.05, "#e84a3a", 0); }
  },
  statue_sculpture(ctx, x, y, u, c, lw) { // an abstract sculpture on a plinth (Spirit Catcher and the like)
    shadow(ctx, x, y, u * 0.4, u * 0.08);
    box(ctx, x - u * 0.2, y - u * 0.15, u * 0.4, u * 0.15, "#9a8f80", lw);
    line(ctx, [x, y - u * 0.15, x - u * 0.05, y - u * 0.7], c, lw * 2.5);
    for (let k = 0; k < 7; k++) { const a = -Math.PI + (k * Math.PI) / 6; line(ctx, [x - u * 0.05, y - u * 0.7, x - u * 0.05 + Math.cos(a) * u * 0.45, y - u * 0.7 + Math.sin(a) * u * 0.35], c, lw * 1.4); }
  },
  ship_lock_canal(ctx, x, y, u, c, lw) {
    box(ctx, x - u * 0.8, y - u * 0.25, u * 1.6, u * 0.25, "#4f8fc8", lw);
    for (const dx of [-0.3, 0.3]) box(ctx, x + dx * u - u * 0.04, y - u * 0.45, u * 0.08, u * 0.45, c, lw);
    shape(ctx, [x - u * 0.2, y - u * 0.3, x + u * 0.15, y - u * 0.3, x + u * 0.22, y - u * 0.45, x - u * 0.25, y - u * 0.45], "#8c2f2a", lw);
  },
  dam(ctx, x, y, u, c, lw) {
    ctx.fillStyle = "rgba(70,140,200,.6)"; ctx.fillRect(x - u * 0.8, y - u * 0.75, u * 1.6, u * 0.15);
    ctx.beginPath(); ctx.moveTo(x - u * 0.75, y - u * 0.6); ctx.quadraticCurveTo(x, y - u * 0.45, x + u * 0.75, y - u * 0.6);
    ctx.lineTo(x + u * 0.65, y); ctx.lineTo(x - u * 0.65, y); ctx.closePath();
    ctx.fillStyle = c; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke();
    for (let k = -2; k <= 2; k++) line(ctx, [x + k * u * 0.22, y - u * 0.5, x + k * u * 0.2, y], shade(c, 0.75), lw);
  },
  giant_fish(ctx, x, y, u, c, lw) { // Husky the Muskie, Restigouche Sam: a leaping fish on a post
    shadow(ctx, x, y, u * 0.4, u * 0.08);
    box(ctx, x - u * 0.05, y - u * 0.45, u * 0.1, u * 0.45, "#7a6a58", lw);
    ctx.save(); ctx.translate(x, y - u * 0.75); ctx.rotate(-0.5);
    ctx.beginPath(); ctx.ellipse(0, 0, u * 0.55, u * 0.17, 0, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke();
    shape(ctx, [-u * 0.5, 0, -u * 0.8, -u * 0.22, -u * 0.78, u * 0.22], shade(c, 0.85), lw);
    ctx.beginPath(); ctx.ellipse(0, u * 0.05, u * 0.4, u * 0.07, 0, 0, Math.PI * 2); ctx.fillStyle = shade(c, 1.25); ctx.fill();
    disc(ctx, u * 0.38, -u * 0.04, u * 0.035, "#111", 0);
    ctx.restore();
  },
  giant_animal(ctx, x, y, u, c, lw) { // a big statue of a cow, bull, bear or wolf on a plinth
    shadow(ctx, x, y, u * 0.5, u * 0.1);
    box(ctx, x - u * 0.45, y - u * 0.12, u * 0.9, u * 0.12, "#9a8f80", lw);
    shape(ctx, [x - u * 0.4, y - u * 0.12, x - u * 0.38, y - u * 0.55, x + u * 0.25, y - u * 0.58, x + u * 0.32, y - u * 0.12, x + u * 0.2, y - u * 0.12, x + u * 0.18, y - u * 0.32, x - u * 0.25, y - u * 0.32, x - u * 0.28, y - u * 0.12], c, lw);
    shape(ctx, [x + u * 0.2, y - u * 0.55, x + u * 0.5, y - u * 0.6, x + u * 0.52, y - u * 0.42, x + u * 0.3, y - u * 0.38], c, lw);
  },
  giant_fiddle(ctx, x, y, u, c, lw) { // the Big Fiddle, Sydney
    shadow(ctx, x, y, u * 0.4, u * 0.08);
    for (const [dy, r] of [[0.35, 0.3], [0.8, 0.22]]) { ctx.beginPath(); ctx.ellipse(x, y - u * dy, r * u, r * u * 0.9, 0, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke(); }
    box(ctx, x - u * 0.04, y - u * 1.45, u * 0.08, u * 0.5, "#2a1a10", lw);
    shape(ctx, [x - u * 0.07, y - u * 1.45, x + u * 0.07, y - u * 1.45, x + u * 0.05, y - u * 1.6, x - u * 0.05, y - u * 1.6], "#2a1a10", lw);
    line(ctx, [x - u * 0.1, y - u * 0.55, x - u * 0.03, y - u * 0.62], INK, lw); line(ctx, [x + u * 0.1, y - u * 0.55, x + u * 0.03, y - u * 0.62], INK, lw);
  },
  giant_figure(ctx, x, y, u, c, lw) { // Mr. PG and other giant mascots: a figure built from simple shapes
    shadow(ctx, x, y, u * 0.35, u * 0.08);
    box(ctx, x - u * 0.12, y - u * 0.45, u * 0.09, u * 0.45, shade(c, 0.8), lw); box(ctx, x + u * 0.03, y - u * 0.45, u * 0.09, u * 0.45, shade(c, 0.8), lw);
    box(ctx, x - u * 0.18, y - u * 0.95, u * 0.36, u * 0.5, c, lw);
    disc(ctx, x, y - u * 1.1, u * 0.15, shade(c, 1.2), lw);
    line(ctx, [x - u * 0.18, y - u * 0.9, x - u * 0.35, y - u * 0.6], c, lw * 3); line(ctx, [x + u * 0.18, y - u * 0.9, x + u * 0.35, y - u * 1.15], c, lw * 3);
  },
  figure_statue(ctx, x, y, u, c, lw) { // a bronze figure on a stone plinth
    shadow(ctx, x, y, u * 0.35, u * 0.08);
    block(ctx, x - u * 0.2, y, u * 0.4, u * 0.35, "#a9a194", lw);
    shape(ctx, [x - u * 0.08, y - u * 0.35, x - u * 0.1, y - u * 0.75, x - u * 0.13, y - u * 0.78, x + u * 0.13, y - u * 0.78, x + u * 0.1, y - u * 0.75, x + u * 0.08, y - u * 0.35], c, lw);
    disc(ctx, x, y - u * 0.86, u * 0.08, c, lw);
    line(ctx, [x + u * 0.11, y - u * 0.74, x + u * 0.24, y - u * 0.95], c, lw * 2.4);
  },
  obelisk(ctx, x, y, u, c, lw) {
    shadow(ctx, x, y, u * 0.3, u * 0.07);
    box(ctx, x - u * 0.2, y - u * 0.12, u * 0.4, u * 0.12, shade(c, 0.85), lw);
    shape(ctx, [x - u * 0.12, y - u * 0.12, x - u * 0.07, y - u * 1.1, x, y - u * 1.22, x + u * 0.07, y - u * 1.1, x + u * 0.12, y - u * 0.12], c, lw);
    shape(ctx, [x, y - u * 0.12, x, y - u * 1.22, x + u * 0.07, y - u * 1.1, x + u * 0.12, y - u * 0.12], shade(c, 0.78), 0);
  },
  cross(ctx, x, y, u, c, lw) { // an illuminated hilltop cross
    shape(ctx, [x - u * 0.6, y, x - u * 0.2, y - u * 0.3, x + u * 0.25, y - u * 0.32, x + u * 0.6, y], "#7c8a5a", lw);
    box(ctx, x - u * 0.04, y - u * 1.2, u * 0.08, u * 0.9, c, lw);
    box(ctx, x - u * 0.22, y - u * 1.0, u * 0.44, u * 0.08, c, lw);
  },
  signpost(ctx, x, y, u, c, lw) { // the Alaska Highway Mile 0 post: a white post with a sign
    shadow(ctx, x, y, u * 0.3, u * 0.07);
    box(ctx, x - u * 0.06, y - u * 0.95, u * 0.12, u * 0.95, "#f4f1ea", lw);
    box(ctx, x - u * 0.3, y - u * 0.95, u * 0.6, u * 0.28, c, lw);
    ctx.fillStyle = "#fff"; ctx.font = `bold ${u * 0.13}px sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("MILE 0", x, y - u * 0.81);
  },
  sea_serpent(ctx, x, y, u, c, lw) { // Ogopogo, a mosasaur: humps out of the water
    ctx.fillStyle = "rgba(70,140,200,.55)"; ctx.fillRect(x - u * 0.8, y - u * 0.05, u * 1.6, u * 0.1);
    for (const [dx, r] of [[-0.45, 0.17], [-0.05, 0.2], [0.32, 0.15]]) {
      ctx.beginPath(); ctx.ellipse(x + dx * u, y, r * u, r * u * 1.3, 0, Math.PI, 0); ctx.closePath();
      ctx.fillStyle = c; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(x + u * 0.5, y); ctx.quadraticCurveTo(x + u * 0.55, y - u * 0.55, x + u * 0.75, y - u * 0.55);
    ctx.strokeStyle = c; ctx.lineWidth = u * 0.11; ctx.stroke();
    disc(ctx, x + u * 0.77, y - u * 0.56, u * 0.08, c, lw); disc(ctx, x + u * 0.8, y - u * 0.58, u * 0.02, "#111", 0);
  },
  giant_can(ctx, x, y, u, c, lw) {
    shadow(ctx, x, y, u * 0.35, u * 0.08);
    box(ctx, x - u * 0.22, y - u * 0.95, u * 0.44, u * 0.95, c, lw);
    ctx.beginPath(); ctx.ellipse(x, y - u * 0.95, u * 0.22, u * 0.07, 0, 0, Math.PI * 2); ctx.fillStyle = "#cfd3d6"; ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x - u * 0.22, y - u * 0.4); ctx.bezierCurveTo(x - u * 0.05, y - u * 0.6, x + u * 0.05, y - u * 0.3, x + u * 0.22, y - u * 0.5);
    ctx.strokeStyle = "#fff"; ctx.lineWidth = u * 0.05; ctx.stroke();
  },
  windmill(ctx, x, y, u, c, lw) { // a Dutch-style windmill (Steinbach's Mennonite Heritage Village)
    shadow(ctx, x, y, u * 0.4, u * 0.08);
    shape(ctx, [x - u * 0.3, y, x - u * 0.18, y - u * 0.75, x + u * 0.18, y - u * 0.75, x + u * 0.3, y], c, lw);
    shape(ctx, [x - u * 0.22, y - u * 0.75, x, y - u * 0.98, x + u * 0.22, y - u * 0.75], shade(c, 0.6), lw);
    for (let k = 0; k < 4; k++) { const a = 0.4 + (k * Math.PI) / 2; const ex = x + Math.cos(a) * u * 0.7, ey = y - u * 0.8 + Math.sin(a) * u * 0.7;
      line(ctx, [x, y - u * 0.8, ex, ey], INK, lw * 1.5);
      ctx.save(); ctx.translate((x + ex) / 2, (y - u * 0.8 + ey) / 2); ctx.rotate(a); ctx.fillStyle = "rgba(240,235,220,.9)"; ctx.fillRect(-u * 0.25, 0, u * 0.5, u * 0.1); ctx.restore(); }
    disc(ctx, x, y - u * 0.8, u * 0.05, INK, 0);
  },
  mansion(ctx, x, y, u, c, lw) { // a Victorian or Regency mansion (Dundurn Castle, Parkwood): low roofs, a square tower
    shadow(ctx, x, y, u * 0.6, u * 0.12);
    block(ctx, x - u * 0.55, y, u * 1.0, u * 0.45, c, lw, u * 0.12, "#6a5a4a");
    windows(ctx, x - u * 0.5, y - u * 0.42, u * 0.9, u * 0.36, 6, 2);
    box(ctx, x - u * 0.15, y - u * 0.78, u * 0.3, u * 0.78, shade(c, 1.05), lw);
    for (let k = 0; k < 4; k++) box(ctx, x - u * 0.15 + k * u * 0.085, y - u * 0.85, u * 0.05, u * 0.07, shade(c, 1.05), lw * 0.6);
    box(ctx, x - u * 0.06, y - u * 0.25, u * 0.12, u * 0.25, "#4a3a2a", 0);
  },
  lookout_tower(ctx, x, y, u, c, lw) { // a fire lookout: a lattice tower with a cabin on top
    shadow(ctx, x, y, u * 0.3, u * 0.07);
    line(ctx, [x - u * 0.22, y, x - u * 0.1, y - u * 1.0], c, lw * 1.6); line(ctx, [x + u * 0.22, y, x + u * 0.1, y - u * 1.0], c, lw * 1.6);
    for (let k = 1; k < 5; k++) { const t = k / 5, w = 0.22 - 0.12 * t; line(ctx, [x - w * u, y - t * u, x + (0.22 - 0.12 * (t + 0.2)) * u, y - (t + 0.2) * u], c, lw * 0.8); }
    box(ctx, x - u * 0.16, y - u * 1.2, u * 0.32, u * 0.2, "#c9a46a", lw);
    shape(ctx, [x - u * 0.2, y - u * 1.2, x, y - u * 1.32, x + u * 0.2, y - u * 1.2], "#6a4a2a", lw);
  },
  swan(ctx, x, y, u, c, lw) { // a swan sculpture on a plinth (Grande Prairie's trumpeter swan)
    shadow(ctx, x, y, u * 0.4, u * 0.08);
    box(ctx, x - u * 0.3, y - u * 0.12, u * 0.6, u * 0.12, "#9a8f80", lw);
    ctx.beginPath(); ctx.ellipse(x - u * 0.05, y - u * 0.3, u * 0.32, u * 0.17, 0, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + u * 0.2, y - u * 0.35); ctx.quadraticCurveTo(x + u * 0.38, y - u * 0.6, x + u * 0.2, y - u * 0.82);
    ctx.strokeStyle = c; ctx.lineWidth = u * 0.08; ctx.stroke();
    shape(ctx, [x + u * 0.2, y - u * 0.86, x + u * 0.32, y - u * 0.8, x + u * 0.2, y - u * 0.78], "#222", 0);
  },
  barn(ctx, x, y, u, c, lw) { // a big gambrel-roofed barn
    shadow(ctx, x, y, u * 0.6, u * 0.12);
    box(ctx, x - u * 0.5, y - u * 0.45, u * 1.0, u * 0.45, c, lw);
    shape(ctx, [x - u * 0.55, y - u * 0.45, x - u * 0.4, y - u * 0.75, x, y - u * 0.9, x + u * 0.4, y - u * 0.75, x + u * 0.55, y - u * 0.45], shade(c, 0.6), lw);
    box(ctx, x - u * 0.15, y - u * 0.35, u * 0.3, u * 0.35, "#f2ede0", lw);
    line(ctx, [x - u * 0.15, y - u * 0.35, x + u * 0.15, y, x + u * 0.15, y - u * 0.35, x - u * 0.15, y], "#8a2a20", lw);
  },
};
