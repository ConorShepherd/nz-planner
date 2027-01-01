// One trip as an assistant sees it: read from the same saved entries the phones use, worked out by the
// planner's rules, and changed by writing the same kind of entry a phone writes. Phones pick the changes
// up on their next sync, like any change made on another phone.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { appFile, rules } from './rules.js';

const pbkdf2 = promisify(crypto.pbkdf2);
export const tidy = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const oops = m => Object.assign(new Error(m), { say: true }); // a message meant for the assistant to read
export const BY = 'assistant';

// ── The trip's starting point ──
// A trip started in the app keeps it as the entry "base". The trip built into the app keeps it in the app's
// data.js, locked with the trip's phrase.
const opened = new Map();
async function homeBase(phrase) {
  const k = crypto.createHash('sha256').update(phrase).digest('hex'), hit = opened.get(k);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.trip;
  let text;
  try { text = await appFile('data.js'); } catch (e) { if (hit) return hit.trip; throw e; }
  if (hit && hit.text === text) { hit.at = Date.now(); return hit.trip; }
  const E = JSON.parse(/window\.TRIP_ENC\s*=\s*(\{[^}]*\})/.exec(text)[1]), b = s => Buffer.from(s, 'base64'), ct = b(E.ct);
  const key = await pbkdf2(tidy(phrase), b(E.salt), E.iter, 32, 'sha256');
  const d = crypto.createDecipheriv('aes-256-gcm', key, b(E.iv)); d.setAuthTag(ct.subarray(ct.length - 16));
  const t = JSON.parse(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString('utf8'));
  const trip = { base: t.state, gen: t.gen > 1 ? t.gen : 1, n: t.days.length, name: t.name || (t.state.tripConfig || {}).tripName || 'Trip' };
  opened.clear(); opened.set(k, { at: Date.now(), text, trip });
  return trip;
}
export async function canOpenHome(phrase) { try { return !!(await homeBase(phrase)); } catch (e) { return false; } }

// ── Saved entries ──
const CAP = 30 * 1024 * 1024;
async function readEntries(db, id) {
  const want = `(k like 'sched|%' or k like 'camp|%' or k like 'eve|%' or k like 'custom|%' or k like 'unote|%' or k like 'booked|%' or k like 'note|%' or k like 'order%' or k = 'base')`;
  const { rows } = id ? await db.query(`select k, v, t, seq from tentries where trip = $1 and ${want}`, [id]) : await db.query(`select k, v, t, seq from entries where ${want}`);
  const m = new Map(); rows.forEach(r => m.set(r.k, { v: r.v, t: Number(r.t), seq: Number(r.seq) })); return m;
}

export async function openTrip(db, who) { // who: { id } for a trip started in the app, { phrase } for the one built in
  const ent = await readEntries(db, who.id);
  let t;
  if (who.id) {
    const b = ent.get('base'); if (!b || !b.v || !b.v.tripConfig) throw oops('This trip has no saved settings yet. Open it once in the app first.');
    t = { base: b.v, gen: 1, n: b.v.tripConfig.numDays, name: b.v.tripConfig.tripName || 'Trip' };
  } else t = await homeBase(who.phrase);
  return new Trip(who.id || '', t, ent);
}

const isObj = v => v && typeof v === 'object';
class Trip {
  constructor(id, t, ent) {
    Object.assign(this, { id, ...t, ent });
    this.dk = i => (this.gen > 1 ? this.gen + '.' : '') + i;
    this.orderKey = this.gen > 1 ? 'order|' + this.gen : 'order';
    const [y, m, d] = this.base.tripConfig.startDate.split('-').map(Number);
    this.dates = Array.from({ length: this.n }, (_, i) => new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10));
  }
  raw(k) { const e = this.ent.get(k); return e ? e.v : null; }
  over(k) { const v = this.raw(k); return isObj(v) && 'v' in v ? v.v : undefined; } // what a phone calls an edit; undefined means "as the starting point has it"
  order() {
    const o = this.raw(this.orderKey);
    return Array.isArray(o) && o.length === this.n && [...o].sort((a, b) => a - b).every((v, i) => v === i) ? o : this.dates.map((_, i) => i);
  }
  state() { // the whole plan in the planner's shape: the same steps as buildState in the app
    const st = structuredClone(this.base), o = this.order(), each = (kind, f) => this.ent.forEach((_, k) => { if (k.startsWith(kind + '|')) { const v = this.over(k); if (v !== undefined) f(k.slice(kind.length + 1), v); } });
    st.customActivities = st.customActivities || []; st.userNotes = st.userNotes || {}; st.booked = st.booked || {};
    each('custom', (id, v) => { st.customActivities = st.customActivities.filter(a => a.id !== id); if (v) st.customActivities.push(v); });
    each('unote', (id, v) => { if (v) st.userNotes[id] = v; else delete st.userNotes[id]; });
    each('booked', (id, v) => { if (v) st.booked[id] = true; else delete st.booked[id]; });
    const out = { scheduled: {}, driveEve: {}, selectedCamp: {} }, pick = (kind, map, i) => { const v = this.over(kind + '|' + this.dk(i)); return v !== undefined ? v : (map || {})['day-' + i]; };
    for (let s = 0; s < this.n; s++) {
      const i = o[s], sc = pick('sched', st.scheduled, i), ev = pick('eve', st.driveEve, i), cp = pick('camp', st.selectedCamp, i);
      if (sc && sc.length) out.scheduled['day-' + s] = sc;
      if (ev) out.driveEve['day-' + s] = true;
      if (cp !== undefined && cp !== null) out.selectedCamp['day-' + s] = cp;
    }
    return Object.assign(st, out);
  }
  slot(date) {
    const s = this.dates.indexOf(date);
    if (s < 0) throw oops(`${date} is not in this trip, which runs from ${this.dates[0]} to ${this.dates[this.n - 1]}.`);
    return s;
  }
  key(kind, slot) { return kind + '|' + this.dk(this.order()[slot]); }
  stops(slot) { return (this.state().scheduled['day-' + slot] || []).slice(); }
  // The same trip with some entries replaced, to see what a change would do before it is saved
  with(changes) {
    const ent = new Map(this.ent); changes.forEach(c => ent.set(c.k, { ...(this.ent.get(c.k) || { t: 0, seq: 0 }), v: c.v }));
    return Object.assign(Object.create(Trip.prototype), this, { ent, seen: null, dk: this.dk });
  }
  async look(extra) { // worked out by the rules: days, and if asked places and overview
    if (!this.seen || (extra && extra.places && !this.seen.places) || (extra && extra.overview && !this.seen.overview)) this.seen = await rules({ state: this.state(), wait: 5000, ...extra });
    return this.seen;
  }
}

