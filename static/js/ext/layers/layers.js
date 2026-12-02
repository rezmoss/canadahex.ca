// Static map layers for the map art, as factories over a model (model.js) and a switch state, so the app
// (index.js) and the art gallery (static/dev/gallery.js) draw exactly the same thing.
//
//   makeLayers(model, on, {tips}) → [layer, …]   on = {roads, rail, hubs, military, wonders, trade} (booleans, read live)
//
// z slots (render/map.js Z): roads 55 and rail 56 (above rivers and borders, under city tiles), protected land 57 and
// restricted ground 58 (hatching on hexes), ports & airports 65, forts 54.5 (under the roads; 66 on a city tile), wonders 67 (above city tiles, under the fog),
// name plates 68 (forts and wonders laid out together, clear of city banners and City View district plaques), trade
// routes 85 (above resources, under state names). Everything is drawn into the cached static map; nothing animates.
import { drawRoads, drawRail, drawPort, drawAirport, drawTradeRoutes, hitRoute, ROAD_MIN_RPX } from "../../render/art/improvements.js";
import { airportSpot, cityIsDot } from "../../render/art/city.js";
import { drawFort, drawRestricted, drawProtected, drawWonder, drawPlaque } from "../../render/art/sites.js";
import { visibleSites, siteSize, hitSites } from "./model.js";
import { esc } from "../../format.js";
import { t as tr } from "../../i18n.js";
import { drawMigration, hitMigration, migrationTip } from "./migration.js";
import { drawEnergy, hitEnergy, energyTip } from "./energy.js";
import { drawIndigenous, hitIndigenous, indigenousTip, indigenousRealVersion } from "./indigenous.js";

const inVp = (it, vp, padKm) => it.x > vp.x0 - padKm && it.x < vp.x1 + padKm && it.y > vp.y0 - padKm && it.y < vp.y1 + padKm;

/** Draw a list of sites with their painter (world transform, sizes from css px). */
function drawSites(ctx, vp, o, list, paint) {
  const s = vp.s;
  const pad = 90 / s;
  for (const it of list) {
    if (!inVp(it, vp, pad)) continue;
    const size = siteSize(it, o.Rpx) / s;
    if (it.dim) ctx.globalAlpha = 0.5;
    paint(it, size);
    ctx.globalAlpha = 1;
  }
}

