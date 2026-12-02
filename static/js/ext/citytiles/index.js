// Real city tiles (city_tiles.json, pipeline/build/city_tiles.py): at the region zooms a city with real tiles is
// drawn as its 1–20 square tiles on its real built-up area instead of one hex sprite. Ground and streets go under the
// real roads (z 52), the buildings over them (z 56); render/map.js leaves out the hex sprite of such a city while the
// real geography is drawn (w.realCityIds). Hover a tile for its type and the numbers behind it.
import { drawCityGround, drawBuildings, cityFrame, builtAt } from "../../render/art/citytiles.js";
import { loadCitySprites, spriteMode, streetZoom, realStreetZoom, drawIsoStreets, drawIsoLots, hasSprites, siteSprite, spriteByName } from "../../render/art/citysprites.js";
import { makeStreets } from "./streets.js";
import { LANDMARKS } from "../landmarks/data.js";

// Landmarks that are part of the land and water itself (a waterfall, a dam, a bridge, a gorge, a mountain): the real
// geography already draws them, so on the real map they get their name at the real point, never a picture on a plaza
// (which would float on the river)
const NATURAL = new Set(["waterfall", "dam", "suspension_bridge", "arch_bridge", "trestle_viaduct", "covered_bridge",
  "fjord_cliffs", "mountain_peak", "rock_formation", "flat_topped_mesa", "lift_lock", "ship_lock_canal"]);
import { asset } from "../../assets.js";
import { tileLandmarkImage } from "../../render/art/city.js";
import { esc } from "../../format.js";
import { LANG, t as tr } from "../../i18n.js";

const fmt = (n) => Number(n).toLocaleString(LANG === "fr" ? "fr-CA" : "en-CA", { maximumFractionDigits: 0 });

