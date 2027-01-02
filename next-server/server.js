// Trip companion sync server.
//
// Fetches one person's own Garmin Connect activities with their Personal API key and
// hands them to the trip companion app in one plain shape (see toWorkout), so workouts
// from other sources can arrive in the same form later.
//
// Nothing here is public: every data route needs the app's sync token, which the app
// derives from the trip passphrase. This server only ever holds a hash of that token.
//
// Settings (environment variables, set in the host's dashboard, never in the repo):
//   GARMIN_API_KEY   the Personal API key from Garmin Connect
//   SYNC_TOKEN_HASH  sha256 (hex) of the app's sync token
//   ALLOW_ORIGIN     the app's address, for the browser's cross-site check
//   DATABASE_URL     the private database that keeps what both phones change
//   GARMIN_BASE      optional, for tests
//   PERSON           optional label for whose activities these are (default "conor")

import http from 'node:http';
import crypto from 'node:crypto';
import { unzipSync } from 'fflate';
import { Decoder, Stream } from '@garmin/fitsdk';
import pg from 'pg';
import { makeMcp } from './mcp/index.js';

const PORT = process.env.PORT || 10000;
const BASE = (process.env.GARMIN_BASE || 'https://personal.connectapi.garmin.com').replace(/\/$/, '');
const ORIGIN = process.env.ALLOW_ORIGIN || '';
const PERSON = process.env.PERSON || 'conor';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';

