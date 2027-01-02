// Trip companion. Starts from the copy of the trip in data.js and never talks to the old planner.
// Changes are kept on this phone and shared with the other phone through the private sync server.
(function () {
  'use strict';
  function main() {
  const TRIP = window.TRIP, COAST = window.COAST;
  const N = TRIP.days.length;
  const view = document.getElementById('view');

  // ── Saved on this phone ──────────────────────────────
  const OWN = TRIP.id || ''; // set for a trip started or joined in the app; empty for the trip built into this copy
  const KEY = OWN ? 'tripnext-t-' + OWN : 'tripnext-v1', STATE = (OWN ? '/t/' + OWN : '') + '/state';
  let store = { done: {}, order: null, notes: {}, tracks: {}, photos: {}, garmin: { byDate: {}, last: 0 } };
  let canSave = true;
  try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s) store = Object.assign(store, s); } catch (e) { canSave = false; }
  if (!store.garmin || !store.garmin.byDate) store.garmin = { byDate: {}, last: 0 };
  // Things made before syncing existed get ids, so each can be sent on its own
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  if (!store.dev) store.dev = newId();
  if (!store.plan) store.plan = {};
  if (TRIP.me && (!store.who || store.who[store.dev] !== TRIP.me)) { store.who = store.who || {}; store.who[store.dev] = TRIP.me; store.meta = store.meta || {}; store.meta['who|' + store.dev] = { t: Date.now(), d: 1 }; }
  if (!store.ed) store.ed = { sched: {}, camp: {}, eve: {}, custom: {}, unote: {}, booked: {} };
  const ED = ['sched', 'camp', 'eve', 'custom', 'unote', 'booked'];
  if (!store.meta) store.meta = {};
  if (!store.seq) store.seq = 0;
  Object.keys(store.photos).forEach(d => { store.photos[d] = store.photos[d].map(x => typeof x === 'string' ? { id: newId(), src: x } : x); });
  // Photos themselves live in the browser's larger store (IndexedDB), not beside the ticks and notes,
  // so a full camera roll can never stop the rest from saving. PH holds them in memory by id.
  const PH = {};
  let phDb = null;
  const phOpen = new Promise(res => {
    try {
      const rq = indexedDB.open('tripnext', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('photos');
      rq.onsuccess = () => { phDb = rq.result; res(); }; rq.onerror = () => res(); rq.onblocked = () => res();
    } catch (e) { res(); }
  });
  const phTx = (mode, fn) => new Promise((res, rej) => {
    if (!phDb) return rej(new Error('no store'));
    try { const tx = phDb.transaction('photos', mode); fn(tx.objectStore('photos')); tx.oncomplete = () => res(); tx.onerror = tx.onabort = () => rej(tx.error); } catch (e) { rej(e); }
  });
  function phPut(x, src) { // x is the photo's entry in store.photos; if the larger store refuses, it stays where it was
    PH[x.id] = src;
    return phTx('readwrite', os => os.put(src, x.id)).then(() => { if (x.src) { delete x.src; } return true; }, () => { x.src = src; return false; });
  }
  const phDel = id => { delete PH[id]; phTx('readwrite', os => os.delete(id)).catch(() => {}); };
  const phSrc = x => PH[x.id] || x.src || '';
  const phReady = phOpen.then(() => new Promise(res => {
    if (!phDb) return res();
    try {
      const tx = phDb.transaction('photos'), os = tx.objectStore('photos'), ks = os.getAllKeys(), vs = os.getAll();
      tx.oncomplete = () => { ks.result.forEach((k, i) => { PH[k] = vs.result[i]; }); res(); }; tx.onerror = tx.onabort = () => res();
    } catch (e) { res(); }
  })).then(() => { // photos saved by earlier versions move across once
    const old = []; Object.keys(store.photos).forEach(d => store.photos[d].forEach(x => { if (x.src) old.push(x); }));
    return Promise.all(old.map(x => phPut(x, x.src))).then(() => { if (old.length) save(); });
  }).then(() => { try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) {} if (ready && tab === 'journal') render(true); });
  Object.keys(store.tracks).forEach(d => store.tracks[d].forEach(t => { if (!t.id) t.id = newId(); }));
  if (!store.metaSeeded) { // first run with syncing: everything already on this phone is waiting to be sent
    const t0 = Date.now(), mark = k => { store.meta[k] = { t: t0, d: 1 }; };
    Object.keys(store.done).forEach(d => Object.keys(store.done[d]).forEach(n => mark('done|' + d + '|' + n)));
    Object.keys(store.notes).forEach(d => mark('note|' + d));
    if (store.order) mark('order');
    Object.keys(store.tracks).forEach(d => store.tracks[d].forEach(t => mark('track|' + d + '|' + t.id)));
    Object.keys(store.photos).forEach(d => store.photos[d].forEach(x => mark('photo|' + d + '|' + x.id)));
    store.metaSeeded = true;
  }

  // ── Changes, one entry each, so two phones can be merged ──
  // Keys: done|date|stop, note|date, order, track|date|id, photo|date|id, and the plan itself in the
  // planner's own shape: sched|day, camp|day, eve|day (by the day's place in the copied plan), custom|id, unote|id, booked|id
  function valueOf(k) {
    const [kind, d, ...rest] = k.split('|'), id = rest.join('|');
    if (kind === 'done') return (store.done[d] && store.done[d][id]) ? true : null;
    if (kind === 'note') return store.notes[d] || null;
    if (kind === 'who') return (store.who && store.who[d]) || null;
    if (kind === 'order') return k === ORDER_KEY ? (store.order || null) : null;
    if (kind === 'full') return store.fullTxt ? JSON.parse(store.fullTxt) : null;
    if (ED.includes(kind)) { const v = store.ed[kind][rest.length ? d + '|' + id : d]; return v === undefined ? null : { v }; }
    if (kind === 'track') return (store.tracks[d] || []).find(t => t.id === id) || null;
    if (kind === 'photo') { const x = (store.photos[d] || []).find(t => t.id === id); return x ? (phSrc(x) || undefined) : null; } // undefined: the picture is not on this phone, so say nothing about it
    return null;
  }
  function applyValue(k, v) {
    const [kind, d, ...rest] = k.split('|'), id = rest.join('|');
    if (kind === 'done') { const m = store.done[d] = store.done[d] || {}; if (v) m[id] = true; else delete m[id]; }
    else if (kind === 'note') { if (v) store.notes[d] = v; else delete store.notes[d]; }
    else if (kind === 'who') { store.who = store.who || {}; if (v) store.who[d] = String(v).slice(0, 40); else delete store.who[d]; }
    else if (kind === 'base') { /* the trip's settings, read when the trip is opened */ }
    else if (kind === 'order') { if (k === ORDER_KEY) { store.order = Array.isArray(v) && v.length === N ? v : null; planChanged(); } }
    else if (ED.indexOf(kind) < 3 && oldGen(d) && oldGen(d)[0] !== GEN) { if (carry(kind, d, v && 'v' in v ? v.v : undefined, (applyValue.t || 0), TRIP.copiedSeq != null && applyValue.seq > TRIP.copiedSeq)) planChanged(); } // a day edit made on the copy before
    else if (ED.includes(kind)) { const key = rest.length ? d + '|' + id : d; if (v && 'v' in v) store.ed[kind][key] = v.v; else delete store.ed[kind][key]; planChanged(); }
    else if (kind === 'full') { if (v) store.fullTxt = JSON.stringify(v); }
    else if (kind === 'plan') { if (v && Array.isArray(v.acts) && store.ed.sched[d] === undefined) { store.ed.sched[d] = v.acts; planChanged(); } } // from app version 7 and 8
    else if (kind === 'track') { const a = (store.tracks[d] = (store.tracks[d] || []).filter(t => t.id !== id)); if (v) a.push(v); }
    else if (kind === 'photo') { const a = (store.photos[d] = (store.photos[d] || []).filter(t => t.id !== id)); if (v) { const x = { id }; a.push(x); phPut(x, v).then(ok => { if (!ok) save(); }); } else phDel(id); }
  }
  // A day's stops changed on two phones at once are merged the way the planner merges them: each phone's
  // additions and removals both count. sbase keeps what the list was before this phone's unsent change.
  if (!store.sbase) store.sbase = {};
  const srcOf = key => +String(key).split('.').pop();
  const schedOf = key => store.ed.sched[key] !== undefined && store.ed.sched[key] !== null ? store.ed.sched[key] : ((TRIP.state && TRIP.state.scheduled['day-' + srcOf(key)]) || []);
  function keepBase(key) { const m = store.meta['sched|' + key]; if (!m || !m.d || !store.sbase[key]) store.sbase[key] = schedOf(key).slice(); }
  function mergeDay(b, m, t) { const kept = t.filter(id => m.includes(id) || !b.includes(id)); return kept.concat(m.filter(id => !b.includes(id) && !t.includes(id))); }
  function take(e) { // one entry from the server; true if it changed anything here
    const m = store.meta[e.k];
    if (m && m.d && e.by !== store.dev && e.k.startsWith('sched|') && store.sbase[e.k.slice(6)]) {
      const key = e.k.slice(6), mine = schedOf(key), base = store.sbase[key];
      delete store.ed.sched[key]; const theirs = e.v && Array.isArray(e.v.v) ? e.v.v : schedOf(key);
      const both = mergeDay(base, mine, theirs);
      store.ed.sched[key] = both; store.sbase[key] = theirs.slice();
      store.meta[e.k] = { t: Math.max(Date.now(), e.t + 1), d: JSON.stringify(both) === JSON.stringify(theirs) ? 0 : 1 };
      planChanged(); return true;
    }
    // A day edit under the copy before's keys that the server counted after the copy was read is not in the fresh copy.
    // It goes to carry() whatever this phone remembers of it, its own entries included, so every phone runs one rule.
    const kd = e.k.split('|'), og = kd.length === 2 && ED.indexOf(kd[0]) > -1 && ED.indexOf(kd[0]) < 3 ? oldGen(kd[1]) : null;
    if (og && og[0] === GEN - 1 && TRIP.copiedSeq != null && e.seq > TRIP.copiedSeq && !(m && m.d)) {
      applyValue.t = e.t; applyValue.seq = e.seq; applyValue(e.k, e.v); store.meta[e.k] = { t: Math.max(e.t, m ? m.t : 0), d: 0 }; return true; }
    if (!m || e.t > m.t) { applyValue.t = e.t; applyValue.seq = e.seq || 0; applyValue(e.k, e.v); store.meta[e.k] = { t: e.t, d: 0 }; return true; }
    return false;
  }
  let syncTimer = null;
  function touch(k) {
    store.meta[k] = { t: Date.now(), d: 1 };
    clearTimeout(syncTimer); syncTimer = setTimeout(() => syncState(), 1500);
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(store)); canSave = true; return true; } catch (e) { canSave = false; return false; }
  }

  // ── Small helpers ────────────────────────────────────
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function dparts(iso) { const [y, m, d] = iso.split('-').map(Number); return { y, m, d, dow: new Date(Date.UTC(y, m - 1, d)).getUTCDay() }; }
  function dlabel(iso) { const p = dparts(iso); return DOW[p.dow] + ' ' + p.d + ' ' + MON[p.m - 1]; }
  function hm(h) { const m = Math.round(h * 60); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + String(m % 60).padStart(2, '0') : ''); }
  function km(n) { return (Math.round(n * 10) / 10) + ' km'; }
  function hav(a, b) {
    const R = 6371, r = Math.PI / 180, dla = (b[0] - a[0]) * r, dlo = (b[1] - a[1]) * r;
    const x = Math.sin(dla / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dlo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  function nzToday() {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    } catch (e) { return new Date().toISOString().slice(0, 10); }
  }
  let todayIso, todayIdx, inTrip;
  function setToday() {
    todayIso = nzToday(); todayIdx = TRIP.days.findIndex(d => d.date === todayIso); inTrip = todayIdx >= 0;
    if (!inTrip) todayIdx = todayIso < TRIP.days[0].date ? 0 : N - 1;
  }
  setToday();
  function rollToday() { // past midnight with the app left open: move on to the new day
    if (nzToday() === todayIso) return;
    const was = todayIdx; setToday();
    if (shown === was && !editing) shown = todayIdx; // an edit in progress stays on its day
    if (ENG) planChanged(); else if (ready && !typingNow() && !draft) render(true);
  }
  setInterval(rollToday, 30000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') rollToday(); });

  // ── The plan, with any moved days applied ────────────
  // order[slot] = which original day's contents sit on that date.
  let draft = null, nightWas = {};
  const lockedOrder = () => store.order || TRIP.days.map((_, i) => i);
  function order() { return draft || lockedOrder(); }
  function readDraft() { // the draft lives in the planner's rules; this is its order in this app's terms
    if (!ENG || !ENG.draft.on()) { draft = null; return; }
    const eo = ENG.draft.order(), cur = lockedOrder();
    draft = cur.map((v, p) => (p < eo.length ? cur[eo[p]] : v));
  }
  function endDraft() { if (ENG) try { ENG.draft.end(); } catch (e) {} draft = null; }
  const isOption = a => /^OR /.test(a.name);
  // ── The planner's own rules ──────────────────────────
  // engine.html is the planner's page, cut off from its shared database. It works out drive times,
  // warnings, campsite choices and day sizes exactly as the planner does. Until it has loaded (or if
  // it can't), the app shows the copied plan as it was, and editing stays off.
  const BASE = TRIP.state || null;
  // The copied plan has a generation number. Day edits and the day order belong to the generation they
  // were made on, so a fresh copy of the plan (which already holds them) never has old edits applied twice.
  const GEN = TRIP.gen > 1 ? TRIP.gen : 1, dk = i => (GEN > 1 ? GEN + '.' : '') + i, ORDER_KEY = GEN > 1 ? 'order|' + GEN : 'order';
  // A fresh copy already holds every edit the server had when it was made. Edits made after that moment on the
  // copy before (a phone that was out of signal, or one that kept the old version open) are not in it, so they
  // are carried onto the fresh copy instead of being dropped.
  const COPIED = Date.parse(TRIP.copied || '') || 0, oldGen = k => { const m = /^(\d+)\.(\d+)$/.exec(k); return m ? [+m[1], +m[2]] : /^\d+$/.test(k) ? [1, +k] : null; };
  // A day edit from the copy before is taken on when it cannot be in the fresh copy: made after the copy, never sent
  // from this phone (late), or reached the server after the copy was read (by the server's own count, not a phone's clock).
  function carry(kind, oldKey, v, t, late) { // true if it was taken on
    const g = oldGen(oldKey); if (!g || g[0] !== GEN - 1 || !(late || t > COPIED)) return false;
    t = Math.max(t || 0, COPIED + 1);
    const po = store.prevOrder, i = po ? po.indexOf(g[1]) : g[1]; if (i < 0 || i >= N) return false;
    const key = dk(i), m = store.meta[kind + '|' + key]; if (m && m.t >= t) return false;
    if (v === undefined) delete store.ed[kind][key];
    else if (kind === 'sched' && Array.isArray(v)) { const baseNow = (TRIP.state.scheduled['day-' + i] || []), was = store.sbase && store.sbase[oldKey]; store.ed.sched[key] = was ? mergeDay(was, v, baseNow) : v; }
    else store.ed[kind][key] = v;
    store.meta[kind + '|' + key] = { t, d: 1 };
    return true;
  }
  if ((store.gen || 1) !== GEN) {
    const om = store.meta[(store.gen || 1) > 1 ? 'order|' + store.gen : 'order'], lateOrder = store.order && om && om.t > COPIED;
    store.prevOrder = store.order && !lateOrder ? store.order : null; // the order the fresh copy's days are already in
    if (store.gen === GEN - 1 || (!store.gen && GEN === 2)) ['sched', 'camp', 'eve'].forEach(kind => Object.keys(store.ed[kind]).forEach(k => { const m = store.meta[kind + '|' + k]; if (m) carry(kind, k, store.ed[kind][k], m.t, !!m.d); }));
    if (lateOrder) store.meta[ORDER_KEY] = { t: om.t, d: 1 }; else store.order = null;
    store.gen = GEN;
  }
  if (TRIP.copiedSeq != null && store.reseq !== GEN) { // once per copy: pull again everything the server took after the copy was read, and write the whole plan afresh
    store.seq = Math.min(store.seq || 0, TRIP.copiedSeq); store.reseq = GEN; store.fullTxt = '';
  }
  if (GEN === 1) Object.keys(store.plan).forEach(d => { // a day edited in app version 7 or 8
    const e = store.plan[d]; if (e && Array.isArray(e.acts) && store.ed.sched[d] === undefined) { store.ed.sched[d] = e.acts; store.meta['sched|' + d] = { t: Date.now(), d: 1 }; }
    delete store.plan[d];
  });
  let ENG = null, DER = null, ACT = {}, ZONES = { order: [], isl: {} };
  TRIP.days.forEach(d => d.acts.forEach(a => { ACT[a.id] = a; }));
  const clone = o => JSON.parse(JSON.stringify(o));
  // Walking and riding are kept apart, so a distance always sits beside its own climb. An activity tagged
  // bike counts as riding, even when it is also tagged as a walk: that is how the planner counts "on foot".
  function splitEffort(d) {
    const rides = (d.acts || []).filter(a => (a.types || []).includes('bike'));
    d.rideKm = Math.round(rides.reduce((t, a) => t + (a.dist || 0), 0) * 10) / 10; d.rideGain = rides.reduce((t, a) => t + (a.gain || 0), 0);
    const onFoot = a => { const t = a.types || []; return !t.includes('bike') && !t.includes('paddle') && (a.dist > 0 || t.includes('hike') || t.includes('run') || t.includes('climb')); };
    const foot = (d.acts || []).filter(a => !/^OR /.test(a.name || '')).filter(onFoot);
    d.km = Math.round(foot.reduce((t, a) => t + (a.dist || 0), 0) * 10) / 10;
    d.footGain = foot.reduce((t, a) => t + (a.gain || 0), 0);
    d.footHrs = foot.reduce((t, a) => t + (a.hrs || 0), 0);
    d.rideHrs = rides.reduce((t, a) => t + (a.hrs || 0), 0);
    d.otherHrs = Math.max(0, (d.total || 0) - (d.drive || 0) - d.footHrs - d.rideHrs - (d.paddle || 0));
    return d;
  }
  // ── How long the walks take: DOC, Naismith, or predicted from the recorded ones ──
  // times.js does the sums. The chosen time replaces the planner's hours for each walk, and the day's total,
  // its size and the warnings about long days are worked out again from it with the planner's own limits.
  const W = window.WALK, TMODES = [['doc', 'DOC'], ['nai', 'Naismith'], ['pred', 'Predicted']];
  let pace = null, paceFrom = '';
  const recOn = date => store.garmin.byDate[date] || [];
  const paceDays = () => (DER || []).filter(d => d.date <= todayIso).map(d => ({ acts: d.acts, rec: recOn(d.date) }));
  const tmode = () => { const m = store.tmode || 'pred'; return m === 'pred' && !pace ? 'nai' : m; };
  function setTime(a) { // a.t holds the three times; a.hrs becomes the chosen one
    if (a.planHrs == null) a.planHrs = a.hrs;
    a.t = W.isWalk(a) ? W.times(a, pace) : null;
    if (!a.t) return;
    const m = tmode();
    a.hrs = m === 'pred' ? a.t.pred.v : m === 'doc' && a.t.doc ? a.t.doc.mid : a.t.nai;
  }
  const LIMITS = [{ hrs: 10, gain: 800, km: 20, paddle: 4 }, { hrs: 13, gain: 1400, km: 30, paddle: 7 }]; // as DAY_LIMITS in the planner
  function applyTimes() {
    pace = W.learn(paceDays()); paceFrom = '';
    if (!OWN) { try { if (pace) localStorage.setItem('tripnext-pace', JSON.stringify(pace)); } catch (e) {} }
    else if (!pace) { // a shared trip has no recorded walks of its own: use the pace learnt on this phone's own trip
      try { pace = JSON.parse(localStorage.getItem('tripnext-pace') || 'null'); } catch (e) { pace = null; }
      if (!pace || !(pace.k > 0)) { try { const by = (JSON.parse(localStorage.getItem('tripnext-v1') || '{}').garmin || {}).byDate || {}; pace = W.learn(Object.keys(by).map(k => ({ acts: [], rec: by[k] }))); } catch (e) { pace = null; } }
      if (pace) paceFrom = 'your own trip';
    }
    DER.forEach(d => {
      const was = d.acts.reduce((t, a) => t + (a.hrs || 0), 0); d.acts.forEach(setTime);
      if (!d.acts.some(a => a.t)) return;
      const rest = d.total - was;
      d.total = Math.max(0, rest + d.acts.reduce((t, a) => t + (a.hrs || 0), 0));
      // the longest this day gets under any of the three, so the load chart can keep one scale for all of them
      d.most = Math.max(0, rest + d.acts.reduce((t, a) => t + (a.t ? Math.max(a.t.nai, a.t.doc ? a.t.doc.mid : 0, a.t.pred ? a.t.pred.v : 0) : a.hrs || 0), 0));
      const over = l => d.total > l.hrs || d.gain > l.gain || d.km > l.km || d.paddle > l.paddle;
      d.level = over(LIMITS[1]) ? 2 : over(LIMITS[0]) ? 1 : 0;
      d.warns = d.warns.filter(w => !/^(Day very overloaded|Long day|Very big day):/.test(w.msg));
      if (d.total > 13) d.warns.push({ type: 'warn', msg: `Day very overloaded: ~${d.total.toFixed(1)}h total (drive + activity)` });
      else if (d.total > 10) d.warns.push({ type: 'warn', msg: `Long day: ~${d.total.toFixed(1)}h total committed` });
      if (d.total <= 13 && d.level === 2) d.warns.push({ type: 'info', msg: 'Very big day: ' + [d.km > 30 ? d.km + ' km on foot' : '', d.gain > 1400 ? d.gain.toLocaleString('en-NZ') + ' m of climb' : '', d.paddle > 7 ? d.paddle + ' h of paddling' : ''].filter(Boolean).join(' and ') });
    });
    DER.forEach((d, i) => { // big days in a row, counted again because a day's size may have changed
      const at = d.warns.findIndex(w => /hard days? in a row/.test(w.msg)); if (at >= 0) d.warns.splice(at, 1);
      if (!d.acts.length) return;
      const run = [i - 2, i - 1, i].filter(k => k >= 0 && DER[k].level > 0).length;
      if (run >= 3) d.warns.push({ type: 'warn', msg: '3+ hard days in a row' }); else if (run === 2 && d.level > 0) d.warns.push({ type: 'info', msg: '2nd hard day in a row' });
    });
  }
  const nb = s => s.replace(/ /g, '\u00a0'), span = p => nb(hm(p.lo)) + ' to ' + nb(hm(p.hi)); // a time never breaks across two lines
  const docTxt = x => (x.lo === x.hi ? hm(x.lo) : hm(x.lo) + ' to ' + hm(x.hi));
  function timeTxt(a) { // a stop's hours as one piece of text, saying which time it is
    if (!a.hrs) return '';
    if (!a.t) return hm(a.hrs);
    const m = tmode();
    if (m === 'pred') return hm(a.hrs) + ' predicted (' + span(a.t.pred) + ')' + (a.t.pred.beyond.length ? ' ⚠' : '');
    if (m === 'doc' && a.t.doc) return docTxt(a.t.doc) + ' by ' + a.t.doc.by;
    return hm(a.hrs) + ' by Naismith' + (m === 'doc' ? ' (no DOC time)' : '');
  }
  function timesSwitch() {
    if (!DER) return '';
    const m = tmode();
    const walks = [], seen = {}; DER.forEach(d => d.acts.forEach(a => { if (a.t && !seen[a.id]) { seen[a.id] = 1; walks.push(a); } }));
    const noDoc = walks.filter(a => !a.t.doc).length;
    const why = m === 'pred' ? `From ${pace.n} recorded walks${paceFrom ? ' on ' + paceFrom : ''}: ${pace.k.toFixed(2)} times Naismith${pace.docK ? `, and ${Math.round(pace.docK * 100)}% of DOC's time on ${pace.docN} of them` : ''}. Includes stops.`
      : m === 'doc' ? 'DOC’s published times, the middle where it gives a range. ' + (noDoc ? `DOC has no time that fits ${noDoc} of the ${walks.length} walks in this trip as planned: those use Naismith and say so.` : 'Every walk in this trip has one.')
      : 'Naismith’s rule: 5 km an hour, plus an hour for every 600 m of climb. No stops.';
    const no = !pace ? (OWN ? ' Predicted needs at least 3 recorded walks from your own trip on this phone.' : ' Predicted needs at least 3 recorded walks on this phone: sync Garmin in the Journal.') : '';
    return `<div><div class="row wrap" style="gap:6px" role="group" aria-label="Walking times"><span class="small">Walking times</span>${TMODES.map(o => `<button class="chip" data-tmode="${o[0]}" aria-pressed="${m === o[0]}" ${o[0] === 'pred' && !pace ? 'disabled' : ''}>${o[1]}</button>`).join('')}</div>
      <p class="small" style="margin-top:4px">${esc(why + no)}</p></div>`;
  }
  const startAt = {}, tOpen = {};
  function clock(start, h) { const [a, b] = start.split(':').map(Number), m = a * 60 + b + Math.round(h * 60), q = m % 1440, hh = Math.floor(q / 60); return (hh % 12 || 12) + ':' + String(q % 60).padStart(2, '0') + (hh < 12 ? '\u00a0AM' : '\u00a0PM') + (m >= 1440 ? ' next day' : ''); }
  function timesRows(a) {
    const s = startAt[a.id] || '08:00', t = a.t, m = tmode(), rows = [];
    rows.push(['pred', 'Predicted', t.pred ? hm(t.pred.v) + `<br><span class="small">${span(t.pred)}</span>` : 'Needs 3 recorded walks', t.pred ? clock(s, t.pred.v) + `<br><span class="small">${clock(s, t.pred.lo)} to ${clock(s, t.pred.hi)}</span>` : '']);
    rows.push(['nai', 'Naismith<br><span class="small">no stops</span>', hm(t.nai), clock(s, t.nai)]);
    rows.push(['doc', esc(t.doc ? t.doc.by : 'DOC') + (t.doc && t.doc.sum ? '<br><span class="small">added up from its sections</span>' : ''), t.doc ? docTxt(t.doc) : 'No time found', t.doc ? (t.doc.lo === t.doc.hi ? clock(s, t.doc.hi) : clock(s, t.doc.lo) + ' to ' + clock(s, t.doc.hi)) : '']);
    return rows.map(r => `<tr${r[0] === m ? ' class="on"' : ''}><th scope="row">${r[1]}</th><td>${r[2]}</td><td>${r[3]}</td></tr>`).join('');
  }
  function timesHtml(a) {
    if (!a.t || !DER) return '';
    const p = a.t.pred, notes = [];
    if (p && p.move) notes.push(`Predicted is about ${hm(p.move)} walking and ${hm(p.v - p.move)} of stops.`);
    if (p && p.beyond.length) notes.push(`⚠ ${({ longer: 'Longer', steeper: 'Steeper', 'more climbing': 'More climbing' })[p.beyond[0]]}${p.beyond.length > 1 ? ', with ' + (p.beyond.slice(1).join(' and ').replace('steeper', 'steeper climbing')) + ',' : ''} than any walk you have recorded, so this is less certain.`);
    if (p && !p.usesDoc) notes.push('No DOC time to check it against, so it comes from your pace alone.');
    return `<details class="tw" data-tw="${esc(a.id)}" ${tOpen[a.id] ? 'open' : ''}><summary>Compare times and finish</summary>
      <label class="small row" style="margin:6px 0">Set off at <input type="time" data-tstart="${esc(a.id)}" value="${startAt[a.id] || '08:00'}"></label>
      <table class="times"><thead><tr><th scope="col">Time from</th><th scope="col">Takes</th><th scope="col">Finish</th></tr></thead><tbody>${timesRows(a)}</tbody></table>
      ${notes.map(n => `<p class="small">${esc(n)}</p>`).join('')}</details>`;
  }
  function tookHtml(w, d) { // a recorded walk beside what was forecast, worked out without that walk
    if (!DER) return '';
    const m = W.match(d.acts, recOn(d.date)), id = Object.keys(m).find(k => m[k].id === w.id); if (!id) return '';
    const a = d.acts.find(x => x.id === id), t = W.times(a, W.learn(paceDays(), w.id));
    const bits = [t.pred ? `predicted ${hm(t.pred.v)} (${span(t.pred)})` : '', `Naismith ${hm(t.nai)}`, t.doc ? `${t.doc.by} ${docTxt(t.doc)}` : ''].filter(Boolean);
    return `<div class="small" style="margin-top:6px">Took <b>${hm(w.secs / 3600)}</b> against ${esc(bits.join(', '))}.${t.pred ? ' The prediction leaves this walk out.' : ''}</div>`;
  }
  // One row per way of moving, each with its own distance, climb and time, so nothing is added across them.
  // A mode with nothing in it is left out. Used for a single day and for a stretch of days alike.
  function modesHtml(ds, opt) {
    opt = opt || {};
    const sum = k => ds.reduce((t, d) => t + (d[k] || 0), 0), n = v => Math.round(v).toLocaleString('en-NZ');
    const rows = [
      ['🥾', 'Walking', [sum('km') ? km(sum('km')) : '', sum('footGain') ? '⛰ ' + n(sum('footGain')) + ' m' : '', sum('footHrs') ? hm(sum('footHrs')) : ''], sum('km') || sum('footGain') || sum('footHrs')],
      ['🚲', 'Riding', [sum('rideKm') ? km(sum('rideKm')) : '', sum('rideGain') ? '⛰ ' + n(sum('rideGain')) + ' m' : '', sum('rideHrs') ? hm(sum('rideHrs')) : ''], sum('rideKm') || sum('rideGain') || sum('rideHrs')],
      ['🛶', 'Paddling', [hm(sum('paddle'))], sum('paddle')],
      ['📍', 'Other stops', [hm(sum('otherHrs'))], sum('otherHrs') >= 0.25],
      ['🚐', sum('ferry') ? 'Driving and ferry' : 'Driving', [hm(sum('drive')) + (opt.est ? ', estimate' : '')], sum('drive') >= 5 / 60]
    ].filter(r => r[3]);
    return `<div class="modes" style="display:grid;grid-template-columns:1.6em auto 1fr;gap:6px 8px;align-items:baseline;margin:8px 0">
      <span aria-hidden="true">⏱</span><b>In all</b><b style="text-align:right">${hm(sum('total'))}</b>` +
      rows.map(r => `<span aria-hidden="true">${r[0]}</span><span>${r[1]}</span><span style="text-align:right;font-variant-numeric:tabular-nums">${r[2].filter(Boolean).map(nb).join(' · ')}</span>`).join('') + `</div>`;
  }
  // The same figures on one line, for lists: a piece per mode, led by its icon, nothing that is zero, no drive under 5 minutes.
  const modeBits = d => [
    d.km || d.footGain ? '🥾 ' + [d.km ? km(d.km) : '', d.footGain ? '⛰ ' + Math.round(d.footGain).toLocaleString('en-NZ') + ' m' : ''].filter(Boolean).join(' · ') : '',
    d.rideKm || d.rideGain ? '🚲 ' + [d.rideKm ? km(d.rideKm) : '', d.rideGain ? '⛰ ' + Math.round(d.rideGain).toLocaleString('en-NZ') + ' m' : ''].filter(Boolean).join(' · ') : '',
    d.paddle ? '🛶 ' + hm(d.paddle) : '', d.drive >= 5 / 60 ? '🚐 ' + hm(d.drive) : ''].filter(Boolean);
  const rideText = d => (d.rideKm || d.rideGain ? `${km(d.rideKm)} riding, ${Math.round(d.rideGain)} m climb` : '');
  function buildState() { // the copied plan, plus every change made here, with the days in their current order
    const st = clone(BASE), e = store.ed, o = lockedOrder();
    Object.keys(e.custom).forEach(id => { st.customActivities = st.customActivities.filter(a => a.id !== id); if (e.custom[id]) st.customActivities.push(e.custom[id]); });
    Object.keys(e.unote).forEach(id => { if (e.unote[id]) st.userNotes[id] = e.unote[id]; else delete st.userNotes[id]; });
    Object.keys(e.booked).forEach(id => { if (e.booked[id]) st.booked[id] = true; else delete st.booked[id]; });
    const pick = (map, over, i) => (over[dk(i)] !== undefined ? over[dk(i)] : map['day-' + i]);
    const out = { scheduled: {}, driveEve: {}, selectedCamp: {} };
    for (let s = 0; s < N; s++) {
      const i = o[s], sc = pick(st.scheduled, e.sched, i), ev = pick(st.driveEve, e.eve, i), cp = pick(st.selectedCamp, e.camp, i);
      if (sc && sc.length) out.scheduled['day-' + s] = sc;
      if (ev) out.driveEve['day-' + s] = true;
      if (cp !== undefined && cp !== null) out.selectedCamp['day-' + s] = cp;
    }
    return Object.assign(st, out);
  }
  function readEngine() {
    try {
      if (ENG.setDone) ENG.setDone(inTrip ? todayIdx : -1, Object.keys(store.done[todayIso] || {}));
      DER = ENG.days(); applyTimes(); DER.forEach(splitEffort);
      ACT = {}; ENG.places().forEach(a => { ACT[a.id] = a; setTime(a); });
    } catch (e) { DER = null; }
  }
  let planTimer = null;
  function planChanged(now) { // recompute after any change to the plan or the day order
    if (!ENG) return;
    clearTimeout(planTimer);
    const go = () => { let st = null; try { st = buildState(); ENG.load(st); } catch (e) {} if (draft) readDraft(); readEngine(); if (!draft) shareFull(st); // a draft of moved days is only looked at, never saved
      if (ready && (now || !typingNow())) render(true); };
    if (now) go(); else planTimer = setTimeout(go, 50);
  }
  // The whole plan in the planner's shape is also kept on the private server (key "full"), so the
  // morning report and the daily backup can read it without a phone.
  function shareFull(st) {
    if (!st) return;
    const txt = JSON.stringify(st);
    if (store.fullTxt === txt) return;
    store.fullTxt = txt; touch('full'); save();
  }
  let ready = false;
  if (BASE && location.protocol !== 'file:') {
    const f = document.createElement('iframe');
    f.src = 'engine.html'; f.hidden = true; f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1; f.title = 'Planner rules';
    window.addEventListener('message', ev => {
      if (ev.source !== f.contentWindow || ev.origin !== location.origin || !ev.data || ev.data.engine !== 'ready' || ENG) return;
      ENG = f.contentWindow.ENGINE;
      try { ZONES = ENG.zones(); } catch (e) {}
      ENG.onChange(() => { readEngine(); if (ready && !typingNow()) render(true); }); // routed drive times arriving
      planChanged(true);
    });
    document.body.appendChild(f);
  }
  const typingNow = () => document.activeElement && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName);
  const canEdit = () => !!(ENG && DER);
  const edited = i => ED.slice(0, 3).some(k => store.ed[k][dk(i)] !== undefined);

  function day(slot) {
    const si = order()[slot];
    if (DER && DER[slot]) return Object.assign({}, DER[slot], { slot, src: si, moved: si !== slot, edited: edited(si) });
    return splitEffort(Object.assign({ warns: [], camps: [], live: true }, TRIP.days[si], { slot, src: si, date: TRIP.days[slot].date, moved: si !== slot }));
  }
  function nightOf(slot) { // where the van is at the end of that day
    if (slot < 0) return null;
    const d = day(slot);
    if (d.camp && d.camp.c && !d.camp.walkIn) return { name: d.camp.name, c: d.camp.c };
    const s = d.stops.filter(x => x.c);
    return s.length ? s[s.length - 1] : (d.from || null);
  }
  const realActs = d => d.acts.filter(a => !isOption(a));
  const short = n => n.split(' — ')[0].replace(/^OR /, '');
  function title(d) {
    if (d.fly) return 'Fly home';
    const a = realActs(d);
    return a.length ? a.map(x => short(x.name)).join(', ') : 'Nothing planned yet';
  }
  const T0 = Date.now();
  const LEVEL = ['Comfortable', 'Big day', 'Very big day'];
  const lvl = d => (!d.fly && !realActs(d).length ? 'Free day' : LEVEL[d.level]);
  function locked(d) {
    return d.slot === 0 || d.fly || d.acts.some(a => a.booked || (!isOption(a) && /Day \d/.test(a.name))) || (d.camp && /hut|hotel|b&b|bed and breakfast/i.test(d.camp.name));
  }
  function mapsLinks(d, fromPhone) {
    const pts = d.stops.filter(s => s.c);
    if (!pts.length) return [];
    const out = [];
    for (let k = 0; k < pts.length; k += 4) {
      const chunk = pts.slice(k, k + 4), q = new URLSearchParams({ api: '1', travelmode: 'driving' });
      const from = k ? pts[k - 1] : (fromPhone ? null : d.from);
      if (from && from.c) q.set('origin', from.c.join(','));
      q.set('destination', chunk[chunk.length - 1].c.join(','));
      if (chunk.length > 1) q.set('waypoints', chunk.slice(0, -1).map(s => s.c.join(',')).join('|'));
      out.push({ url: 'https://www.google.com/maps/dir/?' + q, label: pts.length > 4 ? (k ? 'Next part in Google Maps' : 'First part in Google Maps') : 'Whole day in Google Maps' });
    }
    return out;
  }
  const toHere = c => 'https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=' + c.join(',');

  // ── Today ────────────────────────────────────────────
  let shown = todayIdx;
  const wx = {}; // weather already fetched, by date
  function doneSet(d) { return store.done[d.date] || {}; }

  // ── Editing a day ────────────────────────────────────
  let editing = false, equery = '', cform = null;
  function setKey(kind, key, v) {
    const before = kind === 'sched' || kind === 'eve' ? zonesNow() : null;
    if (kind === 'sched') keepBase(key);
    if (v === undefined) delete store.ed[kind][key]; else store.ed[kind][key] = v;
    touch(kind + '|' + key); save(); planChanged(true); dropStaleCamps(before, kind === 'eve');
  }
  const zonesNow = () => (DER ? DER.map(d => ({ zone: d.zone, camp: d.camp ? d.camp.name : '' })) : null);
  function toast(msg, ms, act, fn) { // a short line that says what just happened, then goes; it can carry one button
    const old = document.getElementById('toast'); if (old) old.remove();
    const t = document.createElement('div'); t.id = 'toast'; t.dataset.at = tab + '|' + shown; t.setAttribute('role', 'status'); t.textContent = msg;
    t.style.cssText = 'position:fixed;left:12px;right:12px;bottom:84px;z-index:50;padding:12px 14px;border-radius:12px;background:var(--ink);color:var(--ground);font-size:14px;box-shadow:0 6px 24px rgba(0,0,0,.25)';
    if (act) { t.style.display = 'flex'; t.style.alignItems = 'center'; t.style.gap = '12px'; const sp = document.createElement('span'); sp.textContent = msg; sp.style.flex = '1'; t.textContent = ''; t.appendChild(sp);
      const bt = document.createElement('button'); bt.textContent = act; bt.style.cssText = 'flex:none;min-height:44px;padding:0 14px;border-radius:10px;border:1px solid currentColor;background:transparent;color:inherit;font:inherit;font-weight:700'; bt.addEventListener('click', e => { e.stopPropagation(); t.remove(); fn(); }); t.appendChild(bt); }
    document.body.appendChild(t); setTimeout(() => { if (t.parentNode) t.remove(); }, ms || 7000);
  }
  // As the planner does. A chosen campsite is a place in one region's list. When the night moves to another
  // region: switching the evening drive keeps the choice (saved as "Region#place", which the rules understand);
  // any other edit clears it. Either way the app says so: a choice must never disappear silently.
  function dropStaleCamps(before, keep) {
    if (!before || !DER || draft) return;
    const o = order(), kept = [], cleared = []; let any = false;
    DER.forEach((d, s) => {
      if (d.zone === before[s].zone) return;
      const key = dk(o[s]), base = (BASE.selectedCamp || {})['day-' + o[s]], pick = store.ed.camp[key] !== undefined ? store.ed.camp[key] : base;
      if (pick === undefined || pick === null) return;
      const m = /^(.+)#(\d+)$/.exec(pick), name = before[s].camp + ' (' + dlabel(d.date) + ')';
      let v;
      if (m && m[1] === d.zone) v = +m[2]; // back where the choice was made
      else if (keep && d.zone && before[s].camp) { kept.push(name); if (m) return; v = before[s].zone + '#' + pick; }
      else { v = null; if (before[s].camp) cleared.push(name); }
      if (v === null && base === undefined) delete store.ed.camp[key]; else store.ed.camp[key] = v;
      touch('camp|' + key); any = true;
    });
    if (any) { save(); planChanged(true); }
    if (cleared.length) toast('Campsite choice cleared, because the night moved: ' + cleared.join(', ') + '. Pick again if needed.', 9000);
    else if (kept.length) toast('Still sleeping at ' + kept.join(', ') + '. Change it on that day if you need to.');
  }
  const setStops = (d, ids) => setKey('sched', dk(d.src), ids);
  function anchor(d, end) { // a point to measure "how far away" from
    const s = d.stops.filter(x => x.c);
    if (s.length) return (end ? s[s.length - 1] : s[0]).c;
    return (d.from && d.from.c) || ((nightOf(d.slot - 1) || {}).c) || null;
  }
  const actLine = a => [a.dist ? km(a.dist) : '', a.gain ? a.gain + ' m climb' : '', timeTxt(a), a.booked ? 'booked' : a.book ? 'needs booking' : ''].filter(Boolean).join(' · ');
  // The planner's own search: every place, by region, with its filters, tags and notes
  let efilter = 'all', eisland = 'all', esort = 'near', efOpen = false;
  const FILTERS = [['all', 'All'], ['hike', 'Hike'], ['climb', 'Climb'], ['paddle', 'Paddle'], ['run', 'Run'], ['bike', 'Bike'], ['wildlife', 'Wildlife'], ['easy', 'Easy days'], ['book', 'Book ahead'], ['lotr', 'LOTR']];
  const zrank = z => { const i = ZONES.order.indexOf(z); return i < 0 ? 999 : i; };
  function passes(a) {
    const f = efilter, ty = a.types || [];
    if (f === 'rec') return a.rec; if (f === 'new') return a.isNew; if (f === 'easy') return !a.hard; if (f === 'book') return a.book; if (f === 'lotr') return a.lotr;
    return f === 'all' || ty.includes(f);
  }
  function plannedOn() { const m = {}; for (let i = 0; i < N; i++) day(i).acts.forEach(a => { (m[a.id] = m[a.id] || []).push(i); }); return m; }
  function actRow(a, far, on, here) {
    const tags = (a.types || []).concat(a.hard ? ['hard'] : [], a.book ? ['book'] : [], a.lotr ? ['LOTR'] : [], a.md ? ['day ' + a.md[0] + ' of ' + a.md[1]] : [], a.custom ? ['mine'] : []);
    const stats = [a.dist ? km(a.dist) : '', a.gain ? a.gain + ' m climb' : '', timeTxt(a), a.local ? 'plus ' + hm(a.local) + ' of driving to get there' : '', far < 9999 ? Math.round(far) + ' km away' : ''].filter(Boolean).join(' · ');
    const where = on && on.length ? on.map(i => dlabel(TRIP.days[i].date)).join(', ') : '';
    const more = [a.notes ? `<p>${esc(a.notes)}</p>` : '', a.bookNote ? `<p><b>Booking:</b> ${esc(a.bookNote)}</p>` : '', a.link ? `<p><a href="${esc(a.link)}" target="_blank" rel="noopener">Booking and info</a></p>` : '',
      `<label class="small" for="un-${esc(a.id)}">Your own note</label><textarea id="un-${esc(a.id)}" data-unote="${esc(a.id)}" rows="2" placeholder="Add your own notes…">${esc(a.my || '')}</textarea>`,
      a.book || a.booked ? `<p><button class="btn-small" data-ebooked="${esc(a.id)}" aria-pressed="${!!a.booked}">${a.booked ? '✓ Booked' : 'Mark as booked'}</button></p>` : '',
      a.custom ? `<p class="row"><button class="btn-small" data-cedit="${esc(a.id)}">Edit this place</button><button class="btn-small" data-cdel="${esc(a.id)}">Delete it</button></p>` : ''].join('');
    return `<li class="pick"><div class="grow"><b>${esc(a.name)}</b>
      <div class="tags">${tags.map(t => `<span class="tag${t === 'hard' || t === 'book' ? ' hot' : ''}">${esc(t)}</span>`).join('')}</div>
      <div class="small">${esc(stats)}</div>${where ? `<div class="small"><b>✓ Already planned:</b> ${esc(where)}</div>` : ''}
      <details><summary>${a.my ? 'Your note, and more' : 'Notes and booking'}</summary>${more}</details></div>
      ${here ? `<span class="pill plain">On this day</span>` : `<button class="btn-small" data-eadd="${esc(a.id)}" aria-label="Add ${esc(a.name)}">Add</button>`}</li>`;
  }
  function addResults(d) {
    const here = anchor(d, true), q = equery.trim().toLowerCase(), have = new Set(d.acts.map(a => a.id)), on = plannedOn();
    let list = Object.values(ACT).filter(a => !isOption(a) && passes(a) && (eisland === 'all' || ZONES.isl[a.zone] === eisland) && (!q || (a.name + ' ' + (a.zone || '') + ' ' + (a.my || '')).toLowerCase().includes(q)))
      .map(a => ({ a, far: here && a.c ? hav(here, a.c) : 9999 }));
    const count = `<p class="small" aria-live="polite">${list.length} of ${Object.values(ACT).filter(a => !isOption(a)).length} places</p>`;
    if (!list.length) return count + `<p class="small">Nothing matches. Try another filter or clear the search.</p>`;
    if (esort === 'near') return count + `<ul class="stops">` + list.sort((x, y) => x.far - y.far).map(x => actRow(x.a, x.far, on[x.a.id], have.has(x.a.id))).join('') + `</ul>`;
    list.sort((x, y) => zrank(x.a.zone) - zrank(y.a.zone));
    let h = count, lastZ = null, lastI = null, open = false;
    list.forEach(x => {
      const z = x.a.zone || 'My places', isl = ZONES.isl[z];
      if (z !== lastZ) {
        if (open) h += `</ul>`;
        if (isl && isl !== lastI) { h += `<h3 class="island">${isl === 'N' ? 'North Island' : 'South Island'}</h3>`; lastI = isl; }
        h += `<h3 class="zone">${esc(z)}</h3><ul class="stops">`; open = true; lastZ = z;
      }
      h += actRow(x.a, x.far, on[x.a.id], have.has(x.a.id));
    });
    return h + `</ul>`;
  }
  function addControls() {
    const seg = (name, val, opts) => `<div class="chips" role="group" aria-label="${name}">` + opts.map(o => `<button class="chip" data-${name}="${o[0]}" aria-pressed="${val === o[0]}">${esc(o[1])}</button>`).join('') + `</div>`;
    const isl = [['all', 'Both islands'], ['N', 'North'], ['S', 'South']], srt = [['near', 'Nearest to this day'], ['zone', 'By region']];
    const lab = (opts, v) => (opts.find(o => o[0] === v) || ['', ''])[1];
    const sum = [efilter !== 'all' ? lab(FILTERS, efilter) : '', eisland !== 'all' ? lab(isl, eisland) + ' Island' : '', lab(srt, esort).toLowerCase()].filter(Boolean).join(' · ');
    return `<div class="row wrap" style="gap:8px"><button id="efbtn" class="btn-small" aria-expanded="${efOpen}">${efOpen ? 'Hide filters' : 'Filters'}</button><span class="small">${esc(sum)}</span></div>` +
      (efOpen ? seg('efilter', efilter, FILTERS) + seg('eisland', eisland, isl) + seg('esort', esort, srt) : '');
  }
  function renderEdit(d) {
    let h = `<div class="row spread wrap"><span class="small">${esc(dlabel(d.date))} · Day ${shown + 1} of ${N}</span><span class="pill" id="spill" style="white-space:normal">${esc(pillText())}</span></div>
      <div class="row spread"><h1>Edit the day</h1><button id="edone" class="btn-main">Done</button></div>
      <div class="card"><h2>Stops, in order</h2>`;
    if (d.warns.length) h += `<ul class="warns">` + d.warns.map(w => `<li class="${w.type === 'warn' ? 'w' : 'i'}">${esc(warnText(w.msg))}</li>`).join('') + `</ul>`;
    h += d.acts.length ? `<ul class="stops">` + d.acts.map((a, i) => `<li><div class="grow"><b>${esc(a.name)}</b><div class="small">${esc(actLine(a))}</div></div>
      <span class="movers"><button data-eup="${i}" aria-label="Move ${esc(a.name)} earlier" ${i ? '' : 'disabled'}>▲</button><button data-edown="${i}" aria-label="Move ${esc(a.name)} later" ${i < d.acts.length - 1 ? '' : 'disabled'}>▼</button><button data-erm="${i}" aria-label="Remove ${esc(a.name)}">✕</button></span></li>`).join('') + `</ul>` : `<p class="small">No stops on this day yet.</p>`;
    h += modesHtml([d], { est: !d.live }) + `<div><span class="pill l${d.level}">${lvl(d)}</span></div></div>`;
    h += `<div class="card"><label for="eq"><h2>Add a stop</h2></label><input id="eq" type="search" placeholder="Search places, or pick one nearby" value="${esc(equery)}" autocomplete="off" style="font:inherit;min-height:46px;padding:0 12px;border-radius:10px;border:1px solid var(--line);background:var(--ground);color:var(--ink)">
      <div id="econtrols">${addControls()}</div><div id="eresults">${addResults(d)}</div></div>`;
    h += cform ? customForm() : `<button id="cnew" class="btn-small">Add a place of your own</button>`;
    h += `<div class="card"><h2>Where you sleep</h2>`;
    if (!d.camps.length) h += `<p class="small">${d.acts.length ? 'No campsites are listed for this area.' : 'Add a stop first, then choose where to sleep.'}</p>`;
    else {
      h += `<p class="small">Campsites for ${esc(d.zone || 'this area')}, as in the planner.${store.ed.camp[dk(d.src)] !== undefined || (BASE.selectedCamp || {})['day-' + d.src] !== undefined ? '' : ' The marked one is the automatic pick.'}</p><ul class="stops">` +
        d.camps.map((c, i) => `<li><div class="grow"><b>${esc(c.name)}</b><div class="small">${esc(campKind(c))}${c.sc ? ' · certified self-contained vans only' : ''}${c.walkIn ? ' · walk in' : ''}</div></div>
          ${i === d.campIdx ? `<span class="pill">Tonight</span>` : `<button class="btn-small" data-ecamp="${i}" aria-label="Sleep at ${esc(c.name)}">Choose</button>`}</li>`).join('') + `</ul>`;
    }
    const nextHas = shown < N - 1 && day(shown + 1).acts.length > 0;
    if (d.acts.length && nextHas) h += `<button class="btn-small" data-eeve="1" aria-pressed="${!!day(shown + 1).eve}">${day(shown + 1).eve ? '✓ Driving on this evening to tomorrow’s area' : 'Drive on this evening to tomorrow’s area'}</button>`;
    h += `</div>`;
    if (edited(d.src)) h += `<button id="erevert" class="btn-small">Undo the changes to this day</button>`;
    h += `<p class="note">Changes are saved on this phone and shared with the other one.</p>`;
    view.innerHTML = h;
  }
  const TYPES = ['hike', 'climb', 'paddle', 'run', 'bike', 'wildlife', 'scenic', 'soak'];
  function customForm() {
    const c = cform, inp = 'style="font:inherit;min-height:46px;padding:0 12px;border-radius:10px;border:1px solid var(--line);background:var(--ground);color:var(--ink);width:100%"';
    return `<div class="card" id="cform"><h2>${c.id ? 'Edit your place' : 'A place of your own'}</h2>
      <label for="cf-name" class="small">Name</label><input id="cf-name" ${inp} value="${esc(c.name || '')}" placeholder="e.g. Ben Ohau Track">
      <label for="cf-zone" class="small">Region</label><select id="cf-zone" ${inp}>${ZONES.order.map(z => `<option${z === c.zone ? ' selected' : ''}>${esc(z)}</option>`).join('')}</select>
      <span class="small">Type</span><div class="chips" role="group" aria-label="Type">${TYPES.map(t => `<button class="chip" data-ctype="${t}" aria-pressed="${(c.types || []).includes(t)}">${t}</button>`).join('')}</div>
      <div class="row"><div class="grow"><label for="cf-dist" class="small">Distance, km</label><input id="cf-dist" type="number" inputmode="decimal" min="0" ${inp} value="${c.dist || ''}"></div>
        <div class="grow"><label for="cf-gain" class="small">Climb, m</label><input id="cf-gain" type="number" inputmode="numeric" min="0" ${inp} value="${c.gain || ''}"></div>
        <div class="grow"><label for="cf-hrs" class="small">Hours</label><input id="cf-hrs" type="number" inputmode="decimal" min="0" step="0.5" ${inp} value="${c.actHrs || ''}"></div></div>
      <label for="cf-notes" class="small">Notes</label><input id="cf-notes" ${inp} value="${esc(c.notes || '')}">
      <label for="cf-link" class="small">Link</label><input id="cf-link" type="url" ${inp} value="${esc(c.link || '')}" placeholder="https://…">
      <p class="small">It sits at the middle of its region for drive times, as in the planner.</p>
      <div class="row"><button id="csave" class="btn-main grow">${c.id ? 'Save' : 'Save and add to this day'}</button><button id="ccancel" class="grow">Cancel</button></div></div>`;
  }
  function readForm() {
    const g = id => document.getElementById(id), c = cform; if (!g('cf-name')) return;
    c.name = g('cf-name').value.trim(); c.zone = g('cf-zone').value; c.dist = parseFloat(g('cf-dist').value) || 0; c.gain = parseFloat(g('cf-gain').value) || 0;
    c.actHrs = parseFloat(g('cf-hrs').value) || 0; c.notes = g('cf-notes').value.trim(); c.link = g('cf-link').value.trim();
  }

  // ── Routes to follow on a watch (next/routes, made from OpenStreetMap) ──
  let ROUTES = {}, ROUTE_CREDIT = '';
  const routeLine = {}, routeText = {}; // file -> points for the map, and the file's own text, once fetched
  if (location.protocol !== 'file:') fetch('routes/routes.json').then(r => r.ok ? r.json() : null).then(j => {
    if (!j) return;
    ROUTE_CREDIT = j.credit || ''; (j.routes || []).forEach(r => { ROUTES[r.activity] = r; });
    if (ready && !typingNow()) render(true);
    // keep the files for the planned walks on the phone, so they open with no signal
    const want = new Set(); for (let i = 0; i < N; i++) day(i).acts.forEach(a => { if (ROUTES[a.id]) want.add(ROUTES[a.id].file); });
    [...want].reduce((p, f) => p.then(() => loadRoute(f)), Promise.resolve());
  }).catch(() => {});
  function loadRoute(file) {
    if (routeLine[file]) return Promise.resolve();
    return fetch('routes/' + file).then(r => r.ok ? r.text() : '').then(t => {
      if (t.indexOf('<gpx') < 0) return; // a saved page handed back in place of the file is not a route
      routeText[file] = t;
      const pts = []; t.replace(/<trkpt lat="(-?[\d.]+)" lon="(-?[\d.]+)"/g, (m, la, lo) => { pts.push([+la, +lo]); return m; });
      const step = Math.max(1, Math.ceil(pts.length / 250));
      routeLine[file] = pts.filter((x, i) => i % step === 0 || i === pts.length - 1);
    }).catch(() => {});
  }
  function routeHtml(a) {
    const r = a && ROUTES[a.id]; if (!r) return '';
    return `<div class="route"><a class="btn btn-small" data-route="${esc(r.file)}" href="routes/${esc(r.file)}" download="${esc(r.file)}">Route for your watch</a>
      ${r.note ? `<div class="small"><b>Note:</b> ${esc(r.note)}</div>` : ''}
      <details><summary>How to get it on the Garmin</summary><ol><li>Tap the button to download the route.</li><li>Open your phone's files app (My Files on Samsung), go to Downloads and tap the file. If it asks, choose Garmin Connect. If it doesn't open, hold the file and look for Open with.</li><li>Save it as a course, then choose Send to Device.</li></ol><p>You need signal for this. Chrome's own Downloads list may say it can't open the file. If Garmin Connect isn't offered, import the file on the Courses page of the Garmin Connect website.</p><p>A guide only: follow the track markers and check DOC alerts.</p><p class="small">${esc(ROUTE_CREDIT)}</p></details></div>`;
  }

  // Everything to do on a day, in order: every planned activity (whether or not the van has to move
  // for it), then any other stop on the drive, such as where you sleep.
  function things(d) {
    const st = d.stops.filter(s => s.c), used = new Set(), out = [];
    realActs(d).forEach(a => { const s = st.find(x => x.name === a.name && !used.has(x)); if (s) used.add(s); out.push({ name: a.name, c: s ? s.c : (a.c || null), drive: !!s }); });
    st.forEach(s => { if (!used.has(s)) out.push({ name: s.name, c: s.c, drive: true }); });
    return out;
  }
  // The planner's warnings, in this app's number style and without its private shorthand
  const warnText = m => String(m).replace(/ based on Tasmania data/, '').replace(/~?(\d+(?:\.\d+)?)h\b/g, (x, n) => hm(+n))
    .replace(/^Activities from different zones on same day$/, 'The stops are far apart today')
    .replace(/^Long day: (.+?) total committed$/, 'Long day: $1 in all, driving included')
    .replace(/^Day very overloaded: (.+?) total \(drive \+ activity\)$/, 'Too much for one day: $1 in all, driving included')
    .replace(/^2nd hard day in a row.*$/, 'Second big day running')
    .replace(/^3\+ hard days in a row.*$/, 'Third big day running, or more. Plan an easy day soon')
    .replace(/^(.+? of driving(?: \(plus the ferry\))?) — very long travel day$/, '$1: a very long day on the road')
    .replace(/^Backtracking route — (.+) is earlier in the loop than (.+)$/, 'This doubles back: $1 comes before $2 on the loop')
    .replace(/ — /g, ': ');
  const linkify = t => esc(t).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, u => `<a href="${u}" target="_blank" rel="noopener">${u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40)}</a>`);
  const how = a => { const t = (a && a.types) || []; return t.includes('paddle') ? 'on the water' : t.includes('bike') ? 'riding' : t.includes('hike') || t.includes('run') || t.includes('climb') ? 'on foot' : 'time there'; };

  function renderToday() {
    if (editing && canEdit()) return renderEdit(day(shown));
    const d = day(shown), isToday = inTrip && shown === todayIdx, done = doneSet(d);
    const stops = things(d);
    const next = stops.find(s => !done[s.name]);
    const act = next && d.acts.find(a => a.name === next.name);
    const head = isToday ? 'Today' : shown === todayIdx + 1 && inTrip ? 'Tomorrow' : dlabel(d.date);
    let h = `<div class="row spread wrap"><span class="small">${esc(dlabel(d.date))} · Day ${shown + 1} of ${N}</span>
      <span class="pill" id="spill" style="white-space:normal">${esc(pillText())}</span></div>
      <div class="row spread daynav"><h1>${esc(head)}</h1><div class="row">
      <button id="prev" aria-label="Previous day" ${shown ? '' : 'disabled'}>‹</button>
      <button id="next" aria-label="Next day" ${shown < N - 1 ? '' : 'disabled'}>›</button></div></div>`;
    // The day's drive in Google Maps, up beside the heading: one small button per leg (a long day or a ferry day has several)
    const legs = !stops.length ? [] : d.links && d.links.length ? d.links.map(l => ({ url: l.url, label: l.label })) : mapsLinks(d, isToday).map(l => ({ url: l.url, label: l.label.replace(' in Google Maps', '') }));
    const past = shown < todayIdx || (!inTrip && d.date < todayIso);
    const backBtn = shown !== todayIdx ? `<button id="back" class="btn-small" style="margin-left:auto">Back to ${inTrip ? 'today' : 'the nearest trip day'}</button>` : '';
    if ((legs.length && !past) || backBtn) h += `<div class="row wrap daymaps">${legs.length && !past ? `<span class="small">Google Maps:</span>${legs.map(l => `<a class="btn btn-small" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)} ↗</a>`).join('')}` : ''}${backBtn}</div>`;
    const holSaid = d.hol && !past && d.warns.some(w => String(w.msg).indexOf(d.hol) === 0);
    if (d.hol && !holSaid) h += `<div><span class="pill l1">${esc(d.hol)}${past ? '' : ': expect shops and tours closed or busy'}</span></div>`;

    if (!stops.length) {
      h += `<div class="card"><h2>${esc(title(d))}</h2><p class="small">Nothing is planned on this day yet.</p>${canEdit() ? `<button id="eopen2" class="btn-main">Add stops to this day</button>` : ''}</div>`;
    } else if (past) {
      const nd = stops.filter(x => done[x.name]).length, tr = (store.tracks[d.date] || []).concat(store.garmin.byDate[d.date] || []), ph = (store.photos[d.date] || []).length;
      const got = [nd ? `${nd} of ${stops.length} stops ticked off` : 'Nothing ticked off', tr.length ? `${tr.length} recorded ${tr.length === 1 ? 'activity' : 'activities'}` : '', ph ? `${ph} ${ph === 1 ? 'photo' : 'photos'}` : ''].filter(Boolean).join(' · ');
      h += `<div class="hero"><div class="eyebrow">What happened</div><div class="name">${esc(title(d))}</div>
        <p class="small" style="color:inherit;opacity:.85">${esc(got)}</p>${store.notes[d.date] ? `<p style="margin:0">${esc(store.notes[d.date])}</p>` : ''}
        <div class="row"><a class="btn btn-light grow" href="#journal">Open the journal</a></div></div>`;
    } else if (!next) {
      h += `<div class="hero"><div class="eyebrow">Day done</div><div class="name">${esc(title(d))}</div>
        <div class="row"><button id="undo" class="btn-ghost grow">Untick everything</button></div></div>`;
    } else {
      const isCamp = d.camp && next.name === d.camp.name;
      h += `<div class="hero"><div class="eyebrow">${isCamp ? 'Tonight' : 'Next stop'} · ${stops.indexOf(next) + 1} of ${stops.length}</div>
        <div class="name">${esc(next.name)}</div>`;
      if (act && (act.dist || act.gain || act.hrs) && realActs(d).length > 1) h += `<div class="stats">
        ${act.dist ? `<div><div class="num">${km(act.dist)}</div><div class="lab">distance</div></div>` : ''}
        ${act.gain ? `<div><div class="num">${act.gain} m</div><div class="lab">climb</div></div>` : ''}
        ${act.hrs ? `<div><div class="num">${hm(act.hrs)}</div><div class="lab">${how(act)}${act.t && tmode() === 'pred' ? '<br>' + span(act.t.pred) : ''}</div></div>` : ''}</div>`;
      const boats = d.ferry && act && /ferry/i.test(act.name) ? (d.links || []).filter(l => l.ferry) : [];
      if (boats.length) h += `<p class="small" style="color:inherit;opacity:.85">About ${hm(d.ferry)} on the ferry. Drive to the terminal of the one you are booked on.</p>`;
      else if (!next.drive) h += `<p class="small" style="color:inherit;opacity:.85">No drive needed: this starts from where the van already is.</p>`;
      h += `<div class="row wrap">${boats.length ? boats.map(l => `<a class="btn btn-light grow" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join('') : next.c ? `<a class="btn btn-light grow" href="${esc(toHere(next.c))}" target="_blank" rel="noopener">Directions</a>` : ''}
        <button class="btn-ghost" data-done="${esc(next.name)}">Done</button></div></div>`;
    }

    { const gw = (store.garmin.byDate[d.date] || []).slice().sort((a, b) => String(a.start || a.startUtc || '').localeCompare(String(b.start || b.startUtc || ''))), tr = store.tracks[d.date] || [];
      if (gw.length || tr.length) h += `<div class="card"><h2>Recorded</h2>` + gw.map(t => trackCard(t, d, `<span class="pill">Garmin · ${esc(String(t.type).replace(/_/g, ' '))}</span>`)).join('') + tr.map(t => trackCard(t, d, '')).join('') + `</div>`; }
    h += `<div class="card"><div class="row spread"><h2>${past ? 'The day as planned' : 'The whole day'}</h2><span class="pill l${d.level}">${lvl(d)}</span></div>
      ${stops.length ? (d.acts.some(a => a.t) ? timesSwitch() : '') + modesHtml([d]) : ''}`;
    if (d.note) h += `<p><b>${esc(d.note)}</b></p>`;
    if (d.warns.length && !past) h += `<ul class="warns">` + d.warns.map(w => `<li class="${w.type === 'warn' ? 'w' : 'i'}">${esc(warnText(w.msg))}</li>`).join('') + `</ul>`;
    if (!DER && d.moved) h += `<p class="small">This day was moved, so its driving time is from its old place in the plan.</p>`;
    else if (DER && !d.live && !past && d.drive >= 5 / 60) h += `<p class="small">${navigator.onLine !== false && Date.now() - T0 > 30000 ? 'Driving time is an estimate.' : 'Driving time is an estimate until the road times are looked up, which needs signal.'}</p>`;
    if (stops.length) {
      h += `<ul class="stops">` + stops.map(s => {
        const a = d.acts.find(x => x.name === s.name), on = !!done[s.name];
        let inner = `<div class="${on ? 'done-name' : ''}"><b>${esc(s.name)}</b></div>`;
        if (a) {
          inner += `<div class="small">${[a.dist ? km(a.dist) : '', a.gain ? a.gain + ' m climb' : '', timeTxt(a), a.booked ? 'booked' : a.book ? 'needs booking' : ''].filter(Boolean).join(' · ')}</div>`;
          if (a.my) inner += `<div class="mine">${linkify(a.my)}</div>`;
          inner += timesHtml(a) + routeHtml(a);
          if (a.notes) inner += `<details><summary>About this stop</summary><p>${esc(a.notes)}${a.notes.length >= 400 ? '…' : ''}</p></details>`;
        } else inner += `<div class="small">${d.fly ? 'Where the trip ends' : 'Where you sleep'}</div>`;
        return `<li><button class="tick" aria-pressed="${on}" aria-label="${on ? 'Untick' : 'Tick off'} ${esc(s.name)}" data-done="${esc(s.name)}">${on ? '✓' : ''}</button><div class="grow" style="display:flex;flex-direction:column;gap:6px">${inner}</div></li>`;
      }).join('') + `</ul>`;
    }
    if (canEdit()) h += `<button id="eopen" class="btn-small">Edit this day</button>`;
    const opts = d.acts.filter(isOption);
    if (opts.length) h += opts.map(a => `<p class="small"><b>Still open:</b> ${esc(a.name.replace(/^OR /, ''))}</p>`).join('');
    h += `</div>`;

    // Weather
    const spot = ((next && next.c ? next : stops.find(x => x.c)) || {}).c;
    h += `<div class="card" id="wx"><div class="row spread"><h2>Weather where you'll be</h2></div><div id="wxbody">${wxHtml(d, spot)}</div></div>`;

    // Tomorrow
    if (shown < N - 1) {
      const t = day(shown + 1), bits = [];
      modeBits(t).filter(x => !x.startsWith('🚐')).forEach(x => bits.push(x));
      if (t.ferry && t.drive > t.ferry) bits.push(`${hm(t.drive - t.ferry)} of driving and ${hm(t.ferry)} on the ferry`); else if (t.ferry) bits.push(`${hm(t.ferry)} on the ferry`); else if (t.drive) bits.push(`${hm(t.drive)} of driving`);
      const need = realActs(t).filter(a => a.book && !a.booked).map(a => short(a.name));
      const warn = t.level > 0 || need.length || t.hol;
      h += `<div class="card ${warn ? 'warn' : ''}"><div class="eyebrow">${warn ? 'Heads up for the next day' : 'The next day'}</div>
        <p><b>${esc(title(t))}</b>${bits.length ? ': ' + bits.join(', ') + '.' : '.'}
        ${t.level > 0 ? ' ' + LEVEL[t.level] + ', so start early.' : ''}${need.length ? ' Not ticked as booked: ' + esc(need.join(', ')) + '.' : ''}${t.hol ? ' ' + esc(t.hol) + '.' : ''}</p></div>`;
    }

    // Tonight
    if (d.camp) {
      h += `<div class="card"><div class="small">Tonight</div><div class="row spread"><div class="grow"><b>${esc(d.camp.name)}</b>
        <div class="small">${esc(campKind(d.camp))}</div></div>
        ${d.camp.c && !d.camp.walkIn ? `<a class="btn btn-small" href="${esc(toHere(d.camp.c))}" target="_blank" rel="noopener">Directions</a>` : ''}</div>
        ${d.camp.link ? `<a href="${esc(d.camp.link)}" target="_blank" rel="noopener" class="small">More about this place</a>` : ''}</div>`;
    }
    if (!canSave) h += `<p class="note">This browser is not letting the page save, so ticks and notes last only until you close it.</p>`;
    view.innerHTML = h;
    if (spot && !wx[d.date]) loadWx(d, spot);
  }
  function campKind(c) {
    const t = { 'holiday-park': /holiday park|top 10/i.test(c.name) ? 'Holiday park' : 'Campsite', 'doc-standard': 'Basic campsite', 'doc-basic': 'Basic campsite', 'freedom': 'Freedom camping', 'lodging': 'Hotel or B&B', 'hut': 'Hut' }[c.type] || 'Campsite';
    return c.walkIn ? t + ' · reached on foot or by boat' : t;
  }
  function wxHtml(d, spot) {
    const w = wx[d.date];
    const link = spot ? `<a class="small" href="https://www.yr.no/en/forecast/daily-table/${spot[0].toFixed(3)},${spot[1].toFixed(3)}" target="_blank" rel="noopener">Open the forecast for this spot</a>` : '';
    if (w && w.cells) return `<div class="cells">${w.cells.map(c => `<div class="cell"><span class="small">${c.t}</span><b>${c.temp}° · ${c.rain}% rain</b></div>`).join('')}</div><p class="small">Open-Meteo, fetched ${esc(w.at)}. ${link}</p>`;
    if (w && w.fail) return `<p class="small">The forecast needs signal. It will load when you are back in range.</p>${link}`;
    return `<p class="small">Fetching the forecast…</p>${link}`;
  }
  function loadWx(d, spot) {
    wx[d.date] = { loading: true };
    const u = `https://api.open-meteo.com/v1/forecast?latitude=${spot[0]}&longitude=${spot[1]}&hourly=temperature_2m,precipitation_probability&timezone=Pacific%2FAuckland&start_date=${d.date}&end_date=${d.date}`;
    fetch(u).then(r => r.ok ? r.json() : Promise.reject()).then(j => {
      const at = h => ({ temp: Math.round(j.hourly.temperature_2m[h]), rain: j.hourly.precipitation_probability[h] });
      wx[d.date] = { cells: [Object.assign({ t: 'Morning' }, at(9)), Object.assign({ t: 'Afternoon' }, at(15)), Object.assign({ t: 'Evening' }, at(20))], at: new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) };
    }).catch(() => { wx[d.date] = { fail: true }; }).then(() => {
      const b = document.getElementById('wxbody');
      if (b && tab === 'today' && day(shown).date === d.date) b.innerHTML = wxHtml(d, spot);
    });
  }

  // ── Plan ─────────────────────────────────────────────
  const open = {}, campOpen = {};
  const aboutOpen = {};
  // What the Plan list shows when a stop is tapped: its description, booking note and link
  function planAbout(a) {
    const bits = [a.notes ? `<p>${esc(a.notes)}</p>` : '', a.bookNote ? `<p><b>Booking:</b> ${esc(a.bookNote)}</p>` : '', a.link ? `<p><a href="${esc(a.link)}" target="_blank" rel="noopener">Booking and info</a></p>` : ''].join('');
    return bits ? `<div class="about">${bits}</div>` : '';
  }
  let ovOpen = '', shareOpen = false;
  function overviewHtml() { // the trip at a glance, behind three buttons so the days come first
    let o = null; try { o = ENG.overview(); } catch (e) {}
    if (!o || !DER) return '';
    const real = o.book.filter(x => !x.missing), left = real.filter(x => !x.booked).length;
    const tabBtn = (id, key, label) => `<button id="${id}" class="chip" aria-pressed="${ovOpen === key}" aria-expanded="${ovOpen === key}">${label}</button>`;
    let h = `<div class="row wrap" style="gap:6px">${tabBtn('ovsum', 'sum', 'Overview')}${o.book.length ? tabBtn('ovbook', 'book', `Bookings: ${real.length - left} of ${real.length}`) : ''}${tabBtn('ovload', 'load', 'Load')}</div>`;
    if (!ovOpen) return h;
    h += `<div class="card">`;
    if (ovOpen === 'sum') {
      const big = DER.filter(d => d.level > 0).length, toGo = DER.slice(Math.max(todayIdx, 0)).reduce((t, d) => t + (d.drive || 0), 0);
      let run = 0, best = 0, at = 0; DER.forEach((d, k) => { run = d.level > 0 ? run + 1 : 0; if (run > best) { best = run; at = k - run + 1; } });
      h += `<div class="stats"><div><div class="num">${Math.round(DER.reduce((t, d) => t + (d.drive || 0), 0))} h</div><div class="lab">driving, whole trip</div></div>
        <div><div class="num">${big}</div><div class="lab">big or very big days</div></div>
        <div><div class="num">${left}</div><div class="lab">still to book</div></div></div>
        <p class="small">North Island ${o.N} ${o.N === 1 ? 'day' : 'days'} · South Island ${o.S} ${o.S === 1 ? 'day' : 'days'}.${inTrip && todayIdx > 0 ? ' Driving still to come: ' + hm(toGo) + '.' : ''}</p>`;
      if (best >= 3) h += `<ul class="warns"><li class="w">${best} big days in a row, ${esc(dlabel(DER[at].date))} to ${esc(dlabel(DER[at + best - 1].date))}. Two or three is the most before a rest is needed, so think about an easy day between them. <button class="btn-small" data-jump="${at}">Show those days</button></li></ul>`;
    } else if (ovOpen === 'book') {
      h += `<h2>Bookings</h2><ul class="stops">` + o.book.map(x => x.missing
        ? `<li><div class="grow"><b>Cook Strait ferry</b><div class="small">Not in the plan yet. It needs booking well ahead in summer.</div></div></li>`
        : `<li><button class="tick" aria-pressed="${x.booked}" aria-label="${x.booked ? 'Mark as not booked' : 'Mark as booked'}: ${esc(x.name)}" data-ebooked="${esc(x.key)}">${x.booked ? '✓' : ''}</button><div class="grow"><b>${esc(x.name)}</b><div class="small">${esc(dlabel(TRIP.days[x.day].date))}${x.note ? ' · ' + esc(x.note) : ''}</div>${x.link ? `<a class="small" href="${esc(x.link)}" target="_blank" rel="noopener">Booking page</a>` : ''}</div></li>`).join('') + `</ul>`;
    } else h += loadHtml();
    return h + `</div>`;
  }
  // The load view: a bar per day, coloured by the same rule as the day's label, and a window that slides along
  // the trip. Drag the window, pull its ends, or use the buttons; the totals follow.
  let win = null; // { a: first day, n: days }
  const winFix = () => { win.n = Math.max(1, Math.min(N, win.n)); win.a = Math.max(0, Math.min(N - win.n, win.a)); };
  function loadTotals() {
    const ds = DER.slice(win.a, win.a + win.n), sum = k => ds.reduce((t, d) => t + (d[k] || 0), 0);
    let run = 0, best = 0; ds.forEach(d => { run = d.level > 0 ? run + 1 : 0; best = Math.max(best, run); });
    const rest = ds.filter(d => !d.km && !d.gain && !d.paddle && d.total - d.drive < 2).length, big = ds.filter(d => d.level === 1).length, vbig = ds.filter(d => d.level === 2).length;
    return `<p><b>${esc(dlabel(ds[0].date))}${ds.length > 1 ? ' to ' + esc(dlabel(ds[ds.length - 1].date)) : ''}</b> · ${ds.length} ${ds.length === 1 ? 'day' : 'days'}</p>
      ${modesHtml(ds)}
      <p class="small" style="display:flex;flex-wrap:wrap;gap:4px 14px"><span><span style="color:var(--accent, #0F5C4A)">●</span> ${ds.length - big - vbig} comfortable</span><span><span style="color:var(--warn-ink)">●</span> ${big} big</span><span><span style="color:var(--crit-ink)">●</span> ${vbig} very big</span></p>
      <p class="small">${rest} easy or rest ${rest === 1 ? 'day' : 'days'}.${best > 1 ? ' Longest run of big days in a row: ' + best + '.' : ''}</p>`;
  }
  function loadHtml() {
    if (!DER) return '';
    if (!win) win = { a: Math.max(todayIdx, 0), n: 7 };
    winFix();
    const max = Math.max.apply(null, DER.map(d => Math.max(d.total, d.most || 0)).concat(1)), col = ['var(--accent, #0F5C4A)', 'var(--warn-ink)', 'var(--crit-ink)'];
    const sizeBtn = n => `<button class="chip" data-wsize="${n}" aria-pressed="${win.n === n}">${n} days</button>`;
    return `<h2>Load, day by day</h2><p class="small">Bar height is the hours in the day, driving included, on the same scale for DOC, Naismith and Predicted. Drag the window along the trip, or pull its ends to make it longer or shorter.</p>
      <div class="row wrap" style="gap:6px">${[3, 5, 7, 14].map(sizeBtn).join('')}<button class="chip" id="whard">Hardest stretch</button></div>
      <div id="lbars" style="position:relative;display:flex;align-items:flex-end;gap:2px;height:84px;touch-action:pan-y;user-select:none;-webkit-user-select:none;margin:8px 11px">` +
      DER.map((d, i) => `<span title="${esc(dlabel(d.date))}" style="flex:1;min-width:0;border-radius:2px;height:${Math.max(4, Math.round(d.total / max * 100))}%;background:${col[d.level]};opacity:${i < todayIdx ? .45 : 1}"></span>`).join('') +
      `<div id="lwin" style="position:absolute;top:-4px;bottom:-4px;border:2px solid var(--ink);border-radius:8px;background:rgba(127,127,127,.16);cursor:grab">
        <span data-h="l" style="position:absolute;left:-13px;top:50%;width:22px;height:36px;margin-top:-18px;border-radius:8px;background:var(--ink);cursor:ew-resize"></span>
        <span data-h="r" style="position:absolute;right:-13px;top:50%;width:22px;height:36px;margin-top:-18px;border-radius:8px;background:var(--ink);cursor:ew-resize"></span></div></div>
      <div class="row" style="gap:6px"><button class="btn-small" data-wmove="-1" aria-label="Move the window a day earlier">‹ Earlier</button><button class="btn-small" data-wgrow="-1" aria-label="One day shorter">− Day</button><button class="btn-small" data-wgrow="1" aria-label="One day longer">+ Day</button><button class="btn-small" data-wmove="1" aria-label="Move the window a day later">Later ›</button></div>
      <div id="ltot" aria-live="polite">${loadTotals()}</div><p class="small" id="lwhy"></p>`;
  }
  function paintLoad() { // move the window and refresh the totals without redrawing the bars (a drag must keep hold of them)
    const w = document.getElementById('lwin'), t = document.getElementById('ltot'); if (!w || !t) return;
    winFix();
    w.style.left = 'calc(' + (win.a / N * 100) + '% - 3px)'; w.style.width = 'calc(' + (win.n / N * 100) + '% + 4px)';
    t.innerHTML = loadTotals();
    document.querySelectorAll('[data-wsize]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.wsize === win.n)));
  }
  function hardest() { // the toughest window of this length: most big and very big days first (very big counts double), then most hours
    let best = 0, bs = -1, bh = -1;
    for (let a = 0; a + win.n <= N; a++) {
      const ds = DER.slice(a, a + win.n), sc = ds.reduce((t, d) => t + d.level, 0), h = ds.reduce((t, d) => t + d.total, 0);
      if (sc > bs || (sc === bs && h > bh)) { best = a; bs = sc; bh = h; }
    }
    win.a = best; paintLoad();
    const y = document.getElementById('lwhy'); if (y) y.textContent = 'Hardest is the window with the most big and very big days (a very big day counts double), then the most hours.';
  }
  function wireLoad() {
    const box = document.getElementById('lbars'); if (!box) return;
    paintLoad();
    const dayAt = x => { const r = box.getBoundingClientRect(); return Math.max(0, Math.min(N - 1, Math.floor((x - r.left) / r.width * N))); };
    box.addEventListener('pointerdown', e => {
      if (e.button > 0) return;
      const h = e.target.dataset && e.target.dataset.h, i0 = dayAt(e.clientX);
      const inside = i0 >= win.a && i0 < win.a + win.n;
      if (!h && !inside) { win.a = i0 - Math.floor(win.n / 2); paintLoad(); } // a tap elsewhere brings the window there, and it can be dragged on from there
      const from = { a: win.a, n: win.n }, grab = i0;
      const y = document.getElementById('lwhy'); if (y) y.textContent = '';
      try { box.setPointerCapture(e.pointerId); } catch (x) {}
      const move = ev => {
        if (ev.pointerId !== e.pointerId) return;
        const d = dayAt(ev.clientX) - grab;
        if (h === 'l') { const a = Math.max(0, Math.min(from.a + from.n - 1, from.a + d)); win.a = a; win.n = from.a + from.n - a; }
        else if (h === 'r') win.n = Math.max(1, Math.min(N - from.a, from.n + d));
        else win.a = from.a + d;
        paintLoad();
      };
      const end = ev => { if (ev.pointerId !== e.pointerId) return; box.removeEventListener('pointermove', move); box.removeEventListener('pointerup', end); box.removeEventListener('pointercancel', end); };
      box.addEventListener('pointermove', move); box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
      e.preventDefault();
    });
  }
  function tripsHtml() { // which trip this is, who is on it, how to invite someone, and the way to other trips
    const T = window.TRIPS, names = Object.values(store.who || {}).filter(Boolean);
    let h = `<div class="card" id="tcard"><h2>${esc(OWN ? TRIP.name || 'This trip' : 'Your trip')}</h2>`;
    const phrase = OWN ? TRIP.phrase : (() => { try { return localStorage.getItem('tripnext-pass') || ''; } catch (e) { return ''; } })();
    if (phrase) {
      if (names.length) h += `<p class="small">On this trip: ${esc(names.join(', '))}.</p>`;
      h += `<p class="small">To bring someone in, send them the link or tell them the phrase. Anyone with it can see and change this trip.</p>
        <p><b style="user-select:all">${esc(phrase)}</b></p><button id="tinvite" data-phrase="${esc(phrase)}" class="btn-small">Share the invite link</button><p class="small" role="status" id="tmsg"></p>`;
      if (canSync()) h += `<button id="tclaude" class="btn-small" aria-expanded="${claudeOpen}">Plan with Claude</button>${claudeOpen ? claudeHtml(phrase) : ''}`;
    }
    T.list().filter(t => t.id !== OWN).forEach(t => { h += `<button class="btn-small" data-topen="${esc(t.id)}">Switch to ${esc(t.name)}</button>`; });
    if (OWN && T.hasHome()) h += `<button class="btn-small" data-topen="">Back to your own trip</button>`;
    return h + `<button id="tmenu" class="btn-small">Start or join another trip</button></div>`;
  }
  let claudeOpen = false;
  const claudeHtml = phrase => `<div style="margin-top:10px;display:grid;gap:10px"><p>Chat with Claude about this trip and have it change the plan for you. Each person connects their own Claude, once.</p>
    <a id="tcgo" class="btn btn-main" data-phrase="${esc(phrase)}" href="https://claude.ai/customize/connectors?modal=add-custom-connector&amp;connectorName=Trip%20companion&amp;connectorUrl=${encodeURIComponent(window.TRIPS.mcp)}" target="_blank" rel="noopener">Connect to Claude</a>
    <p class="small" role="status" id="cmsg" style="min-height:1.4em;margin:-4px 0"></p>
    <p class="small">Claude opens with everything filled in. Confirm it, then enter the trip's phrase when asked (the button copies it for you). You can let Claude change the trip or only read it. Then ask in any chat, for example, “What's on tomorrow?” or “Move Saturday to Sunday”.</p>
    <p class="small">Changes show on everyone's phone at the next sync. Claude books nothing.</p>
    <details class="small"><summary>If the button doesn't work</summary><p>Open claude.ai/customize/connectors in a browser, choose Add custom connector, and paste this address:</p><p><b style="user-select:all;word-break:break-all">${esc(window.TRIPS.mcp)}</b></p><button id="tmcp" class="btn-small">Copy the address</button><p>If it can't connect, the server may be asleep. Wait a minute and try again.</p></details></div>`;
  function nightLine(d) { // in Move days: the night of this day, and what it was if the move changed it
    const now = d.camp ? d.camp.name : '', was = nightWas[d.src];
    if (!now && !was) return '';
    const changed = was != null && was !== now;
    return `<div class="small"${changed ? ' style="color:var(--warn-ink)"' : ''}>Night: ${esc(short(now) || 'none chosen')}${changed ? ' (was ' + esc(short(was) || 'none') + ')' : ''}</div>`;
  }
  function planRow(s, extra) {
    const d = day(s), isT = inTrip && s === todayIdx;
    const sub = modeBits(d).join('  ');
    return { d, isT, top: `<span class="grow"><span class="small">${esc(dlabel(d.date))}${isT ? ' · today' : ''}${d.hol ? ' · ' + esc(d.hol) : ''}${d.moved ? (extra ? ' · was ' + esc(dlabel(TRIP.days[d.src].date)) : ' · moved') : ''}</span><br>
        <span class="title">${esc(title(d))}</span><br><span class="small">${esc(sub)}</span></span>` };
  }
  function renderPlan() {
    const moving = !!draft;
    let h = `<div class="row spread"><h1>Plan</h1>${moving ? '' : `<span class="row" style="gap:6px"><button id="tshare" class="btn-small" aria-expanded="${shareOpen}">Share trip</button>${canEdit() ? `<button id="move" class="btn-small">Move days</button>` : ''}</span>`}</div>`;
    h += moving
      ? `<p class="small">Tap ▲ or ▼ to slide a day earlier or later. Its stops go with it and the days between shift along. Where you sleep can change, so each day shows its night. A walk over several days moves as one. Booked days are locked and stay put: tap Locked to free one. Days already gone are not shown. Nothing changes until you lock it in.</p>`
      : `<p class="small">${N} days, ${esc(dlabel(TRIP.days[0].date))} to ${esc(dlabel(TRIP.days[N - 1].date))}. Tap a day to open it.</p>`;
    if (moving) {
      const o0 = lockedOrder();
      for (const u of ENG.draft.units()) {
        if (u.past) continue;
        const label = dlabel(TRIP.days[u.start].date);
        let rows = '';
        for (let p = u.start; p < u.start + u.len; p++) {
          const r = planRow(p, true), wasBooked = r.d.moved && r.d.acts.some(a => a.booked);
          rows += `<div class="row" style="padding:6px 0">${r.top}</div>${wasBooked ? `<div class="small" style="color:var(--warn,#9a4a00)">Booked for ${esc(dlabel(TRIP.days[o0.indexOf(r.d.src)].date))}: change the booking too.</div>` : ''}${nightLine(r.d)}${r.d.moved ? r.d.warns.filter(w => w.type === 'warn').map(w => `<div class="small">⚠ ${esc(warnText(w.msg))}</div>`).join('') : ''}`;
        }
        h += `<div class="dayrow"><div class="row" style="padding:10px 12px;align-items:flex-start">
          <button class="btn-small" data-pin="${u.start}" aria-pressed="${u.pinned}" aria-label="${u.pinned ? 'Unlock' : 'Lock'} ${esc(label)}" style="min-width:74px">${u.pinned ? '🔒 Locked' : 'Free'}</button>
          <div class="grow">${rows}</div>
          ${u.pinned ? '' : `<span class="movers"><button data-up="${u.start}" aria-label="Move ${esc(label)} earlier" ${u.up ? '' : 'disabled'}>▲</button><button data-down="${u.start}" aria-label="Move ${esc(label)} later" ${u.down ? '' : 'disabled'}>▼</button></span>`}</div></div>`;
      }
      h += `<div class="bar"><button id="lock" class="btn-main grow" ${draft.every((v, i) => v === lockedOrder()[i]) ? 'disabled' : ''}>Lock in</button><button id="discard">Discard</button></div>`;
      view.innerHTML = h; return;
    }
    if (shareOpen) h += tripsHtml();
    if (canEdit()) h += overviewHtml() + timesSwitch();
    for (let s = 0; s < N; s++) {
      const { d, isT, top } = planRow(s), past = s < todayIdx;
      h += `<div class="dayrow ${isT ? 'today' : ''} ${past ? 'past' : ''}" id="d${s}"><button data-open="${s}" aria-expanded="${!!open[s]}">${top}<span class="pill l${d.level}">${lvl(d)}</span></button>`;
      if (open[s]) {
        h += `<div class="body">` + d.acts.map((a, ai) => `<div class="row" style="align-items:flex-start;gap:10px"><div class="grow">${planAbout(a) ? `<button class="plain-name" data-pabout="${s}|${ai}" aria-expanded="${!!aboutOpen[s + '|' + a.id]}"><b>${esc(a.name)}</b> <span class="chev" aria-hidden="true">${aboutOpen[s + '|' + a.id] ? '▾' : '▸'}</span></button>` : `<b>${esc(a.name)}</b>`}<div class="small">${[a.dist ? km(a.dist) : '', a.gain ? a.gain + ' m climb' : '', timeTxt(a), a.booked ? 'booked' : a.book ? 'needs booking' : ''].filter(Boolean).join(' · ')}</div>${a.my ? `<div class="mine" style="margin-top:6px">${esc(a.my)}</div>` : ''}${aboutOpen[s + '|' + a.id] ? planAbout(a) : ''}</div>${canEdit() && !isOption(a) ? `<span class="movers">${d.acts.length > 1 ? `<button data-pup="${s}|${ai}" aria-label="Move ${esc(a.name)} earlier in the day" ${ai ? '' : 'disabled'}>▲</button><button data-pdown="${s}|${ai}" aria-label="Move ${esc(a.name)} later in the day" ${ai < d.acts.length - 1 ? '' : 'disabled'}>▼</button>` : ''}<button data-prm="${s}|${ai}" aria-label="Remove ${esc(a.name)} from ${esc(dlabel(d.date))}">✕</button></span>` : ''}</div>`).join('') +
          (d.camp || (d.camps && d.camps.length) ? `<div class="row" style="align-items:flex-start;gap:10px"><div class="grow"><span class="small">Night</span><br><b>${esc(d.camp ? d.camp.name : 'Not chosen')}</b></div>${canEdit() && d.camps && d.camps.length > 1 ? `<button class="btn-small" data-pnight="${s}" aria-expanded="${!!campOpen[s]}" style="flex:none">${campOpen[s] ? 'Close' : 'Change'}</button>` : ''}</div>` : '') +
          (campOpen[s] && canEdit() && d.camps ? `<ul class="stops">` + d.camps.map((c, i) => `<li><div class="grow"><b>${esc(c.name)}</b><div class="small">${esc(campKind(c))}${c.sc ? ' · certified self-contained vans only' : ''}</div></div>${i === d.campIdx ? `<span class="pill">Chosen</span>` : `<button class="btn-small" data-pcamp="${s}|${i}" aria-label="Sleep at ${esc(c.name)} on ${esc(dlabel(d.date))}">Choose</button>`}</li>`).join('') + `</ul>` : '') +
          `<div class="row" style="gap:8px">${canEdit() ? `<button class="btn-small grow" data-padd="${s}">Add a stop</button>` : ''}<button class="btn-small grow" data-go="${s}">Open this day</button></div></div>`;
      }
      h += `</div>`;
    }
    if (store.order) h += `<button id="reset" class="btn-small">Put the days back in their original order</button>`;
    if (!shareOpen) h += tripsHtml();
    view.innerHTML = h; wireLoad();
  }

  // ── Map ──────────────────────────────────────────────
  let zoom = 'week', picked = null, showPlaces = false, place = null;
  const K = Math.cos(41 * Math.PI / 180);
  const X = c => c[1] * K, Y = c => -c[0];
  function nightPoint(d) {
    if (d.camp && d.camp.c) return d.camp.c;
    const s = d.stops.filter(x => x.c); return s.length ? s[s.length - 1].c : null;
  }
  function dayPts(d) { const p = d.stops.filter(s => s.c).map(s => s.c); return d.from && d.from.c ? [d.from.c].concat(p) : p; }
  function renderMap() {
    let range = [0, N - 1];
    if (zoom === 'week') range = [Math.max(0, todayIdx - 1), Math.min(N - 1, todayIdx + 6)];
    if (zoom === 'day') range = [picked == null ? todayIdx : picked, picked == null ? todayIdx : picked];
    let pts = [];
    for (let s = range[0]; s <= range[1]; s++) pts = pts.concat(dayPts(day(s)));
    if (!pts.length) pts = [[-41, 174]];
    let x0 = Math.min(...pts.map(X)), x1 = Math.max(...pts.map(X)), y0 = Math.min(...pts.map(Y)), y1 = Math.max(...pts.map(Y));
    const pad = Math.max(0.25, (x1 - x0) * 0.12, (y1 - y0) * 0.12);
    x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
    let w = x1 - x0, hgt = y1 - y0;
    if (hgt < w * 0.9) { const g = (w * 0.9 - hgt) / 2; y0 -= g; hgt = w * 0.9; }
    if (hgt > w * 1.35) { const g = (hgt / 1.35 - w) / 2; x0 -= g; w = hgt / 1.35; }
    const u = w / 100; // one hundredth of the picture's width
    const path = a => a.map((c, i) => (i ? 'L' : 'M') + X(c).toFixed(3) + ' ' + Y(c).toFixed(3)).join('');
    let svg = `<svg viewBox="${x0.toFixed(3)} ${y0.toFixed(3)} ${w.toFixed(3)} ${hgt.toFixed(3)}" role="img" aria-label="Route map of the trip">`;
    svg += COAST.map(r => `<path d="${path(r)}Z" fill="var(--land)"/>`).join('');
    for (let s = 0; s < N; s++) {
      const p = dayPts(day(s)); if (p.length < 2) continue;
      const past = s < todayIdx || (s === todayIdx && false);
      svg += `<path d="${path(p)}" fill="none" stroke="${past ? 'var(--accent)' : 'var(--ink)'}" stroke-width="${(past ? 0.9 : 0.6) * u}" ${past ? '' : `stroke-dasharray="${0.1 * u} ${1.6 * u}"`} stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    Object.keys(store.garmin.byDate).forEach(k => store.garmin.byDate[k].forEach(t => { if (t.pts && t.pts.length > 1) svg += `<path d="${path(t.pts)}" fill="none" stroke="#D9621E" stroke-width="${0.7 * u}" stroke-linejoin="round"/>`; }));
    Object.keys(store.tracks).forEach(k => store.tracks[k].forEach(t => { if (t.pts && t.pts.length > 1) svg += `<path d="${path(t.pts)}" fill="none" stroke="#D9621E" stroke-width="${0.7 * u}" stroke-linejoin="round"/>`; }));
    for (let s = 0; s < N; s++) {
      const c = nightPoint(day(s)); if (!c) continue;
      const isT = s === todayIdx && inTrip, sel = s === picked;
      svg += `<circle cx="${X(c).toFixed(3)}" cy="${Y(c).toFixed(3)}" r="${(isT || sel ? 2.2 : 1.3) * u}" fill="${isT ? '#D9621E' : sel ? 'var(--accent)' : 'var(--card)'}" stroke="${isT ? '#FFFFFF' : 'var(--ink)'}" stroke-width="${0.4 * u}"/>
        <circle data-pick="${s}" cx="${X(c).toFixed(3)}" cy="${Y(c).toFixed(3)}" r="${3.6 * u}" fill="transparent" style="cursor:pointer"/>`;
    }
    if (zoom !== 'trip') { let lastC = '';
      for (let s = range[0]; s <= range[1]; s++) { const c = nightPoint(day(s)); if (!c) continue;
        const key = c[0].toFixed(2) + ',' + c[1].toFixed(2), dd = +day(s).date.slice(8);
        if (key === lastC) continue; lastC = key; // two nights in one place: the first date is enough
        svg += `<text x="${(X(c) + 2.6 * u).toFixed(3)}" y="${(Y(c) + 1.2 * u).toFixed(3)}" font-size="${(3.4 * u).toFixed(3)}" font-weight="700" fill="var(--ink)" stroke="var(--ground)" stroke-width="${(0.9 * u).toFixed(3)}" paint-order="stroke" style="pointer-events:none">${zoom === 'day' ? esc(short(day(s).camp ? day(s).camp.name : title(day(s))).slice(0, 26)) : dd}</text>`; } }
    const ps = picked == null ? todayIdx : picked, d = day(ps);
    let anyRoute = false;
    if (zoom !== 'trip') for (let s2 = range[0]; s2 <= range[1]; s2++) day(s2).acts.forEach(a => {
      const r = ROUTES[a.id]; if (!r) return;
      const pts = routeLine[r.file];
      if (!pts) { loadRoute(r.file).then(() => { if (tab === 'map' && routeLine[r.file] && routeLine[r.file].length) render(true); }); return; }
      if (pts.length > 1) { anyRoute = true; svg += `<path d="${path(pts)}" fill="none" stroke="#7A3FC4" stroke-width="${0.55 * u}" stroke-dasharray="${1.2 * u} ${0.8 * u}" stroke-linejoin="round"/>`; }
    });
    let shownPlaces = 0;
    if (showPlaces && canEdit()) {
      const on = plannedOn();
      Object.values(ACT).forEach(a => {
        if (!a.c || isOption(a) || !passes(a)) return;
        const x = X(a.c), y = Y(a.c); if (x < x0 || x > x0 + w || y < y0 || y > y0 + hgt) return;
        shownPlaces++;
        const sel = place === a.id;
        svg += `<circle cx="${x.toFixed(3)}" cy="${y.toFixed(3)}" r="${(sel ? 1.8 : 1) * u}" fill="${on[a.id] ? 'var(--accent)' : '#2B7FB8'}" stroke="${sel ? 'var(--ink)' : '#FFFFFF'}" stroke-width="${(sel ? 0.5 : 0.25) * u}"/>
          <circle data-place="${esc(a.id)}" cx="${x.toFixed(3)}" cy="${y.toFixed(3)}" r="${2.4 * u}" fill="transparent" style="cursor:pointer"><title>${esc(a.name)}</title></circle>`;
      });
    }
    svg += `</svg>`;
    let h = `<h1>Map</h1><div class="seg" role="group" aria-label="How much to show">
      <button data-zoom="trip" aria-pressed="${zoom === 'trip'}" class="btn-small">Whole trip</button>
      <button data-zoom="week" aria-pressed="${zoom === 'week'}" class="btn-small">This week</button>
      <button data-zoom="day" aria-pressed="${zoom === 'day'}" class="btn-small">One day</button></div>
      <div id="mapbox">${svg}</div>
      ${canEdit() ? `<button class="btn-small" id="mplaces" aria-pressed="${showPlaces}">${showPlaces ? '✓ Showing places to add' : 'Show places to add'}</button>` : ''}
      ${showPlaces && canEdit() ? `<div class="chips" role="group" aria-label="Kind of place">` + FILTERS.map(o => `<button class="chip" data-mfilter="${o[0]}" aria-pressed="${efilter === o[0]}">${esc(o[1])}</button>`).join('') + `</div>
        <p class="small">${shownPlaces} places in view. Blue is not planned yet, green is already planned. Tap one, then add it to the day shown below. Zoom to This week or One day to spread them out.</p>` : ''}
      ${showPlaces && place && ACT[place] ? `<div class="card"><ul class="stops">${actRow(ACT[place], 9999, plannedOn()[place], false).replace('data-eadd=', 'data-madd=').replace('>Add</button>', `>Add to ${esc(dlabel(d.date))}</button>`)}</ul></div>` : ''}
      <div class="legend"><span><i></i>Days done</span><span><i class="plan"></i>Still planned</span><span><i class="rec"></i>Recorded track</span>${anyRoute ? `<span><i class="rte"></i>Route to follow</span>` : ''}</div><p class="small">Each dot is a night${zoom === 'week' ? ', with its date' : zoom === 'trip' ? '. Choose This week to see the dates' : ''}. Orange is today. Tap a dot to see that day.</p>${anyRoute ? `<p class="note">${esc(ROUTE_CREDIT)}</p>` : ''}
      <div class="card"><div class="row spread"><div class="grow"><span class="small">${esc(dlabel(d.date))}${ps === todayIdx && inTrip ? ' · today' : ''}</span><br><b>${esc(title(d))}</b>
      <div class="small">${d.camp ? 'Night: ' + esc(d.camp.name) : ''}</div></div>
      <div class="row daynav"><button data-step="-1" aria-label="Previous day" ${ps ? '' : 'disabled'}>‹</button><button data-step="1" aria-label="Next day" ${ps < N - 1 ? '' : 'disabled'}>›</button></div></div>
      <button class="btn-small" data-go="${ps}">Open this day</button></div>
      <p class="note">The map is drawn from data kept in the app, so it shows with no signal. Tap a dot to pick a day.</p>`;
    view.innerHTML = h;
  }

  // ── Journal ──────────────────────────────────────────
  function spark(prof) {
    if (!prof || prof.length < 2) return '';
    const lo = Math.min(...prof), hi = Math.max(...prof), sp = Math.max(1, hi - lo);
    const p = prof.map((e, i) => (i ? 'L' : 'M') + (i / (prof.length - 1) * 320).toFixed(1) + ' ' + (50 - (e - lo) / sp * 44).toFixed(1)).join('');
    return `<svg class="spark" viewBox="0 0 320 56" preserveAspectRatio="none" role="img" aria-label="Height profile, ${Math.round(lo)} m to ${Math.round(hi)} m"><path d="${p}L320 56L0 56Z" fill="var(--accent-soft)"/><path d="${p}" fill="none" stroke="var(--accent)" stroke-width="2.5" vector-effect="non-scaling-stroke"/></svg><div class="small">Lowest ${Math.round(lo)} m, highest ${Math.round(hi)} m</div>`;
  }
  function trackCard(t, d, corner) {
    const n = v => v == null ? 'n/a' : v;
    return `<div class="cell"><div class="row spread"><b>${esc(t.name)}</b>${corner}</div>
      <div class="stats four" style="margin:8px 0"><div><div class="num">${t.km == null ? 'n/a' : km(t.km)}</div><div class="lab">distance</div></div><div><div class="num">${t.gain == null ? 'n/a' : t.gain + ' m'}</div><div class="lab">climb</div></div>
      <div><div class="num">${t.secs ? hm(t.secs / 3600) : 'n/a'}</div><div class="lab">start to end</div></div><div><div class="num">${t.hr ? t.hr : t.secs && t.km ? (t.km / (t.secs / 3600)).toFixed(1) : 'n/a'}</div><div class="lab">${t.hr ? 'avg heart' : 'km an hour'}</div></div></div>${spark(t.prof)}
      ${d.km && t.km != null && t.gain != null ? `<div class="small" style="margin-top:6px">Against the day's plan: ${t.km >= d.km ? '+' : '−'}${km(Math.abs(t.km - d.km))}, ${t.gain >= d.gain ? '+' : '−'}${Math.abs(t.gain - d.gain)} m climb.</div>` : ''}${tookHtml(t, d)}</div>`;
  }

  // ── Garmin sync, through the small server ────────────
  const SYNC_URL = 'https://trip-companion-sync-k7q2.onrender.com';
  let gstate = { busy: false, msg: '' };
  const canSync = () => !!window.TRIP_SYNC_TOKEN;
  // The free server sleeps when idle. While it wakes (up to a minute) the browser reports a
  // network error, so keep trying for a while before saying the server can't be reached.
  function once(path, ms, body) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms || 30000);
    const opt = { headers: { Authorization: 'Bearer ' + window.TRIP_SYNC_TOKEN }, signal: ctl.signal };
    if (body) { opt.method = 'POST'; opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(SYNC_URL + path, opt)
      .then(r => r.json().catch(() => ({})).then(j => { if (!r.ok) { const e = new Error(j.message || 'The server answered ' + r.status + '.'); e.code = j.error || 'http_' + r.status; e.until = j.until; throw e; } return j; }))
      .finally(() => clearTimeout(timer));
  }
  const pause = ms => new Promise(r => setTimeout(r, ms));
  async function api(path, ms, body, onWaking) {
    const until = Date.now() + 100000;
    for (;;) {
      try { return await once(path, ms, body); }
      catch (e) {
        const asleep = e instanceof TypeError || e.name === 'AbortError' || e.code === 'http_502' || e.code === 'http_503';
        if (!asleep || navigator.onLine === false || Date.now() > until) throw e;
        sfails++; paintPill();
        if (onWaking) onWaking();
        fetch(SYNC_URL + '/health', { mode: 'no-cors', cache: 'no-store' }).catch(() => {}); // a plain request, to nudge it awake
        await pause(6000);
      }
    }
  }
  const waitText = t => {
    const d = new Date(t + 60000), now = new Date(), tm = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
    const when = days === 0 ? 'today at ' + tm : days === 1 ? 'tomorrow at ' + tm : d.toLocaleDateString([], { weekday: 'long' }) + ' at ' + tm;
    return 'Garmin has told us to wait until ' + when + ' before asking again. Nothing is wrong with your signal. The app will try by itself after that.';
  };
  function gSay(msg, busy) { gstate = { busy: !!busy, msg }; const el = document.getElementById('gbox'); if (el) el.innerHTML = gBox(); }
  function gBox() {
    const when = store.garmin.last ? 'Last synced ' + new Date(store.garmin.last).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) + '.' : 'Not synced yet.';
    return `<div class="row spread"><div class="grow"><h2>Garmin Connect</h2><p class="small" role="status">${esc(gstate.msg || when)}</p></div>
      <button id="gsync" class="btn-small" ${gstate.busy ? 'disabled' : ''}>${gstate.busy ? 'Syncing…' : 'Sync now'}</button></div>`;
  }
  // The walks this phone has are kept on the private server too, so the other phone and Claude can read them
  // without asking Garmin, which allows only a few requests a day. Sent again only when something is new.
  async function giveWalks() {
    if (!canSync() || OWN) return;
    const ws = Object.values(store.garmin.byDate).reduce((a, l) => a.concat(l), []).filter(w => /^garmin-/.test(w.id));
    const sum = ws.map(w => w.id + (w.pts ? '+' : '')).sort().join();
    if (!ws.length || store.gaveWalks === sum) return;
    try { await api('/workouts', 30000, { from: TRIP.days[0].date, to: dayOn(store.garmin.last), at: store.garmin.last, workouts: ws }); store.gaveWalks = sum; save(); } catch (e) { /* next time */ }
  }
  const dayOn = ms => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms)); } catch (e) { return new Date(ms).toISOString().slice(0, 10); } };
  async function syncGarmin() {
    if (!canSync() || gstate.busy) return;
    if (store.garmin.wait > Date.now()) return gSay(waitText(store.garmin.wait), false); // Garmin said wait: don't ask at all
    gSay('Asking Garmin…', true);
    try {
      const j = await api(`/workouts?from=${TRIP.days[0].date}&to=${todayIso > TRIP.days[N - 1].date ? TRIP.days[N - 1].date : todayIso}`, 30000, null, () => gSay('The server was asleep and is waking. This takes up to a minute…', true));
      const old = {}; Object.values(store.garmin.byDate).forEach(a => a.forEach(w => { old[w.id] = w; }));
      const by = {};
      (j.workouts || []).forEach(w => {
        const dt = (w.start || w.startUtc || '').slice(0, 10); if (!dt) return;
        if (old[w.id] && old[w.id].pts) { w.pts = old[w.id].pts; w.prof = old[w.id].prof; }
        (by[dt] = by[dt] || []).push(w);
      });
      if (j.wait) Object.values(old).forEach(w => { const dt = (w.start || w.startUtc || '').slice(0, 10), l = by[dt] = by[dt] || []; if (dt && !l.some(x => x.id === w.id)) l.push(w); }); // Garmin is refusing: the server gave its own copy, so drop nothing this phone has
      store.garmin = { byDate: by, last: j.at || Date.now(), wait: j.wait ? j.wait.until || Date.now() + 15 * 60000 : 0 }; save(); readEngine(); // new walks change the forecast
      const need = []; Object.values(by).forEach(a => a.forEach(w => { if (!w.pts && w.km) need.push(w); }));
      need.sort((a, b) => (a.start < b.start ? 1 : -1));
      const n = (j.workouts || []).length;
      gSay(n ? `${n} ${n === 1 ? 'activity' : 'activities'} found. Fetching the recorded lines…` : 'No activities found for the trip dates yet.', need.length > 0);
      if (tab === 'journal') render(true);
      for (const w of need.slice(0, 12)) { // some per sync, newest first: Garmin's daily allowance is small
        try { const t = await api('/workouts/' + w.id + '/track'); w.pts = t.pts || []; w.prof = t.prof || []; save(); }
        catch (e) { if (e.code === 'garmin_wait') { store.garmin.wait = e.until || Date.now() + 15 * 60000; save(); } break; }
        await pause(1200);
      }
      gSay(j.wait && j.wait.until ? waitText(j.wait.until) : '', false); giveWalks();
      if (tab === 'journal' || tab === 'map') render(true);
    } catch (e) {
      if (e.code === 'garmin_wait') { store.garmin.wait = e.until || Date.now() + 15 * 60000; save(); }
      gSay(e.code === 'garmin_wait' ? waitText(store.garmin.wait)
        : e.code === 'no_key' ? 'The Garmin key has not been added to the server yet.'
        : e.code === 'bad_key' ? 'Garmin did not accept the key. It may have expired; make a new one and replace it in Render.'
        : e.code === 'locked' ? 'The server did not accept this phone. Reload the page and try again.'
        : e.name === 'AbortError' || e instanceof TypeError ? 'Could not reach the server. Check the signal and try again.'
        : e.message, false);
    }
  }

  // ── Saving between phones ────────────────────────────
  // Every change is kept on this phone first, then sent when there is signal.
  let sbusyAt = 0, sfails = 0;
  let sbusy = false, sstate = { ok: false, at: 0, why: '' };
  function pillText() {
    if (!canSync()) return 'Copy of your trip · ' + dlabel((TRIP.copied || todayIso).slice(0, 10));
    const waiting = Object.keys(store.meta).filter(k => store.meta[k].d).length;
    if (navigator.onLine === false) return waiting ? 'No signal · ' + waiting + (waiting === 1 ? ' change' : ' changes') + ' waiting' : 'No signal · saved on this phone';
    if (sbusy) return waiting && (sfails || Date.now() - sbusyAt > 6000) ? 'No signal yet · ' + waiting + (waiting === 1 ? ' change' : ' changes') + ' waiting' : 'Syncing…';
    if (sstate.why === 'no_db') return 'Saved on this phone · sharing not switched on yet';
    const n = waiting + (waiting === 1 ? ' change' : ' changes');
    if (waiting && sstate.why === 'trip_full') return 'This trip is full on the server · ' + n + ' kept on this phone only';
    if (waiting && sstate.why === 'locked') return 'The server did not accept this phone · ' + n + ' not sent. Reload the page';
    if (waiting && /^(http_5|slow_down|server)/.test(sstate.why || '')) return 'The server refused · ' + n + ' waiting. Reload to try again';
    if (waiting) return 'Saved on this phone · ' + n + ' waiting for signal';
    if (sstate.ok) return 'Saved and sent · ' + new Date(sstate.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return 'Saved on this phone';
  }
  function paintPill() { const el = document.getElementById('spill'); if (el) el.textContent = pillText(); }
  async function syncState() {
    if (!canSync() || sbusy) return;
    sbusy = true; sfails = 0; sbusyAt = Date.now(); paintPill(); setTimeout(paintPill, 6500);
    let changed = false;
    try {
      await phReady;
      if (Object.keys(store.meta).some(k => store.meta[k].d && k.startsWith('sched|'))) { // hear the other phone's changes to the days first, so both sets of edits are kept
        let more = true;
        while (more) { const j = await api(STATE, 60000, { since: store.seq, changes: [] }); (j.entries || []).forEach(e => { if (take(e)) changed = true; }); store.seq = j.seq; more = !!j.more; }
      }
      const dirty = Object.keys(store.meta).filter(k => store.meta[k].d && valueOf(k) !== undefined);
      const small = dirty.filter(k => !k.startsWith('photo|'));
      const batches = [small].concat(dirty.filter(k => k.startsWith('photo|')).map(k => [k])); // photos go one at a time
      for (const keys of batches) {
        const sentAt = {}; keys.forEach(k => { sentAt[k] = store.meta[k].t; });
        let changes = keys.map(k => ({ k, v: valueOf(k), t: store.meta[k].t, by: store.dev })), more = true;
        while (more) {
          const j = await api(STATE, 60000, { since: store.seq, changes });
          changes = [];
          (j.entries || []).forEach(e => { if (take(e)) changed = true; });
          store.seq = j.seq; more = !!j.more;
        }
        keys.forEach(k => { if (store.meta[k] && store.meta[k].t === sentAt[k]) { store.meta[k].d = 0; if (k.startsWith('sched|')) delete store.sbase[k.slice(6)]; } });
        save();
      }
      sstate = { ok: true, at: Date.now(), why: '' };
    } catch (e) { sstate = { ok: false, at: sstate.at, why: e.code || 'offline' }; }
    sbusy = false; save();
    if (sstate.ok && Object.keys(store.meta).some(k => store.meta[k].d && k.startsWith('sched|'))) { clearTimeout(syncTimer); syncTimer = setTimeout(() => syncState(), 400); } // a merged day still has to be sent
    const typing = document.activeElement && /TEXTAREA|INPUT/.test(document.activeElement.tagName);
    if (changed && !typing && !draft) render(true); else paintPill();
  }

  let jmsg = {};
  const jopen = {};
  function renderJournal() {
    let h = `<h1>Journal</h1><p class="small">What really happened, newest first.${canSync() ? ' Notes, photos and tracks are shared with the other phone.' : ' Notes, photos and tracks are kept on this phone only.'}</p>`;
    if (canSync() && !OWN) h += `<div class="card" id="gbox">${gBox()}</div>`;
    const last = Math.min(todayIdx, N - 1);
    for (let s = last; s >= 0; s--) {
      const d = day(s), tr = store.tracks[d.date] || [], gw = (store.garmin.byDate[d.date] || []).slice().sort((a, b) => String(a.start || a.startUtc || '').localeCompare(String(b.start || b.startUtc || ''))), ph = store.photos[d.date] || [], done = doneSet(d);
      const th = things(d), nd = th.filter(x => done[x.name]).length;
      h += `<div class="card" id="j${s}"><div class="row spread"><div class="grow"><span class="eyebrow small">${esc(dlabel(d.date))}${s === todayIdx && inTrip ? ' · today' : ''}</span><br><b>${esc(title(d))}</b></div>
        ${th.length && (nd || (s === todayIdx && inTrip)) ? `<span class="pill plain">${nd} of ${th.length} ticked</span>` : ''}</div>
        <div class="small">Planned: ${modeBits(d).join('  ') || 'nothing measured'}</div>`;
      gw.forEach(t => { h += trackCard(t, d, `<span class="pill">Garmin · ${esc(String(t.type).replace(/_/g, ' '))}</span>`); });
      tr.forEach((t, k) => { h += trackCard(t, d, `<button class="btn-small" data-deltrack="${d.date}|${t.id}" aria-label="Remove track ${esc(t.name)}">Remove</button>`); });
      if (ph.length) h += `<div class="photos">${ph.map((p, k) => `<figure><img src="${phSrc(p)}" alt="Photo ${k + 1} from ${esc(dlabel(d.date))}"><button data-delphoto="${d.date}|${p.id}" aria-label="Remove photo ${k + 1}">×</button></figure>`).join('')}</div>`;
      const hasNote = !!store.notes[d.date] || jopen[d.date];
      if (hasNote) h += `<label class="small" for="n${s}">Note</label><textarea id="n${s}" data-note="${d.date}" placeholder="A line about the day">${esc(store.notes[d.date] || '')}</textarea>`;
      h += `<div class="row wrap">${hasNote ? '' : `<button class="btn-small" data-jnote="${d.date}" data-jn="${s}">Add a note</button>`}<span class="btn btn-small filebtn">Add photos<input type="file" id="p${s}" accept="image/*" multiple data-photo="${d.date}" aria-label="Add photos for ${esc(dlabel(d.date))}"></span></div>
        ${jmsg[d.date] ? `<p class="small" role="status">${esc(jmsg[d.date])}</p>` : ''}</div>`;
    }
    view.innerHTML = h;
    if (canSync() && !OWN && !gstate.busy && Date.now() - store.garmin.last > 60 * 60 * 1000 && !(store.garmin.wait > Date.now()) && !gstate.msg) syncGarmin();
  }
  function parseGpx(text, fname) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    let nodes = Array.from(doc.getElementsByTagName('trkpt'));
    if (!nodes.length) nodes = Array.from(doc.getElementsByTagName('rtept'));
    if (nodes.length < 2) return null;
    const pts = nodes.map(n => {
      const e = n.getElementsByTagName('ele')[0], t = n.getElementsByTagName('time')[0];
      return { c: [parseFloat(n.getAttribute('lat')), parseFloat(n.getAttribute('lon'))], e: e ? parseFloat(e.textContent) : null, t: t ? Date.parse(t.textContent) : null };
    }).filter(p => isFinite(p.c[0]) && isFinite(p.c[1]));
    let dist = 0, gain = 0, ref = null;
    for (let i = 1; i < pts.length; i++) dist += hav(pts[i - 1].c, pts[i].c);
    for (const p of pts) { // count a climb only once it passes 3 m, to ignore GPS jitter
      if (p.e == null || !isFinite(p.e)) continue;
      if (ref == null) ref = p.e; else if (p.e - ref >= 3) { gain += p.e - ref; ref = p.e; } else if (ref - p.e >= 3) ref = p.e;
    }
    const ts = pts.filter(p => p.t), secs = ts.length > 1 ? (ts[ts.length - 1].t - ts[0].t) / 1000 : 0;
    const pick = (n) => { const o = []; for (let i = 0; i < n; i++) o.push(pts[Math.round(i * (pts.length - 1) / (n - 1))]); return o; };
    const nm = doc.getElementsByTagName('name')[0];
    return { name: (nm && nm.textContent.trim()) || fname.replace(/\.gpx$/i, ''), km: Math.round(dist * 10) / 10, gain: Math.round(gain), secs: Math.round(secs),
      prof: pick(60).map(p => p.e).filter(e => e != null && isFinite(e)).map(e => Math.round(e)), pts: pick(Math.min(150, pts.length)).map(p => [+p.c[0].toFixed(5), +p.c[1].toFixed(5)]) };
  }
  function shrink(file) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const k = Math.min(1, 640 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        res(c.toDataURL('image/jpeg', 0.72));
      };
      img.onerror = () => { URL.revokeObjectURL(url); rej(); };
      img.src = url;
    });
  }

  // ── Tabs and events ──────────────────────────────────
  const TABS = { today: renderToday, plan: renderPlan, map: renderMap, journal: renderJournal };
  let tab = 'today';
  function render(keepScroll) {
    ready = true;
    { const t0 = document.getElementById('toast'); if (t0 && t0.dataset.at !== tab + '|' + shown) t0.remove(); }
    if (!OWN) try { localStorage.setItem('tripnext-home-name', (TRIP.name || 'Your own trip') + ' · ' + dlabel(TRIP.days[0].date) + ' to ' + dlabel(TRIP.days[N - 1].date)); } catch (e) {}
    const y = view.scrollTop;
    document.querySelectorAll('#tabs a').forEach(a => { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    TABS[tab]();
    view.scrollTop = keepScroll ? y : 0;
  }
  function route() {
    const t = (location.hash || '').slice(1);
    const nt = TABS[t] ? t : 'today';
    if (draft && nt !== 'plan') { endDraft(); planChanged(true); } // leaving Plan drops an unfinished move
    if (nt !== 'today') editing = false;
    tab = nt; render(false);
    if (tab === 'plan' && !draft) { const el = document.getElementById('d' + todayIdx); if (el) el.scrollIntoView({ block: 'start' }); }
  }
  function go(t) { if (location.hash === '#' + t) route(); else location.hash = t; }
  window.addEventListener('hashchange', route);

  view.addEventListener('click', e => { // on the way to Claude: put the phrase on the clipboard, ready to paste on the sign-in page
    const a = e.target.closest('#tcgo'); if (!a || !navigator.clipboard) return;
    navigator.clipboard.writeText(a.dataset.phrase).then(() => { const m = document.getElementById('cmsg'); if (m) m.textContent = 'Phrase copied, ready to paste.'; }, () => {});
  });
  view.addEventListener('click', e => { // hand the route over as a GPX file made from the copy kept on the phone, with its proper type
    const a = e.target.closest('a[data-route]'); if (!a) return;
    const text = routeText[a.dataset.route]; if (!text) return; // not loaded: the plain link does the job
    e.preventDefault();
    const url = URL.createObjectURL(new Blob([text], { type: 'application/gpx+xml' })), l = document.createElement('a');
    l.href = url; l.download = a.dataset.route; document.body.appendChild(l); l.click(); l.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  });
  view.addEventListener('click', e => {
    const b = e.target.closest('button, circle');
    if (!b) return;
    const ds = b.dataset;
    if (b.id === 'eopen' || b.id === 'eopen2') { editing = true; equery = ''; render(false); }
    else if (b.id === 'edone') { editing = false; equery = ''; render(false); }
    else if (b.id === 'erevert') { const d = day(shown); keepBase(dk(d.src)); ['sched', 'camp', 'eve'].forEach(k => { if (store.ed[k][dk(d.src)] !== undefined) { delete store.ed[k][dk(d.src)]; touch(k + '|' + dk(d.src)); } }); save(); planChanged(true); }
    else if (ds.jnote != null) { jopen[ds.jnote] = true; render(true); const el = document.getElementById('n' + ds.jn); if (el) el.focus(); }
    else if (b.id === 'efbtn') { efOpen = !efOpen; document.getElementById('econtrols').innerHTML = addControls(); }
    else if (ds.efilter != null || ds.eisland != null || ds.esort != null) {
      if (ds.efilter != null) efilter = ds.efilter; if (ds.eisland != null) eisland = ds.eisland; if (ds.esort != null) esort = ds.esort;
      document.getElementById('econtrols').innerHTML = addControls(); document.getElementById('eresults').innerHTML = addResults(day(shown));
    }
    else if (ds.eadd != null) { const d = day(shown); setStops(d, d.acts.map(a => a.id).concat(ds.eadd)); }
    else if (ds.erm != null) { const d = day(shown), ids = d.acts.map(a => a.id); ids.splice(+ds.erm, 1); setStops(d, ids); }
    else if (ds.eup != null || ds.edown != null) { const d = day(shown), ids = d.acts.map(a => a.id), i = +(ds.eup != null ? ds.eup : ds.edown), j = ds.eup != null ? i - 1 : i + 1; [ids[i], ids[j]] = [ids[j], ids[i]]; setStops(d, ids); }
    else if (ds.ecamp != null) { const d = day(shown); if (+ds.ecamp !== d.campIdx) setKey('camp', dk(d.src), +ds.ecamp); } // tapping the one already chosen changes nothing (it may be one kept from another region)
    else if (ds.eeve != null) { const t = day(shown + 1); setKey('eve', dk(t.src), !t.eve); } // the planner keeps this on the day being driven to
    else if (ds.tmode != null) { store.tmode = ds.tmode; save(); readEngine(); render(true); }
    else if (ds.wsize != null) { const mid = win.a + win.n / 2; win.n = +ds.wsize; win.a = Math.round(mid - win.n / 2); paintLoad(); }
    else if (ds.wmove != null) { win.a += +ds.wmove; paintLoad(); }
    else if (ds.wgrow != null) { win.n += +ds.wgrow; paintLoad(); }
    else if (b.id === 'whard') hardest();
    else if (ds.topen != null) window.TRIPS.open(ds.topen);
    else if (b.id === 'tmenu') window.TRIPS.menu();
    else if (b.id === 'tshare') { shareOpen = !shareOpen; render(true); if (shareOpen) view.scrollTop = 0; }
    else if (b.id === 'tclaude') { claudeOpen = !claudeOpen; render(true); const el = document.getElementById('tclaude'); if (el) el.focus(); }
    else if (b.id === 'tmcp') { const m = document.getElementById('cmsg'); (navigator.clipboard ? navigator.clipboard.writeText(window.TRIPS.mcp) : Promise.reject()).then(() => { m.textContent = 'Copied.'; }, () => { m.textContent = 'Press and hold the address to copy it.'; }); }
    else if (b.id === 'tinvite') { const url = window.TRIPS.link(b.dataset.phrase || TRIP.phrase), msg = document.getElementById('tmsg');
      if (navigator.share) navigator.share({ title: TRIP.name, text: 'Join our trip in Trip companion', url }).catch(() => {});
      else if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => { msg.textContent = 'Link copied.'; }, () => { msg.textContent = url; }); else msg.textContent = url; }
    else if (b.id === 'ovbook' || b.id === 'ovsum' || b.id === 'ovload') { const k = { ovbook: 'book', ovsum: 'sum', ovload: 'load' }[b.id]; ovOpen = ovOpen === k ? '' : k; render(true); }
    else if (ds.jump != null) { const k = +ds.jump; open[k] = true; ovOpen = ''; render(true); const el = document.getElementById('d' + k); if (el) el.scrollIntoView({ block: 'start' }); }
    else if (ds.ebooked != null) setKey('booked', ds.ebooked, !(ACT[ds.ebooked] || {}).booked);
    else if (b.id === 'cnew') { cform = { types: ['hike'], zone: day(shown).zone || (day(shown).acts[0] || {}).zone || ZONES.order[0] }; render(true); const f = document.getElementById('cform'); if (f) f.scrollIntoView({ block: 'start' }); }
    else if (ds.ctype != null) { readForm(); const t = cform.types = cform.types || [], i = t.indexOf(ds.ctype); if (i < 0) t.push(ds.ctype); else t.splice(i, 1); b.setAttribute('aria-pressed', i < 0); }
    else if (b.id === 'ccancel') { cform = null; render(true); }
    else if (b.id === 'csave') {
      readForm(); const c = cform; if (!c.name) { document.getElementById('cf-name').focus(); return; }
      const isNew = !c.id, id = c.id || 'custom-' + Date.now();
      const obj = { id, name: c.name, zone: c.zone, baseZone: c.zone, types: c.types && c.types.length ? c.types : ['hike'], dist: c.dist, gain: c.gain, actHrs: c.actHrs, notes: c.notes, link: c.link, hard: c.gain > 800 || c.actHrs > 8, isCustom: true };
      cform = null; store.ed.custom[id] = obj; touch('custom|' + id);
      if (isNew) { const d = day(shown); setStops(d, d.acts.map(a => a.id).concat(id)); } else { save(); planChanged(true); }
    }
    else if (ds.cedit != null) { const a = (buildState().customActivities || []).find(x => x.id === ds.cedit); if (a) { cform = clone(a); render(true); const f = document.getElementById('cform'); if (f) f.scrollIntoView({ block: 'start' }); } }
    else if (ds.cdel != null) { if (confirm('Delete this place of your own? It also comes off any day it is on.')) { for (let i = 0; i < N; i++) { const l = schedOf(dk(i)); if (l.includes(ds.cdel)) setKey('sched', dk(i), l.filter(x => x !== ds.cdel)); } store.ed.custom[ds.cdel] = null; touch('custom|' + ds.cdel); save(); planChanged(true); } }
    else if (b.id === 'prev') { shown--; render(false); }
    else if (b.id === 'next') { shown++; render(false); }
    else if (b.id === 'back') { shown = todayIdx; render(false); }
    else if (b.id === 'undo') { const dt = day(shown).date, names = Object.keys(store.done[dt] || {}); delete store.done[dt]; names.forEach(n => touch('done|' + dt + '|' + n)); save(); render(true); }
    else if (ds.done != null) { const dt = day(shown).date, m = store.done[dt] = store.done[dt] || {}; if (m[ds.done]) delete m[ds.done]; else m[ds.done] = true; touch('done|' + dt + '|' + ds.done); save(); if (ENG && dt === todayIso) readEngine(); render(true); }
    else if (ds.open != null) { open[ds.open] = !open[ds.open]; render(true); }
    else if (ds.prm != null) { // remove a stop straight from the Plan list, with a way back
      const [ps, pi] = ds.prm.split('|').map(Number), d = day(ps), ids = d.acts.map(a => a.id), gone = d.acts[pi]; if (!gone) return;
      const key = dk(d.src), had = store.ed.sched[key]; ids.splice(pi, 1); setStops(d, ids);
      const said = (document.getElementById('toast') || {}).textContent || ''; // a campsite may have been cleared by the change
      toast('Removed ' + short(gone.name) + ' from ' + dlabel(d.date) + '.' + (said ? ' ' + said : ''), 9000, 'Undo', () => { setKey('sched', key, had); }); }
    else if (ds.pup != null || ds.pdown != null) { const [ps, i] = (ds.pup != null ? ds.pup : ds.pdown).split('|').map(Number), d = day(ps), ids = d.acts.map(a => a.id), j = ds.pup != null ? i - 1 : i + 1; if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; setStops(d, ids); }
    else if (ds.pabout != null) { const [ps, i] = ds.pabout.split('|').map(Number), a = day(ps).acts[i]; if (a) { const k = ps + '|' + a.id; aboutOpen[k] = !aboutOpen[k]; render(true); } }
    else if (ds.pnight != null) { campOpen[ds.pnight] = !campOpen[ds.pnight]; render(true); }
    else if (ds.pcamp != null) { const [ps, i] = ds.pcamp.split('|').map(Number), d = day(ps); campOpen[ps] = false; if (i !== d.campIdx) setKey('camp', dk(d.src), i); else render(true); }
    else if (ds.padd != null) { shown = +ds.padd; editing = true; equery = ''; go('today'); }
    else if (ds.go != null) { shown = +ds.go; if (draft) { endDraft(); planChanged(true); } go('today'); }
    else if (b.id === 'move') { if (!canEdit()) return; nightWas = {}; for (let q = 0; q < N; q++) { const x = day(q); nightWas[x.src] = x.camp ? x.camp.name : ''; } ENG.draft.start(); readDraft(); readEngine(); render(false); }
    else if (ds.up != null || ds.down != null) { ENG.draft.move(+(ds.up != null ? ds.up : ds.down), ds.up != null ? -1 : 1); readDraft(); readEngine(); render(true); }
    else if (ds.pin != null) { ENG.draft.pin(+ds.pin); readDraft(); readEngine(); render(true); }
    else if (b.id === 'lock') { // the new order, and the campsite choices exactly as the planner would carry them
      const res = ENG.draft.result(), o = draft.slice(); endDraft();
      store.order = o.every((v, i) => v === i) ? null : o; touch(ORDER_KEY);
      const st = buildState();
      for (let p = 0; p < N; p++) { const want = res.selectedCamp['day-' + p], have = st.selectedCamp['day-' + p];
        if (want !== have) { const key = dk(o[p]); store.ed.camp[key] = want === undefined ? null : want; touch('camp|' + key); } }
      save(); planChanged(true); render(false); }
    else if (b.id === 'discard') { endDraft(); planChanged(true); render(false); }
    else if (b.id === 'reset') {
      let res = null;
      try { ENG.draft.start(); const L = ENG.draft.order().length, cur = lockedOrder(), inv = []; for (let q = 0; q < L; q++) inv[cur[q]] = q;
        if (inv.length === L && inv.every(v => v != null)) { ENG.draft.set(inv); res = ENG.draft.result(); } } catch (e) { res = null; }
      endDraft();
      store.order = null; touch(ORDER_KEY);
      if (res) { const st = buildState();
        for (let q = 0; q < N; q++) { const want = res.selectedCamp['day-' + q], have = st.selectedCamp['day-' + q];
          if (want !== have) { const key = dk(q); store.ed.camp[key] = want === undefined ? null : want; touch('camp|' + key); } } }
      save(); planChanged(true); render(false); }
    else if (b.id === 'mplaces') { showPlaces = !showPlaces; place = null; render(true); }
    else if (ds.mfilter != null) { efilter = ds.mfilter; render(true); }
    else if (ds.place != null) { place = ds.place; render(true); }
    else if (ds.madd != null) { const d = day(picked == null ? todayIdx : picked); if (!d.acts.some(a => a.id === ds.madd)) setStops(d, d.acts.map(a => a.id).concat(ds.madd)); place = null; }
    else if (ds.zoom) { zoom = ds.zoom; render(true); }
    else if (ds.pick != null) { picked = +ds.pick; render(true); }
    else if (ds.step) { picked = (picked == null ? todayIdx : picked) + (+ds.step); render(true); }
    else if (b.id === 'gsync') { gstate.msg = ''; store.garmin.wait = 0; syncGarmin(); } // a tap always asks the server, which knows whether Garmin's wait still applies
    else if (ds.deltrack) { const [dt, id] = ds.deltrack.split('|'); store.tracks[dt] = store.tracks[dt].filter(t => t.id !== id); touch('track|' + dt + '|' + id); save(); render(true); }
    else if (ds.delphoto) { const [dt, id] = ds.delphoto.split('|'); store.photos[dt] = store.photos[dt].filter(t => t.id !== id); phDel(id); touch('photo|' + dt + '|' + id); save(); render(true); }
  });
  view.addEventListener('input', e => {
    if (e.target.dataset && e.target.dataset.unote != null) { const id = e.target.dataset.unote; store.ed.unote[id] = e.target.value; touch('unote|' + id); save(); if (ACT[id]) ACT[id].my = e.target.value; clearTimeout(planTimer); planTimer = setTimeout(() => { if (ENG) { try { const st = buildState(); ENG.load(st); if (!draft) shareFull(st); } catch (x) {} } }, 1500); return; }
    if (e.target.id === 'eq') { equery = e.target.value; const box = document.getElementById('eresults'); if (box) box.innerHTML = addResults(day(shown)); return; }
    const dt = e.target.dataset && e.target.dataset.note;
    if (dt) { store.notes[dt] = e.target.value; touch('note|' + dt); save(); }
  });
  view.addEventListener('toggle', e => { if (e.target.dataset && e.target.dataset.tw) tOpen[e.target.dataset.tw] = e.target.open; }, true);
  view.addEventListener('change', e => {
    const el = e.target, ds = el.dataset || {};
    if (ds.tstart && /^\d\d:\d\d$/.test(el.value)) { startAt[ds.tstart] = el.value; const a = day(shown).acts.find(x => x.id === ds.tstart), tb = el.closest('details').querySelector('tbody'); if (a && a.t && tb) tb.innerHTML = timesRows(a); }
    if (ds.gpx && el.files[0]) {
      const f = el.files[0], r = new FileReader();
      r.onload = () => {
        let t = null; try { t = parseGpx(String(r.result), f.name); } catch (err) {}
        if (!t) jmsg[ds.gpx] = 'That file has no track in it. Export the activity from Garmin Connect as GPX and try again.';
        else { t.id = newId(); (store.tracks[ds.gpx] = store.tracks[ds.gpx] || []).push(t); touch('track|' + ds.gpx + '|' + t.id); jmsg[ds.gpx] = save() ? 'Track added.' : 'Track added, but this phone has no room left to keep it.'; }
        render(true);
      };
      r.readAsText(f);
    }
    if (ds.photo && el.files.length) {
      const files = Array.from(el.files).slice(0, 12);
      Promise.all(files.map(f => shrink(f).catch(() => null))).then(urls => {
        const ok = urls.filter(Boolean);
        const made = ok.map(() => ({ id: newId() }));
        store.photos[ds.photo] = (store.photos[ds.photo] || []).concat(made);
        Promise.all(made.map((x, i) => phPut(x, ok[i]))).then(kept => {
          made.forEach(x => touch('photo|' + ds.photo + '|' + x.id));
          jmsg[ds.photo] = !ok.length ? 'Those files could not be read as photos.' : save() && kept.every(Boolean) ? ok.length + (ok.length === 1 ? ' photo added.' : ' photos added.') : 'Photos added, but this phone has no room left to keep them. Remove a few.';
          render(true);
        });
      });
    }
  });

  route();
  if (canSync()) {
    syncState().then(giveWalks);
    setInterval(() => { if (document.visibilityState === 'visible') syncState(); }, 60000);
    window.addEventListener('online', () => syncState());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncState(); });
  }
  } // main

  // ── Opening a trip ───────────────────────────────────
  // Two kinds of trip. The one built into this copy is stored encrypted in data.js and opened with its
  // passphrase. A trip started in the app has a phrase of four words and a number; the phrase becomes the
  // trip's id and its key on the sync server, where each trip's entries are kept apart from every other's.
  const PASS_KEY = 'tripnext-pass', CUR_KEY = 'tripnext-current', TRIPS_KEY = 'tripnext-trips';
  const SYNC = 'https://trip-companion-sync-k7q2.onrender.com';
  const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const tidy = s => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const hex = buf => Array.from(new Uint8Array(buf)).map(x => x.toString(16).padStart(2, '0')).join('');
  const ls = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} }, del: k => { try { localStorage.removeItem(k); } catch (e) {} } };
  const esc0 = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tripList = () => { try { return JSON.parse(ls.get(TRIPS_KEY) || '[]'); } catch (e) { return []; } };
  const linkFor = phrase => location.origin + location.pathname + '#join=' + tidy(phrase).replace(/ /g, '-');
  window.TRIPS = {
    mcp: SYNC + '/mcp', list: tripList, hasHome: () => !!ls.get(PASS_KEY), link: linkFor,
    open: id => { if (id) ls.set(CUR_KEY, id); else ls.del(CUR_KEY); location.hash = ''; location.reload(); },
    menu: () => { ls.set(CUR_KEY, 'menu'); location.hash = ''; location.reload(); }
  };
  async function baseKey(pass) { return crypto.subtle.importKey('raw', new TextEncoder().encode(tidy(pass)), 'PBKDF2', false, ['deriveKey', 'deriveBits']); }
  const bitsOf = (base, salt, n) => crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 250000, hash: 'SHA-256' }, base, n).then(hex);
  async function unlock(pass) {
    const E = window.TRIP_ENC, base = await baseKey(pass);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(E.salt), iterations: E.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(E.iv) }, key, b64(E.ct));
    // A second value from the same passphrase proves to the sync server that this phone may ask for workouts.
    window.TRIP_SYNC_TOKEN = await bitsOf(base, 'trip-companion-sync-v1', 256);
    return JSON.parse(new TextDecoder().decode(plain));
  }
  async function derive(phrase) { const base = await baseKey(phrase); return { id: await bitsOf(base, 'trip-companion-id-v1', 128), token: await bitsOf(base, 'trip-companion-sync-v1', 256) }; }
  async function call(path, token, body) { // the free server sleeps when idle, so keep trying for a while
    const until = Date.now() + 90000;
    for (;;) {
      try {
        const r = await fetch(SYNC + path, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
        const j = await r.json().catch(() => ({}));
        if (r.status === 502 || r.status === 503) throw new TypeError('waking');
        if (!r.ok) { const e = new Error(j.message || ''); e.code = j.error || 'http_' + r.status; throw e; }
        return j;
      } catch (e) {
        if (!(e instanceof TypeError) || Date.now() > until || navigator.onLine === false) throw e;
        const m = document.getElementById('smsg'); if (m) m.textContent = 'The server is waking up. This can take a minute…';
        await new Promise(r => setTimeout(r, 5000));
      }
    }
  }
  function makeTrip(base, t) { // a trip in the shape the app expects, before the planner's rules have filled the days in
    const c = base.tripConfig, days = [], [y, m, d] = c.startDate.split('-').map(Number);
    for (let i = 0; i < c.numDays; i++) {
      const dt = new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10);
      days.push({ i, date: dt, fly: i === c.numDays - 1, acts: [], zone: null, camp: null, drive: 0, ferry: 0, total: 0, gain: 0, km: 0, level: 0, hol: null, from: null, stops: [] });
    }
    return { cfg: c, days, state: base, gen: 1, id: t.id, name: c.tripName || t.name || 'Trip', phrase: t.phrase, me: t.me || '', copied: new Date().toISOString() };
  }
  async function openOwn(t) { // t: { id, phrase, name, me }
    const d = await derive(t.phrase);
    let base = null; try { base = JSON.parse(ls.get('tripnext-base-' + d.id) || 'null'); } catch (e) {}
    if (!base) {
      let since = 0, more = true;
      while (more && !base) { const j = await call('/t/' + d.id + '/state', d.token, { since, changes: [] }); const e = (j.entries || []).find(x => x.k === 'base'); if (e) base = e.v; since = j.seq; more = !!j.more; }
      if (!base || !base.tripConfig) { const e = new Error(''); e.code = 'no_trip'; throw e; }
      ls.set('tripnext-base-' + d.id, JSON.stringify(base));
    }
    const rec = { id: d.id, phrase: tidy(t.phrase), name: base.tripConfig.tripName || 'Trip', me: t.me || '' };
    ls.set(TRIPS_KEY, JSON.stringify(tripList().filter(x => x.id !== d.id).concat(rec))); ls.set(CUR_KEY, d.id);
    window.TRIP_SYNC_TOKEN = d.token; window.TRIP = makeTrip(base, rec);
    document.getElementById('tabs').hidden = false; main();
  }
  const WORDS = 'able acid aged also area army away baby back ball band bank base bath bear beat been beer bell belt best bill bird blow blue boat body bomb bond bone book boom born boss both bowl bulk burn bush busy cafe cake call calm came camp card care case cash cast cell chat chip city club coal coat code cold come cook cool cope copy core cost crew crop dark data date dawn days dead deal dean dear debt deep deny desk dial diet disc disk does done door dose down draw drew drop drug dual duke dust duty each earn ease east easy edge else even ever evil exit face fact fail fair fall farm fast fate fear feed feel feet fell felt file fill film find fine fire firm fish five flat flow food foot ford form fort four free from fuel full fund gain game gate gave gear gene gift girl give glad goal goes gold golf gone good grew grey grow gulf hair half hall hand hang hard harm hate have head hear heat held hell help here hero high hill hire hold hole holy home hope host hour huge hung hunt hurt idea inch into iron item jack jane jean john join jump jury just keen keep kent kept kick kind king knee knew know lack lady laid lake land lane last late lead left less life lift like line link list live load loan lock logo long look lord lose loss lost love luck made mail main make male many mark mass matt meal mean meat meet menu mere mike mile milk mill mind mine miss mode mood moon more most move much must name navy near neck need news next nice nick nine none nose note okay once only onto open oral over pace pack page paid pain pair palm park part pass past path peak pick pink pipe plan play plot plug plus poll pool poor port post pull pure push race rail rain rank rare rate read real rear rely rent rest rice rich ride ring rise risk road rock role roll roof room root rose rule rush ruth safe said sake sale salt same sand save seat seed seek seem seen self sell send sent ship shop shot show shut sick side sign site size skin slip slow snow soft soil sold sole some song soon sort soul spot star stay step stop such suit sure take tale talk tall tank tape task team tech tell tend term test text than that them then they thin this thus till time tiny told toll tone tony took tool tour town tree trip true tune turn twin type unit upon used user vary vast very vice view vote wage wait wake walk wall want ward warm wash wave ways weak wear week well went were west what when whom wide wife wild will wind wine wing wire wise wish with wood word wore work yard yeah year your zero zone'.split(' ').filter(w => !/^(dead|evil|hell|hate|bomb|drug|sick|pain|harm|hurt|debt|fail|jack|jane|jean|john|kent|matt|mike|nick|ruth|tony|dean|duke|lord|lady|girl|male|wife|baby|army|navy|kick|poor|weak|fear|lose|loss|lost|deny|burn|risk)$/.test(w));
  function newPhrase() { const r = new Uint32Array(5); crypto.getRandomValues(r); return [0, 1, 2, 3].map(i => WORDS[r[i] % WORDS.length]).join(' ') + ' ' + (100 + r[4] % 900); }
  const field = 'font:inherit;min-height:46px;padding:0 12px;border-radius:10px;border:1px solid var(--line);background:var(--ground);color:var(--ink);width:100%;box-sizing:border-box';
  const AIRPORTS = [['AKL', 'Auckland'], ['WLG', 'Wellington'], ['CHC', 'Christchurch'], ['ZQN', 'Queenstown']];
  function startScreen(o) { // o: { msg, join (a phrase from an invite link), form ('new') }
    o = o || {};
    const v = document.getElementById('view'), list = tripList(), home = !!ls.get(PASS_KEY);
    document.getElementById('tabs').hidden = true;
    let h = `<h1>Trip companion</h1>`;
    if (o.done) {
      h += `<div class="card"><h2>${esc0(o.done.name)} is ready</h2><p>This is the trip's phrase. Anyone who has it can see and change the trip, so share it only with the people coming.</p>
        <p style="font-size:1.3em"><b style="user-select:all">${esc0(o.done.phrase)}</b></p><p class="small">Send this link to bring someone in. They will be asked for their name.</p>
        <p class="small" style="word-break:break-all;user-select:all">${esc0(linkFor(o.done.phrase))}</p>
        <button id="sshare" class="btn-small">Share the invite link</button><button id="sgo" class="btn-main">Open the trip</button><p class="small" role="status" id="smsg"></p></div>`;
    } else if (o.form === 'new') {
      let today = new Date().toISOString().slice(0, 10); try { today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date()); } catch (e) {}
      h += `<form id="snew" class="card"><h2>Start a new trip</h2>
        <label class="small" for="n-name">Trip name</label><input id="n-name" style="${field}" maxlength="40" value="New Zealand road trip" required>
        <label class="small" for="n-me">Your name</label><input id="n-me" style="${field}" maxlength="30" autocomplete="given-name" required>
        <label class="small" for="n-start">First day</label><input id="n-start" type="date" style="${field}" value="${today}" required>
        <label class="small" for="n-days">Number of days, counting the day you fly home</label><input id="n-days" type="number" min="2" max="120" value="21" style="${field}" required>
        <label class="small" for="n-in">Where the trip starts</label><select id="n-in" style="${field}">${AIRPORTS.map(a => `<option value="${a[0]}">${a[1]}</option>`).join('')}</select>
        <label class="small" for="n-out">Where you fly home from</label><select id="n-out" style="${field}">${AIRPORTS.map(a => `<option value="${a[0]}" ${a[0] === 'CHC' ? 'selected' : ''}>${a[1]}</option>`).join('')}</select>
        <label class="small" for="n-flight">Flight home leaves at (optional)</label><input id="n-flight" type="time" style="${field}">
        <label class="row" style="gap:10px"><input id="n-sc" type="checkbox" style="width:22px;height:22px"> <span>The van is certified self-contained</span></label>
        <button class="btn-main" type="submit">Create the trip</button><button type="button" id="sback">Back</button><p class="small" role="status" id="smsg"></p></form>`;
    } else {
      if (o.msg) h += `<p class="note" role="status">${esc0(o.msg)}</p>`;
      if (home || list.length) h += `<div class="card"><h2>Trips on this phone</h2>${home ? `<button class="btn-main" data-sopen="">${esc0(ls.get('tripnext-home-name') || 'Your own trip')}</button>` : ''}${list.map(t => `<button class="${home ? 'btn-small' : 'btn-main'}" data-sopen="${esc0(t.id)}">${esc0(t.name)}</button>`).join('')}</div>`;
      h += `<form id="sjoin" class="card"><h2>Join a trip</h2><p class="small">Type the trip's phrase, or open the invite link you were sent.</p>
        <label class="small" for="j-phrase">Trip phrase: four words and a number</label><input id="j-phrase" style="${field}" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="word word word word 123" value="${esc0(o.join || '')}" required>
        <label class="small" for="j-me">Your name</label><input id="j-me" style="${field}" maxlength="30" autocomplete="given-name" value="${esc0(o.me || '')}">
        <button class="btn-main" type="submit">Join</button><p class="small" role="status" id="smsg"></p></form>
        <div class="card"><h2>Start a new trip</h2><p class="small">Set the dates and where you start and finish, then build the days from the planner's list of walks, paddles and campsites. You get a phrase to share with whoever is coming.</p><button id="snewgo" class="btn-main">Start a new trip</button></div>`;
    }
    v.innerHTML = h; v.scrollTop = 0;
    const say = t => { const m = document.getElementById('smsg'); if (m) m.textContent = t; };
    const why = e => e.code === 'no_trip' ? 'No trip has that phrase. Check the words and the number.' : e.code === 'locked' ? 'That phrase did not open the trip.' : e.code === 'slow_down' || e.code === 'full' ? (e.message || 'The server is busy. Try again later.') : 'Could not reach the server. Check the signal and try again.';
    v.querySelectorAll('[data-sopen]').forEach(b => b.addEventListener('click', () => window.TRIPS.open(b.dataset.sopen)));
    const on = (id, ev, f) => { const el = document.getElementById(id); if (el) el.addEventListener(ev, f); };
    on('snewgo', 'click', () => startScreen({ form: 'new' }));
    on('sback', 'click', () => startScreen());
    on('sgo', 'click', () => window.TRIPS.open(o.done.id));
    on('sshare', 'click', () => { const url = linkFor(o.done.phrase);
      if (navigator.share) navigator.share({ title: o.done.name, text: 'Join our trip in Trip companion', url }).catch(() => {});
      else if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => say('Link copied.'), () => say('Copy the link above.')); else say('Copy the link above.'); });
    on('sjoin', 'submit', e => {
      e.preventDefault();
      const phrase = document.getElementById('j-phrase').value, me = document.getElementById('j-me').value.trim();
      if (!tidy(phrase)) return;
      say('Opening…');
      const builtIn = () => (window.TRIP_ENC ? unlock(phrase).then(t => { ls.set(PASS_KEY, tidy(phrase)); ls.del(CUR_KEY); window.TRIP = t; document.getElementById('tabs').hidden = false; main(); }) : Promise.reject(new Error('')));
      // The trip built into this copy opens without the server; anything else is looked up there.
      builtIn().catch(() => { if (!me) { say('Add your name so the others know who joined.'); return; } return openOwn({ phrase, me }).catch(e2 => say(why(e2))); });
    });
    on('snew', 'submit', async e => {
      e.preventDefault();
      const val = id => document.getElementById(id).value, city = c => (AIRPORTS.find(a => a[0] === c) || [])[1];
      const numDays = Math.max(2, Math.min(120, Math.round(+val('n-days') || 0))), name = val('n-name').trim() || 'Trip', me = val('n-me').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(val('n-start')) || !me) { say('Fill in your name and the first day.'); return; }
      const base = { tripConfig: { startDate: val('n-start'), numDays, arrivalAirport: val('n-in'), arrivalNote: 'Arrive ' + city(val('n-in')) + ': pick up campervan', flightTime: val('n-flight') || '', flightDest: '', startAirport: val('n-out'),
        camperNote: 'Return campervan in ' + city(val('n-out')), tripName: name, niTargetDays: Math.round(numDays * 18 / 44), selfContained: document.getElementById('n-sc').checked, lockedDays: {}, region: 'nz', timeZone: 'Pacific/Auckland' },
        scheduled: {}, driveEve: {}, selectedCamp: {}, customActivities: [], userNotes: {}, booked: {} };
      say('Creating the trip…');
      try {
        let phrase, d, made = false;
        for (let k = 0; k < 3 && !made; k++) { phrase = newPhrase(); d = await derive(phrase); try { made = !(await call('/t/' + d.id + '/start', d.token, {})).existed; } catch (x) { if (x.code !== 'taken') throw x; } }
        if (!made) throw new Error('');
        await call('/t/' + d.id + '/state', d.token, { since: 0, changes: [{ k: 'base', v: base, t: Date.now(), by: 'setup' }] });
        ls.set('tripnext-base-' + d.id, JSON.stringify(base));
        ls.set(TRIPS_KEY, JSON.stringify(tripList().concat({ id: d.id, phrase, name, me })));
        startScreen({ done: { id: d.id, phrase, name } });
      } catch (x) { say(why(x)); }
    });
  }
  function tryPass(pass) {
    unlock(pass).then(t => { window.TRIP = t; document.getElementById('tabs').hidden = false; main(); }).catch(() => { ls.del(PASS_KEY); startScreen(); });
  }
  (function boot() {
    if (!(window.crypto && crypto.subtle)) { document.getElementById('view').innerHTML = '<h1>Trip companion</h1><p>This browser is too old to open a trip safely. Try a current version of Chrome or Safari.</p>'; return; }
    const jm = /^#join=([a-z0-9-]{8,80})$/i.exec(location.hash || '');
    if (jm) { history.replaceState(null, '', location.pathname); return startScreen({ join: jm[1].replace(/-/g, ' ') }); }
    const cur = ls.get(CUR_KEY), rec = cur && tripList().find(t => t.id === cur);
    if (cur === 'menu') { ls.del(CUR_KEY); return startScreen(); }
    if (rec) return openOwn(rec).catch(() => startScreen({ msg: 'Could not open ' + rec.name + ' just now. Check the signal and try again.' }));
    if (window.TRIP) return main();
    const saved = window.TRIP_ENC && ls.get(PASS_KEY);
    if (saved) tryPass(saved); else startScreen();
  })();

  // A page left open keeps running old code. Ask the site which version is current and offer a refresh.
  const APP_VERSION = '58';
  function checkVersion() {
    if (location.protocol !== 'https:' || !/onrender\.com$/.test(location.hostname)) return;
    fetch('version.json?t=' + Date.now(), { cache: 'no-store' }).then(r => r.json()).then(j => {
      if (!j || String(j.version) === APP_VERSION || document.getElementById('newver')) return;
      const bar = document.createElement('button');
      bar.id = 'newver'; bar.className = 'btn-main'; bar.textContent = 'New version ready. Tap to refresh';
      bar.style.cssText = 'border-radius:0;width:100%;flex:none';
      bar.addEventListener('click', () => location.reload());
      document.getElementById('app').prepend(bar);
    }).catch(() => {});
  }
  checkVersion();
  setInterval(checkVersion, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });

  if ('serviceWorker' in navigator && location.protocol === 'https:' && /onrender\.com$/.test(location.hostname)) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
