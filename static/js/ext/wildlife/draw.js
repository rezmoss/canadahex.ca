// Wildlife drawings: small side-view animals (walking), birds (flying), and whales, seals and fish at the water's
// surface. Each draws at the origin in css-px units times k (km per css px times the zoom factor), facing +x, with
// p (0..1) its progress through its appearance and t the clock in seconds for gaits and wingbeats.
const TAU = Math.PI * 2;

// --- land animals -------------------------------------------------------------------------------------------------
// A quadruped from a few numbers: body length L and depth D, leg length G, neck/head placement, colours and extras.
const QUAD = {
  moose: { L: 15, D: 6.5, G: 9, neck: 0.6, head: [5.5, 2.6], drop: 3, color: "#3e2c1e", legs: "#2a1e14", hump: 2.2, antler: "palm", bell: true, tail: 1 },
  deer: { L: 11, D: 4.5, G: 7, neck: 1, head: [3.6, 1.8], color: "#a8784c", legs: "#8a6038", belly: "#efe4d2", antler: "branch", tail: 2, flag: true },
  elk: { L: 14, D: 6, G: 8, neck: 1, head: [4.4, 2.1], color: "#b48c5c", neckColor: "#5c3f28", legs: "#4a3220", rump: "#e8d8b8", antler: "elk", tail: 1 },
  caribou: { L: 13, D: 5.5, G: 7.5, neck: 0.8, head: [4.2, 2], color: "#7d6c58", neckColor: "#ece6d8", legs: "#5a4c3c", antler: "caribou", tail: 1.4 },
  bison: { L: 15, D: 7.5, G: 5.5, neck: 0.1, head: [4, 3.4], drop: 4, color: "#3a2a1c", front: "#2a1c12", legs: "#241810", hump: 4.2, horns: "bison", beard: true, tail: 2 },
  bear: { L: 13, D: 6.5, G: 5, neck: 0.35, head: [4.2, 3.2], drop: 1.2, color: "#1c1a18", legs: "#151312", ears: true, tail: 0.6, gait: 0.6 },
  canid: { L: 11, D: 4.2, G: 5.5, neck: 0.7, head: [4.2, 2], drop: 0.5, color: "#8a877e", belly: "#cfcac0", legs: "#6e6b64", ears: true, tail: 5, gait: 1.5 },
  fox: { L: 8.5, D: 3.2, G: 3.6, neck: 0.6, head: [3.3, 1.7], color: "#c8602a", belly: "#f2e6d6", legs: "#2a1a12", ears: true, tail: 5.5, tailTip: "#ffffff", gait: 1.6 },
  beaver: { L: 8, D: 3.6, G: 1.6, neck: 0.1, head: [2.6, 2.2], drop: 1.2, color: "#6b4a30", legs: "#4a3220", flatTail: true, gait: 0.7 },
  goat: { L: 10, D: 5.6, G: 4, neck: 0.8, head: [3.2, 1.9], color: "#f3f0e6", legs: "#e6e1d2", horns: "goat", beard: true, tail: 0.6, outline: true },
  sheep: { L: 10.5, D: 4.8, G: 5.5, neck: 0.8, head: [3.2, 2], color: "#8a6a4a", rump: "#efe6d2", legs: "#6a5038", horns: "curl", tail: 0.6 },
  muskox: { L: 12, D: 6.5, G: 3.6, neck: 0.1, head: [3.6, 3], drop: 2.5, color: "#33261c", legs: "#d8cdb8", horns: "muskox", skirt: true, hump: 1.6 },
  lynx: { L: 10, D: 4.2, G: 5.5, neck: 0.6, head: [3.2, 2.4], color: "#a89878", belly: "#e2d8c4", legs: "#8a7c62", ears: "tuft", tail: 1.2, spots: true, gait: 0.9 },
  raccoon: { L: 8, D: 3.6, G: 2.6, neck: 0.3, head: [3, 2.2], drop: 0.4, color: "#87837c", legs: "#3a3836", mask: true, ears: true, tail: 4, rings: true, gait: 1.1 },
};
const BEAR_COLORS = { black_bear: ["#1c1a18", "#151312"], grizzly: ["#7a5636", "#5c3e24"], polar_bear: ["#f1ede2", "#e2dccd"] };
const CANID_COLORS = { wolf: ["#8a877e", "#cfcac0"], coyote: ["#b0946a", "#e6d8bc"] };
const FOX_COLORS = { red_fox: ["#c8602a", "#f2e6d6", "#2a1a12"], arctic_fox: ["#f4f4f0", "#ffffff", "#dcdcd4"] };

