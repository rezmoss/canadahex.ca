// Route shields: the number of each highway (Hwy 401, A-20, Hwy 1 …) on a small badge along its real line
// (roads.json road_lines, through the layers model), like a road map. A badge every ~SPACING css px of a route's
// visible line, skipped where it would touch another badge, a city banner or the edge of the screen. The Trans-Canada
// and freeways get a green badge, other highways a white one, secondary highways (when they are drawn) a small grey
// one. The art is a generic badge, not any province's official sign. Follows the "Roads" switch.
import { MAJOR_MIN_RPX, MINOR_MIN_RPX } from "../../render/art/improvements.js";

const MIN_RPX = 16;
const SPACING = 260; // css px between two badges of the same route
const STYLE = [
  { fill: "#2f6b3f", edge: "#1d4528", text: "#ffffff", font: 11 },
  { fill: "#fbfaf4", edge: "#3a3a3c", text: "#1f1f21", font: 10.5 },
  { fill: "#e4e2dc", edge: "#6b6b6e", text: "#2a2a2c", font: 9.5 },
];

const label = (name) => (name || "").replace(/^Hwy /, "");

export function install(app) {
  let boxes = []; // placed badges this frame (for the hover tip later)
  let lines = null, bbox = null;

  function prepare(roadLines) {
    if (lines === roadLines) return;
    lines = roadLines;
    bbox = roadLines.map(([, , f]) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < f.length; i += 2) {
        if (f[i] < x0) x0 = f[i]; if (f[i] > x1) x1 = f[i];
        if (f[i + 1] < y0) y0 = f[i + 1]; if (f[i + 1] > y1) y1 = f[i + 1];
      }
      return [x0, y0, x1, y1];
    });
  }

  app.registerOverlay({
    id: "shields", z: 104, space: "screen",
    draw(ctx, cam) {
      boxes = [];
      const roadLines = app.mapArt?.model?.net?.roadLines;
      if (!roadLines || app.mapArt?.on?.roads === false) return;
      const Rpx = app.w.grid.R * cam.scale;
      if (Rpx < MIN_RPX) return;
      prepare(roadLines);
      const maxCls = Rpx >= MINOR_MIN_RPX ? 2 : Rpx >= MAJOR_MIN_RPX ? 1 : 0;
      const W = cam.w, H = cam.h;
      const [wx0, wy0] = cam.toWorld ? cam.toWorld(0, 0) : [-Infinity, -Infinity];
      const [wx1, wy1] = cam.toWorld ? cam.toWorld(W, H) : [Infinity, Infinity];
      const taken = (app.bannerHits?.() || []).map((b) => [b.x - 4, b.y - 4, b.x + b.w + 4, b.y + b.h + 4]);
      const hit = (b) => taken.some((t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1]);
      const lastAt = new Map(); // route → [[sx, sy]…] badges placed (keep the same route's badges SPACING apart)
      // candidates along each visible named line, the most important classes first
      const cands = [];
      for (let li = 0; li < roadLines.length; li++) {
        const [cls, name, f] = roadLines[li];
        if (!name || cls > maxCls) continue;
        const b = bbox[li];
        if (b[2] < wx0 || b[0] > wx1 || b[3] < wy0 || b[1] > wy1) continue;
        let acc = SPACING / 2;
        let [px, py] = cam.toScreen(f[0], f[1]);
        for (let i = 2; i < f.length; i += 2) {
          const [qx, qy] = cam.toScreen(f[i], f[i + 1]);
          const seg = Math.hypot(qx - px, qy - py);
          while (acc <= seg) {
            const t = acc / (seg || 1);
            cands.push([cls, name, px + (qx - px) * t, py + (qy - py) * t]);
            acc += SPACING;
          }
          acc -= seg;
          px = qx; py = qy;
        }
      }
      cands.sort((a, b) => a[0] - b[0]);
      for (const [cls, name, x, y] of cands) {
        if (x < 20 || y < 50 || x > W - 20 || y > H - 20) continue;
        const prev = lastAt.get(name);
        if (prev && prev.some(([ax, ay]) => Math.hypot(ax - x, ay - y) < SPACING * 0.8)) continue;
        const st = STYLE[cls];
        const text = label(name);
        ctx.font = `700 ${st.font}px system-ui, -apple-system, "Segoe UI", sans-serif`;
        const w = Math.max(st.font * 1.7, ctx.measureText(text).width + 8), h = st.font + 6;
        const box = [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
        if (hit(box)) continue;
        taken.push([box[0] - 3, box[1] - 3, box[2] + 3, box[3] + 3]);
        if (prev) prev.push([x, y]); else lastAt.set(name, [[x, y]]);
        boxes.push({ name, cls, box });
        // the badge: a rounded shield with a darker rim and a soft shadow
        const r = h * 0.38;
        ctx.beginPath();
        ctx.roundRect(box[0], box[1] + 1.2, w, h, r);
        ctx.fillStyle = "rgba(0,0,0,.28)";
        ctx.fill();
        ctx.beginPath();
        ctx.roundRect(box[0], box[1], w, h, r);
        ctx.fillStyle = st.fill;
        ctx.fill();
        ctx.lineWidth = 1.3;
        ctx.strokeStyle = st.edge;
        ctx.stroke();
        ctx.fillStyle = st.text;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(text, x, y + 0.5);
      }
    },
  });
}
