// Hostile and oversized input, download limits and cron isolation for the Solar collector (SIMULATED: no network, synthetic pages).
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { t, summary, root, FakeKV } from './harness.mjs';
const src = fs.readFileSync(root + '_worker.js', 'utf8');
const tmp = path.join(os.tmpdir(), 'sm_limits_worker.mjs');
fs.writeFileSync(tmp, src + '\nexport const __sm = { solarMarketPage, solarMarketFetchSource, smReadText, smRobotsAllows, SM_MAX_HTML, SM_MAX_RUN_BYTES, SM_CRON };');
const W = await import(tmp), S = W.__sm;
const LIM = (await import('./fake_limiter.mjs')).makeLimiterFactory(W.SvLimiter);
const runStatus = kv => LIM.forKv(kv)._store.get('smrun:status');
const now = Date.now(), today = new Date(now + 5 * 3600000).toISOString().slice(0, 10);
const feed = adapter => ({ name: 'S', type: 'html', adapter, host: 'shop.test', permission: 'test', pages: [{ category: 'panel', url: 'https://shop.test/p' }] });
const parse = (html, adapter = 'woocommerce') => { const t0 = performance.now(); let out; try { out = S.solarMarketPage(html, feed(adapter), feed(adapter).pages[0], now, {}); } catch (e) { out = { error: e.message, entries: [] }; } out.ms = performance.now() - t0; return out; };
const dated = `<p>updated ${today}</p>`, fill = (s, n = S.SM_MAX_HTML - 200) => dated + s.repeat(Math.floor(n / s.length));
const BUDGET = 1500;   // ms in Node: a generous ceiling that the old quadratic patterns exceeded many times over
const rejects = (name, html, want, adapter) => { const r = parse(html, adapter); t(`${name}: rejected safely (${r.error}; ${r.ms.toFixed(0)} ms)`, r.entries.length === 0 && want.test(r.error || '') && r.ms < BUDGET); console.log(`  ${name}: ${r.ms.toFixed(0)} ms, ${r.error}`); };

rejects('32,000 unclosed <script>', '<script>'.repeat(32000), /unclosed script/);
rejects('unclosed <style> at full size', fill('<style>a{}'), /unclosed style/);
rejects('unclosed comment', fill('<!-- x '), /unclosed comment/);
rejects('unclosed attribute quote', fill('<a href="x '), /unclosed or oversized tag/);
rejects('tag that never ends', fill('<div '), /unclosed or oversized tag/);
rejects('too many tags', fill('<b>'), /too many tags/);
rejects('unclosed <table> x many', fill('<table>'), /too many tags/);
rejects('unclosed <del> inside price boxes', fill('<li class="type-product"><h2>P 550W</h2><span class="price"><del>'), /too many|layout/);
rejects('too many product cards', dated + '<li class="type-product"></li>'.repeat(601), /too many price entries/);
rejects('too many table rows', dated + '<table>' + '<tr><td>a</td></tr>'.repeat(700) + '</table>', /too many price entries/, 'table');
rejects('too much structured data', dated + `<script type="application/ld+json">[${'{},'.repeat(25000)}{}]</script>`, /structured data/, 'jsonld');
rejects('oversized JSON-LD block', dated + `<script type="application/ld+json">"${'x'.repeat(600000)}"</script>`, /structured data/, 'jsonld');
rejects('deeply nested JSON-LD', dated + `<script type="application/ld+json">${'['.repeat(200000)}${']'.repeat(200000)}</script>`, /layout|structured data/, 'jsonld');
for (const [name, unit] of [['ampersand run', '&'], ['lone angle brackets', '< '], ['"updated" repeated', 'updated '], ['whitespace run', ' \n\t']]) {
  const r = parse(fill(unit)); t(`${name} at full size: finishes without items (${r.ms.toFixed(0)} ms)`, r.entries.length === 0 && r.ms < BUDGET); console.log(`  ${name}: ${r.ms.toFixed(0)} ms`);
}
{ const r = parse(dated + '<ul><li class="type-product"><h2>Long 550W ' + 'x '.repeat(400000) + '</h2><span class="price"><bdi>Rs 25,000</bdi></span></li></ul>'); t('huge product name stays bounded', r.ms < BUDGET && r.entries.every(e => e.it.model.length <= 120)); }
{ const r = parse(dated + '<a title="1 > 0" data-x=\'<script>\'>ok</a><ul><li class="product type-product instock"><a href="/p/1"><h2 class="woocommerce-loop-product__title">Real 550W</h2><span class="price"><span class="woocommerce-Price-amount amount"><bdi><span>&#8360;</span>&nbsp;25,000</bdi></span></span></a></li></ul>');
  t('quoted ">" and "<script>" inside attributes do not break a valid page', r.entries.length === 1 && r.entries[0].it.price === 25000); }
t('robots.txt with too many rules is treated as not allowed', S.smRobotsAllows('User-agent: *\n' + 'Disallow: /a\n'.repeat(1001), '/p') === false);

