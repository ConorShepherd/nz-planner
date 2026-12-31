// Garmin says "wait" (429): the server must stop asking, and say when to try again.
// With TEST_DATABASE_URL set, also checks a saved token is reused after a restart.
import http from 'node:http';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

let mode = '429', tokenCalls = 0, listCalls = 0;
const jwt = 'x.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 86400 })).toString('base64url') + '.y';
const fake = http.createServer((req, res) => {
  if (req.url.includes('/token')) { tokenCalls++; if (mode === '429') { res.writeHead(429, { 'Retry-After': '120' }); return res.end(); } return res.end(jwt); }
  listCalls++; res.setHeader('Content-Type', 'application/json'); res.end('[]');
});
await new Promise(r => fake.listen(0, r));
process.env.GARMIN_BASE = 'http://127.0.0.1:' + fake.address().port;
process.env.GARMIN_API_KEY = 'test-key';
process.env.SYNC_TOKEN_HASH = createHash('sha256').update('app-token').digest('hex');
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const start = async tag => { const m = await import('./server.js?' + tag); await new Promise(r => m.server.listen(0, r)); return m.server; };
const get = (s, p) => fetch('http://127.0.0.1:' + s.address().port + p, { headers: { Authorization: 'Bearer app-token' } });
const list = '/workouts?from=2026-12-18&to=2026-12-30';

if (process.env.TEST_DATABASE_URL) { const pg = (await import('pg')).default; const c = new pg.Client(process.env.TEST_DATABASE_URL); await c.connect(); await c.query('drop table if exists kv'); await c.end(); }
let s = await start('a');
const [a, b, c] = await Promise.all([get(s, list), get(s, list), get(s, list)]);
assert.equal(tokenCalls, 1, 'three calls at once ask Garmin for one token');
const ja = await a.json();
assert.equal(a.status, 429); assert.equal(ja.error, 'garmin_wait'); assert.ok(ja.seconds > 100 && ja.seconds <= 120, 'Retry-After is honoured');
assert.ok(Math.abs(ja.until - Date.now() - 120000) < 5000);
assert.equal((await (await get(s, list)).json()).error, 'garmin_wait');
assert.equal(tokenCalls, 1, 'nothing more goes to Garmin during the wait');
s.close();

if (process.env.TEST_DATABASE_URL) {
  mode = 'ok';
  s = await start('b'); // a restart during the wait still waits
  assert.equal((await (await get(s, list)).json()).error, 'garmin_wait'); assert.equal(tokenCalls, 1, 'the wait survives a restart');
  const pg = (await import('pg')).default; const cl = new pg.Client(process.env.TEST_DATABASE_URL); await cl.connect(); await cl.query(`update kv set v = jsonb_set(v, '{until}', '0') where name = 'garmin'`);
  s.close(); s = await start('c');
  assert.equal((await get(s, list)).status, 200); assert.equal(tokenCalls, 2);
  const saved = (await cl.query(`select v from kv where name = 'garmin'`)).rows[0].v; await cl.end();
  assert.ok(saved.token && !saved.token.includes(jwt) && !JSON.stringify(saved).includes('test-key'), 'the saved token is encrypted');
  s.close(); s = await start('d'); // a restart reuses the saved token
  assert.equal((await get(s, list)).status, 200); assert.equal(tokenCalls, 2, 'the saved token is reused after a restart');
  s.close();
  console.log('wait checks passed, with database');
} else console.log('wait checks passed (database part skipped)');
fake.close(); process.exit(0);
