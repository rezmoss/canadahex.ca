// Explorers: who else is on the map right now. A pill at the bottom of the map (beside the minimap; top right on
// phones) with a live dot, the flags of the countries people are visiting from and how many are exploring; live
// bubbles above it as people arrive or move ("Brave Loon 🇩🇪 is exploring Halifax"), and a list of everyone on the
// map when it is clicked. Click a bubble or a row to fly to the place.
//
// Real visitors only: the presence service (workers/presence/, on canadahex.ca/api/presence) counts browsers that
// have the page open. Each gets a made-up name (names.js) from a random id kept in localStorage; the flag is the
// country Cloudflare sees. Where someone is "exploring" is the city or province in the middle of their view, sent as
// an id ("c:535", "p:AB"), never as text. Nothing is shown when the service cannot be reached (e.g. under
// `hugo server`); ?presence=<url> points the page at another service (`wrangler dev`).
import { LANG } from "../../i18n.js";
import { esc } from "../../format.js";
import { explorerName } from "./names.js";

const API = new URLSearchParams(location.search).get("presence") || "/api/presence";
const KEY = "canadahex.explorer";
const BEAT = 30_000; // heartbeat while the tab is visible (the service forgets an explorer after 75 s)
const RETRY = 120_000; // after the service failed twice
const SEND_GAP = 8_000; // a change of place is sent at most this often (else it waits for the heartbeat)
const TOAST_MS = 7_000;
const MAX_TOASTS = 3;
const FR = LANG === "fr";

const S = FR ? {
  now: "explorent en ce moment", one: "explore en ce moment", aria: "Qui explore la carte",
  head: "En exploration", you: "Vous", alone: "Vous êtes seul pour l’instant : partagez la carte!",
  join: (n, c) => `<b>${n}</b> <span class="ex-dim">(${c})</span> vient d’arriver`,
  move: (n, p) => `<b>${n}</b> <span class="ex-dim">explore</span> ${p}`,
  exploring: "explore", whole: "toute la carte", somewhere: "pays inconnu", justNow: "à l’instant",
  note: "Les noms sont inventés. Le drapeau indique le pays de chaque visiteur; rien d’autre n’est conservé.",
} : {
  now: "exploring now", one: "exploring now", aria: "Who is exploring the map",
  head: "Exploring now", you: "You", alone: "Just you for now: share the map!",
  join: (n, c) => `<b>${n}</b> <span class="ex-dim">from ${c} just arrived</span>`,
  move: (n, p) => `<b>${n}</b> <span class="ex-dim">is exploring</span> ${p}`,
  exploring: "exploring", whole: "the whole map", somewhere: "somewhere", justNow: "just now",
  note: "Names are made up. Flags show each visitor’s country; nothing else is kept.",
};

// --- flags: emoji where the system draws them (not Windows), else the two letters on a chip -------------------------
const FLAG_EMOJI = (() => {
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 20;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.textBaseline = "top";
    x.font = '16px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
    x.fillText("\u{1F1E8}\u{1F1E6}", 0, 0);
    const d = x.getImageData(0, 0, 20, 20).data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 0 && (Math.abs(d[i] - d[i + 1]) > 40 || Math.abs(d[i + 1] - d[i + 2]) > 40)) return true; // colour
    }
  } catch { /* no canvas */ }
  return false;
})();
let regions = null;
try { regions = new Intl.DisplayNames([FR ? "fr-CA" : "en-CA"], { type: "region" }); } catch { /* old browser */ }
const countryName = (cc) => {
  if (!cc) return S.somewhere;
  try { return regions?.of(cc) || cc; } catch { return cc; }
};
function flag(cc, cls = "") {
  const title = esc(countryName(cc));
  if (!cc) return `<span class="ex-flag ex-flag-none ${cls}" title="${title}">🌐</span>`;
  if (!FLAG_EMOJI) return `<span class="ex-flag ex-flag-cc ${cls}" title="${title}">${esc(cc)}</span>`;
  const f = String.fromCodePoint(...[...cc].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));
  return `<span class="ex-flag ${cls}" title="${title}">${f}</span>`;
}

function browserId() {
  const make = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
  try {
    let v = localStorage.getItem(KEY);
    if (!/^[0-9a-f]{16,32}$/.test(v || "")) localStorage.setItem(KEY, (v = make()));
    return v;
  } catch {
    return make(); // private mode: a new explorer each visit
  }
}