// ── Garmin access token: lasts up to 24 hours, there are no refresh tokens ──
// Garmin limits how often a token may be asked for and does not publish the number, so:
// the token is kept in the database (encrypted with the Garmin key) and survives sleep and
// restarts; only one request for a token is ever in flight; and when Garmin says wait (429),
// nothing at all is sent to Garmin until the wait is over. The wait is kept in the database too.
let token = null;   // { value, exp }
let wait = { until: 0, fails: 0 };
let loaded = null, asking = null;
function jwtExp(t) {
  try { return JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).exp * 1000; } catch (e) { return 0; }
}
const encKey = () => crypto.createHash('sha256').update('garmin-token|' + (process.env.GARMIN_API_KEY || '').trim()).digest();
const keyId = () => crypto.createHash('sha256').update('kid|' + (process.env.GARMIN_API_KEY || '').trim()).digest('hex').slice(0, 12); // tells a replaced key apart, reveals nothing
function seal(text) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64');
}
function unseal(b64) {
  const b = Buffer.from(b64, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', encKey(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(b.length - 16));
  return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString('utf8');
}
function loadGarmin() { // once per start: read the saved token and any wait
  if (!loaded) loaded = (async () => {
    try {
      const r = await (await db()).query(`select v from kv where name = 'garmin'`);
      const v = r.rows[0] && r.rows[0].v;
      if (!v || v.kid !== keyId()) return; // a new Garmin key starts clean: the old key's wait and token don't apply
      wait = { until: v.until || 0, fails: v.fails || 0 };
      if (v.token && v.exp > Date.now()) token = { value: unseal(v.token), exp: v.exp };
    } catch (e) { if (e.code !== 'no_db') console.log('saved Garmin token not read:', e.code || e.name); }
  })();
  return loaded;
}
async function saveGarmin() {
  try {
    const v = { kid: keyId(), until: wait.until, fails: wait.fails, token: token ? seal(token.value) : null, exp: token ? token.exp : 0 };
    await (await db()).query(`insert into kv (name, v) values ('garmin', $1) on conflict (name) do update set v = excluded.v`, [JSON.stringify(v)]);
  } catch (e) { if (e.code !== 'no_db') console.log('Garmin token not saved:', e.code || e.name); }
}
function waiting() {
  const left = Math.ceil((wait.until - Date.now()) / 1000);
  if (left > 0) { const e = problem(429, 'garmin_wait', 'Garmin has asked us to wait before trying again.'); e.extra = { until: wait.until, seconds: left }; return e; }
  return null;
}
async function backOff(r, what) { // Garmin said 429: honour Retry-After, else 15 min, doubling, up to 6 hours
  const ra = r.headers.get('retry-after');
  let secs = ra && /^\d+$/.test(ra.trim()) ? +ra : ra && Date.parse(ra) ? (Date.parse(ra) - Date.now()) / 1000 : 0;
  wait.fails++;
  if (!(secs > 0)) secs = Math.min(15 * 60 * 2 ** (wait.fails - 1), 6 * 3600);
  secs = Math.min(Math.max(secs, 60), 24 * 3600);
  wait.until = Date.now() + secs * 1000;
  console.log('garmin 429 on', what, '| retry-after:', ra || 'none', '| headers:', [...r.headers.keys()].filter(h => /rate|limit|retry/i.test(h)).map(h => h + '=' + r.headers.get(h)).join(' ') || 'none', '| waiting', Math.round(secs), 's');
  await saveGarmin();
  return waiting();
}
async function getToken(force) {
  await loadGarmin();
  if (!force && token && token.exp - Date.now() > 10 * 60 * 1000) return token.value;
  const key = process.env.GARMIN_API_KEY;
  if (!key) throw problem(503, 'no_key', 'The Garmin key has not been added to the server yet.');
  const w = waiting(); if (w) throw w;
  if (!asking) asking = (async () => {
    const r = await fetch(BASE + TOKEN_PATH, { method: 'POST', headers: { Authorization: 'ApiKey ' + key.trim() } });
    const text = (await r.text()).trim();
    console.log('garmin token request answered', r.status);
    if (r.status === 429) throw await backOff(r, 'token');
    if (r.status === 401 || r.status === 403) throw problem(502, 'bad_key', 'Garmin did not accept the key. It may have expired or been deleted.');
    if (!r.ok) { wait.until = Date.now() + 15 * 60 * 1000; await saveGarmin(); throw problem(502, 'garmin_down', 'Garmin answered ' + r.status + ' when asked for a token.'); }
    let value = text;
    if (text.startsWith('{')) { const j = JSON.parse(text); value = j.access_token || j.accessToken || j.token; }
    value = String(value || '').replace(/^"|"$/g, '');
    if (!value) throw problem(502, 'garmin_down', 'Garmin sent an empty token.');
    token = { value, exp: jwtExp(value) || Date.now() + 23 * 60 * 60 * 1000 };
    wait = { until: 0, fails: 0 };
    await saveGarmin();
    return value;
  })().finally(() => { asking = null; });
  return asking;
}
async function garmin(path, binary) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const t = await getToken(attempt > 0);
    const w = waiting(); if (w) throw w;
    const r = await fetch(BASE + path, { headers: { Authorization: 'Bearer ' + t, Accept: binary ? '*/*' : 'application/json' } });
    if (r.status === 401 && attempt === 0) { token = null; continue; } // token went stale: get a new one once
    if (r.status === 429) throw await backOff(r, path.split('?')[0].replace(/\d{4,}/g, 'N'));
    if (!r.ok) throw problem(502, 'garmin_down', 'Garmin answered ' + r.status + ' for ' + path.split('?')[0]);
    return binary ? Buffer.from(await r.arrayBuffer()) : r.json();
  }
}

