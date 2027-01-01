// Asks the planner's rules questions, through a separate process (engine-host.js).
// The rules page comes from the app's own site, so Claude and the phones always use the same rules.
import { fork } from 'node:child_process';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// APP_DIR (tests) reads the app's files from a folder; otherwise they come from the app's address.
export async function appFile(name) {
  if (process.env.APP_DIR) return fs.readFileSync(process.env.APP_DIR + '/' + name, 'utf8');
  const r = await fetch((process.env.ALLOW_ORIGIN || '').replace(/\/$/, '') + '/' + name, { signal: AbortSignal.timeout(20000), cache: 'no-store' });
  if (!r.ok) throw new Error(name + ' answered ' + r.status);
  return r.text();
}

let page = null, child = null, n = 0, line = Promise.resolve(), idle = null;
const waiting = new Map();
async function freshPage() {
  if (page && Date.now() - page.at < 15 * 60 * 1000) return page;
  try {
    const text = await appFile('engine.html');
    if (!text.includes('window.ENGINE')) throw new Error('not the rules page');
    page = { text, at: Date.now(), id: crypto.createHash('sha256').update(text).digest('hex') };
  } catch (e) { if (!page) throw e; page.at = Date.now() - 13 * 60 * 1000; } // keep the one we have, try again soon
  return page;
}
function stop(why) {
  const c = child; child = null; if (c) c.proc.kill('SIGKILL');
  waiting.forEach(w => w.no(new Error(why))); waiting.clear();
}
function post(msg, ms) {
  return new Promise((yes, no) => {
    const id = ++n, t = setTimeout(() => stop('the rules took too long'), ms);
    const end = f => v => { clearTimeout(t); waiting.delete(id); f(v); };
    waiting.set(id, { yes: end(yes), no: end(no) });
    child.proc.send({ ...msg, id }, e => { if (e) stop('the rules stopped'); });
  });
}
async function once(msg) {
  const p = await freshPage();
  if (child && child.id !== p.id) stop('new rules');
  if (!child) {
    const proc = fork(fileURLToPath(new URL('./engine-host.js', import.meta.url)), [], { env: { TZ: 'Pacific/Auckland', ROADS: process.env.ROADS || 'on', PATH: process.env.PATH || '' }, execArgv: ['--max-old-space-size=160'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const me = child = { proc, id: p.id };
    proc.on('message', m => { const w = waiting.get(m.id); if (w) m.ok ? w.yes(m) : w.no(new Error(m.error)); });
    proc.on('exit', () => { if (child === me) stop('the rules stopped'); });
    await post({ page: p.text }, 30000);
  }
  return post(msg, 30000);
}
// One question at a time: the rules hold one trip at once.
export function rules(msg) {
  const r = line.then(() => once(msg));
  line = r.catch(() => {});
  clearTimeout(idle); idle = setTimeout(() => { line = line.then(() => stop('resting')); }, 10 * 60 * 1000); idle.unref();
  return r;
}
export const stopRules = () => stop('closing');
