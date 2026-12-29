// KV write guards: page reads must not write unchanged data; PSX and Brent scheduling behaviour. No real network.
import fs from 'fs';
import { loadBlock, FakeKV, t, summary, fakeSheet } from './harness.mjs';
if (!process.env.PATCHED_WORKER) { console.error('Run via run_all.sh'); process.exit(2); }
const Worker = (await import(process.env.PATCHED_WORKER)).default, X = loadBlock();
const O = 'https://getoutreachnest.com';
let rows = [{ date: '26 Dec 2026', petrol: 300, diesel: 310, ldo: 190, kerosene: 240, lpg: 0 }, { date: '12 Dec 2026', petrol: 313, diesel: 328, ldo: 193.61, kerosene: 241.41, lpg: 211.96 }];
const real = globalThis.fetch;
globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, history: rows }), { status: 200 });
const env = { LICENSE_KV: new FakeKV(), APPS_SCRIPT_URL: 'https://script.test/x', SESSION_SECRET: 's', ADMIN_PASS: 'x', ASSETS: { fetch: async () => new Response('x') } };
const get = p => Worker.fetch(new Request(O + p, { headers: { Referer: O + '/market' } }), env, { waitUntil() {} });
const writes = () => env.LICENSE_KV.puts.filter(k => k === 'fuel_history').length;
const load = async () => { const a = await get('/api/fuel'), b = await get('/api/fuel-history'); return [await a.json(), await b.json()]; };
let [f, h] = await load();
t('first page load: responses served from the Sheet', f.source === 'sheet' && f.petrol === 300 && h.source === 'sheet' && h.count === 2);
await load(); const n = writes();
for (let i = 0; i < 30; i++) await load();
t('30 further page loads with unchanged fuel data write nothing', writes() === n && n <= 2);
t('cache keeps the processed rows (with effective dates)', JSON.parse(env.LICENSE_KV.m.get('fuel_history'))[0].effective === '2026-12-26');
rows = [{ date: '1 Jan 2027', petrol: 299, diesel: 309, ldo: 189, kerosene: 239, lpg: 0 }].concat(rows);
await load(); await load();
t('a price change is written to the cache', writes() > n && JSON.parse(env.LICENSE_KV.m.get('fuel_history'))[0].petrol === 299);
const m = writes(); await load(); await load();
t('and then is stable again', writes() === m);
globalThis.fetch = async () => { throw new Error('sheet down'); };
const down = await (await get('/api/fuel')).json();
t('Sheet unavailable: the cached price is still served', down.source === 'kv-cache' && down.petrol === 299);
globalThis.fetch = real;

// ── Brent: hourly cron with a few seconds of jitter must attempt on the 6th hour, not the 7th
{
  const sheet = fakeSheet(), T = Date.parse('2026-12-15T07:00:48.185Z');
  const e = { LICENSE_KV: new FakeKV(), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs' };
  const csv = 'observation_date,DCOILBRENTEU\n2026-12-10,73.40\n2026-12-11,73.55\n';
  const fetchFn = async (u, o) => String(u).startsWith('https://script.test') ? sheet(u, o) : { ok: true, status: 200, headers: { get: () => null }, text: async () => csv };
  const run = at => X.refreshBrent(e, { fetchFn, nowMs: at, sleepFn: async () => {} });
  await run(T);
  t('Brent: 5 hours after a success still throttled', (await run(T + 5 * 3600e3)).skipped === 'throttled');
  const before = e.LICENSE_KV.puts.length, r = await run(T + 6 * 3600e3 - 40000);
  t('Brent: the 6th hourly cron runs even when it fires 40 s early', !r.skipped && r.ok);
  t('Brent: unchanged observations rewrite only the status record', e.LICENSE_KV.puts.slice(before).join() === 'brent_status');
}
// ── Brent: missing key, unusable response, later recovery
{
  const sheet = fakeSheet(), T = Date.parse('2026-12-15T07:00:00Z');
  const e = { LICENSE_KV: new FakeKV(), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs' };
  let body = 'observation_date,DCOILBRENTEU\n2026-12-11,73.55\n';
  const fetchFn = async (u, o) => String(u).startsWith('https://script.test') ? sheet(u, o) : { ok: true, status: 200, headers: { get: () => null }, text: async () => body };
  const run = at => X.refreshBrent(e, { fetchFn, nowMs: at, sleepFn: async () => {} });
  await run(T);
  const st = () => JSON.parse(e.LICENSE_KV.m.get('brent_status')), pub = () => e.LICENSE_KV.m.get('brent_public');
  t('missing EIA key is stated plainly', st().attempts[0] === 'EIA: EIA_API_KEY not configured');
  const kept = pub(); body = '<html>error</html>';
  await run(T + 7 * 3600e3);
  t('unusable HTTP 200 responses keep the last valid observation', pub() === kept && !!st().error);
  const p = X.brentApiPayload(JSON.parse(kept), st(), T + 9 * 86400e3);
  t('old observation is served as stale, with no zero price', p.latest.price === 73.55 && p.latest.marketDate === '2026-12-11' && p.latest.stale === true);
  body = 'observation_date,DCOILBRENTEU\n2026-12-15,74.10\n';
  const rec = await run(T + 8 * 3600e3);
  t('the next hourly run after a failure recovers by itself', rec.ok && !st().error && JSON.parse(pub()).some(x => x.date === '2026-12-15'));
}
// ── PSX: closed market with unchanged data is not rewritten every 15 minutes
{
  const W = fs.readFileSync(process.env.PATCHED_WORKER, 'utf8');
  const a = W.indexOf('// ==== KV_WRITE_GUARD_PSX BEGIN'), b = W.indexOf('// ==== KV_WRITE_GUARD_PSX END');
  const G = new Function(W.slice(a, b) + 'return {psxStore,psxCheckedRecently};')();
  const kv = new FakeKV(), T = Date.parse('2026-12-16T16:00:00+05:00'), gap = 15 * 60e3;
  const base = { latest: { date: '2026-12-16', price: 1 }, history: [], status: { error: null }, pstate: { value: 'CLOSE', at: T } };
  const tick = async (at, patch) => { const before = await kv.get('k'); const s = Object.assign(JSON.parse(before || JSON.stringify(base)), patch); s.status = { error: null, lastAttempt: at }; await G.psxStore(kv, 'k', before, s, at, gap, 'CLOSED'); };
  for (let m2 = 0; m2 < 240; m2 += 15) await tick(T + m2 * 60e3, { pstate: { value: 'CLOSE', at: T + m2 * 60e3 } });
  t('PSX closed, 4 hours of checks on unchanged data -> 4 writes, not 16', kv.puts.length === 4);
  t('the in-between check is still remembered, so PSX is not refetched', await G.psxCheckedRecently(kv, 'k', T + 225 * 60e3 + 1000, gap));
  const c = kv.puts.length; await tick(T + 240 * 60e3 - 1000, { latest: { date: '2026-12-16', price: 2 } });
  t('changed data is written at once', kv.puts.length === c + 1);
  await tick(T + 250 * 60e3, { pstate: { value: 'OPEN', at: T + 250 * 60e3 } });
  t('a PSX state change is written at once', kv.puts.length === c + 2);
}
summary('kv-write-guard');