export function makeLayers(model, on, { tips = {}, app = null } = {}) {
  const m = model;
  // A site moved off its city tile says so under its tooltip (the numbers are always the true site's).
  const moved = (it, html) => {
    if (html && typeof html === "string" && it.data?.island) {
      if (!app?.realGeo?.active(m.w.grid.R * (app?.cam?.scale || 1)))
        return `${html}<br><span class="muted">${esc(tr("Drawn on"))} ${esc(it.data.island_name || "")}, ${esc(tr("which the map shows enlarged in the water next to the city."))}</span>`;
      return html;
    }
    if (!html || !it.nudged || typeof html !== "string") return html;
    const city = m.w.cityByCell.get(it.cell);
    const where = city ? `${esc(city.name)}'s city hex` : "a city hex";
    return `${html}<br><span class="muted">Drawn on the next hex so it stays visible; its true location falls in ${where}.</span>`;
  };
  const ver = () => `v${m.version}`;
  // Zoomed in, the city's busiest airport is the runway painted into its tile, so its glyph is left out; only when the
  // tile really paints that runway (a village tile, or one with no room for it, has none: the glyph stays).
  // (With the real geography the hex city sprite and its runway are not drawn: the glyph always stays.)
  const builtIn = (it, Rpx) => !!it.onTile && !app?.realGeo?.active(Rpx) && Rpx >= 60 && !cityIsDot(it.onTile, Rpx) && !!airportSpot(it.onTile, m.w.grid.R, Rpx);
  const grid = () => m.w.grid;
  // While a lens colours the map, roads and rail fade so the data stays readable.
  const lensAlpha = (o) => (o.lens ? 0.55 : 1);

  const roads = {
    id: "roads", z: 55, minRpx: ROAD_MIN_RPX,
    visible: () => !!on.roads && !!m.net,
    sig: ver,
    draw(ctx, vp, w, o) {
      ctx.globalAlpha = lensAlpha(o);
      drawRoads(ctx, m.net, vp, o);
    },
  };
  const rail = {
    id: "rail", z: 56, minRpx: ROAD_MIN_RPX,
    visible: () => !!on.rail && !!m.net,
    sig: ver,
    draw(ctx, vp, w, o) {
      ctx.globalAlpha = lensAlpha(o);
      drawRail(ctx, m.net, vp, o);
    },
  };
  // On the real map, parks and ranges are drawn from real geometry, as the same {path, edges, bbox} sets the hex art
  // takes: the parks' real outlines (park_shapes.json, loaded once), the ranges as a circle of their real area around
  // their installation's real point (DND publishes no range outlines; the tooltip says so).
  const realSets = { parks: null, parksState: "none", ranges: null, ver: 0 };
  const realMap = (o) => !!app?.realGeo?.active(o.Rpx);
  const setOf = (path, x0, y0, x1, y1) => ({ path, edges: path, bbox: { x0, y0, x1, y1 } });
  function realParks() {
    if (realSets.parksState !== "none" || !app?.loadData) return realSets.parks;
    realSets.parksState = "loading";
    app.loadData("park_shapes").then((d) => {
      const u = d.unit_km;
      realSets.parks = Object.entries(d.shapes).map(([id, rings]) => {
        const p = new Path2D();
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const a of rings) {
          let x = a[0], y = a[1];
          p.moveTo(x * u, y * u);
          for (let i = 2; i + 1 < a.length; i += 2) {
            x += a[i]; y += a[i + 1];
            p.lineTo(x * u, y * u);
            x0 = Math.min(x0, x * u); y0 = Math.min(y0, y * u); x1 = Math.max(x1, x * u); y1 = Math.max(y1, y * u);
          }
          p.closePath();
        }
        return { id, ...setOf(p, x0, y0, x1, y1) };
      });
      realSets.parksState = "ready";
      realSets.ver++;
      app.invalidate?.();
    }, () => { realSets.parksState = "failed"; });
    return null;
  }
  function realRanges() {
    if (realSets.ranges) return realSets.ranges;
    const inst = new Map(m.installations.map((it) => [it.data.id, it.data]));
    realSets.ranges = m.ranges.map((r) => {
      const at = inst.get(r.range.installation);
      if (!at || !Number.isFinite(at.x) || !r.range.area_km2) return null;
      const rad = Math.sqrt(r.range.area_km2 / Math.PI);
      const p = new Path2D();
      p.arc(at.x, at.y, rad, 0, Math.PI * 2);
      return { range: r.range, cx: at.x, cy: at.y, rad, ...setOf(p, at.x - rad, at.y - rad, at.x + rad, at.y + rad) };
    }).filter(Boolean);
    return realSets.ranges;
  }

  const protectedLand = {
    id: "protected", z: 57, minRpx: 3,
    visible: () => !!on.wonders && m.parks.length > 0,
    sig: () => `${ver()}|${realSets.ver}`,
    draw(ctx, vp, w, o) {
      if (o.lens) return; // a lens owns the hex colours
      if (realMap(o)) { const sets = realParks(); if (sets) drawProtected(ctx, sets, vp, o); return; }
      drawProtected(ctx, m.parks, vp, o);
    },
  };
  const restricted = {
    id: "restricted", z: 58, minRpx: 3,
    visible: () => !!on.military && m.ranges.length > 0,
    sig: ver,
    draw(ctx, vp, w, o) {
      drawRestricted(ctx, realMap(o) ? realRanges() : m.ranges, vp, o);
    },
    hit(x, y, Rpx) {
      if (app?.realGeo?.active(Rpx)) {
        for (const r of realRanges()) if (Math.hypot(x - r.cx, y - r.cy) <= r.rad) return { kind: "range", data: r.range, real: true };
        return null;
      }
      const cell = grid().cellAt(x, y);
      if (cell < 0) return null;
      // forts on top get their own hit first (higher z); here, the range whose hexes hold the pointer
      for (const r of m.ranges) if (r.cells.has(cell)) return { kind: "range", data: r.range };
      return null;
    },
    tooltip: (it) => {
      const html = tips.range?.(it.data, m) ?? null;
      return html && it.real ? `${html}<br><span class="muted">Shown as a circle of its area around the base: the Department of National Defence publishes no outline.</span>` : html;
    },
  };
  // At the city zooms a site in a city (heritage site, campus, military site, port) is drawn as a painted picture by
  // the city layer (ext/citytiles): no badge here; hover and click still go through these layers.
  const painted = (it, o) => !!app?.cityArt?.painted(it, o);
  const hubs = {
    id: "hubs", z: 65, minRpx: 10,
    visible: () => !!on.hubs && (m.ports.length > 0 || m.airports.length > 0),
    sig: ver,
    list: (Rpx) => visibleSites(m, "hubs", [...m.ports, ...m.airports], Rpx),
    draw(ctx, vp, w, o) {
      drawSites(ctx, vp, o, hubs.list(o.Rpx).filter((it) => !painted(it, o)), (it, size) => {
        if (it.kind === "port") drawPort(ctx, it.x, it.y, size, { tier: it.tier, type: it.data.type });
        else if (!builtIn(it, o.Rpx)) drawAirport(ctx, it.x, it.y, size, { tier: it.tier }); // else: built into the city tile
      });
    },
    warm(ctx, vp, w, o) { hubs.draw(ctx, vp, w, o); },
    hit: (x, y, Rpx) => hitSites(hubs.list(Rpx), x, y, Rpx, grid()),
    tooltip: (it) => moved(it, (it.kind === "port" ? tips.port?.(it.data, m) : tips.airport?.(it.data, m)) ?? null),
  };
  // Forts lie under the roads and rail (a road crossing a base's hex runs over its marker, not under it); a fort on a
  // city tile still stands over the tile (z 66), else the city art (z 60) would hide it. Hover and click stay at z 66.
  const onCity = (it) => m.w.cityByCell.has(it.drawCell);
  const paintForts = (ctx, vp, o, pick) => drawSites(ctx, vp, o, forts.list(o.Rpx).filter((it) => pick(it) && !painted(it, o)), (it, size) => {
    drawFort(ctx, it.fort, it.x, it.y, size, { tier: it.tier, joint: !!it.data.joint, muted: !!it.muted, coastal: it.coastal, airfield: !!it.airfield });
  });
  const fortsUnder = {
    id: "forts-under", z: 54.5, minRpx: 8,
    visible: () => !!on.military && m.installations.length > 0,
    sig: ver,
    draw(ctx, vp, w, o) { paintForts(ctx, vp, o, (it) => !onCity(it)); },
    warm(ctx, vp, w, o) { fortsUnder.draw(ctx, vp, w, o); },
  };
  const forts = {
    id: "forts", z: 66, minRpx: 8,
    visible: () => !!on.military && m.installations.length > 0,
    sig: ver,
    list: (Rpx) => visibleSites(m, "forts", m.installations, Rpx),
    draw(ctx, vp, w, o) { paintForts(ctx, vp, o, onCity); },
    warm(ctx, vp, w, o) { forts.draw(ctx, vp, w, o); },
    hit: (x, y, Rpx) => hitSites(forts.list(Rpx), x, y, Rpx, grid()),
    tooltip: (it) => moved(it, tips.fort?.(it.data, m) ?? null),
  };
  const wonders = {
    id: "wonders", z: 67, minRpx: 2.4,
    visible: () => !!on.wonders && m.wonders.length > 0,
    sig: ver,
    list: (Rpx) => visibleSites(m, "wonders", m.wonders, Rpx),
    draw(ctx, vp, w, o) {
      drawSites(ctx, vp, o, wonders.list(o.Rpx).filter((it) => !painted(it, o)), (it, size) => {
        drawWonder(ctx, it.wkind, it.x, it.y, size, { variant: it.variant, motif: it.motif, rank: it.data.rank });
      });
    },
    warm(ctx, vp, w, o) { wonders.draw(ctx, vp, w, o); },
    hit: (x, y, Rpx) => hitSites(wonders.list(Rpx), x, y, Rpx, grid()),
    tooltip: (it) => moved(it, tips.wonder?.(it.data, m) ?? null),
  };
  const trade = {
    id: "trade", z: 85, minRpx: 2,
    visible: () => !!on.trade && m.routes.length > 0,
    sig: ver,
    draw(ctx, vp, w, o) {
      drawTradeRoutes(ctx, m.routes, vp, o);
    },
    hit: (x, y, Rpx) => {
      const rt = hitRoute(m.routes, x, y, Rpx, Rpx / grid().R);
      return rt ? { kind: "route", data: rt } : null;
    },
    tooltip: (it) => tips.route?.(it.data, m) ?? null,
  };

  const indigenous = {
    id: "indigenous", z: 57.5, minRpx: 1, // with protected land, under the sites
    visible: () => !!on.indigenous && !!m.indigenous,
    sig: () => `${ver()}|${indigenousRealVersion()}`,
    draw(ctx, vp, w, o) {
      drawIndigenous(ctx, m.indigenous, vp, o);
    },
    hit: (x, y, Rpx) => {
      const it = hitIndigenous(m.indigenous, x, y, Rpx, Rpx / grid().R, grid(), !!app?.realGeo?.active(Rpx));
      return it ? { kind: "indigenous", data: it } : null;
    },
    tooltip: (it) => indigenousTip(it.data, m.data.indigenous),
  };

  const energy = {
    id: "energy", z: 56.5, minRpx: 1, // over roads and rail, under protected land and sites
    visible: () => !!on.energy && !!m.energy,
    sig: ver,
    draw(ctx, vp, w, o) {
      drawEnergy(ctx, m.energy, vp, o);
    },
    hit: (x, y, Rpx) => {
      const it = hitEnergy(m.energy, x, y, Rpx / grid().R);
      return it ? { kind: "energy", data: it } : null;
    },
    tooltip: (it) => energyTip(it.data, m.data.energy_lines),
  };

  const migration = {
    id: "migration", z: 84, minRpx: 2,
    visible: () => !!on.migration && m.migration.length > 0,
    sig: ver,
    draw(ctx, vp, w, o) {
      drawMigration(ctx, m.migration, vp, o);
    },
    hit: (x, y, Rpx) => {
      const rt = hitMigration(m.migration, x, y, Rpx, Rpx / grid().R);
      return rt ? { kind: "migration", data: rt } : null;
    },
    tooltip: (it) => migrationTip(it.data, m.data.migration),
  };

  // Name plates under the forts (major ones, close in) and wonders, laid out together in one pass (wonders first, by
  // rank), so no two overlap; each keeps clear of where city banners stand and, in the City View, of the hexes that
  // hold a district plaque.
  const cvKey = () => {
    const cv = app?.cityView;
    const city = cv?.city;
    if (!city) return "";
    const mm = cv.model;
    return `${city.id}:${(mm?.placed || []).length}:${(mm?.inCity || []).length}`;
  };
  const plates = {
    id: "plates", z: 68, minRpx: 30,
    visible: () => (!!on.wonders && m.wonders.length > 0) || (!!on.military && m.installations.length > 0),
    sig: () => `v${m.version}|${on.wonders ? 1 : 0}${on.military ? 1 : 0}|${cvKey()}`,
    draw(ctx, vp, w, o) {
      const list = [];
      if (on.wonders) list.push(...wonders.list(o.Rpx).filter((it) => !painted(it, o)));
      if (on.military && o.Rpx >= 60) list.push(...forts.list(o.Rpx).filter((it) => it.tier === "major"));
      if (list.length) plaques(ctx, vp, o, list);
    },
  };

  // Screen rects (css px) where banner plates stand: a box above each sizeable city tile. Banners are drawn over the
  // static map every frame and depend on hover, so this is a conservative stand-in rather than their exact boxes.
  function bannerRects(o, vp) {
    const out = [];
    const floor = o.Rpx < 40 ? 1e5 : o.Rpx < 70 ? 4e4 : 0;
    const pad = 2 * m.w.grid.R;
    for (const [cell, city] of m.w.cityByCell) {
      if (!(city.population >= floor)) continue;
      const x = m.w.grid.cx(cell), y = m.w.grid.cy(cell);
      if (x < vp.x0 - pad || x > vp.x1 + pad || y < vp.y0 - pad || y > vp.y1 + pad) continue;
      const [sx, sy] = o.toScreen(x, y);
      const half = Math.min(110, 40 + String(city.name || "").length * 4);
      out.push([sx - half, sy - o.Rpx * 0.75 - (o.Rpx > 24 ? 52 : 30), sx + half, sy - o.Rpx * 0.35]);
    }
    return out;
  }

  function districtCells() {
    const mm = app?.cityView?.city ? app.cityView.model : null;
    const out = new Set();
    if (!mm) return out;
    for (const d of mm.placed || []) if (d && d.cell != null) out.add(d.cell);
    if ((mm.inCity || []).length && mm.city?.cell != null) out.add(mm.city.cell);
    return out;
  }

  // Name plates under the sites (screen space), skipping any that would overlap one already placed or a banner.
  function plaques(ctx, vp, o, list) {
    o.screen();
    const busy = districtCells();
    const placed = bannerRects(o, vp);
    // In the City View, the open metro's hexes carry district plaques, yield chips and site labels (drawn over the
    // map each frame), so no fort or wonder plate may stand on them: the dock lists those sites instead.
    const mm = app?.cityView?.city ? app.cityView.model : null;
    for (const t of mm?.tiles || []) {
      if (t?.x == null || t?.y == null) continue;
      const [hx, hy] = o.toScreen(t.x, t.y);
      placed.push([hx - o.Rpx * 0.95, hy - o.Rpx, hx + o.Rpx * 0.95, hy + o.Rpx * 1.05]);
    }
    const scale = Math.min(1.2, 0.85 + o.Rpx / 200);
    const g = m.w.grid;
    for (const it of list) {
      if (!inVp(it, vp, 0)) continue;
      if (busy.size && (busy.has(it.drawCell) || busy.has(g.cellAt(it.x, it.y)))) continue;
      const [sx, sy] = o.toScreen(it.x, it.y);
      const size = siteSize(it, o.Rpx);
      const text = it.data.short || it.data.name || "";
      if (!text) continue;
      const kind = it.kind === "fort" ? "fort" : it.wkind;
      const y = sy + size * 0.42;
      const box = drawPlaque(ctx, text, sx, y, { kind, scale, measureOnly: true });
      if (placed.some((p) => box[0] < p[2] && p[0] < box[2] && box[1] < p[3] && p[1] < box[3])) continue;
      placed.push(box);
      drawPlaque(ctx, text, sx, y, { kind, scale });
    }
    o.world();
  }

  return [indigenous, energy, fortsUnder, roads, rail, protectedLand, restricted, hubs, forts, wonders, plates, migration, trade];
}