// When a night moves to another region, a campsite chosen from the old region's list is kept (evening drive) or
// cleared (any other change), exactly as the app does in dropStaleCamps. Returns extra changes and what to say.
function staleCamps(was, now, trip, keep) {
  const o = trip.order(), ch = [], said = [];
  now.forEach((d, s) => {
    const b = was[s]; if (d.zone === b.zone) return;
    const k = 'camp|' + trip.dk(o[s]), base = (trip.base.selectedCamp || {})['day-' + o[s]], over = trip.over(k), pick = over !== undefined ? over : base;
    if (pick === undefined || pick === null) return;
    const m = /^(.+)#(\d+)$/.exec(pick), name = b.camp ? b.camp.name : '';
    let v;
    if (m && m[1] === d.zone) v = +m[2];
    else if (keep && d.zone && name) { said.push(`Still sleeping at ${name} on ${trip.dates[s]}.`); if (m) return; v = b.zone + '#' + pick; }
    else { v = null; if (name) said.push(`The campsite chosen for ${trip.dates[s]} (${name}) was cleared, because that night moved to another region.`); }
    ch.push({ k, v: v === null && base === undefined ? null : { v } });
  });
  return { ch, said };
}

// ── Making a change ──
// plan(trip) works out the entries to write. If a phone saves one of them in the meantime nothing is written
// and the whole thing is worked out again from what is there now.
export async function change(ctx, plan) { // ctx: { db, turn, who, grant, client }
  for (let go = 0; go < 4; go++) {
    const trip = await openTrip(ctx.db, ctx.who), was = (await trip.look()).days;
    const p = await plan(trip, was);
    let changes = p.changes.slice(), next = trip.with(changes), said = [];
    if (!p.quiet) { // the plan itself changed: see what it does
      let now = (await next.look()).days;
      if (!p.moved) { const s = staleCamps(was, now, next, p.keepCamps); if (s.ch.length) { changes = changes.filter(c => !s.ch.some(x => x.k === c.k)).concat(s.ch); said = s.said; next = trip.with(changes); now = (await next.look()).days; } }
    }
    const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    changes = changes.filter(c => !same(trip.raw(c.k), c.v));
    if (!changes.length) return { trip, was, now: was, said: [], id: null, summary: 'Nothing needed changing: the trip is already like that.' };
    const id = await ctx.turn(() => write(ctx, trip, next, changes, p.summary, p.undoes));
    if (id) return { trip: next, was, now: p.quiet ? was : (await next.look()).days, said, id, summary: p.summary };
  }
  throw oops('Someone is changing this trip on their phone right now. Nothing was changed. Try again in a moment.');
}
async function write(ctx, trip, next, changes, summary, undoes) { // the number of the change, or null if a phone got there first
  const id = trip.id, c = await ctx.db.connect();
  try {
    await c.query('begin');
    if (id && Number((await c.query('select coalesce(sum(octet_length(v::text)), 0) as n from tentries where trip = $1', [id])).rows[0].n) > CAP) throw oops('This trip has used all its space on the server.');
    const undo = [];
    const put = async (k, v, t, seen) => { // seen: the entry's number when it was read; undefined means "whatever is there"
      const vals = [k, JSON.stringify(v), t, BY], guard = seen === undefined ? '' : ` where e.seq = ${Number(seen)}`;
      const set = `do update set v = excluded.v, t = greatest(excluded.t, e.t + 1), by = excluded.by, seq = excluded.seq${guard} returning seq`;
      return (id ? await c.query(`insert into tentries as e (k, v, t, by, trip, seq) values ($1, $2, $3, $4, $5, nextval('entries_seq')) on conflict (trip, k) ${set}`, [...vals, id])
        : await c.query(`insert into entries as e (k, v, t, by, seq) values ($1, $2, $3, $4, nextval('entries_seq')) on conflict (k) ${set}`, vals)).rows[0];
    };
    for (const x of changes) {
      const old = trip.ent.get(x.k), r = await put(x.k, x.v, Date.now(), old ? old.seq : 0);
      if (!r) { await c.query('rollback'); return null; }
      undo.push({ k: x.k, v: old ? old.v : null, now: x.v });
    }
    await put('full', next.state(), Date.now()); // the whole plan, for the morning report and the backup
    if (undoes) await c.query('update mcp_changes set undone = true where id = $1 and trip = $2', [undoes, id]);
    const r = await c.query('insert into mcp_changes (trip, grant_id, at, client, summary, undo) values ($1, $2, $3, $4, $5, $6) returning id', [id, ctx.grant, Date.now(), ctx.client, summary, JSON.stringify(undo)]);
    await c.query('delete from mcp_changes where trip = $1 and id <= $2', [id, Number(r.rows[0].id) - 5000]);
    await c.query('commit');
    return Number(r.rows[0].id);
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}
