// Brent / FRED reliability tests. No real network, no real timers: fetch and sleep are injected.
// Run via: sh tests_price_ext/run_all.sh  (needs BASE_WORKER = production main, PATCHED_WORKER = this branch)
import fs from 'fs';
import { loadBlock, FakeKV, t, summary, stripFuelFix, fakeSheet } from './harness.mjs';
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
const upserts = f => f.calls.filter(c => c.u.startsWith('https://script.test') && c.o.body.includes('brent-upsert'));
const mkEnv = (extra) => (sheetOK.reset(), { LICENSE_KV: new FakeKV(), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs', ...extra });
const status = env => JSON.parse(env.LICENSE_KV.m.get('brent_status') || '{}');
const hist = env => JSON.parse(env.LICENSE_KV.m.get('brent_history') || '[]');
const run = (env, f, extra) => X.refreshBrent(env, { fetchFn: f, nowMs: NOW, sleepFn, ...extra });

// ── 1. successful FRED response + exact request shape (before/after behaviour)
{
  const env = mkEnv(), f = net({ [FRED]: [ok(csvOk)], 'https://script.test': [sheetOK] });
  const r = await run(env, f);
  const call = f.calls.find(c => c.u.startsWith(FRED)), url = new URL(call.u);
  t('FRED success: ok, 3 valid rows stored, "." holiday not stored', r.ok && hist(env).length === 3 && !hist(env).find(h => h.date === '2026-12-09'));
  t('FRED success: single HTTP request, no retry', f.count(FRED) === 1);
  t('FRED request: series id DCOILBRENTEU', url.searchParams.get('id') === 'DCOILBRENTEU' && url.origin + url.pathname === FRED + '/graph/fredgraph.csv');
  const cosd = url.searchParams.get('cosd'), days = (NOW - Date.parse(cosd + 'T00:00:00Z')) / 86400000;
  t('FRED request: bounded range cosd= (about 60 days, not the whole history since 1987)', /^\d{4}-\d{2}-\d{2}$/.test(cosd) && days >= 59 && days <= 61);
  t('FRED request: explicit User-Agent and Accept headers sent', /^OutreachNest/.test(call.o.headers['User-Agent']) && /text\/csv/.test(call.o.headers.Accept));
  t('FRED request: per-attempt timeout signal attached', !!call.o.signal);
  t('FRED success: status error null, lastSuccess set, failure counter reset', status(env).error === null && status(env).lastSuccess === NOW && status(env).failures === 0);
}
// ── 2. HTTP 520 (the observed production failure)
{
  const env = mkEnv(), f = net({ [FRED]: [http(520)] });
  const r = await run(env, f);
  t('HTTP 520: refresh fails cleanly (ok=false), no throw', r.ok === false);
  t('HTTP 520: treated as transient -> exactly ONE retry (2 requests total)', f.count(FRED) === 2);
  t('HTTP 520: diagnostics (status per attempt) kept in protected KV status', /HTTP 520 \(attempt 1\)/.test(JSON.stringify(status(env).attempts)) && /HTTP 520 \(attempt 2\)/.test(JSON.stringify(status(env).attempts)));
  t('HTTP 520: no history invented', hist(env).length === 0 && !status(env).lastSuccess);
}
// ── 3. HTTP 429 and 5xx
for (const code of [500, 502, 503, 504, 522, 524]) {
  const env = mkEnv(), f = net({ [FRED]: [http(code)] }); await run(env, f);
  t('HTTP ' + code + ': retried once then failed', f.count(FRED) === 2 && !status(env).lastSuccess);
}
{
  sleeps.length = 0; const env = mkEnv(), f = net({ [FRED]: [http(429, { 'Retry-After': '2' }), ok(csvOk)] });
  const r = await run(env, f);
  t('HTTP 429 + Retry-After 2s: waited 2000ms then succeeded', r.ok && sleeps.length === 1 && sleeps[0] === 2000 && f.count(FRED) === 2);
  sleeps.length = 0; const env2 = mkEnv(), f2 = net({ [FRED]: [http(429, { 'Retry-After': '600' })], [MIRROR]: [http(404)] });
  await run(env2, f2);
  t('HTTP 429 + long Retry-After: NOT waited for, no second request (next cron retries)', f2.count(FRED) === 1 && sleeps.length === 0);
  const env3 = mkEnv(), f3 = net({ [FRED]: [http(429)] }); sleeps.length = 0; await run(env3, f3);
  t('HTTP 429 without Retry-After: one retry after the default delay', f3.count(FRED) === 2 && sleeps[0] === 1500);
}
for (const code of [400, 401, 403, 404]) {
  const env = mkEnv(), f = net({ [FRED]: [http(code)] }); await run(env, f);
  t('HTTP ' + code + ': permanent error, NOT retried', f.count(FRED) === 1);
}
// ── 4. timeout and network error
{
  const env = mkEnv(), f = net({ [FRED]: [timeoutErr(), ok(csvOk)] });
  const r = await run(env, f);
  t('timeout then success: retried and succeeded', r.ok && f.count(FRED) === 2 && hist(env).length === 3);
  const env2 = mkEnv(), f2 = net({ [FRED]: [timeoutErr()] }); const r2 = await run(env2, f2);
  t('timeout twice: fails after exactly 2 requests; recorded as timeout', !r2.ok && f2.count(FRED) === 2 && /timeout/.test(JSON.stringify(status(env2).attempts)));
  const env3 = mkEnv(), f3 = net({ [FRED]: [new Error('connection reset'), ok(csvOk)] });
  t('network error then success: retried', (await run(env3, f3)).ok && f3.count(FRED) === 2);
  const env4 = mkEnv(), f4 = net({ [FRED]: [{ ok: true, status: 200, headers: { get: () => null }, text: async () => { throw new Error('stream cut'); } }, ok(csvOk)] });
  t('body read failure (truncated stream) is transient: retried', (await run(env4, f4)).ok && f4.count(FRED) === 2);
}
// ── 5. malformed CSV
{
  for (const [label, body] of [['HTML error page with HTTP 200', '<html>Service unavailable</html>'], ['empty body', ''], ['header only', 'observation_date,DCOILBRENTEU\n'], ['all placeholders/garbage', 'observation_date,DCOILBRENTEU\n2026-12-10,.\n2026-12-11,abc\n']]) {
    const env = mkEnv(), f = net({ [FRED]: [ok(body)] }); const r = await run(env, f);
    t('malformed CSV (' + label + '): fails, NOT retried, nothing stored', !r.ok && f.count(FRED) === 1 && hist(env).length === 0);
  }
}
// ── 6. retry success after initial failure
{
  const env = mkEnv(), f = net({ [FRED]: [http(520), ok(csvOk)], 'https://script.test': [sheetOK] });
  const r = await run(env, f);
  t('520 then 200: refresh succeeds on the retry', r.ok && f.count(FRED) === 2 && hist(env).length === 3);
  t('520 then 200: error cleared, lastSuccess set', status(env).error === null && status(env).lastSuccess === NOW);
}
// ── 7. both sources failing (EIA configured) and request volume
{
  const env = mkEnv({ EIA_API_KEY: 'SECRETKEY123' }), f = net({ 'https://api.eia.gov': [http(503)], [FRED]: [http(520)] });
  const r = await run(env, f);
  t('EIA + FRED both fail: ok=false, error recorded', !r.ok && status(env).error === 'all Brent sources failed');
  t('all fail: bounded outbound requests (max 2 per source = 6)', f.count('https://api.eia.gov') === 2 && f.count(FRED) === 2 && f.count(MIRROR) === 2 && f.calls.filter(c => !c.u.startsWith('https://script.test')).length === 6);
  t('both fail: per-source diagnostics kept, API key never stored', /EIA: HTTP 503/.test(JSON.stringify(status(env).attempts)) && /FRED: HTTP 520/.test(JSON.stringify(status(env).attempts)) && !JSON.stringify([...env.LICENSE_KV.m.values()]).includes('SECRETKEY123'));
  const env2 = mkEnv({ EIA_API_KEY: 'SECRETKEY123' }), f2 = net({ 'https://api.eia.gov': [new Error('boom https://api.eia.gov/?api_key=SECRETKEY123')], [FRED]: [ok(csvOk)] });
  const r2 = await run(env2, f2);
  t('EIA stays primary; FRED fallback used when EIA keeps failing; key redacted', r2.ok && /FRED/.test(hist(env2)[0].source) && !JSON.stringify([...env2.LICENSE_KV.m.values()]).includes('SECRETKEY123'));
  const env3 = mkEnv({ EIA_API_KEY: 'k' }), f3 = net({ 'https://api.eia.gov': [ok('', eiaOk)], [FRED]: [http(520)], 'https://script.test': [sheetOK] });
  const r3 = await run(env3, f3);
  t('EIA success: FRED is never requested (primary/fallback order preserved)', r3.ok && f3.count(FRED) === 0 && /EIA/.test(hist(env3)[0].source));
  const env4 = mkEnv(), f4 = net({ [FRED]: [http(520)] }); await run(env4, f4);
  t('no EIA key: failure run makes at most 4 outbound requests', f4.calls.filter(c => !c.u.startsWith('https://script.test')).length === 4 && f4.count(FRED) === 2 && f4.count(MIRROR) === 2 && /EIA_API_KEY not configured/.test(JSON.stringify(status(env4).attempts)));
}
// ── 8. existing history preserved on failure; Apps Script only when valid new data exists
{
  const env = mkEnv(); const old = [{ date: '2026-12-10', price: 73.55, unit: 'USD/bbl', source: 'S', series: 'X', fetchedAt: 'F', sheetSynced: true }];
  await env.LICENSE_KV.put('brent_history', JSON.stringify(old)); await env.LICENSE_KV.put('brent_status', JSON.stringify({ lastSuccess: 111, lastAttempt: 0 }));
  const f = net({ [FRED]: [http(520)], 'https://script.test': [sheetOK] });
  const r = await run(env, f);
  t('failure: existing valid history preserved exactly', !r.ok && JSON.stringify(hist(env)) === JSON.stringify(old));
  t('failure: lastSuccess untouched (111), error recorded, failure counter incremented', status(env).lastSuccess === 111 && status(env).error && status(env).failures === 1);
  t('failure with nothing pending: Apps Script is NOT called', upserts(f).length === 0);
  const a = X.brentApiPayload(hist(env), status(env), NOW);
  t('failure: public API still serves the preserved price', a.latest && a.latest.price === 73.55);
}
{
  const env = mkEnv(), f = net({ [FRED]: [ok(csvOk)], 'https://script.test': [sheetOK] });
  await run(env, f);
  t('valid new data: exactly one brent-upsert with the 3 new rows', upserts(f).length === 1 && JSON.parse(upserts(f)[0].o.body).rows.length === 3 && hist(env).every(h => h.sheetSynced));
  const f2 = net({ [FRED]: [ok(csvOk)], 'https://script.test': [sheetOK] });
  await X.refreshBrent(env, { fetchFn: f2, nowMs: NOW + 7 * 3600e3, sleepFn });
  t('same data fetched again: no new rows, Apps Script NOT called', upserts(f2).length === 0 && hist(env).length === 3);
  const f3 = net({ [FRED]: [ok(csvOk + '2026-12-14,75.00\n')], 'https://script.test': [sheetOK] });
  await X.refreshBrent(env, { fetchFn: f3, nowMs: NOW + 14 * 3600e3, sleepFn });
  const sent = JSON.parse(upserts(f3)[0].o.body).rows;
  t('one genuinely new day: only that row is sent to Apps Script', sent.length === 1 && sent[0].date === '2026-12-14');
}
// ── 9. retry interval: hourly after failure, 6h after success
{
  const env = mkEnv(), f = net({ [FRED]: [http(520)] });
  await run(env, f); const c = f.calls.length;
  const r1 = await X.refreshBrent(env, { fetchFn: f, nowMs: NOW + 30 * 60e3, sleepFn });
  t('after failure: 30 min later is throttled (no request)', r1.skipped === 'throttled' && f.calls.length === c);
  const r2 = await X.refreshBrent(env, { fetchFn: f, nowMs: NOW + 59 * 60e3 + 13e3, sleepFn });   // next hourly cron incl. ~47s start offset seen in production
  t('after failure: next hourly cron (59m13s later) DOES retry (was blocked for 6h before)', !r2.skipped && f.calls.length > c);
  const envOk = mkEnv(), fo = net({ [FRED]: [ok(csvOk)], 'https://script.test': [sheetOK] }); await run(envOk, fo); const co = fo.calls.length;
  const r3 = await X.refreshBrent(envOk, { fetchFn: fo, nowMs: NOW + 3600e3, sleepFn });
  t('after success: 1h later still throttled (6h healthy interval unchanged)', r3.skipped === 'throttled' && fo.calls.length === co);
  const r4 = await X.refreshBrent(envOk, { fetchFn: fo, nowMs: NOW + 6 * 3600e3 + 1000, sleepFn });
  t('after success: >6h later refreshes', !r4.skipped);
  const envF = mkEnv(), ff = net({ [FRED]: [http(520), http(520), ok(csvOk)], 'https://script.test': [sheetOK] });
  await run(envF, ff); const r5 = await X.refreshBrent(envF, { fetchFn: ff, nowMs: NOW + 3600e3, sleepFn });
  t('recovery on the next hourly run: data stored, error cleared', r5.ok && hist(envF).length === 3 && status(envF).error === null);
}
// ── mirror fallback (production case: EIA 403 + FRED 520)
{
  const head = 'Date,Price\n' + '1987-05-20,18.63\n'.repeat(400);
  const mirrorCsv = head + '2026-12-10,73.55\n2026-12-11,73.90\n2026-12-14,75.10\n';
  const prod = () => ({ 'https://api.eia.gov': [{ ok: false, status: 403, headers: { get: () => null }, json: async () => ({ error: { code: 'API_KEY_INVALID', message: 'secret text' } }) }], [FRED]: [http(520)], 'https://script.test': [sheetOK] });
  const env = mkEnv({ EIA_API_KEY: ' KEY123\n' }), f = net({ ...prod(), [MIRROR]: [ok(mirrorCsv)] });
  const r = await run(env, f);
  t('mirror: EIA 403 + FRED 520 -> mirror refresh succeeds, error cleared', r.ok && status(env).error === null && status(env).lastSuccess === NOW);
  t('mirror: source is labelled as the mirror, series RBRTE, newest first', /DataHub/.test(hist(env)[0].source) && hist(env)[0].series === 'RBRTE' && hist(env)[0].date === '2026-12-14' && hist(env)[0].price === 75.10);
  t('mirror: only the newest 30 rows at most are stored', hist(env).length <= 30);
  t('mirror: EIA error code recorded, error message text is not', /EIA: HTTP 403 API_KEY_INVALID/.test(JSON.stringify(status(env).attempts)) && !/secret text/.test(JSON.stringify(status(env))));
  t('mirror: EIA key is trimmed before use', new URL(f.calls.find(c => c.u.startsWith('https://api.eia.gov')).u).searchParams.get('api_key') === 'KEY123');
  const env2 = mkEnv(); await env2.LICENSE_KV.put('brent_history', JSON.stringify([{ date: '2026-12-10', price: 70.00, unit: 'USD/bbl', source: 'S', series: 'X', fetchedAt: 'F', sheetSynced: true }]));
  await run(env2, net({ ...prod(), [MIRROR]: [ok(mirrorCsv)] }));
  t('mirror: a stored price is never overwritten (conflict recorded)', hist(env2).find(h => h.date === '2026-12-10').price === 70 && status(env2).conflicts.length === 1);
  const env3 = mkEnv(); await run(env3, net({ ...prod(), [MIRROR]: [ok('Date,Price\n2026-11-02,70.00\n')] }));
  t('mirror: out-of-date mirror is a failure, nothing stored', status(env3).error === 'all Brent sources failed' && hist(env3).length === 0 && !status(env3).lastSuccess && /out of date/.test(JSON.stringify(status(env3).attempts)));
  const env4 = mkEnv(); await run(env4, net({ ...prod(), [MIRROR]: [ok('<html>rate limited</html>')] }));
  t('mirror: unexpected body is a failure', !status(env4).lastSuccess && hist(env4).length === 0);
  const env5 = mkEnv(), f5 = net({ [FRED]: [ok(csvOk)], 'https://script.test': [sheetOK] }); await run(env5, f5);
  t('mirror: not requested while FRED works', f5.count(MIRROR) === 0);
}
// ── 10. public API does not expose internal errors / infrastructure
{
  const env = mkEnv({ EIA_API_KEY: 'SECRETKEY123' }), f = net({ 'https://api.eia.gov': [http(503)], [FRED]: [http(520)], 'https://script.test': [(u, o) => ok('', { ok: false, error: 'Exception: Spreadsheet 1AbC internal detail' })] });
  await run(env, f);
  const st = status(env); st.sheetError = 'Apps Script error: Exception: Spreadsheet 1AbC internal detail';
  const pub = JSON.stringify(X.brentApiPayload([], st, NOW));
  t('public payload: no HTTP codes, hosts, source names, key names or Apps Script text', !/520|503|HTTP|fred|eia|EIA_API|Spreadsheet|1AbC|script|api_key/i.test(pub.replace(/International crude price[^"]*/, '')) && !/"attempts"/.test(pub));
  t('public payload: still flags that the source/sync is not healthy (generic)', /source temporarily unavailable/.test(pub) && /archive sync pending/.test(pub));
  t('protected KV status keeps the full diagnostics', /HTTP 520/.test(JSON.stringify(status(env).attempts)));
  const healthy = JSON.stringify(X.brentApiPayload([], { lastSuccess: 1, lastAttempt: 2 }, NOW));
  t('healthy status shows null errors', /"sourceError":null/.test(healthy) && /"sheetError":null/.test(healthy));
}
// ── EIA-only User-Agent (1 Jan 2027). Mocked network and a dummy key only.
{
  const EIA_UA = 'OutreachNest-Market/1.0 (+https://getoutreachnest.com)';
  const SHARED_UA = 'OutreachNest-Market/1.0 (getoutreachnest.com)';
  const KEY = 'DUMMYEIAKEY000000000000000000000000000';
  const EIA = 'https://api.eia.gov', FAPI = 'https://api.stlouisfed.org';
  const CSV_ACCEPT = 'text/csv, text/plain;q=0.9, */*;q=0.5';
  const mirror = 'Date,Price\n' + '1987-05-20,18.63\n'.repeat(400) + '2026-12-11,73.90\n2026-12-14,75.10\n';
  const heads = (f, p) => f.calls.filter(c => c.u.startsWith(p)).map(c => c.o.headers);
  const every = (list, ua, accept) => list.length > 0 && list.every(h => h['User-Agent'] === ua && h.Accept === accept && Object.keys(h).length === 2);
  const logged = [], saved = {};
  for (const m of ['log', 'info', 'warn', 'error', 'debug']) { saved[m] = console[m]; console[m] = (...a) => logged.push(a.map(String).join(' ')); }
  let env, f, r, envOk, fOk;
  try {
    envOk = mkEnv({ EIA_API_KEY: KEY }); fOk = net({ [EIA]: [ok('', eiaOk)], 'https://script.test': [sheetOK] });
    await run(envOk, fOk);
    // Every source fails, so each one is requested. The EIA error text carries the request address with the key.
    env = mkEnv({ EIA_API_KEY: KEY, FRED_API_KEY: 'DUMMYFREDKEY' }); sleeps.length = 0;
    f = net({ [EIA]: [http(503), new Error('boom ' + EIA + '/v2/?api_key=' + KEY)], [FAPI]: [http(503)], [FRED]: [http(520)], [MIRROR]: [http(503)] });
    r = await run(env, f);
  } finally { Object.assign(console, saved); }
  const failSleeps = sleeps.slice();
  t('EIA UA: a successful direct EIA request sends the new value and the same Accept header', every(heads(fOk, EIA), EIA_UA, 'application/json') && fOk.calls[0].u.startsWith(EIA));
  t('EIA UA: EIA stays primary (success means no other source is requested)', fOk.calls.every(c => c.u.startsWith(EIA) || c.u.startsWith('https://script.test')) && /EIA/.test(hist(envOk)[0].source));
  t('EIA UA: the retried EIA request sends the new value too', heads(f, EIA).length === 2 && every(heads(f, EIA), EIA_UA, 'application/json'));
  t('EIA UA: FRED API keeps the shared value and Accept header', every(heads(f, FAPI), SHARED_UA, 'application/json'));
  t('EIA UA: FRED CSV keeps the shared value and Accept header', every(heads(f, FRED), SHARED_UA, CSV_ACCEPT));
  t('EIA UA: DataHub mirror keeps the shared value and Accept header', every(heads(f, MIRROR), SHARED_UA, CSV_ACCEPT));
  const order = f.calls.map(c => [EIA, FAPI, FRED, MIRROR].findIndex(p => c.u.startsWith(p))).filter(i => i >= 0).join('');   // Sheet calls are not a data source
  t('EIA UA: fallback order and two attempts per source unchanged', !r.ok && order === '00112233');
  t('EIA UA: retry delay and per-attempt timeout unchanged', failSleeps.length === 4 && new Set(failSleeps).size === 1 && f.calls.every(c => !!c.o.signal));
  const stored = JSON.stringify([...env.LICENSE_KV.m.entries(), ...envOk.LICENSE_KV.m.entries()]);
  const sheetBodies = fOk.calls.filter(c => c.u.startsWith('https://script.test')).map(c => c.o.body).join('');
  const payload = JSON.stringify([X.brentApiPayload(hist(env), status(env), NOW), X.brentApiPayload(hist(envOk), status(envOk), NOW)]);
  t('EIA UA: dummy key absent from logs, KV, status, Sheet requests and public payload', ![logged.join('\n'), stored, sheetBodies, payload, JSON.stringify(r)].some(x => x.includes(KEY)));
  const src = fs.readFileSync(process.env.PATCHED_WORKER, 'utf8');
  t('EIA UA: new constant is declared once and used once; shared constant unchanged', src.split('BRENT_EIA_UA').length === 3 && src.includes("const BRENT_FETCH_UA = '" + SHARED_UA + "';") && src.includes("const BRENT_EIA_UA = '" + EIA_UA + "';"));
}
// ── 11. no regression: everything outside the PRICE_EXT block is byte-identical to production main
{
  const base = fs.readFileSync(process.env.BASE_WORKER, 'utf8'), cur = fs.readFileSync(process.env.PATCHED_WORKER, 'utf8');
  const cut = s => { const a = s.indexOf('// ==== PRICE_EXT BEGIN'), b = s.indexOf('// ==== PRICE_EXT END ===='); return [s.slice(0, a), s.slice(b)]; };
  // Deliberate, reviewed additions outside PRICE_EXT (energy dashboard): the SOLAR_IRR block, its cron hook, its GET route and the LPG-unavailable explanation.
  const stripSolar = s => {
    const a = s.indexOf('// ==== SOLAR_IRR BEGIN'), b = s.indexOf('// ==== SOLAR_IRR END ====');
    let r = a >= 0 ? s.slice(0, a).replace(/\n+$/, '\n') + s.slice(b + '// ==== SOLAR_IRR END ====\n'.length) : s;
    r = r.replace(/    \/\/ Observed solar irradiation[^\n]*\n    ctx\.waitUntil\(refreshSolarIrr[^\n]*\n/, '');
    r = r.replace(/    \/\/ ── SOLAR_IRR route[\s\S]*?\n    }\n(?=    if \(url\.pathname === "\/api\/lpg-consumer-update")/, '');
    r = r.replace(/message: hist\[0\] \? null : '[^']*' \}\);/, "message: hist[0] ? null : 'No verified OGRA consumer-price notification has been recorded yet.' });");
    // PSX session persistence block, its cron hook and its GET route (reviewed additions; the legacy /api/psx route itself is untouched)
    // KSE-30 session block (own KV key; reuses PSX helpers read-only), its cron hook; its GET route is consumed by the PSX route strip below
    r = r.replace(/\n\/\/ ==== KSE30_SESSION BEGIN[\s\S]*?\/\/ ==== KSE30_SESSION END ====\n/, '\n'.slice(1));
    r = r.replace(/    \/\/ KSE-30 session store[^\n]*\n    ctx\.waitUntil\(kse30Refresh[^\n]*\n/, '');
    { const a2 = r.indexOf('// ==== PSX_SESSION BEGIN'), b2 = r.indexOf('// ==== PSX_SESSION END ===='); if (a2 >= 0) r = r.slice(0, a2).replace(/\n+$/, '\n') + r.slice(b2 + '// ==== PSX_SESSION END ====\n'.length); }
    r = r.replace(/    \/\/ PSX KSE-100 session store[^\n]*\n    ctx\.waitUntil\(psxRefresh[^\n]*\n/, '');
    r = r.replace(/    \/\/ ── PSX_SESSION route[\s\S]*?\n    }\n(?=    if \(url\.pathname === "\/api\/lpg-consumer-update")/, '');
    return r;
  };
  // Phase A (reviewed addition): the SOLAR_VERIFIER block and the replacement of the two Referer-only solar write routes. Stripped from both sides so every other handler stays byte-compared.
  const stripSolarWrites = s => { const E = '// ==== SOLAR_VERIFIER END ====\n\n', a = s.indexOf('// ==== SOLAR_VERIFIER BEGIN'), b = s.indexOf(E); const r = a >= 0 ? s.slice(0, a) + s.slice(b + E.length) : s; const i = r.search(/    \/\/ ── Solar (Update POST|verifier auth \+ writes \(Phase A\))/), k = r.indexOf('    // ── Gold/Silver proxy'); return i >= 0 && k > i ? r.slice(0, i) + r.slice(k) : r; };
  // Reviewed fuel fix (17 Dec 2026, effective-date guard + OGRA ledger): stripped from the current file so every other fuel line stays byte-compared with production.
  const [b1, b2] = cut(stripSolarWrites(base)), [c1, c2] = cut(stripSolar(stripSolarWrites(stripFuelFix(cur))));
  t('outside PRICE_EXT: file is byte-identical to production main (fuel, solar, PSO parser untouched)', b1 === c1 && b2 === c2 && b1.length > 100000);
  const region = s => { const a = s.indexOf('function parsePsoHtml'), b = s.indexOf('fetchAndSaveFuelRates', a); return a >= 0 ? s.slice(a, b > a ? b : a + 20000) : null; };
  t('PSO parser region present and identical to production', region(base) !== null && region(base) === region(cur));
  for (const name of ['parsePsoHtml', 'fuelParseDate', 'fuelHtmlToText', 'fuelRowPrice', 'parsePsoArchive', 'parsePsoArchiveLatest', 'parsePsoPrices', 'fetchAndSaveFuelRates'])
    t('production function still present: ' + name, cur.includes(name) && base.includes(name));
}
summary('brent-reliability');
