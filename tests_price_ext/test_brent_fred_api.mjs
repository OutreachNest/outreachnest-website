// FRED official API: valid, missing, malformed and failed responses; backup retry; connectivity route. No real network.
import { loadBlock, FakeKV, t, summary, fakeSheet } from './harness.mjs';
if (!process.env.PATCHED_WORKER) { console.error('Run via run_all.sh'); process.exit(2); }
const X = loadBlock(), Worker = (await import(process.env.PATCHED_WORKER)).default;
const API = 'https://api.stlouisfed.org', CSV = 'https://fred.stlouisfed.org', MIRROR = 'https://raw.githubusercontent.com';
const NOW = Date.parse('2026-12-15T07:00:00Z');
const mirrorCsv = 'Date,Price\n2026-12-10,73.40\n2026-12-11,73.55\n';
const res = (status, body, type = 'application/json') => ({ ok: status < 300, status, headers: { get: k => k === 'content-type' ? type : null },
  json: async () => JSON.parse(body), text: async () => body });
const good = JSON.stringify({ observations: [{ date: '2026-12-14', value: '.' }, { date: '2026-12-11', value: '73.55' }, { date: '2027-01-30', value: '99' }, { date: '2026-12-10', value: 'abc' }] });
const sheet = fakeSheet();
const make = api => { const calls = []; const f = async (u, o) => { u = String(u); calls.push(u);
  if (u.startsWith('https://script.test')) return sheet(u, o);
  if (u.startsWith(API)) return api(); if (u.startsWith(CSV)) return res(520, '', 'text/html'); if (u.startsWith(MIRROR)) return res(200, mirrorCsv, 'text/plain');
  throw new Error('unexpected ' + u); }; f.calls = calls; return f; };
const env = () => (sheet.reset(), { LICENSE_KV: new FakeKV(), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs', FRED_API_KEY: 'k'.repeat(32) });
const run = (e, f, at = NOW) => X.refreshBrent(e, { fetchFn: f, nowMs: at, sleepFn: async () => {} });
const st = e => JSON.parse(e.LICENSE_KV.m.get('brent_status'));
const pub = e => JSON.parse(e.LICENSE_KV.m.get('brent_public'));
{
  const e = env(), r = await run(e, make(() => res(200, good)));
  t('valid: only the real, past-dated numeric observation is stored', r.ok && pub(e).length === 1 && pub(e)[0].date === '2026-12-11' && pub(e)[0].price === 73.55);
  t('valid: unit, source and backup flag are right', X.brentApiPayload(pub(e), st(e), NOW).latest.unit === 'USD/bbl' && /^FRED API/.test(st(e).source) && X.brentApiPayload(pub(e), st(e), NOW).status.backup === false);
}
for (const [name, api, expect] of [
  ['missing observations list', () => res(200, '{}'), 'unexpected FRED API response shape'],
  ['only "." values', () => res(200, JSON.stringify({ observations: [{ date: '2026-12-11', value: '.' }] })), 'no valid observations'],
  ['malformed JSON', () => res(200, '{"observ'), 'FRED API'],
  ['rejected key', () => res(400, JSON.stringify({ error_code: 400, error_message: 'Bad Request. The value for variable api_key is not registered.' })), 'HTTP 400 API-key-rejected'],
  ['bad parameter', () => res(400, JSON.stringify({ error_code: 400, error_message: 'Bad Request. The series does not exist.' })), 'HTTP 400 request-rejected'],
  ['server error', () => res(500, '', 'text/html'), 'HTTP 500 HTML-response'],
  ['rate limit', () => res(429, ''), 'HTTP 429']]) {
  const e = env(), f = make(api), r = await run(e, f);
  t('failed (' + name + '): falls through to the mirror and records why', r.ok && /mirror/i.test(st(e).source) && st(e).attempts.join(' ').includes(expect) && !JSON.stringify(st(e)).includes('kkkk'));
}
{
  const e = env(); await run(e, make(() => res(500, '')));
  const early = await run(e, make(() => res(200, good)), NOW + 30 * 60e3);
  const next = await run(e, make(() => res(200, good)), NOW + 3600e3 - 40000);
  t('on backup: no retry within 30 minutes, retry on the next hourly cron', early.skipped === 'throttled' && next.ok && /^FRED API/.test(st(e).source));
  t('after recovery: back to the 6 hour interval', (await run(e, make(() => res(200, good)), NOW + 2 * 3600e3)).skipped === 'throttled');
}
{
  const e = { ...env(), EIA_API_KEY: 'A'.repeat(40) }, real = globalThis.fetch, seen = [];
  globalThis.fetch = async u => { seen.push(String(u)); return String(u).startsWith(API) ? (String(u).includes('kkkk') ? new Response(good, { headers: { 'content-type': 'application/json' } }) : new Response('{"error_code":400,"error_message":"api_key is not set"}', { status: 400, headers: { 'content-type': 'application/json' } })) : new Response('<html>', { status: 403, headers: { 'content-type': 'text/html' } }); };
  const get = h => Worker.fetch(new Request('https://getoutreachnest.com/api/brent-reach', { headers: h }), e, { waitUntil() {} });
  t('connectivity route needs a same-origin Referer', (await get({})).status === 403 && seen.length === 0);
  const r = await get({ Referer: 'https://getoutreachnest.com/market' }), body = await r.text(), j = JSON.parse(body);
  t('connectivity route separates reachability, key and block', j.sources.fredApiNoKey.error === 'API-key-rejected' && j.sources.eiaApiNoKey.type === 'html' && j.sources.fredApiConfiguredKey.newest.date === '2026-12-11');
  t('connectivity route never returns a key or a page body', !body.includes('kkkk') && !body.includes('AAAA') && !body.includes('<html') && j.eiaKeyLooksValid === true);
  const n = seen.length; await get({ Referer: 'https://getoutreachnest.com/market' });
  t('a second call within 5 minutes reaches no provider', seen.length === n);
  globalThis.fetch = real;
}
summary('brent-fred-api');
