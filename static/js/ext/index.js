// Extension loader. Each entry is a folder under static/js/ext/ whose index.js exports install(app) (sync or async).
// `app` is the API object built in main.js (also window.__app). A missing folder is fine: it is reported with
// console.info and skipped, so an extension can be left out without breaking the app. A failing install() is logged
// as an error and does not stop the others. Modules are fetched in parallel and installed in list order.
// layers/: static map layers (roads, rail, ports, forts, wonders, trade routes) and their toggles.
// ambient/: moving decoration (planes, ships, smoke, traffic, trains), with an "Animation" switch.
// wildlife/: animals where and when GBIF records them, with cards; "Wildlife" switch.
// localroads/: arterials, collectors and resource roads (NRN) in 100 km tiles loaded at close zooms; "Roads" switch.
// shields/: highway number badges along the real highway lines (roads.json); "Roads" switch.
// towns/: every population centre (towns and villages) as a dot and name, also in search; "Places" switch.
// explorers/: who else is on the map right now (workers/presence/), a pill and live bubbles at the bottom.
// streets/: close-up city traffic, cranes and police scenes from census, CMHC and crime data; "Street life" switch.
const MODULES = ["./cityView/index.js", "./advisors/index.js", "./layers/index.js", "./geo/index.js", "./citytiles/index.js", "./localroads/index.js", "./transit/index.js", "./landmarks/index.js", "./ambient/index.js",
  "./wildlife/index.js", "./streets/index.js", "./citylife/index.js", "./wind/index.js", "./islands/index.js", "./shields/index.js", "./towns/index.js", "./explorers/index.js"];

export async function installExtensions(app, list = MODULES) {
  const loads = list.map((spec) => import(spec).then((m) => ({ m }), (err) => ({ err })));
  const installed = [];
  for (let k = 0; k < list.length; k++) {
    const spec = list[k];
    const { m, err } = await loads[k];
    if (err) {
      console.info(`extension ${spec} not loaded (${err.message || err})`);
      continue;
    }
    if (typeof m.install !== "function") {
      console.info(`extension ${spec} has no install(app); skipped`);
      continue;
    }
    try {
      await m.install(app);
      installed.push(spec);
    } catch (e) {
      console.error(`extension ${spec} failed to install`, e);
    }
  }
  app.extensions = installed;
  app.emit?.("extensions", installed);
  return installed;
}
