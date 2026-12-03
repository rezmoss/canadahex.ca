// Places: every town, village, hamlet and First Nations reserve (places.json, pipeline/build/places.py), at its real
// point, with its name and population. Towns (1,000+, the 2021 population centres) have real tiles (ext/citytiles)
// and a dot and name; villages a cluster of cartoon houses (more houses for more people), hamlets one to three,
// reserves the same with a small flag. A place with no road (fly-in or boat-in) gets a small plane by its name.
// Bigger places show from farther out; zoomed in close every place is named, unless a name would overlap a city
// banner or a bigger place's name (it shows a little closer). A place that lies inside a city's tiles (a
// neighbourhood or a former village swallowed by the city) is named only up close. Every place is in search.
// "Places" switch in the Map menu.
//
// Drawn as a screen-space overlay after the banners (z ≥ 100), so it can see where this frame's banners went
// (app.bannerHits); a static layer with no drawing of its own gives the hover tooltip and click.
import { esc } from "../../format.js";
import { LANG, t as tr } from "../../i18n.js";

const TAU = Math.PI * 2;
const SERIF = 'Georgia, "Times New Roman", serif';
// one formatter (toLocaleString makes a new one per call: slow over the ~40,000 places)
const NF = new Intl.NumberFormat(LANG === "fr" ? "fr-CA" : "en-CA");
const fmt = (n) => NF.format(Number(n));
const KIND = { TOWN: 0, VILLAGE: 1, HAMLET: 2, RESERVE: 3 };
const MIN_RPX = 8;
// Zoom (hex radius in css px) from which a place is drawn: by population (unknown counts as a hamlet).
function minRpxFor(p) {
  const pop = p.pop ?? 0;
  if (p.inCity) return 900; // a neighbourhood: only well inside the city
  if (pop >= 30000) return 8;
  if (pop >= 10000) return 12;
  if (pop >= 4000) return 18;
  if (pop >= 1000) return 26;
  if (pop >= 200) return 45;
  if (pop >= 50) return 70;
  return 100;
}
const style = (pop) => (pop >= 30000 ? { size: 12, weight: 600, r: 3.6, big: true }
  : pop >= 10000 ? { size: 11, weight: 500, r: 3, big: false }
  : pop >= 1000 ? { size: 10, weight: 400, r: 2.4, big: false } : { size: 9.5, weight: 400, r: 2, big: false });
const hash = (s, k) => { let h = 2166136261 ^ k; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return (h >>> 0) / 4294967296; };
const ROOFS = ["#b5523d", "#7d5a42", "#5b6274", "#c07a45", "#4f5d70", "#8e3f35"];
const WALLS = ["#f3ead6", "#efe6d2", "#e6dcc3", "#f1e4cc", "#dfe5e7"];

