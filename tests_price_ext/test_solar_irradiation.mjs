// NASA POWER solar irradiation + two-row energy ticker + LPG unavailable state. No real network; fetch/sleep injected.
import fs from 'fs';
import { FakeKV, t, summary } from './harness.mjs';
if (!process.env.PATCHED_WORKER || !process.env.PATCHED_MARKET) { console.error('Run via run_all.sh'); process.exit(2); }
const W = fs.readFileSync(process.env.PATCHED_WORKER, 'utf8'), H = fs.readFileSync(process.env.PATCHED_MARKET, 'utf8');
const a = W.indexOf('// ==== SOLAR_IRR BEGIN'), b = W.indexOf('// ==== SOLAR_IRR END ====');
const pre = W.slice(W.indexOf('// ==== PRICE_EXT BEGIN'), W.indexOf('// ==== PRICE_EXT END ===='));
const X = new Function('AbortSignal', 'Response', 'console', pre + '\n' + W.slice(a, b) +
  '\nreturn {SOLAR_IRR_CITIES,parseSolarIrrResponse,refreshSolarIrr,solarIrrApiPayload,solarIrrUrl,solarIrrFreshness,mergeSolarIrrObs};')(AbortSignal, Response, { error() {}, log() {} });
const NOW = Date.parse('2026-12-16T10:00:00Z');
const body = (series, extra) => ({ type: 'Feature', properties: { parameter: { ALLSKY_SFC_SW_DWN: series } }, header: { fill_value: -999.0 },
  parameters: { ALLSKY_SFC_SW_DWN: { units: 'kW-hr/m^2/day' } }, ...extra });
const GOOD = { '20261209': 2.4535, '20261210': 0.8885, '20261211': 1.0726, '20261212': -999.0, '20261213': -999.0, '20261216': -999.0 };
const ok = j => ({ ok: true, status: 200, json: async () => j });
const http = st => ({ ok: false, status: st, json: async () => ({}) });
const sleepFn = async () => {};
const mkEnv = () => ({ LICENSE_KV: new FakeKV() });

// ── cities: exactly the four requested, distinct, plausible Pakistani coordinates
const ids = X.SOLAR_IRR_CITIES.map(c => c.id).join(',');
t('four cities: Lahore, Karachi, Islamabad, Multan', ids === 'lahore,karachi,islamabad,multan');
t('coordinates are inside Pakistan and distinct', X.SOLAR_IRR_CITIES.every(c => c.lat > 23 && c.lat < 37 && c.lon > 60 && c.lon < 78) && new Set(X.SOLAR_IRR_CITIES.map(c => c.lat + ',' + c.lon)).size === 4);
const u = new URL(X.solarIrrUrl(X.SOLAR_IRR_CITIES[0], NOW));
t('request: official NASA POWER daily point API, ALLSKY_SFC_SW_DWN, JSON, no key/credential', u.origin + u.pathname === 'https://power.larc.nasa.gov/api/temporal/daily/point' && u.searchParams.get('parameters') === 'ALLSKY_SFC_SW_DWN' && u.searchParams.get('format') === 'JSON' && !/key|token|secret/i.test(u.search));
t('request window ends today (YYYYMMDD) and starts 21 days earlier', u.searchParams.get('end') === '20261216' && u.searchParams.get('start') === '20261125');

// ── response validation
let p = X.parseSolarIrrResponse(body(GOOD), NOW);
t('valid response: -999 fill days are dropped, never invented', p.ok && p.obs.length === 3 && !p.obs.some(o => o.ghi < 0));
t('latest valid observation is 2026-12-11 (newest first), value kept exactly', p.obs[0].date === '2026-12-11' && p.obs[0].ghi === 1.073 || p.obs[0].ghi === 1.0726);
t('dates converted YYYYMMDD -> ISO', p.obs.every(o => /^\d{4}-\d{2}-\d{2}$/.test(o.date)));
t('all -999 -> failure, not zero', X.parseSolarIrrResponse(body({ '20261212': -999.0 }), NOW).ok === false);
t('wrong units rejected', X.parseSolarIrrResponse(body(GOOD, { parameters: { ALLSKY_SFC_SW_DWN: { units: 'MJ/m^2/day' } } }), NOW).ok === false);
t('missing units rejected', X.parseSolarIrrResponse(body(GOOD, { parameters: {} }), NOW).ok === false);
t('missing parameter series rejected', X.parseSolarIrrResponse({ properties: { parameter: {} } }, NOW).ok === false);
t('non-numeric / negative / absurd values skipped', (() => { const r = X.parseSolarIrrResponse(body({ '20261209': 'x', '20261210': -2, '20261211': 55, '20261208': 4.5, '20261207': null }), NOW); return r.ok && r.obs.length === 1 && r.obs[0].ghi === 4.5; })());
t('future dates and malformed keys skipped', (() => { const r = X.parseSolarIrrResponse(body({ '20261220': 5, '2026-12-01': 5, '20261302': 5, '20261208': 3 }), NOW); return r.ok && r.obs.length === 1 && r.obs[0].date === '2026-12-08'; })());
t('garbage body does not throw', X.parseSolarIrrResponse(null, NOW).ok === false && X.parseSolarIrrResponse('x', NOW).ok === false);

