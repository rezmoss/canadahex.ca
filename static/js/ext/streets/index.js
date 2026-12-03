// Street life: zoomed right in on a city tile, its streets carry traffic in the city's commuting mix, cranes stand
// where homes are being built, and now and then a police scene plays out, more often where police-reported crime is
// more severe. All from streets.json:
//   * commute (2021 Census): each moving thing stands for the same number of commuters: cars for drivers and
//     passengers, buses for transit, bikes, people walking.
//   * starts (CMHC, latest 12 months): one tower crane per 8 starts per 1,000 households, at most 4.
//   * crime (incidents per 100,000 by violation): a scene starts every ~45 s at Canada's summed rate of vehicle theft,
//     break-ins, robbery and theft under $5,000, sooner where it is higher; its kind is drawn by the same rates. How it
//     ends, where, and who is in it are made up (the tooltip says so); the CSI and clearance rate are shown as context.
// Hover a crane, a police car or a vehicle for its numbers. Part of the "Animation" switch's family: its own
// "Street life" switch in the Map menu.
import { cityStreets, hasTileLandmark, tileOccluders } from "../../render/art/city.js";
import { esc } from "../../format.js";
import { LANG, t as tr } from "../../i18n.js";
import { asset } from "../../assets.js";

const FPS = 30;
const MIN_RPX = 90;
const TAU = Math.PI * 2;
const AX = 0.866, AY = 0.5;
const iso = (u, v) => [(u - v) * AX, (u + v) * AY];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pick = (a) => a[(Math.random() * a.length) | 0];
const weighted = (pairs) => { let r = Math.random() * pairs.reduce((a, p) => a + p[1], 0); for (const [v, w] of pairs) { if ((r -= w) <= 0) return v; } return pairs[0][0]; };
const fmt = (n, d = 0) => (n == null ? "–" : Number(n).toLocaleString(LANG === "fr" ? "fr-CA" : "en-CA", { maximumFractionDigits: d, minimumFractionDigits: d }));
const CAR_COLORS = ["#d94a3a", "#e8e2d0", "#3b6fd1", "#2b2b2b", "#9aa3ad", "#e0b43a", "#4f9a5a", "#f2f2f2"];
const SCENE_SECONDS = 45; // mean time between police scenes at Canada's CSI, per city in view
const CRANE_PER = 8; // housing starts per 1,000 households for each crane