// ── One shape for every workout, whatever it came from ──
const num = v => (typeof v === 'number' && isFinite(v) ? v : null);
function pick(o, names) { for (const n of names) if (o[n] != null) return o[n]; return null; }
let loggedKeys = false;
function toWorkout(a) {
  if (!loggedKeys) { loggedKeys = true; console.log('garmin activity fields:', Object.keys(a).join(',')); } // names only, never values
  const type = a.activityType && typeof a.activityType === 'object' ? (a.activityType.typeKey || a.activityType.typeId) : a.activityType;
  const startLocal = pick(a, ['startTimeLocal', 'startTimeInLocal', 'startLocal']);
  const startGmt = pick(a, ['startTimeGMT', 'startTimeGmt', 'beginTimestamp', 'startTimeInSeconds']);
  const dist = num(pick(a, ['distance', 'distanceInMeters']));
  return {
    id: 'garmin-' + pick(a, ['activityId', 'id', 'summaryId']),
    source: 'garmin',
    person: PERSON,
    name: pick(a, ['activityName', 'name']) || 'Activity',
    type: String(type || 'other'),
    start: startLocal ? String(startLocal).replace(' ', 'T').slice(0, 19) : null, // local clock time where it was recorded
    startUtc: typeof startGmt === 'number' ? new Date(startGmt > 1e11 ? startGmt : startGmt * 1000).toISOString() : startGmt ? String(startGmt).replace(' ', 'T').slice(0, 19) + 'Z' : null,
    km: dist == null ? null : Math.round(dist / 100) / 10,
    gain: num(pick(a, ['elevationGain', 'totalElevationGainInMeters'])) == null ? null : Math.round(pick(a, ['elevationGain', 'totalElevationGainInMeters'])),
    secs: num(pick(a, ['duration', 'durationInSeconds', 'elapsedDuration'])) == null ? null : Math.round(pick(a, ['duration', 'durationInSeconds', 'elapsedDuration'])),
    moving: num(pick(a, ['movingDuration', 'movingDurationInSeconds'])) == null ? null : Math.round(pick(a, ['movingDuration', 'movingDurationInSeconds'])),
    hr: num(pick(a, ['averageHR', 'averageHeartRateInBeatsPerMinute'])) == null ? null : Math.round(pick(a, ['averageHR', 'averageHeartRateInBeatsPerMinute'])),
  };
}

// ── Recorded walks are kept in our own database ──
// Garmin allows an account only a handful of requests a day, and the free server forgets everything when it
// sleeps. So each walk is saved once fetched, each recorded line is fetched from Garmin only once ever, and when
// Garmin says wait, what we have is given with a note of how old it is. A phone also hands over what it
// already holds (POST /workouts). kv 'walks' says which dates are covered and when Garmin last answered.
async function savedWalks() {
  try {
    const p = await db(), cov = (await p.query(`select v from kv where name = 'walks'`)).rows[0];
    return { p, cov: cov ? cov.v : null };
  } catch (e) { if (e.code !== 'no_db') console.log('saved walks not read:', e.code || e.name); return { p: null, cov: null }; }
}
const setCover = (p, c) => p.query(`insert into kv (name, v) values ('walks', $1) on conflict (name) do update set v = excluded.v`, [JSON.stringify(c)]);
// maxAge: how old, in minutes, our own copy may be before Garmin is asked. Returns { items, at, wait }: at is when
// Garmin last answered, and wait is set when it was asked (or could not be) and only our own copy could be given.
async function listWorkouts(from, to, maxAge = 10) {
  const { p, cov } = await savedWalks(), covers = cov && cov.from <= from;
  const mine = async () => (await p.query(`select v from workouts where day >= $1 and day <= $2 order by v->>'start' desc`, [from, to])).rows.map(r => r.v);
  // Old enough days can't gain a walk any more: watches are synced within a day or two.
  const settled = covers && Date.parse(to) + 72 * 3600000 < cov.at;
  if (covers && cov.to >= to && (settled || Date.now() - cov.at < maxAge * 60000)) return { items: await mine(), at: cov.at };
  const a = covers ? cov.from : from, z = cov && cov.to > to ? cov.to : to, items = []; // ask for everything covered so far at once: it is the same one request
  try {
    for (let start = 0; start < 400; start += 50) {
      const page = await garmin(`/activitylist-service/activities/search/activities?start=${start}&limit=50&startDate=${a}&endDate=${z}`);
      const rows = Array.isArray(page) ? page : (page && (page.activities || page.activityList || page.items)) || [];
      rows.forEach(x => items.push(toWorkout(x)));
      if (rows.length < 50) break;
    }
  } catch (e) {
    if (!covers || !/^(garmin_|no_key|bad_key)/.test(e.code || '')) throw e;
    return { items: await mine(), at: cov.at, wait: { code: e.code, until: e.extra ? e.extra.until : null } };
  }
  const at = Date.now();
  if (p) {
    await keepWalks(p, items, true);
    await p.query('delete from workouts where day >= $1 and day <= $2 and not (id = any($3))', [a, z, items.map(w => w.id)]); // deleted on Garmin
    await setCover(p, { from: a, to: z, at });
  }
  return { items: items.filter(w => { const d = dayOf(w); return d >= from && d <= to; }), at };
}
const dayOf = w => String(w.start || w.startUtc || '').slice(0, 10);
async function keepWalks(p, items, newer) { // newer: these came from Garmin just now, so they replace what is there
  for (const w of items) if (isDate(dayOf(w))) await p.query(`insert into workouts (id, day, v) values ($1, $2, $3) on conflict (id) do ${newer ? 'update set day = excluded.day, v = excluded.v' : 'nothing'}`, [w.id, dayOf(w), JSON.stringify(w)]);
}
// What a phone already fetched, so it is here too even while Garmin is refusing. Only fills gaps.
const text = (v, n) => (v == null ? null : String(v).slice(0, n));
const line = (v, max, ok) => (Array.isArray(v) && v.length <= max && v.every(ok) ? v : null);
async function takeWalks(b) {
  if (!isDate(b.from) || !isDate(b.to) || b.to < b.from || !(num(b.at) > 0) || !Array.isArray(b.workouts) || b.workouts.length > 400) throw problem(400, 'bad_walks', 'The walks were not readable.');
  const p = await db(), good = b.workouts.filter(w => w && /^garmin-\d{1,20}$/.test(w.id) && isDate(dayOf(w)));
  await keepWalks(p, good.map(w => ({ id: w.id, source: 'garmin', person: PERSON, name: text(w.name, 200) || 'Activity', type: text(w.type, 60) || 'other', start: text(w.start, 19), startUtc: text(w.startUtc, 24), km: num(w.km), gain: num(w.gain), secs: num(w.secs), moving: num(w.moving), hr: num(w.hr) })));
  for (const w of good) {
    const pts = line(w.pts, 200, x => Array.isArray(x) && x.length === 2 && x.every(n => num(n) != null)), prof = line(w.prof, 100, n => num(n) != null);
    if (pts) await p.query('update workouts set track = $2 where id = $1 and track is null', [w.id, JSON.stringify({ pts, prof: prof || [] })]);
  }
  const { cov } = await savedWalks(), at = Math.min(b.at, Date.now());
  if (!cov) await setCover(p, { from: b.from, to: b.to, at });
  else if (b.from <= cov.to && b.to >= cov.from) await setCover(p, { from: b.from < cov.from ? b.from : cov.from, to: b.to > cov.to ? b.to : cov.to, at: Math.max(at, cov.at) });
  return { ok: true, kept: good.length };
}

