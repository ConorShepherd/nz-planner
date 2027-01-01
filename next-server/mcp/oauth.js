// Sign-in for assistants (OAuth 2.1 with PKCE, as the Model Context Protocol asks for).
//
// There are no accounts: a person proves the trip is theirs with the trip's phrase, typed on a page served
// here, never into the chat. The assistant gets sealed tokens. Only this server can open them, and
// neither the phrase nor a token is stored: the database keeps a row per connection so it can be cut off.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { tidy, canOpenHome } from './trip.js';

const pbkdf2 = promisify(crypto.pbkdf2);
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const equal = (a, b) => { const x = Buffer.from(sha(a)), y = Buffer.from(sha(b)); return crypto.timingSafeEqual(x, y); };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const HOUR = 3600 * 1000, ACCESS = HOUR, REFRESH = 90 * 24 * HOUR;

export const publicUrl = req => (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || 'http://' + req.headers.host).replace(/\/$/, '');

let key = null;
async function sealKey(db) { // made once, kept in the private database
  if (key) return key;
  await db.query(`insert into kv (name, v) values ('mcp-key', $1) on conflict (name) do nothing`, [JSON.stringify(crypto.randomBytes(32).toString('base64'))]);
  return (key = Buffer.from((await db.query(`select v from kv where name = 'mcp-key'`)).rows[0].v, 'base64'));
}
async function seal(db, kind, o) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', await sealKey(db), iv); c.setAAD(Buffer.from(kind));
  return Buffer.concat([iv, c.update(JSON.stringify(o), 'utf8'), c.final(), c.getAuthTag()]).toString('base64url');
}
async function unseal(db, kind, s) { // null for anything not made here for this purpose, or out of date
  try {
    const b = Buffer.from(String(s), 'base64url'), d = crypto.createDecipheriv('aes-256-gcm', await sealKey(db), b.subarray(0, 12));
    d.setAAD(Buffer.from(kind)); d.setAuthTag(b.subarray(b.length - 16));
    const o = JSON.parse(Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString('utf8'));
    return o.exp && o.exp < Date.now() ? null : o;
  } catch (e) { return null; }
}

const LOOP = new Set(['localhost', '127.0.0.1', '[::1]']);
function goodRedirect(u) { try { const x = new URL(u); return u.length < 500 && !x.hash && !x.username && (x.protocol === 'https:' || (x.protocol === 'http:' && LOOP.has(x.hostname))); } catch (e) { return false; } }
function sameRedirect(a, b) { // exact, except that a program on the person's own computer may use any port
  if (a === b) return true;
  try { const x = new URL(a), y = new URL(b); return x.protocol === 'http:' && LOOP.has(x.hostname) && y.protocol === 'http:' && x.hostname === y.hostname && x.pathname === y.pathname && x.search === y.search; } catch (e) { return false; }
}

// Wrong phrases are counted per address and overall, so phrases can't be guessed by the thousand.
const wrong = [];
const slow = ip => { const t = Date.now() - HOUR; while (wrong.length && wrong[0].at < t) wrong.shift(); return wrong.length >= 200 || wrong.filter(w => w.ip === ip && w.at > Date.now() - HOUR / 6).length >= 10; };

async function tripFor(db, phrase) { // which trip a phrase opens, or null
  const p = tidy(phrase); if (p.length < 8 || p.length > 120) return null;
  const [id, token] = await Promise.all([pbkdf2(p, 'trip-companion-id-v1', 250000, 16, 'sha256'), pbkdf2(p, 'trip-companion-sync-v1', 250000, 32, 'sha256')]).then(a => a.map(x => x.toString('hex')));
  const home = (process.env.SYNC_TOKEN_HASH || '').trim().toLowerCase();
  if (home && equal(sha(token), home)) return (await canOpenHome(p)) ? { phrase: p } : null;
  const row = (await db.query('select hash from trips where id = $1', [id])).rows[0];
  return row && equal(row.hash, sha(token)) ? { id } : null;
}