export function quadFor(sp, month = 0) {
  const base = QUAD[sp.motif];
  if (!base) return null;
  const q = { ...base };
  if (sp.motif === "bear") { [q.color, q.legs] = BEAR_COLORS[sp.key] || BEAR_COLORS.black_bear; q.hump = sp.key === "grizzly" ? 2 : 0; q.outline = sp.key === "polar_bear"; if (sp.key === "polar_bear") { q.L = 14; q.neck = 0.5; q.drop = 1.6; q.head = [4.4, 2.6]; } }
  if (sp.motif === "canid") { [q.color, q.belly] = CANID_COLORS[sp.key] || CANID_COLORS.wolf; if (sp.key === "coyote") { q.L = 9.5; q.D = 3.6; q.G = 4.8; } }
  if (sp.motif === "fox") {
    [q.color, q.belly, q.legs] = FOX_COLORS[sp.key] || FOX_COLORS.red_fox;
    // the arctic fox's summer coat (June to September) is brown above, pale below
    if (sp.key === "arctic_fox" && month >= 5 && month <= 8) { q.color = "#7a6450"; q.belly = "#d8cbb4"; q.legs = "#5e4c3c"; q.tailTip = "#b8a890"; }
    q.outline = sp.key === "arctic_fox" && !(month >= 5 && month <= 8);
  }
  if (sp.motif === "deer" && sp.key === "mule_deer") { q.color = "#8f7a62"; q.flag = false; q.bigEars = true; }
  return q;
}

