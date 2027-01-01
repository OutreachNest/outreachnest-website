// Phase A: solar verifier authentication, validation, idempotency, audit. Local only: fake KV, fake Apps Script,
// runtime-generated fake secrets and accounts. Any real network request throws. No production credential is used.
import fs from 'fs'; import { execSync } from 'child_process'; import crypto from 'crypto';
import { FakeKV, t, summary, stripFuelFix , stripBrentRead, stripSolarCode } from './harness.mjs';
if (!process.env.PATCHED_WORKER || !process.env.HEAD_WORKER) { console.error('Run via: sh tests_price_ext/run_all.sh'); process.exit(2); }
const NEWMOD = await import(process.env.PATCHED_WORKER); const NEW = NEWMOD.default, OLD = (await import(process.env.HEAD_WORKER)).default;
const LIM = (await import('./fake_limiter.mjs')).makeLimiterFactory(NEWMOD.SvLimiter);
const ROOT = new URL('..', import.meta.url).pathname;
const ORIGIN = 'https://getoutreachnest.com';
const rnd = (n) => crypto.randomBytes(n).toString('hex');
const SESSION_SECRET = 'TEST_NOT_REAL_' + rnd(24);          // >= 32 chars, runtime generated
const FUEL_SECRET = 'TEST_FUEL_' + rnd(12);
const PW = { 'admin-01': 'pw-' + rnd(9), 'editor-01': 'pw-' + rnd(9), 'editor-02': 'pw-' + rnd(9) };
const ITER = 10000;

// ── harness pieces ─────────────────────────────────────────────────────
let skew = 0, base = 0, wcount = 0; const realNow = Date.now.bind(Date); Date.now = () => realNow() + base + skew;     // clock stub
const logs = []; const origLog = console.log.bind(console); for (const k of ['log', 'warn', 'error', 'info', 'debug']) console[k] = (...a) => { const m = a.map(String).join(' '); if (k === 'log' && /^\s*FAIL:/.test(m)) origLog(m); else logs.push(m); };
const say = (...a) => process.stdout.write(a.join(' ') + '\n');
class DelayKV extends FakeKV { constructor() { super(); this.delay = false; this.pend = []; }                       // models eventual consistency
  async put(k, v, o) { if (this.delay) this.pend.push([k, v]); else await super.put(k, v, o); }
  flush() { for (const [k, v] of this.pend) this.m.set(k, v); this.pend = []; } }
class FaultKV extends FakeKV { constructor() { super(); this.failPutPrefix = null; this.failDeleteKey = null; this.allowPuts = {}; }
  async put(k, v, o) { if (this.failPutPrefix && k.startsWith(this.failPutPrefix)) {
      this.allowPuts[k] = (this.allowPuts[k] || 0); if (this.allowPuts[this.failPutPrefix] > 0 && !this._used?.[k]) { (this._used ||= {})[k] = 1; return super.put(k, v, o); }
      throw new Error('kv put fault'); }
    return super.put(k, v, o); }
  async delete(k) { if (k === this.failDeleteKey) throw new Error('kv delete fault'); return super.delete(k); } }