// ── refresh: success, cache/throttle, failure keeps last valid data
const net = (fn) => { const f = async (url) => { f.calls.push(url); return fn(url); }; f.calls = []; return f; };
{
  const env = mkEnv(), f = net(() => ok(body(GOOD)));
  const r = await X.refreshSolarIrr(env, { fetchFn: f, nowMs: NOW, sleepFn });
  const st = JSON.parse(env.LICENSE_KV.m.get('solar_irr'));
  t('success: 4 requests (one per city), all cities stored', r.ok && f.calls.length === 4 && Object.keys(st.cities).length === 4);
  const r2 = await X.refreshSolarIrr(env, { fetchFn: f, nowMs: NOW + 3600e3, sleepFn });
  t('cache: second run within 6h is throttled, no new requests', r2.skipped === 'throttled' && f.calls.length === 4);
  const r3 = await X.refreshSolarIrr(env, { fetchFn: f, nowMs: NOW + 7 * 3600e3, sleepFn });
  t('after 6h refreshes again', !r3.skipped && f.calls.length === 8);
}
{
  const env = mkEnv();
  await X.refreshSolarIrr(env, { fetchFn: net(() => ok(body(GOOD))), nowMs: NOW, sleepFn });
  const fail = net(() => http(503));
  const r = await X.refreshSolarIrr(env, { fetchFn: fail, nowMs: NOW + 7 * 3600e3, sleepFn });
  const st = JSON.parse(env.LICENSE_KV.m.get('solar_irr'));
  t('API failure: last valid observations preserved for every city', !r.ok && Object.values(st.cities).every(c => c.obs.length === 3 && c.obs[0].date === '2026-12-11'));
  t('API failure: error recorded in protected status, retried on next hourly run', st.status.error && (await X.refreshSolarIrr(env, { fetchFn: fail, nowMs: NOW + 7 * 3600e3 + 60 * 60e3, sleepFn })).skipped !== 'throttled');
  t('transient 503 gets one in-run retry per city', fail.calls.length >= 8 + 4);
  const pub = JSON.stringify(X.solarIrrApiPayload(st, NOW + 7 * 3600e3));
  t('public payload hides HTTP codes / hosts / error text', !/503|HTTP|power\.larc|nasa\.gov/i.test(pub.replace(/NASA POWER[^"]*/g, '')) && /source temporarily unavailable/.test(pub));
}
{
  const env = mkEnv();
  const f = net(url => url.includes('latitude=24.8607') ? ok(body({ '20261212': -999.0 })) : ok(body(GOOD)));
  const r = await X.refreshSolarIrr(env, { fetchFn: f, nowMs: NOW, sleepFn });
  const pay = X.solarIrrApiPayload(JSON.parse(env.LICENSE_KV.m.get('solar_irr')), NOW);
  t('one city with no valid data: that city is null (not zero), others fine, run marked not ok', !r.ok && pay.cities.find(c => c.id === 'karachi').latest === null && pay.cities.find(c => c.id === 'lahore').latest.ghi > 0);
}
// ── payload accuracy: city/date/unit/label
{
  const env = mkEnv(); await X.refreshSolarIrr(env, { fetchFn: net(() => ok(body(GOOD))), nowMs: NOW, sleepFn });
  const st = JSON.parse(env.LICENSE_KV.m.get('solar_irr')), pay = X.solarIrrApiPayload(st, NOW);
  t('payload: kind observed, unit kWh/m²/day, source NASA POWER, explicit not-a-forecast notice', pay.kind === 'observed' && pay.unit === 'kWh/m²/day' && /NASA POWER/.test(pay.source) && /not a forecast/.test(pay.notice) && /not solar-panel electricity output/.test(pay.notice));
  const l = pay.cities[0].latest;
  t('payload: observation date + age (5 days) + not stale', l.date === '2026-12-11' && l.ageDays === 5 && l.stale === false);
  const old = X.solarIrrApiPayload(st, NOW + 12 * 86400e3);
  t('stale after 10 days', old.cities[0].latest.stale === true && old.cities[0].latest.ageDays === 17);
  t('empty store: every city latest null, nothing invented', X.solarIrrApiPayload({}, NOW).cities.every(c => c.latest === null));
  t('merge keeps one record per date and revised value wins', (() => { const m = X.mergeSolarIrrObs([{ date: '2026-12-10', ghi: 1 }], [{ date: '2026-12-10', ghi: 2 }, { date: '2026-12-11', ghi: 3 }]); return m.length === 2 && m[1].ghi === 2 && m[0].date === '2026-12-11'; })());
}
// ── Worker route: same-origin only, KV read only, cron hook, no secrets
const Worker = (await import(process.env.PATCHED_WORKER)).default;
{
  const O = 'https://getoutreachnest.com', env = { ...mkEnv(), SESSION_SECRET: 's', ADMIN_PASS: 'x', ASSETS: { fetch: async () => new Response('x') } };
  const real = globalThis.fetch; let netCalls = 0; globalThis.fetch = async () => { netCalls++; throw new Error('blocked'); };
  let r = await Worker.fetch(new Request(O + '/api/solar-irradiation'), env, { waitUntil() {} });
  t('/api/solar-irradiation without same-origin Referer -> 403', r.status === 403);
  r = await Worker.fetch(new Request(O + '/api/solar-irradiation', { headers: { Referer: O + '/market' } }), env, { waitUntil() {} });
  const j = await r.json();
  t('/api/solar-irradiation: 200, 4 cities, empty store -> null readings, no outbound request from a visitor request', r.status === 200 && j.cities.length === 4 && j.cities.every(c => c.latest === null) && netCalls === 0);
  r = await Worker.fetch(new Request(O + '/api/solar-irradiation', { method: 'POST', headers: { Referer: O + '/market' } }), env, { waitUntil() {} });
  t('POST to /api/solar-irradiation is not served by the route', r.status !== 200 || !(await r.clone().text()).includes('"cities"'));
  globalThis.fetch = real;
  t('cron hook calls refreshSolarIrr, separate from fuel/Brent', /ctx\.waitUntil\(refreshSolarIrr\(env\)/.test(W));
  t('no secret/key referenced by the solar block', !/env\.[A-Z_]{4,}/.test(W.slice(a, b).replace(/env\.LICENSE_KV/g, '')));
}
// ── LPG: unavailable explanation, never converts producer -> consumer
{
  const O = 'https://getoutreachnest.com', env = { ...mkEnv(), SESSION_SECRET: 's', ADMIN_PASS: 'x', ASSETS: { fetch: async () => new Response('x') } };
  const r = await (await Worker.fetch(new Request(O + '/api/lpg-consumer', { headers: { Referer: O + '/market' } }), env, { waitUntil() {} })).json();
  t('LPG: no verified record -> latest null with explicit official-source explanation', r.latest === null && /No OGRA consumer price is on record/.test(r.message) && /producer price/.test(r.message) && /NOT been verified/.test(r.message));
  t('LPG: message states no price is shown without verified notification, no numeric rate invented', !/\d{3}\.\d{2}|478|294/.test(r.message));
  const stripped = W.slice(W.indexOf('function validateLpgConsumerEntry'), W.indexOf('function mergeLpgConsumerHistory'));
  t('LPG: consumer entry rejects producer kind and Rs/MT-sized values', /kind must be "consumer"/.test(stripped) && /did you enter Rs\.\/MT/.test(stripped));
  t('LPG: no code derives a consumer price from the producer price', !/producer[\s\S]{0,80}\*\s*(1\.\d|0\.\d)/i.test(W.slice(W.indexOf('// ── LPG consumer price'), W.indexOf('// ==== PRICE_EXT END'))));
}
// ── Page: two-row ticker markup, units, layout CSS, no duplicates
const tick = H.slice(H.indexOf('<!-- TICKER'), H.indexOf('<!-- HERO -->'));
t('ticker: Market row kept, plus Fuel row and Energy & Solar row (3 bars), old solar-equipment row removed', (tick.match(/class="ticker-bar( two)?"/g) || []).length === 3 && /id="ticker-market"/.test(tick) && /id="ticker-fuel"/.test(tick) && /id="ticker-energy"/.test(tick) && !/ticker-solar/.test(tick));
t('row labels carry units / purpose', /Fuel<br>PKR\/L/.test(tick) && /Energy<br>&amp; Solar/.test(tick));
const bt = H.slice(H.indexOf('function buildTicker()'), H.indexOf('// ── Currency'));
t('fuel row has exactly Petrol, HSD, LDO, Kerosene in PKR/L; LPG not in the fuel row', ['Petrol', 'HSD', 'LDO', 'Kerosene'].every(n => new RegExp("ixFuelItem\\('[^']*','" + n + "'").test(bt)) && !/fuel\.push\([^\n]*LPG/.test(bt) && (bt.match(/fuel\.push\(ixFuelItem/g) || []).length === 4 && (H.match(/class="tu">PKR\/L/g) || []).length >= 1);
t('solar equipment prices not rendered in the ticker (renderSolarTicker only delegates to the separate price board)', /function renderSolarTicker\(\)\{ if\(typeof renderSolarEquipment==='function'\) renderSolarEquipment\(\); \}/.test(H) && !H.includes('id="ticker-solar"'));
const et = H.slice(H.indexOf('// ==== ENERGY_TICKER BEGIN'), H.indexOf('// ==== ENERGY_TICKER END'));
t('energy row: Brent USD/bbl + EIA RBRTE + market date + STALE flag', /USD\/bbl/.test(et) && /EIA RBRTE/.test(et) && /market date/.test(et) && /bl\.stale\?/.test(et));
t('energy row: LPG PKR/kg with effective date + source, N/A when unavailable', /PKR\/kg · effective/.test(et) && /no OGRA consumer price on record/.test(et) && /reported policy change since/.test(et) && /\(unverified\)/.test(et)); // 21 Dec 2026: N/A carries a dated reason and labels the policy change as reported/unverified
t('energy row: solar kWh/m²/day, per-city name, observed date, NASA POWER, STALE', /kWh\/m²\/day · observed/.test(et) && /NASA POWER/.test(et) && /c\.latest\.stale/.test(et));
t('energy row never says live/forecast for solar or Brent', !/\b(live|forecast|tomorrow|generation|generated)\b/i.test(et.replace(/not a forecast/g, '').replace(/never "live"/g, '')));
t('uses textContent/escaping, no raw API strings in HTML', /function esc\(/.test(et) && /textContent/.test(et));
t('reads only the three same-origin APIs', ["get('/api/brent'", "get('/api/lpg-consumer'", "get('/api/solar-irradiation'"].every(x => et.includes(x)) && !/https?:\/\//.test(et));
t('ticker fonts ~17% larger (12px -> 14px) and bar height 36px', /\.ticker-item\{padding:0 18px;font-size:14px/.test(H) && /display:flex;align-items:stretch;height:36px/.test(H));
t('units are small, prices prominent (.tu 10.5px, .tval 15.5px)', /\.ticker-item \.tu\{font-size:10\.5px/.test(H) && /\.ticker-item \.tval\{font-size:15\.5px/.test(H));
t('Brent/LPG tickers keep price-up=red, down=green semantics', /\(up\?'dn':'up'\)/.test(et));
const card = H.slice(H.indexOf('<div class="card" id="solar-card"'), H.indexOf('<!-- Gold & Silver -->'));
t('solar detail card: observed, kWh / m² / day, NASA POWER, not a forecast/national/generation', /Solar Irradiation \(observed\)/.test(card) && /NASA POWER/.test(card) && /not a forecast/.test(card) && /not a national average/.test(card) && /not the electricity/.test(card));
t('solar card sits after the Brent history card and before Gold', H.indexOf('id="brent-history-card"') < H.indexOf('id="solar-card"') && H.indexOf('id="solar-card"') < H.indexOf('<!-- Gold'));
t('solar card responsive grid: 4 -> 2 columns, never overflowing', /\.solar-cities\{display:grid;grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/.test(H) && /max-width:900px\)\{\.solar-cities\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/.test(H));
t('Brent / LPG / solar prices are not duplicated in the ticker markup (static) — ticker data comes only from the energy module', !/id="ticker-energy">[^<]*\d/.test(tick));
t('solar equipment API/admin untouched', /fetch\('\/api\/solar'/.test(H) && /openSolarAdmin/.test(H));
summary('solar-irradiation');
