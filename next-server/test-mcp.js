// Checks the assistant connection end to end against a real Postgres and the planner's real rules, on a made-up
// trip. Set TEST_DATABASE_URL to run it. Road times are off, so nothing leaves this computer.
import crypto from 'node:crypto';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
if (!process.env.TEST_DATABASE_URL) { console.log('skipped: set TEST_DATABASE_URL'); process.exit(0); }
const PHRASE = 'made up test trip 123', dir = fs.mkdtempSync(os.tmpdir() + '/mcp-');
const sha = s => crypto.createHash('sha256').update(s).digest('hex'), pb = (p, salt, n) => crypto.pbkdf2Sync(p, salt, 250000, n, 'sha256').toString('hex');
const cfg = { startDate: '2030-01-05', numDays: 12, arrivalAirport: 'AKL', arrivalNote: '', flightTime: '', flightDest: '', startAirport: 'CHC', camperNote: '', tripName: 'Test trip', niTargetDays: 5, selfContained: false, lockedDays: {}, region: 'nz', timeZone: 'Pacific/Auckland' };
const base = { tripConfig: cfg, scheduled: { 'day-1': ['ni-cape-brett-1'], 'day-2': ['ni-cape-brett-2'], 'day-4': ['ni-rangitoto'] }, driveEve: {}, selectedCamp: {}, customActivities: [], userNotes: {}, booked: {} };
fs.copyFileSync(new URL('../next/engine.html', import.meta.url), dir + '/engine.html');
{ const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', crypto.pbkdf2Sync(PHRASE, salt, 1000, 32, 'sha256'), iv);
  const ct = Buffer.concat([c.update(JSON.stringify({ state: base, gen: 2, days: Array(12).fill({}) })), c.final(), c.getAuthTag()]), b = x => x.toString('base64');
  fs.writeFileSync(dir + '/data.js', 'window.TRIP_ENC = ' + JSON.stringify({ salt: b(salt), iv: b(iv), iter: 1000, ct: b(ct) }) + ';\nwindow.COAST = [];'); }
Object.assign(process.env, { DATABASE_URL: process.env.TEST_DATABASE_URL, APP_DIR: dir, ROADS: 'off', SYNC_TOKEN_HASH: sha(pb(PHRASE, 'trip-companion-sync-v1', 32)) });
delete process.env.NEON_DATABASE_URL;
const pg = (await import('pg')).default, q = new pg.Client(process.env.TEST_DATABASE_URL); await q.connect();
await q.query('drop table if exists entries, tentries, trips, kv, mcp_grants, mcp_changes; drop sequence if exists entries_seq');
const { server } = await import('./server.js'); const { stopRules } = await import('./mcp/rules.js');
await new Promise(r => server.listen(0, r));
const B = 'http://127.0.0.1:' + server.address().port, J = { 'Content-Type': 'application/json' };
const post = (p, b, h) => fetch(B + p, { method: 'POST', redirect: 'manual', headers: { ...J, ...h }, body: JSON.stringify(b) });
const formPost = (p, o) => fetch(B + p, { method: 'POST', redirect: 'manual', body: new URLSearchParams(o) });