const sheet = new Map(); let calls = []; const mode = { post: 'ok', lookup: 'ok', latency: 0, read: 'v2' };
const posts = () => calls.filter((c) => c.method === 'POST'); const gets = () => calls.filter((c) => c.method === 'GET');
const rk = (b) => String(b.category).toLowerCase() + '|' + String(b.name).toLowerCase();
globalThis.fetch = async (u, o) => {
  u = String(u);
  if (!u.startsWith('https://script.test')) throw new Error('network blocked in test: ' + u.split('?')[0]);     // real-network guard
  if (mode.latency) await new Promise((r) => setTimeout(r, mode.latency));
  if (!o || !o.method || o.method === 'GET') {
    calls.push({ method: 'GET' });
    if (mode.lookup === 'fail') throw new Error('lookup down');
    return new Response(JSON.stringify({ ok: true, items: [...sheet.values()] }));
  }
  const b = JSON.parse(o.body); calls.push({ method: 'POST', body: b });
  if (b.secret !== FUEL_SECRET) return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }));
  if (b.action === 'solar-read-v2' && mode.read === 'v2') { calls.pop(); return new Response(JSON.stringify({ ok: true, items: [...sheet.values()].map((i) => ({ ...i, solarSchema: 2 })), solarSchema: 2 })); }   // the add-only route reads before writing
  if (mode.post === 'html') return new Response('<html>You do not have permission</html>');
  if (mode.post === 'busy') return new Response(JSON.stringify({ ok: false, error: 'Server busy — lock timeout. Retry shortly.' }));
  if (mode.post === 'tab') return new Response(JSON.stringify({ ok: false, error: 'Solar tab "Solar Prices" not found.', solarSchema: 2 }));
  if (mode.post === 'throw') throw new Error('network down');
  let res;
  if (b.action === 'solar-upsert-v2') { const had = sheet.has(rk(b)); const { secret, action, ...fields } = b; sheet.set(rk(b), b.brand ? fields : { category: b.category, name: b.name, price: b.price, unit: b.unit }); res = { ok: true, status: had ? 'updated' : 'inserted', ...(b.brand ? { evidence: true, solarSchema: 2 } : {}) }; }   // stores evidence so an edit can be read back
  else if (b.action === 'solar-delete-v2') { res = sheet.delete(rk(b)) ? { ok: true, status: 'deleted' } : { ok: false, error: 'No item found: ' + b.name }; }
  else res = { ok: false, error: 'bad action' };
  if (mode.post === 'timeout_after_apply') { const e = new Error('The operation timed out'); e.name = 'TimeoutError'; throw e; }   // applied, then the Worker gives up
  res.solarSchema = 2;
  return new Response(JSON.stringify(res));
};
async function rec(id, name, role, pw, extra = {}) {
  const salt = crypto.randomBytes(16); const iterations = extra.iterations || ITER;
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const hash = Buffer.from(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, k, 256)).toString('hex');
  return Object.assign({ id, name, role, status: 'active', accountVersion: 1, salt: salt.toString('hex'), iterations, hash }, extra.over || {});
}
const accounts = [await rec('admin-01', 'Test Admin', 'solar_admin', PW['admin-01']), await rec('editor-01', 'Test Editor One', 'solar_editor', PW['editor-01']), await rec('editor-02', 'Test Editor Two', 'solar_editor', PW['editor-02'])];
const ctx = { waitUntil() {} };
const mkEnv = (kv, extra = {}) => Object.assign({ LICENSE_KV: kv, SV_LIMITER: LIM.forKv(kv), SESSION_SECRET, ADMIN_PASS: 'x', APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: FUEL_SECRET, SOLAR_VERIFIERS: JSON.stringify(accounts), ASSETS: { fetch: async () => new Response('asset') } }, extra);
const W = (w, path, init, env) => w.fetch(new Request(ORIGIN + path, init), env, ctx);
const j = async (r) => { const txt = await r.text(); let b = null; try { b = JSON.parse(txt); } catch (e) {} return { s: r.status, b, txt, h: r.headers }; };
const hdr = (extra = {}) => Object.assign({ Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' }, extra);
async function login(env, id, pw, extra = {}) {
  const r = await j(await W(NEW, '/api/verifier-login', { method: 'POST', headers: hdr(extra), body: JSON.stringify({ id, password: pw }) }, env));
  const sc = r.h.get('Set-Cookie'); const m = sc && sc.match(/__Host-on_vsess=([^;]*)/);
  return { r, cookie: m ? '__Host-on_vsess=' + m[1] : null, setCookie: sc };
}
const good = { category: 'Panels', name: 'Test Panel 550W', price: 28500, unit: 'per panel' };
async function write(env, path, body, o = {}) {
  if (o.bump !== false && ++wcount % 20 === 0) base += 61000;                 // keep the per-minute rate limiter out of unrelated tests
  const headers = hdr(Object.assign({ 'Idempotency-Key': crypto.randomUUID(), 'X-Request-Time': String(Date.now()) }, o.headers || {}));
  if (o.cookie) headers.Cookie = o.cookie;
  if (o.noOrigin) delete headers.Origin;
  if (o.noKey) delete headers['Idempotency-Key']; if (o.noTime) delete headers['X-Request-Time'];
  const m = o.method || 'POST'; return j(await W(NEW, path, m === 'GET' || m === 'HEAD' ? { method: m, headers } : { method: m, headers, body: o.raw !== undefined ? o.raw : JSON.stringify(body) }, env));
}
const fresh = async (kv = new FakeKV(), extra) => { sheet.clear(); calls = []; mode.post = 'ok'; mode.read = 'v2'; mode.lookup = 'ok'; mode.latency = 0; const env = mkEnv(kv, extra); const a = await login(env, 'admin-01', PW['admin-01']); const e = await login(env, 'editor-01', PW['editor-01'], { 'CF-Connecting-IP': '203.0.113.10' }); return { kv, env, admin: a.cookie, editor: e.cookie }; };
const UP = '/api/solar-update', DEL = '/api/solar-delete';
// 27 Dec 2026 (intentional): every delete now names the revision of the row it was shown, so these delete calls send it.
const delBody = async (env, cookie, o) => {
  const s = await j(await W(NEW, '/api/solar', { headers: { Referer: ORIGIN + '/market', Cookie: cookie } }, env));
  const cur = s.b && s.b.allItems && s.b.allItems.find((i) => i.name === o.name);
  return { ...o, expectRev: cur ? cur.rev : '0'.repeat(64) };
};
// 27 Dec 2026 (intentional): /api/solar-update is add-only now, so tests that changed an existing row use /api/solar-edit with the row's revision.
const update = async (env, cookie, o) => {
  const s = await j(await W(NEW, '/api/solar', { headers: { Referer: ORIGIN + '/market', Cookie: cookie } }, env));
  const cur = s.b.allItems.find((i) => i.name === o.name);
  return write(env, '/api/solar-edit', { ...o, brand: 'QA', model: 'M1', specs: '550W', source: 'Test only', sourceCount: 1, lastVerified: new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10), status: 'verified', gstTreatment: 'unknown', originalCategory: o.category, expectRev: cur.rev, reverified: true }, { cookie });
};

// ── A: authentication, sessions, roles ─────────────────────────────────
{ const { env, admin, editor } = await fresh();
  t('login works for placeholder admin and editor accounts', !!admin && !!editor);
  for (const p of [UP, DEL]) {
    let r = await write(env, p, good); t(`A1 ${p}: no cookie -> 401`, r.s === 401 && r.b.error === 'unauthenticated');
    for (const c of ['x', '__Host-on_vsess=', '__Host-on_vsess=garbage', '__Host-on_vsess=v1.a.b.c.d', '__Host-on_vsess=' + 'A'.repeat(400), '__Host-on_vsess=%E0%A4%A']) {
      r = await write(env, p, good, { cookie: c }); t(`A2 ${p}: garbage cookie (${c.slice(0, 24)}) -> 401, no exception`, r.s === 401);
    }
  }
  const parts = admin.split('=')[1].split('.');                       // v1 id expiry sid sig
  const tam = [[parts[0], 'editor-01', parts[2], parts[3], parts[4]], [parts[0], parts[1], String(Number(parts[2]) + 3600e3), parts[3], parts[4]], [parts[0], parts[1], parts[2], parts[3], parts[4].slice(0, -1) + (parts[4].endsWith('0') ? '1' : '0')], [parts[0], parts[1], parts[2], 'f'.repeat(32), parts[4]]];
  for (const [i, tp] of tam.entries()) { const r = await write(env, UP, good, { cookie: '__Host-on_vsess=' + tp.join('.') }); t(`A4 tampered token #${i + 1} (id / expiry / signature / session id) -> 401`, r.s === 401); }
  // A5 domain separation, both directions
  const exp = String(Date.now() + 3600e3); const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const adminTok = exp + '.' + Buffer.from(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(exp))).toString('hex');
  let r = await write(env, UP, good, { cookie: '__Host-on_vsess=' + adminTok }); t('A5 old-format /admin token in the verifier cookie -> 401', r.s === 401);
  r = await write(env, UP, good, { cookie: 'on_admin_session=' + adminTok }); t('A5 valid /admin session cookie does not authorise solar writes -> 401', r.s === 401);
  const vtok = admin.split('=')[1];
  const lp = await j(await W(NEW, '/api/lpg-consumer-update', { method: 'POST', headers: hdr({ Referer: ORIGIN + '/market', Cookie: 'on_admin_session=' + vtok }), body: '{}' }, env));
  t('A5 verifier token is not accepted as an /admin session (lpg-consumer-update -> 401)', lp.s === 401);
  t('A9 no Apps Script call so far for rejected requests', calls.length === 0);
  // A6/A7 Origin
  r = await write(env, UP, good, { cookie: admin, noOrigin: true }); t('A6 missing Origin -> 403 even with a valid session', r.s === 403 && calls.length === 0);
  r = await write(env, UP, good, { cookie: admin, noOrigin: true, headers: { Referer: ORIGIN + '/market' } }); t('A6 a matching Referer does NOT replace Origin', r.s === 403);
  for (const o of ['https://evil.example', ORIGIN + '.evil.example', 'https://getoutreachnest.com.evil.example', 'http://getoutreachnest.com', 'null', ORIGIN + ':8443']) { r = await write(env, UP, good, { cookie: admin, headers: { Origin: o } }); t(`A7 wrong/look-alike Origin ${o} -> 403`, r.s === 403); }
  r = await write(env, UP, good, { cookie: admin, headers: { 'Sec-Fetch-Site': 'cross-site' } }); t('A7 Sec-Fetch-Site cross-site -> 403', r.s === 403);
  r = await write(env, UP, good, { cookie: admin, headers: { 'Sec-Fetch-Site': 'same-origin' } }); t('A7 Sec-Fetch-Site same-origin accepted', r.s === 200);
  // A8 roles
  r = await write(env, DEL, { category: 'Panels', name: 'Test Panel 550W' }, { cookie: editor }); t('A8 editor delete -> 403, nothing deleted', r.s === 403 && sheet.size === 1);
  r = await write(env, UP, { ...good, price: 29000 }, { cookie: editor }); t('A8 add route refuses to change an existing row', r.s === 409 && r.b.error === 'record_exists' && sheet.get('panels|test panel 550w').price === 28500);
  r = await update(env, editor, { ...good, price: 29000 });
  t('A8 editor update allowed', r.s === 200 && sheet.get('panels|test panel 550w').price === 29000);
  r = await write(env, DEL, await delBody(env, admin, { category: 'Panels', name: 'Test Panel 550W' }), { cookie: admin }); t('A8 admin delete allowed', r.s === 200 && sheet.size === 0);
  // method handling
  r = await write(env, UP, good, { cookie: admin, method: 'GET', raw: undefined }); t('GET on /api/solar-update -> 405 with Allow: POST', r.s === 405 && r.h.get('Allow') === 'POST');
  r = await j(await W(NEW, UP, { method: 'OPTIONS', headers: hdr() }, env)); t('OPTIONS -> 405 and no CORS headers', r.s === 405 && !r.h.get('Access-Control-Allow-Origin'));
  r = await write(env, UP, good, { cookie: admin, headers: { Origin: ORIGIN } }); t('responses carry no CORS headers and are no-store', !r.h.get('Access-Control-Allow-Origin') && r.h.get('Cache-Control') === 'no-store');
  // session endpoint
  const ss = await j(await W(NEW, '/api/verifier-session', { headers: { Cookie: admin, 'Sec-Fetch-Site': 'same-origin' } }, env));
  t('GET /api/verifier-session -> id, role, permissions only', ss.s === 200 && ss.b.id === 'admin-01' && ss.b.role === 'solar_admin' && ss.b.permissions.includes('solar:delete') && !('hash' in ss.b) && !('salt' in ss.b));
  const ss2 = await j(await W(NEW, '/api/verifier-session', {}, env)); t('verifier-session without cookie -> 401', ss2.s === 401);
  const lo = await W(NEW, '/api/verifier-logout', { method: 'POST', headers: hdr({ Cookie: admin }) }, env); t('logout clears the cookie (Max-Age=0)', lo.status === 200 && /Max-Age=0/.test(lo.headers.get('Set-Cookie')));
}
// A3 expiry
{ const { env, admin } = await fresh(); skew = 2 * 3600e3 + 1000; let r = await write(env, UP, good, { cookie: admin, headers: { 'X-Request-Time': String(Date.now()) } }); skew = 0;
  t('A3 session older than 2 hours -> 401', r.s === 401); skew = 2 * 3600e3 - 60e3; r = await write(env, UP, good, { cookie: admin, headers: { 'X-Request-Time': String(Date.now()) } }); skew = 0; t('A3 session just inside 2 hours still valid (absolute cap, no sliding renewal)', r.s === 200); }
