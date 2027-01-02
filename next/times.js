// How long a walk will take, three ways: DOC's published time, Naismith's rule, and a forecast from the
// person's own recorded walks. No recorded walk is kept in this file: the pace is worked out on the phone.
(function () {
  'use strict';
  // DOC's published walking times in hours, [shortest, longest], read from doc.govt.nz on 1 January 2027.
  // Only walks whose DOC route matches the planner's. `sum` marks times added up from DOC's own sections or
  // doubled from its one-way time; `by` names the source when it is not DOC.
  const DOC = {
    hooker: [3, 3], mueller: [8, 8, 'sum'], 'roys-peak': [5, 6], 'rob-roy': [3, 4], brewster: [6, 8], 'key-summit': [3, 3], 'ben-lomond': [6, 8], gertrude: [4, 6],
    'wellcome-flat-1': [7, 7], 'wellcome-flat-2': [7, 7], 'alex-knob': [8, 8], 'st-arnaud-range': [5, 5], 'lake-rotoiti-circuit': [7, 10], 'isthmus-peak': [5, 7],
    'robert-ridge-angelus': [12, 12, 'sum'], 'mt-arthur-summit': [6, 6], 'tablelands-kahurangi': [8, 8, 'sum'], 'qct-ridge-torea-anakiwa': [5, 6], 'pelorus-bridge': [1, 1],
    'mt-brown-1': [3, 4, '', 'Remote Huts'],
    'ni-rangitoto': [2.5, 2.5, 'sum'], 'ni-mangawhai': [2, 3], 'ni-cape-brett-1': [8, 8], 'ni-cape-brett-2': [8, 8], 'ni-urupukapuka': [5, 5], 'ni-dukes-nose': [5.5, 5.5, 'sum'],
    'ni-maitai-headland': [1.5, 1.5], 'ni-maunganui-bluff': [3, 3, 'sum'], 'ni-pinnacles': [6, 7.5], 'ni-cathedral-cove': [1.5, 1.5], 'ni-tarawera-trail': [5, 6], 'ni-whirinaki': [3.5, 3.5],
    'ni-tac': [7, 8], 'ni-tama-lakes': [5, 6], 'ni-taranaki-falls': [2, 2], 'ni-silica-rapids': [2.5, 2.5], 'ni-tnc-1': [3, 5], 'ni-tnc-2': [13, 13, 'sum'],
    'ni-pouakai-crossing': [7.5, 9.5], 'ni-pouakai-circuit': [10, 14, 'sum'], 'ni-pouakai-circuit-1': [3, 4], 'ni-pouakai-circuit-2': [7, 10, 'sum'], 'ni-pouakai-tarns': [5, 5, 'sum'],
    'ni-taranaki-summit': [8, 10], 'ni-kidnappers-walk': [5, 5], 'ni-kaweka-2': [2.75, 3.75, 'sum'], 'ni-waikaremoana-1': [4, 6], 'ni-waikareiti': [2, 2], 'ni-holdsworth': [12, 12, 'sum'],
    'si-heaphy-1': [5, 5], 'si-heaphy-2': [6.5, 6.5, 'sum'], 'si-heaphy-3': [6, 6], 'si-heaphy-4': [5, 5], 'si-scotts-beach': [2, 2], 'si-lake-daniell': [6, 6, 'sum'],
    // South Island places added 2 January 2027. DOC's times as the thread that planned them read them that day; only
    // where DOC's time covers the whole of the day as planned (none for days with an unmarked summit or side trip).
    'si-matiri-1': [1.5, 1.5], 'si-matiri-2': [6, 6, 'sum'], 'si-matiri-4': [4.5, 4.5], 'si-thousand-acre-day': [15, 15, 'sum'], 'si-ballroom-overhang': [4, 4],
    'si-east-matukituki-1': [4, 5, 'sum'], 'si-east-matukituki-2': [4, 5, 'sum'], 'si-camp-stream': [6, 8, 'sum'], 'si-stag-saddle': [14, 16, 'sum'],
    'si-cedar-flat': [4, 5], 'si-cedar-flat-2': [4, 5], 'si-cedar-flat-day': [8, 10, 'sum'], 'si-mt-brown-day': [6, 8, 'sum', 'Remote Huts'],
    'si-travers-sabine-1': [16.5, 19.5, 'sum'], 'si-travers-sabine-2': [14, 14, 'sum'], 'si-inland-pack': [8, 8], 'si-gillespie-1': [12, 14, 'sum'], 'si-brodrick-1': [9, 9],
    'si-heaphy-hut-day': [10, 10, 'sum'], 'si-copland-day': [14, 14, 'sum'], 'si-doubting-devil': [11, 11, 'sum'], 'si-mataketake-1': [9, 9], 'si-mataketake-2': [8, 8], 'si-casey-1': [7, 8], 'si-casey-2': [7.5, 8.5]
  };
  const five = h => Math.round(h * 12) / 12, sum = (l, f) => l.reduce((t, x) => t + f(x), 0);
  const naismith = (km, gain) => km / 5 + gain / 600;
  const mid = d => (d[0] + d[1]) / 2;
  // A stop whose hours are mostly walking. Rides, paddles, runs and a place of one's own (whose hours were typed
  // in by hand) keep the planner's hours, and so do visits such as a sanctuary, where the walking is the small part.
  function isWalk(a) {
    const t = a.types || [], plan = a.planHrs == null ? a.hrs : a.planHrs;
    if (a.custom || !t.includes('hike') || t.includes('bike') || t.includes('paddle') || !(a.dist > 0)) return false;
    return !!DOC[a.id] || plan <= naismith(a.dist, a.gain || 0) * 1.6 + 0.25;
  }
  const walked = w => /walk|hik/i.test(w.type || '') && w.km > 0 && w.secs > 0 && w.gain != null;
  // Which recorded walk was which planned walk: same day, and a distance within about a third
  function match(acts, recorded) {
    const pairs = [], out = {}, used = {};
    acts.filter(isWalk).forEach(a => recorded.filter(walked).forEach(w => { const r = w.km / a.dist; if (r > 0.72 && r < 1.35) pairs.push({ a, w, off: Math.abs(Math.log(r)) }); }));
    pairs.sort((x, y) => x.off - y.off).forEach(p => { if (!out[p.a.id] && !used[p.w.id]) { out[p.a.id] = p.w; used[p.w.id] = p.a.id; } });
    return out;
  }
  // days: [{ acts, rec }]. skip: the id of a recorded walk to leave out, so a past walk never forecasts itself.
  function learn(days, skip) {
    const all = [], docs = [];
    days.forEach(d => {
      const rec = d.rec.filter(w => w.id !== skip);
      rec.filter(walked).forEach(w => { if (w.km >= 4 && w.gain >= 100) all.push(w); });
      const m = match(d.acts, rec); Object.keys(m).forEach(id => { const x = DOC[id]; if (x && !x[3] && m[id].km >= 4) docs.push({ h: m[id].secs / 3600, d: mid(x) }); });
    });
    if (all.length < 3) return null;
    const N = w => naismith(w.km, w.gain), k = sum(all, w => w.secs / 3600) / sum(all, N);
    const mv = all.filter(w => w.moving > 0 && w.moving <= w.secs);
    return { n: all.length, k, off: sum(all, w => Math.abs(k * N(w) / (w.secs / 3600) - 1)) / all.length,
      docN: docs.length, docK: docs.length >= 3 ? sum(docs, x => x.h) / sum(docs, x => x.d) : null,
      move: mv.length ? sum(mv, w => w.moving) / sum(mv, w => w.secs) : null,
      maxKm: Math.max.apply(null, all.map(w => w.km)), maxGain: Math.max.apply(null, all.map(w => w.gain)), maxSteep: Math.max.apply(null, all.map(w => w.gain / w.km)) };
  }
  // The three times for one walk, in hours. pace is what learn() gave, or null.
  function times(a, pace) {
    const gain = a.gain || 0, nai = naismith(a.dist, gain), x = DOC[a.id] || null, steepness = gain / a.dist;
    const out = { nai: five(nai), doc: x ? { lo: x[0], hi: x[1], mid: mid(x), sum: x[2] === 'sum', by: x[3] || 'DOC' } : null, pred: null };
    if (!pace) return out;
    const steep = steepness > pace.maxSteep * 1.15, far = a.dist > pace.maxKm * 1.1, high = gain > pace.maxGain * 1.1;
    const own = nai * pace.k, share = x && pace.docK ? pace.docK : null, spread = Math.min(0.3, Math.max(0.1, pace.off * 1.25));
    // Much steeper than anything recorded: Naismith reads far too quick there, so lean on DOC alone if it has a time
    const v = share ? (steep ? mid(x) * share : (own + mid(x) * share) / 2) : own;
    let lo = share ? (steep ? x[0] * share : Math.min(own, x[0] * share)) : own, hi = share ? (steep ? x[1] * share : Math.max(own, x[1] * share)) : own;
    lo = Math.min(lo, v * (1 - spread)); hi = Math.max(hi, v * (1 + spread));
    if (steep || far || high) hi = Math.max(hi, x ? x[1] : v * 1.5); // beyond what has been recorded: the slow end goes out to DOC's own time
    const beyond = [far ? 'longer' : '', steep ? 'steeper' : '', high && !steep ? 'more climbing' : ''].filter(Boolean);
    out.pred = { v: five(v), lo: five(lo), hi: five(hi), move: pace.move ? five(v * pace.move) : null, beyond, usesDoc: !!share, steep };
    return out;
  }
  const api = { DOC, isWalk, match, learn, times, naismith, walked };
  if (typeof module !== 'undefined') module.exports = api; else window.WALK = api;
})();
