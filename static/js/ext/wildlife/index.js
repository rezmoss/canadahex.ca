// Wildlife: animals appear where people have recorded them, in the months they are seen (wildlife.json, from GBIF
// observations 2015–2025). A moose walks across a hex in northern Ontario, geese fly over in spring and fall, a humpback
// blows off Newfoundland in summer, belugas roll in the St. Lawrence. Hover an animal to hold it still; click it for its
// card: names, Species at Risk Act status, the records behind it, its months, a Wikipedia summary and a photo.
//
// The chance of a species on a hex grows with the log of its records there (records cluster where observers are)
// times its month's share of its busiest month. A few animals at a time; "Wildlife" switch in the Map menu.
import { birdStyle, bob, drawBird, drawQuad, leap, quadFor, roll, splash, whale } from "./draw.js";
import { esc } from "../../format.js";
import { LANG, t as tr } from "../../i18n.js";
import { asset } from "../../assets.js";

const FPS = 30;
const TAU = Math.PI * 2;
const MIN_RPX = 6;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const NF = new Intl.NumberFormat(LANG === "fr" ? "fr-CA" : "en-CA");
const fmt = (n) => NF.format(Math.round(n));

// How each marine motif surfaces.
const MARINE = {
  orca: { kind: "leap", n: 2, len: 13, rise: 8, color: "#14161a", fin: 6, patch: true, dur: 6 },
  beluga: { kind: "pod", n: 3, len: 9, color: "#eef2f2", dur: 5.5 },
  narwhal: { kind: "pod", n: 2, len: 11, color: "#8a8f8a", tusk: true, dur: 5.5 },
  minke: { kind: "pod", n: 1, len: 14, color: "#3c4650", fin: 2.5, dur: 5 },
  humpback: { kind: "whale", len: 18, color: "#2e3640", fin: 1.5, blow: "bushy", flukes: true, white: true, dur: 7 },
  fin: { kind: "whale", len: 22, color: "#4a525a", fin: 2, blow: "tall", dur: 6.5 },
  right: { kind: "whale", len: 18, color: "#1c1e22", blow: "v", flukes: true, callus: true, dur: 7 },
  bowhead: { kind: "whale", len: 18, color: "#1d2024", blow: "v", flukes: true, dur: 7 },
  gray: { kind: "whale", len: 16, color: "#7a8088", blow: "bushy", flukes: true, mottle: true, dur: 7 },
  dolphin: { kind: "leap", n: 3, len: 7, rise: 6, color: "#4f5a64", belly: "#d8dde2", dur: 4 },
  seal: { kind: "bob", color: "#6f6a62", w: 2.4, h: 1.6, head: 1.4, whiskers: true, dur: 7 },
  walrus: { kind: "bob", color: "#9a6e56", w: 4, h: 2.4, head: 2.2, tusks: true, whiskers: true, dur: 7 },
  otter: { kind: "bob", color: "#5a4030", otter: true, dur: 8 },
  salmon: { kind: "leap", n: 3, len: 5, rise: 5, color: "#b8433a", belly: "#e8d8c8", hump: true, dur: 4.5 },
};
// Walking speeds (css px per second) and how long a walk lasts.
const WALK = { moose: 5, deer: 7, elk: 6, caribou: 7, bison: 4, bear: 4, canid: 9, fox: 8, beaver: 3, goat: 4, sheep: 5, muskox: 3, lynx: 6, raccoon: 5 };
// Antlers: bulls and bucks carry them from about May to December (moose, deer, elk; caribou bulls June to November);
// caribou cows grow smaller ones in summer and keep them through the winter, dropping them around calving in June.
function antlersOf(motif, male, month) {
  if (!["moose", "deer", "elk", "caribou"].includes(motif)) return null;
  if (motif === "caribou") return male ? (month >= 5 && month <= 10 ? "full" : null) : month === 5 ? null : "small";
  return male && month >= 4 ? "full" : null;
}

// Painted sprites (static/img/sprites/wildlife, facing right; drawn at this width in css px at the base zoom).
const SPRITE_W = { moose: 46, moose_cow: 42, elk: 42, elk_cow: 38, caribou: 38, white_tailed_deer: 32, deer_doe: 30, mule_deer: 32,
  bison: 44, black_bear: 36, grizzly: 40, polar_bear: 42, wolf: 32, coyote: 28, red_fox: 24, arctic_fox: 22, arctic_fox_summer: 22,
  beaver: 20, mountain_goat: 30, bighorn: 30, muskox: 36, lynx: 26, raccoon: 20,
  orca: 40, dolphin: 24, salmon: 15, beluga: 30, narwhal: 34, minke: 40, humpback: 54, humpback_tail: 24, fin: 62, right: 50,
  gray: 48, bowhead: 52, seal: 11, walrus: 17, otter: 20 };