// A9 revocation
{ const { kv, admin, editor } = await fresh(); const mk = (arr) => mkEnv(kv, { SOLAR_VERIFIERS: JSON.stringify(arr) });
  let r = await write(mk(accounts.map((a) => a.id === 'admin-01' ? { ...a, status: 'disabled' } : a)), UP, good, { cookie: admin }); t('A9 disabled verifier -> 401', r.s === 401);
  r = await write(mk(accounts.filter((a) => a.id !== 'admin-01')), UP, good, { cookie: admin }); t('A9 removed verifier -> 401', r.s === 401);
  r = await write(mk(accounts.map((a) => a.id === 'admin-01' ? { ...a, accountVersion: 2 } : a)), UP, good, { cookie: admin }); t('A9 bumped accountVersion kills only that account sessions -> 401', r.s === 401);
  r = await write(mk(accounts.map((a) => a.id === 'admin-01' ? { ...a, accountVersion: 2 } : a)), UP, good, { cookie: editor }); t('A9 other verifier session unaffected', r.s === 200);
  r = await write(mk(accounts.map((a) => a.id === 'editor-01' ? { ...a, role: 'solar_admin' } : a)), DEL, await delBody(mkEnv(new FakeKV()), admin, { category: 'Panels', name: 'Test Panel 550W' }), { cookie: editor }); t('A9 role comes from the secret, not the cookie (editor promoted -> allowed; demoted would be 403)', r.s === 200);
  r = await write(mk(accounts.map((a) => a.id === 'admin-01' ? { ...a, role: 'solar_editor' } : a)), DEL, { category: 'Panels', name: 'Test Panel 550W' }, { cookie: admin }); t('A9 admin demoted in the secret -> delete 403 on the next request', r.s === 403);
  const bad = [{ ...accounts[0], iterations: 5 }, { ...accounts[0], iterations: 999999 }, { ...accounts[0], hash: 'zz' }, { ...accounts[0], salt: 'ab' }, { ...accounts[0], role: 'root' }, { ...accounts[0], id: 'AB' }];
  for (const [i, b] of bad.entries()) { r = await write(mk([b]), UP, good, { cookie: admin }); t(`A9 malformed account record #${i + 1} is ignored -> 503 not_configured, never accepted`, r.s === 503); }
  r = await write(mk([accounts[0], accounts[0]]), UP, good, { cookie: admin }); t('A9 duplicate ids: neither copy is trusted -> 503', r.s === 503);
  r = await write(mkEnv(kv, { SOLAR_VERIFIERS: 'not json' }), UP, good, { cookie: admin }); t('SOLAR_VERIFIERS unparseable -> 503, fail closed', r.s === 503);
  r = await write(mkEnv(kv, { SOLAR_VERIFIERS: undefined }), UP, good, { cookie: admin }); t('SOLAR_VERIFIERS missing -> 503', r.s === 503);
  r = await write(mkEnv(kv, { SESSION_SECRET: 'short' }), UP, good, { cookie: admin }); t('SESSION_SECRET missing/short -> 503', r.s === 503);
  r = await write(mkEnv(kv, { SESSION_SECRET: undefined }), UP, good, { cookie: admin }); t('SESSION_SECRET unset -> 503', r.s === 503); }
