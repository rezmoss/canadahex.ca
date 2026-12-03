// Wind turbines: every utility-scale turbine in Canada at its real position (wind.json, NRCan's Canadian Wind Turbine
// Database), rotors turning. Zoomed out, one turbine stands for each wind farm (bigger for bigger farms); zoomed in,
// every turbine is drawn (thinned only where they would overlap on screen). Hover for the farm: capacity, turbines,
// model, years. "Wind turbines" switch in the Map menu.
import { esc } from "../../format.js";
import { LANG, t as tr } from "../../i18n.js";

const TAU = Math.PI * 2;
const MIN_RPX = 4, EACH_RPX = 40; // farms from 4, individual turbines from 40 px hex radius
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt = (n, d = 0) => Number(n).toLocaleString(LANG === "fr" ? "fr-CA" : "en-CA", { maximumFractionDigits: d, minimumFractionDigits: d });

export function install(app) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const R = app.w.grid.R;
  let on = true, data = null, loading = false, raf = 0, lastTick = 0, drawn = [];

  function ensure() {
    if (data || loading) return;
    loading = true;
    app.loadData("wind").then((d) => { data = d; app.requestDraw(); }, () => {}).finally(() => { loading = false; });
  }
  const tick = (now) => {
    raf = 0;
    if (!on || document.hidden || !drawn.length || reduce.matches) return;
    if (now - lastTick > 45) { lastTick = now; (app.requestAnim || app.requestDraw)(); }
    raf = requestAnimationFrame(tick);
  };
  const kick = () => { if (!raf) raf = requestAnimationFrame(tick); };
  document.addEventListener("visibilitychange", kick);

  // One turbine, drawn like a city-builder model: a slender tapered white tower lit from the upper left (its right
  // side in shade) on a small concrete pad, a nacelle box with a lit top, a hub, and three long tapered blades turning
  // in a rotor plane turned about 40° from the viewer (so they sweep an ellipse); a soft shadow on the ground.
  const PLANE = Math.cos((40 * Math.PI) / 180);
  function turbine(ctx, x, y, h, ang, k) {
    const H = h * k, base = H * 0.05, top = H * 0.022;
    const hx = x, hy = y - H;
    const L = H * 0.52; // blade length
    // ground: pad and the shadow of the tower and rotor, cast to the lower right
    ctx.fillStyle = "rgba(20,24,20,.20)";
    ctx.beginPath(); ctx.moveTo(x - base, y); ctx.lineTo(x + H * 0.62, y + H * 0.3); ctx.lineTo(x + H * 0.62, y + H * 0.3 + top * 2); ctx.lineTo(x + base, y + base * 0.3); ctx.fill();
    ctx.beginPath(); ctx.ellipse(x + H * 0.66, y + H * 0.31, L * 0.55, L * 0.2, 0.45, 0, TAU); ctx.fillStyle = "rgba(20,24,20,.08)"; ctx.fill();
    ctx.fillStyle = "#c9c6bc"; ctx.beginPath(); ctx.ellipse(x, y, base * 2.2, base * 1.1, 0, 0, TAU); ctx.fill();
    // tower: lit left half, shaded right half
    ctx.fillStyle = "#fbfbf8";
    ctx.beginPath(); ctx.moveTo(x - base, y); ctx.lineTo(x - top, hy); ctx.lineTo(x, hy); ctx.lineTo(x, y); ctx.fill();
    ctx.fillStyle = "#cfd4d8";
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, hy); ctx.lineTo(x + top, hy); ctx.lineTo(x + base, y); ctx.fill();
    ctx.strokeStyle = "rgba(70,80,90,.35)"; ctx.lineWidth = Math.max(H * 0.004, 0.3 * k);
    ctx.beginPath(); ctx.moveTo(x - base, y); ctx.lineTo(x - top, hy); ctx.moveTo(x + base, y); ctx.lineTo(x + top, hy); ctx.stroke();
    // nacelle: a small box seen from the front-left
    const nw = H * 0.09, nh = H * 0.035;
    ctx.fillStyle = "#e9ecee"; ctx.fillRect(hx - nw * 0.35, hy - nh, nw, nh);
    ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.moveTo(hx - nw * 0.35, hy - nh); ctx.lineTo(hx - nw * 0.2, hy - nh * 1.6); ctx.lineTo(hx + nw * 0.8, hy - nh * 1.6); ctx.lineTo(hx + nw * 0.65, hy - nh); ctx.fill();
    ctx.fillStyle = "#c3c9ce"; ctx.fillRect(hx + nw * 0.45, hy - nh, nw * 0.2, nh);
    // rotor, centred on the hub at the nacelle's front (left)
    const cx = hx - nw * 0.42, cy = hy - nh * 0.55;
    const blades = [];
    for (let j = 0; j < 3; j++) {
      const a = ang + (j * TAU) / 3;
      blades.push({ a, depth: Math.sin(a) }); // blades behind the hub drawn first
    }
    blades.sort((p, q) => p.depth - q.depth);
    for (const { a } of blades) {
      const dx = Math.cos(a) * PLANE, dy = Math.sin(a);
      const px = -dy, py = dx; // across the blade
      const w0 = H * 0.022, w1 = H * 0.006;
      ctx.fillStyle = "#fdfdfb";
      ctx.beginPath();
      ctx.moveTo(cx + px * w0, cy + py * w0);
      ctx.quadraticCurveTo(cx + dx * L * 0.3 + px * w0 * 1.3, cy + dy * L * 0.3 + py * w0 * 1.3, cx + dx * L + px * w1, cy + dy * L + py * w1);
      ctx.lineTo(cx + dx * L - px * w1, cy + dy * L - py * w1);
      ctx.lineTo(cx - px * w0 * 0.6, cy - py * w0 * 0.6);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = "rgba(90,100,110,.45)"; ctx.lineWidth = Math.max(H * 0.003, 0.25 * k); ctx.stroke();
    }
    ctx.fillStyle = "#f4f5f6"; ctx.beginPath(); ctx.ellipse(cx, cy, H * 0.018, H * 0.022, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = "#b9c0c6"; ctx.beginPath(); ctx.ellipse(cx - H * 0.008, cy, H * 0.008, H * 0.012, 0, 0, TAU); ctx.fill();
  }

  // The turbine as small pictures, drawn once per size (css px, rounded) and rotor step: 24 steps over the rotor's
  // 120° (its three blades repeat), so a frame copies a picture per turbine instead of drawing ~20 shapes.
  const STEPS = 24;
  const sprites = new Map(); // "H|dpr|step" → canvas
  function sprite(H, dpr, step) {
    const key = `${H}|${dpr}|${step}`;
    let c = sprites.get(key);
    if (c) return c;
    if (sprites.size > 1500) sprites.clear();
    c = document.createElement("canvas");
    // the turbine's box around its foot: the rotor above, the shadow to the lower right
    const L = 0.6 * H + 2, R_ = 1.1 * H + 2, T = 1.65 * H + 2, B = 0.5 * H + 2;
    c.width = Math.ceil((L + R_) * dpr);
    c.height = Math.ceil((T + B) * dpr);
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    turbine(g, L, T, H, (step / STEPS) * (TAU / 3), 1);
    c.ox = L; c.oy = T; c.cw = L + R_; c.ch = T + B;
    sprites.set(key, c);
    return c;
  }
  function turbineFast(ctx, x, y, h, ang, k) {
    const H = Math.max(4, Math.round(h)), dpr = Math.min(2, window.devicePixelRatio || 1);
    const third = TAU / 3;
    const step = Math.floor((((ang % third) + third) % third) / third * STEPS) % STEPS;
    const c = sprite(H, dpr, step), f = (k * h) / H;
    ctx.drawImage(c, x - c.ox * f, y - c.oy * f, c.cw * f, c.ch * f);
  }

  app.registerOverlay({
    id: "wind", z: 58, space: "world", snapshot: false, live: true,
    draw(ctx, cam) {
      drawn = [];
      if (!on) return;
      const s = cam.scale, Rpx = R * s;
      if (Rpx < MIN_RPX) return;
      ensure();
      if (!data) return;
      const x0 = cam.x - cam.w / 2 / s - 2, x1 = cam.x + cam.w / 2 / s + 2, y0 = cam.y - cam.h / 2 / s - 2, y1 = cam.y + cam.h / 2 / s + 30 / s;
      const t = reduce.matches ? 0 : performance.now() / 1000;
      const k = 1 / s; // css px → km
      if (Rpx < EACH_RPX) {
        for (let i = 0; i < data.farms.length; i++) {
          const f = data.farms[i];
          if (f.x < x0 || f.x > x1 || f.y < y0 || f.y > y1) continue;
          const h = clamp(10 + Math.sqrt(f.mw) * 0.8, 12, 24) * clamp(Rpx / 14, 0.75, 1.3);
          turbineFast(ctx, f.x, f.y, h, t * 1.6 + i, k);
          drawn.push({ x: f.x, y: f.y, h: h * k, farm: i });
        }
      } else {
        const cell = Math.max(16, clamp(Rpx * 0.12, 16, 46) * 0.8) / s; // keep turbines apart on screen (no rotor overlap)
        const seen = new Set();
        const h = clamp(Rpx * 0.12, 16, 46);
        const g = app.w.grid;
        // Every farm in view keeps at least one turbine: one whose turbines all stand on a city tile's buildings (the
        // tile is schematic: a 43 km hex drawn as a town) or were all thinned out next to another farm's still shows
        // its turbine farthest from any town centre.
        const fallback = new Map(); // farm → [x, y, distance from a town centre (Infinity off city tiles)]
        const shown = new Set();
        for (const [x, y, fi] of data.turbines) {
          if (x < x0 || x > x1 || y < y0 || y > y1) continue;
          const c = g.cellAt(x, y);
          const d = app.w.cityByCell.has(c) ? Math.hypot(x - g.cx(c), y - g.cy(c)) : Infinity;
          const cur = fallback.get(fi);
          if (!cur || d > cur[2]) fallback.set(fi, [x, y, d]);
          if (d < g.R * 0.62) continue; // on the town's buildings
          const key = `${Math.round(x / cell)},${Math.round(y / cell)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          shown.add(fi);
          drawn.push({ x, y, h: h * k, farm: fi });
        }
        for (const [fi, [x, y]] of fallback) if (!shown.has(fi)) drawn.push({ x, y, h: h * k, farm: fi });
        drawn.sort((p, q) => p.y - q.y); // back to front
        for (const d of drawn) turbineFast(ctx, d.x, d.y, h, t * 1.6 + d.x * 7.1, k);
      }
      if (drawn.length) kick();
    },
  });

  app.registerStaticLayer({
    id: "wind-hit", z: 63, minRpx: MIN_RPX,
    visible: () => on && !!data,
    sig: () => "0",
    draw() {},
    hit(x, y) {
      for (let j = drawn.length - 1; j >= 0; j--) {
        const d = drawn[j];
        if (Math.abs(x - d.x) < d.h * 0.4 && y < d.y + d.h * 0.1 && y > d.y - d.h * 1.4) return d;
      }
      return null;
    },
    tooltip(d) {
      const f = data.farms[d.farm];
      const yrs = f.years ? (f.years[0] === f.years[1] ? f.years[0] : `${f.years[0]}–${f.years[1]}`) : "";
      return `<b>${esc(f.name)}</b> <span class="muted">${esc(f.prov || "")}</span><br>` +
        `${esc(f.mw > 0 ? tr("{0} MW · {1} turbines").replace("{0}", fmt(f.mw, 1)).replace("{1}", fmt(f.turbines)) : tr("{0} turbines, capacity not given").replace("{0}", fmt(f.turbines)))}${yrs ? ` · ${esc(tr("commissioned"))} ${yrs}` : ""}<br>` +
        (f.model ? `${esc(f.model)}${f.models > 1 ? ` ${esc(tr("(the most common of {0} models)").replace("{0}", f.models))}` : ""}${f.rotor_m ? ` · ${esc(tr("rotor"))} ${fmt(f.rotor_m)} m` : ""}${f.hub_m ? ` · ${esc(tr("hub height"))} ${fmt(f.hub_m)} m` : ""}<br>` : "") +
        `<span class="muted">${esc(tr("Canadian Wind Turbine Database (NRCan); each turbine at its real position."))}</span>`;
    },
  });

  app.ui.addMapToggle({
    id: "wind", label: "Wind turbines", icon: "t-trade", default: true,
    title: "Every wind turbine in Canada at its real position (NRCan), rotors turning",
    get: () => on,
    set: (v) => { on = !!v; app.requestDraw(); },
  });
}
