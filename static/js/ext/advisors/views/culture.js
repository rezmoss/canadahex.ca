// Culture advisor ("Keeper of Wonders"): wonders by published rule (wonders.json), the Faith lenses with their caveats
// (counties.json columns), and disasters (disasters.json: Canadian Disaster Database events, the costliest events, and
// burned area from the National Burned Area Composite).
import { esc, fin, el as mk, colorScale } from "../core/util.js";
import { int, pct, money, count3 } from "../core/fmt.js";
import { barList, shareBar } from "../core/charts.js";
import { createTable } from "../core/table.js";
import { section, tiles, segmented, mapPicker, sourcesHtml } from "../core/view.js";
import { rowsHighlight } from "../core/data.js";
import { frameBox, focusPoint } from "../core/frame.js";

const KIND = {
  natural: { label: "Parks", color: "#6aa84f" },
  university: { label: "Universities", color: "#4a86d6" },
  landmark: { label: "World Heritage", color: "#e0b54c" },
};
// A wonder's marker group: universities, World Heritage Sites (the landmark rule, natural or cultural), and Parks Canada places.
const groupOf = (w) => (w.kind === "university" ? "university" : w.rule === "landmark" ? "landmark" : "natural");
const RULE_TITLE = { national_park: "National parks", park_unit: "Historic sites and marine parks", research_university: "Research universities", landmark: "UNESCO World Heritage Sites" };
const DIS_COLOR = { hurricane: "#4f9ad6", flood: "#2fa4b8", fire: "#e8774a", severe_storm: "#9a7bc9", winter: "#c9dcef", other: "#9a9aa8" };