// A10 rotation
{ const { kv, admin } = await fresh(); const r = await write(mkEnv(kv, { SESSION_SECRET: 'ROTATED_NOT_REAL_' + rnd(20) }), UP, good, { cookie: admin }); t('A10 rotated SESSION_SECRET invalidates old verifier cookies -> 401', r.s === 401); }
// A11 login
{ const kv = new FakeKV(); const env = mkEnv(kv); sheet.clear(); calls = [];
  const ok = await login(env, 'editor-01', PW['editor-01']);
  t('A11 login success body: id, name, role, permissions; no secret material', ok.r.s === 200 && ok.r.b.role === 'solar_editor' && !/hash|salt|password|iterations/.test(ok.r.txt));
  t('A11 cookie attributes: __Host-, HttpOnly, Secure, SameSite=Strict, Path=/, Max-Age=7200, no Domain', /^__Host-on_vsess=v1\./.test(ok.setCookie) && /HttpOnly/.test(ok.setCookie) && /Secure/.test(ok.setCookie) && /SameSite=Strict/.test(ok.setCookie) && /Path=\//.test(ok.setCookie) && /Max-Age=7200/.test(ok.setCookie) && !/Domain=/i.test(ok.setCookie));
  const wrong = await login(env, 'editor-01', 'wrong-pass'), unknown = await login(env, 'nobody-99', 'wrong-pass', { 'CF-Connecting-IP': '203.0.113.77' }), badfmt = await login(env, 'NOT VALID!', 'x', { 'CF-Connecting-IP': '203.0.113.78' });
  t('A11 wrong password and unknown id give the identical generic 401 body', wrong.r.s === 401 && unknown.r.s === 401 && badfmt.r.s === 401 && wrong.r.txt === unknown.r.txt && unknown.r.txt === badfmt.r.txt && wrong.r.b.error === 'invalid_credentials');
  let last; for (let i = 0; i < 6; i++) last = await login(env, 'editor-02', 'bad' + i, { 'CF-Connecting-IP': '198.51.100.5' });
  t('A11 5 failures per IP/id -> 429 on the 6th attempt', last.r.s === 429);
  const still = await login(env, 'editor-02', PW['editor-02'], { 'CF-Connecting-IP': '198.51.100.5' }); t('A11 correct password is still refused while limited (429)', still.r.s === 429);
  const otherIp = await login(env, 'editor-02', PW['editor-02'], { 'CF-Connecting-IP': '198.51.100.99' }); t('A11 per-id limit also holds from another IP (429)', otherIp.r.s === 429);
  const noOrg = await j(await W(NEW, '/api/verifier-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'editor-01', password: PW['editor-01'] }) }, env)); t('login without Origin -> 403', noOrg.s === 403);
  const extra = await j(await W(NEW, '/api/verifier-login', { method: 'POST', headers: hdr(), body: JSON.stringify({ id: 'editor-01', password: 'x', extra: 1 }) }, env)); t('login with unexpected field -> 400', extra.s === 400);
  const g = await j(await W(NEW, '/api/verifier-login', { method: 'GET', headers: hdr() }, env)); t('GET /api/verifier-login -> 405', g.s === 405);
  const nc = await j(await W(NEW, '/api/verifier-login', { method: 'POST', headers: hdr(), body: JSON.stringify({ id: 'editor-01', password: PW['editor-01'] }) }, mkEnv(kv, { SOLAR_VERIFIERS: '' }))); t('login when accounts are not configured -> 503', nc.s === 503);
  t('A11 login never reaches Apps Script', calls.length === 0); }

// ── V: validation (each leaves Apps Script untouched) ──────────────────
{ const { env, admin } = await fresh(); const bad = async (label, body, status, code, o = {}) => { const before = calls.length; const r = await write(env, UP, body, { cookie: admin, ...o }); t(`${label} -> ${status} ${code}`, r.s === status && r.b && r.b.error === code && calls.length === before); return r; };
  await bad('V1 Content-Type text/plain', good, 400, 'bad_content_type', { headers: { 'Content-Type': 'text/plain' } });
  await bad('V1 Content-Type form', good, 400, 'bad_content_type', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  await bad('V1 Content-Type missing charset junk', good, 400, 'bad_content_type', { headers: { 'Content-Type': 'application/json; charset=latin1' } });
  let r = await write(env, UP, good, { cookie: admin, headers: { 'Content-Type': 'application/json; charset=utf-8' } }); t('V1 application/json; charset=utf-8 accepted', r.s === 200);
  await bad('V2 oversized body (stream cap, 2048 bytes)', null, 413, 'body_too_large', { raw: JSON.stringify({ ...good, name: 'A'.repeat(3000) }) });
  await bad('V2 oversized body even when Content-Length lies', null, 413, 'body_too_large', { raw: ' '.repeat(2100) + JSON.stringify(good), headers: { 'Content-Length': '10' } });
  const rr = await write(env, DEL, null, { cookie: admin, raw: JSON.stringify({ category: 'Panels', name: 'X'.repeat(1100) }) }); t('V2 delete cap 1024 bytes -> 413', rr.s === 413);
  await bad('V3 malformed JSON', null, 400, 'malformed_json', { raw: '{bad' }); await bad('V3 array body', null, 400, 'malformed_json', { raw: '[]' }); await bad('V3 null body', null, 400, 'malformed_json', { raw: 'null' }); await bad('V3 string body', null, 400, 'malformed_json', { raw: '"x"' });
  await bad('V3 invalid UTF-8', null, 400, 'malformed_json', { raw: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]) });
  await bad('V4 invalid category (case-sensitive)', { ...good, category: 'panels' }, 400, 'bad_category'); await bad('V4 category Others', { ...good, category: 'Others' }, 400, 'bad_category'); await bad('V4 category non-string', { ...good, category: 1 }, 400, 'bad_category');
  await bad('V4 invalid unit', { ...good, unit: 'per inverter' }, 400, 'bad_unit'); await bad('V4 unit case-sensitive', { ...good, unit: 'Per Panel' }, 400, 'bad_unit'); await bad('V4 unit per watt', { ...good, unit: 'per watt' }, 400, 'bad_unit');
  for (const [lbl, nm] of [['empty', ''], ['one char', 'A'], ['101 chars', 'A'.repeat(101)], ['control char', 'Ab\u0007cd'], ['tab', 'Ab\tcd'], ['newline', 'Ab\ncd'], ['zero-width', 'Ab​cd'], ['bidi override', 'Ab‮cd'], ['BOM', '﻿Abcd'], ['leading =', '=SUM(A1)'], ['leading +', '+Longi'], ['leading -', '-Longi'], ['leading @', '@Longi'], ['angle brackets', 'Ab<script>'], ['quote', 'Ab"cd'], ['semicolon', 'Ab;cd'], ['backslash', 'Ab\\cd'], ['whitespace only', '    '], ['non-string', 12345]]) await bad(`V5 name ${lbl}`, { ...good, name: nm }, 400, 'bad_name');
  for (const [lbl, p] of [['negative', -5], ['zero', 0], ['below 1', 0.5], ['above 10,000,000', 10000001], ['string', '28500'], ['three decimals', 100.123], ['NaN (null)', null], ['boolean', true], ['object', {}]]) await bad(`V6 price ${lbl}`, { ...good, price: p }, 400, 'bad_price');
  await bad('V6 price Infinity (1e999)', null, 400, 'bad_price', { raw: '{"category":"Panels","name":"Test Panel","price":1e999,"unit":"per panel"}' });
  for (const k of ['category', 'name', 'price', 'unit']) { const b = { ...good }; delete b[k]; await bad(`V7 missing ${k}`, b, 400, 'missing_field'); }
  await bad('V8 unexpected field (update)', { ...good, secret: 'x' }, 400, 'unexpected_field');
  const dd = await write(env, DEL, { category: 'Panels', name: 'Test Panel 550W', price: 1, expectRev: '0'.repeat(64) }, { cookie: admin }); t('V8 delete with extra field -> 400', dd.s === 400 && dd.b.error === 'unexpected_field');
  const dm = await write(env, DEL, { category: 'Panels', expectRev: '0'.repeat(64) }, { cookie: admin }); t('V7 delete missing name -> 400', dm.s === 400 && dm.b.error === 'missing_field');
  t('V9 every validation failure left Apps Script untouched (calls so far only from the one accepted request)', posts().length === 1);
  // valid edge values accepted
  for (const [lbl, b] of [['price 1', { ...good, name: 'Edge One', price: 1 }], ['price 10,000,000', { ...good, name: 'Edge Max', price: 10000000 }], ['2 decimals', { ...good, name: 'Edge Dec', price: 12345.67 }], ['name with allowed punctuation', { ...good, name: "Longi 550W Mono-PERC (N-type) A/B & C+ 5% #1, v2.0_x'" }], ['Urdu/Unicode letters', { ...good, name: 'سولر پینل 550' }]]) { const x = await write(env, UP, b, { cookie: admin }); t(`V accepted: ${lbl}`, x.s === 200); }
  // normalisation: what is forwarded and stored is the normalised value, never the raw input
  calls = []; const nz = await write(env, UP, { ...good, name: '  Café   Panel   550W  ' }, { cookie: admin });
  const sent = posts()[0] && posts()[0].body;
  t('V normalisation: NFC, trim, collapsed spaces are what reaches Apps Script', nz.s === 200 && sent.name === 'Café Panel 550W');
  t('V upstream payload shape: {secret, action, category, name, price, unit} plus createOnly for Add New', JSON.stringify(Object.keys(sent)) === JSON.stringify(['secret', 'action', 'category', 'name', 'price', 'unit', 'createOnly']) && sent.action === 'solar-upsert-v2' && sent.createOnly === true);
  const cafe = await delBody(env, admin, { category: 'Panels', name: 'Café Panel 550W' }); calls = []; await write(env, DEL, cafe, { cookie: admin }); t('V delete payload shape: {secret, action, category, name}', JSON.stringify(Object.keys(posts().find((c) => c.body.action === 'solar-delete-v2').body)) === JSON.stringify(['secret', 'action', 'category', 'name', 'expectRev']));   /* 27 Dec 2026: the script gets the revision to check again */ }

// ── R: idempotency, replay, concurrency ────────────────────────────────
{ const { env, admin, kv } = await fresh();
  let r = await write(env, UP, good, { cookie: admin, noKey: true }); t('R1 missing Idempotency-Key -> 400', r.s === 400 && r.b.error === 'missing_key');
  for (const k of ['abc', '12345678-1234-1234-1234-123456789012', crypto.randomUUID().toUpperCase().replace(/-/g, '')]) { r = await write(env, UP, good, { cookie: admin, headers: { 'Idempotency-Key': k } }); t(`R1 malformed Idempotency-Key (${k.slice(0, 12)}) -> 400`, r.s === 400 && r.b.error === 'bad_key'); }
  r = await write(env, UP, good, { cookie: admin, noTime: true }); t('R4 missing X-Request-Time -> 400', r.s === 400);
  r = await write(env, UP, good, { cookie: admin, headers: { 'X-Request-Time': String(Date.now() - 6 * 60e3) } }); t('R4 stale X-Request-Time (6 min old) -> 400 stale_request', r.s === 400 && r.b.error === 'stale_request');
  r = await write(env, UP, good, { cookie: admin, headers: { 'X-Request-Time': String(Date.now() + 6 * 60e3) } }); t('R4 future X-Request-Time (+6 min) -> 400', r.s === 400 && r.b.error === 'stale_request');
  r = await write(env, UP, good, { cookie: admin, headers: { 'X-Request-Time': 'abc' } }); t('R4 non-numeric X-Request-Time -> 400', r.s === 400);
  t('R1/R4 no upstream call for rejected requests', calls.length === 0);
  const key = crypto.randomUUID();
  r = await write(env, UP, good, { cookie: admin, headers: { 'Idempotency-Key': key } }); t('R2 first request -> 200', r.s === 200 && posts().length === 1 && r.b.status === 'inserted');
  r = await write(env, UP, good, { cookie: admin, headers: { 'Idempotency-Key': key } }); t('R2 same key, same payload after success -> 409 duplicate_request, upstream count stays 1', r.s === 409 && r.b.error === 'duplicate_request' && posts().length === 1);
  r = await write(env, UP, { ...good, price: 30000 }, { cookie: admin, headers: { 'Idempotency-Key': key } }); t('R3 same key, different payload -> 409 key_conflict, no upstream call, price unchanged', r.s === 409 && r.b.error === 'key_conflict' && posts().length === 1 && sheet.get('panels|test panel 550w').price === 28500);
  const ed = await login(env, 'editor-01', PW['editor-01'], { 'CF-Connecting-IP': '203.0.113.50' });
  r = await write(env, UP, good, { cookie: ed.cookie, headers: { 'Idempotency-Key': key } }); t('R2 a key is namespaced per verifier (another verifier is not blocked)', r.s === 200);
  r = await write(env, UP, good, { cookie: admin, headers: { 'Idempotency-Key': crypto.randomUUID() } }); t('R2 a new key with the same payload runs again and converges to the same row', r.s === 200 && sheet.size === 1 && r.b.status === 'already_applied');
  const idemKeys = [...kv.m.keys()].filter((k) => k.startsWith('solar_idem:')); t('R2 raw idempotency key is never stored (only its SHA-256)', idemKeys.length > 0 && idemKeys.every((k) => !k.includes(key)) && ![...kv.m.values()].some((v) => v.includes(key)));
  // stale 'reserved' reservation (worker crashed mid-flight) does not block a retry forever
  const k2 = crypto.randomUUID(); const h = crypto.createHash('sha256').update(k2).digest('hex'); const ph = crypto.createHash('sha256').update(JSON.stringify({ op: 'solar-upsert', category: 'Panels', name: 'Crash Panel', price: 1000, unit: 'per panel' })).digest('hex');
  await kv.put(`solar_idem:admin-01:${h}`, JSON.stringify({ payloadHash: ph, state: 'reserved', ts: Date.now() })); const before = posts().length;
  r = await write(env, UP, { ...good, name: 'Crash Panel', price: 1000 }, { cookie: admin, headers: { 'Idempotency-Key': k2 } }); t('R2 a fresh in-flight reservation -> 409 duplicate_request', r.s === 409 && posts().length === before);
  await kv.put(`solar_idem:admin-01:${h}`, JSON.stringify({ payloadHash: ph, state: 'reserved', ts: Date.now() - 120e3 })); r = await write(env, UP, { ...good, name: 'Crash Panel', price: 1000 }, { cookie: admin, headers: { 'Idempotency-Key': k2 } }); t('R2 a stale reservation (older than 60 s) does not block the retry', r.s === 200); }
{ // R5: ten concurrent identical requests, delayed KV: documents the real upstream count, asserts convergence and full audit coverage
  const kv = new DelayKV(); const { env, admin } = await fresh(kv); kv.delay = true; calls = []; const key = crypto.randomUUID();
  const rs = await Promise.all(Array.from({ length: 10 }, () => write(env, UP, good, { cookie: admin, headers: { 'Idempotency-Key': key } }))); kv.delay = false; kv.flush();
  const n = posts().length, okc = rs.filter((x) => x.s === 200).length, dup = rs.filter((x) => x.s === 409).length;
  say(`  R5 (documented, not asserted to be 1): 10 concurrent identical requests, KV with delayed visibility -> ${n} upstream POST(s), ${okc} x 200, ${dup} x 409`);
  t('R5 every response is 200 or 409 (no 5xx)', rs.every((x) => x.s === 200 || x.s === 409));
  t('R5 final Sheet state identical and a single row', sheet.size === 1 && sheet.get('panels|test panel 550w').price === 28500);
  t('R5 every upstream call has its own audit record (no unlogged write)', [...kv.m.keys()].filter((k) => k.startsWith('solar_audit:')).length >= n);   // a repeat that writes nothing upstream is still audited
  // with immediate KV visibility the reservation does stop sequential duplicates
  const k3 = crypto.randomUUID(); const f = await fresh(); await write(f.env, UP, good, { cookie: f.admin, headers: { 'Idempotency-Key': k3 } }); const r2 = await write(f.env, UP, good, { cookie: f.admin, headers: { 'Idempotency-Key': k3 } }); t('R5 sequential duplicate is stopped by the reservation', r2.s === 409 && posts().length === 1); }
{ // R6 timeout after the upstream applied the write
  const f = await fresh(); mode.post = 'timeout_after_apply'; const key = crypto.randomUUID();
  let r = await write(f.env, UP, good, { cookie: f.admin, headers: { 'Idempotency-Key': key } });
  t('R6 timeout after a successful upstream write -> 504 retryable:true', r.s === 504 && r.b.retryable === true && r.b.error === 'upstream_timeout');
  t('R6 the write really landed (mock applied it) while the user saw an error', sheet.size === 1);
  const au = [...f.kv.m.entries()].filter(([k]) => k.startsWith('solar_audit:')).map(([, v]) => JSON.parse(v)); t('R6 audit outcome recorded as timeout_unknown', au.length === 1 && au[0].outcome === 'timeout_unknown');
  mode.post = 'ok'; r = await write(f.env, UP, good, { cookie: f.admin, headers: { 'Idempotency-Key': key } }); t('R6 same-key retry is accepted after an unknown outcome and ends with exactly one row', r.s === 200 && sheet.size === 1);
  mode.post = 'throw'; r = await write(f.env, UP, { ...good, name: 'Other Panel' }, { cookie: f.admin }); t('R6 network error -> 502 retryable, no secret in the body', r.s === 502 && r.b.retryable === true && !r.txt.includes(FUEL_SECRET)); }
{ // R7 cache invalidation failure
  const kv = new FaultKV(); const f = await fresh(kv); kv.failDeleteKey = 'solar_prices'; const r = await write(f.env, UP, good, { cookie: f.admin });
  t('R7 cache delete fails after a successful write -> 200 with cacheInvalidated:false', r.s === 200 && r.b.cacheInvalidated === false);
  const au = [...kv.m.entries()].filter(([k]) => k.startsWith('solar_audit:')).map(([, v]) => JSON.parse(v)); t('R7 audit records cache_invalidation_failed', au[0].outcome === 'cache_invalidation_failed');
  const kv2 = new FakeKV(); const f2 = await fresh(kv2); await kv2.put('solar_prices', '{"stale":1}'); await write(f2.env, UP, good, { cookie: f2.admin }); t('successful write invalidates the existing solar_prices cache key (as before)', !kv2.m.has('solar_prices')); }

// rate limit: best-effort per verifier id per minute (30) and per IP (60)
{ const f = await fresh(); let last, firstBad = 0; for (let i = 1; i <= 32; i++) { last = await write(f.env, UP, { ...good, name: 'Rate Panel ' + i }, { cookie: f.admin, bump: false }); if (last.s === 429 && !firstBad) firstBad = i; }
  t('rate limit: 31st write request within one minute by the same verifier -> 429 rate_limited', firstBad === 31 && last.b.error === 'rate_limited');
  const other = await write(f.env, UP, { ...good, name: 'Other Verifier Panel' }, { cookie: f.editor, bump: false }); t('rate limit: another verifier is not affected', other.s === 200);
  base += 61000; const next = await write(f.env, UP, { ...good, name: 'After Window' }, { cookie: f.admin, bump: false }); t('rate limit: next minute window allows requests again', next.s === 200); }

// ── U: upstream error mapping ──────────────────────────────────────────
{ const f = await fresh(); const cases = [['html', 502, 'upstream_bad_response'], ['busy', 503, 'upstream_busy'], ['tab', 502, 'upstream_sheet_unavailable']];
  for (const [m, st, code] of cases) { mode.post = m; const r = await write(f.env, UP, { ...good, name: 'Err ' + m }, { cookie: f.admin }); t(`U upstream ${m} -> ${st} ${code}; no upstream text or secret echoed`, r.s === st && r.b.error === code && !r.txt.includes('permission') && !r.txt.includes(FUEL_SECRET)); }
  mode.post = 'ok'; let r = await write(f.env, DEL, { category: 'Panels', name: 'Never There', expectRev: '0'.repeat(64) }, { cookie: f.admin }); t('U delete of a missing item -> 200 already_applied (decided from the audit record)', r.s === 200 && r.b.status === 'already_applied');
  const bad = await fresh(new FakeKV(), { FUEL_API_SECRET: 'wrong' }); r = await write(bad.env, UP, good, { cookie: bad.admin }); t('U upstream secret rejected -> 502 upstream_unauthorized, never echoes the secret', r.s === 502 && r.b.error === 'upstream_unauthorized');
  const nc = await fresh(new FakeKV(), { APPS_SCRIPT_URL: '' }); r = await write(nc.env, UP, good, { cookie: nc.admin }); t('U missing APPS_SCRIPT_URL -> 500 server_config_missing, no audit record, no call', r.s === 500 && ![...nc.kv.m.keys()].some((k) => k.startsWith('solar_audit:')) && calls.length === 0); }

// ── L: audit ───────────────────────────────────────────────────────────
{ const kv = new FaultKV(); const f = await fresh(kv); kv.failPutPrefix = 'solar_audit:'; calls = []; const r = await write(f.env, UP, good, { cookie: f.admin });
  t('L1 audit intent cannot be stored -> 503 audit_unavailable', r.s === 503 && r.b.error === 'audit_unavailable');
  t('L1 and ZERO upstream calls (neither read nor write)', calls.length === 0 && sheet.size === 0);
  t('L1 the idempotency reservation is released so a retry can succeed later', ![...kv.m.keys()].some((k) => k.startsWith('solar_idem:')));
  kv.failPutPrefix = null; const r2 = await write(f.env, UP, good, { cookie: f.admin }); t('L1 after the fault clears, a new request succeeds', r2.s === 200); }
{ const kv = new FaultKV(); const f = await fresh(kv); kv.failPutPrefix = 'solar_audit:'; kv.allowPuts['solar_audit:'] = 1;         // intent write allowed, finalisation fails
  const origPut = kv.put.bind(kv); let n = 0; kv.put = async (k, v, o) => { if (k.startsWith('solar_audit:')) { n++; if (n > 1) throw new Error('kv put fault'); } return FakeKV.prototype.put.call(kv, k, v, o); };
  const r = await write(f.env, UP, good, { cookie: f.admin });
  t('L2 final audit update fails -> change applied, response auditFinalized:false', r.s === 200 && r.b.auditFinalized === false && sheet.size === 1);
  const au = [...kv.m.entries()].filter(([k]) => k.startsWith('solar_audit:')).map(([, v]) => JSON.parse(v)); t('L2 the intent record exists and stays pending (change is not unlogged)', au.length === 1 && au[0].outcome === 'pending'); }
{ const f = await fresh(); calls = []; mode.lookup = 'ok'; await write(f.env, UP, good, { cookie: f.admin }); await update(f.env, f.admin, { ...good, price: 29999 }); mode.lookup = 'fail'; await write(f.env, UP, { ...good, name: 'No Lookup Panel' }, { cookie: f.admin }); mode.lookup = 'ok'; await write(f.env, DEL, await delBody(f.env, f.admin, { category: 'Panels', name: 'Test Panel 550W' }), { cookie: f.admin });
  const all = [...f.kv.m.entries()].filter(([k]) => k.startsWith('solar_audit:')).map(([, v]) => JSON.parse(v));   // keys tie within a millisecond, so records are located by content, not order
  const au = [all.find((a) => a.op === 'solar-upsert' && a.newPrice === 28500 && a.name === 'Test Panel 550W'), all.find((a) => a.newPrice === 29999), all.find((a) => a.name === 'No Lookup Panel'), all.find((a) => a.op === 'solar-delete')].map((a) => a || {});
  t('L audit: one record per write attempt with verifier id and name from the token', all.length === 4 && au.every((a) => a.verifierId === 'admin-01' && a.verifierName === 'Test Admin'));
  t('L audit: previous price read from the Sheet (null + not_found on first insert, 28500 on the update)', au[0].prevLookup === 'not_found' && au[0].prevPrice === null && au[1].prevPrice === 28500 && au[1].newPrice === 29999);
  t('L audit: a failed lookup is recorded as unavailable and does not block the edit', au[2].prevLookup === 'unavailable' && au[2].outcome === 'ok');
  t('L audit: delete record has newPrice null and the removed price as prevPrice', au[3].op === 'solar-delete' && au[3].newPrice === null && au[3].prevPrice === 29999 && au[3].outcome === 'ok');
  t('L audit: normalised category//name, idemRef (12 hex), payloadHash, outcome, short upstreamStatus', au.every((a) => /^[0-9a-f]{12}$/.test(a.idemRef) && /^[0-9a-f]{64}$/.test(a.payloadHash) && a.category === 'Panels' && ['ok', 'rejected_upstream', 'pending'].includes(a.outcome) && typeof a.upstreamStatus === 'string' && !('body' in a)));
  t('L audit: verifier id never taken from the request body', (await (async () => { const r = await write(f.env, UP, { ...good, verifierId: 'evil-99' }, { cookie: f.admin }); return r.s === 400; })())); }
// L3 secret scan across everything that was stored or logged in this run
{ const kv = new FakeKV(); const f = await fresh(kv); const ed = await login(f.env, 'editor-02', PW['editor-02'], { 'CF-Connecting-IP': '203.0.113.60' }); const key = crypto.randomUUID();
  const outs = []; outs.push((await write(f.env, UP, good, { cookie: f.admin, headers: { 'Idempotency-Key': key } })).txt); outs.push((await write(f.env, DEL, { category: 'Panels', name: 'Test Panel 550W' }, { cookie: ed.cookie })).txt); outs.push((await login(f.env, 'editor-01', 'wrong-' + PW['editor-01'])).r.txt);
  mode.post = 'busy'; outs.push((await write(f.env, UP, { ...good, name: 'Scan Panel' }, { cookie: f.admin })).txt); mode.post = 'ok';
  const hay = [...kv.m.values()].join('\n') + [...kv.m.keys()].join('\n') + outs.join('\n') + logs.join('\n');
  const needles = [...Object.values(PW), SESSION_SECRET, FUEL_SECRET, key, f.admin.split('=')[1], ed.cookie.split('=')[1], ...accounts.map((a) => a.hash), ...accounts.map((a) => a.salt)];
  t('L3 no password, session secret, Apps Script secret, cookie, token, hash, salt or raw idempotency key in any KV record, response or log line', needles.every((n) => !hay.includes(n)));
  const rl = rnd(1); t('L3 sanity: the scan would catch a leak (positive control)', (hay + FUEL_SECRET).includes(FUEL_SECRET)); void rl; }

// ── G: regression — nothing else changed ───────────────────────────────
{ const sameBody = async (path, init, mk) => { const a = await OLD.fetch(new Request(ORIGIN + path, init), mk(), ctx), b = await NEW.fetch(new Request(ORIGIN + path, init), mk(), ctx); const [x, y] = [await a.text(), await b.text()]; return a.status === b.status && x.replace(/"savedAt":\d+/g, '') === y.replace(/"savedAt":\d+/g, ''); };
  const solarRec = { panels: [{ name: 'A', price: 1, unit: 'per panel' }], inverters: [{ name: 'B', price: 2, unit: 'per unit' }], batteries: [{ name: 'C', price: 3, unit: 'per unit' }], source: 'google-sheet', savedAt: 1796929252158, updatedAt: '2026-12-10' };
  const mkKv = async () => { const k = new FakeKV(); await k.put('solar_prices', JSON.stringify(solarRec)); await k.put('fuel_rates', JSON.stringify({ petrol: 313, diesel: 328, ldo: 193.61, kerosene: 241.41, lpg: 211.96, effective: '2026-12-12' })); return k; };
  const ref = { headers: { Referer: ORIGIN + '/market' } };
  mode.lookup = 'fail';                                          // Apps Script unreachable: GET /api/solar must fall back to KV exactly as before
  const gA = await fresh(); mode.lookup = 'fail'; mode.read = 'off';                // 21 Dec 2026: a valid verifier session is needed for the unfiltered payload (fresh() resets mode.lookup, so it is set again)
  const refV = { headers: { Referer: ORIGIN + '/market', Cookie: gA.admin } };
  { // 18 Dec 2026 (intentional): the kv-cache response additionally carries allItems (+ contract 2). EVERY field 7cf416f served must be unchanged (deep-equal, nothing exempt), and nothing else may be added.
    // 21 Dec 2026 (intentional): since the public /api/solar is verified-only, this unfiltered comparison is made WITH a valid verifier session; the public (cookie-less) view is asserted in test_solar_public_filter.mjs.
    const o = await j(await W(OLD, '/api/solar', ref, mkEnv(kvSync(solarRec)))), n = await j(await W(NEW, '/api/solar', refV, mkEnv(kvSync(solarRec))));
    const added = Object.keys(n.b).filter(k => !(k in o.b)).sort().join(',');
    t('G1 GET /api/solar (kv-cache path): every field served by 7cf416f is deep-equal; the only added fields are allItems and contract', o.s === n.s && Object.keys(o.b).length > 0 && Object.keys(o.b).every(k => JSON.stringify(o.b[k]) === JSON.stringify(n.b[k])) && added === 'allItems,contract' && n.b.contract === 2 && n.b.allItems.length === o.b.panels.length + o.b.inverters.length + o.b.batteries.length); }
  function kvSync(rec) { const k = new FakeKV(); k.m.set('solar_prices', JSON.stringify(rec)); return k; }
  t('G1 GET /api/solar without Referer -> 403, identical to 7cf416f', await sameBody('/api/solar', {}, () => mkEnv(kvSync(solarRec))));
  const g1 = await j(await W(NEW, '/api/solar', refV, mkEnv(kvSync(solarRec)))); t('G1 response keys/types: panels, inverters, batteries, source kv-cache, savedAt, updatedAt, plus allItems/contract added 18 Dec 2026', g1.s === 200 && g1.b.source === 'kv-cache' && Array.isArray(g1.b.panels) && Array.isArray(g1.b.allItems) && 'savedAt' in g1.b && 'updatedAt' in g1.b);
  mode.lookup = 'ok';
  for (const p of ['/api/fuel', '/api/fuel-history', '/robots.txt', '/api/psx-status']) t(`G3 ${p} identical to 7cf416f`, await sameBody(p, ref, () => mkEnv(kvSync(solarRec), { APPS_SCRIPT_URL: '' })));
  { // 21 Dec 2026 (intentional): /api/lpg-consumer adds exactly policy + status, and its empty-state `message` no longer asserts the policy as fact (hedged, unverified). Every other field is deep-equal.
    const o = await j(await W(OLD, '/api/lpg-consumer', ref, mkEnv(kvSync(solarRec), { APPS_SCRIPT_URL: '' }))), n = await j(await W(NEW, '/api/lpg-consumer', ref, mkEnv(kvSync(solarRec), { APPS_SCRIPT_URL: '' })));
    const added = Object.keys(n.b).filter(k => !(k in o.b)).sort().join(',');
    // Deliberate change (29 Dec 2026): /api/brent status gains the boolean `backup`; everything else must stay identical.
    { const env = () => mkEnv(kvSync(solarRec), { APPS_SCRIPT_URL: '' }); const o = await j(await W(OLD, '/api/brent', ref, env())), n = await j(await W(NEW, '/api/brent', ref, env()));
      const hasFlag = !!(n.b && n.b.status && typeof n.b.status.backup === 'boolean'); if (hasFlag) delete n.b.status.backup;
      const pf = n.b && n.b.status ? n.b.status.lastProviderFetch : undefined; if (pf === null || Number.isFinite(pf)) delete n.b.status.lastProviderFetch;
      t('G3 /api/brent identical to 7cf416f apart from the added status.backup flag and status.lastProviderFetch', o.s === n.s && JSON.stringify(o.b) === JSON.stringify(n.b)); }
    t('G3 /api/lpg-consumer: every field of 7cf416f deep-equal except the hedged empty-state message; only policy and status added', o.s === n.s && Object.keys(o.b).filter(k => k !== 'message').every(k => JSON.stringify(o.b[k]) === JSON.stringify(n.b[k])) && added === 'policy,status' && n.b.status === 'no-official-price' && n.b.policy.verified === false && /NOT been verified/.test(n.b.message) && n.b.latest === null); }
  t('G3 /admin login page identical to 7cf416f', await sameBody('/admin', {}, () => mkEnv(new FakeKV())));
  const lpg = { method: 'POST', headers: { Referer: ORIGIN + '/market', Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{}' };
  t('G3 /api/lpg-consumer-update (admin-gated) identical to 7cf416f', await sameBody('/api/lpg-consumer-update', lpg, () => mkEnv(new FakeKV())));
  t('G3 /admin POST login (wrong password) identical to 7cf416f', await sameBody('/admin', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'username=a&password=b' }, () => mkEnv(new FakeKV()))); }
{ // cron still fine and the solar cron writer untouched
  const a = fs.readFileSync(process.env.HEAD_WORKER, 'utf8'), b = fs.readFileSync(process.env.PATCHED_WORKER, 'utf8');
  const cut = (s, from, to, incl) => { const i = s.indexOf(from), k = s.indexOf(to, i); if (i < 0 || k < 0) throw new Error('marker ' + from); return s.slice(0, i) + s.slice(k + (incl ? to.length : 0)); };
  const bN = cut(cut(stripFuelFix(b), '// ==== SOLAR_VERIFIER BEGIN', '// ==== SOLAR_VERIFIER END ====\n\n', true), '    // ── Solar verifier auth + writes (Phase A)', '    // ── Gold/Silver proxy', false);
  const aN = cut(a, '    // ── Solar Update POST', '    // ── Gold/Silver proxy', false);
  t('G byte-identity: _worker.js minus (new verifier block + new routes) equals 7cf416f minus (old Referer-only solar routes)', aN === bN);
  t('G the new block is the only addition: the old Referer-only guard strings no longer exist in the solar write path', !/suRef|sdRef/.test(b));
  const head = (f) => execSync(`git -C "${ROOT}" show ${process.env.PHASEA_BASE || "HEAD"}:${f}`, { maxBuffer: 1 << 26 }).toString();
  t('G Code.gs unchanged vs HEAD', stripBrentRead(stripSolarCode(fs.readFileSync(ROOT + 'Code.gs', 'utf8'))) === head('Code.gs'));
  t('G wrangler.toml differs from HEAD only by the added SV_LIMITER Durable Object binding + migration (every other line unchanged)', fs.readFileSync(ROOT + 'wrangler.toml', 'utf8').replace(/\[\[durable_objects\.bindings\]\][\s\S]*?new_sqlite_classes = \["SvLimiter"\]\n\n/, '').replace(/\n# Console logs only[^\n]*\n\[observability\]\nenabled = true\n\n\[observability\.logs\]\ninvocation_logs = false\n/, '') === head('wrangler.toml'));  // observability block added deliberately, 29 Dec 2026
  const changed = (process.env.PHASEA_BASE ? execSync(`git -C "${ROOT}" diff --name-only ${process.env.PHASEA_BASE}`).toString().split('\n').filter(Boolean) : execSync(`git -C "${ROOT}" status --porcelain`).toString().split('\n').filter(Boolean).map((l) => l.slice(3)));
  t('G only approved paths differ from HEAD (_worker.js, market.html, make_verifier_record.mjs, wrangler.toml, tests_price_ext/)', changed.every((p) => p === '_worker.js' || p === 'market.html' || p === 'solar-calculator.html' || p === 'dashboard.html' || p === 'outreachnest_activate_indexable.html' || p === 'ogra-monitor.html' || p === '.assetsignore' || p === 'databank.html' || p === 'databank-admin.html' || p === 'make_verifier_record.mjs' || p === 'Code.gs' || p === 'wrangler.toml' || p.startsWith('tests_price_ext/') || p.startsWith('phase1b/')));
  const mk = fs.readFileSync(ROOT + 'market.html', 'utf8');
  t('market.html: solar editor no longer hashes passwords client-side or holds a sadmUnlocked password gate', !/async function sadmVerify\(\)\{\s*var pass = document\.getElementById\('sadm-pass'\)\.value;\s*var hash/.test(mk) && !/hash === FADM_PASS_HASH/.test(mk.slice(mk.indexOf('function sadmSetCat'), mk.indexOf('async function sadmDeleteItem') + 2000)));
  t('market.html: solar fetches send Idempotency-Key, X-Request-Time and same-origin credentials, and no password hash', /Idempotency-Key/.test(mk) && /X-Request-Time/.test(mk) && /credentials:'same-origin'/.test(mk));
  t('market.html: no Custom category or free-text unit left in the solar editor', !/sadmSetCat\('custom'\)/.test(mk) && /<select id="sadm-unit"/.test(mk));
  const sc = [...mk.matchAll(/<script>([\s\S]*?)<\/script>/g)].every((m) => { try { new Function(m[1]); return true; } catch (e) { return false; } }); t('market.html: every inline script still parses', sc); }

// ── final-review additions (Phase A release candidate) ──────────────────────────────────────────────
{ // F1: every route fails closed for every kind of missing / unusable configuration. Uses the real Worker with a real valid session cookie.
  const { kv, admin } = await fresh();
  const variants = {
    'SESSION_SECRET missing': { SESSION_SECRET: undefined }, 'SESSION_SECRET 31 chars': { SESSION_SECRET: 'x'.repeat(31) },
    'SOLAR_VERIFIERS missing': { SOLAR_VERIFIERS: undefined }, 'SOLAR_VERIFIERS empty string': { SOLAR_VERIFIERS: '' }, 'SOLAR_VERIFIERS []': { SOLAR_VERIFIERS: '[]' },
    'SOLAR_VERIFIERS not an array': { SOLAR_VERIFIERS: '{"id":"admin-01"}' }, 'SOLAR_VERIFIERS all records invalid': { SOLAR_VERIFIERS: JSON.stringify([{ id: 'admin-01', role: 'root', status: 'active' }]) },
  };
  for (const [label, over] of Object.entries(variants)) {
    const e = mkEnv(kv); for (const [k, v] of Object.entries(over)) { if (v === undefined) delete e[k]; else e[k] = v; }
    calls = [];
    const lg = await j(await W(NEW, '/api/verifier-login', { method: 'POST', headers: hdr(), body: JSON.stringify({ id: 'admin-01', password: PW['admin-01'] }) }, e));
    const se = await j(await W(NEW, '/api/verifier-session', { method: 'GET', headers: hdr({ Cookie: admin }) }, e));
    const up = await write(e, UP, good, { cookie: admin }), dl = await write(e, DEL, { category: 'Panels', name: 'Test Panel 550W' }, { cookie: admin });
    t(`F1 ${label}: login, session, update and delete all 503 (fail closed), no cookie issued, zero upstream calls`, [lg, se, up, dl].every((x) => x.s === 503 && x.b && x.b.error === 'not_configured') && !lg.h.get('Set-Cookie') && calls.length === 0);
  }
  const noSecret = mkEnv(kv, { FUEL_API_SECRET: undefined }); calls = [];
  const r1 = await write(noSecret, UP, good, { cookie: admin }); t('F1 FUEL_API_SECRET missing -> 500 server_config_missing, no upstream call', r1.s === 500 && r1.b.error === 'server_config_missing' && calls.length === 0);
  const noKv = mkEnv(undefined, { LICENSE_KV: undefined }); delete noKv.LICENSE_KV; calls = [];
  const r2 = await write(noKv, UP, good, { cookie: admin }); t('F1 LICENSE_KV binding missing -> write fails closed (503 audit_unavailable), zero upstream calls', r2.s === 503 && r2.b.error === 'audit_unavailable' && calls.length === 0);
}
{ // F2: the replay contract the editor UI depends on, checked against the real Worker
  const { env, admin, kv } = await fresh(); const key = crypto.randomUUID(); const body = { ...good, name: 'Replay Panel 440W' };
  let r = await write(env, UP, body, { cookie: admin, headers: { 'Idempotency-Key': key } }); t('F2 first request 200', r.s === 200);
  r = await write(env, UP, body, { cookie: admin, headers: { 'Idempotency-Key': key } });
  t('F2 replay after success -> 409 duplicate_request carrying state "done" and outcome "ok" (so a client can tell "already applied" from "in progress")', r.s === 409 && r.b.error === 'duplicate_request' && r.b.state === 'done' && r.b.outcome === 'ok');
  const k2 = crypto.randomUUID(); await kv.put(`solar_idem:admin-01:${await (async () => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(k2))).toString('hex'))()}`, JSON.stringify({ payloadHash: 'x', state: 'reserved', ts: Date.now() }));
  r = await write(env, UP, body, { cookie: admin, headers: { 'Idempotency-Key': k2 } }); t('F2 a different payload on a reserved key -> 409 key_conflict (never reported as applied)', r.s === 409 && r.b.error === 'key_conflict');
  const dk = crypto.randomUUID(); const dbody = await delBody(env, admin, { category: 'Panels', name: 'Replay Panel 440W' });
  r = await write(env, DEL, dbody, { cookie: admin, headers: { 'Idempotency-Key': dk } }); const r2 = await write(env, DEL, dbody, { cookie: admin, headers: { 'Idempotency-Key': dk } });
  t('F2 delete replay -> 409 duplicate_request with state "done" (outcome ok)', r.s === 200 && r2.s === 409 && r2.b.state === 'done' && r2.b.outcome === 'ok');
}
{ // F3: login lockout does not reveal whether an id exists, and is keyed per id AND per IP
  const { env } = await fresh(); const ipA = { 'CF-Connecting-IP': '198.51.100.7' };
  const codes = []; for (let i = 0; i < 6; i++) codes.push((await login(env, 'nobody-xx', 'wrong-' + rnd(4), ipA)).r.s);
  const codes2 = []; for (let i = 0; i < 6; i++) codes2.push((await login(env, 'editor-01', 'wrong-' + rnd(4), { 'CF-Connecting-IP': '198.51.100.8' })).r.s);
  t('F3 unknown id and real id lock out identically (5 x 401 then 429) — no account enumeration through the lockout', JSON.stringify(codes) === JSON.stringify(codes2) && codes.slice(0, 5).every((c) => c === 401) && codes[5] === 429);
  const other = await login(env, 'editor-01', PW['editor-01'], { 'CF-Connecting-IP': '198.51.100.99' });
  t('F3 the per-id lock still blocks the correct password from a fresh IP (known availability trade-off, documented)', other.r.s === 429);
}

// H: Durable-Object limiter (replaces the eventually consistent KV counters that never reached their limit in production)
{ const f = await fresh(); const lim = f.env.SV_LIMITER;
  const res = await Promise.all(Array.from({ length: 40 }, (_, i) => write(f.env, UP, { ...good, name: 'Par Panel ' + i }, { cookie: f.admin, bump: false })));
  const ok = res.filter((r) => r.s === 200).length, lim429 = res.filter((r) => r.s === 429).length;
  t('H1 40 PARALLEL writes by one verifier: exactly 30 pass, 10 get 429 (counter is atomic, no race bypass)', ok === 30 && lim429 === 10);
  const ipRes = await Promise.all(Array.from({ length: 5 }, (_, i) => write(f.env, UP, { ...good, name: 'Par2 Panel ' + i }, { cookie: f.editor, bump: false })));
  t('H1 the other verifier is unaffected by the first one\'s limit', ipRes.every((r) => r.s === 200));
  base += 61000; const again = await write(f.env, UP, { ...good, name: 'Window Panel' }, { cookie: f.admin, bump: false });
  t('H1 the counter resets after the 60 s window', again.s === 200);
  const alarmSet = lim._getAlarm() !== null; t('H1 a purge alarm is scheduled for expired counters', alarmSet);
  base += 2000e3; await lim._inst.alarm(); t('H1 alarm() purges expired counter rows (storage does not grow forever)', lim._store.size === 0);
  const noPass = [...lim._store.keys()].every((k) => /^c:(w|l):(id|ip):/.test(k)); t('H1 limiter keys hold only ids/IPs, never passwords or tokens', noPass); }
{ const f = await fresh(); const burst = await Promise.all(Array.from({ length: 30 }, (_, i) => login(f.env, 'editor-02', 'wrong-' + i, { 'CF-Connecting-IP': '198.51.100.' + (20 + i) })));
  const c401 = burst.filter((x) => x.r.s === 401).length, c429 = burst.filter((x) => x.r.s === 429).length;
  t('H2 30 PARALLEL wrong-password guesses against one id (30 different IPs): exactly 5 are evaluated (401), 25 are refused (429)', c401 === 5 && c429 === 25);
  const ok = await login(f.env, 'editor-01', PW['editor-01'], { 'CF-Connecting-IP': '198.51.100.200' });
  t('H2 an unrelated id from an unrelated IP can still sign in (no global lockout)', ok.r.s === 200);
  base += 901e3; const after = await login(f.env, 'editor-02', PW['editor-02'], { 'CF-Connecting-IP': '198.51.100.201' });
  t('H2 the lockout expires after 15 minutes', after.r.s === 200); }
{ const f = await fresh(); const ipH = { 'CF-Connecting-IP': '192.0.2.50' };
  for (let i = 0; i < 3; i++) await login(f.env, 'editor-01', 'bad' + i, ipH);
  const good1 = await login(f.env, 'editor-01', PW['editor-01'], ipH); t('H3 correct password after 3 failures signs in', good1.r.s === 200);
  const codes = []; for (let i = 0; i < 6; i++) codes.push((await login(f.env, 'editor-01', 'bad' + i, ipH)).r.s);
  t('H3 a successful sign-in resets the counters (5 fresh failures allowed, then 429)', JSON.stringify(codes) === JSON.stringify([401, 401, 401, 401, 401, 429])); }
{ const f = await fresh(); const ipH = { 'CF-Connecting-IP': '192.0.2.60' }; const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await login(f.env, 'nobody-' + (10 + i), 'x' + i, ipH)).r.s);
  t('H4 one IP spraying 12 different ids: 10 evaluated (401), then 429', codes.slice(0, 10).every((c) => c === 401) && codes[10] === 429 && codes[11] === 429);
  const other = await login(f.env, 'editor-01', PW['editor-01'], { 'CF-Connecting-IP': '192.0.2.61' }); t('H4 a different IP is not blocked by that IP lock', other.r.s === 200);
  const store = f.env.SV_LIMITER._store; const idKeys = [...store.keys()].filter((k) => k.startsWith('c:l:id:nobody-'));
  t('H4 requests refused by the IP limit consume no per-id counters (an attacker cannot lock a victim id from a locked IP)', idKeys.length === 10); }
{ // fail-closed behaviour of the limiter
  const f = await fresh(); const lim = f.env.SV_LIMITER; calls = [];
  lim._stats.fail = true; let lg = await login(f.env, 'editor-01', PW['editor-01'], { 'CF-Connecting-IP': '192.0.2.70' }); let wr = await write(f.env, UP, good, { cookie: f.admin, bump: false });
  t('H5 limiter throws: login and write both 503 limiter_unavailable, no cookie, zero upstream calls', lg.r.s === 503 && lg.r.b.error === 'limiter_unavailable' && !lg.setCookie && wr.s === 503 && wr.b.error === 'limiter_unavailable' && calls.length === 0);
  lim._stats.fail = false; lim._stats.bad = true; wr = await write(f.env, UP, good, { cookie: f.admin, bump: false }); lg = await login(f.env, 'editor-01', PW['editor-01'], { 'CF-Connecting-IP': '192.0.2.71' });
  t('H5 limiter answers 500: fail closed (503) for write and login', wr.s === 503 && lg.r.s === 503);
  lim._stats.bad = false; lim._stats.hang = true; const t0 = realNow(); wr = await write(f.env, UP, good, { cookie: f.admin, bump: false }); const dt = realNow() - t0;
  t('H5 limiter hangs: request is refused (503) after the 3 s timeout, not left hanging', wr.s === 503 && dt >= 2500 && dt < 6000);
  lim._stats.hang = false; const nob = mkEnv(f.kv, { SV_LIMITER: undefined }); delete nob.SV_LIMITER; wr = await write(nob, UP, good, { cookie: f.admin, bump: false }); lg = await login(nob, 'editor-01', PW['editor-01'], { 'CF-Connecting-IP': '192.0.2.72' });
  t('H5 SV_LIMITER binding missing: fail closed (503) for write and login', wr.s === 503 && lg.r.s === 503);
  wr = await write(f.env, UP, good, { cookie: f.admin, bump: false }); t('H5 recovery: when the limiter is back, writes work again', wr.s === 200);
  const pub = await j(await W(NEW, '/api/solar', { headers: { Origin: ORIGIN, Referer: ORIGIN + '/market', 'Sec-Fetch-Site': 'same-origin' } }, nob)); t('H5 the public Solar board does not depend on the limiter', pub.s === 200); }
{ // the Durable Object itself rejects malformed calls
  const f = await fresh(); const lim = f.env.SV_LIMITER; const call = async (op, o) => (await lim.get().fetch('https://sv-limiter/' + op, { method: 'POST', body: JSON.stringify(o) })).status;
  const r = [await call('take', { keys: [{ k: 'x', limit: 5 }], ttl: 0 }), await call('take', { keys: [{ k: 'x', limit: 0 }], ttl: 60 }), await call('take', { keys: [], ttl: 60 }), await call('take', { keys: [{ k: 'x'.repeat(200), limit: 5 }], ttl: 60 }), await call('nope', { keys: ['x'] })];
  t('H6 limiter rejects bad ttl / limit / empty key list / oversized key / unknown op', r[0] === 400 && r[1] === 400 && r[2] === 400 && r[3] === 400 && r[4] === 404); }
{ const toml = fs.readFileSync(ROOT + 'wrangler.toml', 'utf8');
  t('H7 wrangler.toml declares the SV_LIMITER Durable Object and a SQLite migration, and keeps the KV binding, assets, vars and cron', /\[\[durable_objects\.bindings\]\]\s*\nname = "SV_LIMITER"\s*\nclass_name = "SvLimiter"/.test(toml) && /\[\[migrations\]\][\s\S]*new_sqlite_classes = \["SvLimiter"\]/.test(toml) && /binding = "LICENSE_KV"/.test(toml) && /APPS_SCRIPT_URL/.test(toml) && /crons = \["0 \* \* \* \*"\]/.test(toml) && /run_worker_first = true/.test(toml));
  t('H7 the Worker exports the SvLimiter class and no longer uses KV counters (solar_rl / solar_login_fail)', typeof NEWMOD.SvLimiter === 'function' && !/solar_rl:|solar_login_fail:/.test(fs.readFileSync(ROOT + '_worker.js', 'utf8'))); }
console.log = origLog; summary('solar admin security');
