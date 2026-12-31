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
//   GARMIN_BASE      optional, for tests
//   PERSON           optional label for whose activities these are (default "conor")

import http from 'node:http';
import crypto from 'node:crypto';
import { unzipSync } from 'fflate';
import { Decoder, Stream } from '@garmin/fitsdk';

const PORT = process.env.PORT || 10000;
const BASE = (process.env.GARMIN_BASE || 'https://personal.connectapi.garmin.com').replace(/\/$/, '');
const ORIGIN = process.env.ALLOW_ORIGIN || '';
const PERSON = process.env.PERSON || 'conor';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';

// ── Garmin access token: lasts up to 24 hours, there are no refresh tokens ──
let token = null; // { value, exp }
function jwtExp(t) {
  try { return JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).exp * 1000; } catch (e) { return 0; }
}
async function getToken(force) {
  if (!force && token && token.exp - Date.now() > 60 * 60 * 1000) return token.value;
  const key = process.env.GARMIN_API_KEY;
  if (!key) throw problem(503, 'no_key', 'The Garmin key has not been added to the server yet.');
  const r = await fetch(BASE + TOKEN_PATH, { method: 'POST', headers: { Authorization: 'ApiKey ' + key.trim() } });
  const text = (await r.text()).trim();
  if (r.status === 401 || r.status === 403) throw problem(502, 'bad_key', 'Garmin did not accept the key. It may have expired or been deleted.');
  if (!r.ok) throw problem(502, 'garmin_down', 'Garmin answered ' + r.status + ' when asked for a token.');
  let value = text;
  if (text.startsWith('{')) { const j = JSON.parse(text); value = j.access_token || j.accessToken || j.token; }
  value = String(value || '').replace(/^"|"$/g, '');
  if (!value) throw problem(502, 'garmin_down', 'Garmin sent an empty token.');
  token = { value, exp: jwtExp(value) || Date.now() + 23 * 60 * 60 * 1000 };
  return value;
}
async function garmin(path, binary) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const t = await getToken(attempt > 0);
    const r = await fetch(BASE + path, { headers: { Authorization: 'Bearer ' + t, Accept: binary ? '*/*' : 'application/json' } });
    if (r.status === 401 && attempt === 0) continue; // token went stale: get a new one once
    if (r.status === 429) throw problem(429, 'slow_down', 'Garmin asked us to slow down. Try again in a few minutes.');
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

const listCache = new Map(); // "from|to" -> { at, items }
async function listWorkouts(from, to) {
  const k = from + '|' + to, hit = listCache.get(k);
  if (hit && Date.now() - hit.at < 3 * 60 * 1000) return hit.items;
  const items = [];
  for (let start = 0; start < 400; start += 50) {
    const page = await garmin(`/activitylist-service/activities/search/activities?start=${start}&limit=50&startDate=${from}&endDate=${to}`);
    const rows = Array.isArray(page) ? page : (page && (page.activities || page.activityList || page.items)) || [];
    rows.forEach(a => items.push(toWorkout(a)));
    if (rows.length < 50) break;
  }
  listCache.set(k, { at: Date.now(), items });
  return items;
}

// ── The recorded line and height profile, from the activity's FIT file ──
const trackCache = new Map();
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
  if (trackCache.has(id)) return trackCache.get(id);
  const zip = await garmin('/download-service/files/activity/' + id, true);
  let fit = null;
  if (zip[0] === 0x50 && zip[1] === 0x4b) { // a ZIP: take the first .fit inside
    const files = unzipSync(new Uint8Array(zip));
    const name = Object.keys(files).find(n => /\.fit$/i.test(n)) || Object.keys(files)[0];
    fit = name ? Buffer.from(files[name]) : null;
  } else fit = zip;
  const track = (fit && trackFromFit(fit)) || { pts: [], prof: [] };
  if (trackCache.size > 300) trackCache.clear();
  trackCache.set(id, track);
  return track;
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
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const head = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', Vary: 'Origin' };
  if (ORIGIN && req.headers.origin === ORIGIN) { head['Access-Control-Allow-Origin'] = ORIGIN; head['Access-Control-Allow-Headers'] = 'Authorization'; head['Access-Control-Max-Age'] = '600'; }
  const send = (status, body) => { res.writeHead(status, head); res.end(JSON.stringify(body)); };
  try {
    if (req.method === 'OPTIONS') { res.writeHead(204, head); return res.end(); }
    if (req.method !== 'GET') return send(405, { error: 'method' });
    if (url.pathname === '/' || url.pathname === '/health') return send(200, { ok: true }); // says nothing about whose it is
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    if (tooManyTries(ip)) return send(429, { error: 'slow_down' });
    if (!allowed(req)) { tries.get(ip).push(Date.now()); return send(401, { error: 'locked' }); }

    if (url.pathname === '/status') return send(200, { ok: true, garminKey: !!process.env.GARMIN_API_KEY, person: PERSON });
    if (url.pathname === '/workouts') {
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      if (!isDate(from) || !isDate(to)) return send(400, { error: 'dates' });
      return send(200, { workouts: await listWorkouts(from, to) });
    }
    const m = url.pathname.match(/^\/workouts\/garmin-(\d{1,20})\/track$/);
    if (m) return send(200, await getTrack(m[1]));
    return send(404, { error: 'not_found' });
  } catch (e) {
    if (!e.status) console.error('error:', e.message);
    send(e.status || 500, { error: e.code || 'server', message: e.status ? e.message : 'Something went wrong on the server.' });
  }
});

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  server.listen(PORT, () => console.log('listening on ' + PORT));
}
