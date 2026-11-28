// Islands: Canada's largest islands get their name on the map; well-known small islands too small for the 25 km
// hexes (the Toronto Islands, Wolfe, Pelee, Grand Manan, Sable, Fogo…) are drawn as a little island at their real
// position (on the nearest water when the map shows land there), sized by area. Hover one for its area, population and
// a fact (islands.json). Part of the "Islands" switch in the Map menu.
import { esc } from "../../format.js";
import { LANG, t as tr } from "../../i18n.js";

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt = (n) => Number(n).toLocaleString(LANG === "fr" ? "fr-CA" : "en-CA", { maximumFractionDigits: n < 10 ? 1 : 0 });
const hash = (s) => { let h = 2166136261; for (const ch of String(s)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return (h >>> 0) / 4294967296; };

export function install(app) {
  const R = app.w.grid.R;
  let on = true, data = null, loading = false, placed = [];
  const ensure = () => {
    if (data || loading) return;
    loading = true;
    app.loadData("islands").then((d) => { data = d; app.invalidate(); }, () => {}).finally(() => { loading = false; });
  };
  const name = (i) => (LANG === "fr" && i.name_fr) || i.name;

  // A small island: an irregular outline (fixed per island), a sand rim, grass, a few trees and, if people live
  // there, a few houses.
  function island(ctx, i, x, y, r, s) {
    const n = 11, pts = [];
    for (let k = 0; k < n; k++) {
      const a = (k / n) * TAU, rr = r * (0.7 + 0.45 * hash(i.id + k)) * (k % 2 ? 1 : 0.9);
      pts.push([x + Math.cos(a) * rr * 1.35, y + Math.sin(a) * rr * 0.8]);
    }
    const path = new Path2D();
    path.moveTo((pts[0][0] + pts[n - 1][0]) / 2, (pts[0][1] + pts[n - 1][1]) / 2);
    for (let k = 0; k < n; k++) { const p = pts[k], q = pts[(k + 1) % n]; path.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2); }
    ctx.save();
    ctx.translate(r * 0.12, r * 0.15); ctx.fillStyle = "rgba(10,40,70,.25)"; ctx.fill(path); // shadow in the water
    ctx.restore();
    ctx.lineWidth = r * 0.5; ctx.strokeStyle = "rgba(220,236,245,.35)"; ctx.stroke(path); // surf
    ctx.fillStyle = "#e3d3a2"; ctx.fill(path); // beach
    ctx.save(); ctx.translate(x, y); ctx.scale(0.8, 0.8); ctx.translate(-x, -y);
    ctx.fillStyle = i.prov === "NU" || i.prov === "NT" || i.prov === "YT" ? "#a9a88e" : "#6f9a4e"; ctx.fill(path);
    ctx.restore();
    const big = r * s > 7;
    if (big && !(i.prov === "NU" || i.prov === "NT")) {
      for (let k = 0; k < 3; k++) {
        const tx = x + (hash(i.id + "t" + k) - 0.5) * r * 1.4, ty = y + (hash(i.id + "u" + k) - 0.5) * r * 0.6;
        ctx.fillStyle = "#3f6b37"; ctx.beginPath(); ctx.arc(tx, ty - r * 0.12, r * 0.18, 0, TAU); ctx.fill();
      }
    }
    if (big && i.population > 50) {
      for (let k = 0; k < Math.min(3, 1 + Math.floor(Math.log10(i.population))); k++) {
        const hx = x + (k - 1) * r * 0.42, hy = y + r * 0.18;
        ctx.fillStyle = "#f2ece0"; ctx.fillRect(hx - r * 0.1, hy - r * 0.12, r * 0.2, r * 0.14);
        ctx.fillStyle = ["#b0453a", "#4a5a78", "#7a5236"][k]; ctx.beginPath(); ctx.moveTo(hx - r * 0.13, hy - r * 0.12); ctx.lineTo(hx, hy - r * 0.24); ctx.lineTo(hx + r * 0.13, hy - r * 0.12); ctx.fill();
      }
    }
  }
  function label(ctx, text, x, y, s, size, italic = true) {
    ctx.font = `${italic ? "italic " : ""}${size}px Georgia, "Times New Roman", serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.lineWidth = 3 / s; ctx.strokeStyle = "rgba(15,30,45,.75)";
    ctx.save(); ctx.translate(x, y); ctx.scale(1 / s, 1 / s);
    ctx.lineWidth = 3; ctx.strokeText(text, 0, 0);
    ctx.fillStyle = "#f4efe0"; ctx.fillText(text, 0, 0);
    const w = ctx.measureText(text).width;
    ctx.restore();
    return w / s;
  }

  app.registerStaticLayer({
    id: "islands", z: 61, minRpx: 1.5,
    visible: () => on,
    sig: () => (data ? `v1|${LANG}` : "none"),
    draw(ctx, vp, w, o) {
      ensure();
      placed = [];
      if (!data) return;
      const s = vp.s, Rpx = o.Rpx;
      for (const i of data.islands) {
        const large = i.kind === "large";
        // large islands: a name from far out (the biggest first), small ones from closer in
        const minRpx = large ? (i.area_km2 > 30000 ? 1.5 : i.area_km2 > 8000 ? 3 : 5) : i.drawn ? 8 : 14;
        if (Rpx < minRpx) continue;
        const x = i.drawn ? i.dx : i.x, y = i.drawn ? i.dy : i.y;
        if (x < vp.x0 - 60 || x > vp.x1 + 60 || y < vp.y0 - 60 || y > vp.y1 + 60) continue;
        let r = 0;
        if (i.drawn) {
          r = clamp(Math.sqrt(i.area_km2 || 20) * 0.35, 1.4, R * 0.45); // km, symbolic: never smaller than a few px
          r = Math.max(r, 9 / s);
          island(ctx, i, x, y, r, s);
        }
        const size = large ? clamp(9 + Math.log10(i.area_km2) * 1.6, 11, 18) : 11;
        const ly = i.drawn ? y + r * 0.8 + 9 / s : y;
        // skip a name that would overlap one already written (the bigger islands come first)
        ctx.font = `italic ${size}px Georgia, serif`;
        const tw = ctx.measureText(name(i)).width / s, th = size / s;
        const clash = placed.some((q) => q.lw && Math.abs(q.lx - x) < (q.lw + tw) / 2 && Math.abs(q.ly - ly) < (q.lh + th) * 0.6);
        const lw = (!i.drawn || Rpx >= 12) && !clash ? label(ctx, name(i), x, ly, s, size) : 0;
        placed.push({ i, x, y, r: Math.max(r * 1.3, 8 / s), lx: x, ly, lw, lh: size / s });
      }
    },
    hit(x, y) {
      for (let k = placed.length - 1; k >= 0; k--) {
        const p = placed[k];
        if (Math.hypot(x - p.x, y - p.y) < p.r && p.i.drawn) return p;
        if (p.lw && Math.abs(x - p.lx) < p.lw / 2 && Math.abs(y - p.ly) < p.lh * 0.7) return p;
      }
      return null;
    },
    tooltip(p) {
      const i = p.i;
      const pop = i.population == null ? tr("population not published") : i.population === 0 ? tr("no permanent residents")
        : `${tr("population")} ${fmt(i.population)}${i.population_year ? ` (${i.population_year})` : ""}`;
      return `<b>${esc(name(i))}</b> <span class="muted">${esc(i.prov || "")}</span><br>` +
        (i.area_km2 ? `${fmt(i.area_km2)} km² · ` : "") + `${esc(pop)}<br>` +
        (i.area_note || i.population_note ? `<span class="muted">${esc([i.area_note, i.population_note].filter(Boolean).join("; "))}</span><br>` : "") +
        `${esc((LANG === "fr" && i.fact_fr) || i.fact || "")}` +
        (i.drawn && i.kind === "notable" ? `<br><span class="muted">${esc(tr("Too small for the map's 25 km hexes: drawn as a symbol near its real position."))}</span>` : "");
    },
  });

  app.ui.addMapToggle({
    id: "islands", label: "Islands", icon: "w-landmark", default: true,
    title: "Canada's largest islands named, well-known small islands drawn, with area, population and a fact",
    get: () => on,
    set: (v) => { on = !!v; app.invalidate(); },
  });
}