const IMG = new Map();
// 4-frame walk cycles (static/img/sprites/wildlife/anim/<name>.webp: frames side by side), painted like the stills.
const ANIM = new Map();
function anim(name) {
  let im = ANIM.get(name);
  if (!im) { im = new Image(); im.decoding = "async"; im.onerror = () => { im.failed = true; }; im.src = asset(`img/sprites/wildlife/anim/${name}.webp`); ANIM.set(name, im); }
  return im.complete && im.naturalWidth ? im : null;
}
function sprite(name) {
  let im = IMG.get(name);
  if (!im) { im = new Image(); im.decoding = "async"; im.src = asset(`img/sprites/wildlife/${name}.webp`); IMG.set(name, im); }
  return im.complete && im.naturalWidth ? im : null;
}
// Which picture: females and young bulls without antlers get the antlerless one; the arctic fox's summer coat.
function spriteFor(sp, a, month) {
  const k = sp.key;
  if (k === "moose" && a.antlers !== "full") return "moose_cow";
  if (k === "elk" && a.antlers !== "full") return "elk_cow";
  if (k === "white_tailed_deer" && a.antlers !== "full") return "deer_doe";
  if (k === "arctic_fox" && month >= 5 && month <= 8) return "arctic_fox_summer";
  return SPRITE_W[k] ? k : SPRITE_W[sp.motif] ? sp.motif : null;
}
// Draw a sprite with its bottom centre at (x, y), w css px wide (k: km per css px).
function blit(ctx, im, w, k, x = 0, y = 0) {
  const W = w * k, H = (W * im.naturalHeight) / im.naturalWidth;
  ctx.drawImage(im, x - W / 2, y - H, W, H);
  return H;
}

