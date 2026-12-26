import { FakeKV, t, summary } from './harness.mjs';
if (!process.env.BASE_WORKER || !process.env.PATCHED_WORKER) { console.error('Run via: sh tests_price_ext/run_all.sh (needs BASE_WORKER and PATCHED_WORKER)'); process.exit(2); }
const NEW = (await import(process.env.PATCHED_WORKER)).default, OLD = (await import(process.env.BASE_WORKER)).default;
const ORIGIN = 'https://getoutreachnest.com', SECRET = 'TEST_SESSION_SECRET_NOT_REAL';
async function cookie() { const exp = String(Date.now() + 3600e3);
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const s = [...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(exp)))].map(b => b.toString(16).padStart(2, '0')).join('');
  return 'on_admin_session=' + exp + '.' + s; }
const ctx = { waitUntil: p => { ctx.p.push(p); }, p: [] };
const mkEnv = (kv, extra) => ({ LICENSE_KV: kv, SESSION_SECRET: SECRET, ADMIN_PASS: 'x', APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs', ASSETS: { fetch: async () => new Response('asset') }, ...extra });
const req = (path, o = {}) => new Request(ORIGIN + path, { ...o, headers: { Referer: ORIGIN + '/market', Origin: ORIGIN, ...(o.headers || {}) } });
let sheetCalls = [], sheetReply = { ok: true, status: 'inserted' };
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, o) => { u = String(u);
  if (u.startsWith('https://script.test')) { sheetCalls.push(JSON.parse(o.body)); return new Response(JSON.stringify(sheetReply)); }
  throw new Error('network blocked in test: ' + u.split('?')[0]); };
const j = async r => ({ s: r.status, b: await r.json() });
// ── /api/brent
const kv = new FakeKV(); const env = mkEnv(kv);
let r = await j(await NEW.fetch(new Request(ORIGIN + '/api/brent'), env, ctx));
t('/api/brent without same-origin Referer -> 403', r.s === 403);
r = await j(await NEW.fetch(req('/api/brent'), env, ctx));
t('/api/brent empty store -> latest null, never a number', r.s === 200 && r.b.latest === null && r.b.unit === 'USD per barrel');
await kv.put('brent_history', JSON.stringify([{ date: '2026-12-11', price: 73.55, unit: 'USD/bbl', source: 'S', series: 'X', fetchedAt: '2026-12-14T00:00:00Z', sheetSynced: true }]));
r = await j(await NEW.fetch(req('/api/brent'), env, ctx));
t('/api/brent returns USD/bbl, market date, source, fetchedAt', r.b.latest.unit === 'USD/bbl' && r.b.latest.marketDate === '2026-12-11' && r.b.latest.source === 'S' && r.b.latest.fetchedAt);
t('/api/brent notice distinguishes from Pakistan fuel', /Not a Pakistan fuel price/.test(r.b.notice));
await kv.put('brent_public', JSON.stringify([{ date: '2026-12-10', price: 71, source: 'Sheet', fetchedAt: 'F' }]));
r = await j(await NEW.fetch(req('/api/brent'), env, ctx));
t('/api/brent serves the Sheet read-back snapshot, not unconfirmed KV history', r.b.latest.marketDate === '2026-12-10' && r.b.latest.price === 71 && r.b.history.length === 1);
await kv.delete('brent_public');
// ── /api/lpg-consumer-update (admin)
const body = { verified: true, pricePerKg: '250.5', effective: '2026-12-01', notified: '2026-11-30', reference: 'OGRA-C-1', composition: 'C3/C4', sourceUrl: 'https://www.ogra.org.pk/download/1' };
const post = async (b, ck) => j(await NEW.fetch(req('/api/lpg-consumer-update', { method: 'POST', body: JSON.stringify(b), headers: ck ? { Cookie: ck } : {} }), env, ctx));
r = await post(body); t('LPG update without admin session -> 401 and no write', r.s === 401 && sheetCalls.length === 0 && !kv.m.has('lpg_consumer_history'));
const ck = await cookie();
r = await post({ ...body, pricePerKg: '250500' }, ck); t('LPG Rs/MT value rejected (400), no write', r.s === 400 && sheetCalls.length === 0);
r = await post(body, ck); t('valid LPG consumer update inserted (Sheet then KV)', r.s === 200 && r.b.status === 'inserted' && sheetCalls.length === 1 && sheetCalls[0].action === 'lpg-consumer-upsert' && JSON.parse(kv.m.get('lpg_consumer_history')).length === 1);
sheetReply = { ok: true, status: 'unchanged' };
r = await post(body, ck); t('identical repeat -> unchanged, no duplicate in KV', r.s === 200 && r.b.status === 'unchanged' && JSON.parse(kv.m.get('lpg_consumer_history')).length === 1);
r = await post({ ...body, pricePerKg: '260' }, ck); t('different price same effective date -> 409, original kept', r.s === 409 && JSON.parse(kv.m.get('lpg_consumer_history'))[0].pricePerKg === 250.5);
sheetReply = { ok: false, error: 'busy' }; const before = kv.m.get('lpg_consumer_history');
r = await post({ ...body, effective: '2027-01-01', notified: '2026-12-30' }, ck); t('Sheet failure -> 502 and KV NOT updated', r.s === 502 && kv.m.get('lpg_consumer_history') === before);
sheetReply = { ok: true, status: 'inserted' };
r = await post({ ...body, effective: '2027-01-01', notified: '2026-12-30' }, ck); t('same price next month (consecutive unchanged value) accepted', r.s === 200 && r.b.status === 'inserted' && JSON.parse(kv.m.get('lpg_consumer_history')).length === 2);
r = await j(await NEW.fetch(req('/api/lpg-consumer'), env, ctx));
t('/api/lpg-consumer: consumer Rs/kg, separate from producer, newest first', r.b.unit === 'Rs./kg' && r.b.latest.effective === '2027-01-01' && /never mixed/.test(r.b.notice));
t('/api/lpg-consumer empty -> message, not a number', (await (async()=>{const e=mkEnv(new FakeKV());const x=await j(await NEW.fetch(req('/api/lpg-consumer'),e,ctx));return x.b.latest===null&&!!x.b.message;})()));
// ── cron: scheduled() runs fuel + Brent and a Brent failure cannot break it
ctx.p = []; const kv2 = new FakeKV(); const env2 = mkEnv(kv2);
await NEW.scheduled({}, env2, ctx); const settled = await Promise.allSettled(ctx.p);
t('scheduled(): all tasks settle (Brent source failure does not throw)', settled.every(s => s.status === 'fulfilled'));
t('scheduled(): Brent failure recorded in brent_status, nothing invented', !!JSON.parse(kv2.m.get('brent_status') || '{}').error && JSON.parse(kv2.m.get('brent_history') || '[]').length === 0);
// ── regression: existing fuel API identical between HEAD and new worker
async function snap(w, path) { const k = new FakeKV(); const fr = { petrol: 313, diesel: 328, ldo: 193.61, kerosene: 241.41, lpg: 211.96, lpgSource: 'ogra-producer', effective: '2026-12-12', source: 'autoones.com' };
  await k.put('fuel_rates', JSON.stringify(fr)); await k.put('fuel_history', JSON.stringify([{ date: '12 Dec 2026', effective: '2026-12-12', petrol: 313, diesel: 328, ldo: 193.61, kerosene: 241.41, lpg: 211.96, lpgSource: 'ogra-producer' }]));
  const e = mkEnv(k, { APPS_SCRIPT_URL: '' }); const res = await w.fetch(req(path), e, { waitUntil() {} }); const txt = await res.text();
  return res.status + ' ' + txt.replace(/"fetchedAt":"[^"]*"/g, '').replace(/"checkedAt":"[^"]*"/g, '').replace(/"savedAt":\d+/g, ''); }
globalThis.__dbg=(a,b)=>{try{const A=JSON.parse(a.slice(4)),B=JSON.parse(b.slice(4));for(const k of new Set([...Object.keys(A),...Object.keys(B)]))if(JSON.stringify(A[k])!==JSON.stringify(B[k]))console.log("DIFF",k,JSON.stringify(A[k]),"|",JSON.stringify(B[k]));}catch(e){console.log(a.slice(0,200),"\n",b.slice(0,200));}};
for (const p of ['/api/fuel', '/api/fuel-history']) { const a = await snap(OLD, p), b = await snap(NEW, p); if(a!==b)globalThis.__dbg(a,b); t('regression ' + p + ' identical to HEAD (status+body)', a === b && a.length > 20); }
const lg = await (async () => { const e = mkEnv(new FakeKV()); const a = await OLD.fetch(req('/robots.txt'), e, ctx), b = await NEW.fetch(req('/robots.txt'), e, ctx); return (await a.text()) === (await b.text()) && a.status === b.status; })();
t('regression: unrelated route (/robots.txt) identical', lg);
// ── origin validation on the new GET routes (malformed + lookalike Referer)
for (const path of ['/api/brent', '/api/lpg-consumer']) {
  const get = ref => NEW.fetch(new Request(ORIGIN + path, { headers: ref === undefined ? {} : { Referer: ref } }), env, ctx);
  t(path + ' valid Referer accepted', (await get(ORIGIN + '/market?x=1')).status === 200);
  for (const bad of [undefined, '', 'not a url', 'https://getoutreachnest.com.evil.com/x', 'https://getoutreachnest.com@evil.com/', 'http://getoutreachnest.com/', 'https://getoutreachnest.com:8443/', 'https://evil.com/?r=https://getoutreachnest.com/'])
    t(path + ' rejected 403 for Referer ' + JSON.stringify(bad), (await get(bad)).status === 403);
}
// ── shared requireFuelAdmin() Referer/Origin check, exercised through /api/lpg-consumer-update WITH a valid admin session
{
  const before = sheetCalls.length, histBefore = kv.m.get('lpg_consumer_history');
  const fresh = { ...body, effective: '2028-03-01', notified: '2028-02-28' };
  const send = (headers) => NEW.fetch(new Request(ORIGIN + '/api/lpg-consumer-update', { method: 'POST', body: JSON.stringify(fresh), headers: { Cookie: ck, ...headers } }), env, ctx);
  const lookalikes = ['https://getoutreachnest.com.evil.com/x', 'https://getoutreachnest.com@evil.com/', 'http://getoutreachnest.com/x', 'https://getoutreachnest.com:8443/x', 'https://evil.com/?r=https://getoutreachnest.com/', 'not a url', ''];
  for (const ref of lookalikes) t('admin cookie + lookalike Referer ' + JSON.stringify(ref) + ' -> 403, no write', (await send({ Referer: ref })).status === 403);
  t('admin cookie + missing Referer -> 403, no write', (await send({})).status === 403);
  t('admin cookie + valid Referer + lookalike Origin -> 403', (await send({ Referer: ORIGIN + '/admin', Origin: 'https://getoutreachnest.com.evil.com' })).status === 403);
  t('admin cookie + valid Referer + Origin "null" -> 403', (await send({ Referer: ORIGIN + '/admin', Origin: 'null' })).status === 403);
  t('none of the rejected requests reached the Sheet or KV', sheetCalls.length === before && kv.m.get('lpg_consumer_history') === histBefore);
  t('control: valid Referer + valid Origin + cookie still accepted', (await send({ Referer: ORIGIN + '/admin', Origin: ORIGIN })).status === 200);
}
globalThis.fetch = realFetch; summary('worker-integration');