// ── The recorded line and height profile, from the activity's FIT file ──
const SEMI = 180 / 2 ** 31;
function sample(arr, n) {
  if (arr.length <= n) return arr;
  const out = []; for (let i = 0; i < n; i++) out.push(arr[Math.round(i * (arr.length - 1) / (n - 1))]); return out;
}
export function trackFromFit(buf) {
  const dec = new Decoder(Stream.fromBuffer(buf));
  if (!dec.isFIT()) return null;
  const { messages } = dec.read();
  const recs = (messages.recordMesgs || []).filter(r => r.positionLat != null && r.positionLong != null);
  if (recs.length < 2) return { pts: [], prof: [] };
  const pts = sample(recs, 150).map(r => [+(r.positionLat * SEMI).toFixed(5), +(r.positionLong * SEMI).toFixed(5)]);
  const prof = sample(recs.map(r => r.enhancedAltitude ?? r.altitude).filter(e => e != null && isFinite(e)), 60).map(e => Math.round(e));
  return { pts, prof };
}
async function getTrack(id) {
  const { p } = await savedWalks(), had = p && (await p.query('select track from workouts where id = $1', ['garmin-' + id])).rows[0];
  if (had && had.track) return had.track;
  const zip = await garmin('/download-service/files/activity/' + id, true);
  let fit = null;
  if (zip[0] === 0x50 && zip[1] === 0x4b) { // a ZIP: take the first .fit inside
    const files = unzipSync(new Uint8Array(zip));
    const name = Object.keys(files).find(n => /\.fit$/i.test(n)) || Object.keys(files)[0];
    fit = name ? Buffer.from(files[name]) : null;
  } else fit = zip;
  const track = (fit && trackFromFit(fit)) || { pts: [], prof: [] };
  if (p) await p.query('update workouts set track = $2 where id = $1', ['garmin-' + id, JSON.stringify(track)]);
  return track;
}