export function install(app) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let on = !reduce.matches;
  const w = app.w;
  const { grid } = w;
  const R = grid.R;
  const owner = w.raw.owner;
  const water = w.raw.water || w.water || [];
  const qMonth = Number(new URLSearchParams(location.search).get("month"));
  const month = qMonth >= 1 && qMonth <= 12 ? qMonth - 1 : new Date().getMonth(); // ?month=7 previews July

  let data = null, loading = false;
  let byCell = null; // cell → [[speciesIndex, records], ...]
  let weight = null; // cell → spawn weight this month
  function prepare(d) {
    data = d;
    byCell = new Map();
    weight = new Float32Array(grid.size);
    for (const row of d.cells) {
      const c = row[0], list = [];
      for (let j = 1; j < row.length; j += 2) {
        const sp = d.species[row[j]];
        const m = sp.season[month];
        if (!m || !fits(sp, c)) continue;
        const wt = Math.log1p(row[j + 1]) * m;
        list.push([row[j], row[j + 1], wt]);
        weight[c] += wt;
      }
      if (list.length) byCell.set(c, list);
    }
    for (const sp of d.species) sp.quad = quadFor(sp, month);
  }
  function fits(sp, c) {
    if (sp.habitat !== "air" && w.cityByCell.has(c)) return false; // not through a city's buildings
    if (sp.habitat === "land") return owner[c] >= 0;
    if (sp.habitat === "sea") return owner[c] < 0 && (water[c] === 1 || water[c] === 2);
    return true;
  }
  const openWater = (c) => { for (let d = 0; d < 6; d++) { const j = grid.neighbour(c, d); if (j < 0 || owner[j] >= 0 || !water[j]) return false; } return true; };
  let retryAt = 0, tries = 0;
  function ensureData(Rpx) {
    if (data || loading || Rpx < MIN_RPX || performance.now() < retryAt || tries >= 3) return;
    loading = true;
    tries++;
    app.loadData("wildlife").then((d) => { if (d) prepare(d); else retryAt = performance.now() + 20000 * tries; },
      (err) => { retryAt = performance.now() + 20000 * tries; console.warn("wildlife.json failed to load", err); })
      .finally(() => { loading = false; });
  }

  // --- agents --------------------------------------------------------------------------------------------------
  let agents = [], nextSpawn = 0, hovered = null, lastT = 0, busy = false;
  const maxAgents = (Rpx) => (Rpx < 10 ? 2 : Rpx < 20 ? 3 : 4);
  const sigCache = { sig: "", cells: [], total: 0 };
  function visible(v) {
    const sig = `${Math.round(v.x0)},${Math.round(v.y0)},${Math.round(v.x1)},${Math.round(v.y1)}`;
    if (sigCache.sig === sig) return sigCache;
    const cells = [];
    let total = 0;
    const c0 = Math.max(0, Math.floor(v.x0 / grid.W)), c1 = Math.min(grid.cols - 1, Math.ceil(v.x1 / grid.W));
    const r0 = Math.max(0, Math.floor(v.y0 / (1.5 * R))), r1 = Math.min(grid.rows - 1, Math.ceil(v.y1 / (1.5 * R)));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const i = r * grid.cols + c;
      if (weight[i] > 0) { cells.push(i); total += weight[i]; }
    }
    Object.assign(sigCache, { sig, cells, total });
    return sigCache;
  }
  function spawn(v, now) {
    const vis = visible(v);
    if (!vis.total) return;
    let r = Math.random() * vis.total, cell = vis.cells[0];
    for (const c of vis.cells) { if ((r -= weight[c]) <= 0) { cell = c; break; } }
    const list = byCell.get(cell);
    let s = Math.random() * list.reduce((a, e) => a + e[2], 0), pickE = list[0];
    for (const e of list) { if ((s -= e[2]) <= 0) { pickE = e; break; } }
    const sp = data.species[pickE[0]];
    const m = MARINE[sp.motif];
    if (m && sp.habitat === "sea" && m.kind !== "bob" && !openWater(cell)) return; // a whale needs room: not by the shore
    // On the real map an animal needs a real spot of its kind: land animals on land, swimmers, seals, whales and fish
    // in the sea or a lake (a whale with room around it); a few tries inside its hex, else none this time.
    const realMap = !!app.realGeo?.active(R * app.cam.scale);
    const swims = sp.habitat === "sea" || (MARINE[sp.motif] && sp.group !== "bird") || sp.motif === "loon" || sp.motif === "puffin";
    const flies = !swims && !sp.quad;
    const good = (x, y) => {
      if (!realMap || flies) return true;
      const wet = app.realGeo.isWater(x, y);
      if (!swims) return !wet;
      if (!wet) return false;
      if (m && m.kind !== "bob") return [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dy]) => app.realGeo.isWater(x + dx * R * 0.15, y + dy * R * 0.15));
      return true;
    };
    let x = 0, y = 0, ok = false;
    for (let t = 0; t < 6 && !ok; t++) {
      x = grid.cx(cell) + (Math.random() - 0.5) * R * 0.9;
      y = grid.cy(cell) + (Math.random() - 0.5) * R * 0.9;
      ok = good(x, y);
    }
    if (!ok) return;
    const a = { sp, cell, records: pickE[1], x, y, age: 0, real: realMap, dir: Math.random() < 0.5 ? 1 : -1, seed: Math.random(), born: now };
    if (sp.quad) { a.mode = "walk"; a.dur = 9 + Math.random() * 4; a.antlers = antlersOf(sp.motif, Math.random() < 0.5, month); }
    else if (MARINE[sp.motif] && sp.group !== "bird") { a.mode = "sea"; a.m = MARINE[sp.motif]; a.dur = a.m.dur; }
    else if (sp.motif === "loon" || sp.motif === "puffin") { a.mode = "swim"; a.dur = 8; }
    else { a.mode = "fly"; a.dur = 8 + Math.random() * 2; a.ang = Math.random() * TAU; a.flock = sp.motif === "goose" ? 5 + ((Math.random() * 5) | 0) : sp.motif === "crane" ? 2 : 1; }
    agents.push(a);
  }

  // --- ticker ----------------------------------------------------------------------------------------------------
  let raf = 0, lastTick = 0;
  const active = () => on && !document.hidden;
  function tick(now) {
    raf = 0;
    if (!active()) return;
    if (now - lastTick >= (busy ? 1000 / FPS - 2 : 700)) { lastTick = now; (app.requestAnim || app.requestDraw)(); }
    raf = requestAnimationFrame(tick);
  }
  const kick = () => { if (!raf && active()) raf = requestAnimationFrame(tick); };
  document.addEventListener("visibilitychange", kick);
  reduce.addEventListener?.("change", () => { if (reduce.matches && on) { on = false; agents = []; } });

  app.ui.addMapToggle({
    id: "wildlife", label: "Wildlife", icon: "w-landmark", default: !reduce.matches,
    title: "Animals where and when people have recorded them (GBIF observations); click one for its card",
    get: () => on,
    set: (v) => { on = !!v; if (!on) { agents = []; closeCard(); } kick(); app.requestDraw(); },
  });

  app.registerOverlay({
    id: "wildlife", z: 59, space: "world", snapshot: false, live: true,
    draw(ctx, cam) {
      if (!active()) return;
      kick();
      const now = performance.now() / 1000;
      const dt = clamp(now - (lastT || now), 0, 0.1);
      lastT = now;
      const s = cam.scale;
      const v = { s, x0: cam.x - cam.w / 2 / s, x1: cam.x + cam.w / 2 / s, y0: cam.y - cam.h / 2 / s, y1: cam.y + cam.h / 2 / s, Rpx: R * s };
      ensureData(v.Rpx);
      if (!data || v.Rpx < MIN_RPX) { agents = []; busy = false; return; }
      const pad = 2 * R;
      agents = agents.filter((a) => a.age < a.dur && a.x > v.x0 - pad && a.x < v.x1 + pad && a.y > v.y0 - pad && a.y < v.y1 + pad);
      if (now > nextSpawn && agents.length < maxAgents(v.Rpx)) { spawn(v, now); nextSpawn = now + 1.2 + Math.random() * 1.6; }
      const k = clamp(v.Rpx / 14, 1, 2.6) / s; // drawing units (css px at the base size) → km
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      for (const a of agents) {
        if (a !== hovered) a.age += dt;
        const p = a.age / a.dur;
        const fade = clamp(Math.min(a.age, a.dur - a.age) / 0.7, 0, 1);
        ctx.save();
        ctx.globalAlpha = a.mode === "sea" ? 1 : fade;
        drawAgent(ctx, a, p, k, a.seed * 10 + a.age, a === hovered ? 0 : dt); // the agent's own clock: it stops while hovered
        ctx.restore();
        if (a === hovered) ring(ctx, a, k);
      }
      busy = agents.length > 0;
    },
  });
  kick();

  function drawAgent(ctx, a, p, k, now, dt) {
    const sp = a.sp;
    if (a.mode === "walk") {
      const held = a === hovered;
      if (!held) {
        const nx = a.x + a.dir * (WALK[sp.motif] || 5) * k * dt;
        const nose = grid.cellAt(nx + a.dir * sp.quad.L * k * 0.6, a.y), tail = grid.cellAt(nx - a.dir * sp.quad.L * k * 0.6, a.y);
        const dry = (xx) => !a.real || !app.realGeo?.isWater(xx, a.y); // the real shore, on the real map
        if (nose >= 0 && tail >= 0 && fits(sp, nose) && fits(sp, tail) && dry(nx + a.dir * sp.quad.L * k * 0.6)) a.x = nx;
        else a.dir = -a.dir; // turn back at the shore
      }
      ctx.translate(a.x, a.y);
      ctx.scale(a.dir, 1);
      const name = spriteFor(sp, a, month), im = name && sprite(name);
      const ph = a.age * (WALK[sp.motif] || 5) * 0.9;
      const strip = name && anim(name);
      if (strip || im) {
        const w = SPRITE_W[name];
        ctx.fillStyle = "rgba(0,0,0,.28)"; // shadow under the feet
        ctx.beginPath(); ctx.ellipse(0, 0, w * 0.42 * k, w * 0.07 * k, 0, 0, TAU); ctx.fill();
        let H;
        if (strip) { // the walk cycle: four painted frames, stepping in time with the distance walked
          const fw = strip.naturalWidth / 4, fh = strip.naturalHeight;
          const f = Math.floor(a.age * 6 * Math.sqrt((WALK[sp.motif] || 5) / 5)) % 4; // about 6 steps a second
          const W = w * k * 1.06; H = (W * fh) / fw;
          ctx.drawImage(strip, f * fw, 0, fw, fh, -W / 2, -H, W, H);
        } else {
          ctx.save();
          ctx.translate(0, -Math.abs(Math.sin(ph)) * w * 0.025 * k); // a step's lift
          H = blit(ctx, im, w, k);
          ctx.restore();
        }
        a.box = [w * 0.5 * k, H, 1];
      } else {
        ctx.fillStyle = "rgba(0,0,0,.22)";
        ctx.beginPath(); ctx.ellipse(0, 0.3 * k, sp.quad.L * 0.55 * k, 1.1 * k, 0, 0, TAU); ctx.fill();
        drawQuad(ctx, sp.quad, k, ph, a.antlers);
        a.box = [sp.quad.L * 0.75 * k, (sp.quad.G + sp.quad.D + 4) * k, 0.5];
      }
    } else if (a.mode === "fly") {
      const held = a === hovered;
      if (!held) { a.x += Math.cos(a.ang) * 22 * k * dt; a.y += Math.sin(a.ang) * 22 * k * dt; }
      if (sp.motif === "eagle" && !held) a.ang += dt * 0.5; // soaring in wide circles
      const b = birdStyle(sp);
      const flap = sp.motif === "eagle" ? 0.2 * Math.sin(now * 2) : Math.sin(now * (sp.motif === "goose" ? 7 : 5) + a.seed * 9);
      const shadow = sp.motif !== "eagle";
      for (let j = 0; j < a.flock; j++) {
        // a V: the leader at the front, the rest staggered back along both arms
        const arm = j === 0 ? 0 : (j % 2 ? 1 : -1) * Math.ceil(j / 2);
        const bx = -Math.abs(arm) * 7 * k, by = arm * 6 * k;
        ctx.save();
        ctx.translate(a.x, a.y);
        ctx.rotate(a.ang);
        ctx.translate(bx, by);
        if (shadow) { ctx.save(); ctx.globalAlpha *= 0.18; ctx.translate(4 * k, 7 * k); drawBird(ctx, { ...b, body: "#000", wing: "#000", head: "#000", tail: null, chin: null, tips: null, beak: null }, k, flap, false); ctx.restore(); }
        drawBird(ctx, b, k, flap + j * 0.3, sp.key === "snow_goose" || sp.key === "snowy_owl" || sp.key === "gannet");
        ctx.restore();
      }
      a.box = [b.span * 0.6 * k + a.flock * 3 * k, b.span * 0.6 * k + a.flock * 3 * k, 0];
    } else if (a.mode === "swim") {
      ctx.translate(a.x, a.y);
      ctx.scale(a.dir, 1);
      if (owner[a.cell] >= 0 && !a.real) { // hex map, a land hex: a drawn pond stands for the lakes the hexes cannot show
        ctx.fillStyle = "rgba(80,140,195,.55)";
        ctx.beginPath(); ctx.ellipse(2 * k, 0.6 * k, (sp.motif === "puffin" ? 12 : 9) * k, 3 * k, 0, 0, TAU); ctx.fill();
      }
      const n = sp.motif === "puffin" ? 3 : 1;
      for (let j = 0; j < n; j++) {
        ctx.save();
        ctx.translate(j * 4 * k, (j % 2) * 2 * k);
        const dive = sp.motif === "loon" && p > 0.45 && p < 0.65; // the loon dives and comes back up
        if (!dive) swimmer(ctx, sp, k, now + j);
        ctx.restore();
      }
      a.box = sp.motif === "loon" && p > 0.45 && p < 0.65 ? null : [8 * k, 6 * k, 0.5]; // under water: nothing to hover
    } else if (a.mode === "sea") {
      const m = a.m;
      ctx.translate(a.x, a.y);
      ctx.scale(a.dir, 1);
      if (sp.group === "fish" && owner[a.cell] >= 0 && !a.real) { // hex map: salmon on a land hex, a river pool
        ctx.fillStyle = "rgba(90,150,200,.4)";
        ctx.beginPath(); ctx.ellipse(8 * k, 0.5 * k, 24 * k, 3 * k, 0, 0, TAU); ctx.fill();
      }
      if (!seaSprite(ctx, a, p, k)) { // pictures not loaded yet: the drawn version
        if (m.kind === "pod") for (let j = 0; j < m.n; j++) roll(ctx, k, (p - j * 0.15) / 0.7, { ...m, dx: j * m.len * 0.7, dy: j * 2.5 });
        else if (m.kind === "whale") whale(ctx, k, p, m);
        else if (m.kind === "leap") for (let j = 0; j < m.n; j++) leap(ctx, k, ((p * 3) % 1.2 - j * 0.12) / 0.75, { ...m, dx: j * m.len * 0.8 });
        else if (m.kind === "bob") bob(ctx, k, p, now, m);
        a.box = [(m.len || 6) * 1.2 * k, (m.len || 6) * 0.8 * k, 0.4];
      }
    }
  }
  // Whales, seals and fish from their pictures: a jump in an arc (orca, dolphin, salmon), a back or head rising out of
  // the water and sinking again (the rest; a humpback then lifts its tail), a head bobbing (seal, walrus), an otter
  // afloat. The waterline clips what is under it, with rings where they break the surface.
  function seaSprite(ctx, a, p, k) {
    const sp = a.sp, m = a.m, name = spriteFor(sp, a, month), im = name && sprite(name);
    // painted 4-frame sequences (surfacing, a leap, a seal looking round): played once over the appearance
    const seq = name && anim(`sea_${name}`);
    if (seq) {
      const w = SPRITE_W[name] * (name === "humpback" ? 1.1 : 1.25);
      const fw = seq.naturalWidth / 4, fh = seq.naturalHeight;
      const f = Math.min(3, Math.floor(p * 4));
      const W = w * k, H = (W * fh) / fw;
      const leap = m.kind === "leap";
      const rise = leap ? Math.sin(p * Math.PI) * W * 0.35 : 0;
      const n = m.kind === "pod" ? m.n : sp.motif === "dolphin" ? 2 : 1;
      for (let j = 0; j < n; j++) {
        const fj = Math.min(3, Math.max(0, f - j));
        ctx.save();
        ctx.translate(j * W * 0.55 + (p - 0.5) * W * (leap ? 0.8 : 0.2), j * 2.5 * k);
        ctx.beginPath(); ctx.rect(-W * 2, -W * 3, W * 4, W * 3); ctx.clip(); // the waterline
        ctx.drawImage(seq, fj * fw, 0, fw, fh, -W / 2, -H - rise + (leap ? H * 0.25 : H * 0.04), W, H);
        ctx.restore();
        ctx.save(); ctx.translate(j * W * 0.55, 0); splash(ctx, k, (p * 2) % 1, w * 0.3); ctx.restore();
      }
      a.box = [W * 0.6 + (n - 1) * W * 0.3, H, 1];
      return true;
    }
    if (!im) return false;
    const w = SPRITE_W[name];
    const water = () => { ctx.beginPath(); ctx.rect(-w * 3 * k, -w * 3 * k, w * 6 * k, w * 3 * k); ctx.clip(); };
    if (m.kind === "leap") {
      const n = m.n || 1;
      for (let j = 0; j < n; j++) {
        const q = ((p * (sp.group === "fish" ? 3 : 1.6)) % 1.25 - j * 0.14) / 0.8;
        if (q < 0 || q > 1) continue;
        const x = (q - 0.5) * w * 1.3 * k + j * w * 0.7 * k, y = -Math.sin(q * Math.PI) * w * 0.55 * k;
        ctx.save(); water(); ctx.translate(x, y); ctx.rotate((q - 0.5) * 0.7); blit(ctx, im, w, k, 0, (w * 0.18) * k); ctx.restore();
        ctx.save(); ctx.translate(x - w * 0.5 * k, 0); splash(ctx, k, q * 2, w * 0.18); ctx.restore();
        ctx.save(); ctx.translate(x + w * 0.4 * k, 0); splash(ctx, k, q * 2 - 1, w * 0.18); ctx.restore();
      }
      a.box = [w * 0.9 * k, w * 0.6 * k, 1];
      return true;
    }
    if (m.kind === "bob") {
      const show = Math.min(1, Math.sin(p * Math.PI) * 1.5);
      ctx.save();
      ctx.globalAlpha *= Math.max(0, show);
      const y = Math.sin(a.age * 2.4) * 0.6 * k;
      if (name !== "otter") water();
      blit(ctx, im, w, k, 0, y + (name === "otter" ? w * 0.25 * k : w * 0.35 * k));
      ctx.restore();
      ctx.save(); ctx.translate(0, 1 * k); splash(ctx, k, (p * 3) % 1, w * 0.35); ctx.restore();
      a.box = [w * 0.6 * k, w * 0.8 * k, 1];
      return true;
    }
    // surfacing: rise, hold, sink; a pod shows its members one after another
    const n = m.kind === "pod" ? m.n : 1;
    let H = 0;
    for (let j = 0; j < n; j++) {
      const q = (p - j * 0.14) / (1 - (n - 1) * 0.14);
      if (q < 0 || q > 1) continue;
      let img = im, ww = w, qq = q;
      if (name === "humpback" && q > 0.55) { const tail = sprite("humpback_tail"); if (tail) { img = tail; ww = SPRITE_W.humpback_tail; qq = (q - 0.55) / 0.45; } }
      else if (name === "humpback") qq = q / 0.55;
      const rise = Math.sin(qq * Math.PI); // 0 → 1 → 0
      const hh = (ww * k * img.naturalHeight) / img.naturalWidth;
      const dx = j * w * 0.55 * k + (qq - 0.5) * w * 0.25 * k, dy = j * 2.5 * k;
      ctx.save(); ctx.translate(dx, dy);
      ctx.save(); water(); blit(ctx, img, ww, k, 0, hh * (1 - Math.min(1, rise * 1.15)) + hh * 0.08); ctx.restore();
      splash(ctx, k, qq, ww * 0.45);
      ctx.restore();
      H = Math.max(H, hh);
    }
    a.box = [w * 0.6 * k + (n - 1) * w * 0.3 * k, H, 1];
    return true;
  }
  function swimmer(ctx, sp, k, ph) {
    const y = Math.sin(ph * 2) * 0.4 * k;
    ctx.strokeStyle = "rgba(240,248,255,.6)"; ctx.lineWidth = 0.6 * k;
    ctx.beginPath(); ctx.moveTo(-6 * k, 1 * k); ctx.lineTo(-2 * k, 0.6 * k); ctx.moveTo(-6 * k, -0.4 * k); ctx.lineTo(-2 * k, 0); ctx.stroke(); // wake
    if (sp.motif === "loon") {
      ctx.fillStyle = "#121212"; ctx.beginPath(); ctx.ellipse(0, y, 4 * k, 1.5 * k, 0, Math.PI, TAU); ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,.8)"; for (let j = 0; j < 4; j++) ctx.fillRect((-2.6 + j * 1.2) * k, y - 1 * k, 0.5 * k, 0.4 * k);
      ctx.fillStyle = "#0e1a14"; ctx.beginPath(); ctx.arc(3.6 * k, y - 2.4 * k, 1.2 * k, 0, TAU); ctx.fill();
      ctx.strokeStyle = "#0e1a14"; ctx.lineWidth = 1 * k; ctx.beginPath(); ctx.moveTo(2.8 * k, y - 1 * k); ctx.lineTo(3.4 * k, y - 2.2 * k); ctx.stroke();
      ctx.fillStyle = "#c03030"; ctx.beginPath(); ctx.arc(3.9 * k, y - 2.6 * k, 0.3 * k, 0, TAU); ctx.fill();
      ctx.fillStyle = "#222"; ctx.beginPath(); ctx.moveTo(4.6 * k, y - 2.6 * k); ctx.lineTo(6 * k, y - 2.3 * k); ctx.lineTo(4.6 * k, y - 2 * k); ctx.fill();
    } else { // puffin
      ctx.fillStyle = "#151515"; ctx.beginPath(); ctx.ellipse(0, y, 2.4 * k, 1.2 * k, 0, Math.PI, TAU); ctx.fill();
      ctx.fillStyle = "#f0eee8"; ctx.beginPath(); ctx.arc(1.8 * k, y - 1.6 * k, 0.95 * k, 0, TAU); ctx.fill();
      ctx.fillStyle = "#e8632a"; ctx.beginPath(); ctx.moveTo(2.6 * k, y - 2 * k); ctx.lineTo(3.7 * k, y - 1.5 * k); ctx.lineTo(2.6 * k, y - 1.1 * k); ctx.fill();
    }
  }
  function ring(ctx, a, k) {
    const [hw, hh, up] = a.box || [6 * k, 6 * k, 0.5];
    ctx.strokeStyle = "rgba(255,230,160,.9)";
    ctx.lineWidth = 1.2 * k;
    ctx.beginPath(); ctx.ellipse(a.x, a.y - hh * up, hw + 2 * k, hh * 0.6 + 2 * k, 0, 0, TAU); ctx.stroke();
  }

  // --- hover and click: a static layer that draws nothing, so the map's hit testing can find the moving animals ----
  function hitAgent(x, y) {
    for (let j = agents.length - 1; j >= 0; j--) {
      const a = agents[j];
      if (!a.box) continue;
      const [hw, hh, up] = a.box;
      if (Math.abs(x - a.x) < hw && y < a.y + hh * (1 - up) + hw * 0.1 && y > a.y - hh * (up || 1) - hw * 0.1) return a;
    }
    return null;
  }
  app.registerStaticLayer({
    id: "wildlife-hit", z: 63, minRpx: MIN_RPX,
    visible: () => on,
    sig: () => "0",
    draw() {},
    hit: (x, y) => (on ? hitAgent(x, y) : null),
    tooltip: (a) => `<b>${esc(LANG === "fr" ? a.sp.name_fr : a.sp.name)}</b> <span class="muted"><i>${esc(a.sp.sci)}</i></span><br>` +
      `<span class="muted">${esc(tr("Click for its card"))}</span>`,
    click: (a) => { openCard(a); return true; },
  });
  app.on("hover", (h) => { hovered = h?.layer === "wildlife-hit" ? h.item : null; });

  // --- the card ----------------------------------------------------------------------------------------------------
  let card = null;
  let lastFocus = null;
  function closeCard() { if (!card) return; card.remove(); card = null; lastFocus?.focus?.(); lastFocus = null; }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && card) { e.preventDefault(); e.stopImmediatePropagation(); closeCard(); } }, true);
  function monthName(m, len = "short") { return new Date(2026, m, 1).toLocaleString(LANG === "fr" ? "fr-CA" : "en-CA", { month: len }); }
  function openCard(a) {
    closeCard();
    const sp = a.sp;
    const name = LANG === "fr" ? sp.name_fr : sp.name, other = LANG === "fr" ? sp.name : sp.name_fr;
    const about = (LANG === "fr" && sp.about_fr) || sp.about || "";
    const short = about.length > 420 ? about.slice(0, about.lastIndexOf(" ", 400)) + "…" : about;
    const wiki = (LANG === "fr" && sp.wiki_fr) || sp.wiki;
    const peak = sp.season.indexOf(1);
    const bars = sp.season.map((s, m) => `<span class="wc-m${m === month ? " now" : ""}" title="${esc(monthName(m, "long"))}: ${Math.round(s * 100)}%"><i style="height:${Math.max(2, Math.round(s * 100))}%"></i></span>`).join("");
    const img = sp.image;
    const status = sp.status || {};
    card = document.createElement("div");
    card.className = "panel wild-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", name);
    card.innerHTML = `
      <button class="wc-close" aria-label="${esc(tr("Close"))}">×</button>
      ${img ? `<a class="wc-photo" href="${esc(img.page)}" target="_blank" rel="noopener"><img src="${esc(img.src)}" alt="${esc(name)}" loading="lazy"></a>` : ""}
      <div class="wc-body">
        <h3>${esc(name)}</h3>
        <div class="wc-sub">${esc(other)} · <i>${esc(sp.sci)}</i></div>
        <div class="wc-row"><b>${esc(tr("Species at Risk Act"))}:</b> ${esc(tr(status.sara || "unknown"))}${status.cosewic ? `<br><span class="muted">${esc(tr(status.cosewic.startsWith("COSEWIC") ? status.cosewic : `COSEWIC: ${status.cosewic}`))}</span>` : ""}</div>
        <div class="wc-row"><b>${esc(tr("Records"))}:</b> ${a.records ? esc(tr("{0} near here, {1} on the map").replace("{0}", fmt(a.records)).replace("{1}", fmt(sp.records))) : esc(tr("{0} on the map").replace("{0}", fmt(sp.records)))} <span class="muted">(${esc(tr("GBIF observations in Canada, 2015–2025; shore records count on the nearest land or sea hex"))})</span></div>
        <div class="wc-row"><b>${esc(tr("When it is recorded"))}:</b> <span class="muted">${esc(tr("across Canada, each month as a share of the busiest"))} (${esc(monthName(peak, "long"))})</span>
          <div class="wc-months">${bars}</div>
          <div class="wc-mlab">${sp.season.map((_, m) => `<span>${esc(monthName(m, "narrow"))}</span>`).join("")}</div></div>
        ${short ? `<p class="wc-about">${esc(short)}</p>` : ""}
        <div class="wc-links">
          ${wiki ? `<a href="${esc(wiki)}" target="_blank" rel="noopener">Wikipedia</a>` : ""}
          <a href="${esc(sp.gbif)}" target="_blank" rel="noopener">${esc(tr("GBIF records"))}</a>
          ${status.source ? `<a href="${esc(status.source)}" target="_blank" rel="noopener">${esc(tr("Species at Risk Act"))}</a>` : ""}
        </div>
        <div class="wc-credit muted">${img ? `${esc(tr("Photo (cropped)"))}: <a href="${esc(img.page)}" target="_blank" rel="noopener">${esc(img.artist || "Wikimedia Commons")}</a>${img.credit && img.credit !== img.artist ? `, ${esc(img.credit)}` : ""}, <a href="${esc(img.license_url || img.page)}" target="_blank" rel="noopener">${esc(img.license)}</a>. ` : ""}${esc(tr("Text: excerpt from"))} <a href="${esc(wiki || "https://wikipedia.org")}" target="_blank" rel="noopener">Wikipedia</a>, <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>. ${esc(tr("Status applies to the populations named; others are not on Schedule 1."))} ${esc(tr("The animal shows where and when people recorded it; the drawing (and any pond under a swimming bird) is not to scale and not mapped."))}</div>
      </div>`;
    card.querySelector(".wc-close").onclick = closeCard;
    lastFocus = document.activeElement;
    document.body.appendChild(card);
    card.querySelector(".wc-close").focus();
  }

  // For checks and screenshots: app.wildlife.show("moose", x, y)
  app.wildlife = {
    show(key, x, y) {
      if (!data) return false;
      const sp = data.species.find((s) => s.key === key);
      if (!sp) return false;
      const cell = grid.cellAt(x, y);
      const list = byCell.get(cell) || [];
      const k = data.species.indexOf(sp);
      const a = { sp, cell, records: list.find((e) => e[0] === k)?.[1] || 0, x, y, age: 0, dir: 1, seed: 0.3, born: 0 };
      if (sp.quad) { a.mode = "walk"; a.dur = 30; a.antlers = antlersOf(sp.motif, true, month); }
      else if (MARINE[sp.motif] && sp.group !== "bird") { a.mode = "sea"; a.m = MARINE[sp.motif]; a.dur = a.m.dur; }
      else if (sp.motif === "loon" || sp.motif === "puffin") { a.mode = "swim"; a.dur = 30; }
      else { a.mode = "fly"; a.dur = 30; a.ang = 0; a.flock = sp.motif === "goose" ? 7 : sp.motif === "crane" ? 2 : 1; }
      agents.push(a);
      return true;
    },
    open(key) { const sp = data?.species.find((s) => s.key === key); if (sp) openCard({ sp, records: 0 }); },
    get agents() { return agents.map((a) => ({ key: a.sp.key, x: a.x, y: a.y, mode: a.mode })); },
    get month() { return month; },
    ready: () => !!data,
  };
}
