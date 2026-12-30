// Market page: (1) Solar board data contract / unverified listing, (2) fixed KSE-100 / KSE-30 indicators, (3) LPG consumer status. No real network.
import fs from 'fs';
import { FakeKV, t, summary } from './harness.mjs';
if (!process.env.PATCHED_WORKER || !process.env.PATCHED_MARKET) { console.error('Run via run_all.sh'); process.exit(2); }
const H = fs.readFileSync(process.env.PATCHED_MARKET, 'utf8'), WSRC = fs.readFileSync(process.env.PATCHED_WORKER, 'utf8');
const NEW = (await import(process.env.PATCHED_WORKER)).default;
const ORIGIN = 'https://getoutreachnest.com', ctx = { waitUntil() {} };
const req = (p, o = {}) => new Request(ORIGIN + p, { ...o, headers: { Referer: ORIGIN + '/market', ...(o.headers || {}) } });
const mkEnv = kv => ({ LICENSE_KV: kv, SESSION_SECRET: 's', ADMIN_PASS: 'x', APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs', ASSETS: { fetch: async () => new Response('asset') } });
let sheetReply = null, sheetThrows = false;
globalThis.fetch = async (u) => { u = String(u); if (u.startsWith('https://script.test')) { if (sheetThrows) throw new Error('down'); return new Response(JSON.stringify(sheetReply)); } throw new Error('network blocked in test: ' + u.split('?')[0]); };
const getJson = async (env, p) => { const r = await NEW.fetch(req(p), env, ctx); return { s: r.status, b: await r.json() }; };

// ───────────────────────── 1. SOLAR: Worker data contract
const legacyRow = (n, cat, price, unit, upd) => ({ sheetRow: 2, category: cat, name: n, price, unit, updatedAt: upd });
const DATESTR = 'Thu Dec 03 2026 00:00:00 GMT+0500 (Pakistan Standard Time)';
sheetReply = { ok: true, count: 3, items: [legacyRow('Longi 550W Mono PERC', 'Panels', 28500, 'per panel', DATESTR), legacyRow('Solis 5kW Hybrid', 'Inverters', 85000, 'per unit', DATESTR), legacyRow('BYD B-Box 5kWh', 'Batteries', 130000, 'per unit', '')], groups: {} };
let kv = new FakeKV(), env = mkEnv(kv), r = await getJson(env, '/api/solar');
// 21 Dec 2026 (intentional): the PUBLIC response is verified-only. Sheet rows without evidence fields are never published (full coverage in test_solar_public_filter.mjs).
t('solar: public contract 2, source google-sheet, all response keys intact', r.s === 200 && r.b.source === 'google-sheet' && r.b.contract === 2 && ['panels', 'inverters', 'batteries', 'others', 'allItems', 'groups', 'source', 'contract', 'updatedAt'].every(k => k in r.b));
t('solar: public response hides evidence-less Sheet rows (no prices, no names, no sheetRow)', r.b.allItems.length === 0 && r.b.panels.length === 0 && r.b.inverters.length === 0 && r.b.batteries.length === 0 && !/Longi|28500|85000|130000|sheetRow/.test(JSON.stringify(r.b)));
// new-format (evidence) rows pass through with every field intact (Date-string updatedAt is still normalised to the ISO PKT day)
const ev = { sheetRow: 7, category: 'Panels', brand: 'BrandA', model: 'M1', specs: '550 W', price: 25000, unit: 'per panel', source: 'X list', sourceCount: 2, lastVerified: '2026-12-12', verificationStatus: 'Verified', verifiedBy: 'Ali', updatedAt: DATESTR, solarSchema: 2 };
sheetReply = { ok: true, items: [ev, legacyRow('Longi 550W Mono PERC', 'Panels', 28500, 'per panel', DATESTR)] };
await env.LICENSE_KV.delete('solar_prices');   // the Sheet changed: skip the 60s public copy
r = await getJson(env, '/api/solar');
t('solar: new-format row keeps brand/model/specs/source/count/date/status/verifier unchanged; unverified row beside it is dropped', r.b.allItems.length === 1 && r.b.allItems[0].verifiedBy === 'withheld' && ['brand', 'model', 'specs', 'source', 'sourceCount', 'lastVerified', 'verificationStatus', 'price', 'unit', 'category'].every(k => r.b.allItems[0][k] === ev[k]));
t('solar: Date-string updatedAt normalised to ISO PKT day (2026-12-03); top-level updatedAt is the newest real ISO day; sheetRow not public', r.b.allItems[0].updatedAt === '2026-12-03' && r.b.updatedAt === '2026-12-03' && !('sheetRow' in r.b.allItems[0]));
t('solar: panels/inverters/batteries arrays still present (backward compatible)', r.b.panels.length === 1 && r.b.inverters.length === 0 && r.b.batteries.length === 0);
// KV fallback when the Sheet is empty / down
kv = new FakeKV(); env = mkEnv(kv);
sheetReply = { ok: true, items: [] };
r = await getJson(env, '/api/solar');
t('solar: empty Sheet + empty KV -> source "unavailable", NO prices (old hard-coded fallback list is gone)', r.b.source === 'unavailable' && r.b.allItems.length === 0 && r.b.panels.length === 0 && !JSON.stringify(r.b).includes('Longi'));
await kv.put('solar_prices', JSON.stringify({ panels: [{ name: 'Old Panel', price: 1111, unit: 'per panel', updatedAt: 'Thu Dec 03 2026 00:00:00 GMT+0500' }], inverters: [], batteries: [] }));
r = await getJson(env, '/api/solar');
t('solar: empty Sheet + KV copy without evidence (old shape) -> kv-cache served, but its unverified price is NOT public', r.b.source === 'kv-cache' && r.b.allItems.length === 0 && r.b.panels.length === 0 && !/Old Panel|1111/.test(JSON.stringify(r.b)));
sheetThrows = true; r = await getJson(env, '/api/solar'); sheetThrows = false;
t('solar: Sheet failure -> KV copy, still 200', r.s === 200 && r.b.source === 'kv-cache');
t('solar: cron no longer mixes hard-coded default prices into KV', !/PANEL_DEFAULTS|INVERTER_DEFAULTS|BATTERY_DEFAULTS/.test(WSRC));
t('solar: hard-coded SOLAR_FALLBACK price list removed from the route', !/SOLAR_FALLBACK/.test(WSRC));
// admin update refresh: the write handler still clears the Worker KV copy, and /api/solar reads the Sheet on every request (no-store)
t('solar: write handler still invalidates solar_prices (admin edits refresh the board)', /env\.LICENSE_KV\.delete\('solar_prices'\)/.test(WSRC));
{ const rr = await NEW.fetch(req('/api/solar'), env, ctx); t('solar: response is Cache-Control no-store', /no-store/.test(rr.headers.get('Cache-Control') || '')); }
{ const rr = await NEW.fetch(new Request(ORIGIN + '/api/solar'), env, ctx); t('solar: same-origin Referer still required (403 without)', rr.status === 403); }

// ───────────────────────── 1b. SOLAR: page (verified vs unverified)
const a = H.indexOf('// ==== SOLAR_EQ BEGIN'), b = H.indexOf('// ==== SOLAR_EQ END ====');
const X = new Function(H.slice(a, b) + '\nreturn {seClassify,seBoard,seLegacy,seLegacyHtml,seHtml,seAnyDay,setShow:function(v){SE_SHOW_UNVERIFIED=v;}};')();
const NOW = Date.parse('2026-12-18T10:00:00+05:00');
const lg = (n, c, p, u, d) => ({ category: c, name: n, price: p, unit: u, updatedAt: d });
let items = [lg('Longi 550W Mono PERC', 'Panels', 28500, 'per panel', '2026-12-03'), lg('Solis 5kW Hybrid', 'Inverters', 85000, 'per unit', DATESTR), lg('BYD B-Box', 'Batteries', 130000, 'per unit', '')];
t('page: public default is SE_SHOW_UNVERIFIED=false and the unverified seed-style rows produce NO public listing', /var SE_SHOW_UNVERIFIED=false;/.test(H) && X.seLegacy(items, NOW).panels.length + X.seLegacy(items, NOW).inverters.length + X.seLegacy(items, NOW).batteries.length === 0);
{ const pub = X.seHtml(X.seBoard(items, NOW), 'panels', false, X.seLegacy(items, NOW)); t('page: default render of the nine-style legacy rows shows Unavailable, no price, no Unverified section', /Unavailable/.test(pub) && !/Rs /.test(pub) && !/Unverified listings/.test(pub)); }
{ const ver = { category: 'Panels', brand: 'A', model: 'M', specs: '550 W', price: 30000, unit: 'per panel', source: 'Shop X', sourceCount: 1, lastVerified: '2026-12-17', status: 'Verified', verifiedBy: 'Reviewer' }; const hv = X.seHtml(X.seBoard([ver].concat(items), NOW), 'panels', false, X.seLegacy([ver].concat(items), NOW)); t('page: with the flag OFF a complete verified record is still shown (Phase 1B path preserved) and legacy rows stay hidden', /Rs 30,000/.test(hv) && !/Rs 28,500/.test(hv) && !/Unverified listings/.test(hv)); }
X.setShow(true);   // the tests below exercise the optional Unverified section itself (owner-enabled mode)
let bd = X.seBoard(items, NOW), lgc = X.seLegacy(items, NOW);
t('page: legacy rows never enter the VERIFIED board', bd.panels.length + bd.inverters.length + bd.batteries.length === 0);
t('page: legacy rows are listed per category as Unverified with their real price and unit', lgc.panels.length === 1 && lgc.panels[0].price === 28500 && lgc.inverters.length === 1 && lgc.batteries.length === 1);
t('page: Date-string and ISO dates both resolve to the real day; missing date -> null (not invented)', lgc.panels[0].day === X.seAnyDay('2026-12-03') && lgc.inverters[0].day === X.seAnyDay('2026-12-03') && lgc.batteries[0].day === null);
let html = X.seHtml(bd, 'panels', false, lgc);
t('page: panel tab shows "Unverified" label + explanation + the real price, never a "Verified" pill', /Unverified listings/.test(html) && /Rs 28,500/.test(html) && /not verified/.test(html) && !/se-pill v/.test(html) && !/>Verified</.test(html));
t('page: stale unverified (>14 days) is flagged Stale with its age', /Stale · 15 days/.test(X.seHtml(bd, 'panels', false, X.seLegacy([lg('Old', 'Panels', 100, 'per panel', '2026-12-03')], Date.parse('2026-12-18T10:00:00+05:00')))));
t('page: missing date renders "Date not recorded"', /Date not recorded/.test(X.seHtml(bd, 'batteries', false, lgc)));
t('page: XSS in a name is escaped', !/<img/.test(X.seHtml(bd, 'panels', false, X.seLegacy([lg('<img src=x onerror=1>', 'Panels', 100, 'per panel', '2026-12-17')], NOW))));
t('page: verified + legacy together: verified table first, unverified section after, both visible', (() => { const mix = items.concat([{ category: 'Panels', brand: 'A', model: 'M', specs: '550 W', price: 30000, unit: 'per panel', source: 'S', sourceCount: 2, lastVerified: '2026-12-16', verificationStatus: 'Verified', verifier: 'Ali' }]); const h = X.seHtml(X.seBoard(mix, NOW), 'panels', false, X.seLegacy(mix, NOW)); return h.indexOf('Rs 30,000') > 0 && h.indexOf('Rs 30,000') < h.indexOf('Unverified listings') && /se-pill v/.test(h); })());
t('page: no usable row (price 0 / no unit / unknown category) -> not listed, board says Unavailable', (() => { const bad = [lg('x', 'Panels', 0, 'per panel', ''), lg('y', 'Panels', 5, '', ''), lg('z', 'Cables', 5, 'u', '')]; const l = X.seLegacy(bad, NOW); return !l.panels.length && /Unavailable/.test(X.seHtml(X.seBoard(bad, NOW), 'panels', false, l)); })());
t('page: failed load never shows unverified rows', !/Unverified listings/.test(X.seHtml(bd, 'panels', true, lgc)));
X.setShow(false); t('page: SE_SHOW_UNVERIFIED=false hides the section', X.seLegacy(items, NOW).panels.length === 0); X.setShow(true);
t('page: empty API response -> Unavailable, no prices', /Unavailable/.test(X.seHtml(X.seBoard([], NOW), 'panels', false, X.seLegacy([], NOW))) && !/Rs /.test(X.seHtml(X.seBoard([], NOW), 'panels', false, X.seLegacy([], NOW))));
t('page: render uses the legacy section (wiring)', /seHtml\(board,tab,_seFailed,legacy\)/.test(H));

// ───────────────────────── 2. KSE fixed indicators
const fnSrc = name => { const i = H.indexOf('function ' + name + '('); if (i < 0) throw new Error('missing ' + name); let d = 0; const j = H.indexOf('{', i); for (let k = j; k < H.length; k++) { if (H[k] === '{') d++; else if (H[k] === '}' && --d === 0) return H.slice(i, k + 1); } };
const els = { 'ix-kse100': { innerHTML: '' }, 'ix-kse30': { innerHTML: '' } };
const F = new Function('document', '_tickerData', `var _IXM=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];` + ['ixNum', 'ixDate', 'ixEsc', 'ixFixedIndex', 'ixSetFixed'].map(fnSrc).join('\n') + '\nreturn {ixFixedIndex,ixSetFixed};');
const TD = { psx: { price: 169085.76, change: 186.32, changePct: 0.11, prev: 168899.44, tradingDate: '2026-12-18' }, kse30: { price: 49495.06, change: 256.63, changePct: 0.52, prev: 49238.43, tradingDate: '2026-12-18' } };
const K = F({ getElementById: id => els[id] || null }, TD);
K.ixSetFixed();
const txt = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
t('KSE: KSE-100 cell shows name, actual points and signed movement', /KSE-100/.test(els['ix-kse100'].innerHTML) && /169,085\.76/.test(els['ix-kse100'].innerHTML) && /▲ \+186\.32 \(\+0\.11%\)/.test(els['ix-kse100'].innerHTML) && /class="mv up full"/.test(els['ix-kse100'].innerHTML));
t('KSE: KSE-30 cell uses its own values (49,495.06 / +256.63 / +0.52%), never KSE-100 numbers', /49,495\.06/.test(els['ix-kse30'].innerHTML) && /\+256\.63 \(\+0\.52%\)/.test(els['ix-kse30'].innerHTML) && !/169,/.test(els['ix-kse30'].innerHTML));
t('KSE: tooltip carries previous close and trading date', /title="Prev 168,899\.44 · 18 Dec 2026"/.test(els['ix-kse100'].innerHTML));
t('KSE: compact (mobile) variant: price on its own line, then "▲ points PTS" and signed % (three-line layout)', /class="cmp"/.test(els['ix-kse30'].innerHTML) && /<b class="cv">49,495\.06<\/b>/.test(els['ix-kse30'].innerHTML) && /<span class="cp"><span class="ar">▲<\/span> 256\.63 <span class="un">PTS<\/span><\/span> <span class="pc">\+0\.52%<\/span>/.test(els['ix-kse30'].innerHTML) && /\.pc::before\{content:'\('\}/.test(H) && /<span class="nm">KSE-30<\/span>/.test(els['ix-kse30'].innerHTML) && K.ixFixedIndex('KSE-30', { price: 49000, change: 0, changePct: 0, prev: 49000 }).includes('<span class="cp">0.00 <span class="un">PTS</span></span> <span class="pc">0.00%</span>') && K.ixFixedIndex('KSE-100', { price: 100, change: -5, changePct: -0.5, prev: 105 }).includes('<span class="cp"><span class="ar">▼</span> 5.00 <span class="un">PTS</span></span> <span class="pc">−0.50%</span>'));
t('KSE: <=360px rule keeps the three lines and tightens padding/sizes (320px layout)', /@media\(max-width:360px\)\{[\s\S]*?max-width:46px[\s\S]*?\.mkt-fix\{padding:0 4px\}[\s\S]*?\.mkt-fix \.nm\{font-size:10\.5px\}\.mkt-fix \.cmp \.cv\{font-size:10\.5px\}\.mkt-fix \.cmp \.mv\{font-size:7\.5px\}/.test(H));
const dn = K.ixFixedIndex('KSE-30', { price: 49000, change: -500, changePct: -1.01, prev: 49500, tradingDate: '2026-12-18' });
t('KSE: decrease is red ▼ −', /mv dn full">▼ −500\.00 \(−1\.01%\)/.test(dn));
t('KSE: unchanged -> NO CHANGE neutral', /flat full">NO CHANGE/.test(K.ixFixedIndex('KSE-30', { price: 49000, change: 0, changePct: 0, prev: 49000 })));
t('KSE: no data -> "unavailable", nothing fabricated', /unavailable/.test(K.ixFixedIndex('KSE-30', null)) && !/PTS/.test(K.ixFixedIndex('KSE-30', null)));
t('KSE: price but no previous close -> "change n/a", no movement invented', /change n\/a/.test(K.ixFixedIndex('KSE-30', { price: 49000 })) && !/[▲▼]/.test(K.ixFixedIndex('KSE-30', { price: 49000 })));
// last-valid fallback: the panel is rebuilt from the retained _tickerData, so a failed refresh (which does not touch it) keeps the last values
els['ix-kse100'].innerHTML = ''; K.ixSetFixed();
t('KSE: re-render with retained data keeps the last valid values', /169,085\.76/.test(els['ix-kse100'].innerHTML));
t('KSE: failed KSE-30 refresh does not clear _tickerData (catch is a no-op, early return on bad payload)', /\}\)\.catch\(function\(\)\{\}\);\s*\}\s*psxEvery\(loadKSE30,/.test(H) && /var d=p&&p\.ok&&p\.symbol==='KSE30'\?p\.display:null;if\(!d\)return;/.test(H));
// markup / layout wiring
t('KSE: fixed panel exists in the Market bar between label and scrolling lines, KSE-100 above KSE-30', (() => { const i = H.indexOf('id="mkt-fixed"'), j = H.indexOf('id="ix-kse100"'), k = H.indexOf('id="ix-kse30"'), m = H.indexOf('class="mkt-stack"'), l = H.indexOf('class="ticker-label lbl-market"'); return l < i && i < j && j < k && k < m; })());
t('KSE: the scrolling tracks no longer contain index items (no duplicate display)', !/market\.push\(ixIndexItem/.test(H) && !/market30 = \[ixIndexItem/.test(H) && !/ixIndexItem\('KSE-/.test(H.slice(H.indexOf('function buildTicker'), H.indexOf('// ── Row 2: Pakistan Fuel'))));
t('KSE: buildTicker draws the fixed panel on every rebuild', /ixSetFixed\(\);/.test(H.slice(H.indexOf('function buildTicker'), H.indexOf('// ── Row 2: Pakistan Fuel'))));
t('KSE: fixed panel is outside the scrolled elements (tracks live only in #ticker-market / #ticker-market30)', H.indexOf('id="mkt-fixed"') < H.indexOf('id="ticker-market"') && !/id="mkt-fixed"[\s\S]{0,400}ticker-track/.test(H.slice(H.indexOf('id="mkt-fixed"'), H.indexOf('class="mkt-stack"'))));
t('KSE: CSS — fixed panel does not shrink or scroll, stays above the track (flex 0 0 auto, z-index)', /\.mkt-fixed\{flex:0 0 auto;[^}]*z-index:2\}/.test(H));
t('KSE: mobile CSS (<=600px) stacks name / value / points+% vertically, hides the long variant, label narrowed so the panel does not overlap', /@media\(max-width:600px\)\{[\s\S]*?#ticker-row-market\{height:74px\}[\s\S]*?\.mkt-fix\{flex-direction:column;align-items:flex-start;justify-content:center;gap:0;/.test(H) && /\.mkt-fix \.full,\.mkt-fix \.pt\{display:none\}/.test(H) && /\.mkt-fix \.cmp\{display:flex;flex-direction:column;align-items:flex-start\}/.test(H) && /\.mkt-fix \.cmp \.cv\{font-size:11px;font-weight:800/.test(H) && /\.mkt-fix \.cmp \.mv\{font-size:8px;font-weight:700;letter-spacing:-\.01em;white-space:nowrap/.test(H) && /#ticker-row-market \.ticker-label\{min-width:0;max-width:64px/.test(H));
t('KSE: empty company lists show an explicit unavailable item instead of a stuck "Loading…"', /Market prices unavailable/.test(H) && /KSE-30 company prices unavailable/.test(H));

// ───────────────────────── 3. LPG consumer status
const lkv = new FakeKV(), lenv = mkEnv(lkv);
r = await getJson(lenv, '/api/lpg-consumer');
t('lpg: no record -> status no-official-price, latest null, policy.since 2026-12-01 flagged verified:false and consumerPriceNotified:null (unknown) — the policy is a REPORTED claim, not a confirmed fact', r.s === 200 && r.b.latest === null && r.b.status === 'no-official-price' && r.b.policy.since === '2026-12-01' && r.b.policy.verified === false && r.b.policy.consumerPriceNotified === null && /reported/i.test(r.b.policy.claim) && /not been verified/.test(r.b.policy.basis));
t('lpg: API message says the policy change is NOT verified against the original OGRA notification (no unconditional claim)', /Press reports say/.test(r.b.message) && /NOT been verified against the original OGRA notification/.test(r.b.message) && !/Since 1 December 2026 OGRA notifies only/.test(r.b.message));
const rec = (eff, kg) => ({ effective: eff, notified: '2026-10-31', reference: 'OGRA', source: 'OGRA notification', pricePerKg: kg, cylinder11_8: Math.round(kg * 11.8 * 100) / 100, composition: 'C3/C4', verified: true });
await lkv.put('lpg_consumer_history', JSON.stringify([rec('2026-11-01', 294.08)]));
r = await getJson(lenv, '/api/lpg-consumer');
t('lpg: older record effective before 1 Dec 2026 -> status last-recorded (shown as last recorded, not current), value kept intact', r.b.status === 'last-recorded' && r.b.latest.pricePerKg === 294.08 && r.b.latest.effective === '2026-11-01');   // 294.08 is a TEST FIXTURE inside an in-memory KV, not product data
await lkv.put('lpg_consumer_history', JSON.stringify([rec('2026-12-05', 301.5), rec('2026-11-01', 294.08)]));
r = await getJson(lenv, '/api/lpg-consumer');
t('lpg: a verified record effective on/after 1 Dec 2026 -> status current', r.b.status === 'current' && r.b.latest.pricePerKg === 301.5);
t('lpg: history preserved (nothing erased by reads)', r.b.history.length === 2);
// page wiring: energy ticker text
const E = (() => { const i = H.indexOf('function lpgPolicyTail'), j = H.indexOf('function energyItems'); return H.slice(i, j); })();
t('lpg: no-price text names the date and labels the reason as a reported, unverified policy change', /no OGRA consumer price on record/.test(E) && /reported policy change since/.test(E) && /\(unverified\)/.test(E) && /dmy\(since\)/.test(E) && /po&&po\.verified===true\?'OGRA notifies only the producer price since '/.test(E));   // the unhedged wording is reachable ONLY when the Worker says verified:true
t('lpg: ticker has three states — N/A with reason, last recorded NOT CURRENT, current', /lpgNoPriceText\(l\)/.test(H) && /l\.status==='last-recorded'/.test(H) && /NOT CURRENT/.test(H) && /last recorded/.test(H) && !/SUPERSEDED/.test(H) && !/last official/i.test(H));
t('lpg: ticker no longer says the old undated "no official consumer price published"', !/no official consumer price published/.test(H));
t('lpg: a failed refresh keeps the last valid value (ST[key] retained, not set to null)', /ST\[key\]=d&&d\.ok\?d:\(ST\[key\]\|\|null\)/.test(H) && /function\(\)\{ST\[key\]=\(ST\[key\]\|\|null\);\}/.test(H));
t('lpg: card marks the old rate as last recorded / not current and says the policy change is not verified against the original notification', /Last recorded OGRA consumer price \(not current\)/.test(H) && /not been verified against the original OGRA notification/.test(H) && !/Last official consumer price/.test(H));
const lpgCode = H.slice(H.indexOf('// ==== ENERGY_TICKER BEGIN'), H.indexOf('// ==== ENERGY_TICKER END')) + H.slice(H.indexOf('function loadLpgConsumer'), H.indexOf('function loadLpgConsumer') + 4000);
t('lpg: neither the LPG ticker/card code nor the Worker hard-codes a consumer price (FUEL_HISTORY is separate historical reference data)', lpgCode.length > 1000 && !/294\.08/.test(lpgCode) && !/294\.08/.test(WSRC));
summary('market-three-fixes');