// ── download limits: applied while reading ──
function endless(chunk = 65536, headers = {}) { const state = { pulled: 0, cancelled: false };
  const body = new ReadableStream({ pull(c) { state.pulled += chunk; c.enqueue(new Uint8Array(chunk).fill(97)); }, cancel() { state.cancelled = true; } });
  return { state, res: new Response(body, { headers }) }; }
{ const e = endless(), out = await S.smReadText(e.res, S.SM_MAX_HTML, { bytes: 0 }); t('endless body: stopped and cancelled just past the limit', out === null && e.state.cancelled && e.state.pulled <= S.SM_MAX_HTML + 3 * 65536); }
{ const e = endless(65536, { 'content-length': '99999999' }), out = await S.smReadText(e.res, S.SM_MAX_HTML, { bytes: 0 }); t('declared Content-Length over the limit: not downloaded', out === null && e.state.cancelled && e.state.pulled <= 65536); }
{ const e = endless(65536, { 'content-length': '10' }), out = await S.smReadText(e.res, S.SM_MAX_HTML, { bytes: 0 }); t('a false small Content-Length does not bypass the limit', out === null && e.state.cancelled); }
{ const run = { bytes: S.SM_MAX_RUN_BYTES - 1000 }, e = endless(), out = await S.smReadText(e.res, S.SM_MAX_HTML, run); t('per-run byte budget enforced', out === null && e.state.pulled <= 3 * 65536); }
{ const bytes = new TextEncoder().encode('₨ 25,000'); const body = new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(Uint8Array.of(b)); c.close(); } });
  t('text split inside a multi-byte character is decoded correctly', await S.smReadText(new Response(body), 1000, { bytes: 0 }) === '₨ 25,000'); }
for (const [name, f, want] of [['HTML page', feed('woocommerce'), /page too large/], ['robots.txt', feed('woocommerce'), /robots.txt unavailable/], ['JSON feed', { name: 'J', permission: 'test', url: 'https://shop.test/f' }, /feed too large/]]) {
  let made; const fetchFn = async u => { if (name === 'robots.txt' || !u.endsWith('robots.txt')) return (made = endless()).res; return new Response(''); };
  const r = await S.solarMarketFetchSource(f, fetchFn, now); t(`oversized ${name}: rejected and download cancelled`, want.test(r.error) && !r.rows && made.state.cancelled && made.state.pulled < 1800000);
}

// ── cron isolation: the collector and the other jobs never share an invocation ──
const real = globalThis.fetch, log = console.log, err = console.error, warn = console.warn;
async function cron(expr, sourceBehaviour) {
  const kv = new FakeKV(), calls = []; kv.m.set('solar_auto_enabled', 'on');
  const env = { LICENSE_KV: kv, SV_LIMITER: LIM.forKv(kv), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs', SOLAR_MARKET_FEEDS: JSON.stringify([feed('woocommerce')]) }; env.SV_LIMITER._bind(env);
  globalThis.fetch = async u => { calls.push(String(u)); if (String(u).startsWith('https://shop.test')) return sourceBehaviour(); return new Response('{}', { status: 503 }); };
  console.log = console.error = console.warn = () => {};
  const jobs = []; await W.default.scheduled({ cron: expr }, env, { waitUntil: p => jobs.push(p) }); const settled = await Promise.allSettled(jobs);
  globalThis.fetch = real; console.log = log; console.error = err; console.warn = warn;
  return { calls, kv, jobs: jobs.length, settled };
}
const boom = () => { throw new Error('collector blew up'); };
const solar = await cron('30 * * * *', boom);
t('collector trigger: one job, only the solar source is contacted', solar.jobs === 1 && solar.calls.length > 0 && solar.calls.every(u => u.startsWith('https://shop.test')));
t('collector failure is caught and recorded', solar.settled[0].status === 'fulfilled' && /blew up/.test(JSON.stringify(runStatus(solar.kv))));
t('collector writes no fuel or Brent key', solar.kv.puts.every(k => k.startsWith('solar_market')));
const hourly = await cron('0 * * * *', boom);
t('hourly trigger: the collector is not run at all', !hourly.calls.some(u => u.startsWith('https://shop.test')) && !runStatus(hourly.kv));
t('hourly trigger: Brent still runs and records its own status', hourly.kv.m.has('brent_status'));
// A run that is stopped part way (as by the CPU limit) leaves a record, and the next hourly run does not ask the source again.
{ const kv = new FakeKV(), calls = []; kv.m.set('solar_auto_enabled', 'on');
  const env = { LICENSE_KV: kv, SV_LIMITER: LIM.forKv(kv), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs', SOLAR_MARKET_FEEDS: JSON.stringify([feed('woocommerce')]) }; env.SV_LIMITER._bind(env);
  globalThis.fetch = async u => { calls.push(String(u)); return new Promise(() => {}); };   // never answers
  const run = () => W.default.scheduled({ cron: '30 * * * *' }, env, { waitUntil() {} });
  await run(); await new Promise(z => setTimeout(z, 30));
  const st = runStatus(kv) || {};
  t('unfinished run is recorded with an error', !!st.lastAttempt && /did not finish/.test(st.error));
  const before = calls.length, clock = Date.now; Date.now = () => clock() + 3600000; await run(); await new Promise(z => setTimeout(z, 30)); Date.now = clock; globalThis.fetch = real;
  t('an hour later the source is not requested again', before === 1 && calls.length === before);
}
const toml = fs.readFileSync(root + 'wrangler.toml', 'utf8');
t('wrangler.toml carries the trigger named in the code', toml.includes(`crons = ["0 * * * *", "${S.SM_CRON}"]`));
fs.unlinkSync(tmp);
summary('solar collector limits');
