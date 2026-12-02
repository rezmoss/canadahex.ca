// City-builder textures for the painted land (ext/geo): a patchwork of fields over farmland and a tree canopy over
// forest, each cut to the real cover by a mask (land_tiles l1 "<key>.m.png": red = farmland share, green = forest
// share). The patterns are anchored to the map (they don't swim when panning) and fade in as the map is zoomed in.
// Fields: rectangles on a survey-like grid in wheat gold, green crops, fresh pasture and brown ploughed land with
// furrows, edged by darker hedgerows. Canopy: overlapping round crowns in several greens with a lit side.
//
//   maskCanvases(img) → {crop, forest}         alpha masks (canvases) made once from a mask image
//   drawTextures(ctx, vp, tiles, s, Rpx)        tiles: [{x, y, T, masks}] in world km; ctx in the world transform
import { hash01 } from "../../hex.js";

const FIELD_KM = 10; // the field pattern repeats every 10 km
const FIELD_PX = 64; // pattern pixels per km
const FARM_KM = 7; // farmsteads: their own pattern, repeating at another distance, so the two never line up
const TREE_KM = 2;
const TREE_PX = 128;
const FIELD_MIN_S = 8, FIELD_FULL_S = 20; // css px per km: from faint to full
const TREE_MIN_S = 6, TREE_FULL_S = 16;

const newCanvas = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };

let fieldTile = null, treeTile = null;
function fields() {
  if (fieldTile) return fieldTile;
  const N = FIELD_KM * FIELD_PX;
  const c = newCanvas(N, N), g = c.getContext("2d");
  const TONES = [[210, 194, 112], [196, 184, 104], [172, 188, 104], [150, 180, 96], [184, 198, 124], [164, 138, 98],
    [218, 206, 138], [136, 170, 92], [198, 176, 116], [160, 186, 112]];
  // quarter sections of ~0.4 × 0.8 km, some split, some joined, on a grid that repeats seamlessly
  const cw = 0.4 * FIELD_PX, ch = 0.4 * FIELD_PX;
  const nx = Math.round(N / cw), ny = Math.round(N / ch);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const r = (k) => hash01(i * 131 + j * 977 + 7, k);
      const long = r(1) < 0.5; // fields run north–south or east–west in pairs
      if (long && j % 2 === 1) continue;
      if (!long && i % 2 === 1) continue;
      const w = long ? cw : cw * 2, h = long ? ch * 2 : ch;
      const t = TONES[Math.floor(r(2) * TONES.length)];
      const x = i * cw, y = j * ch;
      g.fillStyle = `rgb(${t[0]},${t[1]},${t[2]})`;
      g.fillRect(x, y, w, h);
      // furrows on ploughed and crop fields
      if (r(3) < 0.55) {
        g.strokeStyle = `rgba(${t[0] * 0.8 | 0},${t[1] * 0.8 | 0},${t[2] * 0.8 | 0},.55)`;
        g.lineWidth = 1;
        g.beginPath();
        const step = 4 + Math.floor(r(4) * 3);
        if (long) for (let k = x + step / 2; k < x + w; k += step) { g.moveTo(k, y + 2); g.lineTo(k, y + h - 2); }
        else for (let k = y + step / 2; k < y + h; k += step) { g.moveTo(x + 2, k); g.lineTo(x + w - 2, k); }
        g.stroke();
      }
      // a woodlot in a few corners
      if (r(5) < 0.05) {
        const fx = x + w * (0.15 + r(6) * 0.5), fy = y + h * (0.15 + r(7) * 0.5), rr = 3 + r(8) * 3;
        g.fillStyle = "rgba(64,104,56,.95)";
        for (let k = 0; k < 9; k++) { g.beginPath(); g.arc(fx + (k % 3) * rr * 1.2, fy + Math.floor(k / 3) * rr * 1.1, rr, 0, Math.PI * 2); g.fill(); }
      }
    }
  }
  // hedgerows and field edges
  g.strokeStyle = "rgba(92,112,58,.55)";
  g.lineWidth = 1.5;
  g.beginPath();
  for (let i = 0; i <= nx; i += 2) { g.moveTo(i * cw, 0); g.lineTo(i * cw, N); }
  for (let j = 0; j <= ny; j += 2) { g.moveTo(0, j * ch); g.lineTo(N, j * ch); }
  g.stroke();
  fieldTile = c;
  return c;
}