// ── What the phones change: ticks, notes, moved days, tracks, photos ──
// Each change is one entry with the time it was made. The newest entry for a key wins,
// so two phones can change different things while offline and nothing is lost.
let pool = null, ready = null;
const sslFor = url => (/sslmode=require|\.render\.com|\.neon\.tech/.test(url) ? { rejectUnauthorized: false } : undefined);
const SCHEMA = `create sequence if not exists entries_seq;
  create table if not exists entries (k text primary key, v jsonb, t bigint not null, by text, seq bigint not null);
  create table if not exists kv (name text primary key, v jsonb);
  create index if not exists entries_seq_idx on entries (seq);
  create table if not exists trips (id text primary key, hash text not null, made bigint not null);
  create table if not exists tentries (trip text not null, k text not null, v jsonb, t bigint not null, by text, seq bigint not null, primary key (trip, k));
  create index if not exists tentries_seq_idx on tentries (trip, seq);
  create table if not exists workouts (id text primary key, day text not null, v jsonb not null, track jsonb);
  create table if not exists mcp_grants (id text primary key, trip text not null, client text, may text not null, made bigint not null, n int not null, off boolean not null default false);
  create table if not exists mcp_changes (id bigserial primary key, trip text not null, grant_id text not null, at bigint not null, client text, summary text, undo jsonb not null, undone boolean not null default false);
  create index if not exists mcp_changes_trip_idx on mcp_changes (trip, id);`;
