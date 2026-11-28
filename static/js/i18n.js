// French interface. The app renders its text in English; in French mode a dictionary (data/i18n/fr.json, built from
// every string the interface shows) rewrites text nodes and the title / aria-label / placeholder / aria-valuetext
// attributes as they appear (a MutationObserver), so no view needs to know about languages.
//
//   * Exact strings match first. A string with numbers is looked up as a template, its numbers replaced by {0}, {1}…
//     (the same tokenizer that built the dictionary), and the numbers come back in French format (6.2M → 6,2 M,
//     16,136 → 16 136, 12.5% → 12,5 %, C$2.77T → 2,77 T$).
//   * A string the dictionary lacks stays in English, so a new label never breaks anything; it only shows untranslated.
//   * The language comes from ?lang=fr|en, else the last choice (localStorage), else the browser's language.
//   * A text node or attribute is translated once: the value written is remembered per node (WeakMap), so the observer
//     seeing our own write (or a French "37,0 M" read back as English "370") never re-translates it.
//   * Canvas text can't be observed: world.js (province names, name_fr) and render/banners.js call t() / numFr().
//   * Numbers are tokenized only between non-letters (875 MW, not 875 M + W; v1.2.3 and 2nd stay as they are), with
//     the same rule as the script that built the dictionary.

const KEY = "canadahex.lang";
const NUM = /(?<![\p{L}\d.,])[−\-+]?(?:C?\$)?\d[\d,.]*(?:%|[KMBT](?!\p{L}))?(?![\p{L}\d])/gu;
const NOT_PROSE = /https?:|www\.|\.(json|zip|csv|tif|js|xlsx)\b|\bv\d+\.\d/; // URLs, files, versions: numbers kept
const NB = " ", NNB = " ";
const ATTRS = ["title", "aria-label", "placeholder", "aria-valuetext"];

function pickLang() {
  const q = new URLSearchParams(location.search).get("lang");
  if (q === "fr" || q === "en") {
    try { localStorage.setItem(KEY, q); } catch { /* private mode */ }
    return q;
  }
  try {
    const v = localStorage.getItem(KEY);
    if (v === "fr" || v === "en") return v;
  } catch { /* private mode */ }
  return /^fr\b/i.test(navigator.language || "") ? "fr" : "en";
}

export const LANG = pickLang();
let dict = null;
let frValues = new Set();
// ?i18n-debug: collect what the dictionary lacks (window.__i18nMissing) to extend data/i18n/fr.json.
const missing = new URLSearchParams(location.search).has("i18n-debug") ? (window.__i18nMissing = new Set()) : null;

/** One English number token in French format. Years, codes and ranges (no comma or decimal) are left as they are. */
export function frNumber(tok) {
  const m = /^([−\-+]?)(C?\$)?(\d[\d,.]*?)([.,]?)([%KMBT])?$/.exec(tok);
  if (!m) return tok;
  const [, sign, cur, digits, trail, suf0] = m;
  const suf = (suf0 || "").trim();
  if (!/[,.]/.test(digits) && !cur && !suf) return tok;
  const [int, dec] = digits.replace(/,/g, "").split(".");
  const grouped = int.length > 4 ? int.replace(/\B(?=(\d{3})+(?!\d))/g, NNB) : int;
  let s = sign + grouped + (dec ? "," + dec : "");
  const unit = { K: "k", M: "M", B: "G", T: "T" }[suf] || "";
  if (suf === "%") s += NB + "%";
  else if (unit && cur) s += NB + unit + "$";
  else if (unit) s += NB + (suf === "B" ? "G" : unit);
  else if (cur) s += NB + "$";
  return s + trail;
}

