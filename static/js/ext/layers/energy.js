// Pipelines and power lines (energy_lines.json, CanVec 1:250 000) as map art: pipelines as solid lines coloured by
// what they carry, power lines as thin pale dashes. Everything is world-space line work drawn into the cached map.
import { esc } from "../../format.js";

// Pipelines: warm colours on a dark casing with pale beads, so they never read as rivers (blue) or roads (tan).
export const PIPE_STYLE = {
  "Natural Gas": { color: "#f2c230", label: "Natural gas pipeline", key: "Natural gas" },
  "Oil": { color: "#d9542b", label: "Oil pipeline", key: "Oil" },
  "Multiuse": { color: "#c27ad6", label: "Multi-use pipeline", key: "Multi-use" },
  "Not Identified": { color: "#a8a8a8", label: "Pipeline (product not identified)", key: "Not identified" },
};
export const POWER = "#f6f1e0";

function bboxOf(parts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of parts) for (let k = 0; k < p.length; k += 2) {
    x0 = Math.min(x0, p[k]); x1 = Math.max(x1, p[k]);
    y0 = Math.min(y0, p[k + 1]); y1 = Math.max(y1, p[k + 1]);
  }
  return [x0, y0, x1, y1];
}

function pathOf(parts) {
  const path = new Path2D();
  for (const p of parts) {
    path.moveTo(p[0], p[1]);
    for (let k = 2; k < p.length; k += 2) path.lineTo(p[k], p[k + 1]);
  }
  return path;
}

/** {pipes: [{f, path, bbox, style}], power: [...], all Path2D per product for fast drawing} */
export function prepareEnergy(data) {
  if (!data) return null;
  const pipes = (data.pipelines || []).map((f) => ({ kind: "pipe", f, bbox: bboxOf(f.parts), style: PIPE_STYLE[f.product] || PIPE_STYLE["Not Identified"] }));
  const power = (data.power_lines || []).map((f) => ({ kind: "power", f, bbox: bboxOf(f.parts) }));
  const byProduct = new Map();
  for (const p of pipes) {
    if (!byProduct.has(p.style)) byProduct.set(p.style, new Path2D());
    byProduct.get(p.style).addPath(pathOf(p.f.parts));
  }
  const powerPath = new Path2D();
  for (const p of power) powerPath.addPath(pathOf(p.f.parts));
  return { pipes, power, byProduct, powerPath, data };
}

export function drawEnergy(ctx, e, vp, o) {
  if (!e) return;
  const s = vp.s;
  const lens = !!o.lens;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // power lines first, under the pipelines
  const pw = Math.max(0.7, Math.min(1.6, o.Rpx * 0.05));
  ctx.globalAlpha = lens ? 0.55 : 0.8;
  ctx.strokeStyle = "rgba(20,16,10,.55)";
  ctx.lineWidth = (pw + 1.2) / s;
  ctx.stroke(e.powerPath);
  ctx.strokeStyle = POWER;
  ctx.lineWidth = pw / s;
  ctx.setLineDash([(pw * 5) / s, (pw * 2.5) / s]);
  ctx.stroke(e.powerPath);
  ctx.setLineDash([]);
  const pp = Math.max(1.6, Math.min(4.2, o.Rpx * 0.12));
  ctx.globalAlpha = lens ? 0.8 : 1;
  for (const [style, path] of e.byProduct) {
    ctx.strokeStyle = "rgba(14,10,6,.85)";
    ctx.lineWidth = (pp + 2.2) / s;
    ctx.stroke(path);
    ctx.strokeStyle = style.color;
    ctx.lineWidth = pp / s;
    ctx.stroke(path);
    if (o.Rpx >= 10) { // beads along the pipe, close in
      ctx.strokeStyle = "rgba(255,248,225,.85)";
      ctx.lineWidth = (pp * 0.45) / s;
      ctx.setLineDash([0.01 / s, (pp * 3.2) / s]);
      ctx.stroke(path);
      ctx.setLineDash([]);
    }
  }
  ctx.globalAlpha = 1;
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** The pipeline (preferred) or power line within a few px of (x, y) km. */
export function hitEnergy(e, x, y, s) {
  if (!e) return null;
  const tol = 5 / s;
  let best = null, bestD = Infinity;
  for (const list of [e.pipes, e.power]) {
    for (const it of list) {
      const [x0, y0, x1, y1] = it.bbox;
      if (x < x0 - tol || x > x1 + tol || y < y0 - tol || y > y1 + tol) continue;
      for (const p of it.f.parts) for (let k = 2; k < p.length; k += 2) {
        const d = segDist(x, y, p[k - 2], p[k - 1], p[k], p[k + 1]);
        if (d < tol && d < bestD) { bestD = d; best = it; }
      }
    }
    if (best) return best; // a pipeline wins over a power line under the pointer
  }
  return best;
}

export function energyTip(it, data) {
  const f = it.f;
  const muted = (t) => `<span class="muted">${t}</span>`;
  const when = f.mapped?.[0] ? (f.mapped[0] === f.mapped[1] ? f.mapped[0] : `${f.mapped[0]}–${f.mapped[1]}`) : "";
  const lines = it.kind === "pipe"
    ? [`<b>${esc(it.style.label)}</b>`, [f.underground ? "Underground" : "Above ground", f.lines > 1 ? `${f.lines} pipes side by side` : ""].filter(Boolean).join(" · ")]
    : [`<b>Power line</b>`, [f.underwater ? "Underwater" : "", f.lines > 1 ? `${f.lines} lines side by side` : ""].filter(Boolean).join(" · ")];
  if (when) lines.push(`Mapped ${esc(when)} (CanVec 1:250 000): a historical record, not today's network`);
  lines.push(muted(esc(data?.note || "")));
  return lines.filter(Boolean).join("<br>");
}

/** Key rows for the layer key box: [{color, label, dash?}] */
export function energyKey(data) {
  const yrs = data?.mapped ? ` (mapped ${data.mapped[0]}–${data.mapped[1]})` : "";
  return {
    title: `Pipelines & power lines${yrs}`,
    rows: [...Object.values(PIPE_STYLE).map((st) => ({ color: st.color, label: `${st.key} pipeline` })), { color: POWER, label: "Power line", dash: true }],
    note: "Historical CanVec mapping: newer lines are missing.",
  };
}