export function install(app) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let on = !reduce.matches;
  const { grid } = app.w;
  const R = grid.R;
  let data = null, loading = false;
  const towns = new Map(); // city id → {city, net, nodes, cranes, agents, scene, nextScene}

  function ensureData() {
    if (data || loading) return;
    loading = true;
    app.loadData("streets").then((d) => { data = d; }, (err) => console.warn("streets.json failed to load", err)).finally(() => { loading = false; });
  }

  // The street graph of a city tile: nodes at the street crossings (half-integer grid points between blocks),
  // edges along streets that have a block on at least one side.
  function townFor(city) {
    // the layout changes once the city's landmark picture has loaded (it takes a plaza): rebuild then
    const lmNow = hasTileLandmark(city);
    if (towns.has(city.id) && (towns.get(city.id)?.lm ?? lmNow) === lmNow) return towns.get(city.id);
    let tw;
    const st = cityStreets(city, R, 200);
    if (!st) { towns.set(city.id, null); return null; }
    const solid = (l) => l.type === "reserved" || l.type === "landmark" || l.type === "lmpart"; // the capitol, the landmark plaza
    const have = new Set(st.lots.filter((l) => !solid(l)).map((l) => `${l.u},${l.v}`)); // no street through them
    const lot = (u, v) => have.has(`${u},${v}`);
    const nodes = new Map(); // "i,j" (crossing at (i+.5, j+.5)) → [neighbour keys]
    const link = (a, b) => { if (!nodes.has(a)) nodes.set(a, []); if (!nodes.has(b)) nodes.set(b, []); nodes.get(a).push(b); nodes.get(b).push(a); };
    for (const l of st.lots) {
      if (solid(l)) continue;
      for (const [di, dj] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
        const i = l.u + di, j = l.v + dj;
        // street along u (constant v = j + .5) from crossing (i, j) to (i + 1, j): blocks (i + 1, j) and (i + 1, j + 1)
        if (lot(i + 1, j) || lot(i + 1, j + 1)) { const a = `${i},${j}`, b = `${i + 1},${j}`; if (!(nodes.get(a) || []).includes(b)) link(a, b); }
        if (lot(i, j + 1) || lot(i + 1, j + 1)) { const a = `${i},${j}`, b = `${i},${j + 1}`; if (!(nodes.get(a) || []).includes(b)) link(a, b); }
      }
    }
    const keys = [...nodes.keys()];
    const d = data?.cities?.[city.id] || {};
    const cx = grid.cx(city.cell), cy = grid.cy(city.cell);
    // cranes on building blocks, the most central first among a hashed shuffle
    const nCranes = d.starts ? Math.min(4, Math.round(d.starts.per_1000 / CRANE_PER)) : 0;
    const sites = st.lots.filter((l) => l.type === "mid" || l.type === "core" || l.type === "res")
      .map((l) => ({ l, h: Math.sin((l.u * 12.9898 + l.v * 78.233 + city.cell) * 43758.5453) % 1 }))
      .sort((a, b) => Math.abs(b.h) - Math.abs(a.h)).slice(0, nCranes)
      .map(({ l }, k) => ({ u: l.u, v: l.v, ph: k * 1.7, type: l.type }));
    // Building heights by block (km, roughly as city.js paints them), to hide what passes behind a tower.
    const ci = ["town", "city", "metropolis", "megalopolis"].indexOf(st.cls) + 1;
    const lotH = new Map(st.lots.map((l) => [`${l.u},${l.v}`, l.type === "core" ? R * st.height * (0.3 + 0.55 * l.c ** 1.4)
      : l.type === "mid" ? R * 0.075 * (0.8 + ci * 0.12) * (0.6 + 0.6 * l.c) : l.type === "civic" ? R * 0.06 : l.type === "res" ? R * 0.02 : l.type === "landmark" || l.type === "lmpart" ? R * 0.35 : 0]));
    const occ = tileOccluders(city, R, 200);
    tw = { lm: lmNow, occ, city, st, nodes, keys, cx, cy, lotH, cranes: sites, agents: [], scene: null, nextScene: 0, d };
    towns.set(city.id, tw);
    return tw;
  }
  const nodeXY = (tw, key) => { const [i, j] = key.split(",").map(Number); const [x, y] = iso((i + 0.5) * tw.st.L, (j + 0.5) * tw.st.L); return [tw.cx + x, tw.cy + y]; };

  // --- movers ----------------------------------------------------------------------------------------------------
  // km per second of animation, half the first version's pace
  const SPEED = { car: 0.65, bus: 0.45, bike: 0.35, walk: 0.15, police: 1.2, getaway: 1.15, runner: 0.4, cop: 0.38 };
  function mover(tw, kind, from) {
    const a = from || pick(tw.keys);
    const nb = tw.nodes.get(a);
    if (!nb?.length) return null;
    const m = { kind, a, b: pick(nb), u: Math.random(), speed: SPEED[kind] * (0.85 + Math.random() * 0.3), color: pick(CAR_COLORS), side: Math.random() < 0.5 ? 1 : -1 };
    // which vehicle: cars of every kind, a few trucks; buses are city buses, now and then a school bus
    m.model = kind === "car" ? weighted([["sedan", 4], ["suv", 4], ["pickup", 2.5], ["minivan", 1.5], ["taxi", 0.6], ["box_truck", 0.6], ["semi", 0.3]])
      : kind === "bus" ? weighted([["bus", 4], ["school_bus", 1]]) : kind === "getaway" ? pick(["sedan", "suv", "pickup"]) : kind === "police" ? "police" : null;
    return m;
  }
  function step(tw, m, dist, prefer = null) {
    const L = tw.st.L;
    m.u += dist / L;
    while (m.u >= 1) {
      m.u -= 1;
      const nb = tw.nodes.get(m.b) || [];
      const fwd = nb.filter((k) => k !== m.a);
      let next = prefer ? prefer(m, fwd.length ? fwd : nb) : null;
      if (!next) {
        // keep straight most of the time
        const [ai, aj] = m.a.split(",").map(Number), [bi, bj] = m.b.split(",").map(Number);
        const straight = `${2 * bi - ai},${2 * bj - aj}`;
        next = fwd.includes(straight) && Math.random() < 0.65 ? straight : fwd.length ? pick(fwd) : m.a;
      }
      m.a = m.b; m.b = next;
    }
  }
  function where(tw, m) {
    const [x0, y0] = nodeXY(tw, m.a), [x1, y1] = nodeXY(tw, m.b);
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len; // to the right of travel (screen y down)
    const sw = tw.st.sw;
    const off = m.kind === "walk" || m.kind === "runner" || m.kind === "cop" ? sw * 0.62 * m.side : m.kind === "bike" ? sw * 0.38 : sw * 0.22;
    return [x0 + dx * m.u + nx * off, y0 + dy * m.u + ny * off, dx / len, dy / len];
  }

  // A vehicle as a small iso box: footprint along the street, a lighter roof raised a little.
  function vehicle(ctx, x, y, ux, uy, len, wid, hgt, body, roof, t) {
    const px = -uy, py = ux;
    const c = [[len / 2, wid / 2], [len / 2, -wid / 2], [-len / 2, -wid / 2], [-len / 2, wid / 2]].map(([a, b]) => [x + ux * a + px * b, y + uy * a + py * b]);
    ctx.fillStyle = "rgba(0,0,0,.35)";
    ctx.beginPath(); c.forEach(([a, b], k) => (k ? ctx.lineTo(a + hgt * 0.3, b + hgt * 0.15) : ctx.moveTo(a + hgt * 0.3, b + hgt * 0.15))); ctx.fill();
    ctx.fillStyle = body;
    ctx.beginPath(); c.forEach(([a, b], k) => (k ? ctx.lineTo(a, b - hgt) : ctx.moveTo(a, b - hgt))); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(c[0][0], c[0][1]); ctx.lineTo(c[3][0], c[3][1]); ctx.lineTo(c[3][0], c[3][1] - hgt); ctx.lineTo(c[0][0], c[0][1] - hgt); ctx.closePath();
    ctx.fillStyle = "rgba(0,0,0,.25)"; ctx.fill();
    if (roof) {
      const s = 0.55;
      ctx.fillStyle = roof;
      ctx.beginPath(); c.forEach(([a, b], k) => { const ax = x + (a - x) * s - ux * len * 0.05, ay = y + (b - y) * s - uy * len * 0.05 - hgt * 1.6; if (k) ctx.lineTo(ax, ay); else ctx.moveTo(ax, ay); }); ctx.fill();
    }
  }
  // Painted isometric vehicles: "_f" drives toward the lower right (front showing), "_b" toward the upper right; the
  // other two directions are their mirror images. Width on screen in street widths by kind.
  const ISO_W = { sedan: 1.15, suv: 1.2, pickup: 1.3, minivan: 1.2, taxi: 1.15, police: 1.2, box_truck: 1.5, semi: 2.4, bus: 2.0, school_bus: 1.9 };
  const ISO_PICS = new Map();
  function isoPic(name) {
    let im = ISO_PICS.get(name);
    if (!im) { im = new Image(); im.decoding = "async"; im.src = asset(`img/sprites/vehicles/iso_${name}.webp`); ISO_PICS.set(name, im); }
    return im.complete && im.naturalWidth ? im : null;
  }
  function isoCar(ctx, model, x, y, ux, uy, sw) {
    const im = isoPic(`${model}_${uy > 0 ? "f" : "b"}`);
    if (!im) return false;
    const W = sw * (ISO_W[model] || 1.2), H = (W * im.naturalHeight) / im.naturalWidth;
    ctx.save();
    ctx.translate(x, y);
    if (ux < 0) ctx.scale(-1, 1);
    ctx.drawImage(im, -W / 2, -H * 0.72, W, H);
    ctx.restore();
    return true;
  }
  function lights(ctx, x, y, sw, t) {
    const on = Math.floor(t * 6) % 2;
    ctx.fillStyle = on ? "rgba(255,40,40,.25)" : "rgba(40,90,255,.25)";
    ctx.beginPath(); ctx.arc(x, y - sw * 0.35, sw * 0.75, 0, TAU); ctx.fill();
    ctx.fillStyle = on ? "rgba(255,60,60,.95)" : "rgba(60,110,255,.95)";
    ctx.beginPath(); ctx.arc(x, y - sw * 0.5, sw * 0.1, 0, TAU); ctx.fill();
  }
  function person(ctx, x, y, h, shirt, t, run) {
    const bob = run ? Math.abs(Math.sin(t * 14)) * h * 0.12 : Math.abs(Math.sin(t * 7)) * h * 0.05;
    ctx.strokeStyle = "#2a2a2a"; ctx.lineWidth = h * 0.16; ctx.lineCap = "round";
    const sw = Math.sin(t * (run ? 14 : 7)) * h * 0.18;
    ctx.beginPath(); ctx.moveTo(x, y - h * 0.4 - bob); ctx.lineTo(x - sw, y); ctx.moveTo(x, y - h * 0.4 - bob); ctx.lineTo(x + sw, y); ctx.stroke();
    ctx.fillStyle = shirt; ctx.fillRect(x - h * 0.14, y - h * 0.85 - bob, h * 0.28, h * 0.48);
    ctx.fillStyle = "#e8c8a8"; ctx.beginPath(); ctx.arc(x, y - h * 0.97 - bob, h * 0.13, 0, TAU); ctx.fill();
  }
  // Is a point on the street (screen offset from the hex centre, km) behind a building or the landmark? It is when it
  // falls inside the outline of something standing further forward (its footprint's front corner lower on screen).
  const inside = (poly, x, y) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };
  function hiddenAt(tw, x, y) {
    const rx = x - tw.cx, ry = y - tw.cy;
    for (const o of tw.occ) if (!o.low && o.front > ry + tw.st.sw * 0.2 && inside(o.poly, rx, ry)) return true;
    return false;
  }
  function hidden(tw, gu, gv) { const [x, y] = iso(gu * tw.st.L, gv * tw.st.L); return hiddenAt(tw, tw.cx + x, tw.cy + y); }
  // Cut out of the drawing the outlines of the buildings standing in front of (x, y): each clip keeps what lies
  // outside one outline, and the clips intersect, so a vehicle partly behind a tower shows only its open part.
  function clipFront(ctx, tw, x, y, r) {
    const rx = x - tw.cx, ry = y - tw.cy;
    for (const o of tw.occ) {
      if (o.front <= ry) continue;
      const b = o.box || (o.box = o.poly.reduce((a, [px, py]) => [Math.min(a[0], px), Math.min(a[1], py), Math.max(a[2], px), Math.max(a[3], py)], [Infinity, Infinity, -Infinity, -Infinity]));
      if (rx + r < b[0] || rx - r > b[2] || ry + r < b[1] || ry - r * 2 > b[3]) continue;
      ctx.beginPath();
      ctx.rect(tw.cx + b[0] - r * 4, tw.cy + b[1] - r * 4, b[2] - b[0] + r * 8, b[3] - b[1] + r * 8);
      o.poly.forEach(([px, py], k) => (k ? ctx.lineTo(tw.cx + px, tw.cy + py) : ctx.moveTo(tw.cx + px, tw.cy + py)));
      ctx.closePath();
      ctx.clip("evenodd");
    }
  }
  function drawMover(ctx, tw, m, t) {
    const [x, y, ux, uy] = where(tw, m);
    m.x = x; m.y = y;
    m.hidden = hiddenAt(tw, x, y - tw.st.sw * 0.3);
    if (m.hidden && !m.always) return;
    ctx.save();
    clipFront(ctx, tw, x, y, tw.st.sw * 1.6);
    drawMoverAt(ctx, tw, m, t, x, y, ux, uy);
    ctx.restore();
  }
  function drawMoverAt(ctx, tw, m, t, x, y, ux, uy) {
    const sw = tw.st.sw;
    if (m.model && isoCar(ctx, m.model, x, y, ux, uy, sw)) { if (m.kind === "police" && m.lights) lights(ctx, x, y, sw, t); }
    else if (m.kind === "car" || m.kind === "getaway") vehicle(ctx, x, y, ux, uy, sw * 0.8, sw * 0.36, sw * 0.14, m.color, "rgba(210,230,245,.9)", t);
    else if (m.kind === "bus") vehicle(ctx, x, y, ux, uy, sw * 1.5, sw * 0.4, sw * 0.22, "#2f6fb0", "#e8eef2", t);
    else if (m.kind === "police") {
      vehicle(ctx, x, y, ux, uy, sw * 0.84, sw * 0.37, sw * 0.14, "#f4f4f4", "#1b1b1b", t);
      if (m.lights) { // red and blue flashing on the roof, with a glow
        const on = Math.floor(t * 6) % 2;
        ctx.fillStyle = on ? "rgba(255,40,40,.95)" : "rgba(40,90,255,.95)";
        ctx.beginPath(); ctx.arc(x, y - sw * 0.34, sw * 0.09, 0, TAU); ctx.fill();
        ctx.fillStyle = on ? "rgba(255,40,40,.22)" : "rgba(40,90,255,.22)";
        ctx.beginPath(); ctx.arc(x, y - sw * 0.25, sw * 0.7, 0, TAU); ctx.fill();
      }
    } else if (m.kind === "bike") {
      ctx.strokeStyle = "#222"; ctx.lineWidth = sw * 0.04;
      ctx.beginPath(); ctx.arc(x - ux * sw * 0.1, y - uy * sw * 0.1, sw * 0.06, 0, TAU); ctx.arc(x + ux * sw * 0.1, y + uy * sw * 0.1, sw * 0.06, 0, TAU); ctx.stroke();
      person(ctx, x, y - sw * 0.06, sw * 0.28, m.color, t, false);
    } else if (m.kind === "walk") person(ctx, x, y, sw * 0.42, m.color, t + m.u * 3, false);
    else if (m.kind === "runner") person(ctx, x, y, sw * 0.45, "#3a3a44", t, true);
    else if (m.kind === "cop") { person(ctx, x, y, sw * 0.45, "#1d2a4a", t, true); ctx.fillStyle = "#1d2a4a"; ctx.fillRect(x - sw * 0.08, y - sw * 0.5, sw * 0.16, sw * 0.04); }
  }

  // --- cranes ----------------------------------------------------------------------------------------------------
  function crane(ctx, tw, c, t) {
    const L = tw.st.L;
    const [bx, by] = iso(c.u * L, c.v * L);
    const x = tw.cx + bx + L * 0.12, y = tw.cy + by;
    const H = R * Math.max(0.16, tw.st.height * 0.55), jib = L * 0.75, w = L * 0.035;
    const ang = Math.sin(t * 0.18 + c.ph) * 1.2; // the jib swings slowly
    ctx.strokeStyle = "#e0a820"; ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - H); ctx.stroke(); // mast
    ctx.lineWidth = w * 0.4; // lattice
    for (let k = 0; k < 8; k++) { const y0 = y - (H * k) / 8, y1 = y - (H * (k + 1)) / 8; ctx.beginPath(); ctx.moveTo(x - w * 0.6, y0); ctx.lineTo(x + w * 0.6, y1); ctx.stroke(); }
    const jx = Math.cos(ang) * jib * AX, jy = Math.sin(ang) * jib * AY; // jib end on the iso ground plane
    ctx.lineWidth = w * 0.8;
    ctx.beginPath(); ctx.moveTo(x - jx * 0.3, y - H - jy * 0.3); ctx.lineTo(x + jx, y - H + jy); ctx.stroke();
    ctx.fillStyle = "#5a5a5a"; ctx.fillRect(x - jx * 0.3 - w, y - H - jy * 0.3 - w, w * 2, w * 2); // counterweight
    ctx.fillStyle = "#e0a820"; ctx.fillRect(x - w * 1.2, y - H - w * 2.4, w * 2.4, w * 2); // cab
    const drop = H * (0.45 + 0.25 * Math.sin(t * 0.5 + c.ph)); // hook line and a load
    const hx = x + jx * 0.7, hy = y - H + jy * 0.7;
    ctx.strokeStyle = "rgba(40,40,40,.8)"; ctx.lineWidth = w * 0.25;
    ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(hx, hy + drop); ctx.stroke();
    ctx.fillStyle = "#8a6a48"; ctx.fillRect(hx - w * 1.5, hy + drop, w * 3, w * 1.4);
    c.box = [x, y - H / 2, Math.max(jib * 0.6, w * 6), H / 2 + w * 3];
  }

  // --- police scenes ---------------------------------------------------------------------------------------------
  function sceneKind(cr) {
    const r = cr.rates || {};
    return weighted([["auto", r.vehicle_theft || 0], ["breakin", r.break_enter || 0], ["robbery", r.robbery || 0], ["theft", r.theft_under || 0]]);
  }
  // A crossing in view and not behind a tower, for a scene to start where it can be seen.
  function openNode(tw) {
    const ok = tw.keys.filter((k) => {
      const [i, j] = k.split(",").map(Number);
      const [x, y] = nodeXY(tw, k);
      return x > view.x0 && x < view.x1 && y > view.y0 && y < view.y1 && !hidden(tw, i + 0.5, j + 0.5);
    });
    return ok.length ? pick(ok) : null;
  }
  function startScene(tw, t) {
    const cr = tw.d.crime;
    const at = openNode(tw);
    if (!at) return;
    const kind = sceneKind(cr);
    // How a scene ends is not data: the chase runs for a while and turns out of sight, the patrol car waits at the
    // house with its lights on.
    const sc = { kind, t0: t, dur: 12, movers: [], phase: "act", tw };
    if (kind === "auto") {
      const thief = mover(tw, "getaway", at);
      const cop = thief && mover(tw, "police", thief.a);
      if (!thief || !cop) return;
      cop.b = thief.b; cop.u = Math.max(0, thief.u - 1.4); thief.color = pick(CAR_COLORS); cop.lights = true; cop.delay = 1.2;
      sc.thief = thief; sc.cop = cop; sc.movers = [thief, cop];
    } else if (kind === "breakin") {
      const [ai, aj] = at.split(",").map(Number);
      const near = tw.st.lots.filter((l) => l.type === "res" && Math.abs(l.u - ai - 0.5) < 3 && Math.abs(l.v - aj - 0.5) < 3);
      const l = near.length ? pick(near) : tw.st.lots.find((q) => q.u === ai + 1 && q.v === aj + 1) || pick(tw.st.lots);
      const [bx, by] = iso(l.u * tw.st.L, l.v * tw.st.L);
      sc.house = [tw.cx + bx, tw.cy + by];
      const cop = mover(tw, "police", openNode(tw) || at); if (!cop) return; cop.lights = true;
      sc.cop = cop; sc.movers = [cop];
    } else {
      const thief = mover(tw, "runner", at);
      const cop = thief && mover(tw, "cop", thief.a);
      if (!thief || !cop) return;
      cop.b = thief.b; cop.u = Math.max(0, thief.u - 0.8); cop.side = thief.side;
      sc.thief = thief; sc.cop = cop; sc.movers = [thief, cop];
    }
    tw.scene = sc;
  }
  function playScene(ctx, tw, sc, t, dt) {
    const age = t - sc.t0;
    const L = tw.st.L;
    if (sc.kind === "breakin") {
      const [hx, hy] = sc.house, sw = tw.st.sw;
      if (age < 5) { // a figure with a flashlight at the house
        person(ctx, hx + L * 0.12, hy + L * 0.05, sw * 0.3, "#2a2a32", t * 0.3, false);
        ctx.fillStyle = `rgba(255,240,170,${0.35 + 0.25 * Math.sin(t * 9)})`;
        ctx.beginPath(); ctx.moveTo(hx + L * 0.1, hy - sw * 0.2); ctx.lineTo(hx - L * 0.02, hy - sw * 0.35); ctx.lineTo(hx + L * 0.02, hy - sw * 0.05); ctx.fill();
      }
      // the police car drives toward the house, then waits there with its lights on
      const cop = sc.cop;
      const [cx, cy] = [cop.x ?? hx, cop.y ?? hy];
      if (age > 2 && Math.hypot(cx - hx, cy - hy) > L * 0.6) step(tw, cop, cop.speed * dt, (m, opts) => nearest(tw, opts, hx, hy));
      drawMover(ctx, tw, cop, t);
      sc.box = [hx, hy, L * 0.5, L * 0.4];
      return age > sc.dur;
    }
    const { thief, cop } = sc;
    if (sc.phase === "act") {
      step(tw, thief, thief.speed * dt);
      if (age > (cop.delay || 0)) step(tw, cop, cop.speed * dt, (m, opts) => (opts.includes(thief.a) ? thief.a : opts.includes(thief.b) ? thief.b : null));
      if (age > 8) { sc.phase = "gone"; sc.stopAt = t; }
    } else { // both run on and fade out of sight
      step(tw, thief, thief.speed * dt);
      step(tw, cop, cop.speed * dt, (m, opts) => (opts.includes(thief.a) ? thief.a : opts.includes(thief.b) ? thief.b : null));
    }
    const fade = sc.phase === "gone" ? clamp(1 - (t - sc.stopAt) / 1.5, 0, 1) : 1;
    ctx.save(); ctx.globalAlpha = fade;
    drawMover(ctx, tw, thief, t);
    drawMover(ctx, tw, cop, t);
    ctx.restore();
    sc.box = [cop.x, cop.y, L * 0.4, L * 0.3];
    return age > sc.dur || (sc.phase !== "act" && t - sc.stopAt > 1.6);
  }
  function nearest(tw, opts, x, y) {
    let best = null, bd = Infinity;
    for (const k of opts) { const [nx, ny] = nodeXY(tw, k); const d = Math.hypot(nx - x, ny - y); if (d < bd) { bd = d; best = k; } }
    return best;
  }

  // --- ticker and overlay -----------------------------------------------------------------------------------------
  let raf = 0, lastTick = 0, lastT = 0, busy = false;
  const OFFENCES = ["vehicle_theft", "break_enter", "robbery", "theft_under"];
  const offenceSum = (r) => OFFENCES.reduce((a, k) => a + ((r || {})[k] || 0), 0);
  const active = () => on && !document.hidden;
  function tick(now) {
    raf = 0;
    if (!active()) return;
    if (now - lastTick >= (busy ? 1000 / FPS - 2 : 700)) { lastTick = now; (app.requestAnim || app.requestDraw)(); }
    raf = requestAnimationFrame(tick);
  }
  const kick = () => { if (!raf && active()) raf = requestAnimationFrame(tick); };
  document.addEventListener("visibilitychange", kick);
  reduce.addEventListener?.("change", () => { if (reduce.matches && on) { on = false; towns.forEach((tw) => tw && (tw.agents = [], tw.scene = null)); } });
  app.ui.addMapToggle({
    id: "streets", label: "Street life", icon: "t-trade", default: !reduce.matches,
    title: "Zoomed in on a city: traffic on its streets in its commuting mix, people in its parks, canoes on its rivers",
    get: () => on,
    set: (v) => { on = !!v; kick(); app.requestDraw(); },
  });

  app.streetLife = { on: () => on && !reduce.matches }; // ext/citylife follows the same switch
  let shown = []; // towns drawn this frame (for hit testing)
  let view = { x0: 0, x1: 0, y0: 0, y1: 0 };
  app.registerOverlay({
    id: "streets", z: 61, space: "world", snapshot: false, live: true,
    draw(ctx, cam) {
      if (!active()) return;
      kick();
      const t = performance.now() / 1000;
      const dt = clamp(t - (lastT || t), 0, 0.1);
      lastT = t;
      const s = cam.scale, Rpx = R * s;
      shown = [];
      if (Rpx < MIN_RPX) { busy = false; return; }
      ensureData();
      if (!data) return;
      const x0 = cam.x - cam.w / 2 / s - R, x1 = cam.x + cam.w / 2 / s + R, y0 = cam.y - cam.h / 2 / s - R, y1 = cam.y + cam.h / 2 / s + R;
      view = { x0: cam.x - cam.w / 2 / s, x1: cam.x + cam.w / 2 / s, y0: cam.y - cam.h / 2 / s, y1: cam.y + cam.h / 2 / s };
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      let scenes = 0;
      // a city drawn as real tiles (ext/citytiles) has no hex streets to animate while the real geography is shown
      const real = app.realGeo?.active(Rpx) && app.w.realCityIds ? app.w.realCityIds : null;
      for (const city of app.data.cities) {
        if (city.cell == null || real?.has(String(city.id))) continue;
        const cx = grid.cx(city.cell), cy = grid.cy(city.cell);
        if (cx < x0 || cx > x1 || cy < y0 || cy > y1) continue;
        const tw = townFor(city);
        if (!tw) continue;
        shown.push(tw);
        tw.sim = (tw.sim || 0) + dt; // each city's own scene clock runs only while it is on screen
        // traffic in the commuting mix
        const cm = tw.d.commute || data.canada.commute;
        const want = clamp(Math.round(tw.keys.length * 0.35), 6, 28);
        tw.agents = tw.agents.filter((m) => m.ttl > 0);
        while (tw.agents.length < want) {
          const kind = weighted([["car", cm.car], ["bus", cm.transit], ["walk", cm.walk], ["bike", cm.bike]]);
          const m = mover(tw, kind);
          if (!m) break;
          m.ttl = 20 + Math.random() * 30;
          tw.agents.push(m);
        }
        for (const m of tw.agents) { m.ttl -= dt; if (m !== hovered) step(tw, m, m.speed * dt); drawMover(ctx, tw, m, t); }
        // cranes
        for (const c of tw.cranes) crane(ctx, tw, c, t);
        // police scenes
        const cr = tw.d.crime;
        if (cr && !tw.scene && scenes < 2) {
          const mean = SCENE_SECONDS * offenceSum(data.canada.rates) / Math.max(1, offenceSum(cr.rates));
          if (!tw.nextScene) tw.nextScene = tw.sim + clamp(mean * Math.random(), 4, 150); // the same rule from the start
          if (tw.sim > tw.nextScene) {
            startScene(tw, tw.sim);
            tw.nextScene = tw.sim + clamp(mean * (0.6 + Math.random() * 0.8), 8, 150);
          }
        }
        if (tw.scene) { scenes++; if (playScene(ctx, tw, tw.scene, tw.sim || 0, dt)) tw.scene = null; }
      }
      busy = shown.length > 0;
    },
  });
  kick();

  // --- hover: cranes, police scenes and vehicles tell their numbers -----------------------------------------------
  let hovered = null;
  function hitAt(x, y) {
    for (const tw of shown) {
      if (tw.scene?.box) { const [bx, by, hw, hh] = tw.scene.box; if (Math.abs(x - bx) < hw && Math.abs(y - by) < hh) return { kind: "police", tw }; }
      for (const c of tw.cranes) if (c.box) { const [bx, by, hw, hh] = c.box; if (Math.abs(x - bx) < hw && Math.abs(y - by) < hh) return { kind: "crane", tw }; }
      const sw = tw.st.sw;
      for (const m of tw.agents) if (m.x != null && !m.hidden && Math.hypot(x - m.x, y - m.y) < sw * 0.6) return { kind: "traffic", tw, m };
    }
    return null;
  }
  const pct = (v) => `${fmt(v * 100, 0)} %`.replace(" %", LANG === "fr" ? " %" : "%");
  function tip(h) {
    const tw = h.tw, d = tw.d, name = esc(tw.city.name);
    const f = (str, ...v) => v.reduce((acc, x, k) => acc.replace(`{${k}}`, x), tr(str));
    if (h.kind === "crane") {
      const st = d.starts;
      return `<b>${esc(tr("Building homes"))} · ${name}</b><br>${esc(f("{0} housing starts in 12 months ({1} per 1,000 households)", fmt(st.units), fmt(st.per_1000, 1)))}<br>` +
        `<span class="muted">CMHC, ${esc(data.starts_window.join(" – "))}. ${esc(tr("Cranes are a symbol of how much is being built: one per 8 starts a year per 1,000 households (2021 Census), rounded, at most 4. Starts count homes, not sites; where the cranes stand is not data."))}</span>`;
    }
    if (h.kind === "police") {
      const c = d.crime, n = data.canada, r = c.rates || {};
      const row = (label, k) => `${esc(tr(label))} ${fmt(r[k])} <span class="muted">(${esc(tr("Canada"))} ${fmt(n.rates[k])})</span>`;
      const caveat = tw.city.crime?.caveat;
      return `<b>${esc(tr("Police-reported crime"))} · ${esc(tw.city.full || tw.city.name)}</b><br>` +
        `${esc(f("Incidents per 100,000 people, {0}", c.rates_year))}: ${row("vehicle theft", "vehicle_theft")}, ${row("break-ins", "break_enter")}, ${row("robbery", "robbery")}, ${row("theft under $5,000", "theft_under")}<br>` +
        `${esc(f("Crime Severity Index {0}", c.year))}: ${fmt(c.csi, 1)} <span class="muted">(${esc(tr("Canada"))} ${fmt(n.csi, 1)})</span> · ${esc(tr("Weighted clearance rate"))}: ${fmt(c.clearance, 1)} %<br>` +
        (caveat ? `<span class="muted">${esc(tr(caveat))}</span><br>` : "") +
        `<span class="muted">${esc(tr("Scenes play more often where these four offences are more frequent per person, and their kind follows the same rates. Places, people and endings are made up: an illustration of the rates, not real events. Figures cover the police services serving the metro area, which do not match its boundary exactly."))}</span>`;
    }
    const cm = d.commute || {};
    const pct = (v) => `${fmt((v || 0) * 100, 0)} %`;
    return `<b>${esc(tr("Getting to work"))} · ${name}</b><br>${esc(tr("Car"))} ${pct(cm.car)} · ${esc(tr("Transit"))} ${pct(cm.transit)} · ${esc(tr("Walk"))} ${pct(cm.walk)} · ${esc(tr("Bike"))} ${pct(cm.bike)} · ${esc(tr("Other"))} ${pct(cm.other)}<br>` +
      `<span class="muted">${esc(tr("Main mode of commuting, May 2021 Census (during the pandemic: transit use was below normal; people working at home are not counted). Each moving symbol stands for the same share of commuters: a bus is a transit rider, not a bus count; other modes are not drawn."))}</span>`;
  }
  app.registerStaticLayer({
    id: "streets-hit", z: 64, minRpx: MIN_RPX,
    visible: () => on,
    sig: () => "0",
    draw() {},
    hit: (x, y) => (on ? hitAt(x, y) : null),
    tooltip: tip,
  });
  app.on("hover", (h) => { hovered = h?.layer === "streets-hit" ? h.item?.m || null : null; });
  app.streets = { towns, get scenes() { return [...towns.values()].filter((t) => t?.scene).map((t) => ({ city: t.city.name, kind: t.scene.kind })); },
    play(id, kind) { const tw = towns.get(id); if (!tw) return false; startScene(tw, tw.sim || 0); if (kind && tw.scene) { tw.scene = null; let n = 0; do { startScene(tw, tw.sim || 0); } while (tw.scene?.kind !== kind && ++n < 50); } return tw.scene?.kind; } };
}
