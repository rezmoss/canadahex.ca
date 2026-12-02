// Map-art extension: tile improvements (Trans-Canada, freeways and major highways, railroads, ports, airports),
// military forts and restricted ground, wonders and protected land, and freight trade routes, each as a static layer
// drawn into the cached map (nothing animates; an idle map draws no frames), with a switch in the "Map" menu.
//
// Data: infrastructure.json, military.json, wonders.json and trade.json (loaded eagerly by main.js right after the
// first frame; app.loadData returns the same promise). A missing file (null) leaves its layers off and their switches
// harmless. Defaults: roads, rail, ports & airports, military and wonders on (roads, rail and hubs only from the region
// view in: see each layer's minRpx), trade routes off.
import { createModel } from "./model.js";
import { makeLayers } from "./layers.js";
import { tips } from "./tips.js";
import { energyKey } from "./energy.js";
import { migrationKey } from "./migration.js";
import { indigenousKey } from "./indigenous.js";
import { esc } from "../../format.js";

const TOGGLES = [
  { id: "roads", label: "Roads", icon: "t-road", def: true, title: "Highways, regional roads and ferries on their real courses (National Road Network); hover a road for its name", layers: ["roads"] },
  { id: "rail", label: "Railroads", icon: "t-rail", def: true, title: "Railways on their real track and passenger stations (National Railway Network); hover a line for its railway", layers: ["rail"] },
  { id: "hubs", label: "Ports & airports", icon: "d-harbor", def: true, title: "Canada Port Authorities and other harbours; airports by passengers (Statistics Canada)", layers: ["hubs"] },
  { id: "military", label: "Military", icon: "m-army", def: true, title: "National Defence installations as forts, the largest properties as restricted ground", layers: ["forts", "restricted", "plates"] },
  { id: "wonders", label: "Wonders", icon: "w-landmark", def: true, title: "Most-visited national parks and historic sites, top research universities, UNESCO World Heritage Sites", layers: ["wonders", "protected", "plates"] },
  { id: "indigenous", label: "Indigenous lands", icon: "g-people", def: false, title: "Reserves, other First Nations lands and lands under modern agreements in the Canada Lands Survey System (not a map of territories, rights or title)", layers: ["indigenous"], data: "indigenous", key: (m) => indigenousKey(m.data.indigenous) },
  { id: "energy", label: "Pipelines & power lines (historical)", icon: "r-oil", def: false, title: "Pipelines by product and electric power lines as mapped in NRCan's CanVec 1:250 000 (surveys up to 2002: newer lines are missing)", layers: ["energy"], data: "energy_lines", key: (m) => energyKey(m.data.energy_lines) },
  { id: "migration", label: "Migration", icon: "l-people", def: false, title: "The 40 largest net flows of people between cities, July 2021 – June 2024 (Statistics Canada)", layers: ["migration"], key: (m) => migrationKey(m.data.migration) },
  { id: "trade", label: "Trade routes", icon: "t-trade", def: false, title: "The 40 largest freight flows between cities and provinces (Canadian Freight Analysis Framework estimates)", layers: ["trade"] },
];

export function install(app) {
  const model = createModel(app.w);
  const on = Object.fromEntries(TOGGLES.map((t) => [t.id, t.def]));
  const layers = makeLayers(model, on, { tips, app });
  for (const l of layers) app.registerStaticLayer(l);

  const apply = (name, data) => {
    model.setData(name, data);
    renderKey();
    app.requestDraw();
  };
  const asked = new Set();
  function lazy(name) {
    if (asked.has(name)) return;
    asked.add(name);
    app.loadData(name).then((d) => apply(name, d), (err) => {
      asked.delete(name); // switching the layer on again retries
      console.warn(`map layers: ${name} failed to load`, err);
    });
  }

  // Layer key: a small box listing what the colours of the switched-on line layers mean.
  const keyEl = document.createElement("div");
  keyEl.className = "panel layer-key";
  keyEl.hidden = true;
  keyEl.setAttribute("role", "note");
  keyEl.setAttribute("aria-label", "Map layer key");
  document.body.appendChild(keyEl);
  function renderKey() {
    const keys = TOGGLES.filter((t) => t.key && on[t.id]).map((t) => t.key(model)).filter((k) => k && k.rows?.length);
    keyEl.hidden = !keys.length;
    keyEl.innerHTML = keys.map((k) => `<div class="lk-block"><div class="lk-title">${esc(k.title)}</div>
      ${k.rows.map((r) => `<div class="lk-row">${r.swatches ? `<span class="lk-sw">${r.swatches.map((w) => `<b style="background:${esc(w.color)};opacity:${w.alpha}"></b>`).join("")}</span>`
        : `<i class="${r.dash ? "dash" : r.diamond ? "diamond" : ""}" style="--c:${esc(r.color)}"></i>`}<span>${esc(r.label)}</span></div>`).join("")}
      ${k.note ? `<div class="lk-note">${esc(k.note)}</div>` : ""}</div>`).join("");
  }
  for (const t of TOGGLES) if (t.data && on[t.id]) lazy(t.data);

  for (const t of TOGGLES) {
    app.ui.addMapToggle({
      id: t.id, label: t.label, icon: t.icon, title: t.title, default: t.def,
      get: () => on[t.id],
      set: (v) => {
        on[t.id] = !!v;
        if (v && t.data) lazy(t.data); // a big file is fetched the first time its layer is switched on
        renderKey();
        app.requestDraw();
      },
    });
  }

  for (const name of ["infrastructure", "roads", "military", "wonders", "trade", "migration"]) {
    if (app.data[name] !== undefined) apply(name, app.data[name]);
    else app.loadData(name).then((d) => apply(name, d), (err) => console.warn(`map layers: ${name} failed to load`, err));
  }

  // For debugging and the gallery: the model and switches.
  app.mapArt = { model, on, layers };
}