// ── Signing in ──
let r = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
assert.equal(r.status, 401); const prm = /resource_metadata="([^"]+)"/.exec(r.headers.get('www-authenticate'))[1];
assert.equal((await (await fetch(prm)).json()).resource, B + '/mcp');
assert.deepEqual((await (await fetch(B + '/.well-known/oauth-authorization-server')).json()).code_challenge_methods_supported, ['S256']);
assert.equal((await post('/oauth/register', { redirect_uris: ['http://evil.example/cb'] })).status, 400, 'plain http is refused');
assert.equal((await post('/oauth/register', { redirect_uris: ['javascript:alert(1)'] })).status, 400);
const CB = 'https://claude.ai/api/mcp/auth_callback', cid = (await (await post('/oauth/register', { client_name: 'Claude <b>', redirect_uris: [CB, 'http://localhost/callback'] })).json()).client_id;
const ver = crypto.randomBytes(32).toString('base64url'), ask = { response_type: 'code', client_id: cid, redirect_uri: CB, state: 's&1', code_challenge: crypto.createHash('sha256').update(ver).digest('base64url'), code_challenge_method: 'S256', resource: B + '/mcp' };
r = await fetch(B + '/oauth/authorize?' + new URLSearchParams(ask)); let t = await r.text();
assert.equal(r.status, 200); assert.ok(t.includes('Claude &lt;b&gt;') && t.includes('<b>claude.ai</b>') && !t.includes('Claude <b>')); assert.ok(r.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
assert.equal((await fetch(B + '/oauth/authorize?' + new URLSearchParams({ ...ask, redirect_uri: 'https://evil.example/' }), { redirect: 'manual' })).status, 400, 'an unregistered return address gets nothing');
assert.equal((await fetch(B + '/oauth/authorize?' + new URLSearchParams({ ...ask, redirect_uri: 'http://localhost:3118/callback' }))).status, 200, 'any port on their own computer');
assert.ok((await fetch(B + '/oauth/authorize?' + new URLSearchParams({ ...ask, code_challenge: '' }), { redirect: 'manual' })).headers.get('location').includes('error=invalid_request'));
r = await formPost('/oauth/authorize', { ...ask, phrase: 'wrong words here now 999' }); assert.equal(r.status, 200); assert.ok((await r.text()).includes('No trip has that phrase'));
async function connect(phrase, may = 'write') {
  const a = await formPost('/oauth/authorize', { ...ask, phrase, may }); assert.equal(a.status, 302); const u = new URL(a.headers.get('location'));
  assert.equal(u.searchParams.get('state'), 's&1'); assert.equal(u.searchParams.get('iss'), B);
  const g = { grant_type: 'authorization_code', code: u.searchParams.get('code'), client_id: cid, redirect_uri: CB };
  assert.equal((await formPost('/oauth/token', { ...g, code_verifier: 'x'.repeat(43) })).status, 400, 'the verifier is checked');
  const k = await (await formPost('/oauth/token', { ...g, code_verifier: ver })).json(); assert.ok(k.access_token); return { ...k, g };
}
let id = 1;
const rpc = async (k, method, params) => (await (await post('/mcp', { jsonrpc: '2.0', id: ++id, method, params }, { Authorization: 'Bearer ' + k.access_token })).json());
const call = async (k, name, args = {}) => { const j = await rpc(k, 'tools/call', { name, arguments: args }); assert.ok(j.result, JSON.stringify(j)); const x = j.result.content[0].text; if (j.result.isError) return { refused: x }; return JSON.parse(x); };
const me = await connect('  Made up-test TRIP 123 ');

// ── The protocol, old and new ──
assert.equal((await rpc(me, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {} })).result.protocolVersion, '2025-06-18');
const V = { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } };
let j = await rpc(me, 'tools/list', V); assert.equal(j.result.resultType, 'complete'); assert.ok(j.result.ttlMs); assert.ok(j.result.tools.length >= 17);
assert.ok((await rpc(me, 'server/discover', V)).result.supportedVersions.includes('2026-07-28'));
assert.equal((await rpc(me, 'tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } })).error.code, -32022);
assert.equal((await post('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, { Authorization: 'Bearer ' + me.access_token })).status, 202);

// ── Reading and changing the trip built into the app (generation 2 keys) ──
let g = await call(me, 'get_trip'); assert.equal(g.days.length, 12); assert.equal(g.days[1].stops[0].id, 'ni-cape-brett-1'); assert.ok(g.important);
const places = (await call(me, 'search_places', { query: 'cathedral cove' })).places; assert.ok(places.length); const cove = places[0].id;
let c = await call(me, 'add_stop', { date: '2030-01-10', place_id: cove }); assert.ok(c.change_id); assert.equal(c.days[0].stops[0].id, cove);
const entry = async k => (await q.query('select v, by from entries where k = $1', [k])).rows[0];
assert.deepEqual((await entry('sched|2.5')).v, { v: [cove] }, 'the key and shape the phones use');
assert.deepEqual((await entry('full')).v.scheduled['day-5'], [cove]);
assert.ok((await call(me, 'add_stop', { date: '2030-01-10', place_id: 'nowhere' })).refused.includes('no place'));
assert.ok((await call(me, 'add_stop', { date: '2031-01-10', place_id: cove })).refused.includes('not in this trip'));
assert.ok((await call(me, 'add_stop', { date: 5, place_id: cove })).refused.includes('must be text'));
let d = await call(me, 'get_day', { date: '2030-01-10' }); assert.ok(d.campsite_choices.length > 1);
const other = d.campsite_choices.find(x => !x.chosen).name; c = await call(me, 'choose_campsite', { date: '2030-01-10', campsite: other }); assert.equal(c.days[0].night, other);

// moving a stop to another day clears a campsite chosen from a region the night has left
c = await call(me, 'move_stop', { place_id: cove, from_date: '2030-01-10', to_date: '2030-01-12' }); assert.ok((c.also || []).some(x => x.includes('cleared')), JSON.stringify(c));
// undo, newest first
const log = (await call(me, 'recent_changes')).changes; assert.equal(log.length, 3);
assert.ok((await call(me, 'undo_change', { change_id: log[1].change_id })).refused, 'changed again since');
await call(me, 'undo_change', { change_id: log[0].change_id }); d = await call(me, 'get_day', { date: '2030-01-10' }); assert.equal(d.stops[0].id, cove); assert.equal(d.night, other, 'the campsite came back too');

// moving days: the multi-day walk goes as one, and a booked day stays
c = await call(me, 'move_day', { date: '2030-01-06', to_date: '2030-01-07' }); g = await call(me, 'get_trip');
assert.equal(g.days[2].stops[0].id, 'ni-cape-brett-1'); assert.equal(g.days[3].stops[0].id, 'ni-cape-brett-2');
c = await call(me, 'add_stop', { date: '2030-01-06', place_id: cove }); const ord = (await entry('order|2')).v; assert.deepEqual((await entry('sched|2.' + ord[1])).v, { v: [cove] }, 'written to where the day came from');
await call(me, 'set_booked', { place_id: 'ni-rangitoto', booked: true });
assert.ok((await call(me, 'move_day', { date: '2030-01-09', to_date: '2030-01-11' })).refused.includes('booked'));
assert.ok((await call(me, 'remove_stop', { date: '2030-01-09', place_id: 'ni-rangitoto' })).refused.includes('confirm_booked'));
c = await call(me, 'add_own_place', { date: '2030-01-11', name: 'Aunt’s house', region: 'hahei', hours: 2 }); assert.ok(c.change_id, JSON.stringify(c));
await call(me, 'add_journal_note', { date: '2030-01-06', text: 'Windy' }); assert.equal((await call(me, 'add_journal_note', { date: '2030-01-06', text: 'Then sunny' })).journal_note, 'Windy\nThen sunny');
assert.equal((await entry('note|2030-01-06')).v, 'Windy\nThen sunny');
c = await call(me, 'set_evening_drive', { date: '2030-01-08', drive_on: true }); assert.ok(c.change_id);

// two assistants at once: both changes are kept
const [x1, x2] = await Promise.all([call(me, 'add_stop', { date: '2030-01-14', place_id: 'ni-rangitoto' }), call(me, 'add_stop', { date: '2030-01-14', place_id: cove })]); assert.ok(x1.change_id && x2.change_id);
assert.equal((await call(me, 'get_day', { date: '2030-01-14' })).stops.length, 2);

// ── A trip started in the app, kept apart ──
const P2 = 'another test trip here 456', tid = pb(P2, 'trip-companion-id-v1', 16), tok = { Authorization: 'Bearer ' + pb(P2, 'trip-companion-sync-v1', 32) };
await post(`/t/${tid}/start`, {}, tok); await post(`/t/${tid}/state`, { since: 0, changes: [{ k: 'base', v: { ...base, scheduled: {}, tripConfig: { ...cfg, tripName: 'Second' } }, t: Date.now(), by: 'setup' }] }, tok);
const two = await connect(P2), ro = await connect(P2, 'read');
g = await call(two, 'get_trip'); assert.equal(g.trip, 'Second'); assert.ok(!g.important); assert.ok(g.days.every(x => !x.stops.length));
await call(two, 'add_stop', { date: '2030-01-06', place_id: cove });
const ph = await (await post(`/t/${tid}/state`, { since: 0, changes: [] }, tok)).json(); assert.deepEqual(ph.entries.find(e => e.k === 'sched|1').v, { v: [cove] }, 'the phone hears of it');
// a phone with an older view of that day is refused, so the app merges instead of overwriting
await post(`/t/${tid}/state`, { since: 1, changes: [{ k: 'sched|1', v: { v: [] }, t: Date.now() + 1000, by: 'phone' }] }, tok);
assert.equal((await call(ro, 'get_trip')).days[1].stops.length, 1);
assert.equal((await call(two, 'recent_changes')).changes.length, 1); assert.ok((await call(two, 'undo_change', { change_id: 1 })).refused.includes('no such change'));
j = await rpc(ro, 'tools/list'); assert.ok(!j.result.tools.some(x => x.name === 'add_stop' || x.name === 'get_recorded_activities'));
assert.ok((await rpc(ro, 'tools/call', { name: 'add_stop', arguments: { date: '2030-01-06', place_id: cove } })).error, 'read only means read only');

// ── Tokens ──
const ref = (tk) => formPost('/oauth/token', { grant_type: 'refresh_token', refresh_token: tk, client_id: cid });
const n1 = await (await ref(two.refresh_token)).json(); assert.ok(n1.access_token); const n2 = await (await ref(n1.refresh_token)).json(); assert.ok(n2.access_token);
assert.equal((await (await ref(two.refresh_token)).json()).error, 'invalid_grant', 'an old copy'); assert.equal((await ref(n2.refresh_token)).status, 400, 'and that cuts the connection off');
assert.equal((await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: 'Bearer ' + n2.access_token })).status, 401);
await formPost('/oauth/revoke', { token: ro.refresh_token }); assert.equal((await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: 'Bearer ' + ro.access_token })).status, 401);
assert.equal((await formPost('/oauth/token', { ...me.g, code_verifier: ver })).status, 400, 'a code works once');
assert.equal((await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: 'Bearer ' + me.refresh_token })).status, 401, 'a refresh token is not an access token');
for (let i = 0; i < 9; i++) await formPost('/oauth/authorize', { ...ask, phrase: 'wrong words here now 99' + i });
assert.equal((await formPost('/oauth/authorize', { ...ask, phrase: PHRASE })).status, 429, 'guessing is slowed');
console.log('assistant connection checks passed');
stopRules(); server.close(); await q.end(); fs.rmSync(dir, { recursive: true }); process.exit(0);
