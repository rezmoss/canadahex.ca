// Indigenous lands (indigenous.json, CLSS): hexes tinted by the share of their area in reserves or in lands under
// modern agreements, an outline around each group's hexes, and a dot for every parcel (most reserves are far smaller
// than a hex) once the map is zoomed in. Hover a dot for the parcel, a tinted hex for the parcels in it.
import { esc, int } from "../../format.js";

export const IND_STYLE = {
  reserve: { color: "#e2703f", label: "Reserves and other First Nations lands" },
  agreement: { color: "#36c6cf", label: "Lands under land claim and self-government agreements" },
};
const MIN_SHARE = 0.03; // hexes with less than this covered are not tinted (their parcels still get a marker)
const OUTLINE_SHARE = 0.5; // only hexes at least half covered get the group outline
export const SHARE_ALPHA = [0.1, 0.22, 0.34, 0.46, 0.58]; // tint by share: <20%, 20–40%, … ≥80%
const DOT_RPX = 3; // markers from the national view in: most reserves are only visible as markers

const TYPE_NAME = {
  IR: "Indian reserve", IL: "Kanesatake interim land base", SHL: "Sechelt band land", IOL: "Inuit Owned Land", INV: "Inuvialuit land",
  GWN: "Gwich'in land", STU: "Sahtu land", TLC: "Tłı̨chǫ land", YFN: "Yukon First Nations settlement land",
  CRN: "Cree Category IA / Naskapi Category IA-N land", SRN: "Salt River First Nation settlement land",
};
const PROV = { NL: "N.L.", PE: "P.E.I.", NS: "N.S.", NB: "N.B.", QC: "Que.", ON: "Ont.", MB: "Man.", SK: "Sask.", AB: "Alta.", BC: "B.C.", YT: "Y.T.", NT: "N.W.T.", NU: "Nvt." };

