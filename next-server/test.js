// Runs the server against a stand-in for Garmin. No real key or network needed.
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert';
import { zipSync } from 'fflate';
import { Encoder, Profile } from '@garmin/fitsdk';

const enc = new Encoder();
enc.onMesg(Profile.MesgNum.FILE_ID, { type: 'activity', manufacturer: 'garmin', timeCreated: new Date() });
for (let i = 0; i < 300; i++) enc.onMesg(Profile.MesgNum.RECORD, { timestamp: new Date(Date.UTC(2026, 11, 30, 1, 0, i * 30)), positionLat: Math.round((-34.43 - i * 0.0002) / (180 / 2 ** 31)), positionLong: Math.round((172.68 - i * 0.0001) / (180 / 2 ** 31)), altitude: 100 + Math.sin(i / 40) * 80 });
const fitZip = Buffer.from(zipSync({ '123_ACTIVITY.fit': enc.close() }));

const jwt = 'x.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 86400 })).toString('base64url') + '.y';
let tokenCalls = 0;
const fake = http.createServer((req, res) => {
  if (req.url.includes('/token')) { tokenCalls++; if (req.headers.authorization !== 'ApiKey test-key') { res.writeHead(401); return res.end(); } return res.end(jwt); }
  if (req.headers.authorization !== 'Bearer ' + jwt) { res.writeHead(401); return res.end(); }
  if (req.url.startsWith('/activitylist-service/')) { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify([{ activityId: 123, activityName: 'Te Paki Hiking', startTimeLocal: '2026-12-30 14:00:05', startTimeGMT: '2026-12-30 01:00:05', activityType: { typeKey: 'hiking' }, distance: 12630.4, duration: 11400.2, movingDuration: 10100, elevationGain: 412.6, averageHR: 128 }])); }
  if (req.url === '/download-service/files/activity/123') return res.end(fitZip);
  res.writeHead(404); res.end();
});
await new Promise(r => fake.listen(0, r));
const syncToken = 'app-token';
process.env.GARMIN_BASE = 'http://127.0.0.1:' + fake.address().port;
process.env.GARMIN_API_KEY = 'test-key';
process.env.SYNC_TOKEN_HASH = crypto.createHash('sha256').update(syncToken).digest('hex');
process.env.ALLOW_ORIGIN = 'https://app.example';
const { server } = await import('./server.js');
await new Promise(r => server.listen(0, r));
const base = 'http://127.0.0.1:' + server.address().port;
const get = (p, tok) => fetch(base + p, { headers: tok ? { Authorization: 'Bearer ' + tok, Origin: 'https://app.example' } : {} });

assert.equal((await get('/health')).status, 200);
assert.equal((await get('/workouts?from=2026-12-18&to=2026-12-31')).status, 401, 'no token is refused');
assert.equal((await get('/workouts?from=2026-12-18&to=2026-12-31', 'wrong')).status, 401, 'wrong token is refused');
let r = await get('/workouts?from=2026-12-18&to=2026-12-31', syncToken);
assert.equal(r.headers.get('access-control-allow-origin'), 'https://app.example');
const { workouts } = await r.json();
assert.deepEqual(workouts[0], { id: 'garmin-123', source: 'garmin', person: 'conor', name: 'Te Paki Hiking', type: 'hiking', start: '2026-12-30T14:00:05', startUtc: '2026-12-30T01:00:05Z', km: 12.6, gain: 413, secs: 11400, moving: 10100, hr: 128 });
const t = await (await get('/workouts/garmin-123/track', syncToken)).json();
assert.equal(t.pts.length, 150); assert.equal(t.prof.length, 60);
assert.ok(Math.abs(t.pts[0][0] + 34.43) < 0.001 && Math.abs(t.pts[0][1] - 172.68) < 0.001, 'track starts in the right place');
await get('/workouts?from=2026-12-18&to=2026-12-30', syncToken);
assert.equal(tokenCalls, 1, 'the Garmin token is reused');
assert.equal((await get('/workouts?from=x&to=y', syncToken)).status, 400);
delete process.env.GARMIN_API_KEY;
console.log('all checks passed');
server.close(); fake.close();