export async function mount(ctx) {
  const { app, data, el, link } = ctx;
  const disastersP = app.loadData("disasters").catch(() => null); // lazy: only this advisor needs it
  const won = await app.loadData("wonders");
  const { states: stLevel, counties } = data.levels;
  const lensFaith = app.lensById?.get("faith"), lensTrad = app.lensById?.get("faith_tradition");
  const lensDis = app.lensById?.get("disasters"), lensFire = app.lensById?.get("wildfire");

  // --- headline -------------------------------------------------------------------------------------------------
  const wonders = (won?.wonders || []).map((w) => ({ ...w, key: w.id }));
  const byKind = (k) => wonders.filter((w) => groupOf(w) === k).length;
  let adherents = null;
  if (counties) {
    let a = 0, p = 0;
    for (const r of counties.rows) if (fin(r.v.faith) && fin(r.v.population)) { a += r.v.faith * r.v.population; p += r.v.population; }
    adherents = p ? a / p : null;
  }
  const tileEl = mk("div");
  el.appendChild(tileEl);
  const drawTiles = (dis) => {
    tileEl.innerHTML = tiles([
      { label: "Wonders", value: int(wonders.length), sub: (() => { const byRule = (...ids) => wonders.filter((w) => ids.includes(w.rule)).length; return `${byRule("national_park", "park_unit")} Parks Canada places · ${byRule("research_university")} universities · ${byRule("landmark")} World Heritage`; })() },
      { label: "Park visits", value: count3(won?.national?.park_visits), sub: `all Parks Canada places, ${won?.national?.park_visits_year || ""}` },
      dis?.noaa?.national
        ? { label: "C$500M+ disasters", value: int(dis.noaa.national.events), sub: `${dis.noaa.years?.join("–") || ""} · ${money(dis.noaa.national.cost_cad)} (${dis.noaa.cpi_year || 2025} C$)` }
        : { label: "Report a religion ≈", value: fin(adherents) ? pct(adherents, 0) : "–", sub: "of residents, 2021 Census" },
    ]);
  };
  drawTiles(null);

  // --- map colour -----------------------------------------------------------------------------------------------
  const mapRow = mk("div", "adv-sec adv-mapsec");
  el.appendChild(mapRow);
  const picker = mapPicker(ctx, mapRow, {
    value: "terrain",
    options: [
      { value: "terrain", label: "Terrain", lens: () => null },
      ...(lensFaith ? [{ value: "faith", label: "Faith", lens: () => "faith" }] : []),
      ...(lensTrad ? [{ value: "trad", label: "Tradition", lens: () => "faith_tradition" }] : []),
      ...(lensDis ? [{ value: "dis", label: "Disasters", lens: () => "disasters" }] : []),
      ...(lensFire ? [{ value: "fire", label: "Wildfire", lens: () => "wildfire" }] : []),
    ],
  });

  // --- wonders --------------------------------------------------------------------------------------------------
  let wonderBars = [];
  const bubbles = ctx.bubbles("wonders", {
    rMax: 9, minR: 9, alpha: 0.28,
    tip: (b) => `<b>${esc(b.it.name)}</b><br>${esc(RULE_TITLE[b.it.rule] || b.it.kind)}${b.it.curated ? "" : ` #${b.it.rank}`} · ${esc(metricText(b.it))}${b.it.curated ? `<br><span class="sub">listed, not ranked</span>` : ""}`,
    onHover: (b) => { for (const w of wonderBars) w.setHot(b ? b.key : null); },
    onClick: (b) => flyTo(b.it),
  });
  if (won && wonders.length) {
    const wBody = section(el, { title: "Wonders", kicker: "Each chosen by a published rule", note: "Hover a wonder to find it on the map; click to fly there. Parks Canada places are ranked by attendance, universities by Canada Research Chairs; World Heritage Sites are listed, not ranked." });
    let kind = "all";
    segmented(wBody, {
      label: "Kind", value: kind,
      options: [{ value: "all", label: "All" }, ...Object.entries(KIND).filter(([k]) => byKind(k)).map(([k, v]) => ({ value: k, label: v.label }))],
      onChange: (v) => { kind = v; drawWonders(); },
    });
    const wHost = mk("div");
    wBody.appendChild(wHost);
    function drawWonders() {
      wHost.innerHTML = "";
      wonderBars = [];
      const vis = wonders.filter((w) => kind === "all" || groupOf(w) === kind);
      for (const rule of won.rules || []) {
        const list = vis.filter((w) => w.rule === rule.id);
        if (!list.length) continue;
        wHost.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">${esc(RULE_TITLE[rule.id] || rule.id)}</h4><p class="adv-note adv-rule">${esc(rule.text)}</p>`);
        const host = mk("div");
        wHost.appendChild(host);
        const val = (w) => (w.kind === "university" ? w.metrics?.chairs : w.rule === "landmark" ? null : w.metrics?.visits);
        wonderBars.push(barList(host, {
          rank: !rule.curated, compact: true, ariaLabel: RULE_TITLE[rule.id] || rule.id,
          rows: list.map((w) => ({ key: w.key, label: w.short || w.name, full: w.name, sub: w.state, value: val(w), text: metricText(w), color: KIND[groupOf(w)]?.color })),
          onHover: (r) => {
            const w = r ? wonders.find((x) => x.key === r.key) : null;
            link.hover(w ? { cells: new Set(w.cells && w.cells.length ? w.cells : w.cell != null ? [w.cell] : []), label: w.short || w.name } : null);
            bubbles.setHot(w ? w.key : null);
          },
          onClick: (r) => flyTo(wonders.find((x) => x.key === r.key)),
        }));
      }
      bubbles.set(vis.filter((w) => fin(w.x) && fin(w.y)).map((w) => ({ key: w.key, x: w.x, y: w.y, value: 1, color: KIND[groupOf(w)]?.color || "#ccc", it: w })), { vMax: 1 });
    }
    drawWonders();
    wBody.insertAdjacentHTML("beforeend", `<p class="adv-note">Map markers: <i class="dot" style="background:${KIND.natural.color}"></i>Parks Canada place · <i class="dot" style="background:${KIND.university.color}"></i>university · <i class="dot" style="background:${KIND.landmark.color}"></i>World Heritage Site.</p>`);
  } else el.insertAdjacentHTML("beforeend", `<p class="adv-empty pad">wonders.json is not built.</p>`);
  function flyTo(w) {
    if (!w) return;
    if (w.cells && w.cells.length > 2) {
      const b = app.highlightBounds({ cells: new Set(w.cells) });
      if (b) return frameBox(app, b, { pad: 60, maxScale: 3 });
    }
    focusPoint(app, w.x, w.y, Math.min(app.cam.maxScale, Math.max(app.cam.scale, (app.cam.fitScale || 1) * 3.2)));
  }

  // --- faith ----------------------------------------------------------------------------------------------------
  let faithStates = null;
  if (counties && lensTrad) {
    const fBody = section(el, { title: "Faith", kicker: "2021 Census" });
    fBody.insertAdjacentHTML("beforeend", `<p class="adv-callout adv-caveat">${esc(lensTrad.note || lensFaith?.note || "")}</p>`);
    const cats = lensTrad.categories || [];
    const catByName = new Map(cats.map((c) => [c.name, c]));
    const popBy = new Map();
    for (const r of counties.rows) {
      const c = catByName.get(r.v.faith_tradition);
      if (c && fin(r.v.population)) popBy.set(c.id, (popBy.get(c.id) || 0) + r.v.population);
    }
    fBody.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">Residents of divisions where each tradition is the largest</h4>`);
    const tradRows = (id) => counties.rows.filter((r) => catByName.get(r.v.faith_tradition)?.id === id);
    shareBar(fBody, {
      parts: cats.map((c) => ({ key: c.id, label: c.name, value: popBy.get(c.id) || 0, color: c.color, text: `${count3(popBy.get(c.id) || 0)} people` })),
      onHover: (p) => link.hover(p ? rowsHighlight(counties, tradRows(p.key), { dim: true, label: p.label }) : null),
      onClick: () => picker.set("trad"),
    });
    fBody.insertAdjacentHTML("beforeend", `<p class="adv-note">"Largest" can be a plurality of a small share of residents. Click to colour the map by tradition.</p>`);
    let order = "most";
    const sRow = mk("div", "adv-row");
    fBody.appendChild(sRow);
    sRow.insertAdjacentHTML("beforeend", `<span class="adv-note" style="margin:0">Provinces & territories by share of residents who report a religion ≈</span>`);
    segmented(sRow, { label: "Order", value: order, options: [{ value: "most", label: "Most" }, { value: "fewest", label: "Fewest" }], onChange: (v) => { order = v; drawFaith(); } });
    const sHost = mk("div");
    fBody.appendChild(sHost);
    const fColor = colorScale({ type: "seq", domain: [0, 1], ramp: lensFaith?.ramp });
    function drawFaith() {
      sHost.innerHTML = "";
      const list = stLevel.rows.filter((r) => fin(r.v.faith)).sort((a, b) => (order === "most" ? b.v.faith - a.v.faith : a.v.faith - b.v.faith)).slice(0, 10);
      faithStates = barList(sHost, {
        rank: true, compact: true, max: 1, ariaLabel: "Provinces & territories by share of residents who report a religion",
        rows: list.map((r) => ({ key: r.key, label: r.name, value: Math.min(1, r.v.faith), text: pct(r.v.faith, 0), color: fColor(r.v.faith) })),
        onHover: (x) => link.hover(x ? rowsHighlight(stLevel, [stLevel.byKey.get(x.key)], { dim: true }) : null),
        onClick: (x) => { picker.set("faith"); stLevel.focus(stLevel.byKey.get(x.key)); },
      });
    }
    drawFaith();
    fBody.insertAdjacentHTML("beforeend", `<p class="adv-note">Province figures are population-weighted means of division shares (≈). Religion is self-reported, counted where people live.</p>`);
  }

  // --- disasters (lazy) -----------------------------------------------------------------------------------------
  const dSec = section(el, { title: "Disasters", kicker: "Canadian Disaster Database · costliest events · wildfire" });
  dSec.innerHTML = `<p class="adv-loading">Reading the disaster records…</p>`;
  const srcEl = mk("div");
  el.appendChild(srcEl);
  const drawSources = (dis) => {
    srcEl.innerHTML = sourcesHtml(data, [...(won?.sources || []), "statcan_census", ...(dis?.sources || ["cdd", "nbac"])], [
      `Faith: ${esc(lensFaith?.note || "self-reported religion of residents, not attendance or belief strength.")}`,
      "The Canadian Disaster Database records significant events only (deaths, people affected, a call for assistance), so a count is a record of reported disasters, not a measure of damage. It runs to 2022.",
      "Disaster costs are the database's totals restated in 2025 dollars with the consumer price index; they come from many sources without a common standard. Events span provinces: a province's figure is the whole cost of each event that touched it, so province figures must not be added up.",
      "Burned area by province or territory leaves out Parks Canada and National Defence lands, which the National Burned Area Composite reports apart.",
      "Parks Canada counts attendance differently by place type, so parks are ranked only within their own rule. World Heritage Sites are listed, not ranked.",
      "Canada Research Chairs follow each university's federal granting-agency funding, so they stand in for research spending, which is not published per university.",
    ]);
  };
  drawSources(null);
  let dState = null, dCounty = null;
  // The disaster records arrive after the rest of the dashboard is up (the view may be gone by then).
  disastersP.then((dis) => {
    if (!active()) return;
    if (!dis) dSec.innerHTML = `<p class="adv-empty">disasters.json is not built.</p>`;
    else drawDisasters(dis);
    drawTiles(dis);
    drawSources(dis);
  });

  function drawDisasters(D) {
    dSec.innerHTML = "";
    const fema = D.fema || {}, noaa = D.noaa || {}, fire = D.wildfire || {};
    dSec.insertAdjacentHTML("beforeend", `<p class="adv-callout adv-caveat">The database records significant events only, so a count is a record of reported disasters, not a measure of damage or risk.</p><p class="adv-note">${esc(fema.rule || "")}</p>`);
    // County rows by geoid.
    const cols = fema.counties?.columns || [];
    const ci = Object.fromEntries(cols.map((k, j) => [k, j]));
    const cRows = new Map((fema.counties?.rows || []).map((r) => [r[ci.geoid], r]));
    const types = fema.types || [];
    const nat = {};
    for (const s of Object.values(fema.states || {})) for (const [k, v] of Object.entries(s.by_type || {})) nat[k] = (nat[k] || 0) + (v || 0);
    const natTotal = Object.values(fema.states || {}).reduce((a, s) => a + (s.total || 0), 0);
    dSec.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">${int(natTotal)} province and territory records of natural disasters, ${esc((fema.window || [])[0]?.slice(0, 4) || "1980")}–${esc((fema.as_of || "").slice(0, 4) || "2022")}, by type (an event counts once in each province or territory it touched)</h4>`);
    const typeCounties = (id) => counties ? counties.rows.filter((r) => { const x = cRows.get(r.key); return x && x[ci[id]] > 0; }) : [];
    shareBar(dSec, {
      parts: types.map((t) => ({ key: t.id, label: t.name, value: nat[t.id] || 0, color: DIS_COLOR[t.id] || "#999", text: int(nat[t.id] || 0) })),
      onHover: (p) => link.hover(p ? rowsHighlight(counties, typeCounties(p.key), { dim: true, label: `Divisions with a recorded ${p.label.toLowerCase()} event` }) : null),
      onClick: () => picker.set("dis"),
    });

    // Provinces: database events, costliest events and burned area.
    const abbrs = [...new Set([...Object.keys(fema.states || {}), ...Object.keys(noaa.states || {})])];
    const sum = (o) => Object.values(o || {}).reduce((a, v) => a + (fin(v) ? v : 0), 0);
    const sRows = abbrs.map((a) => {
      const f = fema.states?.[a], n = noaa.states?.[a], row = stLevel.byKey.get(a);
      return { key: a, name: row?.name || a, row, fema: f?.total ?? null, nEvents: n ? sum(n.count) : null, nCost: n ? sum(n.cost_cad) : null, burned: fire.states?.[a]?.window_ha ?? null, n };
    });
    dSec.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">By province or territory</h4>`);
    dState = createTable(dSec, {
      caption: "Disasters by province or territory", rank: true, maxHeight: 240, search: "Search provinces & territories",
      rows: sRows,
      columns: [
        { key: "name", label: "Province / territory", align: "l", width: "minmax(0,1.4fr)", value: (r) => r.name, html: (r) => `${esc(r.name)}${r.row ? "" : ` <span class="sub">off map</span>`}` },
        { key: "fema", label: "Events", value: (r) => r.fema, text: (r) => (fin(r.fema) ? int(r.fema) : "–"), title: `Natural disasters in the Canadian Disaster Database that touched the province, ${(fema.window || [])[0]?.slice(0, 4) || "1980"}–${(fema.as_of || "").slice(0, 4) || "2022"}` },
        { key: "nEvents", label: "C$500M+", short: "C$500M+ events", value: (r) => r.nEvents, text: (r) => (fin(r.nEvents) ? int(r.nEvents) : "–"), title: `Events of C$500 million or more (2025 dollars) that touched the province, ${(noaa.years || []).join("–")}` },
        { key: "nCost", label: "Their cost", short: "Their cost", value: (r) => r.nCost, text: (r) => money(r.nCost), bar: { max: Math.max(...sRows.map((r) => r.nCost || 0), 1), color: "rgba(232,119,74,.3)" }, title: `The whole cost of those events (${noaa.unit || "C$, CPI-adjusted"}); events span provinces, so do not add provinces up` },
        { key: "burned", label: "Burned", short: "Burned (ha)", hideBelow: 400, value: (r) => r.burned, text: (r) => (fin(r.burned) ? `${count3(r.burned)} ha` : "–"), title: `Hectares burned by wildfire, ${(fire.window || []).join("–")} (National Burned Area Composite; Parks Canada and National Defence lands not included)` },
      ],
      sort: { key: "nCost", dir: "desc" },
      onHover: (r) => link.hover(r?.row ? rowsHighlight(stLevel, [r.row], { dim: true }) : null),
      onClick: (r) => { if (r.row) stLevel.focus(r.row); },
    });
    dSec.insertAdjacentHTML("beforeend", `<p class="adv-note">${esc(noaa.rule || "")}</p>`);

    // Divisions with the most recorded disasters.
    if (counties) {
      dSec.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">Divisions with the most recorded disasters</h4>`);
      const rows = counties.rows.filter((r) => cRows.has(r.key)).map((r) => ({ ...r, dx: cRows.get(r.key) }));
      dCounty = createTable(dSec, {
        caption: "Divisions by recorded disasters", rank: true, maxHeight: 240, search: "Search divisions", rows,
        columns: [
          { key: "name", label: "Division", align: "l", width: "minmax(0,1.6fr)", value: (r) => r.name, html: (r) => `${esc(r.name)} <span class="sub">${esc(r.sub)}</span>` },
          { key: "total", label: "Events", value: (r) => r.dx[ci.total], text: (r) => int(r.dx[ci.total]), bar: { max: Math.max(...rows.map((r) => r.dx[ci.total] || 0), 1), color: "rgba(207,106,74,.3)" } },
          { key: "top", label: "Mostly", align: "l", width: "minmax(0,1fr)", hideBelow: 380, value: (r) => topType(r.dx), text: (r) => types.find((t) => t.id === topType(r.dx))?.name.split(/[ ,&]/)[0] || "–" },
          { key: "last", label: "Last", align: "l", width: "78px", value: (r) => r.dx[ci.last_date], text: (r) => r.dx[ci.last_date] || "–" },
        ],
        sort: { key: "total", dir: "desc" },
        onHover: (r) => link.hover(r ? rowsHighlight(counties, [counties.byKey.get(r.key)]) : null),
        onClick: (r) => counties.focus(counties.byKey.get(r.key)),
      });
      function topType(x) {
        let best = null, bv = 0;
        for (const t of types) if ((x[ci[t.id]] || 0) > bv) { bv = x[ci[t.id]]; best = t.id; }
        return best;
      }
    }

    // The last 12 months of the database.
    const recent = fema.recent || [];
    if (recent.length) {
      dSec.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">The database's last ${Math.round((fema.recent_days || 365) / 30)} months (to ${esc(fema.as_of || "")})</h4>`);
      createTable(dSec, {
        caption: "Recent disasters", maxHeight: 220, rowKey: (r) => r.disaster,
        rows: recent,
        columns: [
          { key: "date", label: "Date", align: "l", width: "78px", value: (r) => r.date, text: (r) => r.date },
          { key: "state", label: "Prov./terr.", align: "l", width: "38px", title: "Province or territory where the event is filed", value: (r) => r.state, text: (r) => r.state },
          { key: "type", label: "What", align: "l", width: "minmax(0,1.6fr)", value: (r) => r.title, html: (r) => `<i class="dot" style="background:${DIS_COLOR[r.type] || "#999"}"></i>${esc(titleCase(r.title))}`, tip: (r) => `${r.incident_type} · ${titleCase(r.title)}${r.states?.length > 1 ? ` · ${r.states.join(", ")}` : ""}` },
          { key: "areas", label: "Areas", value: (r) => r.areas, text: (r) => (r.statewide ? "province- or territory-wide" : int(r.areas)), title: "Census divisions the event names (province- or territory-wide: no division named)" },
        ],
        sort: { key: "date", dir: "desc" },
        onHover: (r) => {
          if (!r) return link.hover(null);
          const rows = counties ? (r.counties || []).map((g) => counties.byKey.get(g)).filter(Boolean) : [];
          const i = stLevel.byKey.get(r.state)?.ref;
          link.hover(rows.length ? rowsHighlight(counties, rows, { dim: true, label: `${titleCase(r.title)}, ${r.state}` }) : i != null ? { states: new Set([i]), dimOthers: true, label: r.state } : null);
        },
        onClick: (r) => {
          const rows = counties ? (r.counties || []).map((g) => counties.byKey.get(g)).filter(Boolean) : [];
          const b = rows.length ? app.highlightBounds(counties.highlight(rows)) : null;
          if (b) frameBox(app, b, { pad: 50, maxScale: 2.6 });
        },
      });
    }

    // Costliest events by year, and the costliest of all.
    const years = noaa.national?.by_year || [];
    if (years.length) {
      dSec.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">Disasters of C$500M+ per year, ${(noaa.years || []).join("–")} (in ${esc(noaa.cpi_year || 2025)} dollars, CPI-adjusted)</h4>`);
      dSec.appendChild(columnChart(years, (y) => y.events, (y) => `${y.year}: ${y.events} events, ${money(y.cost_cad)}`));
      const worst = noaa.national?.costliest || [];
      if (worst.length) {
        dSec.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">The costliest</h4><ol class="adv-olist">${worst.map((e) => `<li><b>${esc(e.name)}</b> <span class="sub">${money(e.cost_cad)}${fin(e.cost_cad_nominal) ? ` (${money(e.cost_cad_nominal)} at the time)` : ""}${fin(e.deaths) && e.deaths > 0 ? ` · ${int(e.deaths)} deaths` : ""}</span></li>`).join("")}</ol>`);
      }
    }

    // Wildfire: burned area by year.
    const burned = fire.national?.by_year || [];
    if (burned.length) {
      dSec.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">Hectares burned by wildfire per year, ${(fire.years || []).join("–")}</h4>`);
      dSec.appendChild(columnChart(burned, (y) => y.burned_ha, (y) => `${y.year}: ${count3(y.burned_ha)} ha`, (v) => `${count3(v)} ha`));
      dSec.insertAdjacentHTML("beforeend", `<p class="adv-note">${esc(fire.rule || "")}</p>`);
    }
  }

  const api = {
    onMapHover(h) {
      const owner = h.cell >= 0 ? app.w.raw.owner[h.cell] : -1;
      const sr = owner >= 0 ? stLevel.rows[owner] : null;
      faithStates?.setHot(sr ? sr.key : null);
      dState?.setHot(sr ? sr.key : null, false);
      const c = h.cell >= 0 && counties ? counties.rowAtCell(h.cell) : null;
      dCounty?.setHot(c ? c.key : null, false);
      if (h.item?.kind === "wonder") for (const w of wonderBars) w.setHot(h.item.data?.id ?? null);
    },
    onMapClick(ev) {
      if (ev.item?.kind !== "wonder") return false;
      flyTo(wonders.find((w) => w.id === ev.item.data?.id));
      return true;
    },
  };
  return api;

  function active() { return el.isConnected; }
}

