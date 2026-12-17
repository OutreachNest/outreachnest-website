// Security hardening: Data Bank has no built-in default password; security headers on every response; .git etc. not published.
import { FakeKV, t, summary } from './harness.mjs';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { root } from './harness.mjs';
const W = (await import(process.env.PATCHED_WORKER)).default;
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const SECRET = 'test-session-secret';
const sha = async (s) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map((b) => b.toString(16).padStart(2, '0')).join('');
const mk = (kv) => ({ LICENSE_KV: kv, SESSION_SECRET: SECRET, APPS_SCRIPT_URL: 'https://script.test/x', ASSETS: { fetch: async () => new Response('<html>a</html>', { headers: { 'Content-Type': 'text/html' } }) } });
const sess = () => { const e = String(Date.now() + 3600000); return 'on_admin_session=' + e + '.' + createHmac('sha256', SECRET).update(e).digest('hex'); };
const post = (path, body, h = {}) => new Request('https://getoutreachnest.com' + path, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json', Origin: 'https://getoutreachnest.com', Referer: 'https://getoutreachnest.com/admin' }, h), body: JSON.stringify(body) });
const OLD = 'pass' + 'word';   // the retired built-in default word (test fixture only)
// D1: nothing stored -> the old default password no longer works, nothing is written
let kv = new FakeKV(), env = mk(kv);
let r = await W.fetch(post('/api/databank-config', { cols: ['A'] }, { 'X-Admin-Token': OLD }), env, { waitUntil() {} });
t('D1 no stored hash: default word refused (403)', r.status === 403); t('D1 config not written', !kv.m.has('databank_config'));
r = await W.fetch(post('/api/databank-config', { cols: ['A'] }, { 'X-Admin-Token': '' }), env, { waitUntil() {} });
t('D1 empty token refused', r.status === 403 && !kv.m.has('databank_config'));
// D2: first password can be set only by the signed-in site admin
r = await W.fetch(post('/api/databank-change-password', { newPassword: 'a-long-new-passphrase' }, { 'X-Admin-Token': OLD }), env, { waitUntil() {} });
t('D2 default word cannot bootstrap a password (401 without admin session)', r.status === 401 && !kv.m.has('databank_admin_hash'));
r = await W.fetch(post('/api/databank-change-password', { newPassword: 'a-long-new-passphrase' }, { Cookie: sess(), Origin: 'https://evil.example' }), env, { waitUntil() {} });
t('D2 cross-origin refused', r.status === 403 && !kv.m.has('databank_admin_hash'));
r = await W.fetch(post('/api/databank-change-password', { newPassword: OLD }, { Cookie: sess() }), env, { waitUntil() {} });
t('D2 retired default word cannot be chosen', r.status === 400 && !kv.m.has('databank_admin_hash'));
r = await W.fetch(post('/api/databank-change-password', { newPassword: 'a-long-new-passphrase' }, { Cookie: sess() }), env, { waitUntil() {} });
t('D2 admin session sets the first password', r.status === 200 && kv.m.get('databank_admin_hash') === await sha('a-long-new-passphrase'));
// D3: with a real stored hash behaviour is unchanged
r = await W.fetch(post('/api/databank-config', { cols: ['A'] }, { 'X-Admin-Token': 'wrong' }), env, { waitUntil() {} });
t('D3 wrong token 401', r.status === 401 && !kv.m.has('databank_config'));
r = await W.fetch(post('/api/databank-config', { cols: ['A'] }, { 'X-Admin-Token': OLD }), env, { waitUntil() {} });
t('D3 old default word 401', r.status === 401);
r = await W.fetch(post('/api/databank-config', { cols: ['A'] }, { 'X-Admin-Token': 'a-long-new-passphrase' }), env, { waitUntil() {} });
t('D3 correct token saves config', r.status === 200 && kv.m.has('databank_config'));
r = await W.fetch(post('/api/databank-change-password', { newPassword: 'another-passphrase-2' }, { 'X-Admin-Token': 'wrong' }), env, { waitUntil() {} });
t('D3 change-password needs current token once set (session alone insufficient)', r.status === 401);
r = await W.fetch(post('/api/databank-change-password', { newPassword: 'another-passphrase-2' }, { 'X-Admin-Token': 'a-long-new-passphrase' }), env, { waitUntil() {} });
t('D3 change-password with current token works', r.status === 200 && kv.m.get('databank_admin_hash') === await sha('another-passphrase-2'));
// D4: legacy KV holding the old default hash is treated as "not set"
kv = new FakeKV(); kv.m.set('databank_admin_hash', await sha(OLD)); env = mk(kv);
r = await W.fetch(post('/api/databank-config', { cols: ['A'] }, { 'X-Admin-Token': OLD }), env, { waitUntil() {} });
t('D4 stored default hash: default word refused', r.status === 403 && !kv.m.has('databank_config'));
// H: security headers on assets, API and admin responses; existing headers untouched
kv = new FakeKV(); env = mk(kv);
for (const p of ['/', '/market', '/api/fuel-status-nonexistent', '/admin', '/robots.txt']) {
  r = await W.fetch(new Request('https://getoutreachnest.com' + p), env, { waitUntil() {} });
  t('H headers present on ' + p, r.headers.get('x-content-type-options') === 'nosniff' && r.headers.get('x-frame-options') === 'SAMEORIGIN' && /max-age/.test(r.headers.get('strict-transport-security') || '') && !!r.headers.get('referrer-policy') && !!r.headers.get('permissions-policy'));
}
r = await W.fetch(new Request('https://getoutreachnest.com/api/ogra-monitor-status'), env, { waitUntil() {} });
t('H JSON route keeps its own Cache-Control no-store and gets headers', /no-store/.test(r.headers.get('cache-control') || '') && r.headers.get('x-content-type-options') === 'nosniff');
t('H scheduled() still exported through the wrapper', typeof W.scheduled === 'function');
// A: files that must not be published
const ign = readFileSync(root + '.assetsignore', 'utf8').split('\n').map((x) => x.trim());
for (const f of ['.git', '.gitignore', 'make_verifier_record.mjs', '_worker.js', '_middleware.js', 'Code.gs', 'wrangler.toml', 'tests_price_ext', '.github']) t('A .assetsignore lists ' + f, ign.includes(f));
summary('security hardening');
