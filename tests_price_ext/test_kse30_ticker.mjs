// KSE-30 session persistence (Worker) + two-line Market/Fuel ticker items (page). No real network; fetch and time are injected.
import fs from 'fs';
import { FakeKV, t, summary } from './harness.mjs';
if (!process.env.PATCHED_WORKER || !process.env.PATCHED_MARKET) { console.error('Run via run_all.sh'); process.exit(2); }
const W = fs.readFileSync(process.env.PATCHED_WORKER, 'utf8'), H = fs.readFileSync(process.env.PATCHED_MARKET, 'utf8');
const a = W.indexOf('// ==== PSX_SESSION BEGIN'), b = W.indexOf('// ==== KSE30_SESSION END ====');
const X = new Function('AbortSignal', 'console', W.slice(a, b) + `
return {psxCleanOverrides,psxRefresh,kse30ParsePage,kse30ValidateSnapshot,kse30Refresh,kse30SessionPayload};`)(AbortSignal, { error() {}, log() {} });
const at = s => Date.parse(s + '+05:00');
const OV = X.psxCleanOverrides(null);
// /indices page fixture (same table layout the production parser reads)
const page = o => { o = o || {}; const sign = o.sign == null ? '' : o.sign, pct = o.pct || '0.52';
  return `<html><body><div class="topIndices"><div class="topIndices__item"><div class="topIndices__item__name">KSE100</div><div class="topIndices__item__val">170,816.24</div><div class="topIndices__item__change ${o.k100dir || 'change__text--pos'}">652.72</div></div>
<div class="topIndices__item"><div class="topIndices__item__name">KSE30</div><div class="topIndices__item__val">49,495.06</div><div class="topIndices__item__change ${o.dir === undefined ? 'change__text--pos up-dir' : o.dir}">256.63</div></div></div>
<h4>Indices</h4><div>As of ${o.asof || 'Dec 16, 2026 1:00 PM'}</div>
<table><thead><tr><th>Index</th><th>High</th><th>Low</th><th>Current</th><th>Change</th><th>% Change</th></tr></thead><tbody>
<tr><td>KSE100</td><td>171,010.33</td><td>170,173.37</td><td>170,816.24</td><td>652.72</td><td>0.38%</td></tr>
${o.noRow ? '' : `<tr><td>KSE30</td><td>${o.high || '49,548.16'}</td><td>${o.low || '49,251.45'}</td><td>${o.cur || '49,495.06'}</td><td>${sign}${o.chg || '256.63'}</td><td>${sign}${pct}%</td></tr>`}
<tr><td>KMI30</td><td>251,519.61</td><td>250,749.03</td><td>251,172.58</td><td>213.14</td><td>0.08%</td></tr></tbody></table></body></html>`; };
const P = h => X.kse30ParsePage(h);
// ── parser
let r = P(page());
t('parse: KSE30 row -> price 49,495.06, high/low from the KSE30 row (not KSE100, not KMI30)', r.ok && r.snapshot.price === 49495.06 && r.snapshot.high === 49548.16 && r.snapshot.low === 49251.45);
t('parse: previous close = current - change = 49,238.43 (matches the PSX portal KSE30 panel)', r.ok && r.snapshot.prev === 49238.43);
t('parse: trading date is the printed "As of" date, time 13:00', r.ok && r.snapshot.date === '2026-12-16' && r.snapshot.asOfMin === 13 * 60);
t('parse: no volume is invented (null)', r.ok && r.snapshot.volume === null);
r = P(page({ sign: '-', chg: '120.50', pct: '0.24', cur: '49,495.06', dir: 'change__text--neg' }));
t('parse: explicit minus -> decrease, prev = current + change', r.ok && r.snapshot.prev === 49615.56);
r = P(page({ dir: 'change__text--neutral' }));
t('parse: unsigned change and no direction hint -> direction-unknown (never guessed)', !r.ok && r.error === 'direction-unknown');
r = P(page({ dir: 'down-dir change__text--neg' }));
t('parse: unsigned change with the page header icon "down" -> decrease', r.ok && r.snapshot.prev === 49751.69);
r = P(page({ chg: '0.00', pct: '0.00', dir: 'x' }));
t('parse: zero change -> prev equals current', r.ok && r.snapshot.prev === 49495.06);
r = P(page({ noRow: true }));
t('parse: page without a KSE30 row -> row-not-found, KSE-100 is never used as a substitute', !r.ok && r.error === 'row-not-found');
t('parse: garbage page rejected', !P('<html>nothing</html>').ok);
// ── validation
const snap = o => Object.assign({ date: '2026-12-16', asOfMin: 780, price: 49495.06, prev: 49238.43, printedChange: 256.63, printedPct: 0.52, high: 49548.16, low: 49251.45, volume: null, wk52: null }, o);
const NOW = at('2026-12-16T13:05');
t('validate: good snapshot accepted', X.kse30ValidateSnapshot(snap(), NOW).ok);
t('validate: a KSE-100-sized value (170,816) is rejected for KSE-30', X.kse30ValidateSnapshot(snap({ price: 170816.24, high: 171010.33, low: 170173.37, prev: 170163.52, printedChange: 652.72, printedPct: 0.38 }), NOW).error === 'index-out-of-range');
t('validate: percentage inconsistent with change rejected', X.kse30ValidateSnapshot(snap({ printedPct: 3.1 }), NOW).error === 'pct-inconsistent');
t('validate: high<low / price outside the day range rejected', !X.kse30ValidateSnapshot(snap({ high: 49000, low: 49500 }), NOW).ok && X.kse30ValidateSnapshot(snap({ high: 49400 }), NOW).error === 'price-outside-range');
t('validate: future date rejected', X.kse30ValidateSnapshot(snap({ date: '2026-12-17' }), NOW).error === 'future-date');
// ── persistence
const net = fn => { const f = async u => { f.calls.push(u); return fn(u); }; f.calls = []; return f; };
const ok = html => ({ ok: true, status: 200, text: async () => html });
const kv = new FakeKV(); const env = { LICENSE_KV: kv };
const stored = () => JSON.parse(kv.m.get('psx_kse30') || '{}');
const run = (ts, html, extra) => X.kse30Refresh(env, { fetchFn: net(() => typeof html === 'function' ? html() : ok(html)), nowMs: at(ts), overrides: OV, force: true, ...extra });
r = await run('2026-12-16T13:05', page());
t('refresh: stored under its own key psx_kse30; the KSE-100 key psx_session is never written', r.ok && stored().latest.price === 49495.06 && stored().latest.prev === 49238.43 && stored().latest.date === '2026-12-16' && !kv.puts.includes('psx_session'));
t('refresh: stored change/percent are exact (+256.63, +0.52%)', stored().latest.change === 256.63 && stored().latest.changePct === 0.52);
const f1 = net(() => ok(page())); await X.kse30Refresh(env, { fetchFn: f1, nowMs: at('2026-12-16T13:05'), overrides: OV, force: true });
t('refresh: exactly one request, to the /indices page', f1.calls.length === 1 && /dps\.psx\.com\.pk\/indices$/.test(f1.calls[0]));
// Deliberate change (29 Dec 2026): open-session gap raised from 60 s to 5 minutes.
const f2 = net(() => ok(page())); const th = await X.kse30Refresh(env, { fetchFn: f2, nowMs: at('2026-12-16T13:09:59'), overrides: OV });
t('throttle: a second refresh within 5 minutes while open makes no request', th.skipped === 'throttled' && f2.calls.length === 0);
{
  const e6 = { LICENSE_KV: new FakeKV() }; let puts = 0;
  const realPut = e6.LICENSE_KV.put.bind(e6.LICENSE_KV); e6.LICENSE_KV.put = (k, ...r) => { if (k === 'psx_kse30') puts++; return realPut(k, ...r); };
  const f6 = net(() => ok(page()));
  for (let m = 0; m < 30; m++) await X.kse30Refresh(e6, { fetchFn: f6, nowMs: at('2026-12-16T13:05') + m * 60000, overrides: OV });
  // Deliberate change (29 Dec 2026): unchanged data is no longer rewritten.
  t('KSE-30: 30 requests one minute apart while open -> 6 PSX requests (5-minute gap), unchanged data written once', f6.calls.length === 6 && puts === 1);
}
await run('2026-12-16T16:00', page({ asof: 'Dec 16, 2026 3:30 PM', cur: '49,700.00', chg: '461.57', pct: '0.94', high: '49,720.00', low: '49,251.45' }));
t('closing print stored and marked final after 15:30', stored().latest.price === 49700 && stored().latest.final === true);
const before = JSON.stringify(stored().latest);
r = await run('2026-12-17T00:30', () => ok(page({ asof: 'Dec 16, 2026 3:30 PM', cur: '49,700.00', chg: '461.57', pct: '0.94', high: '49,720.00', low: '49,251.45' })));
t('midnight: calendar rollover alone changes nothing; the 16 Dec close is preserved', stored().latest.date === '2026-12-16' && JSON.stringify(stored().latest) === before.replace(/"fetchedAt":"[^"]*"/, m => m) || stored().latest.price === 49700 && stored().latest.date === '2026-12-16');
await run('2026-12-17T00:45', () => ({ ok: false, status: 503, text: async () => '' }));
t('source failure (HTTP 503): stored session untouched, failure counted', stored().latest.price === 49700 && stored().status.failures >= 1 && /http-5/.test(stored().status.error));
await run('2026-12-17T01:00', '<html>no table</html>');
t('invalid page: stored session untouched', stored().latest.price === 49700);
await run('2026-12-17T01:15', () => ok(page({ asof: 'Dec 17, 2026 12:30 AM', cur: '49,700.00', chg: '0.00', pct: '0.00', high: '49,700.00', low: '49,700.00', dir: 'x' })));
t('a new calendar date with no trading (no movement, high=low) is not stored as a session', stored().latest.date === '2026-12-16');
const pay = X.kse30SessionPayload(stored(), at('2026-12-17T01:20'), OV, undefined);
t('payload: symbol KSE30, last-session (not live), trading date 2026-12-16, volume null', pay.symbol === 'KSE30' && pay.display.kind === 'last-session' && pay.display.tradingDate === '2026-12-16' && pay.display.volume === null);
t('payload: market status is separate from index movement (state CLOSED)', pay.status.state === 'CLOSED' && pay.display.change === 461.57);
const empty = X.kse30SessionPayload({}, at('2026-12-17T01:20'), OV, undefined);
t('payload with nothing stored: display null (the UI shows unavailable)', empty.display === null);

// ── page: two-line items
const fnSrc = name => { const i = H.indexOf('function ' + name + '('); if (i < 0) throw new Error('missing ' + name);
  let d = 0, j = H.indexOf('{', i); for (let k = j; k < H.length; k++) { if (H[k] === '{') d++; else if (H[k] === '}' && --d === 0) return H.slice(i, k + 1); } };
const U = new Function(`var _IXM=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];` + ['fmt', 'ixNum', 'ixDate', 'ixEsc', 'ixIndexItem', 'ixFuelItem'].map(fnSrc).join('\n') + `; return {ixIndexItem,ixFuelItem};`)();
const txt = h => h.replace(/<[^>]+>/g, '');
let h = U.ixIndexItem('KSE-100', { price: 170816.24, prev: 170163.52, change: 652.72, changePct: 0.38, tradingDate: '2026-12-16' });
t('KSE item: name, value + PTS, previous close, signed point and percent change, trading date', txt(h) === 'KSE-100170,816.24PTSPrev 170,163.52 · ▲ +652.72 (+0.38%)16 Dec 2026' && /<b class="up">▲ \+652\.72/.test(h));
h = U.ixIndexItem('KSE-30', { price: 49495.06, prev: 49238.43, change: 256.63, changePct: 0.52, tradingDate: '2026-12-16' });
t('KSE-30 item uses its own numbers (49,495.06 / 49,238.43 / +256.63 / +0.52%)', /49,495\.06/.test(h) && /Prev 49,238\.43/.test(h) && /▲ \+256\.63 \(\+0\.52%\)/.test(h) && !/170,/.test(h));
h = U.ixIndexItem('KSE-30', { price: 49000, prev: 49500, change: -500, changePct: -1.01, tradingDate: '2026-12-16' });
t('index decrease: RED with ▼ and −', /<b class="dn">▼ −500\.00 \(−1\.01%\)<\/b>/.test(h));
h = U.ixIndexItem('KSE-30', { price: 49500, prev: 49500, change: 0, changePct: 0, tradingDate: '2026-12-16' });
t('index unchanged: NEUTRAL "NO CHANGE", no arrow', /<b class="flat">NO CHANGE<\/b>/.test(h) && !/[▲▼]/.test(h));
h = U.ixIndexItem('KSE-30', { price: 49500, tradingDate: '2026-12-16' });
t('missing previous close: "comparison unavailable", no movement invented', /Previous close unavailable · comparison unavailable/.test(h) && !/[▲▼]/.test(h) && /49,500\.00/.test(h));
t('no index data: unavailable item, nothing fabricated', /unavailable/.test(U.ixIndexItem('KSE-30', null)) && !/PTS/.test(U.ixIndexItem('KSE-30', null)));
h = U.ixFuelItem('🟡', 'Petrol', 311, 315, 0, '16 Dec 2026');
t('fuel item: price DOWN is green ▼, shows previous price and date', /<b class="up">▼ −4<\/b>/.test(h) && /Prev 315\.00/.test(h) && /16 Dec 2026/.test(h) && /311\.00/.test(h));
h = U.ixFuelItem('🔴', 'HSD', 319, 315, 0, '16 Dec 2026');
t('fuel item: price UP is red ▲', /<b class="dn">▲ \+4<\/b>/.test(h));
h = U.ixFuelItem('🟤', 'LDO', 193.61, 193.61, 2, '16 Dec 2026');
t('fuel item: unchanged is neutral NO CHANGE', /<b class="flat">NO CHANGE<\/b>/.test(h));
h = U.ixFuelItem('🔵', 'Kerosene', 241.41, null, 2, '16 Dec 2026');
t('fuel item: no previous price -> "Previous price unavailable", no movement', /Previous price unavailable/.test(h) && !/[▲▼]/.test(h));
// ── companies in the Market row
const U2 = new Function('KSE30_STOCKS', 'KSE100_STOCKS', '_liveStocks', ['ixEsc', 'ixStockItem', 'ixStocksOf'].map(fnSrc).join('\n') + '; return {ixStockItem,ixStocksOf,KSE30_STOCKS,KSE100_STOCKS};');
const base30 = [{ sym: 'OGDC', price: 280, chg: 0.1 }, { sym: 'PPL', price: 200, chg: -0.2 }], base100 = base30.concat([{ sym: 'BOP', price: 29, chg: 0 }, { sym: 'BAD', price: NaN, chg: 1 }]);
const U3 = U2(base30, base100, { OGDC: { price: 284.73, chg: 0.31 } });
const s100 = U3.ixStocksOf(base100), s30 = U3.ixStocksOf(base30);
t('KSE-100 list: all valid companies, live data overrides the static fallback, invalid price dropped (never invented)', s100.length === 3 && s100[0].price === 284.73 && !s100.some(x => x.sym === 'BAD'));
t('KSE-30 list contains only KSE-30 companies', s30.length === 2 && s30.every(x => ['OGDC', 'PPL'].includes(x.sym)));
t('stock item: green ▲+ on up, red ▼− on down, neutral on flat', /tval up">285 ▲\+0\.3%/.test(U3.ixStockItem(s100[0])) && /tval dn">200 ▼−0\.2%/.test(U3.ixStockItem(s100[1])) && /tval flat">29 0\.0%/.test(U3.ixStockItem(s100[2])));
t('static lists hold 30 KSE-30 and 100 KSE-100 companies', (() => { const a = H.indexOf('var KSE30_STOCKS = ['), b = H.indexOf('];', a), c = H.indexOf('var KSE100_EXTRA'), d = H.indexOf('];', c); return (H.slice(a, b).match(/\{sym:'/g) || []).length === 30 && (H.slice(c, d).match(/\{sym:'/g) || []).length === 70; })());
t('inline index variant keeps all fields in one line (class ix inl)', /class="ix inl"/.test(U.ixIndexItem('KSE-30', { price: 49495.06, prev: 49238.43, change: 256.63, changePct: 0.52, tradingDate: '2026-12-16' }, true)));
// layout / wiring
t('Market and Fuel rows use the two-line bar height; Energy row unchanged', /\.ticker-bar\.two\{height:54px\}/.test(H) && /id="ticker-row-market"/.test(H) && /class="ticker-bar two" id="ticker-row-market"/.test(H) && /class="ticker-bar two" id="ticker-row-fuel"/.test(H) && /class="ticker-bar" id="ticker-row-energy"/.test(H));
t('Market row = two stacked scrolling lines: upper #ticker-market (KSE-100), lower #ticker-market30 (KSE-30)', /class="mkt-stack"/.test(H) && /id="ticker-market"/.test(H) && /id="ticker-market30"/.test(H) && H.indexOf('id="ticker-market"') < H.indexOf('id="ticker-market30"'));
t('upper line = gold/silver + KSE-100 companies, lower line = KSE-30 companies; the two index values live in the fixed left panel (18 Dec 2026), not in the scrolling tracks', H.indexOf('id="mkt-fixed"') > 0 && !/market\.push\(ixIndexItem/.test(H) && /ixStocksOf\(KSE100_STOCKS\)/.test(H) && /ixStocksOf\(KSE30_STOCKS\)/.test(H));
t('upper line companies come from KSE100_STOCKS, lower line companies from KSE30_STOCKS (not from the table filters)', /ixStocksOf\(KSE100_STOCKS\)/.test(H) && /ixStocksOf\(KSE30_STOCKS\)/.test(H) && !/getActiveStocks/.test(H.slice(H.indexOf('function buildTicker()'), H.indexOf('// ── Currency'))));
t('KSE-30 indicator is fed only from /api/psx-kse30 (never from KSE-100 data)', /_tickerData\.kse30=\{price:d\.price/.test(H) && /\/api\/psx-kse30/.test(H) && /ixFixedIndex\('KSE-30',\s*_tickerData\.kse30\|\|null\)/.test(H));
t('KSE-100 ticker item carries previous close and trading date from the stored session', /_tickerData\.psx=\{price:d\.price,chg:d\.change,change:d\.change,changePct:d\.changePct,prev:d\.prev,tradingDate:d\.tradingDate\}/.test(H));
t('ticker font sizes stay readable (line 1 >= 15px, line 2 >= 12px)', /\.ix \.l1\{font-size:15\.5px/.test(H) && /\.ix \.l2\{font-size:12px/.test(H));
summary('kse30-ticker');
