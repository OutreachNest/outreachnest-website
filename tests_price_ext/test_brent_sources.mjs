// Brent: FRED official API source, EIA refusal diagnostics and the backup-source flag. No real network.
import { loadBlock, FakeKV, t, summary, fakeSheet } from './harness.mjs';
const X = loadBlock();
const NOW = Date.parse('2026-12-15T10:00:00Z');
const FRED = 'https://fred.stlouisfed.org';
const MIRROR = 'https://raw.githubusercontent.com';
const csvOk = 'observation_date,DCOILBRENTEU\n2026-12-08,74.10\n2026-12-09,.\n2026-12-10,73.55\n2026-12-11,73.55\n';
const eiaOk = { response: { data: [{ period: '2026-12-11', series: 'RBRTE', value: '73.55' }] } };
const ok = (body, json, headers) => ({ ok: true, status: 200, headers: { get: k => (headers || {})[k] ?? null }, json: async () => json ?? JSON.parse(body), text: async () => body });
const http = (status, headers) => ({ ok: false, status, headers: { get: k => (headers || {})[k] ?? null } });
const timeoutErr = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
// scripted network: each URL prefix has a queue of responders; the last one repeats
function net(script) {
  const calls = [], idx = {};
  const f = async (u, o) => {
    u = String(u); calls.push({ u, o });
    for (const [prefix, list] of Object.entries(script)) if (u.startsWith(prefix)) {
      const i = Math.min(idx[prefix] = (idx[prefix] ?? -1) + 1, list.length - 1);
      const r = list[i]; if (r instanceof Error) throw r; return typeof r === 'function' ? r(u, o) : r;
    }
    throw new Error('unexpected url ' + u);
  };
  f.calls = calls; f.count = p => calls.filter(c => c.u.startsWith(p)).length; return f;
}
const sleeps = []; const sleepFn = async ms => { sleeps.push(ms); };
const sheetOK = fakeSheet();
// eslint-disable-next-line
const upserts = f => f.calls.filter(c => c.u.startsWith('https://script.test') && c.o.body.includes('brent-upsert'));
const mkEnv = (extra) => (sheetOK.reset(), { LICENSE_KV: new FakeKV(), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs', ...extra });
const status = env => JSON.parse(env.LICENSE_KV.m.get('brent_status') || '{}');
const hist = env => JSON.parse(env.LICENSE_KV.m.get('brent_history') || '[]');
const run = (env, f, extra) => X.refreshBrent(env, { fetchFn: f, nowMs: NOW, sleepFn, ...extra });

const API = 'https://api.stlouisfed.org';
const EIA = 'https://api.eia.gov';
const apiOk = { observations: [{ date: '2026-12-11', value: '73.55' }, { date: '2026-12-10', value: '73.40' }, { date: '2026-12-09', value: '.' }] };
const mirrorCsv = 'Date,Price\n2026-12-10,73.40\n2026-12-11,73.55\n';
{
  const env = mkEnv(), f = net({ [FRED]: [ok(csvOk)], 'https://script.test': [sheetOK] });
  await run(env, f);
  t('without FRED_API_KEY the official API is never called', f.count(API) === 0);
}
{
  const env = mkEnv({ FRED_API_KEY: ' testkey123\n' }), f = net({ [API]: [ok(null, apiOk)], 'https://script.test': [sheetOK] });
  const r = await run(env, f), url = new URL(f.calls[0].u);
  t('with FRED_API_KEY: official API used, "." day skipped, website CSV not called', r.ok && hist(env).length === 2 && f.count(FRED) === 0);
  t('FRED API request: series, trimmed key, newest first', url.searchParams.get('series_id') === 'DCOILBRENTEU' && url.searchParams.get('api_key') === 'testkey123' && url.searchParams.get('sort_order') === 'desc');
  t('FRED API source is labelled and the key is never stored', /^FRED API/.test(status(env).source) && ![...env.LICENSE_KV.m.values()].join().includes('testkey123'));
  t('not flagged as backup', X.brentApiPayload(hist(env), status(env), NOW).status.backup === false);
}
{
  const refused = { ok: false, status: 403, headers: { get: k => k === 'content-type' ? 'text/html; charset=utf-8' : null }, json: async () => { throw new Error('html'); } };
  const env = mkEnv({ EIA_API_KEY: 'secretkey' }), f = net({ [EIA]: [refused], [FRED]: [http(520)], [MIRROR]: [ok(mirrorCsv)], 'https://script.test': [sheetOK] });
  const r = await run(env, f);
  t('EIA HTML refusal is recorded as such, without body or key', r.ok && status(env).attempts[0] === 'EIA: HTTP 403 HTML-response (attempt 1)' && !JSON.stringify(status(env)).includes('secretkey'));
  const p = X.brentApiPayload(hist(env), status(env), NOW);
  t('mirror refresh is flagged as backup in the public payload, without diagnostics', p.status.backup === true && !/attempts|HTTP/.test(JSON.stringify(p.status)));
}
summary('brent-sources');