/** French for an English UI string, or null when the dictionary has no entry. Keeps surrounding whitespace. */
export function tr(s) {
  if (!dict || !s) return null;
  const key = s.trim();
  if (!key) return null;
  let out = dict[key];
  if (out == null && /\d/.test(key)) {
    const nums = [];
    const tmpl = key.replace(NUM, (m) => `{${nums.push(m) - 1}}`);
    const fr = dict[tmpl];
    if (fr != null) out = fr.replace(/\{(\d+)\}/g, (_, i) => (nums[+i] != null ? frNumber(nums[+i]) : ""));
  }
  if (out == null) {
    // No entry: still give its numbers the French format, so a screen never mixes 6,2 M and 6.2M.
    if (/\d/.test(key) && !NOT_PROSE.test(key)) {
      const fr = key.replace(NUM, frNumber);
      if (fr !== key) out = fr;
    }
    if (missing && /[A-Za-z]{2}/.test(key) && !/sha\d|https?:|\.(json|zip|csv|tif)\b/.test(key)) {
      let n = 0;
      const tmpl = key.replace(NUM, () => `{${n++}}`);
      if (!frValues.has(tmpl) && !frValues.has(key)) missing.add(tmpl);
    }
  }
  if (out == null || out === key) return null;
  return s.replace(key, out);
}

/** A string's numbers in French format (canvas text that never goes through the dictionary). */
export const numFr = (s) => (LANG === "fr" && s && !NOT_PROSE.test(s) ? String(s).replace(NUM, frNumber) : s);

/** For code that builds text itself: French when available, else the English. */
export const t = (s) => (LANG === "fr" && tr(s)) || s;

// What this module last wrote: text node → value, element → {attr: value}. A value equal to what we wrote is ours.
const wroteText = new WeakMap();
const wroteAttr = new WeakMap();
const excluded = (el) => !el || !!el.closest("script,style,[data-no-i18n]");

function translateText(n) {
  if (wroteText.get(n) === n.nodeValue || excluded(n.parentElement)) return;
  const fr = tr(n.nodeValue);
  if (fr != null) {
    wroteText.set(n, fr);
    n.nodeValue = fr;
  }
}

function translateAttr(el, a) {
  const v = el.getAttribute(a);
  if (!v) return;
  const mine = wroteAttr.get(el);
  if (mine?.[a] === v) return;
  const fr = tr(v);
  if (fr != null) {
    wroteAttr.set(el, { ...(mine || {}), [a]: fr });
    el.setAttribute(a, fr);
  }
}

function translateNode(n) {
  if (n.nodeType === 3) return translateText(n);
  if (n.nodeType !== 1 || excluded(n)) return;
  for (const a of ATTRS) translateAttr(n, a);
  const walker = document.createTreeWalker(n, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (c) => (c.nodeType === 1 && c.matches("script,style,[data-no-i18n]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  let c;
  while ((c = walker.nextNode())) {
    if (c.nodeType === 1) for (const a of ATTRS) translateAttr(c, a);
    else translateText(c);
  }
}

function addToggle() {
  const bar = document.querySelector(".tb-buttons");
  if (!bar || document.getElementById("btn-lang")) return;
  const b = document.createElement("button");
  b.id = "btn-lang";
  b.className = "btn";
  b.lang = LANG === "fr" ? "en" : "fr";
  b.textContent = LANG === "fr" ? "EN" : "FR";
  b.setAttribute("data-no-i18n", "");
  b.title = LANG === "fr" ? "English" : "Français";
  b.setAttribute("aria-label", LANG === "fr" ? "Switch to English" : "Passer au français");
  b.onclick = () => {
    const next = LANG === "fr" ? "en" : "fr";
    try { localStorage.setItem(KEY, next); } catch { /* private mode */ }
    const q = new URLSearchParams(location.search);
    q.set("lang", next);
    location.search = q.toString(); // keeps the hash (lens, city, view)
  };
  bar.prepend(b);
}

/** Load the dictionary (French only) and start translating the page. Call before the app renders. */
export async function initI18n() {
  addToggle();
  if (LANG !== "fr") return;
  try {
    const r = await fetch(window.__v?.["data/i18n/fr.json"] ? `data/i18n/fr.json?v=${window.__v["data/i18n/fr.json"]}` : "data/i18n/fr.json");
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    dict = await r.json();
    if (missing) frValues = new Set(Object.values(dict));
  } catch (err) {
    console.warn("French dictionary failed to load; the interface stays in English", err);
    return;
  }
  document.documentElement.lang = "fr-CA";
  document.title = tr(document.title) || document.title;
  translateNode(document.body);
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "characterData") translateText(m.target);
      else if (m.type === "attributes") {
        if (!excluded(m.target)) translateAttr(m.target, m.attributeName);
      } else for (const n of m.addedNodes) translateNode(n);
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
