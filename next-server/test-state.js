// Checks saving and syncing against a real Postgres. Set TEST_DATABASE_URL to run it.
import crypto from 'node:crypto';
import assert from 'node:assert';
if (!process.env.TEST_DATABASE_URL) { console.log('skipped: set TEST_DATABASE_URL'); process.exit(0); }
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.SYNC_TOKEN_HASH = crypto.createHash('sha256').update('tok').digest('hex');
{ const pg = (await import('pg')).default; const c = new pg.Client(process.env.TEST_DATABASE_URL); await c.connect(); await c.query('drop table if exists entries; drop sequence if exists entries_seq'); await c.end(); }
const { server } = await import('./server.js');
await new Promise(r => server.listen(0, r));
const base = 'http://127.0.0.1:' + server.address().port;
const post = (body, tok = 'tok') => fetch(base + '/state', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
assert.equal((await post({}, 'nope')).status, 401, 'locked without the token');
const now = Date.now();
let a = await (await post({ since: 0, changes: [{ k: 'note|2026-12-30', v: 'Windy', t: now - 1000, by: 'A' }, { k: 'done|2026-12-31|Stop', v: true, t: now - 900, by: 'A' }] })).json();
assert.equal(a.entries.length, 2);
// Phone B was offline with an older note and a newer tick-off removal
let b = await (await post({ since: 0, changes: [{ k: 'note|2026-12-30', v: 'Older words', t: now - 5000, by: 'B' }, { k: 'done|2026-12-31|Stop', v: null, t: now - 100, by: 'B' }] })).json();
const byK = Object.fromEntries(b.entries.map(e => [e.k, e]));
assert.equal(byK['note|2026-12-30'].v, 'Windy', 'the newer note wins');
assert.equal(byK['done|2026-12-31|Stop'].v, null, 'the newer untick wins');
// Phone A asks for what changed since it last heard
let a2 = await (await post({ since: a.seq, changes: [] })).json();
assert.deepEqual(a2.entries.map(e => e.k), ['done|2026-12-31|Stop']);
assert.equal((await post({ changes: [{ k: '', t: 1 }] })).status, 400);
const plan = p => fetch(base + '/plan', { headers: p ? { Authorization: 'Bearer tok' } : {} });
assert.equal((await plan(false)).status, 401, 'the plan is locked without the token');
await post({ since: 0, changes: [{ k: 'full', v: { scheduled: { 'day-0': ['x'] } }, t: Date.now(), by: 'A' }] });
const pj = await (await plan(true)).json();
assert.deepEqual(pj.state.scheduled, { 'day-0': ['x'] }); assert.ok(pj.updated_at);
console.log('state checks passed');
server.close(); process.exit(0);
