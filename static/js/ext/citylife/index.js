// City life on the real city: zoomed in on a city drawn on its real streets (ext/citytiles), its streets carry
// traffic and its parks fill with people, all painted isometric sprites (static/img/sprites/life/, index.json) like the
// buildings. An animated world-space overlay, ~30 fps, only while the "Street life" switch is on, the tab is visible and
// a real city is in view.
//
//   * Traffic on the real streets, arterials and collectors, driving on the right: cars (two models), SUVs, pickups,
//     delivery trucks, city buses, motorcycles and bicycles, in the city's commuting mix (streets.json, 2021 Census:
//     drivers, transit, cyclists, walkers); people walking on the sidewalks. Each vehicle and walker is drawn in the
//     nearest of its 8 painted directions.
//   * The parks (the parkland and park lots the city layer drew): children playing at the playgrounds (slide, swings,
//     tag, frisbee, scooters), kids running about the fields, families at the picnic tables, people on the benches,
//     walkers, joggers and dog walkers going round the paths.
//   * Canoes on the rivers and lakes in town, turning at the banks.
// Depth: everything that moves is sorted by depth against the buildings and trees the city layer drew (drawnFor), and a
// building standing in front of a car or a person hides it (its painted pixels over the thing's middle), so nothing
// walks or drives over a roof; the buildings themselves are never drawn again.
// The moving things are pictures; how many and which kinds follow the data above, where they go does not.
import { realStreetZoom, lotKm } from "../../render/art/citysprites.js";
import { asset } from "../../assets.js";

const FPS = 30;
const MAX_MOVERS = 220;
const MAX_PEOPLE = 360;
const MAX_BOATS = 6;
const TAU = Math.PI * 2;
const R1 = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[(Math.random() * a.length) | 0];
const weighted = (pairs) => { let r = Math.random() * pairs.reduce((a, p) => a + p[1], 0); for (const [v, w] of pairs) { if ((r -= w) <= 0) return v; } return pairs[0][0]; };
// speeds in km per second of real time, a little brisker than life so they read as moving
const SPEED = { car: 0.016, suv: 0.016, pickup: 0.016, bus: 0.011, truck: 0.012, moto: 0.019, bike: 0.006, walk: 0.0019 };
// sprite sets (8 directions) per kind, and their drawn width as a share of a building lot's width
const SETS = { car: ["car_red", "car_silver"], suv: ["suv"], pickup: ["pickup"], bus: ["bus"], truck: ["truck"], moto: ["moto"],
  bike: ["bike"], walk: ["man", "woman"] };
// (a car about a quarter of a house lot, a bus a third: kept small enough to read as traffic, not as buildings)
const WIDTH = { car: 0.19, suv: 0.195, pickup: 0.205, bus: 0.32, truck: 0.25, moto: 0.11, bike: 0.11, canoe: 0.2 };
const PERSON_H = 0.16; // a person's height in lot widths (larger than life, as city-builder games draw them)
// the 8 painted directions: index in the set → screen angle of travel (isometric diagonals at ±27°)
const DIRS = [[0, -153.4], [1, -90], [2, -26.6], [3, 180], [4, 0], [5, 153.4], [6, 90], [7, 26.6]];

