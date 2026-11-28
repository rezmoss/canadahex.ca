// Military advisor ("General"): National Defence installations and ranges (Directory of Federal Real Property),
// serving members and veterans by province (2021 Census), and garrison cities.
import { esc, fin, el as mk } from "../core/util.js";
import { int, pct, count3 } from "../core/fmt.js";
import { stackedBars, sizeLegend } from "../core/charts.js";
import { createTable } from "../core/table.js";
import { section, tiles, chips, segmented, mapPicker, sourcesHtml } from "../core/view.js";
import { rowsHighlight, extendData } from "../core/data.js";
import { stateLens } from "../core/lenses.js";
import { frameBox, focusPoint } from "../core/frame.js";

// Original colours per component (service hues; reserve = lighter).
const COMP_COLOR = {
  army: "#7d9a46", navy: "#3f6fc2", air_force: "#6fb3e0",
  army_reserve: "#a8bd78", navy_reserve: "#8aa6db", other: "#9a9aa8",
};
const COMP_SHORT = {
  army: "Army", navy: "Navy", air_force: "RCAF", army_reserve: "Army Res.", navy_reserve: "Naval Res.", other: "Joint/other",
};
const COMP_GROUPS = [
  { id: "regular", label: "Regular Force", ids: ["army", "navy", "air_force"] },
  { id: "reserve", label: "Reserve", ids: ["army_reserve", "navy_reserve"] },
  { id: "other", label: "Joint and other", ids: ["other"] },
];
const TIER_LABEL = { major: "Major", base: "Base", site: "Site" };
const AREA_CAP = 3000; // km²: circles stop growing here (a few ranges are 10,000 km²+)
const STEEL_RAMP = ["#141b26", "#2a3a52", "#46627f", "#6f91ad", "#a9c3d6", "#eef4f8"];
const VET_RAMP = ["#1b1410", "#3e2a1c", "#6e4626", "#a66f34", "#d9a457", "#f8e2a6"];

