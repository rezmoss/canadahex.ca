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
export function hitIndigenous(e, x, y, Rpx, s, grid) {
  if (!e) return null;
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
      { swatches: SHARE_ALPHA.map((a) => ({ color: IND_STYLE.reserve.color, alpha: a })), label: "Share of the hex covered: under 20% … 80% or more" },
      { diamond: true, color: IND_STYLE.reserve.color, label: "A parcel" },
    ],
    note: "Dashed outline: hexes at least half covered (generalised, not a boundary). Not a map of Indigenous territories, rights or title.",
  };
}