// The real outlines (indigenous_shapes.json), for the real map: loaded the first time the layer is drawn there.
const real = { state: "none", byId: null, group: null, ver: 0 };
export const indigenousRealVersion = () => real.ver;
function loadReal(app, e) {
  if (real.state !== "none" || !app?.loadData) return;
  real.state = "loading";
  app.loadData("indigenous_shapes").then((d) => {
    const u = d.unit_km;
    const byId = new Map();
    const group = { reserve: new Path2D(), agreement: new Path2D() };
    const gOf = new Map(e.data.parcels.map((q) => [q.id, q.group]));
    for (const [id, rings] of Object.entries(d.shapes)) {
      const p = new Path2D();
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const a of rings) {
        let x = a[0], y = a[1];
        p.moveTo(x * u, y * u);
        for (let i = 2; i + 1 < a.length; i += 2) {
          x += a[i]; y += a[i + 1];
          p.lineTo(x * u, y * u);
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
        p.closePath();
      }
      byId.set(id, { p, box: [x0 * u, y0 * u, x1 * u, y1 * u] });
      group[gOf.get(id) || "reserve"].addPath(p);
    }
    Object.assign(real, { state: "ready", byId, group, ver: real.ver + 1 });
    app.invalidate?.();
  }, () => { real.state = "failed"; });
}
const probe = (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas")).getContext("2d");

export function prepareIndigenous(w, data) {
  if (!data?.hexes) return null;
  const { grid } = w;
  const C = grid.corners;
  const hexByCell = new Map();
  const bucket = (share) => Math.min(4, Math.floor(share * 5)); // 0..4
  const paths = { reserve: [0, 1, 2, 3, 4].map(() => new Path2D()), agreement: [0, 1, 2, 3, 4].map(() => new Path2D()) };
  for (const [cell, share, group, parcels] of data.hexes) {
    hexByCell.set(cell, { cell, share, group, parcels });
    if (share < MIN_SHARE) continue;
    const x = grid.cx(cell), y = grid.cy(cell);
    const p = paths[group][bucket(share)];
    p.moveTo(x + C[0][0], y + C[0][1]);
    for (let k = 1; k < 6; k++) p.lineTo(x + C[k][0], y + C[k][1]);
    p.closePath();
  }
  // outer edges of each group's tinted hexes
  const edges = { reserve: new Path2D(), agreement: new Path2D() };
  for (const [cell, h] of hexByCell) {
    if (h.share < OUTLINE_SHARE) continue;
    const x = grid.cx(cell), y = grid.cy(cell);
    for (let d = 0; d < 6; d++) {
      const j = grid.neighbour(cell, d);
      const n = j >= 0 ? hexByCell.get(j) : null;
      if (n && n.share >= OUTLINE_SHARE && n.group === h.group) continue;
      edges[h.group].moveTo(x + C[d][0], y + C[d][1]);
      edges[h.group].lineTo(x + C[(d + 1) % 6][0], y + C[(d + 1) % 6][1]);
    }
  }
  const dots = data.parcels.map((q, k) => ({ q, k, x: q.x, y: q.y, r: Math.sqrt(Math.max(q.area_km2 || 0.1, 0.1)) }));
  return { data, paths, edges, hexByCell, dots };
}

export function drawIndigenous(ctx, e, vp, o) {
  if (!e) return;
  const s = vp.s;
  if (o.app?.realGeo?.active(o.Rpx)) {
    // the real map: each parcel's real outline, tinted by group; a marker only for parcels too small to see
    loadReal(o.app, e);
    if (real.state !== "ready") return;
    for (const g of ["agreement", "reserve"]) {
      ctx.globalAlpha = 0.38;
      ctx.fillStyle = IND_STYLE[g].color;
      ctx.fill(real.group[g], "evenodd");
      ctx.globalAlpha = 1;
      ctx.strokeStyle = IND_STYLE[g].color;
      ctx.lineWidth = 1.4 / s;
      ctx.stroke(real.group[g]);
    }
    if (o.Rpx < DOT_RPX) return;
    const pad = 20 / s;
    const rpx = Math.max(1.1, Math.min(3.2, o.Rpx * 0.07));
    for (const d of e.dots) {
      if (d.x < vp.x0 - pad || d.x > vp.x1 + pad || d.y < vp.y0 - pad || d.y > vp.y1 + pad) continue;
      const sh = real.byId.get(d.q.id);
      if (sh && Math.max(sh.box[2] - sh.box[0], sh.box[3] - sh.box[1]) * s >= 10) continue; // its outline shows
      const r = rpx / s;
      ctx.beginPath();
      ctx.moveTo(d.x, d.y - r * 1.25); ctx.lineTo(d.x + r, d.y); ctx.lineTo(d.x, d.y + r * 1.25); ctx.lineTo(d.x - r, d.y);
      ctx.closePath();
      ctx.fillStyle = IND_STYLE[d.q.group]?.color || "#ccc";
      ctx.fill();
      ctx.strokeStyle = "rgba(20,12,6,.85)";
      ctx.lineWidth = 1 / s;
      ctx.stroke();
    }
    return;
  }
  for (const g of ["agreement", "reserve"]) {
    const color = IND_STYLE[g].color;
    e.paths[g].forEach((p, b) => {
      ctx.globalAlpha = SHARE_ALPHA[b];
      ctx.fillStyle = color;
      ctx.fill(p);
    });
  }
  ctx.globalAlpha = 1;
  // a dashed outline round hexes at least half covered: generalised hex coverage, not a boundary
  ctx.lineJoin = "round";
  ctx.setLineDash([4 / s, 3 / s]);
  for (const g of ["agreement", "reserve"]) {
    ctx.strokeStyle = IND_STYLE[g].color;
    ctx.lineWidth = 1.4 / s;
    ctx.stroke(e.edges[g]);
  }
  ctx.setLineDash([]);
  if (o.Rpx < DOT_RPX) return;
  const pad = 20 / s;
  const rpx = Math.max(1.1, Math.min(3.2, o.Rpx * 0.07));
  for (const d of e.dots) {
    if (d.x < vp.x0 - pad || d.x > vp.x1 + pad || d.y < vp.y0 - pad || d.y > vp.y1 + pad) continue;
    const r = (rpx + Math.min(2.5, d.r * 0.08) * Math.min(1, o.Rpx / 10)) / s;
    ctx.beginPath();
    ctx.moveTo(d.x, d.y - r * 1.25);
    ctx.lineTo(d.x + r, d.y);
    ctx.lineTo(d.x, d.y + r * 1.25);
    ctx.lineTo(d.x - r, d.y);
    ctx.closePath();
    ctx.fillStyle = IND_STYLE[d.q.group]?.color || "#ccc";
    ctx.fill();
    ctx.strokeStyle = "rgba(20,12,6,.85)";
    ctx.lineWidth = 1 / s;
    ctx.stroke();
  }
}

/** A parcel dot under the pointer (zoomed in), else the tinted hex. */
export function hitIndigenous(e, x, y, Rpx, s, grid, realMap = false) {
  if (!e) return null;
  if (realMap && real.state === "ready") {
    // the parcel whose real outline holds the point (the smallest one), else a nearby marker
    let best = null, ba = Infinity;
    for (const d of e.dots) {
      const sh = real.byId.get(d.q.id);
      if (!sh) continue;
      const [x0, y0, x1, y1] = sh.box;
      if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      const a = (x1 - x0) * (y1 - y0);
      if (a < ba && probe.isPointInPath(sh.p, x, y, "evenodd")) { ba = a; best = d; }
    }
    if (best) return { kind: "parcel", d: best };
    const tol = 6 / s;
    for (const d of e.dots) if (Math.hypot(d.x - x, d.y - y) < tol) return { kind: "parcel", d };
    return null;
  }
  if (Rpx >= DOT_RPX) {
    let best = null, bd = Infinity;
    const tol = 6 / s;
    for (const d of e.dots) {
      const dd = Math.hypot(d.x - x, d.y - y);
      if (dd < tol && dd < bd) { bd = dd; best = d; }
    }
    if (best) return { kind: "parcel", d: best };
  }
  const cell = grid.cellAt(x, y);
  const h = cell >= 0 ? e.hexByCell.get(cell) : null;
  return h && h.share >= MIN_SHARE ? { kind: "hex", h } : null;
}

const area = (a) => (a == null ? "" : a >= 10 ? `${int(a)} km²` : `${(+a).toFixed(a >= 1 ? 1 : 2)} km²`);
const MOVED = "Its marker is drawn on the nearest land hex: the parcel lies on a shore or islet the hex map shows as water.";
const parcelLine = (q) => `${esc(q.name)} ${`<span class="muted">${esc(TYPE_NAME[q.type] || q.type)}${q.province ? `, ${esc(PROV[q.province] || q.province)}` : ""}${q.area_km2 != null ? ` · ${area(q.area_km2)}` : ""}</span>`}`;

export function indigenousTip(it, data) {
  const muted = (t) => `<span class="muted">${t}</span>`;
  if (it.kind === "parcel") {
    return [`<b>${esc(it.d.q.name)}</b>`, `${esc(TYPE_NAME[it.d.q.type] || it.d.q.type)}${it.d.q.province ? `, ${esc(PROV[it.d.q.province] || it.d.q.province)}` : ""}`,
      it.d.q.area_km2 != null ? `Approximate mapped area: ${area(it.d.q.area_km2)}` : "", it.d.q.moved ? muted(MOVED) : "",
      muted(esc(data?.note || ""))].filter(Boolean).join("<br>");
  }
  const h = it.h;
  const names = h.parcels.map((k) => data.parcels[k]).filter(Boolean);
  return [`<b>About ${Math.round(h.share * 100)}% of this hex</b> ${muted(`is in parcels; mostly ${IND_STYLE[h.group].label.toLowerCase()}`)}`,
    ...names.map(parcelLine), h.parcels.length >= 4 ? muted("(the four largest shares in this hex)") : "",
    muted(esc(data?.note || ""))].filter(Boolean).join("<br>");
}

export function indigenousKey(data) {
  if (!data) return null;
  return {
    title: "Indigenous lands (Canada Lands Survey System)",
    rows: [
      ...Object.values(IND_STYLE).map((st) => ({ color: st.color, label: st.label })),
      { diamond: true, color: IND_STYLE.reserve.color, label: "A parcel too small to see at this zoom" },
    ],
    note: "Each parcel's surveyed outline (simplified to 80 m). Not a map of Indigenous territories, rights or title.",
  };
}
