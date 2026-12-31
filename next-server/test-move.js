// Moving to the lasting database: needs TEST_DATABASE_URL and TEST_DATABASE_URL_2 (empty). Checks every entry and its number arrive.
import assert from 'node:assert/strict'; import { createHash } from 'node:crypto'; import pg from 'pg';
const A = process.env.TEST_DATABASE_URL, B = process.env.TEST_DATABASE_URL_2;
for (const u of [A, B]) { const c = new pg.Client(u); await c.connect(); await c.query('drop table if exists entries; drop table if exists kv; drop sequence if exists entries_seq'); await c.end(); }
process.env.SYNC_TOKEN_HASH = createHash('sha256').update('tok').digest('hex'); process.env.DATABASE_URL = A;
const H = { Authorization: 'Bearer tok', 'Content-Type': 'application/json' };
const start = async tag => { const m = await import('./server.js?' + tag); await new Promise(r => m.server.listen(0, r)); return m.server; };
const post = (s, ch, since = 0) => fetch('http://127.0.0.1:' + s.address().port + '/state', { method: 'POST', headers: H, body: JSON.stringify({ since, changes: ch.map(x => ({ ...x, t: Date.now(), by: 'A' })) }) }).then(r => r.json());
let s = await start('a');
await post(s, [{ k: 'note|d', v: 'one' }, { k: 'done|d|x', v: true }]); const before = await post(s, [{ k: 'note|d', v: 'two' }]);
s.close();
process.env.NEON_DATABASE_URL = B; s = await start('b');
const after = await post(s, []);
assert.deepEqual(after.entries, before.entries, 'every entry arrives with the same number'); assert.equal(after.seq, before.seq);
const next = await post(s, [{ k: 'note|e', v: 'new' }], after.seq);
assert.equal(next.entries.length, 1); assert.ok(next.entries[0].seq > after.seq, 'numbering carries on');
s.close(); s = await start('c'); // a restart does not copy again or lose the new entry
assert.equal((await post(s, [])).entries.length, 3);
const c = new pg.Client(A); await c.connect(); assert.equal(Number((await c.query('select count(*) as n from entries')).rows[0].n), 2, 'the first database is only read'); await c.end();
console.log('move checks passed'); s.close(); process.exit(0);
