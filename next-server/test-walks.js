// Checks that recorded walks are kept in our own database and given when Garmin refuses, against a stand-in for
// Garmin and a real Postgres. Set TEST_DATABASE_URL to run it.
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert';
if (!process.env.TEST_DATABASE_URL) { console.log('skipped: set TEST_DATABASE_URL'); process.exit(0); }
const jwt = 'x.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 86400 })).toString('base64url') + '.y';
const iso = d => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10), act = (id, d, name) => ({ activityId: id, activityName: name, startTimeLocal: iso(d) + ' 08:00:00', distance: 16000, duration: 21600, elevationGain: 900, activityType: { typeKey: 'hiking' } });
let asked = [], refuse = false, list = [act(1, 1, 'Ridge'), act(2, 9, 'Old walk')];
const fake = http.createServer((q, r) => { if (q.url.includes('/token')) return r.end(jwt); asked.push(q.url); if (refuse) { r.writeHead(429, { 'Retry-After': '36000' }); return r.end(); }
  const u = new URL(q.url, 'http://x'), a = u.searchParams.get('startDate'), z = u.searchParams.get('endDate'); r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify(list.filter(x => x.startTimeLocal.slice(0, 10) >= a && x.startTimeLocal.slice(0, 10) <= z))); });
await new Promise(r => fake.listen(0, r));
Object.assign(process.env, { DATABASE_URL: process.env.TEST_DATABASE_URL, GARMIN_BASE: 'http://127.0.0.1:' + fake.address().port, GARMIN_API_KEY: 'k', SYNC_TOKEN_HASH: crypto.createHash('sha256').update('tok').digest('hex') }); delete process.env.NEON_DATABASE_URL;
const pg = (await import('pg')).default, q = new pg.Client(process.env.TEST_DATABASE_URL); await q.connect();
await q.query('drop table if exists entries, tentries, trips, kv, mcp_grants, mcp_changes, workouts; drop sequence if exists entries_seq');
const { server } = await import('./server.js'); await new Promise(r => server.listen(0, r));
const B = 'http://127.0.0.1:' + server.address().port, H = { Authorization: 'Bearer tok', 'Content-Type': 'application/json' };
const get = async (a, z) => { const r = await fetch(`${B}/workouts?from=${iso(a)}&to=${iso(z)}`, { headers: H }); return { status: r.status, ...(await r.json()) }; };
const age = m => q.query(`update kv set v = jsonb_set(v, '{at}', to_jsonb(((v->>'at')::numeric - $1)::bigint)) where name = 'walks'`, [m * 60000]);
const names = r => r.workouts.map(w => w.name);

let r = await get(15, 0); assert.deepEqual(names(r), ['Ridge', 'Old walk']); assert.ok(!r.wait); assert.equal(asked.length, 1);
r = await get(2, 0); assert.deepEqual(names(r), ['Ridge']); assert.equal(asked.length, 1, 'a recent answer is not asked for again');
await age(60); r = await get(10, 8); assert.deepEqual(names(r), ['Old walk']); assert.equal(asked.length, 1, 'days long past are not asked for again');
list = [act(3, 0, 'Today'), act(1, 1, 'Ridge')]; r = await get(1, 0); assert.deepEqual(names(r), ['Today', 'Ridge']); assert.ok(asked[1].includes('startDate=' + iso(15)), 'the whole stretch is refreshed in the one request');
assert.equal((await q.query('select 1 from workouts where id = $1', ['garmin-2'])).rowCount, 0, 'a walk deleted on Garmin goes');
await age(60); refuse = true; r = await get(1, 0); assert.equal(r.status, 200); assert.deepEqual(names(r), ['Today', 'Ridge'], 'our own copy while Garmin refuses'); assert.ok(r.wait.until > Date.now()); const n = asked.length;
await get(1, 0); assert.equal(asked.length, n, 'nothing is sent while waiting');
r = await get(30, 0); assert.equal(r.status, 429, 'dates never fetched are not passed off as empty');
const give = b => fetch(B + '/workouts', { method: 'POST', headers: H, body: JSON.stringify(b) });
const walk = { id: 'garmin-9', name: 'From the phone', type: 'hiking', start: iso(20) + 'T09:00:00', km: 5, secs: 3600, pts: [[-35, 174], [-35.1, 174.1]], prof: [1, 2] };
assert.equal((await give({ from: iso(30), to: iso(0), at: Date.now() - 1000, workouts: [walk, { id: 'x' }, { ...walk, id: 'garmin-1', name: 'Not replaced', start: iso(1) + 'T08:00:00' }] })).status, 200);
r = await get(30, 0); assert.deepEqual(names(r), ['Today', 'Ridge', 'From the phone'], 'a phone fills the gaps and replaces nothing');
assert.deepEqual(await (await fetch(B + '/workouts/garmin-9/track', { headers: H })).json(), { pts: walk.pts, prof: [1, 2] }, 'its line needs no request');
assert.equal((await give({ from: 1 })).status, 400); assert.equal((await fetch(B + '/workouts', { method: 'POST', body: '{}' })).status, 401);
console.log('saved walks checks passed'); await q.end(); process.exit(0);
