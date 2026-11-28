// Hover tooltips for the map-art layers (HTML strings; every data value is escaped). Each says where the number comes
// from and the caveat that matters for it (freight values are model estimates; bases have no published headcount; ports
// have no published tonnage; the trade arc is a drawing aid; World Heritage Sites are listed, not ranked).
import { esc, compact, int, pct } from "../../format.js";
import { FORT_KINDS, fortKind, WONDER_KINDS } from "../../render/art/sites.js";
import { MODE_STYLE } from "../../render/art/improvements.js";

const muted = (s) => `<span class="muted">${s}</span>`;
const num = (n, d = 1) => (n == null || !Number.isFinite(n) ? "–" : compact(n));
const sign = (x) => (x > 0 ? "+" : x < 0 ? "−" : "±");

function usd(n) {
  if (n == null || !Number.isFinite(n)) return "–";
  const a = Math.abs(n);
  if (a >= 1e12) return `C$${(n / 1e12).toFixed(2)} trillion`;
  if (a >= 1e9) return `C$${(n / 1e9).toFixed(a >= 1e10 ? 1 : 2)} billion`;
  if (a >= 1e6) return `C$${(n / 1e6).toFixed(1)} million`;
  return `C$${int(n)}`;
}

const HUB_NAME = { L: "Large hub", M: "Medium hub", S: "Small hub", N: "Nonhub airport" };
const PORT_TYPE = { coastal: "Coastal port", great_lakes: "Great Lakes port", inland: "St. Lawrence and inland port" };
const PARK_KIND = { natural: "National park", coastal: "National marine park", monument: "National historic site" };

