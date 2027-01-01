// Runs the planner's own rules (engine.html, the page the app itself uses) without a browser.
//
// It is a separate process on purpose: it gets none of the server's settings or secrets, its clock is set to
// New Zealand, and it can be stopped if it hangs. The page is drawn onto a stand-in that swallows everything;
// only its sums are wanted, through the same window.ENGINE doorway the app uses.
//
// Messages in:  { id, page } once, then { id, state, done, draft }   Messages out: { id, ok, ... }
import vm from 'node:vm';

function blank() { // an object that accepts anything a page might do to an element, and is never "there" when tested as a list
  const own = new Map(), fn = function () {};
  const p = new Proxy(fn, {
    get(_, k) {
      if (own.has(k)) return own.get(k);
      if (k === Symbol.toPrimitive) return () => '';
      if (k === Symbol.iterator) return function* () {};
      if (k === 'length' || k === 'scrollTop' || k === 'scrollHeight' || k === 'clientHeight' || k === 'offsetTop') return 0;
      if (k === 'then' || k === 'parentElement' || k === 'parentNode' || k === 'firstChild' || k === 'nextSibling' || k === 'closest') return k === 'closest' ? () => null : undefined;
      if (k === 'value' || k === 'textContent' || k === 'innerHTML') return '';
      if (k === 'forEach') return () => {};
      if (k === 'map' || k === 'filter') return () => [];
      const v = blank(); own.set(k, v); return v;
    },
    set(_, k, v) { own.set(k, v); return true; },
    has: () => true, deleteProperty: (_, k) => { own.delete(k); return true; },
    apply: () => blank(), construct: () => blank()
  });
  return p;
}

let ENG = null;
const roads = { on: process.env.ROADS !== 'off', busy: 0 };
function start(page) {
  const store = new Map();
  const g = {
    console: { log() {}, warn() {}, error() {}, info() {} }, Intl, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, URL, URLSearchParams, AbortController,
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: k => { store.delete(k); } },
    document: blank(), location: { origin: 'https://engine.invalid', href: 'https://engine.invalid/', hash: '', search: '', pathname: '/', protocol: 'https:' },
    navigator: { onLine: true, userAgent: '' }, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    scrollTo() {}, requestAnimationFrame: () => 0, getComputedStyle: () => ({}), alert() {}, confirm: () => false, innerWidth: 400, innerHeight: 800,
    // Only the road-routing service, and only if allowed. The page guards this as well.
    fetch: async (u, o) => {
      if (!roads.on || !/^https:\/\/router\.project-osrm\.org\//.test(String(u))) throw new TypeError('off');
      roads.busy++; try { const r = await fetch(u, { signal: AbortSignal.timeout(5000) }), t = await r.text(); return { ok: r.ok, status: r.status, json: async () => JSON.parse(t) }; } finally { roads.busy--; }
    }
  };
  g.window = g; g.self = g; g.parent = g; g.globalThis = g;
  const ctx = vm.createContext(g, { codeGeneration: { strings: false, wasm: false } });
  const re = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g; let m;
  while ((m = re.exec(page))) if (!/^<script[^>]+src=/.test(m[0])) vm.runInContext(m[1], ctx, { timeout: 10000 });
  ENG = g.ENGINE;
  if (!ENG) throw new Error('no doorway');
}
const settle = async ms => { const until = Date.now() + ms; await new Promise(r => setTimeout(r, 30)); while (roads.busy && Date.now() < until) await new Promise(r => setTimeout(r, 50)); };

// Move one day (or a whole multi-day walk) so that it starts on another date, by the planner's own Move days rules.
function move(from, to) {
  const d = ENG.draft; d.start();
  try {
    const unit = () => d.units().find(u => u.days.includes(from));
    let u = unit(); if (!u) return { why: 'That day cannot be moved.' };
    if (u.past) return { why: 'That day is already past, so it stays where it is.' };
    if (u.pinned) return { why: 'That day has something booked on it, so it is locked to its date.' };
    const dir = to > from ? 1 : -1, len = u.len; to -= from - u.start; // the day asked about lands on the date; the rest of its walk goes with it
    for (let k = 0; k < 130 && u.start !== to; k++) {
      const was = u.start; d.move(was, dir); u = unit();
      if (u.start === was || (u.start - to) * dir > 0) return { why: 'It cannot start on that date: a booked day, a past day or a multi-day walk is in the way.' };
    }
    if (u.start !== to) return { why: 'It cannot start on that date.' };
    return { order: d.order(), camps: d.result().selectedCamp, len };
  } finally { d.end(); }
}

process.on('message', async m => {
  try {
    if (m.page) { start(m.page); return process.send({ id: m.id, ok: true }); }
    ENG.load(m.state);
    if (m.done) ENG.setDone(m.done.i, m.done.names);
    if (m.move) return process.send({ id: m.id, ok: true, move: move(m.move[0], m.move[1]) });
    if (m.wait) await settle(m.wait);
    process.send({ id: m.id, ok: true, days: ENG.days(), places: m.places ? ENG.places() : undefined, zones: m.places ? ENG.zones() : undefined, overview: m.overview ? ENG.overview() : undefined });
  } catch (e) { process.send({ id: m.id, ok: false, error: String(e && e.message || e) }); }
});