export function install(app) {
  if (!window.fetch || !window.crypto?.getRandomValues) return;
  const id = browserId();
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");

  // --- where this explorer is looking ------------------------------------------------------------------------------
  const states = () => app.w.raw.states || [];
  function myWhere() {
    const st = app.state;
    if (st.selectedCity) return `c:${st.selectedCity.id}`;
    if (st.selectedState != null && states()[st.selectedState]) return `p:${states()[st.selectedState].abbr}`;
    const va = app.visibleArea();
    const mx = (va.x0 + va.x1) / 2, my = (va.y0 + va.y1) / 2;
    const [x, y] = app.cam.toWorld(mx, my);
    const span = (va.x1 - va.x0) / app.cam.scale; // km across the view
    if (span > 2200) return "ca";
    let best = null, bd = Infinity;
    for (const c of app.data.cities) {
      const d = (c.x - x) ** 2 + (c.y - y) ** 2;
      if (d < bd) { bd = d; best = c; }
    }
    if (best && Math.sqrt(bd) < Math.max(35, span * 0.3)) return `c:${best.id}`;
    const cell = app.cellAt(mx, my);
    const o = cell >= 0 ? app.w.raw.owner?.[cell] : -1;
    return o >= 0 && states()[o] ? `p:${states()[o].abbr}` : "ca";
  }
  function place(where) {
    if (where?.startsWith("c:")) {
      const c = app.cityById.get(where.slice(2));
      if (c) return { name: c.name, sub: c.states?.[0] || "", go: () => app.selectCity(c) };
    }
    if (where?.startsWith("p:")) {
      const ab = where.slice(2);
      const s = states().find((q) => q.abbr === ab);
      if (s) return { name: FR ? s.name_fr || s.name : s.name, sub: "", go: () => app.selectState(ab) };
    }
    return { name: S.whole, sub: "", go: () => app.home() };
  }
  const placeLink = (where) => {
    const p = place(where);
    return `<button type="button" class="ex-place" data-where="${esc(where || "ca")}">${esc(p.name)}${p.sub ? `<span class="ex-sub">, ${esc(p.sub)}</span>` : ""}</button>`;
  };

  // --- DOM -----------------------------------------------------------------------------------------------------------
  const root = document.createElement("div");
  root.id = "explorers";
  root.hidden = true;
  root.setAttribute("data-no-i18n", ""); // composed here in both languages
  root.innerHTML = `
    <div class="ex-feed" aria-live="off"></div>
    <div class="ex-pop panel" role="dialog" aria-label="${esc(S.head)}" hidden></div>
    <button type="button" class="ex-pill panel" aria-expanded="false" aria-label="${esc(S.aria)}">
      <span class="ex-live" aria-hidden="true"><i></i></span>
      <span class="ex-flags" aria-hidden="true"></span>
      <span class="ex-count"><b>1</b> <span class="ex-label">${esc(S.one)}</span></span>
    </button>`;
  document.body.append(root);
  const feed = root.querySelector(".ex-feed");
  const pop = root.querySelector(".ex-pop");
  const pill = root.querySelector(".ex-pill");
  const countEl = pill.querySelector(".ex-count b");
  const labelEl = pill.querySelector(".ex-label");
  const flagsEl = pill.querySelector(".ex-flags");

  // the lens dock keeps clear of the pill (style.css: body.has-explorers #lens-area)
  new ResizeObserver(() => document.body.style.setProperty("--ex-w", `${pill.offsetWidth}px`)).observe(pill);

  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-where]");
    if (b) {
      e.stopPropagation();
      place(b.dataset.where).go();
      openPop(false);
      return;
    }
    if (e.target.closest(".ex-pill")) openPop(pop.hidden);
  });
  document.addEventListener("pointerdown", (e) => { if (!pop.hidden && !root.contains(e.target)) openPop(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !pop.hidden) openPop(false); });
  function openPop(on) {
    pop.hidden = !on;
    pill.setAttribute("aria-expanded", String(on));
    root.classList.toggle("ex-open", on);
    if (on) renderPop();
  }

  // --- state from the service ----------------------------------------------------------------------------------------
  const data = { n: 1, me: null, people: [], now: Date.now() };
  let after = 0, first = true, fails = 0, inflight = false, timer = 0, lastSent = 0, sentWhere = null;

  async function beat() {
    clearTimeout(timer);
    if (document.hidden || inflight) return;
    inflight = true;
    const where = myWhere();
    try {
      const r = await fetch(API, { method: "POST", body: JSON.stringify({ id, where, after }), cache: "no-store", credentials: "omit" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      fails = 0;
      lastSent = Date.now();
      sentWhere = where;
      apply(d);
    } catch {
      if (++fails >= 2) show(false);
    } finally {
      inflight = false;
      timer = setTimeout(beat, fails >= 2 ? RETRY : BEAT);
    }
  }

  function apply(d) {
    const prevN = data.n;
    Object.assign(data, { n: d.n || 1, me: d.me, people: d.people || [], now: d.now || Date.now() });
    const evs = (d.events || []).filter((e) => e.s > after);
    after = Math.max(after, d.seq || 0);
    if (first) {
      first = false;
      show(true);
      // the last couple of things that happened in the past two minutes, so the feed is not empty on arrival
      enqueue(evs.filter((e) => data.now - e.t < 120_000).slice(-2));
    } else enqueue(evs);
    renderPill(prevN);
    if (!pop.hidden) renderPop();
  }

  function show(on) {
    root.hidden = !on;
    document.body.classList.toggle("has-explorers", on);
    if (!on) openPop(false);
  }

  // --- the pill --------------------------------------------------------------------------------------------------------
  function renderPill(prevN) {
    countEl.textContent = data.n.toLocaleString(FR ? "fr-CA" : "en-CA");
    labelEl.textContent = data.n === 1 ? S.one : S.now;
    if (prevN !== data.n && !reduce.matches) {
      countEl.classList.remove("ex-bump");
      void countEl.offsetWidth; // restart the animation
      countEl.classList.add("ex-bump");
    }
    const tally = new Map();
    for (const p of [data.me, ...data.people]) if (p) tally.set(p.cc, (tally.get(p.cc) || 0) + 1);
    const top = [...tally.entries()].sort((a, b) => b[1] - a[1]);
    flagsEl.innerHTML = top.slice(0, 4).map(([cc]) => flag(cc, "ex-coin")).join("")
      + (top.length > 4 ? `<span class="ex-coin ex-more">+${top.length - 4}</span>` : "");
    pill.setAttribute("aria-label", `${S.aria}: ${data.n} ${data.n === 1 ? S.one : S.now}`);
  }

  // --- the list --------------------------------------------------------------------------------------------------------
  const ago = (t) => {
    const m = Math.floor((data.now - t) / 60_000);
    return m < 1 ? S.justNow : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h`;
  };
  function row(p, me) {
    return `<li class="ex-row${me ? " ex-me" : ""}">
      ${flag(p.cc, "ex-coin ex-big")}
      <span class="ex-who"><span class="ex-name">${esc(explorerName(p.nm))}${me ? ` <em>${esc(S.you)}</em>` : ""}</span>
        <span class="ex-at">${me && p.cc ? esc(countryName(p.cc)) : `${esc(S.exploring)} ${placeLink(me ? myWhere() : p.where)}`}</span></span>
      ${me ? "" : `<span class="ex-ago">${esc(ago(p.since))}</span>`}
    </li>`;
  }
  function renderPop() {
    const others = data.people;
    pop.innerHTML = `
      <div class="ex-head"><span class="ex-live" aria-hidden="true"><i></i></span>${esc(S.head)}<b>${data.n}</b></div>
      <ul class="ex-list">
        ${data.me ? row(data.me, true) : ""}
        ${others.map((p) => row(p, false)).join("")}
      </ul>
      ${others.length ? "" : `<p class="ex-alone">${esc(S.alone)}</p>`}
      <p class="ex-note">${esc(S.note)}</p>`;
  }

  // --- the live bubbles ------------------------------------------------------------------------------------------------
  const pending = [];
  let dripT = 0;
  function enqueue(evs) {
    pending.push(...evs);
    if (pending.length > 12) pending.splice(0, pending.length - 12);
    if (!dripT) drip();
  }
  function drip() {
    dripT = 0;
    if (!pending.length || root.hidden) return;
    toast(pending.shift());
    // spread a heartbeat's worth of events over the next heartbeat, so the feed keeps moving
    if (pending.length) dripT = setTimeout(drip, Math.min(9_000, Math.max(2_500, BEAT / (pending.length + 1))));
  }
  function toast(e) {
    const name = esc(explorerName(e.nm));
    const el = document.createElement("div");
    el.className = "ex-toast panel";
    el.innerHTML = `${flag(e.cc, "ex-coin")}<span class="ex-msg">${e.k === "join" ? S.join(name, esc(countryName(e.cc))) : S.move(name, placeLink(e.where))}</span>`;
    if (e.k === "join") { // arrivals are clickable too: to where they landed
      el.dataset.where = e.where || "ca";
      el.classList.add("ex-click");
    }
    feed.append(el);
    while (feed.children.length > MAX_TOASTS) feed.firstElementChild.remove();
    setTimeout(() => {
      el.classList.add("ex-out");
      setTimeout(() => el.remove(), reduce.matches ? 0 : 400);
    }, TOAST_MS);
  }

  // --- when to talk to the service -------------------------------------------------------------------------------------
  let moveT = 0;
  const moved = () => {
    clearTimeout(moveT);
    // once the view has settled, and no sooner than SEND_GAP after the last message
    moveT = setTimeout(() => {
      if (!root.hidden && myWhere() !== sentWhere) beat();
    }, Math.max(2_500, SEND_GAP - (Date.now() - lastSent)));
  };
  app.on("camera", (e) => { if (!e?.moving) moved(); });
  app.on("select", moved);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) beat(); });
  addEventListener("pagehide", () => {
    try { navigator.sendBeacon?.(API, new Blob([JSON.stringify({ id, leave: 1 })], { type: "text/plain" })); } catch { /* gone */ }
  });

  // a little after the map is up, so the first render is not kept waiting
  setTimeout(beat, 1_500);
  app.explorers = { data, beat };
}