export const tips = {
  port(p, m) {
    const lines = [
      `<b>${esc(p.name)}</b> ${muted(`${esc(PORT_TYPE[p.type] || "Port")}, ${esc(p.state || "")}`)}`,
      p.authority ? `Canada Port Authority · #${esc(p.rank)} on the map` : `Harbour · #${esc(p.rank)} on the map`,
    ];
    if (p.tons != null) lines.push(`<b>${num(p.tons)}</b> tonnes of cargo in ${esc(p.year)} ${muted("(the port's own results)")}`);
    else if (p.authority) lines.push(muted("No verified total available."));
    lines.push(muted("The 17 Canada Port Authorities first, then other harbours by map prominence (Natural Earth): not a tonnage rank. In the animation, ships leave ports with a verified tonnage more often the more cargo they move."));
    return lines.join("<br>");
  },
  airport(a, m) {
    const lines = [`<b>${esc(a.id)} · ${esc(a.name)}</b> ${muted(esc([a.city, a.state].filter(Boolean).join(", ")))}`];
    if (a.hub) lines.push(esc(m?.data?.infrastructure?.hubs?.[a.hub] || HUB_NAME[a.hub] || a.hub));
    if (a.enplanements != null) {
      let ch = "";
      if (a.enplanements_prev > 0) {
        const r = a.enplanements / a.enplanements_prev - 1;
        ch = ` (${sign(r)}${Math.abs(r * 100).toFixed(1)}% on ${a.year - 1})`;
      }
      lines.push(`<b>${num(a.enplanements)}</b> passengers enplaned in ${esc(a.year)}${ch}`);
    }
    lines.push(muted("Statistics Canada table 23-10-0253; positions from OurAirports. No cargo figures."));
    return lines.join("<br>");
  },
  fort(f, m) {
    const comp = m.data.military?.components?.find((c) => c.id === f.component);
    const name = comp?.name || FORT_KINDS[fortKind(f.component)]?.name || "Defence site";
    const tier = { major: "Major installation", base: "Base", site: "Site" }[f.tier] || "";
    const status = { act: "", semi: " · semi-active", care: " · caretaker status" }[f.status] ?? "";
    const lines = [
      `<b>${esc(f.name)}</b> ${muted(esc(f.state || ""))}`,
      `${esc(name)}${f.joint ? " · joint site" : ""} · ${esc(tier)}${esc(status)}`,
    ];
    if (f.area_km2 != null) lines.push(`Land area ${int(f.area_km2)} km²`);
    lines.push(muted("Directory of Federal Real Property (National Defence). Sized by land area: no per-base headcount is published."));
    return lines.join("<br>");
  },
  range(r, m) {
    const comp = m.data.military?.components?.find((c) => c.id === r.component);
    return [
      `<b>${esc(r.name)}</b> ${muted(esc(r.state || ""))}`,
      `Restricted ground · ${esc(comp?.name || "")} · ${int(r.area_km2)} km²`,
      muted("One of the largest National Defence properties (Directory of Federal Real Property). Drawn as a disk of hexes sized by its area, near its point: not its true outline."),
    ].join("<br>");
  },
  wonder(x, m) {
    const rule = m.data.wonders?.rules?.find((r) => r.id === x.rule);
    const mt = x.metrics || {};
    const lines = [`<b>${esc(x.name)}</b> ${muted(esc([x.state].filter(Boolean).join("")))}`];
    if (x.kind === "university") {
      const k = WONDER_KINDS.university?.name || "University";
      lines.push(`${esc(k)} · #${esc(x.rank)} by Canada Research Chairs`);
      if (mt.chairs != null) lines.push(`<b>${int(mt.chairs)}</b> research chairs (${esc(mt.year)})${mt.tier1 != null ? `: ${int(mt.tier1)} Tier 1, ${int(mt.tier2)} Tier 2` : ""}`);
      const ag = [["NSERC", mt.nserc], ["CIHR", mt.cihr], ["SSHRC", mt.sshrc], ["special", mt.special]].filter(([, v]) => v > 0);
      if (ag.length && mt.chairs > 0) lines.push(ag.map(([k2, v]) => `${k2} ${pct(v / mt.chairs, 0)}`).join(" · "));
    } else if (x.rule === "landmark") {
      const cat = mt.category ? `${esc(mt.category)} site` : "Site";
      lines.push("UNESCO World Heritage Site · listed, not ranked");
      lines.push(`${cat}${mt.inscribed ? `, inscribed ${esc(mt.inscribed)}` : ""}${mt.transboundary ? " · shared with another country" : ""}`);
      if (mt.area_km2 != null) lines.push(`${int(mt.area_km2)} km²`);
    } else {
      const k = PARK_KIND[x.kind] || (x.rule === "national_park" ? "National park" : "Parks Canada place");
      const among = x.rule === "national_park" ? "national parks" : "other Parks Canada places";
      lines.push(`${esc(mt.unit_type || k)} · #${esc(x.rank)} by attendance among ${among}`);
      if (mt.visits != null) lines.push(`<b>${num(mt.visits)}</b> person-visits (${esc(mt.year)})${mt.visits_of ? ` ${muted(`(${esc(mt.visits_of)})`)}` : ""}`);
      if (mt.area_km2 != null) lines.push(`${int(mt.area_km2)} km²`);
    }
    if (rule?.text) lines.push(muted(esc(rule.text)));
    return lines.join("<br>");
  },
  route(rt, m) {
    const r = rt.route;
    const t = m.data.trade || {};
    const a = rt.a?.short || rt.a?.name || r.a, b = rt.b?.short || rt.b?.name || r.b;
    const modes = Object.entries(r.modes || {}).filter(([, v]) => v >= 0.05).sort((p, q) => q[1] - p[1])
      .map(([k, v]) => `${esc(MODE_STYLE[k]?.label || k)} ${Math.round(v * 100)}%`).join(" · ");
    const com = t.commodities?.[r.top_commodity];
    const lines = [
      `<b>${esc(a)} ⇄ ${esc(b)}</b> ${muted(`trade route #${esc(r.rank)}`)}`,
      `<b>${usd(r.value_musd * 1e6)}</b> of freight a year, ${num(r.tons_k * 1e3)} tonnes (Canadian Freight Analysis Framework ${esc(t.year ?? "")} estimate)`,
    ];
    if (r.tkm_m != null) lines.push(`${num(r.tkm_m * 1e6)} tonne-km`);
    if (modes) lines.push(modes);
    if (com) lines.push(`Top commodity: ${esc(com)}`);
    lines.push(muted("Both directions summed; for-hire truck, rail and air only (no marine, pipeline or own-account trucking). Drawn as an arc between each zone's anchor city: the framework records where freight starts and ends, not its route."));
    return lines.join("<br>");
  },
};
