// Keyboard & mouse cheat-sheet.
// The public source repository (issues and feature requests go there too).
const REPO = "https://github.com/rezmoss/canadahex.ca";
const AUTHOR = { name: "Rez Moss", url: "https://rezmoss.com" };
import { icon } from "../ui/icon.js";

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
const MOD = isMac ? "⌘" : "Ctrl";

const ROWS = [
  ["Move", [
    [["Drag", "←↑→↓", "WASD"], "Pan the map"],
    [["Scroll", "+", "–"], "Zoom in and out"],
    [["Double-click"], "Zoom in on a spot"],
    [["Two fingers"], "Pinch to zoom, drag to pan (touch)"],
    [["Minimap"], "Click or drag to jump"],
  ]],
  ["Explore", [
    [["Click city"], "Open the city screen"],
    [["Click land"], "Open that province or territory"],
    [["/", `${MOD} K`], "Search cities, provinces and territories"],
    [["L", "Shift L"], "Next / previous lens"],
    [["Legend"], "Hover or drag the scale to show only that range"],
    [["R"], "Show or hide resources"],
  ]],
  ["Panels", [
    [["?"], "This help"],
    [["Esc"], "Close help, search, Almanac, then the panel"],
  ]],
];

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ext = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${text}</a>`;

// Every entry of sources.json, so the list can never fall behind the data build.
function sourceList(sources) {
  if (!sources.length) return "";
  const items = [...sources].sort((a, b) => String(a.publisher).localeCompare(String(b.publisher)) || String(a.title).localeCompare(String(b.title)))
    .map((s) => `<li>${s.homepage ? ext(s.homepage, esc(s.title)) : esc(s.title)} <span class="src-pub">${esc(s.publisher)}</span></li>`).join("");
  return `<details class="help-sources"><summary>All ${sources.length} data sources</summary><ul>${items}</ul></details>`;
}

export function initHelp({ sources = [] } = {}) {
  const modal = document.getElementById("help");
  if (!modal) return { open() {}, close() {}, get isOpen() { return false; } };
  const card = modal.querySelector(".help-card");
  let restore = null;
  card.innerHTML = `
    <button class="icon-btn help-close" data-close aria-label="Close help">${icon("close", "✕", { size: 13 })}</button>
    <h2 id="help-title">${icon("help", "?", { size: 22 })}<span>Controls</span></h2>
    <div class="help-cols">${ROWS.map(([title, rows]) => `
      <section><h3>${title}</h3>${rows.map(([keys, what]) => `
        <div class="help-row"><span class="keys">${keys.map((k) => `<kbd>${k}</kbd>`).join("")}</span><span>${what}</span></div>`).join("")}
      </section>`).join("")}</div>
    <section class="help-about"><h3>About</h3>
    <p class="help-foot">Every number traces back to public data: open the <b>Almanac</b> for sources.
      The link in the address bar always reopens this exact view.</p>
    <p class="help-foot">Canada Hex is made by ${ext(AUTHOR.url, AUTHOR.name)}. Source code: ${ext(REPO, "GitHub")}.
      It's an open project and you're invited to help: ideas, new features, bug fixes and data corrections are all welcome.
      ${ext(`${REPO}/issues`, "Open an issue")} to suggest something or report a number that looks wrong for your city,
      or ${ext(`${REPO}/pulls`, "send a pull request")}.</p>
    <p class="help-foot">Built on ${ext("https://karpathy.ai/usaciv/", "usaciv")} (MIT).</p>
    ${sourceList(sources)}
    <p class="help-foot">Contains information licensed under the Open Government Licence – Canada and the Statistics Canada Open Licence.
      Elections Canada data are reproduced under its terms of use; UNESCO World Heritage data under UNESCO's terms.
      Natural Earth, NOAA (ETOPO1, aurora forecast) and OurAirports data are public domain.
      Wildlife records come through GBIF under each dataset's licence; Wikipedia text is CC BY-SA 4.0.
      This does not constitute an endorsement by Statistics Canada or any other government body.</p></section>`;

  const close = () => {
    if (modal.hidden) return;
    modal.hidden = true;
    if (restore && document.contains(restore)) restore.focus();
    restore = null;
  };
  modal.addEventListener("click", (e) => {
    if (e.target === modal || e.target.closest("[data-close]")) close();
  });
  modal.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    // Keep focus inside the dialog: cycle through its buttons, links and summaries.
    const els = [...card.querySelectorAll("button, a[href], summary")].filter((el) => el.offsetParent !== null);
    if (!els.length) return;
    const i = els.indexOf(document.activeElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); els[els.length - 1].focus(); }
    else if (!e.shiftKey && (i === -1 || i === els.length - 1)) { e.preventDefault(); els[0].focus(); }
  });

  return {
    open() {
      if (!modal.hidden) return;
      restore = document.activeElement;
      modal.hidden = false;
      card.querySelector("[data-close]").focus();
    },
    close,
    toggle() { modal.hidden ? this.open() : close(); },
    get isOpen() { return !modal.hidden; },
  };
}