// Walk cycle: four legs swinging in pairs; ph is the gait phase in radians.
export function drawQuad(ctx, q, k, ph, antler) {
  const L = q.L * k, D = q.D * k, G = q.G * k;
  const top = -G - D; // body top (y), feet at 0
  const ol = q.outline ? "rgba(40,40,40,.55)" : null;
  const legW = Math.max(0.8, L * 0.1);
  const leg = (x, swing, color) => {
    const a = Math.sin(ph + swing) * 0.38;
    ctx.strokeStyle = color; ctx.lineWidth = legW; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(x, -G - D * 0.15);
    const kx = x + Math.sin(a) * G * 0.5, ky = -G * 0.5;
    ctx.lineTo(kx, ky); ctx.lineTo(kx + Math.sin(a * 1.4) * G * 0.45, 0); ctx.stroke();
  };
  // far legs (darker), body, near legs
  const far = shade(q.legs, -18);
  leg(L * 0.32, Math.PI, far); leg(-L * 0.32, 0, far);
  if (q.tail && !q.flatTail) { // tail
    ctx.strokeStyle = q.color; ctx.lineWidth = Math.max(0.8, (q.tail > 3 ? 1.3 : 0.7) * k * (q.tail > 3 ? 1.4 : 1));
    ctx.beginPath(); ctx.moveTo(-L * 0.48, top + D * 0.25);
    ctx.quadraticCurveTo(-L * 0.48 - q.tail * k * 0.7, top + D * 0.3, -L * 0.48 - q.tail * k * 0.9, top + D * (q.tail > 3 ? 0.95 : 0.6));
    ctx.stroke();
    if (q.tailTip) { ctx.fillStyle = q.tailTip; ctx.beginPath(); ctx.arc(-L * 0.48 - q.tail * k * 0.9, top + D * 0.95, 0.9 * k, 0, TAU); ctx.fill(); }
    if (q.rings) { ctx.strokeStyle = "#2c2a28"; ctx.lineWidth = 0.6 * k; for (let j = 1; j < 4; j++) { const f = j / 4; const tx = -L * 0.48 - q.tail * k * 0.9 * f, ty = top + D * (0.3 + 0.6 * f); ctx.beginPath(); ctx.moveTo(tx - 0.7 * k, ty - 0.6 * k); ctx.lineTo(tx + 0.7 * k, ty + 0.6 * k); ctx.stroke(); } }
    if (q.flag) { ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.ellipse(-L * 0.5, top + D * 0.2, 0.7 * k, 1.1 * k, 0.4, 0, TAU); ctx.fill(); }
  }
  if (q.flatTail) { ctx.fillStyle = "#3a2a1c"; ctx.beginPath(); ctx.ellipse(-L * 0.62, -G - D * 0.2, L * 0.2, D * 0.16, -0.15, 0, TAU); ctx.fill(); }
  // body
  ctx.fillStyle = q.color;
  ctx.beginPath();
  ctx.ellipse(0, top + D * 0.5, L * 0.5, D * 0.5, 0, 0, TAU);
  ctx.fill();
  if (ol) { ctx.strokeStyle = ol; ctx.lineWidth = 0.5 * k; ctx.stroke(); }
  if (q.hump) { ctx.fillStyle = q.front || q.color; ctx.beginPath(); ctx.ellipse(L * 0.22, top + D * 0.35, L * 0.26, D * 0.5 + q.hump * k * 0.5, -0.1, Math.PI, TAU); ctx.fill(); ctx.beginPath(); ctx.ellipse(L * 0.22, top + D * 0.5, L * 0.28, D * 0.5, 0, 0, TAU); ctx.fill(); }
  if (q.belly) { ctx.fillStyle = q.belly; ctx.beginPath(); ctx.ellipse(0, top + D * 0.82, L * 0.34, D * 0.16, 0, 0, TAU); ctx.fill(); }
  if (q.rump) { ctx.fillStyle = q.rump; ctx.beginPath(); ctx.ellipse(-L * 0.42, top + D * 0.45, L * 0.1, D * 0.34, 0, 0, TAU); ctx.fill(); }
  if (q.spots) { ctx.fillStyle = "rgba(60,50,40,.35)"; for (let j = 0; j < 5; j++) { ctx.beginPath(); ctx.arc(-L * 0.3 + j * L * 0.14, top + D * (0.35 + (j % 2) * 0.2), 0.5 * k, 0, TAU); ctx.fill(); } }
  if (q.skirt) { ctx.fillStyle = shade(q.color, -8); ctx.beginPath(); ctx.moveTo(-L * 0.5, top + D * 0.5); for (let j = 0; j <= 8; j++) ctx.lineTo(-L * 0.5 + (j * L) / 8, -G * 0.35 + (j % 2) * k); ctx.lineTo(L * 0.5, top + D * 0.5); ctx.fill(); }
  // neck and head
  const nx = L * 0.42, ny = top + D * 0.3;
  const [hw, hh] = q.head;
  const hx = nx + q.neck * k * 2 + hw * k * 0.35, hy = top - q.neck * k * 3 + (q.drop || 0) * k;
  ctx.strokeStyle = q.neckColor || q.front || q.color; ctx.lineWidth = Math.max(1, D * 0.55); ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(nx - L * 0.05, ny + D * 0.15); ctx.lineTo(hx - hw * k * 0.3, hy + hh * k * 0.2); ctx.stroke();
  ctx.fillStyle = q.neckColor || q.front || q.color;
  ctx.beginPath(); ctx.ellipse(hx, hy, hw * k * 0.55, hh * k * 0.5, 0.25, 0, TAU); ctx.fill();
  if (ol) { ctx.strokeStyle = ol; ctx.lineWidth = 0.5 * k; ctx.stroke(); }
  if (q.mask) { ctx.fillStyle = "#1e1c1a"; ctx.beginPath(); ctx.ellipse(hx + hw * k * 0.12, hy - hh * k * 0.05, hw * k * 0.3, hh * k * 0.16, 0.2, 0, TAU); ctx.fill(); }
  ctx.fillStyle = "#111"; ctx.beginPath(); ctx.arc(hx + hw * k * 0.22, hy - hh * k * 0.12, Math.max(0.35, 0.45 * k), 0, TAU); ctx.fill(); // eye
  if (q.ears) {
    ctx.fillStyle = q.neckColor || q.color;
    const ex = hx - hw * k * 0.15, ey = hy - hh * k * 0.45;
    ctx.beginPath(); ctx.moveTo(ex - 0.8 * k, ey + 0.4 * k); ctx.lineTo(ex, ey - (q.ears === "tuft" ? 2.6 : 1.6) * k); ctx.lineTo(ex + 0.8 * k, ey + 0.4 * k); ctx.fill();
  }
  if (q.bigEars) { ctx.fillStyle = q.color; ctx.beginPath(); ctx.ellipse(hx - hw * k * 0.3, hy - hh * k * 0.7, 0.7 * k, 1.7 * k, -0.6, 0, TAU); ctx.fill(); }
  if (q.bell) { ctx.strokeStyle = q.color; ctx.lineWidth = 0.9 * k; ctx.beginPath(); ctx.moveTo(hx - hw * k * 0.2, hy + hh * k * 0.4); ctx.lineTo(hx - hw * k * 0.25, hy + hh * k * 1.2); ctx.stroke(); }
  if (q.beard) { ctx.fillStyle = q.sp === "goat" ? "#fff" : shade(q.color, -10); ctx.beginPath(); ctx.moveTo(hx, hy + hh * k * 0.3); ctx.lineTo(hx - 0.6 * k, hy + hh * k * 1.2); ctx.lineTo(hx + 0.6 * k, hy + hh * k * 0.4); ctx.fill(); }
  // antlers and horns
  const ax = hx - hw * k * 0.1, ay = hy - hh * k * 0.45;
  ctx.lineCap = "round";
  if (q.antler && antler === "full") antlers(ctx, q.antler, ax, ay, k);
  else if (q.antler === "caribou" && antler === "small") antlers(ctx, "caribouSmall", ax, ay, k); // caribou cows grow antlers too
  if (q.horns) horns(ctx, q.horns, ax, ay, k);
  // near legs over the body
  leg(L * 0.36, 0, q.legs); leg(-L * 0.28, Math.PI, q.legs);
}
function antlers(ctx, kind, x, y, k) {
  ctx.strokeStyle = "#d9c9a6"; ctx.fillStyle = "#d9c9a6"; ctx.lineWidth = 0.8 * k;
  const line = (pts) => { ctx.beginPath(); ctx.moveTo(x + pts[0][0] * k, y + pts[0][1] * k); for (const [a, b] of pts.slice(1)) ctx.lineTo(x + a * k, y + b * k); ctx.stroke(); };
  if (kind === "palm") { // moose: broad palms out to the sides
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - 4.5 * k, y - 1.8 * k); ctx.lineTo(x - 5.5 * k, y - 3.6 * k); ctx.lineTo(x - 3.5 * k, y - 3 * k); ctx.lineTo(x - 2.4 * k, y - 3.8 * k); ctx.lineTo(x - 1.2 * k, y - 2.6 * k); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 3.6 * k, y - 1.6 * k); ctx.lineTo(x + 4.6 * k, y - 3.4 * k); ctx.lineTo(x + 2.8 * k, y - 2.9 * k); ctx.lineTo(x + 1.6 * k, y - 3.4 * k); ctx.closePath(); ctx.fill();
  } else if (kind === "branch") {
    line([[0, 0], [-1.2, -3], [-0.2, -4.6]]); line([[-0.8, -2], [0.6, -2.8]]); line([[-1.1, -3.2], [-2.4, -4.2]]);
  } else if (kind === "elk") {
    line([[0, 0], [-3, -2.6], [-5.6, -5.4]]); line([[-1.5, -1.3], [0.2, -2.6]]); line([[-3, -2.6], [-2, -4.6]]); line([[-4.3, -4], [-3.6, -6]]);
  } else if (kind === "caribou" || kind === "caribouSmall") {
    const s = kind === "caribou" ? 1 : 0.55;
    line([[0, 0], [-1.6 * s, -3 * s], [-0.6 * s, -5.6 * s], [1.4 * s, -6.4 * s]]); line([[-0.4 * s, -1 * s], [1.6 * s, -1.2 * s]]);
  }
}
function horns(ctx, kind, x, y, k) {
  ctx.lineWidth = 1 * k; ctx.lineCap = "round";
  if (kind === "goat") { ctx.strokeStyle = "#222"; ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo(x - 0.4 * k, y - 2 * k, x - 1.4 * k, y - 2.6 * k); ctx.stroke(); }
  else if (kind === "curl") { ctx.strokeStyle = "#c8b48a"; ctx.lineWidth = 1.5 * k; ctx.beginPath(); ctx.arc(x - 1 * k, y + 0.4 * k, 1.6 * k, -Math.PI * 0.2, Math.PI * 1.25, true); ctx.stroke(); }
  else if (kind === "bison") { ctx.strokeStyle = "#cfc4ae"; ctx.beginPath(); ctx.moveTo(x - 0.6 * k, y + 0.2 * k); ctx.quadraticCurveTo(x - 0.8 * k, y - 1.6 * k, x + 0.6 * k, y - 1.8 * k); ctx.stroke(); }
  else if (kind === "muskox") { ctx.strokeStyle = "#d8ccb0"; ctx.lineWidth = 1.3 * k; ctx.beginPath(); ctx.moveTo(x - 1.2 * k, y); ctx.quadraticCurveTo(x - 0.2 * k, y + 2 * k, x + 1.2 * k, y + 0.8 * k); ctx.stroke(); }
}
function shade(hex, d) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => Math.max(0, Math.min(255, v + d));
  return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
}