function page(o) {
  const q = o.q || {}, hid = ['response_type', 'client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource'].map(k => (q[k] == null ? '' : `<input type="hidden" name="${k}" value="${esc(q[k])}">`)).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect to your trip</title><style>
:root{color-scheme:light dark;--g:#f6f4ee;--c:#fff;--i:#1d2a26;--s:#56635e;--l:#d5d8d0;--a:#1f6b57;--w:#9a3412}@media(prefers-color-scheme:dark){:root{--g:#121917;--c:#1b2422;--i:#eef2ef;--s:#a9b5b0;--l:#35423e;--a:#7fd1b9;--w:#fdba74}}
*{box-sizing:border-box}body{margin:0;background:var(--g);color:var(--i);font:16px/1.5 system-ui,sans-serif}main{max-width:440px;margin:0 auto;padding:28px 16px}h1{font-size:1.5rem;line-height:1.25;margin:0 0 8px}.card{background:var(--c);border:1px solid var(--l);border-radius:14px;padding:16px;margin-top:16px}
label{display:block;margin:12px 0 4px;font-weight:600}input[type=text]{width:100%;min-height:48px;padding:0 12px;font:inherit;border:1px solid var(--l);border-radius:10px;background:var(--g);color:var(--i)}fieldset{border:0;padding:0;margin:16px 0}legend{font-weight:600;padding:0}.r{display:flex;gap:10px;font-weight:400;margin:8px 0}.r input{width:22px;height:22px;flex:none;margin:1px 0 0;accent-color:var(--a)}
button{width:100%;min-height:50px;border:0;border-radius:12px;background:var(--a);color:var(--c);font:inherit;font-weight:600}.s{color:var(--s);font-size:.9rem}.e{color:var(--w);font-weight:600}:focus-visible{outline:3px solid var(--a);outline-offset:2px}</style></head><body><main>
${o.stop ? `<h1>This link can't be used</h1><p>${esc(o.stop)}</p>` : `<h1>Connect ${esc(o.client)} to your trip</h1><p>Once connected, you can ask about your trip and have the plan changed by chatting.</p>
<form method="post" action="/oauth/authorize" class="card">${hid}${o.msg ? `<p class="e" role="alert">${esc(o.msg)}</p>` : ''}
<label for="p" style="margin-top:0">Trip phrase</label><input type="text" id="p" name="phrase" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="word word word word 123" required autofocus>
<p class="s">It's in the Trip companion app: open Plan, then tap Share trip.</p>
<fieldset><legend>What it may do</legend><label class="r"><input type="radio" name="may" value="write" ${o.may === 'read' ? '' : 'checked'}><span>Read and change the trip</span></label><label class="r"><input type="radio" name="may" value="read" ${o.may === 'read' ? 'checked' : ''}><span>Only read the trip</span></label></fieldset>
<button type="submit">Connect</button><p class="s">You will be sent back to <b>${esc(o.host)}</b>. Only continue if you started this yourself. It sees your plan, place notes and journal notes, and your Garmin activities if the trip has them. It does not see your photos.</p></form>`}</main></body></html>`;
}

async function form(req, max = 20000) {
  let s = ''; for await (const c of req) { s += c; if (s.length > max) throw Object.assign(new Error('That was too long.'), { status: 413, code: 'too_big' }); }
  return s;
}

// Returns true if the request was one of these routes.
export async function oauth(req, res, url, ip, db) {
  const path = url.pathname, base = publicUrl(req);
  const say = (status, body, head) => { console.log(req.method, path, status, body && body.error ? body.error : ''); res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', ...head }); res.end(JSON.stringify(body)); return true; };
  const html = (status, o, to) => { console.log(req.method, path, status); res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'${to ? ' ' + new URL(to).origin : ''}` }); res.end(page(o)); return true; };

  if (/^\/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(path)) return say(200, { resource: base + '/mcp', resource_name: 'Trip companion', authorization_servers: [base], bearer_methods_supported: ['header'], scopes_supported: ['trip'] });
  if (/^\/\.well-known\/(oauth-authorization-server)(\/mcp)?$/.test(path)) return say(200, { issuer: base, authorization_endpoint: base + '/oauth/authorize', token_endpoint: base + '/oauth/token', registration_endpoint: base + '/oauth/register', revocation_endpoint: base + '/oauth/revoke',
    response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'], scopes_supported: ['trip'], authorization_response_iss_parameter_supported: true });
  if (!path.startsWith('/oauth/')) return false;
  if (req.method === 'OPTIONS') return say(200, {});

  // An assistant introduces itself. Nothing is stored: its name and return addresses are sealed into the id it gets back.
  if (path === '/oauth/register' && req.method === 'POST') {
    let j; try { j = JSON.parse(await form(req)); } catch (e) { return say(400, { error: 'invalid_client_metadata' }); }
    const uris = j && j.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 8 || !uris.every(u => typeof u === 'string' && goodRedirect(u))) return say(400, { error: 'invalid_redirect_uri' });
    const name = String(j.client_name || 'An assistant').replace(/[\x00-\x1f]/g, ' ').slice(0, 60);
    return say(201, { client_id: await seal(await db(), 'client', { uris, name }), client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' });
  }

  if (path === '/oauth/authorize' && (req.method === 'GET' || req.method === 'POST')) {
    const q = Object.fromEntries(req.method === 'GET' ? url.searchParams : new URLSearchParams(await form(req))), d = await db();
    const client = await unseal(d, 'client', q.client_id);
    if (!client) return html(400, { stop: 'The assistant is not known here. Remove the connector and add it again.' });
    if (!q.redirect_uri || !goodRedirect(q.redirect_uri) || !client.uris.some(u => sameRedirect(u, q.redirect_uri))) return html(400, { stop: 'The address it would send you back to does not match the one it registered.' });
    const back = o => { const u = new URL(q.redirect_uri); Object.entries(o).forEach(([k, v]) => v != null && u.searchParams.set(k, v)); if (q.state != null) u.searchParams.set('state', q.state); u.searchParams.set('iss', base); console.log(req.method, path, 302, o.error || ''); res.writeHead(302, { Location: u.toString(), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); res.end(); return true; };
    if (q.response_type !== 'code') return back({ error: 'unsupported_response_type' });
    if (!/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge || '') || q.code_challenge_method !== 'S256') return back({ error: 'invalid_request', error_description: 'PKCE with S256 is required' });
    if (q.resource && q.resource.replace(/\/$/, '') !== base + '/mcp' && q.resource.replace(/\/$/, '') !== base) return back({ error: 'invalid_target' });
    const show = { q, client: client.name, host: new URL(q.redirect_uri).host, may: q.may };
    if (req.method === 'GET') return html(200, show, q.redirect_uri);
    if (slow(ip)) return html(429, { ...show, msg: 'Too many wrong phrases. Wait ten minutes, then try again.' }, q.redirect_uri);
    const who = await tripFor(d, q.phrase || '');
    if (!who) { wrong.push({ ip, at: Date.now() }); return html(200, { ...show, msg: 'No trip has that phrase. Check the words and the number.' }, q.redirect_uri); }
    return back({ code: await seal(d, 'code', { who, may: q.may === 'read' ? 'read' : 'write', name: client.name, cid: sha(q.client_id), uri: q.redirect_uri, cc: q.code_challenge, j: crypto.randomUUID(), exp: Date.now() + 5 * 60 * 1000 }) });
  }

  if (path === '/oauth/token' && req.method === 'POST') {
    const q = Object.fromEntries(new URLSearchParams(await form(req))), d = await db(), no = (e, m) => say(400, { error: e, error_description: m });
    const give = async (g, n, o) => say(200, { access_token: await seal(d, 'access', { ...o, g, exp: Date.now() + ACCESS }), token_type: 'Bearer', expires_in: ACCESS / 1000, refresh_token: await seal(d, 'refresh', { ...o, g, n, exp: Date.now() + REFRESH }), scope: 'trip' });
    if (q.grant_type === 'authorization_code') {
      const c = await unseal(d, 'code', q.code);
      if (!c || (q.client_id && sha(q.client_id) !== c.cid) || q.redirect_uri !== c.uri) return no('invalid_grant', 'The code is not valid any more.');
      if (!equal(crypto.createHash('sha256').update(q.code_verifier || '').digest('base64url'), c.cc)) return no('invalid_grant', 'The verifier does not match.');
      // The code's own id becomes the connection's id, so a code can only ever be used once.
      const made = await d.query('insert into mcp_grants (id, trip, client, may, made, n) values ($1, $2, $3, $4, $5, 1) on conflict (id) do nothing', [c.j, c.who.id || '', c.name, c.may, Date.now()]);
      if (!made.rowCount) { await d.query('update mcp_grants set off = true where id = $1', [c.j]); return no('invalid_grant', 'The code was already used.'); }
      return give(c.j, 1, { who: c.who, may: c.may, name: c.name, cid: c.cid });
    }
    if (q.grant_type === 'refresh_token') {
      const r = await unseal(d, 'refresh', q.refresh_token);
      if (!r || (q.client_id && sha(q.client_id) !== r.cid)) return no('invalid_grant', 'Connect again.');
      // Each refresh replaces the last one. The one before still works, in case the answer was lost on the way; anything older means a copy is about, and cuts the connection off.
      const row = (await d.query('update mcp_grants set n = greatest(n, $2 + 1) where id = $1 and not off and n <= $2 + 1 returning n', [r.g, r.n])).rows[0];
      if (!row) { await d.query('update mcp_grants set off = true where id = $1', [r.g]); return no('invalid_grant', 'Connect again.'); }
      return give(r.g, Number(row.n), { who: r.who, may: r.may, name: r.name, cid: r.cid });
    }
    return no('unsupported_grant_type');
  }
  if (path === '/oauth/revoke' && req.method === 'POST') {
    const q = new URLSearchParams(await form(req)), d = await db(), t = (await unseal(d, 'refresh', q.get('token'))) || (await unseal(d, 'access', q.get('token')));
    if (t) await d.query('update mcp_grants set off = true where id = $1', [t.g]);
    return say(200, {});
  }
  return say(404, { error: 'not_found' });
}

export async function whoIs(req, db) { // the connection a request belongs to, or null
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || ''); if (!m) return null;
  const d = await db(), a = await unseal(d, 'access', m[1]); if (!a) return null;
  const row = (await d.query('select off from mcp_grants where id = $1', [a.g])).rows[0];
  return row && !row.off ? a : null;
}
