// /api/app-settings: allowlisted public feed for the Windows app. Proves sensitive fields can never be exposed.
import { t, summary, FakeKV } from './harness.mjs';
const W = (await import(process.env.PATCHED_WORKER)).default;
const store = new Map(); globalThis.caches = { default: { match: async (k) => { const r = store.get(k.url); return r ? r.clone() : undefined; }, put: async (k, r) => { store.set(k.url, r); } } };
const SECRET_HASH = 'deadbeef'.repeat(8), TOKEN = 'github_pat_TESTONLY_not_real_0123456789';
let calls = [], mode = 'ok', raw;
const good = () => ({
  admin_password_hash: SECRET_HASH, admin_password: 'hunter2', github_token: 'ghp_leak', api_key: 'sk-leak', recovery_code: 'R-123',
  annual_discount_label: 'SAVE 16%',
  plans: { trial7: { name: 'Free Trial', duration: '3 Days', price: 'FREE', days: 3, internal_note: 'secret-note', admin_password_hash: SECRET_HASH },
           monthly: { name: 'Monthly Plan', duration: '1 Month', price: '$15', days: '30' }, secretplan: { name: 'x', days: 5 } },
  payment: { account_title: 'Mariyam Riaz', bank_name: 'Allied Bank', iban: 'PK00TEST', jazzcash_number: '0300', whatsapp: '0300', email: 'queries@getoutreachnest.com', website: 'https://www.getoutreachnest.com', cvv: '123', password: 'p' },
});
raw = good();
globalThis.fetch = async (u, o) => { u = String(u); calls.push({ u, auth: o && o.headers && o.headers.Authorization });
  if (u !== 'https://api.github.com/repos/OutreachNest/outreachnest-settings/contents/admin_settings.json?ref=main') throw new Error('blocked ' + u);
  if (mode === '404') return new Response('Not Found', { status: 404 }); if (mode === '500') return new Response('x', { status: 500 });
  if (mode === 'html') return new Response('<!DOCTYPE html>login'); if (mode === 'big') return new Response('{"a":"' + 'x'.repeat(70000) + '"}');
  return new Response(JSON.stringify(raw)); };
const mk = (over) => ({ ASSETS: { fetch: async () => new Response('a') }, LICENSE_KV: new FakeKV(), SETTINGS_GITHUB_TOKEN: TOKEN, ...over });
const ctx = () => { const c = { p: [], waitUntil: (p) => c.p.push(p) }; return c; };
const get = async (env, c = ctx(), init) => { const r = await W.fetch(new Request('https://getoutreachnest.com/api/app-settings', init), env, c); await Promise.all(c.p); return r; };

// A: no token -> safe 503, upstream never contacted
let r = await get(mk({ SETTINGS_GITHUB_TOKEN: undefined })); let txt = await r.text();
t('A1 no token -> 503 settings_unavailable, no upstream call, nothing leaked', r.status === 503 && /settings_unavailable/.test(txt) && calls.length === 0);

// B: happy path with hostile content in the source file
store.clear(); calls = []; r = await get(mk()); txt = await r.text(); let j = JSON.parse(txt);
t('B1 200 JSON with schema 1', r.status === 200 && j.schema === 1);
t('B2 admin_password_hash / secrets / tokens / unknown keys absent (string + key level)', !/admin_password|hunter2|ghp_leak|sk-leak|R-123|secret-note|secretplan|cvv|"password"|deadbeef|github_pat|api_key|recovery/i.test(txt));
t('B3 only allowlisted top-level keys', Object.keys(j).every((k) => ['schema', 'plans', 'payment', 'annual_discount_label'].includes(k)));
t('B4 only allowlisted plan codes and plan fields', Object.keys(j.plans).join() === 'trial7,monthly' && Object.values(j.plans).every((p) => Object.keys(p).every((k) => ['name', 'duration', 'price', 'days'].includes(k))));
t('B5 string days coerced to a valid integer; values preserved', j.plans.monthly.days === 30 && j.plans.trial7.days === 3 && j.plans.trial7.price === 'FREE' && j.annual_discount_label === 'SAVE 16%');
t('B6 payment keeps only approved fields', Object.keys(j.payment).every((k) => ['account_title', 'bank_name', 'iban', 'account_no', 'branch_code', 'jazzcash_number', 'jazzcash_name', 'whatsapp', 'email', 'website'].includes(k)) && j.payment.iban === 'PK00TEST');
t('B7 token sent only as Bearer to the exact settings API URL and never echoed back', calls.length === 1 && calls[0].auth === 'Bearer ' + TOKEN && !txt.includes(TOKEN) && ![...r.headers.values()].some((v) => v.includes(TOKEN)));
t('B8 headers: JSON, nosniff, cacheable 300s, no CORS opening', /application\/json/.test(r.headers.get('Content-Type')) && r.headers.get('X-Content-Type-Options') === 'nosniff' && /max-age=300/.test(r.headers.get('Cache-Control')) && !r.headers.get('Access-Control-Allow-Origin'));