export function install(app) {
  let streetsData = null;
  app.loadData("streets").then((d) => { streetsData = d; }, () => {});
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const on = () => (app.streetLife ? app.streetLife.on() : !reduce.matches);

  // ---- sprites -------------------------------------------------------------------------------------------------
  const spr = new Map(); // name → {img, w, h}
  let ready = false;
  // fetched once a city is shown up close (the first draw at the street zooms)
  let asked = false;
  const load = () => fetch(asset("img/sprites/life/index.json")).then((r) => r.json()).then((d) => {
    let left = Object.keys(d.sprites).length;
    const done = () => { if (--left === 0) { ready = true; app.requestDraw(); } };
    for (const [n, [w, h]] of Object.entries(d.sprites)) {
      const img = new Image();
      img.onload = () => (img.decode ? img.decode().catch(() => {}) : Promise.resolve()).then(() => { spr.set(n, { img, w, h }); done(); });
      img.onerror = done;
      img.src = asset(`img/sprites/life/${n}.webp`);
    }
  }, () => { asked = false; });
  // the sprite of a set facing (dx, dy) on screen; .turn: the angle (radians) left between its painted direction and
  // (dx, dy), by which a vehicle is turned so it runs exactly along its street
  function facing(set, dx, dy) {
    const a = (Math.atan2(dy, dx) * 180) / Math.PI;
    let best = 0, bd = 999, turn = 0;
    for (const [i, d] of DIRS) {
      const e = ((a - d + 540) % 360) - 180;
      if (Math.abs(e) < bd) { bd = Math.abs(e); best = i; turn = e; }
    }
    const sp = spr.get(`${set}${best}`);
    return sp ? { ...sp, turn: (turn * Math.PI) / 180 } : null;
  }

  // ---- the street graph around the view -----------------------------------------------------------------------
  let graph = null, graphBox = null, graphVer = "", graphAt = 0;
  const node = (x, y) => `${Math.round(x * 500)},${Math.round(y * 500)}`; // 2 m
  function buildGraph(x0, y0, x1, y1, ver) {
    const st = app.cityArt?.streets;
    if (!st) return null;
    const segs = [];
    const add = (flat, cls) => { for (let i = 0; i + 3 < flat.length; i += 4) segs.push([flat[i], flat[i + 1], flat[i + 2], flat[i + 3], cls]); };
    add(st.segsIn(x0, y0, x1, y1), 0);
    add(st.majorIn(x0, y0, x1, y1), 2);
    add(app.localRoads?.arterialsIn?.(x0, y0, x1, y1) || [], 2);
    add(app.localRoads?.collectorsIn?.(x0, y0, x1, y1) || [], 1);
    if (!segs.length) return null;
    const at = new Map();
    let total = 0;
    segs.forEach((g, i) => {
      g[5] = Math.hypot(g[2] - g[0], g[3] - g[1]);
      total += g[5];
      for (const end of [0, 1]) {
        const k = node(g[end * 2], g[end * 2 + 1]);
        let l = at.get(k);
        if (!l) at.set(k, (l = []));
        l.push([i, end]);
      }
    });
    graphBox = [x0, y0, x1, y1];
    graphVer = ver;
    return { segs, at, total };
  }
  function randomSeg(kind) {
    const { segs, total } = graph;
    for (let tries = 0; tries < 12; tries++) {
      let r = Math.random() * total;
      for (let i = 0; i < segs.length; i++) {
        if ((r -= segs[i][5]) > 0) continue;
        if (kind === "bus" && segs[i][4] === 0 && Math.random() < 0.85) break; // buses keep to the main roads
        if (kind === "truck" && segs[i][4] === 0 && Math.random() < 0.6) break;
        return i;
      }
    }
    return (Math.random() * segs.length) | 0;
  }

  // ---- movers on the streets ----------------------------------------------------------------------------------
  let movers = [];
  function spawnMover(kind) {
    const i = randomSeg(kind);
    const g = graph.segs[i];
    return { kind, set: pick(SETS[kind]), seg: i, fwd: Math.random() < 0.5, d: Math.random() * g[5], v: SPEED[kind] * R1(0.8, 1.2),
      phase: Math.random() * TAU, ttl: R1(25, 70) };
  }
  function advance(m) {
    const g = graph.segs[m.seg];
    const ex = m.fwd ? g[2] : g[0], ey = m.fwd ? g[3] : g[1];
    const opts = (graph.at.get(node(ex, ey)) || []).filter(([i]) => i !== m.seg);
    if (!opts.length) { m.fwd = !m.fwd; m.d = 0; return; } // a dead end: turn round
    const [i, end] = pick(opts);
    m.seg = i;
    m.fwd = end === 0;
    m.d = 0;
  }
  // position on the street (keeping right: the lane, the bike lane edge or the sidewalk), and the heading
  function moverPos(m, s) {
    const g = graph.segs[m.seg];
    const t = Math.min(1, m.d / (g[5] || 1e-9));
    const ax = m.fwd ? g[0] : g[2], ay = m.fwd ? g[1] : g[3], bx = m.fwd ? g[2] : g[0], by = m.fwd ? g[3] : g[1];
    const dx = (bx - ax) / (g[5] || 1), dy = (by - ay) / (g[5] || 1);
    const lane = (m.kind === "walk" ? 7 : m.kind === "bike" ? 4 : g[4] === 2 ? 3.2 : 2.2) / s;
    return [ax + (bx - ax) * t - dy * lane, ay + (by - ay) * t + dx * lane, dx, dy];
  }

  // ---- people in the parks ------------------------------------------------------------------------------------
  // kids0 slide, 1 swings, 2 soccer kick, 3 skipping rope, 4 tag, 5 sandbox, 6 scooter, 7 frisbee, 8 small bike;
  // parkfolk0 couple on a bench, 1 picnic, 2 yoga, 3 reading on a bench, 4 couple strolling, 5 throwing a stick for a
  // dog, 6 guitar on the grass, 7 a stroller, 8 an ice cream cart
  let people = [];
  let spotsSeen = null;
  let parksDone = new Set(); // the parks of spotsSeen already peopled (or passed over)
  function peopleFor(sp) {
    const L = sp.L, out = [];
    const at = (k, ox, oy) => out.push({ cx: sp.x + ox * L, cy: sp.y + oy * L, L, phase: Math.random() * TAU, still: k });
    const runner = (set, rad, w) => out.push({ cx: sp.x, cy: sp.y, L, set, a: Math.random() * TAU, rad: L * rad, w: w * (Math.random() < 0.5 ? 1 : -1), phase: Math.random() * TAU });
    if (sp.kind === 3) { // playground: the slide and swings in use, kids playing around them
      at("kids0", R1(-0.12, 0.12), R1(-0.05, 0.02));
      at(pick(["kids1", "kids5", "kids3"]), R1(-0.15, 0.15), R1(0, 0.08));
      if (Math.random() < 0.6) at(pick(["kids4", "kids7", "kids6", "kids8"]), R1(-0.2, 0.2), R1(0.04, 0.12));
      for (let k = 0; k < 1 + ((Math.random() * 2) | 0); k++) runner("child", R1(0.12, 0.26), R1(0.7, 1.3));
    } else if (sp.kind === 4) { // the soccer field
      at("kids2", R1(-0.1, 0.1), R1(-0.03, 0.03));
      for (let k = 0; k < 4; k++) runner("child", R1(0.1, 0.3), R1(0.5, 1.1));
    } else if (sp.kind === 5) { // the ball diamond
      for (let k = 0; k < 3; k++) runner("child", R1(0.08, 0.22), R1(0.25, 0.6));
      if (Math.random() < 0.5) at("parkfolk4", R1(-0.25, 0.25), R1(0.08, 0.14));
    } else if (sp.kind === 6) { // the picnic area
      at("parkfolk1", R1(-0.12, 0.12), R1(-0.02, 0.06));
      if (Math.random() < 0.6) at(pick(["parkfolk0", "parkfolk3", "parkfolk8"]), R1(-0.22, 0.22), R1(0.04, 0.12));
      if (Math.random() < 0.4) runner("child", R1(0.1, 0.2), R1(0.6, 1.2));
    } else { // a path or a pond: walkers, joggers, dog walkers going round, someone resting
      if (Math.random() < 0.45) at(pick(["parkfolk0", "parkfolk3", "parkfolk2", "parkfolk6", "parkfolk5", "parkfolk7"]), R1(-0.2, 0.2), R1(-0.04, 0.1));
      for (let k = 0; k < 1 + ((Math.random() * 2) | 0); k++) {
        const job = weighted([["man", 2], ["woman", 2], ["jogger", 2], ["dogwalker", 2]]);
        runner(job, R1(0.2, 0.34), job === "jogger" ? R1(0.9, 1.3) : R1(0.35, 0.55));
      }
    }
    return out;
  }

  // ---- canoes ----------------------------------------------------------------------------------------------------
  let boats = [];
  function spawnBoat(x0, y0, x1, y1) {
    const wet = app.realGeo?.isWater;
    if (!wet) return null;
    for (let k = 0; k < 30; k++) {
      const x = R1(x0, x1), y = R1(y0, y1);
      if (wet(x, y) && wet(x + 0.03, y) && wet(x - 0.03, y) && wet(x, y + 0.03) && wet(x, y - 0.03)) {
        return { x, y, h: Math.random() * TAU, v: R1(0.0012, 0.002), phase: Math.random() * TAU };
      }
    }
    return null;
  }

  // ---- what stands in front --------------------------------------------------------------------------------------
  // the alpha of each building picture, read once (a small copy), so a point can be tested against its painted pixels
  // (at most ALPHA_PER_FRAME new ones a frame: the first frame in a city would otherwise read them all at once)
  const alphaOf = new WeakMap();
  const ALPHA_PER_FRAME = 6;
  let alphaLeft = ALPHA_PER_FRAME;
  function alpha(img) {
    let a = alphaOf.get(img);
    if (a) return a;
    if (alphaLeft <= 0) return null;
    alphaLeft--;
    const W = 64, H = Math.max(8, Math.round((64 * img.naturalHeight) / img.naturalWidth));
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, W, H);
    a = { W, H, d: g.getImageData(0, 0, W, H).data };
    alphaOf.set(img, a);
    return a;
  }
  const opaqueAt = (d, x, y) => {
    const a = alpha(d[2]);
    if (!a) return true; // not read yet: kept hidden this frame rather than shown over a building
    let i = Math.floor(((x - d[3]) / d[5]) * a.W);
    if (d[7]) i = a.W - 1 - i; // a picture drawn mirrored
    const j = Math.floor(((y - d[4]) / d[6]) * a.H);
    return i >= 0 && j >= 0 && i < a.W && j < a.H && a.d[(j * a.W + i) * 4 + 3] > 120;
  };
  // is the thing (item: [foot y, draw, left, top, w, h, x]) covered by a building or tree in front of it?
  function hidden(it, drawn) {
    const cx = it[6] ?? it[2] + it[4] / 2, cy = it[3] + it[5] * 0.55;
    for (const i of drawn.inBox(cx, cy, cx, cy)) {
      const d = drawn.lots[i];
      if (!d || d[1] <= it[0]) continue; // behind the thing
      if (Math.abs(cx - d[0]) / (d[5] / 2) + Math.abs(it[0] - d[1]) / (d[5] / 4) <= 1) continue; // its own lot
      if (opaqueAt(d, cx, cy)) return true;
    }
    return false;
  }

  // ---- ticker and overlay ---------------------------------------------------------------------------------------
  let raf = 0, lastTick = 0, lastT = 0, live = false;
  const active = () => on() && !document.hidden;
  function tick(now) {
    raf = 0;
    if (!active()) return;
    if (now - lastTick >= (live ? 1000 / FPS - 2 : 800)) { lastTick = now; (app.requestAnim || app.requestDraw)(); }
    raf = requestAnimationFrame(tick);
  }
  const kick = () => { if (!raf && active()) raf = requestAnimationFrame(tick); };
  document.addEventListener("visibilitychange", kick);

  app.registerOverlay({
    id: "citylife", z: 61.5, space: "world", snapshot: false, live: true,
    draw(ctx, cam) {
      alphaLeft = ALPHA_PER_FRAME;
      if (!active()) { live = false; return; }
      kick();
      const s = cam.scale, Rpx = app.w.grid.R * s;
      const t = performance.now() / 1000;
      const dt = Math.min(0.1, Math.max(0, t - (lastT || t)));
      lastT = t;
      if (!asked && realStreetZoom(s / 2)) { asked = true; load(); }
      // (people cleared: the parks are peopled again from scratch when life comes back)
      const off = () => { live = false; movers = []; people = []; spotsSeen = null; };
      if (!ready || !app.realGeo?.active(Rpx) || !realStreetZoom(s) || !app.cityArt?.streets) { off(); boats = []; return; }
      const x0 = cam.x - cam.w / 2 / s, x1 = cam.x + cam.w / 2 / s, y0 = cam.y - cam.h / 2 / s, y1 = cam.y + cam.h / 2 / s;
      // the city in view: at the centre first, else at any of a 5 × 5 grid of points over the view (a city along an
      // edge or in a corner counts)
      let here = app.cityArt.cityAt(cam.x, cam.y);
      for (let i = 0; !here && i < 5; i++) for (let j = 0; !here && j < 5; j++) here = app.cityArt.cityAt(x0 + ((x1 - x0) * i) / 4, y0 + ((y1 - y0) * j) / 4);
      if (!here) { off(); return; }
      live = true;
      const ver = `${app.cityArt.streets.version()}|${app.localRoads?.version?.() ?? 0}`;
      const m = (x1 - x0) * 0.35;
      if ((!graph || ver !== graphVer || x0 < graphBox[0] || x1 > graphBox[2] || y0 < graphBox[1] || y1 > graphBox[3]) && (t - graphAt > 0.4 || !graph)) {
        graphAt = t;
        graph = buildGraph(x0 - m, y0 - m, x1 + m, y1 + m, ver);
        movers = [];
      }
      const L = lotKm(s); // a building lot's width (km): the scale of everything
      const items = []; // [foot y, draw(), left, top, w, h, x]: sorted by depth with the buildings in front of them
      // a sprite standing on (x, y), w its width in km (or 0, and h its height)
      // people stand on their feet; a vehicle sits centred on its lane point, turned to run along the street
      const put = (sp, x, y, w, h = 0, lift = 0) => {
        if (!sp) return;
        const W = w || (h * sp.w) / sp.h, H = h || (w * sp.h) / sp.w;
        const top = y - H * 0.92 - lift;
        items.push([y, () => ctx.drawImage(sp.img, x - W / 2, top, W, H), x - W / 2, top, W, H, x]);
      };
      const putVehicle = (sp, x, y, w) => {
        if (!sp) return;
        const W = w, H = (w * sp.h) / sp.w;
        items.push([y, () => {
          ctx.save();
          ctx.translate(x, y);
          if (sp.turn) ctx.rotate(sp.turn);
          ctx.drawImage(sp.img, -W / 2, -H / 2, W, H);
          ctx.restore();
        }, x - W / 2, y - H / 2, W, H, x]);
      };

      // traffic in the city's commuting mix
      if (graph) {
        const cm = streetsData?.cities?.[here.id]?.commute || { car: 0.75, transit: 0.12, walk: 0.07, bike: 0.02 };
        // light traffic: about three vehicles or walkers per km of street, fewer when zoomed out
        const want = Math.min(MAX_MOVERS, Math.round(graph.total * 3 * Math.min(1, 1300 / s) + 10));
        movers = movers.filter((q) => (q.ttl -= dt) > 0);
        while (movers.length < want) {
          const car = cm.car || 0.75;
          const kind = weighted([["car", car * 0.6], ["suv", car * 0.16], ["pickup", car * 0.1], ["truck", car * 0.08], ["moto", car * 0.06],
            ["bus", (cm.transit || 0) * 0.35], ["bike", Math.max(cm.bike || 0, 0.025) * 2], ["walk", Math.max(cm.walk || 0, 0.06) * 2.4]]);
          movers.push(spawnMover(kind));
        }
        for (const q of movers) {
          q.d += q.v * dt;
          let guard = 0;
          while (q.d > graph.segs[q.seg][5] && guard++ < 4) { q.d -= graph.segs[q.seg][5]; advance(q); }
          const [x, y, dx, dy] = moverPos(q, s);
          if (x < x0 - 0.05 || x > x1 + 0.05 || y < y0 - 0.02 || y > y1 + 0.08) continue;
          const sp = facing(q.set, dx, dy);
          if (q.kind === "walk") put(sp, x, y, 0, L * PERSON_H, Math.abs(Math.sin(t * 8 + q.phase)) * L * 0.006);
          else putVehicle(sp, x, y, L * WIDTH[q.kind]);
        }
      }

      // people in the parks the city layer drew
      const spots = app.cityArt.parks?.(app.cacheView?.()) || [];
      if (spots !== spotsSeen) {
        spotsSeen = spots;
        people = [];
        parksDone = new Set();
      }
      // each park is peopled once, when it first comes into view (a pan inside the drawn map reveals more of them)
      const fresh = spots.filter((p) => !parksDone.has(p) && p.x > x0 - 0.05 && p.x < x1 + 0.05 && p.y > y0 - 0.05 && p.y < y1 + 0.05);
      if (fresh.length) {
        const order = fresh.map((p) => [p, (p.kind === 7 || p.kind === 8 ? 1 : 0) + Math.random() * 0.5]).sort((a, b) => a[1] - b[1]);
        for (const [sp] of order) {
          parksDone.add(sp);
          if (people.length > MAX_PEOPLE) continue;
          if ((sp.kind === 7 || sp.kind === 8) && Math.random() < 0.35) continue;
          people.push(...peopleFor(sp));
        }
      }
      for (const p of people) {
        if (p.cx < x0 - 0.05 || p.cx > x1 + 0.05 || p.cy < y0 - 0.02 || p.cy > y1 + 0.08) continue;
        if (p.still) { // a group at play or at rest: a gentle bounce for the children
          const bob = p.still.startsWith("kids") ? Math.abs(Math.sin(t * 3 + p.phase)) * L * 0.006 : 0;
          put(spr.get(p.still), p.cx, p.cy, 0, L * PERSON_H * 1.25, bob);
          continue;
        }
        p.a += p.w * dt * 0.9;
        const x = p.cx + Math.cos(p.a) * p.rad, y = p.cy + Math.sin(p.a) * p.rad * 0.5;
        const dx = -Math.sin(p.a) * Math.sign(p.w), dy = Math.cos(p.a) * 0.5 * Math.sign(p.w); // along the loop
        const kid = p.set === "child";
        put(facing(p.set, dx, dy), x, y, 0, L * PERSON_H * (kid ? 0.78 : p.set === "dogwalker" ? 1.05 : 1),
          Math.abs(Math.sin(t * (kid || p.set === "jogger" ? 11 : 7) + p.phase)) * L * 0.005);
      }

      // canoes on the water in town (on the water, nothing stands in front of them)
      boats = boats.filter((b) => b.x > x0 - 0.2 && b.x < x1 + 0.2 && b.y > y0 - 0.2 && b.y < y1 + 0.2);
      const wantBoats = Math.min(MAX_BOATS, Math.round((x1 - x0) * (y1 - y0) * 0.6));
      for (let k = 0; boats.length < wantBoats && k < 3; k++) { const b = spawnBoat(x0, y0, x1, y1); if (b) boats.push(b); }
      const wet = app.realGeo?.isWater;
      for (const b of boats) {
        const nx = b.x + Math.cos(b.h) * b.v * dt, ny = b.y + Math.sin(b.h) * b.v * dt;
        if (wet && wet(nx + Math.cos(b.h) * 0.025, ny + Math.sin(b.h) * 0.025)) { b.x = nx; b.y = ny; b.h += R1(-0.12, 0.12) * dt; }
        else b.h += Math.PI * R1(0.5, 1); // the bank ahead: turn
        const sp = facing("canoe", Math.cos(b.h), Math.sin(b.h));
        if (!sp) continue;
        const W = L * WIDTH.canoe, H = (W * sp.h) / sp.w;
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(sp.turn);
        ctx.drawImage(sp.img, -W / 2, -H / 2, W, H);
        ctx.restore();
      }

      // depth: the buildings are never drawn again. A moving thing behind a building (the building's foot lower on
      // screen and its painted pixels over the thing's middle) is simply not drawn, so nothing drives or walks over a
      // roof; the lot it stands on (a playground, a picnic lawn) does not hide it
      if (!items.length) return;
      const cv = app.cacheView?.();
      const drawn = cv && Math.abs(cv.s - s) < 1e-6 * s ? app.cityArt.drawnFor?.(cv) : null;
      items.sort((a, b) => a[0] - b[0]);
      for (const it of items) {
        if (drawn && hidden(it, drawn)) continue;
        it[1]();
      }
    },
  });
}