export function install(app) {
  let on = true, data = null, loading = false, placed = [];
  const widths = new Map(); // "font|name" → px
  const SRC = {
    pc: () => tr("Population centre, 2021 Census"),
    csd: () => tr("2021 Census (municipality or reserve)"),
    dpl: () => tr("2021 Census (designated place)"),
    est: () => tr("estimated from the 2021 dwellings within 1.5 km"),
  };
  const ensure = () => {
    if (data || loading) return;
    loading = true;
    app.loadData("places").then((d) => {
      if (!d) return;
      const C = d.columns;
      const col = Object.fromEntries(C.map((c, k) => [c, k]));
      const banner = new Set((app.data.cities || []).map((c) => String(c.id)));
      const list = d.places.map((r) => {
        const p = Object.fromEntries(C.map((c, k) => [c, r[k]]));
        p.inCity = !!p.city && p.src !== "pc"; // inside a city's or town's tiles
        p.banner = p.src === "pc" && p.city != null && banner.has(String(p.city)); // the city's own banner is here
        p.minRpx = minRpxFor(p);
        return p;
      });
      // a 50 km grid of the places (each cell keeps the list order: biggest first), so a frame only looks at the view
      const grid = new Map();
      list.forEach((p, k) => {
        p.rank = k;
        const key = Math.floor(p.x / 50) * 4096 + Math.floor(p.y / 50);
        let c = grid.get(key);
        if (!c) grid.set(key, (c = []));
        c.push(p);
      });
      data = { ...d, list, grid };
      void col;
      app.search?.addEntries?.(list.filter((p) => !p.banner).map((p) => ({
        kind: "place", name: p.name, pop: p.pop || 0, full: `${p.prov} ${p.term || ""}`,
        sub: `${tr(p.kind === KIND.RESERVE ? "Reserve" : "Place")} · ${p.prov}${p.pop ? ` · ${fmt(p.pop)}` : ""}`,
        pick: () => { if (!on) { on = true; app.requestDraw(); } fly(p); },
      })));
      app.requestDraw();
    }, () => {}).finally(() => { loading = false; });
  };
  // The list (~0.5 MB compressed) is not needed for the first frame: it loads a moment after start (search needs it
  // before the map is zoomed in), or at once when the view reaches a zoom where places show, or the search box is used.
  setTimeout(ensure, 2500);
  document.getElementById("search-input")?.addEventListener("focus", ensure, { once: true });
  const fly = (p) => app.flyTo(p.x, p.y, Math.max(app.cam.scale, p.minRpx * 1.6 / app.w.grid.R));
  const width = (ctx, font, text) => {
    const k = font + "|" + text;
    let v = widths.get(k);
    if (v == null) { ctx.font = font; v = ctx.measureText(text).width; widths.set(k, v); }
    return v;
  };

  // A cluster of houses around (px, py): screen px; n houses of size u. A house that would stand in a lake or the sea
  // (by the real geography) is moved onto land nearer the point, or left out; cached per place and zoom step.
  const spots = new Map(); // "id|step|geoVersion" → [[dx, dy] css px]
  function houseSpots(p, n, u, cam) {
    const key = `${p.id}|${Math.round(u * 4)}|${app.realGeo?.version?.() ?? 0}`;
    let out = spots.get(key);
    if (out) return out;
    const spread = u * (0.9 + Math.sqrt(n) * 0.9);
    const s = cam.scale;
    const wet = (dx, dy) => !!app.realGeo?.isWater?.(p.x + dx / s, p.y + dy / s);
    out = [];
    for (let k = 0; k < n; k++) {
      const a = hash(p.id, k) * TAU, d = Math.sqrt(hash(p.id, k + 50)) * spread;
      let dx = Math.cos(a) * d, dy = Math.sin(a) * d * 0.7;
      let f = 1;
      while (f > 0.1 && wet(dx * f, dy * f)) f -= 0.3;
      if (f <= 0.1) { if (k === 0) out.push([0, 0]); continue; } // the place's own point stays, even on a shore
      out.push([dx * f, dy * f]);
    }
    if (spots.size > 4000) spots.clear();
    spots.set(key, out);
    return out;
  }
  function houses(ctx, p, px, py, n, u, cam) {
    const pts = houseSpots(p, n, u, cam).map(([dx, dy]) => [px + dx, py + dy]);
    pts.sort((a, b) => a[1] - b[1]);
    for (let k = 0; k < pts.length; k++) {
      const [x, y] = pts[k];
      const w = u * (0.9 + hash(p.id, k + 90) * 0.4), h = w * 0.62;
      ctx.fillStyle = "rgba(30,26,20,.25)";
      ctx.fillRect(x - w / 2 + 1, y - h + 2, w, h);
      ctx.fillStyle = WALLS[Math.floor(hash(p.id, k + 7) * WALLS.length)];
      ctx.fillRect(x - w / 2, y - h, w, h);
      ctx.beginPath();
      ctx.moveTo(x - w * 0.62, y - h);
      ctx.lineTo(x, y - h - w * 0.55);
      ctx.lineTo(x + w * 0.62, y - h);
      ctx.closePath();
      ctx.fillStyle = ROOFS[Math.floor(hash(p.id, k + 13) * ROOFS.length)];
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = "rgba(40,32,24,.7)";
      ctx.stroke();
      ctx.strokeRect(x - w / 2, y - h, w, h);
    }
  }
  function flag(ctx, x, y, u) {
    ctx.strokeStyle = "rgba(40,32,24,.9)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - u * 2.2); ctx.stroke();
    ctx.fillStyle = "#c8432f";
    ctx.beginPath(); ctx.moveTo(x, y - u * 2.2); ctx.lineTo(x + u * 1.1, y - u * 1.85); ctx.lineTo(x, y - u * 1.5); ctx.fill();
  }
  function plane(ctx, x, y, s) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-0.6);
    ctx.fillStyle = "#e9eef3";
    ctx.strokeStyle = "rgba(20,24,30,.8)";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(s, 0); ctx.lineTo(-s, -s * 0.18); ctx.lineTo(-s, s * 0.18); ctx.closePath();
    ctx.moveTo(s * 0.2, 0); ctx.lineTo(-s * 0.25, -s * 0.9); ctx.lineTo(-s * 0.45, -s * 0.9); ctx.lineTo(-s * 0.2, 0);
    ctx.lineTo(-s * 0.45, s * 0.9); ctx.lineTo(-s * 0.25, s * 0.9); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  app.registerOverlay({
    id: "towns", z: 105, space: "screen",
    draw(ctx, cam) {
      placed = [];
      const Rpx = app.w.grid.R * cam.scale;
      if (on && !data && Rpx >= MIN_RPX) ensure();
      if (!on || !data) return;
      if (Rpx < MIN_RPX) return;
      const boxes = (app.bannerHits?.() || []).map((b) => ({ x0: b.x - 3, y0: b.y - 3, x1: b.x + b.w + 3, y1: b.y + b.h + 3 }));
      const W = cam.w, H = cam.h;
      const [wx0, wy0] = cam.toWorld(-150, -40), [wx1, wy1] = cam.toWorld(W + 40, H + 60);
      ctx.lineJoin = "round"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
      const u = Math.max(4.5, Math.min(12, cam.scale * 0.32)); // house size, css px
      const cand = [];
      for (let gx = Math.floor(wx0 / 50); gx <= Math.floor(wx1 / 50); gx++) {
        for (let gy = Math.floor(wy0 / 50); gy <= Math.floor(wy1 / 50); gy++) {
          for (const p of data.grid.get(gx * 4096 + gy) || []) if (Rpx >= p.minRpx) cand.push(p);
        }
      }
      cand.sort((a, b) => a.rank - b.rank);
      for (const p of cand) { // biggest first, so they win the label space
        if (Rpx < p.minRpx || p.banner) continue;
        if (p.x < wx0 || p.x > wx1 || p.y < wy0 || p.y > wy1) continue;
        const [px, py] = cam.toScreen(p.x, p.y);
        const st = style(p.pop ?? 0);
        // the glyph: houses for villages, hamlets and reserves (towns have their tiles)
        const glyph = !p.inCity && p.kind !== KIND.TOWN && Rpx >= 55;
        const n = p.kind === KIND.VILLAGE ? Math.max(4, Math.min(12, Math.round((p.pop || 300) / 70)))
          : Math.max(1, Math.min(3, Math.round((p.pop || 20) / 40)));
        const font = `${p.kind === KIND.RESERVE ? "italic " : ""}${st.weight} ${st.size}px ${SERIF}`;
        const tw = width(ctx, font, p.name);
        const r = glyph ? u * (1.2 + Math.sqrt(n) * 0.9) : st.r;
        const lx = px + r + 4;
        const box = { x0: px - r - 2, y0: py - Math.max(st.size * 0.7, r), x1: lx + tw + (p.road === 0 ? 14 : 2), y1: py + Math.max(st.size * 0.7, r * 0.6) };
        const hitsBox = (b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0;
        let named = !boxes.some(hitsBox);
        if (!named) {
          // no room for the name: the glyph or dot alone when zoomed well in (if it is clear), else nothing
          const dot = { x0: px - r - 1, y0: py - r - 1, x1: px + r + 1, y1: py + r + 1 };
          if (Rpx < 40 || boxes.some((b) => dot.x0 < b.x1 && dot.x1 > b.x0 && dot.y0 < b.y1 && dot.y1 > b.y0)) continue;
          boxes.push(dot);
        } else boxes.push(box);
        if (p.inCity) {
          // a neighbourhood: a district name in small spaced capitals, centred on its point, no dot
          if (!named) continue;
          ctx.save();
          ctx.font = `600 9px ${SERIF}`;
          ctx.textAlign = "center";
          if ("letterSpacing" in ctx) ctx.letterSpacing = "1.5px";
          const txt = p.name.toUpperCase();
          ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,252,240,.8)"; ctx.strokeText(txt, px, py);
          ctx.fillStyle = "rgba(70,60,48,.9)"; ctx.fillText(txt, px, py);
          ctx.restore();
          placed.push({ p, px, py, r: 6, lx1: px + tw / 2, lh: 6 });
          continue;
        }
        if (glyph) {
          houses(ctx, p, px, py, n, u, cam);
          if (p.kind === KIND.RESERVE) flag(ctx, px + r * 0.6, py - u * 0.2, u);
        } else {
          ctx.beginPath(); ctx.arc(px, py, st.r, 0, TAU);
          ctx.fillStyle = "#fbf7ec"; ctx.fill();
          ctx.lineWidth = 1.3; ctx.strokeStyle = "rgba(40,36,30,.9)"; ctx.stroke();
          if (st.big) { ctx.beginPath(); ctx.arc(px, py, st.r * 0.42, 0, TAU); ctx.fillStyle = "rgba(40,36,30,.9)"; ctx.fill(); }
        }
        if (named) {
          ctx.font = font;
          ctx.lineWidth = 3; ctx.strokeStyle = "rgba(20,24,20,.72)"; ctx.strokeText(p.name, lx, py);
          ctx.fillStyle = p.kind === KIND.RESERVE ? "#f3e3c8" : "#f6f1e4"; ctx.fillText(p.name, lx, py);
          if (p.road === 0) plane(ctx, lx + tw + 8, py, 5);
        }
        placed.push({ p, px, py, r: r + 3, lx1: named ? lx + tw + (p.road === 0 ? 14 : 0) : px, lh: st.size * 0.6 });
      }
    },
  });

  // Hover and click: hit-test what the overlay drew last frame (world km in, screen px compared).
  app.registerStaticLayer({
    id: "towns", z: 0, minRpx: MIN_RPX,
    visible: () => on && !!data,
    draw() {},
    hit(x, y) {
      // (in the places' screen positions as drawn: the canvas may be slid by a pan since)
      const [sx, sy] = app.topShift?.() || [0, 0];
      const [px, py] = app.cam.toScreen(x, y), mx = px - sx, my = py - sy;
      for (let k = placed.length - 1; k >= 0; k--) {
        const q = placed[k];
        if (Math.hypot(mx - q.px, my - q.py) < q.r) return q.p;
        if (mx >= q.px && mx <= q.lx1 && Math.abs(my - q.py) < q.lh) return q.p;
      }
      return null;
    },
    tooltip(p) {
      const pop = p.pop == null ? esc(tr("population not published"))
        : `${esc(tr("population"))} ${p.src === "est" ? "≈ " : ""}${fmt(p.pop)} <span class="muted">(${esc(SRC[p.src]?.() || "")})</span>`;
      const road = p.road === 0 ? tr("No road: reached by air or water")
        : p.road === 2 ? tr("Winter road only") : "";
      const city = p.inCity ? (app.cityById?.get(p.city)?.name || "") : "";
      return `<b>${esc(p.name)}</b> <span class="muted">${esc(tr(p.term || ""))} · ${esc(p.prov || "")}</span><br>${pop}` +
        (road ? `<br>${esc(road)}` : "") +
        (city ? `<br><span class="muted">${esc(tr("Inside"))} ${esc(city)}</span>` : "") +
        `<br><span class="muted">${esc(tr("Canadian Geographical Names Database; 2021 Census"))}</span>`;
    },
    click(p) { fly(p); return true; },
  });

  app.ui.addMapToggle({
    id: "towns", label: "Places", icon: "w-landmark", default: true,
    title: "Every town, village, hamlet and First Nations reserve, at its real place, with its population",
    get: () => on,
    set: (v) => { on = !!v; app.requestDraw(); },
  });
}
