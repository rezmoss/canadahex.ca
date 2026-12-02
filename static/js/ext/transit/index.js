// Passenger rail stations and hover tips for highways and railways, on the real lines of roads.json.
//   * Stations (NRWN passenger and mixed stations): a small platform-and-roof glyph at the real point, from the region
//     zoom in; hover for its name and the services that stop there. Follows the "Railroads" switch.
//   * Hovering a highway or a railway line names it: route number or name and class, or the railway's tier.
// The lines and stations come from the layers model (app.mapArt.model.net) and roads.json (app.data.roads).
import { esc } from "../../format.js";
import { t as tr } from "../../i18n.js";

const STATION_RPX = 34; // stations from this zoom (hex radius in css px)
const HIT_PX = 5; // how close (css px) the pointer must be to a line

export function install(app) {
  let roads = null;
  app.loadData("roads").then((d) => { roads = d; app.invalidate?.(); }, () => {});

  // per line set, a bounding box per line (built once per array)
  const boxes = new WeakMap();
  function boxesOf(lines) {
    let b = boxes.get(lines);
    if (b) return b;
    b = lines.map(([, , f]) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < f.length; i += 2) {
        if (f[i] < x0) x0 = f[i]; if (f[i] > x1) x1 = f[i];
        if (f[i + 1] < y0) y0 = f[i + 1]; if (f[i + 1] > y1) y1 = f[i + 1];
      }
      return [x0, y0, x1, y1];
    });
    boxes.set(lines, b);
    return b;
  }
  // the line nearest (x, y) within tol km, among those with class ≤ maxCls: [line, distance] or null
  function nearest(lines, x, y, tol, maxCls = 9) {
    const bx = boxesOf(lines);
    let best = null, bd = tol;
    for (let k = 0; k < lines.length; k++) {
      const [cls, , f] = lines[k];
      if (cls > maxCls) continue;
      const b = bx[k];
      if (x < b[0] - tol || x > b[2] + tol || y < b[1] - tol || y > b[3] + tol) continue;
      for (let i = 0; i + 3 < f.length; i += 2) {
        const ax = f[i], ay = f[i + 1], dx = f[i + 2] - ax, dy = f[i + 3] - ay;
        const L2 = dx * dx + dy * dy || 1e-12;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
        const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
        if (d < bd) { bd = d; best = lines[k]; }
      }
    }
    return best;
  }
  const roadsOn = () => app.mapArt?.on?.roads !== false;
  const railOn = () => app.mapArt?.on?.rail !== false;

  function station(ctx, x, y, s) {
    const u = 1 / s; // one css px in km
    const w = 13 * u, h = 7.5 * u;
    ctx.fillStyle = "rgba(20,16,10,.3)";
    ctx.fillRect(x - w / 2 + u, y - h / 2 + 1.5 * u, w, h);
    ctx.fillStyle = "#efe4cc";
    ctx.fillRect(x - w / 2, y - h / 2, w, h);
    ctx.beginPath();
    ctx.moveTo(x - w * 0.62, y - h / 2);
    ctx.lineTo(x, y - h / 2 - 5.5 * u);
    ctx.lineTo(x + w * 0.62, y - h / 2);
    ctx.closePath();
    ctx.fillStyle = "#3f5f8c";
    ctx.fill();
    ctx.lineWidth = 0.9 * u;
    ctx.strokeStyle = "rgba(30,24,16,.85)";
    ctx.stroke();
    ctx.strokeRect(x - w / 2, y - h / 2, w, h);
    ctx.fillStyle = "#3f5f8c";
    ctx.fillRect(x - 1 * u, y - 0.5 * u, 2 * u, h / 2 + 0.5 * u); // the door
  }

  let shown = [];
  app.registerStaticLayer({
    id: "stations", z: 59, minRpx: STATION_RPX,
    visible: () => !!roads?.stations?.length && railOn(),
    sig: () => (roads ? "st1" : "none"),
    draw(ctx, vp, w, o) {
      shown = [];
      const pad = 10 / vp.s;
      for (const st of roads.stations) {
        if (st.x < vp.x0 - pad || st.x > vp.x1 + pad || st.y < vp.y0 - pad || st.y > vp.y1 + pad) continue;
        station(ctx, st.x, st.y, vp.s);
        shown.push(st);
      }
    },
    hit(x, y, Rpx) {
      const s = Rpx / app.w.grid.R;
      for (const st of shown) if (Math.abs(x - st.x) < 6 / s && Math.abs(y - st.y) < 6 / s) return { kind: "station", st };
      return null;
    },
    tooltip(it) {
      const sv = (it.st.services || []).map((n) => esc(n)).join(", ");
      return `<b>${esc(it.st.name)}</b> <span class="muted">${esc(tr("Passenger station"))}</span>` +
        (sv ? `<br>${sv}` : "") + `<br><span class="muted">${esc(tr("National Railway Network (NRCan)"))}</span>`;
    },
  });

  // hover only: a layer with no drawing of its own
  app.registerStaticLayer({
    id: "line-tips", z: 56.5, minRpx: 6, // over the city tiles (a highway through a city), under the sites
    visible: () => !!app.mapArt?.model?.net,
    sig: () => "0",
    draw() {},
    hit(x, y, Rpx) {
      const net = app.mapArt?.model?.net;
      if (!net) return null;
      const tol = HIT_PX / (Rpx / app.w.grid.R);
      const maxCls = Rpx >= 34 ? 2 : Rpx >= 16 ? 1 : 0;
      const road = roadsOn() && net.roadLines ? nearest(net.roadLines, x, y, tol, maxCls) : null;
      if (road) return { kind: "road", line: road };
      const rail = railOn() && net.railLines ? nearest(net.railLines, x, y, tol) : null;
      return rail ? { kind: "rail", line: rail } : null;
    },
    tooltip(it) {
      const [cls, name] = it.line;
      if (it.kind === "road") {
        const c = roads?.road_classes?.[cls]?.name || "";
        return `<b>${esc(name || tr("Highway"))}</b> <span class="muted">${esc(tr(c))}</span>` +
          `<br><span class="muted">${esc(tr("National Road Network"))}</span>`;
      }
      const t = roads?.rail_tiers?.[cls]?.name || "";
      return `<b>${esc(name || tr("Railway"))}</b> <span class="muted">${esc(tr(t))}</span>` +
        `<br><span class="muted">${esc(tr("National Railway Network (NRCan)"))}</span>`;
    },
  });
}
