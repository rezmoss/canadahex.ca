// Rigging the painted animals so they really walk: each picture is measured once, its legs are replaced by jointed
// legs that step through a walk cycle, painted in the picture's own colours (sampled from its legs and hooves), while
// the body, head, antlers and coat stay the painting.
//
// From the picture's alpha: the leg zone is the band at the bottom where the silhouette splits into separate runs
// (gaps between legs). Its pieces are grouped into the hind and the fore pair (by x); each pair becomes a near and a far
// leg, half a cycle apart (a walk: hind and fore pairs a quarter cycle apart). The body keeps the top of the legs, so
// the hips and shoulders are the painter's.
// rig(img) → {w, h, body, legTop, band, legs: [{hipX, hipY, len, width, upper, lower, hoof, phase, far}]} or null.

const cache = new WeakMap();

export function rig(img) {
  if (cache.has(img)) return cache.get(img);
  const w = img.naturalWidth, h = img.naturalHeight;
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  const g = cv.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const px = g.getImageData(0, 0, w, h).data;
  const A = (x, y) => px[(y * w + x) * 4 + 3];
  const solid = (x, y) => A(x, y) > 120;
  const spans = (y) => { const out = []; let s = -1; for (let x = 0; x <= w; x++) { const on = x < w && solid(x, y); if (on && s < 0) s = x; if (!on && s >= 0) { out.push([s, x - 1]); s = -1; } } return out; };
  let bottom = h - 1;
  while (bottom > 0 && !spans(bottom).length) bottom--;
  let legTop = bottom, oneRun = 0;
  for (let y = bottom; y > h * 0.3; y--) {
    if (spans(y).length >= 2) { legTop = y; oneRun = 0; } else if (++oneRun > h * 0.025) break;
  }
  const band = bottom - legTop;
  if (band < h * 0.1) { cache.set(img, null); return null; }
  // leg columns at a row a third of the way down the band: their spans give the legs' x and width
  const probe = Math.round(legTop + band * 0.3);
  let cols = spans(probe).filter(([a, b]) => b - a >= 2);
  if (!cols.length) { cache.set(img, null); return null; }
  const mid = w / 2;
  const hind = cols.filter(([a, b]) => (a + b) / 2 < mid), fore = cols.filter(([a, b]) => (a + b) / 2 >= mid);
  const colour = (x, y) => { const i = (Math.round(y) * w + Math.round(x)) * 4; return [px[i], px[i + 1], px[i + 2]]; };
  const css = (c, k = 1) => `rgb(${Math.round(c[0] * k)},${Math.round(c[1] * k)},${Math.round(c[2] * k)})`;
  const legs = [];
  const pair = (group, phase) => {
    if (!group.length) return;
    const x0 = Math.min(...group.map((c) => c[0])), x1 = Math.max(...group.map((c) => c[1]));
    const thick = Math.max(3, Math.min(...group.map(([a, b]) => b - a + 1)));
    const cx = (x0 + x1) / 2;
    const sample = (yy) => { const sp = spans(Math.round(yy)).filter(([a, b]) => b >= x0 - 2 && a <= x1 + 2); const s = sp[0] || [cx, cx]; return colour((s[0] + s[1]) / 2, yy); };
    const upper = sample(legTop + band * 0.25), lower = sample(legTop + band * 0.7), hoof = sample(bottom - Math.max(1, band * 0.05));
    const spread = Math.max(thick * 0.6, (x1 - x0 - thick) * 0.5);
    for (const far of [true, false]) {
      legs.push({ hipX: cx + (far ? -spread * 0.4 : spread * 0.4), hipY: legTop - band * 0.05, len: bottom - legTop + band * 0.05,
        width: thick, upper: css(upper, far ? 0.72 : 1), lower: css(lower, far ? 0.72 : 1), hoof: css(hoof, far ? 0.8 : 1),
        phase: phase + (far ? Math.PI : 0), far });
    }
  };
  pair(hind, 0);
  pair(fore, Math.PI / 2);
  // the body: the picture down to a little below the top of the legs (hips, shoulders, belly fur kept)
  const keep = legTop + band * 0.22;
  g.clearRect(0, 0, w, h);
  g.drawImage(img, 0, 0, w, keep, 0, 0, w, keep);
  // feather the cut so the painted thighs blend into the drawn legs
  const fade = g.createLinearGradient(0, keep - band * 0.12, 0, keep);
  fade.addColorStop(0, "rgba(0,0,0,0)"); fade.addColorStop(1, "rgba(0,0,0,1)");
  g.globalCompositeOperation = "destination-out";
  g.fillStyle = fade; g.fillRect(0, keep - band * 0.12, w, band * 0.12);
  g.globalCompositeOperation = "source-over";
  const out = { w, h, body: cv, legTop, band, legs };
  cache.set(img, out);
  return out;
}

// One jointed leg: thigh and shin, the knee bending as the foot lifts on the forward swing; a darker hoof or paw.
function leg(ctx, L, ph, swing) {
  const s = Math.sin(ph + L.phase), c = Math.cos(ph + L.phase);
  const lift = Math.max(0, c) * 0.55; // foot off the ground on the forward half
  const a1 = s * swing; // hip angle
  const half = L.len * 0.5;
  const kx = L.hipX + Math.sin(a1) * half, ky = L.hipY + Math.cos(a1) * half;
  const a2 = a1 - lift; // the shin trails behind when the foot lifts
  const fx = kx + Math.sin(a2) * half, fy = ky + Math.cos(a2) * half - lift * L.len * 0.12;
  ctx.lineCap = "round";
  ctx.strokeStyle = L.upper; ctx.lineWidth = L.width;
  ctx.beginPath(); ctx.moveTo(L.hipX, L.hipY); ctx.lineTo(kx, ky); ctx.stroke();
  ctx.strokeStyle = L.lower; ctx.lineWidth = L.width * 0.72;
  ctx.beginPath(); ctx.moveTo(kx, ky); ctx.lineTo(fx, fy); ctx.stroke();
  ctx.fillStyle = L.hoof;
  ctx.beginPath(); ctx.ellipse(fx + L.width * 0.15, fy, L.width * 0.48, L.width * 0.32, 0, 0, Math.PI * 2); ctx.fill();
}

// Draw a rigged animal with its feet at (0, 0), W wide (km), at walk phase ph (radians).
export function drawRig(ctx, r, W, ph, swing = 0.38) {
  const s = W / r.w, H = r.h * s;
  const bob = (1 - Math.abs(Math.cos(ph * 2))) * r.band * 0.035; // the body rises a little twice a cycle
  ctx.save();
  ctx.translate(-W / 2, -H);
  ctx.scale(s, s);
  for (const L of r.legs) if (L.far) leg(ctx, L, ph, swing * 0.9);
  ctx.drawImage(r.body, 0, -bob);
  for (const L of r.legs) if (!L.far) leg(ctx, L, ph, swing);
  ctx.restore();
}
