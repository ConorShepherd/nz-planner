// Trip companion prototype. Works from the copy of the trip in data.js and
// never talks to the live planner. Everything you change is kept on this phone only.
(function () {
  'use strict';
  function main() {
  const TRIP = window.TRIP, COAST = window.COAST;
  const N = TRIP.days.length;
  const view = document.getElementById('view');

  // ── Saved on this phone ──────────────────────────────
  const KEY = 'tripnext-v1';
  let store = { done: {}, order: null, notes: {}, tracks: {}, photos: {}, garmin: { byDate: {}, last: 0 } };
  let canSave = true;
  try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s) store = Object.assign(store, s); } catch (e) { canSave = false; }
  if (!store.garmin || !store.garmin.byDate) store.garmin = { byDate: {}, last: 0 };
  // Things made before syncing existed get ids, so each can be sent on its own
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  if (!store.dev) store.dev = newId();
  if (!store.plan) store.plan = {};
  if (!store.meta) store.meta = {};
  if (!store.seq) store.seq = 0;
  Object.keys(store.photos).forEach(d => { store.photos[d] = store.photos[d].map(x => typeof x === 'string' ? { id: newId(), src: x } : x); });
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
  // Keys: done|date|stop, note|date, order, plan|day, track|date|id, photo|date|id
  function valueOf(k) {
    const [kind, d, ...rest] = k.split('|'), id = rest.join('|');
    if (kind === 'done') return (store.done[d] && store.done[d][id]) ? true : null;
    if (kind === 'note') return store.notes[d] || null;
    if (kind === 'order') return store.order || null;
    if (kind === 'plan') return store.plan[d] || null;
    if (kind === 'track') return (store.tracks[d] || []).find(t => t.id === id) || null;
    if (kind === 'photo') { const x = (store.photos[d] || []).find(t => t.id === id); return x ? x.src : null; }
    return null;
  }
  function applyValue(k, v) {
    const [kind, d, ...rest] = k.split('|'), id = rest.join('|');
    if (kind === 'done') { const m = store.done[d] = store.done[d] || {}; if (v) m[id] = true; else delete m[id]; }
    else if (kind === 'note') { if (v) store.notes[d] = v; else delete store.notes[d]; }
    else if (kind === 'order') store.order = Array.isArray(v) && v.length === N ? v : null;
    else if (kind === 'plan') { if (v) store.plan[d] = v; else delete store.plan[d]; }
    else if (kind === 'track') { const a = (store.tracks[d] = (store.tracks[d] || []).filter(t => t.id !== id)); if (v) a.push(v); }
    else if (kind === 'photo') { const a = (store.photos[d] = (store.photos[d] || []).filter(t => t.id !== id)); if (v) a.push({ id, src: v }); }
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
  const todayIso = nzToday();
  let todayIdx = TRIP.days.findIndex(d => d.date === todayIso);
  const inTrip = todayIdx >= 0;
  if (!inTrip) todayIdx = todayIso < TRIP.days[0].date ? 0 : N - 1;

  // ── The plan, with any moved days applied ────────────
  // order[slot] = which original day's contents sit on that date.
  let draft = null;
  function order() { return draft || store.order || TRIP.days.map((_, i) => i); }
  const isOption = a => /^OR /.test(a.name);
  // Every place the planner knows, plus anything already in the trip (custom stops, your notes, bookings)
  const CAT = window.CATALOG || { acts: {}, camps: {}, zones: {} };
  const ACT = {};
  Object.keys(CAT.acts).forEach(id => { const a = CAT.acts[id]; ACT[id] = { id, name: a.n, zone: a.z, types: a.ty, dist: a.d, gain: a.g, hrs: a.h, c: a.c, notes: a.t, book: !!a.b, booked: false, my: '', custom: false, bookNote: a.bn, link: a.l, local: a.ld, hard: !!a.hd, rec: !!a.rc, isNew: !!a.nw, lotr: !!a.lo, md: a.md }; });
  TRIP.days.forEach(d => d.acts.forEach(a => { ACT[a.id] = Object.assign(ACT[a.id] || {}, a); }));
  const CAMPS = [];
  Object.keys(CAT.camps).forEach(z => CAT.camps[z].forEach(c => { if (c.c && !CAMPS.some(x => x.name === c.n)) CAMPS.push({ name: c.n, type: c.ty, c: c.c, link: c.l, walkIn: !!c.w, sc: !!c.sc }); }));
  const canEdit = Object.keys(CAT.acts).length > 0;

  function day(slot) {
    const si = order()[slot], src = TRIP.days[si], ed = store.plan[si];
    const d = Object.assign({}, src, { slot, src: si, date: TRIP.days[slot].date, moved: si !== slot });
    if (ed) rebuild(d, ed, slot);
    return d;
  }
  function nightOf(slot) { // where the van is at the end of that day
    if (slot < 0) return null;
    const d = day(slot);
    if (d.camp && d.camp.c && !d.camp.walkIn) return { name: d.camp.name, c: d.camp.c };
    const s = d.stops.filter(x => x.c);
    return s.length ? s[s.length - 1] : (d.from || null);
  }
  // An edited day is worked out again from its stops. Driving is an estimate from straight-line
  // distance (1.3 for bends, 60 km/h), not the routed time the old planner gives.
  function rebuild(d, ed, slot) {
    d.edited = true;
    d.acts = (ed.acts || []).map(id => ACT[id]).filter(Boolean);
    if (ed.camp !== undefined) d.camp = ed.camp;
    const real = d.acts.filter(a => !isOption(a));
    d.stops = real.filter(a => a.c).map(a => ({ name: a.name, c: a.c }));
    if (d.camp && d.camp.c && !d.camp.walkIn) d.stops.push({ name: d.camp.name, c: d.camp.c });
    if (slot > 0) d.from = nightOf(slot - 1) || d.from;
    let far = 0, prev = d.from && d.from.c;
    d.stops.forEach(s => { if (prev) far += hav(prev, s.c); prev = s.c; });
    d.drive = Math.round(far * 1.3 / 60 * 100) / 100;
    d.km = Math.round(real.reduce((n, a) => n + (a.dist || 0), 0) * 10) / 10;
    d.gain = real.reduce((n, a) => n + (a.gain || 0), 0);
    d.total = d.drive + real.reduce((n, a) => n + (a.hrs || 0), 0);
    d.level = (d.total > 13 || d.gain > 1400 || d.km > 30) ? 2 : (d.total > 10 || d.gain > 800 || d.km > 20) ? 1 : 0;
  }
  const realActs = d => d.acts.filter(a => !isOption(a));
  const short = n => n.split(' — ')[0].replace(/^OR /, '');
  function title(d) {
    if (d.fly) return 'Fly home';
    const a = realActs(d);
    return a.length ? a.map(x => short(x.name)).join(', ') : 'Nothing planned yet';
  }
  const LEVEL = ['Comfortable', 'Big day', 'Very big day'];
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
  let editing = false, equery = '', campChoices = [];
  const campOf = c => c ? { name: c.name, type: c.type, c: c.c, link: c.link || '', walkIn: !!c.walkIn } : null;
  function edOf(d) { const e = store.plan[d.src]; return e ? { acts: (e.acts || []).slice(), camp: e.camp === undefined ? campOf(d.camp) : e.camp } : { acts: d.acts.map(a => a.id), camp: campOf(d.camp) }; }
  function setEd(d, e) { store.plan[d.src] = e; touch('plan|' + d.src); save(); render(true); }
  function anchor(d, end) { // a point to measure "how far away" from
    const s = d.stops.filter(x => x.c);
    if (s.length) return (end ? s[s.length - 1] : s[0]).c;
    return (d.from && d.from.c) || ((nightOf(d.slot - 1) || {}).c) || null;
  }
  const actLine = a => [a.dist ? km(a.dist) : '', a.gain ? a.gain + ' m climb' : '', a.hrs ? hm(a.hrs) : '', a.booked ? 'booked' : a.book ? 'needs booking' : ''].filter(Boolean).join(' · ');
  // The planner's own search: every place, by region, with its filters, tags and notes
  let efilter = 'all', eisland = 'all', esort = 'near';
  const FILTERS = [['all', 'All'], ['hike', 'Hike'], ['climb', 'Climb'], ['paddle', 'Paddle'], ['run', 'Run'], ['bike', 'Bike'], ['wildlife', 'Wildlife'], ['rec', "Friend rec'd"], ['new', 'New finds'], ['easy', 'Easy days'], ['book', 'Book ahead'], ['lotr', 'LOTR']];
  const zrank = z => { const i = (CAT.zorder || []).indexOf(z); return i < 0 ? 999 : i; };
  function passes(a) {
    const f = efilter, ty = a.types || [];
    if (f === 'rec') return a.rec; if (f === 'new') return a.isNew; if (f === 'easy') return !a.hard; if (f === 'book') return a.book; if (f === 'lotr') return a.lotr;
    return f === 'all' || ty.includes(f);
  }
  function plannedOn() { const m = {}; for (let i = 0; i < N; i++) day(i).acts.forEach(a => { (m[a.id] = m[a.id] || []).push(i); }); return m; }
  function actRow(a, far, on, here) {
    const tags = (a.types || []).concat(a.hard ? ['hard'] : [], a.book ? ['book'] : [], a.lotr ? ['LOTR'] : [], a.rec ? ["friend rec'd"] : [], a.isNew ? ['new'] : [], a.md ? ['day ' + a.md[0] + ' of ' + a.md[1]] : [], a.custom ? ['mine'] : []);
    const stats = [a.dist ? km(a.dist) : '', a.gain ? a.gain + ' m climb' : '', a.hrs ? '~' + hm(a.hrs) : '', a.local ? '+' + hm(a.local) + ' local drive' : '', far < 9999 ? Math.round(far) + ' km away' : ''].filter(Boolean).join(' · ');
    const where = on && on.length ? on.map(i => dlabel(TRIP.days[i].date)).join(', ') : '';
    const more = [a.notes ? `<p>${esc(a.notes)}</p>` : '', a.bookNote ? `<p><b>Booking:</b> ${esc(a.bookNote)}</p>` : '', a.my ? `<p><b>Your note:</b> ${esc(a.my)}</p>` : '', a.link ? `<p><a href="${esc(a.link)}" target="_blank" rel="noopener">Booking and info</a></p>` : ''].join('');
    return `<li class="pick"><div class="grow"><b>${esc(a.name)}</b>
      <div class="tags">${tags.map(t => `<span class="tag${t === 'hard' || t === 'book' ? ' hot' : ''}">${esc(t)}</span>`).join('')}</div>
      <div class="small">${esc(stats)}</div>${where ? `<div class="small"><b>✓ Already planned:</b> ${esc(where)}</div>` : ''}
      ${more ? `<details><summary>Notes and booking</summary>${more}</details>` : ''}</div>
      ${here ? `<span class="pill plain">On this day</span>` : `<button class="btn-small" data-eadd="${esc(a.id)}" aria-label="Add ${esc(a.name)}">Add</button>`}</li>`;
  }
  function addResults(d) {
    const here = anchor(d, true), q = equery.trim().toLowerCase(), have = new Set(d.acts.map(a => a.id)), on = plannedOn();
    let list = Object.values(ACT).filter(a => !isOption(a) && passes(a) && (eisland === 'all' || (CAT.isl || {})[a.zone] === eisland) && (!q || (a.name + ' ' + (a.zone || '')).toLowerCase().includes(q)))
      .map(a => ({ a, far: here && a.c ? hav(here, a.c) : 9999 }));
    const count = `<p class="small" aria-live="polite">${list.length} of ${Object.values(ACT).filter(a => !isOption(a)).length} places</p>`;
    if (!list.length) return count + `<p class="small">Nothing matches. Try another filter or clear the search.</p>`;
    if (esort === 'near') return count + `<ul class="stops">` + list.sort((x, y) => x.far - y.far).map(x => actRow(x.a, x.far, on[x.a.id], have.has(x.a.id))).join('') + `</ul>`;
    list.sort((x, y) => zrank(x.a.zone) - zrank(y.a.zone));
    let h = count, lastZ = null, lastI = null, open = false;
    list.forEach(x => {
      const z = x.a.zone || 'Other', isl = (CAT.isl || {})[z];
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
    return seg('efilter', efilter, FILTERS) + seg('eisland', eisland, [['all', 'Both islands'], ['N', 'North'], ['S', 'South']]) + seg('esort', esort, [['near', 'Nearest to this day'], ['zone', 'By region']]);
  }
  function renderEdit(d) {
    let h = `<div class="row spread wrap"><span class="small">${esc(dlabel(d.date))} · Day ${shown + 1} of ${N}</span><span class="pill" id="spill" style="white-space:normal">${esc(pillText())}</span></div>
      <div class="row spread"><h1>Edit the day</h1><button id="edone" class="btn-main">Done</button></div>
      <div class="card"><h2>Stops, in order</h2>`;
    h += d.acts.length ? `<ul class="stops">` + d.acts.map((a, i) => `<li><div class="grow"><b>${esc(a.name)}</b><div class="small">${esc(actLine(a))}</div></div>
      <span class="movers"><button data-eup="${i}" aria-label="Move ${esc(a.name)} earlier" ${i ? '' : 'disabled'}>▲</button><button data-edown="${i}" aria-label="Move ${esc(a.name)} later" ${i < d.acts.length - 1 ? '' : 'disabled'}>▼</button><button data-erm="${i}" aria-label="Remove ${esc(a.name)}">✕</button></span></li>`).join('') + `</ul>` : `<p class="small">No stops on this day yet.</p>`;
    h += `<div class="stats four"><div><div class="num">${km(d.km)}</div><div class="lab">on foot</div></div><div><div class="num">${d.gain} m</div><div class="lab">climb</div></div>
      <div><div class="num">${hm(d.drive)}</div><div class="lab">driving</div></div><div><span class="pill l${d.level}">${LEVEL[d.level]}</span></div></div></div>`;
    h += `<div class="card"><label for="eq"><h2>Add a stop</h2></label><input id="eq" type="search" placeholder="Search places, or pick one nearby" value="${esc(equery)}" autocomplete="off" style="font:inherit;min-height:46px;padding:0 12px;border-radius:10px;border:1px solid var(--line);background:var(--ground);color:var(--ink)">
      <div id="econtrols">${addControls()}</div><div id="eresults">${addResults(d)}</div></div>`;
    const here = anchor(d, true);
    campChoices = CAMPS.filter(c => !c.sc && (!d.camp || c.name !== d.camp.name)).map(c => ({ c, far: here ? hav(here, c.c) : 9999 })).sort((x, y) => x.far - y.far).slice(0, 8);
    h += `<div class="card"><h2>Where you sleep</h2><div class="row spread"><div class="grow"><b>${d.camp ? esc(d.camp.name) : 'No campsite chosen'}</b>${d.camp ? `<div class="small">${esc(campKind(d.camp))}</div>` : ''}</div>${d.camp ? `<button class="btn-small" data-ecamp="-1">Clear</button>` : ''}</div>
      <p class="small">Nearest to the day's last stop. Sites for certified self-contained vans only are left out.</p>
      <ul class="stops">` + campChoices.map((x, i) => `<li><div class="grow"><b>${esc(x.c.name)}</b><div class="small">${esc(campKind(x.c))}${x.far < 9999 ? ' · ' + Math.round(x.far) + ' km away' : ''}</div></div><button class="btn-small" data-ecamp="${i}" aria-label="Sleep at ${esc(x.c.name)}">Choose</button></li>`).join('') + `</ul></div>`;
    if (store.plan[d.src]) h += `<button id="erevert" class="btn-small">Put this day back as it was in the copied plan</button>`;
    h += `<p class="note">Edits are saved on this phone and shared with the other one. They change this app only, not the old planner. Driving times on an edited day are estimates.</p>`;
    view.innerHTML = h;
  }

  function renderToday() {
    if (editing && canEdit) return renderEdit(day(shown));
    const d = day(shown), isToday = inTrip && shown === todayIdx, done = doneSet(d);
    const stops = d.stops.filter(s => s.c);
    const next = stops.find(s => !done[s.name]);
    const act = next && d.acts.find(a => a.name === next.name);
    const head = isToday ? 'Today' : shown === todayIdx + 1 && inTrip ? 'Tomorrow' : dlabel(d.date);
    let h = `<div class="row spread wrap"><span class="small">${esc(dlabel(d.date))} · Day ${shown + 1} of ${N}</span>
      <span class="pill" id="spill" style="white-space:normal">${esc(pillText())}</span></div>
      <div class="row spread daynav"><h1>${esc(head)}</h1><div class="row">
      <button id="prev" aria-label="Previous day" ${shown ? '' : 'disabled'}>‹</button>
      <button id="next" aria-label="Next day" ${shown < N - 1 ? '' : 'disabled'}>›</button></div></div>`;
    if (shown !== todayIdx) h += `<button id="back" class="btn-small">Back to ${inTrip ? 'today' : 'the nearest trip day'}</button>`;
    if (d.hol) h += `<div><span class="pill l1">${esc(d.hol)}: expect shops and tours closed or busy</span></div>`;

    if (!stops.length) {
      h += `<div class="card"><h2>${esc(title(d))}</h2><p class="small">No stops with a map point on this day.</p>${canEdit ? `<button id="eopen2" class="btn-main">Add stops to this day</button>` : ''}</div>`;
    } else if (!next) {
      h += `<div class="hero"><div class="eyebrow">Day done</div><div class="name">${esc(title(d))}</div>
        <div class="row"><button id="undo" class="btn-ghost grow">Untick everything</button></div></div>`;
    } else {
      const isCamp = d.camp && next.name === d.camp.name;
      h += `<div class="hero"><div class="eyebrow">${isCamp ? 'Tonight' : 'Next stop'} · ${stops.indexOf(next) + 1} of ${stops.length}</div>
        <div class="name">${esc(next.name)}</div>`;
      if (act && (act.dist || act.gain || act.hrs)) h += `<div class="stats">
        <div><div class="num">${km(act.dist)}</div><div class="lab">distance</div></div>
        <div><div class="num">${act.gain} m</div><div class="lab">climb</div></div>
        <div><div class="num">${hm(act.hrs)}</div><div class="lab">on foot</div></div></div>`;
      h += `<div class="row"><a class="btn btn-light grow" href="${esc(toHere(next.c))}" target="_blank" rel="noopener">Directions</a>
        <button class="btn-ghost" data-done="${esc(next.name)}">Done</button></div></div>`;
    }

    h += `<div class="card"><div class="row spread"><h2>The whole day</h2><span class="pill l${d.level}">${LEVEL[d.level]}</span></div>
      <div class="stats four"><div><div class="num">${km(d.km)}</div><div class="lab">on foot</div></div>
      <div><div class="num">${d.gain} m</div><div class="lab">climb</div></div>
      <div><div class="num">${hm(d.drive)}</div><div class="lab">driving</div></div>
      <div><div class="num">${hm(d.total)}</div><div class="lab">in all</div></div></div>`;
    if (d.edited) h += `<p class="small">You edited this day here, so its driving time is an estimate.</p>`;
    else if (d.moved) h += `<p class="small">This day was moved, so its driving time is from its old place in the plan.</p>`;
    if (stops.length) {
      h += `<ul class="stops">` + stops.map(s => {
        const a = d.acts.find(x => x.name === s.name), on = !!done[s.name];
        let inner = `<div class="${on ? 'done-name' : ''}"><b>${esc(s.name)}</b></div>`;
        if (a) {
          inner += `<div class="small">${[a.dist ? km(a.dist) : '', a.gain ? a.gain + ' m climb' : '', a.hrs ? hm(a.hrs) : '', a.booked ? 'booked' : a.book ? 'needs booking' : ''].filter(Boolean).join(' · ')}</div>`;
          if (a.my) inner += `<div class="mine">${esc(a.my)}</div>`;
          if (a.notes) inner += `<details><summary>About this stop</summary><p>${esc(a.notes)}${a.notes.length >= 400 ? '…' : ''}</p></details>`;
        } else inner += `<div class="small">Where you sleep</div>`;
        return `<li><button class="tick" aria-pressed="${on}" aria-label="${on ? 'Untick' : 'Tick off'} ${esc(s.name)}" data-done="${esc(s.name)}">${on ? '✓' : ''}</button><div class="grow" style="display:flex;flex-direction:column;gap:6px">${inner}</div></li>`;
      }).join('') + `</ul>`;
      h += mapsLinks(d, isToday).map(l => `<a class="btn btn-main" href="${esc(l.url)}" target="_blank" rel="noopener">${l.label}</a>`).join('');
    }
    if (canEdit) h += `<button id="eopen" class="btn-small">Edit this day</button>`;
    const opts = d.acts.filter(isOption);
    if (opts.length) h += opts.map(a => `<p class="small"><b>Still open:</b> ${esc(a.name.replace(/^OR /, ''))}</p>`).join('');
    h += `</div>`;

    // Weather
    const spot = (next || stops[0] || {}).c;
    h += `<div class="card" id="wx"><div class="row spread"><h2>Weather where you'll be</h2></div><div id="wxbody">${wxHtml(d, spot)}</div></div>`;

    // Tomorrow
    if (shown < N - 1) {
      const t = day(shown + 1), bits = [];
      if (t.km || t.gain) bits.push(`${km(t.km)} and ${t.gain} m of climb, about ${hm(t.total - t.drive)} on foot`);
      if (t.drive) bits.push(`${hm(t.drive)} of driving`);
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
        ${d.camp.link ? `<a href="${esc(d.camp.link)}" target="_blank" rel="noopener" class="small">Campsite page</a>` : ''}</div>`;
    }
    if (!canSave) h += `<p class="note">This browser is not letting the page save, so ticks and notes last only until you close it.</p>`;
    view.innerHTML = h;
    if (spot && !wx[d.date]) loadWx(d, spot);
  }
  function campKind(c) {
    const t = { 'holiday-park': 'Holiday park', 'doc-standard': 'Basic campsite', 'doc-basic': 'Basic campsite', 'freedom': 'Freedom camping', 'lodging': 'Hotel or B&B', 'hut': 'Hut' }[c.type] || 'Campsite';
    return c.walkIn ? t + ' · reached on foot or by boat' : t;
  }
  function wxHtml(d, spot) {
    const w = wx[d.date];
    const link = spot ? `<a class="small" href="https://www.yr.no/en/forecast/daily-table/${spot[0].toFixed(3)},${spot[1].toFixed(3)}" target="_blank" rel="noopener">Open the forecast for this spot</a>` : '';
    if (w && w.cells) return `<div class="cells">${w.cells.map(c => `<div class="cell"><span class="small">${c.t}</span><b>${c.temp}° · ${c.rain}% rain</b></div>`).join('')}</div><p class="small">Open-Meteo, fetched ${esc(w.at)}. ${link}</p>`;
    if (w && w.fail) return `<p class="small">The built-in forecast can't load inside this preview. It will once the app has its own address.</p>${link}`;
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
  const open = {};
  function renderPlan() {
    const moving = !!draft;
    let h = `<div class="row spread"><h1>Plan</h1>${moving ? '' : `<button id="move" class="btn-small">Move days</button>`}</div>`;
    h += moving
      ? `<p class="small">Use the arrows to slide a day earlier or later. Booked days, huts and multi-day walks stay on their dates. Nothing changes until you lock it in, and then only in this prototype, never in the live plan.</p>`
      : `<p class="small">${N} days, ${esc(dlabel(TRIP.days[0].date))} to ${esc(dlabel(TRIP.days[N - 1].date))}. Tap a day to open it.</p>`;
    for (let s = 0; s < N; s++) {
      const d = day(s), past = s < todayIdx, isT = inTrip && s === todayIdx;
      if (moving && past) continue;
      const lk = locked(d);
      const sub = [d.km ? km(d.km) : '', d.gain ? d.gain + ' m' : '', d.drive ? hm(d.drive) + ' drive' : ''].filter(Boolean).join(' · ');
      const top = `<span class="grow"><span class="small">${esc(dlabel(d.date))}${isT ? ' · today' : ''}${d.hol ? ' · ' + esc(d.hol) : ''}${d.moved ? ' · moved' : ''}</span><br>
        <span class="title">${esc(title(d))}</span><br><span class="small">${esc(sub)}</span></span>`;
      if (moving) {
        h += `<div class="dayrow ${isT ? 'today' : ''}"><div class="row" style="padding:10px 12px">${top}
          ${lk ? `<span class="pill plain">Fixed</span>` : `<span class="movers"><button data-up="${s}" aria-label="Move ${esc(title(d))} earlier" ${canMove(s, -1) ? '' : 'disabled'}>▲</button><button data-down="${s}" aria-label="Move ${esc(title(d))} later" ${canMove(s, 1) ? '' : 'disabled'}>▼</button></span>`}</div></div>`;
      } else {
        h += `<div class="dayrow ${isT ? 'today' : ''} ${past ? 'past' : ''}" id="d${s}"><button data-open="${s}" aria-expanded="${!!open[s]}">${top}<span class="pill l${d.level}">${LEVEL[d.level]}</span></button>`;
        if (open[s]) {
          h += `<div class="body">` + d.acts.map(a => `<div><b>${esc(a.name)}</b><div class="small">${[a.dist ? km(a.dist) : '', a.gain ? a.gain + ' m climb' : '', a.hrs ? hm(a.hrs) : '', a.booked ? 'booked' : a.book ? 'needs booking' : ''].filter(Boolean).join(' · ')}</div>${a.my ? `<div class="mine" style="margin-top:6px">${esc(a.my)}</div>` : ''}</div>`).join('') +
            (d.camp ? `<div><span class="small">Night</span><br><b>${esc(d.camp.name)}</b></div>` : '') +
            `<button class="btn-small" data-go="${s}">Open this day</button></div>`;
        }
        h += `</div>`;
      }
    }
    if (moving) h += `<div class="bar"><button id="lock" class="btn-main grow">Lock in</button><button id="discard">Discard</button></div>`;
    else if (store.order) h += `<button id="reset" class="btn-small">Put the days back as in the live plan</button>`;
    view.innerHTML = h;
  }
  function target(s, dir) { // the next slot in that direction that isn't fixed
    for (let t = s + dir; t >= Math.max(todayIdx, 0) && t < N; t += dir) if (!locked(day(t))) return t;
    return -1;
  }
  function canMove(s, dir) { return target(s, dir) >= 0; }
  function moveDay(s, dir) {
    const t = target(s, dir); if (t < 0) return;
    const o = draft; [o[s], o[t]] = [o[t], o[s]];
  }

  // ── Map ──────────────────────────────────────────────
  let zoom = 'week', picked = null;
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
    svg += `</svg>`;
    const ps = picked == null ? todayIdx : picked, d = day(ps);
    let h = `<h1>Map</h1><div class="seg" role="group" aria-label="How much to show">
      <button data-zoom="trip" aria-pressed="${zoom === 'trip'}" class="btn-small">Whole trip</button>
      <button data-zoom="week" aria-pressed="${zoom === 'week'}" class="btn-small">This week</button>
      <button data-zoom="day" aria-pressed="${zoom === 'day'}" class="btn-small">One day</button></div>
      <div id="mapbox">${svg}</div>
      <div class="legend"><span><i></i>Days done</span><span><i class="plan"></i>Still planned</span><span><i class="rec"></i>Recorded track</span></div>
      <div class="card"><div class="row spread"><div class="grow"><span class="small">${esc(dlabel(d.date))}${ps === todayIdx && inTrip ? ' · today' : ''}</span><br><b>${esc(title(d))}</b>
      <div class="small">${d.camp ? 'Night: ' + esc(d.camp.name) : ''}</div></div>
      <div class="row daynav"><button data-step="-1" aria-label="Previous day" ${ps ? '' : 'disabled'}>‹</button><button data-step="1" aria-label="Next day" ${ps < N - 1 ? '' : 'disabled'}>›</button></div></div>
      <button class="btn-small" data-go="${ps}">Open this day</button></div>
      <p class="note">The map is drawn from data kept in the app, so it shows with no signal. Tap a dot to pick a day. Roads and place names would come with a full offline map later.</p>`;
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
      ${d.km && t.km != null && t.gain != null ? `<div class="small" style="margin-top:6px">Against the day's plan: ${t.km >= d.km ? '+' : '−'}${km(Math.abs(t.km - d.km))}, ${t.gain >= d.gain ? '+' : '−'}${Math.abs(t.gain - d.gain)} m climb.</div>` : ''}</div>`;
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
    return 'Garmin has told us to wait until ' + when + ' before asking again. Nothing is wrong with your signal. The app will try by itself after that; tapping before then does nothing.';
  };
  function gSay(msg, busy) { gstate = { busy: !!busy, msg }; const el = document.getElementById('gbox'); if (el) el.innerHTML = gBox(); }
  function gBox() {
    const when = store.garmin.last ? 'Last synced ' + new Date(store.garmin.last).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) + '.' : 'Not synced yet.';
    return `<div class="row spread"><div class="grow"><h2>Garmin Connect</h2><p class="small" role="status">${esc(gstate.msg || when)}</p></div>
      <button id="gsync" class="btn-small" ${gstate.busy ? 'disabled' : ''}>${gstate.busy ? 'Syncing…' : 'Sync now'}</button></div>`;
  }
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
      store.garmin = { byDate: by, last: Date.now() }; save();
      const need = []; Object.values(by).forEach(a => a.forEach(w => { if (!w.pts && w.km) need.push(w); }));
      need.sort((a, b) => (a.start < b.start ? 1 : -1));
      const n = (j.workouts || []).length;
      gSay(n ? `${n} ${n === 1 ? 'activity' : 'activities'} found. Fetching the recorded lines…` : 'No activities found for the trip dates yet.', need.length > 0);
      if (tab === 'journal') render(true);
      for (const w of need.slice(0, 5)) { // a few per sync, newest first: Garmin's daily allowance is small
        try { const t = await api('/workouts/' + w.id + '/track'); w.pts = t.pts || []; w.prof = t.prof || []; save(); }
        catch (e) { if (e.code === 'garmin_wait') { store.garmin.wait = e.until || Date.now() + 15 * 60000; save(); } break; }
        await pause(1200);
      }
      gSay('', false);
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
  let sbusy = false, sstate = { ok: false, at: 0, why: '' };
  function pillText() {
    if (!canSync()) return 'Copy of your trip · ' + dlabel(TRIP.copied.slice(0, 10));
    const waiting = Object.keys(store.meta).filter(k => store.meta[k].d).length;
    if (sbusy) return 'Syncing…';
    if (sstate.why === 'no_db') return 'Saved on this phone · sharing not switched on yet';
    if (waiting) return 'Saved on this phone · ' + waiting + ' to send when there is signal';
    if (sstate.ok) return 'Saved · both phones match as of ' + new Date(sstate.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return 'Saved on this phone';
  }
  function paintPill() { const el = document.getElementById('spill'); if (el) el.textContent = pillText(); }
  async function syncState() {
    if (!canSync() || sbusy) return;
    sbusy = true; paintPill();
    let changed = false;
    try {
      const dirty = Object.keys(store.meta).filter(k => store.meta[k].d);
      const small = dirty.filter(k => !k.startsWith('photo|'));
      const batches = [small].concat(dirty.filter(k => k.startsWith('photo|')).map(k => [k])); // photos go one at a time
      for (const keys of batches) {
        const sentAt = {}; keys.forEach(k => { sentAt[k] = store.meta[k].t; });
        let changes = keys.map(k => ({ k, v: valueOf(k), t: store.meta[k].t, by: store.dev })), more = true;
        while (more) {
          const j = await api('/state', 60000, { since: store.seq, changes });
          changes = [];
          (j.entries || []).forEach(e => {
            const m = store.meta[e.k];
            if (!m || e.t > m.t) { applyValue(e.k, e.v); store.meta[e.k] = { t: e.t, d: 0 }; changed = true; }
          });
          store.seq = j.seq; more = !!j.more;
        }
        keys.forEach(k => { if (store.meta[k] && store.meta[k].t === sentAt[k]) store.meta[k].d = 0; });
        save();
      }
      sstate = { ok: true, at: Date.now(), why: '' };
    } catch (e) { sstate = { ok: false, at: sstate.at, why: e.code || 'offline' }; }
    sbusy = false; save();
    const typing = document.activeElement && /TEXTAREA|INPUT/.test(document.activeElement.tagName);
    if (changed && !typing && !draft) render(true); else paintPill();
  }

  let jmsg = {};
  function renderJournal() {
    let h = `<h1>Journal</h1><p class="small">What really happened, newest first.${canSync() ? ' Notes, photos and tracks are shared with the other phone.' : ' Notes, photos and tracks are kept on this phone only.'}</p>`;
    if (canSync()) h += `<div class="card" id="gbox">${gBox()}</div>`;
    const last = Math.min(todayIdx, N - 1);
    for (let s = last; s >= 0; s--) {
      const d = day(s), tr = store.tracks[d.date] || [], gw = store.garmin.byDate[d.date] || [], ph = store.photos[d.date] || [], done = doneSet(d);
      const nd = d.stops.filter(x => done[x.name]).length;
      h += `<div class="card" id="j${s}"><div class="row spread"><div class="grow"><span class="eyebrow small">${esc(dlabel(d.date))}${s === todayIdx && inTrip ? ' · today' : ''}</span><br><b>${esc(title(d))}</b></div>
        ${d.stops.length ? `<span class="pill plain">${nd} of ${d.stops.length} ticked</span>` : ''}</div>
        <div class="small">Planned: ${[d.km ? km(d.km) : '', d.gain ? d.gain + ' m climb' : '', d.drive ? hm(d.drive) + ' driving' : ''].filter(Boolean).join(' · ') || 'nothing measured'}</div>`;
      gw.forEach(t => { h += trackCard(t, d, `<span class="pill">Garmin · ${esc(String(t.type).replace(/_/g, ' '))}</span>`); });
      tr.forEach((t, k) => { h += trackCard(t, d, `<button class="btn-small" data-deltrack="${d.date}|${t.id}" aria-label="Remove track ${esc(t.name)}">Remove</button>`); });
      if (ph.length) h += `<div class="photos">${ph.map((p, k) => `<figure><img src="${p.src}" alt="Photo ${k + 1} from ${esc(dlabel(d.date))}"><button data-delphoto="${d.date}|${p.id}" aria-label="Remove photo ${k + 1}">×</button></figure>`).join('')}</div>`;
      h += `<label class="small" for="n${s}">Note</label><textarea id="n${s}" data-note="${d.date}" placeholder="A line about the day">${esc(store.notes[d.date] || '')}</textarea>
        <div class="row wrap"><span class="btn btn-small filebtn">Add GPX track<input type="file" id="g${s}" accept=".gpx,application/gpx+xml,text/xml" data-gpx="${d.date}" aria-label="Add a GPX track for ${esc(dlabel(d.date))}"></span>
        <span class="btn btn-small filebtn">Add photos<input type="file" id="p${s}" accept="image/*" multiple data-photo="${d.date}" aria-label="Add photos for ${esc(dlabel(d.date))}"></span></div>
        ${jmsg[d.date] ? `<p class="small" role="status">${esc(jmsg[d.date])}</p>` : ''}</div>`;
    }
    view.innerHTML = h;
    if (canSync() && !gstate.busy && Date.now() - store.garmin.last > 60 * 60 * 1000 && !(store.garmin.wait > Date.now()) && !gstate.msg) syncGarmin();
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
    const y = view.scrollTop;
    document.querySelectorAll('#tabs a').forEach(a => { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    TABS[tab]();
    view.scrollTop = keepScroll ? y : 0;
  }
  function route() {
    const t = (location.hash || '').slice(1);
    const nt = TABS[t] ? t : 'today';
    if (draft && nt !== 'plan') draft = null; // leaving Plan drops an unfinished move
    if (nt !== 'today') editing = false;
    tab = nt; render(false);
    if (tab === 'plan' && !draft) { const el = document.getElementById('d' + todayIdx); if (el) el.scrollIntoView({ block: 'start' }); }
  }
  function go(t) { if (location.hash === '#' + t) route(); else location.hash = t; }
  window.addEventListener('hashchange', route);

  view.addEventListener('click', e => {
    const b = e.target.closest('button, circle');
    if (!b) return;
    const ds = b.dataset;
    if (b.id === 'eopen' || b.id === 'eopen2') { editing = true; equery = ''; render(false); }
    else if (b.id === 'edone') { editing = false; equery = ''; render(false); }
    else if (b.id === 'erevert') { const d = day(shown); delete store.plan[d.src]; touch('plan|' + d.src); save(); render(true); }
    else if (ds.efilter != null || ds.eisland != null || ds.esort != null) {
      if (ds.efilter != null) efilter = ds.efilter; if (ds.eisland != null) eisland = ds.eisland; if (ds.esort != null) esort = ds.esort;
      document.getElementById('econtrols').innerHTML = addControls(); document.getElementById('eresults').innerHTML = addResults(day(shown));
    }
    else if (ds.eadd != null) { const d = day(shown), e = edOf(d); e.acts.push(ds.eadd); setEd(d, e); }
    else if (ds.erm != null) { const d = day(shown), e = edOf(d); e.acts.splice(+ds.erm, 1); setEd(d, e); }
    else if (ds.eup != null || ds.edown != null) { const d = day(shown), e = edOf(d), i = +(ds.eup != null ? ds.eup : ds.edown), j = ds.eup != null ? i - 1 : i + 1; [e.acts[i], e.acts[j]] = [e.acts[j], e.acts[i]]; setEd(d, e); }
    else if (ds.ecamp != null) { const d = day(shown), e = edOf(d); e.camp = +ds.ecamp < 0 ? null : campOf(campChoices[+ds.ecamp].c); setEd(d, e); }
    else if (b.id === 'prev') { shown--; render(false); }
    else if (b.id === 'next') { shown++; render(false); }
    else if (b.id === 'back') { shown = todayIdx; render(false); }
    else if (b.id === 'undo') { const dt = day(shown).date, names = Object.keys(store.done[dt] || {}); delete store.done[dt]; names.forEach(n => touch('done|' + dt + '|' + n)); save(); render(true); }
    else if (ds.done != null) { const dt = day(shown).date, m = store.done[dt] = store.done[dt] || {}; if (m[ds.done]) delete m[ds.done]; else m[ds.done] = true; touch('done|' + dt + '|' + ds.done); save(); render(true); }
    else if (ds.open != null) { open[ds.open] = !open[ds.open]; render(true); }
    else if (ds.go != null) { shown = +ds.go; draft = null; go('today'); }
    else if (b.id === 'move') { draft = order().slice(); render(false); }
    else if (ds.up != null) { moveDay(+ds.up, -1); render(true); }
    else if (ds.down != null) { moveDay(+ds.down, 1); render(true); }
    else if (b.id === 'lock') { store.order = draft; draft = null; touch('order'); save(); render(false); }
    else if (b.id === 'discard') { draft = null; render(false); }
    else if (b.id === 'reset') { store.order = null; touch('order'); save(); render(false); }
    else if (ds.zoom) { zoom = ds.zoom; render(true); }
    else if (ds.pick != null) { picked = +ds.pick; render(true); }
    else if (ds.step) { picked = (picked == null ? todayIdx : picked) + (+ds.step); render(true); }
    else if (b.id === 'gsync') { gstate.msg = ''; syncGarmin(); }
    else if (ds.deltrack) { const [dt, id] = ds.deltrack.split('|'); store.tracks[dt] = store.tracks[dt].filter(t => t.id !== id); touch('track|' + dt + '|' + id); save(); render(true); }
    else if (ds.delphoto) { const [dt, id] = ds.delphoto.split('|'); store.photos[dt] = store.photos[dt].filter(t => t.id !== id); touch('photo|' + dt + '|' + id); save(); render(true); }
  });
  view.addEventListener('input', e => {
    if (e.target.id === 'eq') { equery = e.target.value; const box = document.getElementById('eresults'); if (box) box.innerHTML = addResults(day(shown)); return; }
    const dt = e.target.dataset && e.target.dataset.note;
    if (dt) { store.notes[dt] = e.target.value; touch('note|' + dt); save(); }
  });
  view.addEventListener('change', e => {
    const el = e.target, ds = el.dataset || {};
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
        const made = ok.map(src => ({ id: newId(), src }));
        store.photos[ds.photo] = (store.photos[ds.photo] || []).concat(made);
        made.forEach(x => touch('photo|' + ds.photo + '|' + x.id));
        jmsg[ds.photo] = !ok.length ? 'Those files could not be read as photos.' : save() ? ok.length + (ok.length === 1 ? ' photo added.' : ' photos added.') : 'Photos added, but this phone has no room left to keep them. Remove a few.';
        render(true);
      });
    }
  });

  route();
  if (canSync()) {
    syncState();
    setInterval(() => { if (document.visibilityState === 'visible') syncState(); }, 60000);
    window.addEventListener('online', () => syncState());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncState(); });
  }
  } // main

  // ── Unlocking ────────────────────────────────────────
  // On its own address the trip is stored encrypted (data.js holds TRIP_ENC).
  // The passphrase is asked for once and kept on this phone.
  const PASS_KEY = 'tripnext-pass';
  const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const tidy = s => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  async function unlock(pass) {
    const E = window.TRIP_ENC, enc = new TextEncoder();
    const base = await crypto.subtle.importKey('raw', enc.encode(tidy(pass)), 'PBKDF2', false, ['deriveKey', 'deriveBits']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(E.salt), iterations: E.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(E.iv) }, key, b64(E.ct));
    // A second value from the same passphrase proves to the sync server that this phone may ask for workouts.
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode('trip-companion-sync-v1'), iterations: 250000, hash: 'SHA-256' }, base, 256);
    window.TRIP_SYNC_TOKEN = Array.from(new Uint8Array(bits)).map(x => x.toString(16).padStart(2, '0')).join('');
    return JSON.parse(new TextDecoder().decode(plain));
  }
  function askPass(msg) {
    const v = document.getElementById('view');
    document.getElementById('tabs').hidden = true;
    v.innerHTML = `<h1>Trip companion</h1><p>This copy of the trip is locked. Type the passphrase once and this phone remembers it.</p>
      <form id="unlock" class="card"><label for="pass"><b>Passphrase</b></label>
      <input id="pass" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" style="font:inherit;min-height:46px;padding:0 12px;border-radius:10px;border:1px solid var(--line);background:var(--ground);color:var(--ink)">
      <button class="btn-main" type="submit">Open the trip</button><p class="small" role="status" id="passmsg">${msg || ''}</p></form>`;
    document.getElementById('unlock').addEventListener('submit', e => {
      e.preventDefault();
      const pass = document.getElementById('pass').value;
      document.getElementById('passmsg').textContent = 'Opening…';
      tryPass(pass, true);
    });
  }
  function tryPass(pass, typed) {
    unlock(pass).then(t => {
      try { localStorage.setItem(PASS_KEY, tidy(pass)); } catch (e) {}
      window.TRIP = t; document.getElementById('tabs').hidden = false; main();
    }).catch(() => askPass(typed ? 'That passphrase did not open it. Check the words and try again.' : ''));
  }
  if (window.TRIP) main();
  else if (window.TRIP_ENC && window.crypto && crypto.subtle) {
    let saved = null; try { saved = localStorage.getItem(PASS_KEY); } catch (e) {}
    if (saved) tryPass(saved, false); else askPass('');
  } else document.getElementById('view').innerHTML = '<h1>Trip companion</h1><p>The trip data did not load. Check the connection and reload.</p>';

  // A page left open keeps running old code. Ask the site which version is current and offer a refresh.
  const APP_VERSION = '9';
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