// The lasting database is NEON_DATABASE_URL when it is set; otherwise the first one (DATABASE_URL).
// The first time the lasting one is used and found empty, everything is copied across from the first,
// keeping each entry's number, so phones carry on exactly where they were. The first is only read.
async function copyAcross(to, fromUrl) {
  const n = Number((await to.query('select count(*) as n from entries')).rows[0].n);
  if (n > 0) return;
  const from = new pg.Pool({ connectionString: fromUrl, max: 1, ssl: sslFor(fromUrl) });
  try {
    const has = (await from.query(`select to_regclass('entries') as t`)).rows[0].t;
    if (!has) return;
    const c = await to.connect();
    try {
      await c.query('begin');
      let last = 0, copied = 0;
      for (;;) {
        const { rows } = await from.query('select k, v, t, by, seq from entries where seq > $1 order by seq limit 50', [last]);
        if (!rows.length) break;
        for (const r of rows) await c.query('insert into entries (k, v, t, by, seq) values ($1, $2, $3, $4, $5) on conflict (k) do nothing', [r.k, JSON.stringify(r.v), r.t, r.by, r.seq]);
        last = Number(rows[rows.length - 1].seq); copied += rows.length;
      }
      // trips started in the app, and their entries (tables that an older first database may not have)
      const tr = await from.query('select id, hash, made from trips').catch(() => ({ rows: [] }));
      for (const r of tr.rows) await c.query('insert into trips (id, hash, made) values ($1, $2, $3) on conflict (id) do nothing', [r.id, r.hash, r.made]);
      let tl = 0, tcopied = 0;
      for (;;) {
        const { rows } = await from.query('select trip, k, v, t, by, seq from tentries where seq > $1 order by seq limit 50', [tl]).catch(() => ({ rows: [] }));
        if (!rows.length) break;
        for (const r of rows) await c.query('insert into tentries (trip, k, v, t, by, seq) values ($1, $2, $3, $4, $5, $6) on conflict (trip, k) do nothing', [r.trip, r.k, JSON.stringify(r.v), r.t, r.by, r.seq]);
        tl = Number(rows[rows.length - 1].seq); tcopied += rows.length;
      }
      if (tr.rows.length) console.log('database: copied', tr.rows.length, 'app-made trips with', tcopied, 'entries');
      const kv = await from.query(`select name, v from kv`).catch(() => ({ rows: [] }));
      for (const r of kv.rows) await c.query('insert into kv (name, v) values ($1, $2) on conflict (name) do nothing', [r.name, JSON.stringify(r.v)]);
      const wk = await from.query('select id, day, v, track from workouts').catch(() => ({ rows: [] }));
      for (const r of wk.rows) await c.query('insert into workouts (id, day, v, track) values ($1, $2, $3, $4) on conflict (id) do nothing', [r.id, r.day, JSON.stringify(r.v), r.track ? JSON.stringify(r.track) : null]);
      const gr = await from.query('select id, trip, client, may, made, n, off from mcp_grants').catch(() => ({ rows: [] })); // connected assistants stay connected
      for (const r of gr.rows) await c.query('insert into mcp_grants (id, trip, client, may, made, n, off) values ($1, $2, $3, $4, $5, $6, $7) on conflict (id) do nothing', [r.id, r.trip, r.client, r.may, r.made, r.n, r.off]);
      const top = Math.max(last, Number((await from.query(`select last_value from entries_seq`)).rows[0].last_value));
      await c.query(`select setval('entries_seq', $1)`, [Math.max(top, 1)]);
      await c.query('commit');
      console.log('database: copied', copied, 'entries to the lasting database');
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  } finally { await from.end().catch(() => {}); }
}
function db() {
  const first = process.env.DATABASE_URL, lasting = process.env.NEON_DATABASE_URL, url = (lasting || first || '').trim();
  if (!url) throw problem(503, 'no_db', 'The database has not been connected to the server yet.');
  if (!pool) {
    const p = pool = new pg.Pool({ connectionString: url, max: 3, ssl: sslFor(url) });
    ready = p.query(SCHEMA).then(() => (lasting && first && lasting.trim() !== first.trim() ? copyAcross(p, first) : null));
    ready.catch(e => { console.log('database: could not be opened:', e.code || e.name); pool = null; });
  }
  return ready.then(() => pool);
}
async function readBody(req, max) {
  const parts = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw problem(413, 'too_big', 'That change is too large to save.'); parts.push(c); }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); } catch (e) { throw problem(400, 'bad_json', 'The request was not readable.'); }
}
// Writes take turns, so a number given out by entries_seq is always saved before a phone is told of a higher one.
// Otherwise a phone could skip past a change that was still being saved.
let writing = Promise.resolve();
function turn(f) { const r = writing.then(f); writing = r.catch(() => {}); return r; }
const syncState = (body, trip) => turn(() => syncNow(body, trip));
// trip: undefined for the first trip (table entries, untouched by anything else), or the id of a trip started
// in the app, whose entries live in their own table and can never be read or written through another trip.
async function syncNow(body, trip) {
  const p = await db();
  const changes = Array.isArray(body.changes) ? body.changes : [];
  if (changes.length > 500) throw problem(400, 'too_many', 'Too many changes at once.');
  if (trip && changes.length) {
    const used = Number((await p.query('select coalesce(sum(octet_length(v::text)), 0) as n from tentries where trip = $1', [trip])).rows[0].n);
    if (used > TRIP_MAX_BYTES) throw problem(413, 'trip_full', 'This trip has used all its space on the server.');
  }
  const since0 = Number(body.since) || 0;
  // A day's list of stops is not simply overwritten: if another phone has saved that day since this phone last
  // heard from the server, the change is left out and that phone's entry comes back below, so the app can merge
  // the two and send the result. Without this, two phones finding signal together would lose one edit.
  for (const c of changes) {
    if (typeof c.k !== 'string' || !c.k || c.k.length > 300 || typeof c.t !== 'number' || !isFinite(c.t)) throw problem(400, 'bad_change', 'A change was not readable.');
    const t = Math.min(Math.round(c.t), Date.now() + 5 * 60 * 1000); // a phone with a fast clock can't lock a key forever
    const v = JSON.stringify(c.v === undefined ? null : c.v), by = String(c.by || '').slice(0, 40);
    if (trip) await p.query(`insert into tentries (trip, k, v, t, by, seq) values ($1, $2, $3, $4, $5, nextval('entries_seq'))
      on conflict (trip, k) do update set v = excluded.v, t = excluded.t, by = excluded.by, seq = excluded.seq where tentries.t < excluded.t and not (tentries.k like 'sched|%' and tentries.seq > $6 and tentries.by is distinct from excluded.by)`, [trip, c.k, v, t, by, since0]);
    else await p.query(`insert into entries (k, v, t, by, seq) values ($1, $2, $3, $4, nextval('entries_seq'))
      on conflict (k) do update set v = excluded.v, t = excluded.t, by = excluded.by, seq = excluded.seq where entries.t < excluded.t and not (entries.k like 'sched|%' and entries.seq > $5 and entries.by is distinct from excluded.by)`, [c.k, v, t, by, since0]);
  }
  const since = Number(body.since) || 0;
  const { rows } = trip
    ? await p.query('select k, v, t, by, seq, octet_length(v::text) as size from tentries where trip = $1 and seq > $2 order by seq limit 400', [trip, since])
    : await p.query('select k, v, t, by, seq, octet_length(v::text) as size from entries where seq > $1 order by seq limit 400', [since]);
  const out = []; let bytes = 0, more = rows.length === 400;
  for (const r of rows) {
    if (out.length && bytes + Number(r.size) > 1500000) { more = true; break; }
    bytes += Number(r.size); out.push({ k: r.k, v: r.v, t: Number(r.t), by: r.by, seq: Number(r.seq) });
  }
  return { seq: out.length ? out[out.length - 1].seq : since, more, entries: out };
}