let farmTile = null;
function farms() {
  if (farmTile) return farmTile;
  const N = FARM_KM * FIELD_PX;
  const c = newCanvas(N, N), g = c.getContext("2d");
  const ROOF = ["#b5523d", "#8e3f35", "#5b6274", "#7d5a42"];
  for (let k = 0; k < 14; k++) {
    const fx = 12 + hash01(k, 11) * (N - 24), fy = 12 + hash01(k, 12) * (N - 24);
    // a windbreak, the house, the barn, a silo
    g.fillStyle = "rgba(58,98,52,.95)";
    for (let i = 0; i < 6; i++) { g.beginPath(); g.arc(fx - 9 + i * 3.2, fy - 8, 3, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = "rgba(30,26,20,.3)"; g.fillRect(fx - 2, fy - 1, 12, 6);
    g.fillStyle = ROOF[k % ROOF.length]; g.fillRect(fx - 4, fy - 3, 8, 5);
    g.fillStyle = "#efe6d2"; g.fillRect(fx + 5, fy - 2, 5, 4);
    g.fillStyle = "#c9c4bb"; g.beginPath(); g.arc(fx + 12, fy - 1, 2, 0, Math.PI * 2); g.fill();
  }
  farmTile = c;
  return c;
}

function trees() {
  if (treeTile) return treeTile;
  const N = TREE_KM * TREE_PX;
  const c = newCanvas(N, N), g = c.getContext("2d");
  g.fillStyle = "rgb(60,104,64)";
  g.fillRect(0, 0, N, N);
  const GREENS = [[52, 98, 60], [70, 120, 70], [86, 136, 76], [46, 88, 58], [98, 146, 82]];
  const crowns = [];
  for (let k = 0; k < 900; k++) crowns.push([hash01(k, 1) * N, hash01(k, 2) * N, 5 + hash01(k, 3) * 7, Math.floor(hash01(k, 4) * GREENS.length)]);
  crowns.sort((a, b) => a[1] - b[1]);
  // drawn at the edges too (wrapped), so the pattern tiles without seams
  for (const [x0, y0, r, t] of crowns) {
    for (const dx of [-N, 0, N]) for (const dy of [-N, 0, N]) {
      const x = x0 + dx, y = y0 + dy;
      if (x < -r * 2 || x > N + r * 2 || y < -r * 2 || y > N + r * 2) continue;
      g.fillStyle = "rgba(24,44,24,.35)";
      g.beginPath(); g.arc(x + r * 0.35, y + r * 0.3, r, 0, Math.PI * 2); g.fill();
      const col = GREENS[t];
      g.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      g.fillStyle = `rgba(${Math.min(255, col[0] + 50)},${Math.min(255, col[1] + 54)},${Math.min(255, col[2] + 34)},.55)`;
      g.beginPath(); g.arc(x - r * 0.3, y - r * 0.3, r * 0.5, 0, Math.PI * 2); g.fill();
    }
  }
  treeTile = c;
  return c;
}

/** Alpha masks from a cover mask image (red → farmland, green → forest); made once per tile. */
export function maskCanvases(img) {
  const n = img.naturalWidth;
  const src = newCanvas(n, n), sg = src.getContext("2d", { willReadFrequently: true });
  sg.drawImage(img, 0, 0);
  const d = sg.getImageData(0, 0, n, n).data;
  const out = {};
  for (const [key, ch] of [["crop", 0], ["forest", 1]]) {
    const c = newCanvas(n, n), g = c.getContext("2d");
    const im = g.createImageData(n, n);
    let any = false;
    for (let i = 0; i < d.length; i += 4) {
      const a = Math.min(d[i + ch], d[i + 3]);
      im.data[i + 3] = a;
      if (a) any = true;
    }
    g.putImageData(im, 0, 0);
    out[key] = any ? c : null;
  }
  return out;
}

// One texture pass: the pattern over the view, cut to the masks, drawn at alpha. Each land tile turns the pattern to
// its own direction (t.rot, the rural road grid's); over: a second, sparser pattern laid on top (farmsteads).
let scratch = null;
function pass(ctx, vp, tiles, which, tile, kmPer, pxPerKm, alpha, over = null) {
  const dpr = vp.dpr || 1;
  const W = ctx.canvas.width, H = ctx.canvas.height;
  if (!scratch || scratch.width !== W || scratch.height !== H) scratch = newCanvas(W, H);
  const g = scratch.getContext("2d");
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = "source-over";
  g.clearRect(0, 0, W, H);
  const k = vp.s * dpr; // device px per km
  g.setTransform(k, 0, 0, k, -vp.x0 * k, -vp.y0 * k);
  // the masks, soft at their 1 km pixels
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  let any = false;
  for (const t of tiles) {
    const m = t.masks?.[which];
    if (!m) continue;
    g.drawImage(m, t.x, t.y, t.T, t.T);
    any = true;
  }
  if (!any) return;
  // the pattern, only where the masks are, each tile's turned to its roads
  const pat = g.createPattern(tile, "repeat"), pat2 = over ? g.createPattern(over, "repeat") : null;
  for (const t of tiles) {
    if (!t.masks?.[which]) continue;
    const a = ((t.rot || 0) * Math.PI) / 180, c = Math.cos(a) / pxPerKm, sn = Math.sin(a) / pxPerKm;
    const m = new DOMMatrix([c, sn, -sn, c, 0, 0]);
    g.save();
    g.beginPath();
    g.rect(t.x, t.y, t.T, t.T);
    g.clip();
    g.globalCompositeOperation = "source-in";
    pat.setTransform(m);
    g.fillStyle = pat;
    g.fillRect(t.x, t.y, t.T, t.T);
    if (pat2) {
      g.globalCompositeOperation = "source-atop";
      pat2.setTransform(m);
      g.fillStyle = pat2;
      g.fillRect(t.x, t.y, t.T, t.T);
    }
    g.restore();
  }
  g.globalCompositeOperation = "source-over";
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = alpha;
  ctx.drawImage(scratch, 0, 0);
  ctx.restore();
  void kmPer;
}

const ramp = (s, a, b) => Math.max(0, Math.min(1, (s - a) / (b - a)));

export function drawTextures(ctx, vp, tiles, s) {
  const af = ramp(s, FIELD_MIN_S, FIELD_FULL_S) * 0.85;
  if (af > 0.02) pass(ctx, vp, tiles, "crop", fields(), FIELD_KM, FIELD_PX, af, farms());
  const at = ramp(s, TREE_MIN_S, TREE_FULL_S) * 0.9;
  if (at > 0.02) pass(ctx, vp, tiles, "forest", trees(), TREE_KM, TREE_PX, at);
}