function metricText(w) {
  const m = w.metrics || {};
  if (w.kind === "university") return fin(m.chairs) ? `${int(m.chairs)} research chairs` : "–";
  if (w.rule === "landmark") {
    const cat = m.category ? `${String(m.category).toLowerCase()} ` : "";
    return fin(m.inscribed) ? `${cat}· inscribed ${m.inscribed}` : `${cat}site`;
  }
  return fin(m.visits) ? `${count3(m.visits)} visits` : "–";
}

// Database titles are already in mixed case (and accented): only all-caps titles are recased.
const titleCase = (s) => (/[a-z]/.test(String(s || "")) ? String(s || "") : String(s || "").toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()).replace(/\b(And|Of|The|In)\b/g, (w) => w.toLowerCase()));

/** A small SVG column chart (one column per item). */
function columnChart(items, val, label, fmtMax = (v) => v) {
  const W = 400, H = 110, m = { l: 4, r: 4, t: 6, b: 18 };
  const max = Math.max(1, ...items.map(val));
  const bw = (W - m.l - m.r) / items.length;
  const div = document.createElement("div");
  div.className = "adv-hist adv-cols-chart";
  const first = items[0]?.year, last = items[items.length - 1]?.year;
  div.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" preserveAspectRatio="none" role="img" aria-label="Events per year">
    ${items.map((it, i) => { const h = (val(it) / max) * (H - m.t - m.b); return `<g class="bin"><rect class="hit" x="${(m.l + i * bw).toFixed(2)}" y="${m.t}" width="${bw.toFixed(2)}" height="${H - m.t - m.b}"/><rect class="bar" x="${(m.l + i * bw + 0.4).toFixed(2)}" y="${(H - m.b - h).toFixed(2)}" width="${Math.max(0.5, bw - 0.8).toFixed(2)}" height="${h.toFixed(2)}" fill="#cf6a4a"/><title>${esc(label(it))}</title></g>`; }).join("")}
    <line x1="${m.l}" x2="${W - m.r}" y1="${H - m.b + 0.5}" y2="${H - m.b + 0.5}" class="axis"/>
    <text x="${m.l}" y="${H - 5}" class="tick">${first ?? ""}</text><text x="${W - m.r}" y="${H - 5}" text-anchor="end" class="tick">${last ?? ""}</text>
    <text x="${m.l + 2}" y="${m.t + 9}" class="tick">${esc(fmtMax(max))} max</text>
  </svg>`;
  return div;
}