// --- birds --------------------------------------------------------------------------------------------------------
// Seen from above while flying: a body, two wings flapping (w from -1 to 1), a head and tail.
const BIRD = {
  canada_goose: { span: 11, body: "#6b5c4c", head: "#151515", chin: "#ffffff", wing: "#5a4c3e", neck: 3 },
  snow_goose: { span: 11, body: "#f6f6f2", head: "#f0ebe0", wing: "#f6f6f2", tips: "#1a1a1a", neck: 2.6 },
  bald_eagle: { span: 16, body: "#3a2a1c", head: "#ffffff", wing: "#2e2016", tail: "#ffffff", neck: 1.4 },
  sandhill_crane: { span: 14, body: "#9a9690", head: "#c03a2a", neckColor: "#9a9690", wing: "#8c8882", neck: 4.4, legs: 4 },
  snowy_owl: { span: 11, body: "#f8f8f4", head: "#f8f8f4", wing: "#f2f2ec", bars: true, neck: 0.6 },
  great_blue_heron: { span: 14, body: "#6f8396", head: "#e8e8e2", neckColor: "#8a96a2", wing: "#5e7286", tips: "#2a3440", neck: 1.2, legs: 4.6 },
  gannet: { span: 13, body: "#fbfbf8", head: "#f2dca0", wing: "#fbfbf8", tips: "#141414", neck: 1.6 },
  puffin: { span: 6, body: "#141414", head: "#e8e6e0", wing: "#141414", beak: "#e8632a", neck: 0.6 },
  loon: { span: 7, body: "#141414", head: "#0e1a14", wing: "#1a1a1a", neck: 2 },
};
export const birdStyle = (sp) => BIRD[sp.key] || BIRD.canada_goose;
export function drawBird(ctx, b, k, flap, outline) {
  const S = b.span * k; // wingspan in km; flap: -1 (wings down) to 1 (up), seen from above the wings shorten as they rise
  const fs = 0.72 + 0.28 * Math.cos(flap * 1.3), sweep = flap * S * 0.05;
  for (const side of [-1, 1]) {
    ctx.fillStyle = b.wing;
    ctx.beginPath();
    ctx.moveTo(S * 0.08, side * S * 0.04);
    ctx.quadraticCurveTo(S * 0.1, side * S * 0.28 * fs, -S * 0.02 + sweep, side * S * 0.5 * fs); // leading edge to the tip
    ctx.lineTo(-S * 0.12 + sweep, side * S * 0.46 * fs);
    ctx.quadraticCurveTo(-S * 0.08, side * S * 0.2 * fs, -S * 0.12, side * S * 0.04); // trailing edge back to the body
    ctx.closePath();
    ctx.fill();
    if (outline) { ctx.strokeStyle = "rgba(30,30,30,.45)"; ctx.lineWidth = 0.35 * k; ctx.stroke(); }
    if (b.tips) {
      ctx.fillStyle = b.tips;
      ctx.beginPath(); ctx.moveTo(-S * 0.01 + sweep, side * S * 0.42 * fs); ctx.lineTo(-S * 0.02 + sweep, side * S * 0.5 * fs); ctx.lineTo(-S * 0.12 + sweep, side * S * 0.46 * fs); ctx.lineTo(-S * 0.08 + sweep, side * S * 0.4 * fs); ctx.fill();
    }
    if (b.bars) { ctx.fillStyle = "rgba(40,40,40,.4)"; for (let j = 1; j < 4; j++) ctx.fillRect(-S * 0.06, side * S * (0.1 + j * 0.1) * fs, S * 0.06, S * 0.015); }
  }
  ctx.fillStyle = b.body;
  ctx.beginPath(); ctx.ellipse(-S * 0.03, 0, S * 0.21, S * 0.075, 0, 0, TAU); ctx.fill();
  if (outline) { ctx.strokeStyle = "rgba(30,30,30,.45)"; ctx.lineWidth = 0.35 * k; ctx.stroke(); }
  ctx.fillStyle = b.tail || b.body;
  ctx.beginPath(); ctx.moveTo(-S * 0.2, 0); ctx.lineTo(-S * 0.33, -S * 0.07); ctx.lineTo(-S * 0.33, S * 0.07); ctx.fill();
  ctx.strokeStyle = b.neckColor || b.head; ctx.lineWidth = S * 0.075; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(S * 0.14, 0); ctx.lineTo(S * 0.14 + b.neck * k, 0); ctx.stroke();
  ctx.fillStyle = b.head; ctx.beginPath(); ctx.arc(S * 0.16 + b.neck * k, 0, S * 0.065, 0, TAU); ctx.fill();
  if (b.chin) { ctx.fillStyle = b.chin; ctx.beginPath(); ctx.ellipse(S * 0.15 + b.neck * k, 0, S * 0.025, S * 0.05, 0, 0, TAU); ctx.fill(); }
  const bx = S * 0.21 + b.neck * k;
  ctx.fillStyle = b.beak || (b.head === "#ffffff" ? "#e8c040" : "#333");
  ctx.beginPath(); ctx.moveTo(bx, -S * 0.025); ctx.lineTo(bx + S * 0.07, 0); ctx.lineTo(bx, S * 0.025); ctx.fill();
  if (b.legs) { ctx.strokeStyle = "#333"; ctx.lineWidth = 0.45 * k; ctx.beginPath(); ctx.moveTo(-S * 0.25, -S * 0.015); ctx.lineTo(-S * 0.25 - b.legs * k, -S * 0.015); ctx.moveTo(-S * 0.25, S * 0.015); ctx.lineTo(-S * 0.25 - b.legs * k, S * 0.015); ctx.stroke(); }
}