// Trips started in the app. The app turns the trip's phrase into an id and a token; the server keeps only the
// token's hash. Free database, so the numbers are capped.
const TRIP_MAX = 200, TRIP_MAX_BYTES = 30 * 1024 * 1024, started = [];
const hashOf = tok => crypto.createHash('sha256').update(tok).digest('hex');
async function tripRoute(req, url, send, ip) {
  const m = /^\/t\/([0-9a-f]{32})\/(start|state)$/.exec(url.pathname);
  if (!m || req.method !== 'POST') return send(404, { error: 'not_found' });
  const id = m[1], tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!/^[0-9a-f]{64}$/.test(tok)) return send(401, { error: 'locked' });
  const p = await db();
  if (!p) return send(503, { error: 'no_database' });
  const row = (await p.query('select hash from trips where id = $1', [id])).rows[0];
  const same = row && crypto.timingSafeEqual(Buffer.from(row.hash), Buffer.from(hashOf(tok)));
  if (m[2] === 'start') {
    if (row) return same ? send(200, { ok: true, existed: true }) : send(409, { error: 'taken' });
    const now = Date.now(); while (started.length && now - started[0] > 3600000) started.shift();
    if (started.length >= 20) return send(429, { error: 'slow_down', message: 'Too many trips were started in the last hour. Try again later.' });
    if (Number((await p.query('select count(*) as n from trips')).rows[0].n) >= TRIP_MAX) return send(507, { error: 'full', message: 'No room for more trips on this server.' });
    await p.query('insert into trips (id, hash, made) values ($1, $2, $3) on conflict (id) do nothing', [id, hashOf(tok), now]); started.push(now);
    return send(200, { ok: true });
  }
  if (!row) return send(404, { error: 'no_trip' });
  if (!same) { tries.get(ip + '|' + id).push(Date.now()); return send(401, { error: 'locked' }); }
  return send(200, await syncState(await readBody(req, 2500000), id));
}