export function install(app) {
  let doc = null;
  const types = new Map();
  let spritesOn = 0;
  loadCitySprites(asset).then(() => { spritesOn = 1; app.invalidate?.(); }, (err) => console.warn("city sprites failed to load", err));
  // the Canadian cities and, across the border, the American side of the border cities (city_tiles_us.json)
  Promise.all([app.loadData("city_tiles"), app.loadData("city_tiles_us").catch(() => null)]).then(([d, us]) => {
    if (us) for (const [id, c] of Object.entries(us.cities)) d.cities[id] = { ...c, id };
    doc = d;
    for (const t of d.types || []) types.set(t.id, t);
    app.w.realCityIds = new Set(Object.keys(d.cities));
    app.w.realCityTiles = d.cities; // the selected city's outline (render/map.js)
    app.invalidate?.();
  }, () => {});

  const active = (Rpx) => !!doc && !!app.realGeo?.active(Rpx);
  // the city landmarks' real points (landmark_points.json); a city without one keeps its landmark on the downtown tile
  let lmPoints = {}, centres = {}, famous = [], lmVer = 0;
  app.loadData("landmark_points").then((d) => {
    lmPoints = d.points || {}; centres = d.centres || {}; famous = d.famous || []; lmVer++; app.invalidate?.();
  }, () => {});
  // the real local streets, at the closest zooms (streets.js); a city with none keeps the drawn street grid
  const streets = makeStreets(app);
  const boxCache = new Map();
  const cityBox = (c) => {
    let b = boxCache.get(c);
    if (!b) {
      const h = c.tile_km / 2;
      b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const t of c.tiles) { b[0] = Math.min(b[0], t.x - h); b[1] = Math.min(b[1], t.y - h); b[2] = Math.max(b[2], t.x + h); b[3] = Math.max(b[3], t.y + h); }
      boxCache.set(c, b);
    }
    return b;
  };
  const realStreets = (c, s) => realStreetZoom(s) && streets.state(...cityBox(c)) !== "none";
  // Sites in a city drawn as painted pictures at the sprite zooms (heritage sites, campuses, military sites, ports):
  // [{img, x, y, km, label, it, hidden}] for a city, at their real points; one picture per spot (the first in priority
  // order), the others at that spot hidden (no picture, no badge: hover still finds them).
  function citySites(c) {
    const m = app.mapArt?.model;
    if (!m) return [];
    const h = c.tile_km / 2, b = cityBox(c);
    const out = [];
    const groups = [["wonder", m.wonders, 0.45], ["fort", m.installations, 0.36], ["port", m.ports, 0.5]];
    for (const [kind, list, km] of groups) {
      for (const it of list || []) {
        const x = it.x0 ?? it.x, y = it.y0 ?? it.y;
        if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
        if (!c.tiles.some((t) => Math.abs(x - t.x) <= h && Math.abs(y - t.y) <= h)) continue;
        const sp = siteSprite(kind, it.data, it.coastal !== false);
        if (!sp) continue;
        const hidden = out.some((o) => !o.hidden && Math.hypot(o.x - x, o.y - y) < (o.km + km) * 0.45);
        const label = kind === "wonder" ? (it.data.short || it.data.name) : null;
        out.push({ img: sp.img, x, y, km, lots: 2.2, label, it, hidden });
      }
    }
    // other well-known buildings (landmark_points.json famous), at their real points, named
    for (const [x, y, name, sprite] of famous) {
      if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
      if (!c.tiles.some((t) => Math.abs(x - t.x) <= h && Math.abs(y - t.y) <= h)) continue;
      const sp = spriteByName(sprite);
      if (sp) out.push({ img: sp.img, x, y, km: 0.2, lots: 1.6, label: name, it: null, hidden: false });
    }
    return out;
  }
  const paintedCache = new WeakMap();
  // is this site (a layers item) drawn as a picture by the city layer at this zoom? (layers/ then draws no badge)
  app.cityArt = {
    painted(it, o) {
      if (!active(o.Rpx) || !spriteMode(o.s)) return false;
      const m = app.mapArt?.model;
      if (!m) return false;
      const key = `${spritesOn}|${m.wonders?.length}|${m.installations?.length}|${m.ports?.length}`;
      let set = paintedCache.get(m);
      if (!set || set.key !== key) {
        set = new Set();
        set.key = key;
        for (const c of Object.values(doc.cities)) for (const p of citySites(c)) if (p.it) set.add(p.it);
        paintedCache.set(m, set);
      }
      return set.has(it);
    },
  };
  // tiles in the view: [{city id, city, tile, k}]
  function inView(vp) {
    const out = [];
    for (const [id, c] of Object.entries(doc.cities)) {
      const T = c.tile_km;
      c.tiles.forEach((t, k) => {
        if (t.x + T / 2 + T < vp.x0 || t.x - T / 2 - T > vp.x1 || t.y + T / 2 + T < vp.y0 || t.y - T / 2 > vp.y1) return;
        out.push({ id, c, t, k, T });
      });
    }
    return out;
  }
  const seedOf = (id, k) => (Number(id) || 1) * 101 + k;
  // Keep-clear lines for a tile: the real highways and rail (roads.json) and arterials (regional road tiles) across it.
  // clear(x, y, r) → false where a building of radius r (km) at (x, y) would stand on one. Cached per tile until the
  // roads change.
  const clearCache = new Map();
  // All highway and rail segments on a NET_CELL km grid, built once per network (an index into a flat array).
  const NET_CELL = 4;
  let netIx = null, netOf = null;
  function netIndex(net) {
    if (!net) return null;
    if (netOf === net) return netIx;
    const segs = [], cells = new Map();
    const add = (lines, half) => {
      for (const [, , f2] of lines || []) {
        for (let i = 0; i + 3 < f2.length; i += 2) {
          const ax = f2[i], ay = f2[i + 1], bx = f2[i + 2], by = f2[i + 3];
          const at = segs.length;
          segs.push(ax, ay, bx, by, half);
          const gx0 = Math.floor(Math.min(ax, bx) / NET_CELL), gx1 = Math.floor(Math.max(ax, bx) / NET_CELL);
          const gy0 = Math.floor(Math.min(ay, by) / NET_CELL), gy1 = Math.floor(Math.max(ay, by) / NET_CELL);
          for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
            const k = gx * 100003 + gy;
            let l = cells.get(k);
            if (!l) cells.set(k, (l = []));
            l.push(at);
          }
        }
      }
    };
    add(net.roadLines, 0.07);
    add(net.railLines, 0.035);
    netIx = { segs, cells };
    netOf = net;
    return netIx;
  }
  function clearFor(it) {
    const net = app.mapArt?.model?.net;
    const key = `${it.id}|${it.k}|${streets.version()}|${app.localRoads?.version?.() ?? 0}|${net ? 1 : 0}|${app.realGeo?.version?.() ?? 0}`;
    let f = clearCache.get(it.id + "|" + it.k);
    if (f && f.key === key) return f.fn;
    const T = it.T, x0 = it.t.x - T / 2 - 0.5, y0 = it.t.y - T / 2 - 0.5, x1 = x0 + T + 1, y1 = y0 + T + 1;
    const segs = []; // [x0, y0, x1, y1, halfWidthKm]
    // highways and rail from the network index (built once), only the cells this tile covers
    const ix = netIndex(net);
    if (ix) {
      const seen = new Set();
      for (let gx = Math.floor(x0 / NET_CELL); gx <= Math.floor(x1 / NET_CELL); gx++) {
        for (let gy = Math.floor(y0 / NET_CELL); gy <= Math.floor(y1 / NET_CELL); gy++) {
          for (const i of ix.cells.get(gx * 100003 + gy) || []) {
            if (seen.has(i)) continue;
            seen.add(i);
            segs.push(ix.segs[i], ix.segs[i + 1], ix.segs[i + 2], ix.segs[i + 3], ix.segs[i + 4]);
          }
        }
      }
    }
    const riv = app.realGeo?.riversIn?.(x0, y0, x1, y1) || [];
    for (let i = 0; i < riv.length; i += 5) segs.push(riv[i], riv[i + 1], riv[i + 2], riv[i + 3], riv[i + 4]);
    const art = [...(app.localRoads?.arterialsIn?.(x0, y0, x1, y1) || []), ...(streets.majorIn(x0, y0, x1, y1))];
    for (let i = 0; i < art.length; i += 4) segs.push(art[i], art[i + 1], art[i + 2], art[i + 3], 0.03);
    const col = app.localRoads?.collectorsIn?.(x0, y0, x1, y1) || [];
    for (let i = 0; i < col.length; i += 4) segs.push(col[i], col[i + 1], col[i + 2], col[i + 3], 0.016);
    // bucket the segments on a 0.5 km grid (each in every cell its widened box meets), so a block checks a few
    const G = 0.5, grid = new Map();
    for (let i = 0; i < segs.length; i += 5) {
      const pad = segs[i + 4] + 0.35;
      const gx0 = Math.floor((Math.min(segs[i], segs[i + 2]) - pad) / G), gx1 = Math.floor((Math.max(segs[i], segs[i + 2]) + pad) / G);
      const gy0 = Math.floor((Math.min(segs[i + 1], segs[i + 3]) - pad) / G), gy1 = Math.floor((Math.max(segs[i + 1], segs[i + 3]) + pad) / G);
      for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
        const k = gx * 100003 + gy;
        let l = grid.get(k);
        if (!l) grid.set(k, (l = []));
        l.push(i);
      }
    }
    const fn = (x, y, r) => {
      const l = grid.get(Math.floor(x / G) * 100003 + Math.floor(y / G));
      if (!l) return true;
      for (const i of l) {
        const ax = segs[i], ay = segs[i + 1], dx = segs[i + 2] - ax, dy = segs[i + 3] - ay;
        const L2 = dx * dx + dy * dy || 1e-9;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
        if (Math.hypot(x - ax - t * dx, y - ay - t * dy) < r + segs[i + 4]) return false;
      }
      return true;
    };
    clearCache.set(it.id + "|" + it.k, { key, fn });
    return fn;
  }

  app.registerStaticLayer({
    id: "citytiles-ground", z: 52, minRpx: 0,
    visible: () => !!doc,
    sig: () => (doc ? `ct2|${spritesOn}|${streets.version()}` : "none"),
    draw(ctx, vp, w, o) {
      if (!active(o.Rpx)) return;
      const list = inView(vp);
      if (!list.length) return;
      ctx.save();
      app.realGeo.clip?.(ctx, vp); // never on the water
      // each city's ground once (one lawn, one street grid, no seams between its tiles)
      const iso = spriteMode(o.s);
      if (iso && realStreetZoom(o.s)) streets.want(vp);
      for (const c of new Set(list.map((it) => it.c))) {
        const real = iso && realStreets(c, o.s);
        drawCityGround(ctx, c, o.s, iso ? (g) => (real ? streets.draw(g, vp, o.s) : drawIsoStreets(g, c, o.s)) : null);
      }
      ctx.restore();
    },
  });

  let placed = [];
  app.registerStaticLayer({
    id: "citytiles-buildings", z: 56, minRpx: 0,
    visible: () => !!doc,
    sig: () => (doc ? `ct1|${app.localRoads?.version?.() ?? 0}|${spritesOn}|${streets.version()}` : "none"),
    draw(ctx, vp, w, o) {
      if (o.quick) return; // the backdrop: no buildings
      placed = [];
      if (!active(o.Rpx)) return;
      const list = inView(vp).sort((a, b) => a.t.y - b.t.y);
      const iso = spriteMode(o.s);
      if (iso) {
        // the sprite lots, city by city; tile types without sprites keep the drawn art below
        for (const c of new Set(list.map((it) => it.c))) {
          const items = list.filter((it) => it.c === c);
          const byTile = new Map(items.map((it) => [it.t, it]));
          const h = c.tile_km / 2;
          const tileAt = (x, y) => { for (const t of c.tiles) if (Math.abs(x - t.x) <= h && Math.abs(y - t.y) <= h) return t; return null; };
          // the city's landmark picture stands on its own plaza in the downtown, sized like a big block
          const landmarks = [];
          // at its real point whenever that is near the view (not only when the downtown tile is: Horseshoe Falls is
          // 15 km from downtown St. Catharines); without one, on the downtown tile
          const cid = items[0].id;
          const lmImg = tileLandmarkImage(cid);
          const natural = NATURAL.has(LANDMARKS[cid]?.motif);
          if (natural) {
            const pt = lmPoints[cid];
            if (pt) landmarks.push({ img: null, x: pt[0], y: pt[1], lots: 0.01, label: LANDMARKS[cid].landmark });
          } else if (lmImg) {
            const pt = lmPoints[cid];
            const near = pt && c.tiles.some((t) => Math.abs(pt[0] - t.x) <= c.tile_km * 1.5 && Math.abs(pt[1] - t.y) <= c.tile_km * 1.5);
            const dt = items.find((it) => it.t.t === "downtown");
            // a landmark whose real point is far from the city (Kirkfield's lift lock, 31 km from Lindsay) is not drawn
            // in it; one with no known point stands on the downtown tile
            if (near) landmarks.push({ img: lmImg, x: pt[0], y: pt[1], km: 0.3 });
            else if (!pt && dt) landmarks.push({ img: lmImg, x: dt.t.x + dt.T * 0.08, y: dt.t.y + dt.T * 0.22 });
          }
          // the city's heritage sites, campuses, military sites and ports: painted pictures at their real points
          // (layers/ draws no badge for them here)
          for (const p of citySites(c)) if (!p.hidden) landmarks.push(p);
          const real = realStreets(c, o.s);
          drawIsoLots(ctx, c, o.s, vp, {
            landmarks, key: c.name + c.tiles[0].x, streets: real && streetZoom(o.s) ? streets : null, dense: real && !streetZoom(o.s), centre: centres[items[0].id] || c.centre || null, arterials: (a, b, c2, d) => [...(app.localRoads?.arterialsIn?.(a, b, c2, d) || []), ...streets.majorIn(a, b, c2, d)],
            collectors: (a, b, c2, d) => app.localRoads?.collectorsIn?.(a, b, c2, d) || [],
            version: `${app.localRoads?.version?.() ?? 0}|${app.realGeo?.version?.() ?? 0}|${app.mapArt?.model?.net ? 1 : 0}|${real ? streets.version() : 0}|${lmVer}`,
            built: (x, y) => builtAt(c, x, y),
            wet: (x, y) => !!app.realGeo?.isWater?.(x, y),
            tileAt,
            clear: (x, y, r) => { const t = tileAt(x, y), it = t && byTile.get(t); return !it || clearFor(it)(x, y, r); },
          });
        }
      }
      for (const it of list) {
        if (iso && hasSprites(it.t.t)) { placed.push(it); continue; }
        const lm = it.t.t === "downtown" ? tileLandmarkImage(it.id) : null;
        drawBuildings(ctx, it.t, it.T, o.s, seedOf(it.id, it.k), lm, it.c.pop, clearFor(it), cityFrame(it.c), it.c);
        placed.push(it);
      }
    },
    hit(x, y) {
      for (const it of placed) if (Math.abs(x - it.t.x) <= it.T / 2 && Math.abs(y - it.t.y) <= it.T / 2) return it;
      return null;
    },
    tooltip(it) {
      const ty = types.get(it.t.t) || { name: it.t.t, rule: "" };
      const t = it.t;
      if (it.c.us) {
        return `<b>${esc(it.c.name)}</b> · ${esc(tr(ty.name))} <span class="muted">${tr("United States")}</span><br>` +
          `${Math.round(t.built * 100)}% ${tr("built up")} · ${t.street_km} ${tr("km of streets per km²")}` +
          `<br><span class="muted">${esc(tr("US Census Bureau TIGER/Line: 2020 urban area and its streets. Buildings are drawn to match, not surveyed."))}</span>`;
      }
      const extra = [t.airport ? `${tr("airport")} ${esc(t.airport)}` : "", t.port ? tr("port authority") : ""].filter(Boolean).join(" · ");
      return `<b>${esc(it.c.name)}</b> · ${esc(tr(ty.name))} <span class="muted">${tr("tile")} ${it.k + 1}/${it.c.tiles.length}, ${it.T} × ${it.T} km</span><br>` +
        `${fmt(t.dw)} ${tr("dwellings")} · ${fmt(t.den)} ${tr("per km² of land")} · ${Math.round(t.urban * 100)}% ${tr("built up")}` +
        (extra ? `<br>${extra}` : "") +
        `<br><span class="muted">${esc(tr(ty.rule))} ${esc(tr("Buildings and small streets are drawn to match these numbers, not surveyed."))}</span>`;
    },
  });
}