// C: caching
const n = calls.length; r = await get(mk()); t('C1 second request served from edge cache (no new upstream fetch)', r.status === 200 && calls.length === n);

// D: upstream failures -> safe 503, never cached, no detail leaked
for (const m of ['404', '500', 'html', 'big']) { store.clear(); mode = m; calls = []; r = await get(mk()); txt = await r.text();
  t('D ' + m + ' -> 503 settings_unavailable, no-store, not cached, no upstream detail', r.status === 503 && /settings_unavailable/.test(txt) && !/github|Not Found|login/i.test(txt) && r.headers.get('Cache-Control') === 'no-store' && store.size === 0); }
mode = 'ok';

// E: validation of bad values
store.clear(); raw = { plans: { monthly: { name: 'M', days: -5, price: 7, duration: 'x'.repeat(200) }, annual: { name: 'A', days: 99999 }, ['__proto__']: { name: 'p' }, constructor: { name: 'c' } },
  payment: { website: 'http://insecure.example', email: 'not-an-email', iban: { a: 1 }, whatsapp: 'ok-123', bank_name: ' ' }, annual_discount_label: 'y'.repeat(100) };
r = await get(mk()); j = await r.json();
t('E1 invalid days/price/duration dropped, valid kept', j.plans.monthly.name === 'M' && !('days' in j.plans.monthly) && !('price' in j.plans.monthly) && !('duration' in j.plans.monthly) && !('days' in j.plans.annual));
t('E2 http website, bad email, non-string, blank and over-long values dropped; valid kept', !('website' in j.payment) && !('email' in j.payment) && !('iban' in j.payment) && !('bank_name' in j.payment) && j.payment.whatsapp === 'ok-123' && !('annual_discount_label' in j));
t('E3 __proto__/constructor keys cannot appear or pollute', Object.keys(j.plans).join() === 'monthly,annual' && ({}).name === undefined);
store.clear(); raw = { admin_password_hash: SECRET_HASH, junk: 1 }; r = await get(mk()); txt = await r.text();
t('E4 file with only non-allowlisted keys -> 503, hash not echoed', r.status === 503 && !txt.includes(SECRET_HASH));
raw = [1, 2, 3]; store.clear(); r = await get(mk()); t('E5 non-object JSON -> 503', r.status === 503);

// F: method and rate limit
raw = good(); store.clear();
for (const m of ['POST', 'PUT', 'DELETE']) { r = await W.fetch(new Request('https://getoutreachnest.com/api/app-settings', { method: m, body: m === 'POST' ? '{}' : undefined }), mk(), ctx()); t('F1 ' + m + ' -> 405', r.status === 405 && r.headers.get('Allow') === 'GET'); }
const envRl = mk(); let last; for (let i = 0; i < 31; i++) last = await get(envRl, ctx(), { headers: { 'CF-Connecting-IP': '203.0.113.9' } });
t('F2 31st request from one IP in an hour -> 429 rate_limited', last.status === 429 && (await last.json()).error === 'rate_limited');
r = await get(envRl, ctx(), { headers: { 'CF-Connecting-IP': '203.0.113.10' } }); t('F3 another IP is unaffected', r.status === 200);
const envDown = mk(); envDown.LICENSE_KV = { get: async () => { throw new Error('kv down'); }, put: async () => { throw new Error('kv down'); } };
store.clear(); r = await get(envDown); t('F4 KV outage fails open on rate limit only (still allowlisted)', r.status === 200 && !(await r.text()).includes('admin_password'));

// G: fuzz — whatever the source contains, output keys stay inside the allowlist and no value equals a planted secret
store.clear(); const junkKeys = ['admin_password_hash', 'token', 'secret', 'password', 'pat', 'x']; let ok = true;
for (let i = 0; i < 50; i++) { const o = {}; for (const k of junkKeys) { o[k] = 'LEAK' + i + k; } o.plans = { trial7: { ...o, days: 7, name: 'n' }, monthly: { ...o } }; o.payment = { ...o, iban: 'I' }; raw = o; store.clear();
  const rr = await get(mk()); const tt = await rr.text(); if (/LEAK/.test(tt)) ok = false; }
t('G1 fuzz: planted secrets in every position never appear in output', ok);
summary('app-settings');
