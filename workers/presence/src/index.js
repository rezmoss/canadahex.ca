// Presence for canadahex.ca: who is exploring the map right now. A Cloudflare Worker on canadahex.ca/api/presence and
// one Durable Object that keeps the explorers in memory (nothing is written to storage; if it is evicted, the list
// starts again empty and fills on the next heartbeats).
//
// The page (static/js/ext/explorers/) POSTs {id, where, after} as text/plain (a "simple" request: no CORS preflight)
// every ~30 s while the tab is visible, and {id, leave: 1} with sendBeacon when it closes.
//   id     a random 16–32 hex id the browser made (localStorage): one explorer per browser, not per tab
//   where  what they are looking at: "c:<city id>", "p:<province abbr>" or "ca"; anything else becomes "ca". It is
//          never free text, so nobody can make other visitors' screens show words of their choosing
//   after  the sequence number of the last event the page has seen
// The answer: {n, me: {nm, cc}, people: [{nm, cc, where, since}], events: [{s, k, nm, cc, where, t}], seq}.
//   nm     the explorer's name as [adjective, animal] indices (the page has the words, in English and French)
//   cc     the country from Cloudflare (request.cf.country); "" when unknown or Tor
// Other explorers' ids are never sent back (an id is what lets a page speak for its explorer).
//
// Privacy: the IP address is used only in memory, hashed, to cap how many explorers one address can add (PER_IP);
// it is never stored, logged or returned. Names are made up from the id.

const TTL = 75_000; // an explorer not heard from for this long has left
const MOVE_GAP = 20_000; // at most one "is exploring …" event per explorer per this long
const MAX_PEOPLE = 5000;
const MAX_EVENTS = 80;
const PER_IP = 4;
const LIST = 24; // explorers returned in the list
const ADJ = 32, ANIMAL = 32; // sizes of the word lists in static/js/ext/explorers/names.js: keep them in step
const ID = /^[0-9a-f]{16,32}$/;
const WHERE = /^(?:c:[0-9A-Za-z_-]{1,16}|p:[A-Z]{2}|ca)$/;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== "/api/presence") return new Response("Not found", { status: 404 });
    if (req.method === "OPTIONS") return cors(new Response(null, { status: 204 }), req, env);
    if (req.method !== "POST") return cors(new Response("Method not allowed", { status: 405 }), req, env);
    const body = await req.text();
    if (body.length > 400) return cors(new Response("Too large", { status: 413 }), req, env);
    const stub = env.PRESENCE.get(env.PRESENCE.idFromName("canadahex"));
    const res = await stub.fetch("https://presence/", {
      method: "POST",
      body,
      headers: {
        "x-cc": req.cf?.country || req.headers.get("cf-ipcountry") || "",
        "x-ip": req.headers.get("cf-connecting-ip") || "",
      },
    });
    return cors(new Response(res.body, res), req, env);
  },
};

// Same origin in production (the Worker answers on canadahex.ca itself); ALLOWED_ORIGINS lets a local page
// (hugo server on localhost:1313) talk to `wrangler dev`.
function cors(res, req, env) {
  const origin = req.headers.get("origin");
  const allowed = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (origin && allowed.includes(origin)) {
    res.headers.set("access-control-allow-origin", origin);
    res.headers.set("access-control-allow-methods", "POST, OPTIONS");
    res.headers.set("vary", "origin");
  }
  res.headers.set("cache-control", "no-store");
  return res;
}

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

// FNV-1a over the id: the name is the same every visit from the same browser.
function nameOf(id) {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  h >>>= 0;
  return [h % ADJ, Math.floor(h / ADJ) % ANIMAL];
}

function country(v) {
  v = String(v || "").toUpperCase();
  return /^[A-Z]{2}$/.test(v) && v !== "XX" && v !== "T1" ? v : "";
}

export class Presence {
  constructor() {
    this.people = new Map(); // id → {nm, cc, where, since, seen, moved, ip}
    this.ips = new Map(); // hashed ip → Set of ids
    this.events = []; // {s, k, id, nm, cc, where, t}
    this.seq = 0;
    this.salt = crypto.randomUUID(); // per instance: the hashes mean nothing outside this memory
  }

  async fetch(req) {
    let msg;
    try {
      msg = JSON.parse(await req.text());
    } catch {
      return json({ error: "bad request" }, 400);
    }
    const id = String(msg?.id || "");
    if (!ID.test(id)) return json({ error: "bad id" }, 400);
    const now = Date.now();
    this.prune(now);

    if (msg.leave) {
      this.remove(id);
      return new Response(null, { status: 204 });
    }

    const where = WHERE.test(msg.where) ? msg.where : "ca";
    let p = this.people.get(id);
    if (!p) {
      const ip = await this.hashIp(req.headers.get("x-ip"));
      const ids = this.ips.get(ip) || new Set();
      if (ids.size < PER_IP && this.people.size < MAX_PEOPLE) {
        p = { nm: nameOf(id), cc: country(req.headers.get("x-cc")), where, since: now, seen: now, moved: now, ip };
        this.people.set(id, p);
        ids.add(id);
        this.ips.set(ip, ids);
        this.push({ k: "join", id, nm: p.nm, cc: p.cc, where, t: now });
      }
    } else {
      p.seen = now;
      if (where !== p.where) {
        p.where = where;
        if (now - p.moved >= MOVE_GAP) {
          p.moved = now;
          this.push({ k: "move", id, nm: p.nm, cc: p.cc, where, t: now });
        }
      }
    }

    const after = Number.isFinite(msg.after) ? msg.after : 0;
    const people = [...this.people.entries()]
      .filter(([pid]) => pid !== id)
      .sort((a, b) => b[1].seen - a[1].seen)
      .slice(0, LIST)
      .map(([, q]) => ({ nm: q.nm, cc: q.cc, where: q.where, since: q.since }));
    const events = this.events
      .filter((e) => e.s > after && e.id !== id)
      .map(({ s, k, nm, cc, where: w, t }) => ({ s, k, nm, cc, where: w, t }));
    return json({
      n: this.people.size || 1,
      me: p ? { nm: p.nm, cc: p.cc } : { nm: nameOf(id), cc: country(req.headers.get("x-cc")) },
      people,
      events,
      seq: this.seq,
      now,
    });
  }

  push(e) {
    e.s = ++this.seq;
    this.events.push(e);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
  }

  remove(id) {
    const p = this.people.get(id);
    if (!p) return;
    this.people.delete(id);
    const ids = this.ips.get(p.ip);
    if (ids) {
      ids.delete(id);
      if (!ids.size) this.ips.delete(p.ip);
    }
  }

  prune(now) {
    for (const [id, p] of this.people) if (now - p.seen > TTL) this.remove(id);
  }

  async hashIp(ip) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(this.salt + (ip || "")));
    return [...new Uint8Array(buf, 0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
}