export async function mount(ctx) {
  const { app, data, el, link } = ctx;
  await extendData(data, ["military"]);
  const mil = app.data.military;
  if (!mil) {
    el.innerHTML = `<p class="adv-empty pad">military.json is not built, so the General has nothing to report.</p>`;
    return {};
  }
  const { states: stLevel, metros } = data.levels;
  const comps = (mil.components || []).map((c) => ({ ...c, color: COMP_COLOR[c.id] || "#9a9aa8", short: COMP_SHORT[c.id] || c.name }));
  const compById = new Map(comps.map((c) => [c.id, c]));
  const insts = (mil.installations || []).map((it, i) => ({ ...it, key: it.id || String(i) }));
  const instByKey = new Map(insts.map((it) => [it.key, it]));
  const nat = mil.national || {};
  const vint = mil.vintage || {};
  const census = (vint.personnel || "2021 Census").replace(/\s*\(.*\)\s*$/, "");
  const stateIdx = (abbr) => stLevel.byKey.get(abbr)?.ref ?? null;
  const stateName = (abbr) => stLevel.byKey.get(abbr)?.name || abbr;
  const instCells = (it) => (it.cells && it.cells.length ? it.cells : it.cell != null ? [it.cell] : []);
  // cell → the installation boundaries covering it (largest first), for map → dashboard.
  const cellInst = new Map();
  for (const it of insts) for (const c of it.cells || []) if (!cellInst.has(c)) cellInst.set(c, it);
  const cellRange = new Map();
  for (const r of mil.ranges || []) for (const c of r.cells || []) if (!cellRange.has(c)) cellRange.set(c, r);

  const st = { comps: new Set(comps.map((c) => c.id)), tier: "big", state: null };

  // --- headline -------------------------------------------------------------------------------------------------
  const P = nat.personnel || {};
  el.insertAdjacentHTML("beforeend", tiles([
    { label: "Serving members", value: count3(P.active?.total ?? nat.armed_forces_resident), sub: "Regular Force + Primary Reserve, by residence", color: "#a9c3d6" },
    { label: "Veterans", value: count3(nat.veterans), sub: `residents 17+ (${census.replace(/ of Population$/, "")})` },
    { label: "Installations", value: int(insts.length), sub: "National Defence properties" },
  ]) + `<p class="adv-callout">No headcount is published for individual bases, so the map sizes them by their land area. Serving members and veterans below are by province or territory, counted where they live.</p>`);

  // --- map colour -----------------------------------------------------------------------------------------------
  const mapRow = mk("div", "adv-sec adv-mapsec");
  el.appendChild(mapRow);
  const servLens = () => stateLens(data, "mil-serving-share", (abbr) => mil.states?.[abbr]?.census?.serving_share ?? null, {
    name: "Serving members share", emoji: "🎖️", format: "pct", unit: "of residents 17+", ramp: STEEL_RAMP, source: "statcan_military",
    description: `Residents aged 17 and over currently serving in the Canadian Armed Forces (Regular Force or Primary Reserve), by province or territory of residence (${census}).`,
  });
  const vetLens = () => stateLens(data, "mil-veteran-share", (abbr) => mil.states?.[abbr]?.census?.veteran_share ?? null, {
    name: "Veterans share", emoji: "🎗️", format: "pct", unit: "of residents 17+", ramp: VET_RAMP, source: "statcan_military",
    description: `Residents aged 17 and over who served in the Canadian Armed Forces before, by province or territory of residence (${census}).`,
  });
  mapPicker(ctx, mapRow, {
    value: "terrain",
    options: [
      { value: "terrain", label: "Terrain", lens: () => null },
      { value: "af", label: "Serving share", lens: servLens },
      { value: "veterans", label: "Veterans share", lens: vetLens },
    ],
  });

  // --- installations --------------------------------------------------------------------------------------------
  const iBody = section(el, {
    title: "Installations", kicker: esc(vint.installations || "Directory of Federal Real Property"),
    note: `Every National Defence military property in the Directory of Federal Real Property: circle area follows its land area (capped at ${int(AREA_CAP)} km²; sites without an area are dots). ${esc(mil.rules?.tier || "")}`,
  });
  const counts = new Map();
  for (const it of insts) counts.set(it.component, (counts.get(it.component) || 0) + 1);
  const compChips = chips(iBody, {
    label: "Components",
    items: comps.filter((c) => counts.get(c.id)).map((c) => ({ key: c.id, label: c.short, color: c.color, count: counts.get(c.id) })),
    onChange: (on) => { st.comps = on; apply(); },
  });
  const qRow = mk("div", "adv-row");
  qRow.innerHTML = COMP_GROUPS.map((g) => `<button type="button" class="adv-mini" data-g="${g.id}">${esc(g.label)}</button>`).join("") + `<button type="button" class="adv-mini" data-g="all">All</button>`;
  iBody.appendChild(qRow);
  qRow.addEventListener("click", (e) => {
    const g = e.target.closest("[data-g]")?.dataset.g;
    if (!g) return;
    st.comps = g === "all" ? new Set(comps.map((c) => c.id)) : new Set(COMP_GROUPS.find((x) => x.id === g).ids);
    compChips.set(st.comps);
    apply();
  });
  const tRow = mk("div", "adv-row");
  iBody.appendChild(tRow);
  segmented(tRow, {
    label: "Size", value: st.tier,
    options: [{ value: "major", label: "Major" }, { value: "big", label: "Major & bases" }, { value: "all", label: "Every site" }],
    onChange: (v) => { st.tier = v; apply(); },
  });
  const stateChip = mk("div", "adv-row adv-filterbar");
  iBody.appendChild(stateChip);
  stateChip.addEventListener("click", (e) => { if (e.target.closest("[data-clear-state]")) setState(null); });
  const legend = mk("div");
  legend.innerHTML = sizeLegend([100, 1000, AREA_CAP], (v) => 14 * Math.sqrt(v / AREA_CAP), (v) => `${int(v)} km²`, "Circle area = land area");
  iBody.appendChild(legend);
  const instTable = createTable(iBody, {
    caption: "National Defence installations", search: "Search installations, provinces & territories", rank: true, maxHeight: 280,
    searchText: (r) => `${r.name} ${r.state} ${compById.get(r.component)?.name || ""}`,
    columns: [
      { key: "name", label: "Installation", align: "l", width: "minmax(0,1.9fr)", value: (r) => r.name, html: (r) => `<i class="dot" style="background:${esc(compById.get(r.component)?.color || "#999")}"></i>${esc(r.name)}${r.joint ? ` <span class="sub">joint</span>` : ""}`, tip: (r) => `${r.name} · ${compById.get(r.component)?.name || r.component}${r.status !== "act" ? ` · ${STATUS[r.status] || r.status}` : ""}` },
      { key: "component", label: "Service", align: "l", width: "minmax(0,.9fr)", hideBelow: 400, value: (r) => compById.get(r.component)?.short, text: (r) => compById.get(r.component)?.short || r.component },
      { key: "tier", label: "Tier", align: "l", width: "46px", value: (r) => ({ major: 0, base: 1, site: 2 })[r.tier], text: (r) => TIER_LABEL[r.tier] || r.tier },
      { key: "state", label: "Prov./terr.", align: "l", width: "40px", title: "Province or territory", value: (r) => r.state, text: (r) => r.state || "–" },
      { key: "area", label: "Area", width: "minmax(0,.8fr)", value: (r) => r.area_km2, text: (r) => (fin(r.area_km2) ? `${count3(r.area_km2)} km²` : "–"), title: "Land area in the Directory of Federal Real Property (blank: none published)" },
    ],
    rows: [], sort: { key: "area", dir: "desc" },
    onHover: (r) => {
      link.hover(r ? { cells: new Set(instCells(r)), label: r.name } : null);
      bubbles.setHot(r ? r.key : null);
    },
    onClick: (r) => flyTo(r),
  });
  function flyTo(r) {
    if (r.cells && r.cells.length > 2) {
      const b = app.highlightBounds({ cells: new Set(r.cells) });
      if (b) return frameBox(app, b, { pad: 60, maxScale: 3 });
    }
    focusPoint(app, r.x, r.y, Math.min(app.cam.maxScale, Math.max(app.cam.scale, (app.cam.fitScale || 1) * 3)));
  }

  // --- by province ----------------------------------------------------------------------------------------------
  const sBody = section(el, {
    title: "Serving members and veterans by province or territory",
    note: `Residents aged 17 and over, counted where they live (${esc(census)}); serving members are the Regular Force and Primary Reserve together, not split by service. Click a province to see its detail and filter the bases to it.`,
  });
  const sCtl = mk("div", "adv-row");
  sBody.appendChild(sCtl);
  let metric = "troops";
  segmented(sCtl, {
    label: "Measure", value: metric,
    options: [{ value: "troops", label: "Serving" }, { value: "share", label: "Serving share" }, { value: "vets", label: "Veterans" }, { value: "vshare", label: "Veterans share" }],
    onChange: (v) => { metric = v; drawStates(); },
  });
  const sHost = mk("div");
  sBody.appendChild(sHost);
  const detail = mk("div", "adv-detail");
  sBody.appendChild(detail);
  let stacks = null;
  const pctFmt = (v) => pct(v, 2);
  const METRICS = {
    troops: { key: "v", label: "Serving members", color: "#6f91ad", total: (s) => s.personnel?.active?.total ?? s.census?.serving, fmt: count3 },
    share: { key: "v", label: "Serving share of residents 17+", color: "#6f91ad", total: (s) => s.census?.serving_share, fmt: pctFmt },
    vets: { key: "v", label: "Veterans", color: "#d9a457", total: (s) => s.census?.veterans, fmt: count3 },
    vshare: { key: "v", label: "Veterans share of residents 17+", color: "#d9a457", total: (s) => s.census?.veteran_share, fmt: pctFmt },
  };
  const milStates = Object.entries(mil.states || {}).filter(([, s]) => s);
  function drawStates() {
    const M = METRICS[metric];
    const rows = milStates
      .map(([abbr, s]) => ({ key: abbr, label: stateName(abbr), sub: stateIdx(abbr) == null ? "off map" : "", parts: { v: M.total(s) }, total: M.total(s), text: M.fmt(M.total(s)) }))
      .filter((r) => fin(r.total))
      .sort((a, b) => b.total - a.total);
    sHost.innerHTML = "";
    stacks = stackedBars(sHost, {
      rows, keys: [{ key: M.key, label: M.label, color: M.color }], fmt: (v) => M.fmt(v), ariaLabel: "Armed forces by province or territory",
      onHover: (x) => {
        if (!x) return link.hover(null);
        const i = stateIdx(x.row.key);
        link.hover(i != null ? { states: new Set([i]), dimOthers: true, label: x.row.label } : null);
      },
      onClick: (x) => setState(st.state === x.row.key ? null : x.row.key, true),
    });
    if (st.state) stacks.setSelected(st.state);
  }

  function drawDetail() {
    const abbr = st.state;
    const s = abbr ? mil.states?.[abbr] : null;
    if (!abbr) { detail.innerHTML = ""; return; }
    if (!s) { detail.innerHTML = `<p class="adv-empty">No armed forces figures for ${esc(stateName(abbr))}.</p>`; return; }
    const c = s.census || {};
    const serving = s.personnel?.active?.total ?? c.serving;
    const nInst = insts.filter((it) => it.state === abbr).length;
    detail.innerHTML = `<div class="adv-card-detail">
      <h4 class="adv-h4">${esc(stateName(abbr))}</h4>
      ${tiles([
        { label: "Serving members", value: fin(serving) ? int(serving) : "–", sub: fin(c.serving_share) ? `${pct(c.serving_share, 2)} of residents 17+` : "no Census figure" },
        { label: "Veterans", value: fin(c.veterans) ? int(c.veterans) : "–", sub: fin(c.veteran_share) ? `${pct(c.veteran_share, 2)} of residents 17+` : "no Census figure" },
        { label: "Installations", value: int(nInst), sub: "National Defence properties here" },
      ])}
    </div>`;
  }

  // --- garrisons ------------------------------------------------------------------------------------------------
  const gBody = section(el, {
    title: "Garrison cities",
    note: `${esc(mil.rules?.encampment || mil.rule || "")}`,
  });
  const garrisons = Object.entries(mil.cities || {}).map(([id, c]) => ({ ...c, key: id, row: metros.byKey.get(id) })).filter((g) => g.row);
  const gTable = createTable(gBody, {
    caption: "Garrison cities", rank: true, maxHeight: 250, search: "Search cities",
    searchText: (g) => g.row.name,
    columns: [
      { key: "name", label: "City", align: "l", width: "minmax(0,1.8fr)", value: (g) => g.row.name, html: (g) => `${esc(g.row.name)} <span class="sub">${esc(g.row.sub)}</span>`, tip: (g) => `${g.row.name}: ${(g.installations || []).map((id) => instByKey.get(id)?.name || id).join(", ")}` },
      { key: "tier", label: "Tier", align: "l", width: "minmax(0,.8fr)", value: (g) => (g.tier === "fortress" ? 0 : 1), text: (g) => `${g.tier === "fortress" ? "Fortress" : "Garrison"}${g.naval ? " ⚓" : ""}` },
      { key: "af", label: "In uniform", value: (g) => g.armed_forces, text: (g) => count3(g.armed_forces), title: `Residents 17+ currently serving in the Canadian Armed Forces (${census}, where they live)` },
      { key: "share", label: "Share", value: (g) => g.share, text: (g) => pct(g.share), title: "Share of residents 17+ currently serving", bar: { max: Math.max(...garrisons.map((g) => g.share || 0), 0.01), color: "rgba(135,150,171,.35)" } },
    ],
    rows: garrisons, sort: { key: "share", dir: "desc" },
    onHover: (g) => link.hover(g ? rowsHighlight(metros, [g.row]) : null),
    onClick: (g) => metros.focus(g.row),
  });
  gBody.insertAdjacentHTML("beforeend", `<p class="adv-note">⚓ naval: the city holds a fleet base (CFB Esquimalt, CFB Halifax), or its qualifying Navy installations outweigh its Army and Air Force ones (a major installation counts 4, a base 1). A city qualifies when at least 1% of its residents 17+ serve, or at least 2,000 residents and 0.3%: read the share column.</p>`);

  // --- ranges ---------------------------------------------------------------------------------------------------
  const rBody = section(el, { title: "Ranges and restricted ground", note: esc((mil.rules?.ranges || "").replace("A range's state is", "A range's province is")) });
  const ranges = (mil.ranges || []).map((r) => ({ ...r, key: r.id }));
  const rTable = createTable(rBody, {
    caption: "Largest National Defence properties", rank: true, maxHeight: 240,
    columns: [
      { key: "name", label: "Range", align: "l", width: "minmax(0,2fr)", value: (r) => r.name, html: (r) => `<i class="dot" style="background:${esc(compById.get(r.component)?.color || "#999")}"></i>${esc(r.name)}` },
      { key: "state", label: "Prov./terr.", align: "l", width: "40px", title: "Province or territory", value: (r) => r.state, text: (r) => r.state || "–" },
      { key: "area", label: "Area", width: "minmax(0,.9fr)", value: (r) => r.area_km2, text: (r) => `${count3(r.area_km2)} km²`, bar: { max: Math.max(...ranges.map((r) => r.area_km2 || 0), 1), color: "rgba(194,74,62,.3)" } },
    ],
    rows: ranges, sort: { key: "area", dir: "desc" },
    onHover: (r) => link.hover(r ? { cells: new Set(r.cells || []), dimOthers: true, color: "#f09a7f", label: r.name } : null),
    onClick: (r) => { const b = app.highlightBounds({ cells: new Set(r.cells || []) }); if (b) frameBox(app, b, { pad: 60, maxScale: 2.6 }); },
  });

  // --- veterans -------------------------------------------------------------------------------------------------
  const vBody = section(el, {
    title: "Veterans and serving members at home",
    note: `Veterans and serving members aged 17 and over, counted where they live (${esc(census)}). Shares are of all residents 17+.`,
  });
  const vRows = stLevel.rows.filter((r) => fin(mil.states?.[r.key]?.census?.veterans));
  const cOf = (r) => mil.states?.[r.key]?.census || {};
  const vTable = createTable(vBody, {
    caption: "Veterans and serving members", rank: true, maxHeight: 260, search: "Search provinces & territories",
    columns: [
      { key: "name", label: "Province / territory", align: "l", width: "minmax(0,1.7fr)", value: (r) => r.name, text: (r) => r.name },
      { key: "veterans", label: "Veterans", value: (r) => cOf(r).veterans, text: (r) => count3(cOf(r).veterans) },
      { key: "veterans_pct", label: "Share", value: (r) => cOf(r).veteran_share, text: (r) => pct(cOf(r).veteran_share, 2), bar: { max: Math.max(...vRows.map((r) => cOf(r).veteran_share || 0), 0.01), color: "rgba(135,150,171,.35)" }, title: "Veterans among residents 17+" },
      { key: "armed_forces_pct", label: "Serving", value: (r) => cOf(r).serving_share, text: (r) => pct(cOf(r).serving_share, 2), title: "Currently serving among residents 17+" },
    ],
    rows: vRows, sort: { key: "veterans_pct", dir: "desc" },
    onHover: (r) => link.hover(r ? rowsHighlight(stLevel, [r]) : null),
    onClick: (r) => stLevel.focus(r),
  });

  el.insertAdjacentHTML("beforeend", sourcesHtml(data, mil.sources || ["dnd_property", "statcan_military"], [
    esc(mil.caveats || ""),
    "Installation tiers come from land area and service, never headcount: a 'major' range can have few people, a small headquarters many.",
    "The directory publishes a point per property, not an outline: ranges are drawn as disks on the hexes nearest that point, sized by area, not the true shape of the ground.",
  ].filter(Boolean)));

  // --- map ------------------------------------------------------------------------------------------------------
  const bubbles = ctx.bubbles("bases", {
    rMax: 14, minR: 2.6, alpha: 0.6,
    tip: (b) => {
      const it = b.it, c = compById.get(it.component);
      return `<b>${esc(it.name)}</b><br>${esc(c?.name || it.component)} · ${esc(TIER_LABEL[it.tier] || it.tier)}${fin(it.area_km2) ? ` · ${count3(it.area_km2)} km²` : ""}${it.state ? ` · ${esc(it.state)}` : ""}${it.status !== "act" ? `<br><span class="sub">${esc(STATUS[it.status] || it.status)}</span>` : ""}`;
    },
    onHover: (b) => {
      instTable.setHot(b ? b.key : null);
      link.hover(b && b.it.cells?.length ? { cells: new Set(b.it.cells), noBeacon: true } : null);
    },
    onClick: (b) => { instTable.setHot(b.key); flyTo(b.it); },
  });

  function visible() {
    return insts.filter((it) => st.comps.has(it.component) && (st.tier === "all" || it.tier === "major" || (st.tier === "big" && it.tier === "base")) && (!st.state || it.state === st.state));
  }
  function setState(abbr, fly = false) {
    st.state = abbr;
    stacks?.setSelected(abbr);
    if (!abbr) stacks?.setSelected(null);
    apply();
    drawDetail();
    const i = abbr ? stateIdx(abbr) : null;
    if (i != null && fly) {
      const b = app.highlightBounds({ states: new Set([i]) });
      if (b) frameBox(app, b, { pad: 30, maxScale: 2.6 });
    }
  }
  function apply() {
    const vis = visible();
    instTable.setRows(vis);
    bubbles.set(vis.map((it) => ({ key: it.key, x: it.x, y: it.y, value: fin(it.area_km2) ? Math.min(AREA_CAP, it.area_km2) : 0, color: compById.get(it.component)?.color || "#999", it })), { vMax: AREA_CAP });
    const i = st.state ? stateIdx(st.state) : null;
    link.base(i != null ? { states: new Set([i]), dimOthers: true } : null);
    stateChip.innerHTML = st.state
      ? `<span class="adv-fchip">${["Yukon", "Northwest Territories", "Nunavut"].includes(stateName(st.state)) ? "Territory" : "Province"}: <b>${esc(stateName(st.state))}</b> · ${int(vis.length)} sites<button type="button" data-clear-state aria-label="Clear the province or territory filter">✕</button></span>`
      : "";
  }
  drawStates();
  apply();

  return {
    onMapHover(h) {
      const owner = h.cell >= 0 ? app.w.raw.owner[h.cell] : -1;
      const abbr = owner >= 0 ? stLevel.rows[owner]?.key : null;
      stacks?.setHot(abbr || null);
      const r = h.cell >= 0 ? cellRange.get(h.cell) : null;
      rTable.setHot(r ? r.id : null, !!r);
      // A fort or range drawn by the map-art layer names its record; otherwise the boundary under the pointer.
      const inst = h.item?.kind === "fort" ? instByKey.get(h.item.data?.id) : h.cell >= 0 ? cellInst.get(h.cell) : null;
      if (inst) instTable.setHot(inst.key);
      if (h.item?.kind === "range") rTable.setHot(h.item.data?.id ?? null);
      const m = h.cell >= 0 ? metros.rowAtCell(h.cell) : null;
      gTable.setHot(m && mil.cities?.[m.key] ? m.key : null, false);
      vTable.setHot(abbr || null, false);
    },
    onMapClick(ev) {
      const fort = ev.item?.kind === "fort" ? instByKey.get(ev.item.data?.id) : null;
      if (fort) { instTable.setHot(fort.key); flyTo(fort); return true; }
      // A click on a province (not a city) filters the General's view to it; a second click clears it.
      if (ev.city || ev.state == null) return false;
      const abbr = stLevel.rows[ev.state]?.key;
      if (!abbr) return false;
      setState(st.state === abbr ? null : abbr);
      return true;
    },
    onEscape() {
      if (st.state) { setState(null); return true; }
      return false;
    },
  };
}

const STATUS = { act: "Active", semi: "Semi-active", care: "Caretaker status" };

