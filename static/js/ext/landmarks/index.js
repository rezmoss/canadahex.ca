// City landmarks: each city's best-known landmark (data.js, researched and checked per city) painted as an isometric
// building that stands on the city tile itself, on a plaza in the street grid (render/art/city.js places and draws it
// in depth order with the other buildings): the CN Tower among Toronto's towers, the Château Frontenac over Québec.
// Pictures in static/img/sprites/landmarks/<city id>.webp; a city whose picture is missing keeps the drawn motif as an
// overlay. A "Landmarks" switch in the Map menu and a tooltip naming the landmark.
import { MOTIFS } from "./motifs.js";
import { LANDMARKS } from "./data.js";
import { esc } from "../../format.js";
import { setTileLandmark, landmarkSpot } from "../../render/art/city.js";
import { asset } from "../../assets.js";

const MIN_RPX = 24;
const WIDE = new Set(["sea_serpent", "suspension_bridge", "arch_bridge", "trestle_viaduct", "waterfall", "flat_topped_mesa", "fjord_cliffs",
  "sternwheeler", "fishing_boat", "covered_bridge", "ship_lock_canal", "dam", "lift_lock", "mountain_peak"]);

export function install(app) {
  const { grid } = app.w;
  const R = grid.R;
  let on = true;
  const items = [];
  const pics = new Map(); // city id → Image (loaded)
  let invalidateTimer = 0;
  const refresh = () => { clearTimeout(invalidateTimer); invalidateTimer = setTimeout(() => app.invalidate(), 120); };

  for (const c of app.data.cities) {
    const lm = LANDMARKS[c.id];
    if (!lm || c.cell == null) continue;
    const it = { city: c, lm, picture: false };
    const wide = WIDE.has(lm.motif);
    it.x = grid.cx(c.cell) + (wide ? 0 : 0.18) * R;
    it.y = grid.cy(c.cell) + (wide ? 0.62 : 0.3) * R;
    it.u = R * (c.metro ? (c.population > 1e6 ? 0.52 : 0.44) : 0.32) * (wide ? 0.95 : 1);
    items.push(it);
  }
  items.sort((a, b) => a.city.population - b.city.population);
  // Pictures load when a city comes into view close enough for its tile (Rpx ≥ 12), not all at once.
  function request(it) {
    if (it.requested) return;
    it.requested = true;
    const c = it.city, im = new Image();
    im.decoding = "async";
    im.onload = () => (im.decode ? im.decode().catch(() => {}) : Promise.resolve()).then(() => { it.picture = true; pics.set(c.id, im); if (on) setTileLandmark(c.id, im); refresh(); });
    im.onerror = () => app.requestDraw(); // no picture: the drawn motif stays
    im.src = asset(`img/sprites/landmarks/${c.id}.webp`);
  }
  function look({ x, y, scale } = app.cam) {
    if (R * scale < 12) return;
    const hw = app.cam.w / 2 / scale + 2 * R, hh = app.cam.h / 2 / scale + 2 * R;
    for (const it of items) if (!it.requested && Math.abs(it.x - x) < hw && Math.abs(it.y - y) < hh) request(it);
  }
  app.on("camera", look);
  look();

  app.registerStaticLayer({
    id: "landmarks", z: 62, minRpx: MIN_RPX,
    visible: () => on,
    sig: () => `v2|${pics.size}`,
    // Only cities without a picture are drawn here (as an overlay); the pictures are part of the city tiles.
    draw(ctx, vp, w, o) {
      const s = vp.s, lw = 1 / s;
      const scale = Math.min(1, (o.Rpx - MIN_RPX) / 10 + 0.55);
      // a city drawn as real tiles (ext/citytiles) while the real geography is shown has no hex to stand on
      const realIds = app.realGeo?.active(o.Rpx) ? app.w.realCityIds : null;
      for (const it of items) {
        if (it.picture || !MOTIFS[it.lm.motif] || realIds?.has(String(it.city.id))) continue;
        if (it.x < vp.x0 - 2 * R || it.x > vp.x1 + 2 * R || it.y < vp.y0 - 2 * R || it.y > vp.y1 + 3 * R) continue;
        ctx.save();
        try { MOTIFS[it.lm.motif](ctx, it.x, it.y, it.u * scale, it.lm.color || "#b8b8b8", lw, it.lm); } finally { ctx.restore(); }
      }
    },
    hit(x, y, Rpx) {
      if (!on || Rpx < MIN_RPX) return null;
      const realIds = app.realGeo?.active(Rpx) ? app.w.realCityIds : null;
      for (let k = items.length - 1; k >= 0; k--) {
        const it = items[k];
        if (realIds?.has(String(it.city.id))) continue;
        if (it.picture) {
          if (Math.abs(x - grid.cx(it.city.cell)) > 1.2 * R || Math.abs(y - grid.cy(it.city.cell)) > 1.6 * R) continue;
          const key = Math.round(Math.log2(Rpx) * 4);
          if (it.spotKey !== key) { it.spot = landmarkSpot(it.city, R, Rpx); it.spotKey = key; }
          const sp = it.spot;
          if (!sp) continue;
          const cx = grid.cx(it.city.cell) + sp.x, cy = grid.cy(it.city.cell) + sp.y;
          if (Math.abs(x - cx) < sp.w * 0.42 && y < cy && y > cy - sp.h * 0.95) return { kind: "landmark", data: it };
        } else if (Math.abs(x - it.x) < it.u * 0.7 && y < it.y + it.u * 0.1 && y > it.y - it.u * 1.6) return { kind: "landmark", data: it };
      }
      return null;
    },
    tooltip: (h) => `<b>${esc(h.data.lm.landmark)}</b><br>${esc(h.data.city.name)}${h.data.lm.outside ? " (outside this CMA/CA)" : ""}${h.data.lm.note ? `<br><span class="muted">${esc(h.data.lm.note)}</span>` : ""}`,
  });

  app.ui.addMapToggle({
    id: "landmarks", label: "Landmarks", icon: "w-landmark", default: true,
    title: "Each city's best-known landmark, standing on its city tile when you zoom in (map art, not to scale)",
    get: () => on,
    set: (v) => {
      on = !!v;
      for (const [id, im] of pics) setTileLandmark(id, on ? im : null);
      app.invalidate();
    },
  });
}
