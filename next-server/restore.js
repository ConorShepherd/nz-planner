// Puts the new app's saved data back to how it was in a backup file.
// A backup file is what GET /export returns, joined into one list: { entries: [{ k, v, t, by, seq }, ...] }.
//
//   node restore.js backup.json                 shows what would change, writes nothing
//   node restore.js backup.json --plan-only     only the plan (stops, campsites, evening drives, own places, notes on places, booked marks, day order)
//   node restore.js backup.json --write         really writes (needs Conor's yes)
//
// Needs SYNC_URL (the server's address) and SYNC_TOKEN (never print it). It only talks to GET /export and POST /state.
// How it works: nothing is deleted. Each key that differs from the backup gets a NEW entry, stamped now, holding the
// backup's value (or empty, for a key made after the backup). Phones pick these up like any other change.
// Trip settings such as the start date are not entries: they live in the app's own copy of the plan (next/data.js).
import fs from 'node:fs';
const args = process.argv.slice(2), file = args.find(a => !a.startsWith('--')), write = args.includes('--write'), planOnly = args.includes('--plan-only');
const URL_ = (process.env.SYNC_URL || '').replace(/\/$/, ''), TOKEN = process.env.SYNC_TOKEN || '';
if (!file || !URL_ || !TOKEN) { console.error('usage: SYNC_URL=… SYNC_TOKEN=… node restore.js backup.json [--plan-only] [--write]'); process.exit(2); }
const PLAN = ['sched', 'camp', 'eve', 'custom', 'unote', 'booked', 'order'];
const wanted = k => k !== 'full' && k.split('|')[0] !== 'plan' && (!planOnly || PLAN.includes(k.split('|')[0])); // "full" is rebuilt by the phones
const call = async (path, body) => {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(URL_ + path, { method: body ? 'POST' : 'GET', headers: Object.assign({ Authorization: 'Bearer ' + TOKEN }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
      if (r.status === 502 || r.status === 503) throw new Error('server waking');
      if (!r.ok) { console.error('The server answered ' + r.status); process.exit(1); }
      return await r.json();
    } catch (e) { if (i >= 8) { console.error('Could not reach the server.'); process.exit(1); } await new Promise(r => setTimeout(r, 10000)); }
  }
};
const backup = {}; (JSON.parse(fs.readFileSync(file, 'utf8')).entries || []).forEach(e => { if (wanted(e.k)) backup[e.k] = e.v; });
const live = {}; let since = 0, more = true;
while (more) { const j = await call('/export?since=' + since); (j.entries || []).forEach(e => { if (wanted(e.k)) live[e.k] = e.v; }); more = !!j.more && j.seq > since; since = j.seq; }
const same = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
const changes = [], now = Date.now();
Object.keys(backup).forEach(k => { if (!same(backup[k], live[k])) changes.push({ k, v: backup[k], t: now, by: 'restore' }); });
Object.keys(live).forEach(k => { if (!(k in backup) && live[k] !== null) changes.push({ k, v: null, t: now, by: 'restore' }); });
const kinds = {}; changes.forEach(c => { const n = c.k.split('|')[0] + (c.v === null ? ' (cleared)' : ''); kinds[n] = (kinds[n] || 0) + 1; });
console.log(changes.length + ' entries differ from the backup' + (planOnly ? ' (plan only)' : '') + ':', JSON.stringify(kinds));
if (!write) { console.log('Nothing was written. Add --write to put the backup back.'); process.exit(0); }
const big = c => JSON.stringify(c).length > 200000;
const batches = []; let cur = [];
changes.forEach(c => { if (big(c)) batches.push([c]); else { cur.push(c); if (cur.length === 100) { batches.push(cur); cur = []; } } }); if (cur.length) batches.push(cur);
for (const b of batches) await call('/state', { since: Number.MAX_SAFE_INTEGER, changes: b });
console.log('Restored ' + changes.length + ' entries. Phones pick them up the next time they sync.');
