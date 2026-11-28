// Prosperity & Housing advisor: income vs housing stress and homeownership, low income, rents and unemployment.
import { esc, fin, colorScale, robustDomain, RAMPS } from "../core/util.js";
import { money, dollars, pct, int, count3, fmtShort } from "../core/fmt.js";
import { barList, histogram, rampLegend } from "../core/charts.js";
import { createTable } from "../core/table.js";
import { createScatter } from "../core/scatter.js";
import { section, tiles, segmented, lensButton, sourcesHtml, topBy, frameBtn } from "../core/view.js";
import { rowsHighlight } from "../core/data.js";

const METRO_MIN = 100000;
const BIG_METRO = 400000;

export function mount(ctx) {
  const { app, data, el, link } = ctx;
  const n = data.nat;
  const { states, metros, counties } = data.levels;

  el.insertAdjacentHTML("beforeend", tiles([
    { label: "Median income", value: dollars(n.median_income), sub: "per household, 2020" },
    { label: "Homeowners", value: pct(n.homeownership), sub: fin(n.rent_burden) ? `${pct(n.rent_burden)} of households in housing stress` : "of households" },
    { label: "Unemployment", value: pct(n.unemployment), sub: "May 2021 (census week)" },
  ]));

  // --- income vs housing stress ---------------------------------------------------------------------------------
  const aBody = section(el, { title: "Housing stress", note: "Share of households spending 30% or more of their income on shelter, against median household income; colour = share of households that own their home. Drag a rectangle to select places; hover the map to find one here." });
  const aCtl = document.createElement("div");
  aCtl.className = "adv-row";
  aBody.appendChild(aCtl);
  let level = counties ? "counties" : "metros";
  segmented(aCtl, { label: "Places", value: level, options: [...(counties ? [{ value: "counties", label: "Divisions" }] : []), { value: "metros", label: "Cities" }], onChange: (v) => { level = v; drawAfford(); } });
  for (const [id, label] of [["income", "Income lens"], ["rent_burden", "Housing stress lens"], ["homeownership", "Homeowners lens"]]) {
    const b = lensButton(app, id, label);
    if (b) aCtl.appendChild(b);
  }
  const ownDomain = robustDomain((counties || metros).rows.map((r) => r.v.homeownership), 0.02) || [0.4, 0.85];
  const ownColor = colorScale({ type: "seq", domain: ownDomain, ramp: RAMPS.seq });
  const lv = () => data.levels[level];
  const inc = (r) => (level === "counties" ? r.v.income : r.v.median_income);
  const stress = (r) => r.v.rent_burden;
  const scatter = createScatter(aBody, {
    height: 310, points: [],
    x: { label: "Median household income", fmt: money, log: true },
    y: { label: "Households in housing stress", fmt: (v) => fmtShort("pct", v) },
    size: { label: "Population", fmt: count3, max: 14, min: 1.4 },
    refY: fin(n.rent_burden) ? [{ v: n.rent_burden, label: `Canada ${pct(n.rent_burden)}` }] : [],
    color: (c) => ownColor(c), colorLabel: "Homeowners", colorFmt: (v) => pct(v),
    onHover: (p) => { link.hover(p ? rowsHighlight(lv(), [p.row]) : null); affTable.setHot(p ? p.key : null, false); },
    onClick: (p) => lv().focus(p.row),
    onBrush: (set) => {
      const sel = set ? lv().rows.filter((r) => set.has(r.key)) : [];
      link.base(sel.length ? rowsHighlight(lv(), sel, { dim: true }) : null, { frame: sel.length > 1 });
      affTable.setSelected(set);
      selInfo.innerHTML = sel.length ? `<b>${int(sel.length)}</b> ${level === "metros" ? "cities" : "divisions"} selected · ${count3(sel.reduce((a, r) => a + (r.v.population || 0), 0))} people ${frameBtn()}<button type="button" class="adv-mini" data-clear>Clear</button>` : "";
    },
  });
  aBody.insertAdjacentHTML("beforeend", rampLegend({ ramp: RAMPS.seq, domain: ownDomain, fmt: (v) => fmtShort("pct", v), label: "Households that own their home" }));
  const selInfo = document.createElement("div");
  selInfo.className = "adv-brushinfo";
  aBody.appendChild(selInfo);
  const clearSel = () => { scatter.setSelected(null); affTable.setSelected(null); link.base(null); selInfo.innerHTML = ""; };
  selInfo.addEventListener("click", (e) => { if (e.target.closest("[data-clear]")) clearSel(); });
  aBody.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">Housing table</h4>`);
  const affTable = createTable(aBody, {
    caption: "Housing stress and homeownership", rank: true, maxHeight: 260, rows: [], search: "Search places",
    columns: [
      { key: "name", label: "Place", align: "l", value: (r) => r.name, html: (r) => `${esc(r.name)} <span class="sub">${esc(r.sub)}</span>` },
      { key: "inc", label: "Income", value: inc, text: (r) => money(inc(r)) },
      { key: "own", label: "Owners", value: (r) => r.v.homeownership, html: (r) => fin(r.v.homeownership) ? `<span class="dot" style="background:${ownColor(r.v.homeownership)}"></span>${pct(r.v.homeownership)}` : "–" },
      { key: "stress", label: "Stress", value: stress, text: (r) => pct(stress(r)), title: "Sort by households spending 30%+ of income on shelter" },
    ],
    sort: { key: "stress", dir: "desc" },
    onHover: (r) => { link.hover(r ? rowsHighlight(lv(), [r]) : null); scatter.setHot(r ? r.key : null); },
    onClick: (r) => lv().focus(r),
  });
  function drawAfford() {
    clearSel();
    const rows = lv().rows.filter((r) => fin(stress(r)) && fin(inc(r)) && inc(r) > 0);
    scatter.update({
      points: rows.map((r) => ({ key: r.key, x: inc(r), y: stress(r), s: r.v.population, c: r.v.homeownership, label: r.name, sub: r.sub, row: r })),
      labels: topBy(rows, (r) => r.v.population, { n: 6 }).map((x) => x.r.key),
    });
    affTable.setRows(rows);
  }
  drawAfford();

  // --- poverty --------------------------------------------------------------------------------------------------
  let povHist = null;
  if (counties) {
    const pBody = section(el, { title: "Low income", note: "Divisions by the share of people in low income after tax (LIM-AT: less than half the national median adjusted household income). Hover a bar to outline those divisions; the table lists them all." });
    const pCtl = document.createElement("div");
    pCtl.className = "adv-row";
    pBody.appendChild(pCtl);
    const lb = lensButton(app, "poverty", "Low income lens");
    if (lb) pCtl.appendChild(lb);
    const pHost = document.createElement("div");
    pBody.appendChild(pHost);
    const caPov = (() => {
      let a = 0, w = 0;
      for (const r of counties.rows) if (fin(r.v.poverty) && fin(r.v.population)) { a += r.v.poverty * r.v.population; w += r.v.population; }
      return w ? a / w : null;
    })();
    povHist = histogram(pHost, {
      values: counties.rows.map((r) => ({ key: r.key, v: r.v.poverty, w: r.v.population })), bins: 30, domain: [0, 0.45], height: 120,
      fmt: (v) => fmtShort("pct", v), unitLabel: "divisions", label: "Histogram of division low-income rates",
      colorOf: (_, t) => colorScale({ type: "seq", domain: [0, 1], ramp: RAMPS.heat })(t),
      markers: fin(caPov) ? [{ v: caPov, label: `Canada ${pct(caPov)}` }] : [],
      onHover: (bin) => link.hover(bin ? rowsHighlight(counties, bin.keys.map((k) => counties.byKey.get(k)), { dim: true }) : null),
    });
    const povTable = createTable(pBody, {
      caption: "Division low-income rates", rank: true, maxHeight: 240, rows: counties.rows.filter((r) => fin(r.v.poverty)), search: "Search divisions",
      columns: [
        { key: "name", label: "Division", align: "l", value: (r) => r.name, html: (r) => `${esc(r.name)} <span class="sub">${esc(r.sub)}</span>` },
        { key: "population", label: "People", value: (r) => r.v.population, text: (r) => count3(r.v.population) },
        { key: "poverty", label: "Low income", value: (r) => r.v.poverty, text: (r) => pct(r.v.poverty), bar: { max: 0.5, color: "rgba(232,119,74,.4)" } },
        { key: "income", label: "Income", value: (r) => r.v.income, text: (r) => money(r.v.income) },
      ],
      sort: { key: "poverty", dir: "desc" },
      onHover: (r) => link.hover(r ? rowsHighlight(counties, [r]) : null),
      onClick: (r) => counties.focus(r),
    });
    ctx.cleanup(() => povTable.destroy());
  }

  // --- rent -----------------------------------------------------------------------------------------------------
  const rBody = section(el, { title: "Rent by city", note: `Median monthly shelter cost of renter households (rent plus utilities), for cities of ${count3(METRO_MIN)}+ people; the sub-label is the share of all households in housing stress.` });
  const rentRows = (list) => list.map((x) => ({ key: x.r.key, label: x.r.name, sub: fin(x.r.v.rent_burden) ? `${pct(x.r.v.rent_burden)} in stress` : "", value: x.v, text: `${dollars(x.v)}/mo`, row: x.r }));
  const rOpts = { onHover: (r) => link.hover(r ? rowsHighlight(metros, [r.row]) : null), onClick: (r) => metros.focus(r.row) };
  const hi = topBy(metros.rows, (r) => r.v.median_rent, { n: 10, min: METRO_MIN });
  const lo = topBy(metros.rows, (r) => r.v.median_rent, { n: 5, min: METRO_MIN, asc: true });
  const rmax = Math.max(...hi.map((x) => x.v));
  rBody.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">Highest rents</h4>`);
  barList(rBody, { ...rOpts, rows: rentRows(hi), max: rmax, ariaLabel: "Highest median rents" });
  rBody.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">Lowest rents</h4>`);
  barList(rBody, { ...rOpts, rows: rentRows(lo), max: rmax, ariaLabel: "Lowest median rents" });

  // --- unemployment ---------------------------------------------------------------------------------------------
  const uBody = section(el, { title: "Unemployment", note: `Unemployed ÷ labour force, residents 15+, in the census week of May 2021 (${esc(data.vintage)}; pandemic conditions). Cities of ${count3(BIG_METRO)}+ people.` });
  const uHost = document.createElement("div");
  let uLevel = "states";
  segmented(uBody, { label: "Areas", value: uLevel, options: [{ value: "states", label: "Provinces & territories" }, { value: "metros", label: "Large cities" }], onChange: (v) => { uLevel = v; drawU(); } });
  uBody.appendChild(uHost);
  function drawU() {
    uHost.innerHTML = "";
    const lvU = uLevel === "states" ? states : metros;
    const min = uLevel === "states" ? 0 : BIG_METRO;
    const high = topBy(lvU.rows, (r) => r.v.unemployment, { n: 8, min });
    const low = topBy(lvU.rows, (r) => r.v.unemployment, { n: 8, min, asc: true });
    const max = Math.max(...high.map((x) => x.v));
    const mk = (list) => list.map((x) => ({ key: x.r.key, label: x.r.name, sub: uLevel === "metros" ? x.r.sub : "", value: x.v, text: pct(x.v), tone: x.v > n.unemployment * 1.03 ? "bad" : x.v < n.unemployment * 0.97 ? "good" : null, row: x.r }));
    const o = { max, onHover: (r) => link.hover(r ? rowsHighlight(lvU, [r.row]) : null), onClick: (r) => lvU.focus(r.row) };
    uHost.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">Highest</h4>`);
    barList(uHost, { ...o, rows: mk(high) });
    uHost.insertAdjacentHTML("beforeend", `<h4 class="adv-h4">Lowest</h4>`);
    barList(uHost, { ...o, rows: mk(low) });
  }
  drawU();

  el.insertAdjacentHTML("beforeend", sourcesHtml(data, ["statcan_census"], [
    `City, province and division figures are all ${esc(data.vintage)}; incomes are 2020 incomes, raised that year by pandemic benefits.`,
    "Housing stress counts households spending 30% or more of their total income on shelter (rent or mortgage, taxes, utilities); it is not the core housing need measure.",
    "Low income uses the after-tax low-income measure (LIM-AT), one national line that does not adjust for local living costs.",
    "Unemployment is from the census week of May 2021, during the pandemic, and runs well above normal years.",
    ...(data.countiesOffMap ? [`${int(data.countiesOffMap)} of the smallest divisions are smaller than one hex, so selecting them outlines nothing on the map.`] : []),
  ]));

  return {
    onMapHover(h) {
      const l = lv();
      const r = h.cell >= 0 ? l.rowAtCell(h.cell) : null;
      scatter.setHot(r ? r.key : null);
      affTable.setHot(r ? r.key : null);
      if (povHist && counties) {
        const c = h.cell >= 0 ? counties.rowAtCell(h.cell) : null;
        povHist.setHot(c ? povHist.binOf(c.v.poverty)?.i ?? null : null);
      }
    },
    onEscape() {
      if (scatter.selected) { clearSel(); return true; }
      return false;
    },
  };
}