// --- at the water's surface ---------------------------------------------------------------------------------------
export function splash(ctx, k, p, r = 6) {
  if (p < 0 || p > 1) return;
  ctx.strokeStyle = `rgba(240,248,255,${0.7 * (1 - p)})`;
  ctx.lineWidth = 1 * k;
  ctx.beginPath();
  ctx.ellipse(0, 0, r * k * (0.4 + p), r * k * 0.4 * (0.4 + p), 0, 0, TAU);
  ctx.stroke();
}
// A jump clear of the water: the body follows an arc, nose first (dolphins, salmon).
export function leap(ctx, k, p, o) {
  if (p < 0 || p > 1) return;
  const dx = (o.dx || 0) * k;
  const x = dx + (p - 0.5) * o.len * 2.2 * k, y = -Math.sin(p * Math.PI) * o.rise * k;
  const ang = Math.atan2(-Math.cos(p * Math.PI) * o.rise * Math.PI, o.len * 2.2);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.fillStyle = o.color;
  ctx.beginPath(); ctx.ellipse(0, 0, o.len * 0.5 * k, o.len * 0.14 * k, 0, 0, TAU); ctx.fill();
  ctx.fillStyle = o.belly;
  ctx.beginPath(); ctx.ellipse(0, o.len * 0.05 * k, o.len * 0.35 * k, o.len * 0.06 * k, 0, 0, TAU); ctx.fill();
  ctx.fillStyle = o.color;
  ctx.beginPath(); ctx.moveTo(-o.len * 0.45 * k, 0); ctx.lineTo(-o.len * 0.62 * k, -o.len * 0.14 * k); ctx.lineTo(-o.len * 0.62 * k, o.len * 0.14 * k); ctx.fill();
  if (o.hump) { ctx.fillStyle = o.color; ctx.beginPath(); ctx.ellipse(o.len * 0.05 * k, -o.len * 0.1 * k, o.len * 0.2 * k, o.len * 0.1 * k, 0, Math.PI, TAU); ctx.fill(); }
  ctx.restore();
  ctx.save(); ctx.translate(dx - o.len * 1.1 * k, 0); splash(ctx, k, p * 2, 4); ctx.restore();
  ctx.save(); ctx.translate(dx + o.len * 1.1 * k, 0); splash(ctx, k, p * 2 - 1, 4); ctx.restore();
}
// A back rolling out of the water and under again: only the top shows.
export function roll(ctx, k, p, o) {
  if (p < 0 || p > 1) return;
  const show = Math.sin(p * Math.PI);
  const x = (p - 0.5) * o.len * 1.4 * k + (o.dx || 0) * k, y = (o.dy || 0) * k;
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath(); ctx.rect(-o.len * 2 * k, -o.len * 2 * k, o.len * 4 * k, o.len * 2 * k); ctx.clip(); // the waterline
  ctx.fillStyle = o.color;
  ctx.beginPath(); ctx.ellipse(0, o.len * 0.3 * k * (1 - show), o.len * 0.55 * k, o.len * 0.3 * k, 0, Math.PI, TAU); ctx.fill();
  if (o.fin) {
    ctx.beginPath();
    ctx.moveTo(-o.len * 0.05 * k, -o.len * 0.2 * k * show);
    ctx.lineTo(o.len * 0.02 * k, -(o.len * 0.2 + o.fin) * k * show);
    ctx.lineTo(o.len * 0.14 * k, -o.len * 0.2 * k * show);
    ctx.fill();
  }
  if (o.patch) { ctx.fillStyle = "#f2f2ee"; ctx.beginPath(); ctx.ellipse(o.len * 0.3 * k, -o.len * 0.12 * k * show, o.len * 0.1 * k, o.len * 0.05 * k, 0.3, 0, TAU); ctx.fill(); }
  if (o.mottle) { ctx.fillStyle = "rgba(235,235,230,.45)"; for (let j = 0; j < 5; j++) { ctx.beginPath(); ctx.arc((j - 2) * o.len * 0.15 * k, -o.len * 0.14 * k * show, o.len * 0.035 * k, 0, TAU); ctx.fill(); } }
  if (o.callus) { ctx.fillStyle = "#e8e2d4"; ctx.beginPath(); ctx.arc(o.len * 0.42 * k, -o.len * 0.1 * k * show, o.len * 0.04 * k, 0, TAU); ctx.fill(); }
  ctx.restore();
  if (o.tusk && show > 0.3) {
    ctx.strokeStyle = "#f3eedc"; ctx.lineWidth = 0.9 * k;
    ctx.beginPath(); ctx.moveTo(x + o.len * 0.5 * k, y - o.len * 0.1 * k); ctx.lineTo(x + o.len * 1.1 * k, y - o.len * 0.35 * k * show); ctx.stroke();
  }
  ctx.save(); ctx.translate(x, y); splash(ctx, k, p, o.len * 0.7); ctx.restore();
}
// A big whale: a blow first (its shape tells the species), then the back rolls and, for some, the flukes rise.
export function whale(ctx, k, p, o) {
  if (p < 0.3) {
    const q = p / 0.3;
    ctx.fillStyle = `rgba(245,250,255,${0.8 * (1 - q)})`;
    const spread = o.blow === "v" ? 0.3 : o.blow === "bushy" ? 0.2 : 0.1;
    const tall = o.blow === "tall" ? 16 : o.blow === "low" ? 7 : 10;
    for (let j = 0; j < 7; j++) {
      const a = -Math.PI / 2 + (j - 3) * spread;
      const r = (4 + tall * q) * k;
      ctx.beginPath(); ctx.arc(Math.cos(a) * r * 0.5, Math.sin(a) * r, (1.2 + q * 1.5) * k, 0, TAU); ctx.fill();
    }
    return;
  }
  const q = (p - 0.3) / 0.7;
  const rollEnd = o.flukes ? 0.6 : 1;
  if (q < rollEnd) roll(ctx, k, q / rollEnd, { len: o.len, color: o.color, fin: o.fin || 0, mottle: o.mottle, callus: o.callus });
  else {
    const f = (q - 0.6) / 0.4;
    const hgt = Math.sin(f * Math.PI) * 9 * k;
    ctx.fillStyle = o.color;
    ctx.beginPath();
    ctx.moveTo(6 * k, 0);
    ctx.lineTo(6 * k, -hgt * 0.6);
    ctx.quadraticCurveTo(1 * k, -hgt * 1.15, 6 * k, -hgt);
    ctx.quadraticCurveTo(11 * k, -hgt * 1.15, 6 * k, -hgt * 0.6);
    ctx.fill();
    if (o.white) { ctx.fillStyle = "rgba(240,240,235,.8)"; ctx.fillRect(4.6 * k, -hgt * 0.98, 2.8 * k, hgt * 0.12); }
    ctx.save(); ctx.translate(6 * k, 0); splash(ctx, k, f, 7); ctx.restore();
  }
}
// A head at the surface (seals, walruses, a loon), bobbing; or a sea otter floating on its back.
export function bob(ctx, k, p, t, o) {
  const show = Math.min(1, Math.sin(p * Math.PI) * 1.6);
  if (show <= 0) return;
  const y = Math.sin(t * 2.4) * 0.5 * k;
  ctx.save();
  ctx.globalAlpha *= show;
  ctx.strokeStyle = "rgba(240,248,255,.55)"; ctx.lineWidth = 0.7 * k;
  ctx.beginPath(); ctx.ellipse(0, 1.2 * k, (o.otter ? 6 : 4) * k, 1.2 * k, 0, 0, TAU); ctx.stroke();
  ctx.fillStyle = o.color;
  if (o.otter) {
    ctx.beginPath(); ctx.ellipse(0, y, 5 * k, 1.6 * k, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = "#d8c8a8"; ctx.beginPath(); ctx.arc(4.6 * k, y - 0.8 * k, 1.5 * k, 0, TAU); ctx.fill();
    ctx.fillStyle = o.color; ctx.beginPath(); ctx.arc(1.5 * k, y - 1.4 * k, 0.8 * k, 0, TAU); ctx.fill();
  } else {
    ctx.beginPath(); ctx.ellipse(0, y - 1.4 * k, o.w * k, o.h * k, 0, Math.PI, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(o.w * 0.4 * k, y - o.h * 1.2 * k, o.head * k, 0, TAU); ctx.fill();
    ctx.fillStyle = "#111"; ctx.beginPath(); ctx.arc(o.w * 0.4 * k + o.head * 0.4 * k, y - o.h * 1.35 * k, 0.4 * k, 0, TAU); ctx.fill();
    if (o.tusks) { ctx.strokeStyle = "#f3eedc"; ctx.lineWidth = 0.6 * k; ctx.beginPath(); ctx.moveTo(o.w * 0.5 * k + o.head * 0.5 * k, y - o.h * 1.0 * k); ctx.lineTo(o.w * 0.55 * k + o.head * 0.5 * k, y + 1.4 * k); ctx.stroke(); }
    if (o.whiskers) { ctx.strokeStyle = "rgba(255,255,255,.6)"; ctx.lineWidth = 0.3 * k; ctx.beginPath(); ctx.moveTo(o.w * 0.4 * k + o.head * k, y - o.h * 1.1 * k); ctx.lineTo(o.w * 0.4 * k + o.head * 2 * k, y - o.h * 1.2 * k); ctx.stroke(); }
  }
  ctx.restore();
}