// ── HTTP ──
function problem(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
function allowed(req) {
  const want = process.env.SYNC_TOKEN_HASH || '';
  const got = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!want || !got) return false;
  const a = Buffer.from(crypto.createHash('sha256').update(got).digest('hex')), b = Buffer.from(want.trim().toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const tries = new Map(); // wrong-token attempts per address, to slow guessing
function tooManyTries(ip) {
  const now = Date.now(), t = (tries.get(ip) || []).filter(x => now - x < 10 * 60 * 1000);
  tries.set(ip, t); return t.length >= 20;
}
const mcp = makeMcp({ db: async () => db(), turn, garmin: (from, to) => listWorkouts(from, to, 30) }); // Claude and other assistants: see mcp/
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const head = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', Vary: 'Origin' };
  if (ORIGIN && req.headers.origin === ORIGIN) { head['Access-Control-Allow-Origin'] = ORIGIN; head['Access-Control-Allow-Headers'] = 'Authorization, Content-Type'; head['Access-Control-Allow-Methods'] = 'GET, POST'; head['Access-Control-Max-Age'] = '600'; }
  const send = (status, body) => {
    if (url.pathname !== '/health' && url.pathname !== '/') console.log(req.method, url.pathname, status, body && body.error ? body.error : ''); // no values, no tokens
    res.writeHead(status, head); res.end(JSON.stringify(body));
  };
  try {
    if (/^\/(mcp$|oauth\/|\.well-known\/)/.test(url.pathname) && await mcp(req, res, url, String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0]).trim())) return;
    if (req.method === 'OPTIONS') { res.writeHead(204, head); return res.end(); }
    if (req.method !== 'GET' && req.method !== 'POST') return send(405, { error: 'method' });
    if (url.pathname === '/' || url.pathname === '/health') return send(200, { ok: true }); // says nothing about whose it is
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const tm = /^\/t\/([0-9a-f]{32})\//.exec(url.pathname), who = ip + '|' + (tm ? tm[1] : 'own'); // counted per address and per trip
    if (tooManyTries(who)) return send(429, { error: 'slow_down' });
    if (url.pathname.startsWith('/t/')) return await tripRoute(req, url, send, ip);
    if (!allowed(req)) { tries.get(who).push(Date.now()); return send(401, { error: 'locked' }); }

    if (req.method === 'POST') {
      if (url.pathname === '/state') return send(200, await syncState(await readBody(req, 2500000)));
      if (url.pathname === '/workouts') return send(200, await takeWalks(await readBody(req, 2500000)));
    }
    if (req.method === 'GET' && url.pathname === '/plan') { // the whole plan in the planner's shape, for the morning report and the backup
      const r = await (await db()).query(`select v, t, by from entries where k = 'full'`);
      if (!r.rows[0] || !r.rows[0].v) return send(404, { error: 'no_plan', message: 'No plan has been saved from a phone yet.' });
      return send(200, { state: r.rows[0].v, updated_at: new Date(Number(r.rows[0].t)).toISOString(), by: r.rows[0].by });
    }
    if (req.method === 'GET' && url.pathname === '/export') { // read-only: every saved entry, in pages, for the daily backup
      const out = await syncState({ since: Number(url.searchParams.get('since')) || 0, changes: [] });
      return send(200, out);
    }
    if (req.method === 'POST') return send(404, { error: 'not_found' });
    if (url.pathname === '/status') return send(200, { ok: true, garminKey: !!process.env.GARMIN_API_KEY, database: !!(process.env.NEON_DATABASE_URL || process.env.DATABASE_URL), lasting: !!process.env.NEON_DATABASE_URL, person: PERSON });
    if (url.pathname === '/workouts') {
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      if (!isDate(from) || !isDate(to)) return send(400, { error: 'dates' });
      const got = await listWorkouts(from, to);
      return send(200, { workouts: got.items, at: got.at, wait: got.wait });
    }
    const m = url.pathname.match(/^\/workouts\/garmin-(\d{1,20})\/track$/);
    if (m) return send(200, await getTrack(m[1]));
    return send(404, { error: 'not_found' });
  } catch (e) {
    if (!e.status) console.error('error:', e.message);
    send(e.status || 500, Object.assign({ error: e.code || 'server', message: e.status ? e.message : 'Something went wrong on the server.' }, e.extra || {}));
  }
});

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  server.listen(PORT, () => console.log('listening on ' + PORT));
  if (process.env.NEON_DATABASE_URL) db().then(() => console.log('database: the lasting database is in use'), () => {});
  // Garmin is never asked at start: its daily allowance is too small to spend on waking up.
}
