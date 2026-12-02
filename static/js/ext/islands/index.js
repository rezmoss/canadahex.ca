// Islands: Canada's largest islands get their name on the map; well-known small islands too small for the 25 km
// hexes (the Toronto Islands, Wolfe, Pelee, Grand Manan, Sable, Fogo…) are drawn with their real outline (islands.json
// shape: Statistics Canada rings), enlarged by the island's own factor so the longest side is about 40% of a hex width,
// and placed on the water nearest their real position (the builder checks the whole shape is clear of the land hexes).
// Zoomed far out a shape is kept at least a few px long. Hover one for its area, population and a fact. Part of the
// "Islands" switch in the Map menu.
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

  // A small island's real outline: rings relative to its centroid (km), smoothed once (Chaikin) into a Path2D at
  // scale 1; drawn with a transform (anchor, enlargement).
  const shapes = new Map();
  function shapePath(i) {
    let P = shapes.get(i.id);
    if (P) return P;
    P = new Path2D();
    for (const flat of i.shape.rings) {
      let pts = [];
      for (let k = 0; k + 1 < flat.length; k += 2) pts.push([flat[k], flat[k + 1]]);
      for (let it = 0; it < 2 && pts.length >= 3; it++) {
        const q = [];
        for (let k = 0; k < pts.length; k++) {
          const a = pts[k], b = pts[(k + 1) % pts.length];
          q.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]], [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
        }
        pts = q;
      }
      pts.forEach((p, k) => (k ? P.lineTo(p[0], p[1]) : P.moveTo(p[0], p[1])));
      P.closePath();
    }
    shapes.set(i.id, P);
    return P;
  }
  const maxY = (i) => { let m = 0; for (const f of i.shape.rings) for (let k = 1; k < f.length; k += 2) m = Math.max(m, f[k]); return m; };
  const north = (i) => i.prov === "NU" || i.prov === "NT" || i.prov === "YT";
  // The enlargement at this zoom: the island's own factor, more when it would be under MIN_PX long on screen.
  const MIN_PX = 16;
  const scaleOf = (i, s) => Math.min(i.shape.k * 2.5, Math.max(i.shape.k, MIN_PX / (i.shape.len_km * s)));
  function drawShape(ctx, i, x, y, k, s) {
    const P = shapePath(i);
    ctx.save();
    ctx.translate(x, y); ctx.scale(k, k);
    const px = 1 / (s * k); // one css px in shape units
    ctx.save(); ctx.translate(0.6 * px, 0.9 * px); ctx.fillStyle = "rgba(10,40,70,.28)"; ctx.fill(P, "evenodd"); ctx.restore(); // shadow
    // Strokes give thin islands (a sandbar like the Toronto Islands, a string of islets) some body: a beach at least
    // ~5 px wide with a green core, whatever the real width.
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.lineWidth = 8 * px; ctx.strokeStyle = "rgba(220,236,245,.3)"; ctx.stroke(P); // surf
    ctx.lineWidth = 5 * px; ctx.strokeStyle = "#e3d3a2"; ctx.stroke(P); // beach
    ctx.fillStyle = "#e3d3a2"; ctx.fill(P, "evenodd");
    const land = north(i) ? "#a9a88e" : "#6f9a4e";
    ctx.lineWidth = 2 * px; ctx.strokeStyle = land; ctx.stroke(P);
    ctx.save(); ctx.clip(P, "evenodd");
    ctx.fillStyle = land; ctx.fill(P, "evenodd");
    ctx.lineWidth = 2.4 * px; ctx.strokeStyle = "rgba(227,211,162,.9)"; ctx.stroke(P); // sand inside the shoreline
    ctx.restore();
    ctx.restore();
  }

  // A small island without an outline: an irregular blob (fixed per island), a sand rim, grass, a few trees and, if
  // people live there, a few houses.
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
    sig: () => (data ? `v2|${LANG}` : "none"),
    draw(ctx, vp, w, o) {
      ensure();
      placed = [];
      if (!data) return;
      const s = vp.s, Rpx = o.Rpx;
      // Zoomed in to the real geography (ext/geo) islands are at their true place: a small island with an outline is
      // drawn there at its real size (the national 1:1,000,000 coastline leaves out the smallest ones, such as the
      // Toronto Islands), the others already are on the map and only get their name.
      const real = !!app.realGeo?.active(Rpx);
      for (const i of data.islands) {
        const large = i.kind === "large";
        // large islands: a name from far out (the biggest first), small ones from closer in
        const minRpx = large ? (i.area_km2 > 30000 ? 1.5 : i.area_km2 > 8000 ? 3 : 5) : i.drawn ? 8 : 14;
        if (Rpx < minRpx) continue;
        const moved = i.drawn && !real;
        const realAt = real && i.shape?.real ? i.shape.real : null;
        const x = moved ? i.dx : realAt ? realAt[0] : i.x, y = moved ? i.dy : realAt ? realAt[1] : i.y;
        if (x < vp.x0 - 60 || x > vp.x1 + 60 || y < vp.y0 - 60 || y > vp.y1 + 60) continue;
        let r = 0, below = null;
        if (realAt) {
          drawShape(ctx, i, x, y, 1, s);
          r = i.shape.len_km / 2;
          below = maxY(i);
        } else if (real) {
          r = clamp(Math.sqrt(i.area_km2 || 1) * 0.4, 0.4, R * 2);
        } else if (i.drawn && i.shape) {
          const k = scaleOf(i, s);
          drawShape(ctx, i, x, y, k, s);
          r = (i.shape.len_km * k) / 2;
          below = maxY(i) * k;
        } else if (i.drawn) {
          r = clamp(Math.sqrt(i.area_km2 || 20) * 0.35, 1.4, R * 0.45); // km, symbolic: never smaller than a few px
          r = Math.max(r, 9 / s);
          island(ctx, i, x, y, r, s);
        }
        const size = large ? clamp(9 + Math.log10(i.area_km2) * 1.6, 11, 18) : 11;
        const ly = !moved && !realAt ? y : below != null ? y + below + 9 / s : y + r * 0.8 + 9 / s;
        // skip a name that would overlap one already written (the bigger islands come first)
        ctx.font = `italic ${size}px Georgia, serif`;
        const tw = ctx.measureText(name(i)).width / s, th = size / s;
        const clash = placed.some((q) => q.lw && Math.abs(q.lx - x) < (q.lw + tw) / 2 && Math.abs(q.ly - ly) < (q.lh + th) * 0.6);
        const lw = (!i.drawn || real || Rpx >= 12) && !clash ? label(ctx, name(i), x, ly, s, size) : 0;
        placed.push({ i, x, y, r: Math.max(r * 1.3, 8 / s), lx: x, ly, lw, lh: size / s, real });
      }
    },
    hit(x, y) {
      for (let k = placed.length - 1; k >= 0; k--) {
        const p = placed[k];
        if (Math.hypot(x - p.x, y - p.y) < p.r && (p.i.drawn || p.real)) return p;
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
        (p.real ? "" : i.drawn && i.shape ? `<br><span class="muted">${esc(i.shape.k > 1.05
          ? tr("Too small for the map's 25 km hexes: its real outline, drawn larger, on the water nearest its real position.")
          : tr("Its real outline, on the water nearest its real position."))}${i.shape.moved_km >= 1 ? ` (${fmt(i.shape.moved_km)} km ${esc(tr("from it"))})` : ""}</span>`
        : i.drawn && i.kind === "notable" ? `<br><span class="muted">${esc(tr("Too small for the map's 25 km hexes: drawn as a symbol near its real position."))}</span>` : "");
    },
  });

  app.ui.addMapToggle({
    id: "islands", label: "Islands", icon: "w-landmark", default: true,
    title: "Canada's largest islands named, well-known small islands drawn, with area, population and a fact",
    get: () => on,
    set: (v) => { on = !!v; app.invalidate(); },
  });
}
