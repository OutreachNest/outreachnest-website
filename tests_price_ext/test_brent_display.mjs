// Brent ticker change rule, provider labels and fetch-time fields. No network, fixed clock.
import fs from 'fs';
import { t, summary } from './harness.mjs';
const html = fs.readFileSync(process.env.PATCHED_MARKET, 'utf8'), wk = fs.readFileSync(process.env.PATCHED_WORKER, 'utf8');
const NOW = Date.parse('2026-12-30T07:00:00Z');
class FixedDate extends Date { static now() { return NOW; } }
const A = html.indexOf('  var ST={brent:undefined'), B = html.indexOf('  window.renderEnergyTicker=function');
const ticker = new Function('Date', html.slice(A, B) + 'return function(b){ST.brent=b;return energyItems()[0];};')(FixedDate);
const DH = 'DataHub open-data mirror of U.S. EIA Europe Brent spot';
const api = (rows, o = {}) => ({ latest: { marketDate: rows[0][0], price: rows[0][1], stale: false, source: DH, ...o },
  history: rows.map(([marketDate, price]) => ({ marketDate, price })) });
const move = x => /[▲▼]/.test(x);
let x = ticker(api([['2026-12-29', 88.09], ['2026-12-24', 90.11]]));
t('24 -> 29 Dec (5 calendar days): no change, price kept', !move(x) && !/vs /.test(x) && /88\.09/.test(x));
x = ticker(api([['2026-12-29', 88.09], ['2026-12-28', 90.11]]));
t('consecutive dates: signed change with comparison date', /▼−2\.02/.test(x) && /vs 28 Dec/.test(x));
x = ticker(api([['2026-12-28', 91], ['2026-12-25', 90]]));
t('weekend (Fri -> Mon, 3 days): shown', /▲\+1\.00/.test(x) && /vs 25 Dec/.test(x));
x = ticker(api([['2026-12-28', 91], ['2026-12-24', 90]]));
t('weekend plus holiday (Thu -> Mon, 4 days): shown', move(x) && /vs 24 Dec/.test(x));
t('stale flag: no change', !move(ticker(api([['2026-12-29', 88], ['2026-12-28', 90]], { stale: true }))));
t('older than 5 days by the clock although flag says fresh: no change', !move(ticker(api([['2026-12-22', 88], ['2026-12-21', 90]]))));
x = ticker(api([['2026-12-29', 88], ['2026-12-28', null], ['2026-12-26', 87]]));
t('invalid row skipped, next valid observation used and named', /▲\+1\.00/.test(x) && /vs 26 Dec/.test(x));
t('history not matching latest: no change', !move(ticker({ latest: { marketDate: '2026-12-29', price: 88, source: DH }, history: [{ marketDate: '2026-12-28', price: 90 }, { marketDate: '2026-12-26', price: 87 }] })));

const label = (name) => { const a = html.indexOf('  function brentSourceLabel(s){', name), z = html.indexOf('\n  }\n', a) + 5; return html.slice(a, z); };
const T1 = label(html.indexOf('// ==== ENERGY_TICKER BEGIN')), T2 = label(html.indexOf('// ==== BRENT_UI BEGIN'));
t('ticker and card use identical source mapping', T1 === T2);
const map = new Function(T1 + 'return brentSourceLabel;')();
const produced = [...wk.matchAll(/return \{ ok: true, source: '([^']+)', series:/g)].map((m) => m[1]);
t('every source string the Worker writes has a label', produced.length === 4 && produced.every((s) => map(s) !== 'source not recognised'));
t('DataHub is never shown as the EIA API', map(DH) === 'DataHub mirror of U.S. EIA data · RBRTE' && !/API/.test(map(DH)));
t('direct EIA API label', map('EIA (api.eia.gov) spot price, Europe Brent') === 'Direct EIA API · RBRTE');
t('FRED keeps its own series id', /DCOILBRENTEU/.test(map('FRED API / U.S. EIA (DCOILBRENTEU) Europe Brent spot')));
t('unknown, hostile and prototype names are never echoed', ['<img src=x>', 'EIA fake', 'constructor', '__proto__', '', null].every((s) => map(s) === 'source not recognised'));

const a = wk.indexOf('function brentApiPayload'), z = wk.indexOf('\n}\n', a) + 3;
const pay = new Function('brentFreshness', wk.slice(a, z) + 'return brentApiPayload;')(() => ({ ageDays: 0, stale: false }));
const st = (s) => pay([], s, 0).status;
let s = st({ lastSuccess: 100, sheetConfirmedAt: 900, error: 'all sources failed', lastAttempt: 900 });
t('providers failed, Sheet confirmed: provider time unchanged, lastSuccess unchanged in meaning', s.lastProviderFetch === 100 && s.lastSuccess === 900 && s.lastAttempt === 900 && s.sourceError !== null);
s = st({ lastSuccess: 500, sheetConfirmedAt: 100, sheetError: 'x' });
t('provider succeeded, Sheet failed', s.lastProviderFetch === 500 && s.lastSuccess === 100 && s.sheetError !== null);
s = st({ sheetConfirmedAt: 900 });
t('no provider success ever: provider time is null', s.lastProviderFetch === null && s.lastSuccess === 900);
summary('brent-display');
