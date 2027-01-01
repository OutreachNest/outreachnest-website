// Solar Equipment Price Board (Phase 1A): classification, status rules, rendering, placement, placeholder removal. No network; time is injected.
import crypto from 'crypto';
import fs from 'fs';
import { t, summary } from './harness.mjs';
if (!process.env.PATCHED_MARKET) { console.error('Run via run_all.sh'); process.exit(2); }
const H = fs.readFileSync(process.env.PATCHED_MARKET, 'utf8');
const a = H.indexOf('// ==== SOLAR_EQ BEGIN'), b = H.indexOf('// ==== SOLAR_EQ END ====');
t('markers present', a > 0 && b > a);
const mk = (pre = '') => new Function(pre + H.slice(a, b) + '\nreturn {seClassify,seBoard,seDay,seToday,sePriceNum,seCat,seHtml,seEsc,seMoney,seDate,seAgo,setBand:function(v){SE_PANEL_RS_PER_W=v;}};')();
const X = mk();
const NOW = Date.parse('2026-12-16T10:00:00+05:00'); // Wed 16 Dec 2026, PKT
const rec = o => Object.assign({ category: 'Panels', brand: 'BrandA', model: 'M1', specs: '550 W N-type', price: 25000, unit: 'per panel', source: 'Distributor X price list', sourceCount: 2, lastVerified: '2026-12-12', verificationStatus: 'Verified', verifier: 'Ali' }, o);
const C = (o, now) => X.seClassify(rec(o), now || NOW);

// ── Verified / Single Source
let c = C({});
t('complete record, 4 days old -> verified', c.state === 'verified' && c.rec.age === 4 && c.rec.single === false);
t('SourceCount 1 -> single source flag', C({ sourceCount: 1 }).rec.single === true && C({ sourceCount: 1 }).state === 'verified');
t('SourceCount 3 -> not single', C({ sourceCount: '3' }).rec.single === false);
t('verified today (age 0)', C({ lastVerified: '2026-12-16' }).rec.age === 0);
// ── 14-day boundary (PKT calendar days)
t('day 14 is still current (verified)', C({ lastVerified: '2026-12-02' }).state === 'verified' && C({ lastVerified: '2026-12-02' }).rec.age === 14);
t('day 15 is stale', C({ lastVerified: '2026-12-01' }).state === 'stale' && C({ lastVerified: '2026-12-01' }).rec.age === 15);
t('stale record keeps its data (never deleted)', C({ lastVerified: '2026-11-26' }).rec.price === 25000);
t('stale + single source keeps single flag', C({ lastVerified: '2026-11-26', sourceCount: 1 }).rec.single === true);
t('PKT midnight: 23:59 PKT 16 Dec still 16 Dec', X.seToday(Date.parse('2026-12-16T23:59:00+05:00')) === X.seDay('2026-12-16'));
t('PKT midnight: 00:01 PKT 17 Dec is 17 Dec', X.seToday(Date.parse('2026-12-17T00:01:00+05:00')) === X.seDay('2026-12-17'));
t('19:30 UTC on 16 Dec is already 17 Dec in PKT', X.seToday(Date.parse('2026-12-16T19:30:00Z')) === X.seDay('2026-12-17'));
// ── Unverified (hidden): every required field, bad values, expired/invalid dates
for (const f of ['brand', 'model', 'specs', 'unit', 'source', 'verifier', 'category', 'price', 'sourceCount', 'lastVerified', 'verificationStatus']) {
  t('missing ' + f + ' -> unverified', C({ [f]: '' }).state === 'unverified' && X.seClassify((() => { const r = rec({}); delete r[f]; return r; })(), NOW).state === 'unverified');
}
t('whitespace-only brand -> unverified', C({ brand: '   ' }).state === 'unverified');
t('status "Pending" -> unverified', C({ verificationStatus: 'Pending' }).state === 'unverified');
t('status "Unverified" -> unverified', C({ verificationStatus: 'Unverified' }).state === 'unverified');
t('status case-insensitive "verified"', C({ verificationStatus: 'verified' }).state === 'verified');
t('price 0 / negative / text / NaN-like -> unverified', [0, -5, 'abc', 'Rs 25000', '', null, NaN, Infinity, '1e5', '25 000'].every(p => C({ price: p }).state === 'unverified'));
t('price "25,000" parses to 25000', C({ price: '25,000' }).rec.price === 25000 && C({ price: '25000.5' }).rec.price === 25000.5);
t('price over 1e9 rejected', C({ price: 2e9 }).state === 'unverified');
t('sourceCount 0 / -1 / 1.5 / text -> unverified', [0, -1, 1.5, 'two', 'x'].every(v => C({ sourceCount: v }).state === 'unverified'));
t('invalid date strings -> unverified', ['12/12/2026', '2026-13-01', '2026-02-30', 'yesterday', '2026-1-5', '20261212'].every(d => C({ lastVerified: d }).state === 'unverified'));
t('future verification date -> unverified (cannot be current)', C({ lastVerified: '2026-12-17' }).state === 'unverified');
t('unknown category -> unverified', C({ category: 'Cables' }).state === 'unverified');
t('legacy record (name/price/unit only) -> unverified', X.seClassify({ category: 'Panels', name: 'Longi 550W Mono PERC', price: 38500, unit: 'per panel' }, NOW).state === 'unverified');
t('legacy wattage-only record ("550W", price) -> unverified', X.seClassify({ category: 'Panels', name: '550W', price: 15400, unit: 'per panel', UpdatedAt: '2026-12-10' }, NOW).state === 'unverified');
t('null / string / array items do not throw', [null, undefined, 'x', 5, [], {}].every(v => X.seClassify(v, NOW).state === 'unverified'));
// ── header aliases from a Sheet
const sheet = { Category: 'Batteries', Brand: 'B', Model: 'Q', Specifications: '5 kWh LiFePO4', Price: '380,000', Unit: 'per unit', Source: 'Dealer quote', 'Source Count': 1, 'Last Verified': '2026-12-15', 'Verification Status': 'Verified', 'Verified By': 'Ali' };
t('Sheet-style headers (spaces/capitals) map correctly', X.seClassify(sheet, NOW).state === 'verified' && X.seClassify(sheet, NOW).rec.cat === 'batteries');
t('category aliases', X.seCat('Panels') === 'panels' && X.seCat('panel') === 'panels' && X.seCat('Inverters') === 'inverters' && X.seCat('Battery') === 'batteries' && X.seCat('Batteries') === 'batteries' && X.seCat('x') === null);
// ── sanity band (disabled by default; applies only when the owner sets it)
t('band not enforced by default', C({ price: 1 }).state === 'verified');
const Y = mk(); Y.setBand({ min: 20, max: 80 });
t('band enforced when set: in-band ok, out-of-band hidden, no wattage hidden', Y.seClassify(rec({ price: 27500 }), NOW).state === 'verified' && Y.seClassify(rec({ price: 5500 }), NOW).state === 'unverified' && Y.seClassify(rec({ specs: 'N-type' }), NOW).state === 'unverified');
// ── board assembly
const items = [
  rec({ brand: 'B', model: 'Z' }), rec({ brand: 'A', model: 'Y' }), rec({ brand: 'C', model: 'S', lastVerified: '2026-11-20' }),
  rec({ brand: 'U', model: 'U', verificationStatus: 'Pending' }),
  rec({ category: 'Inverters', brand: 'I', model: '5K', specs: '5 kW hybrid', unit: 'per unit' }),
  rec({ category: 'Batteries', brand: 'Q', model: 'Q1', price: '' }),
];
let bd = X.seBoard(items, NOW);
t('panels: verified first (sorted brand), stale last, unverified hidden', bd.panels.map(r => r.brand).join() === 'A,B,C' && bd.panels[2].state === 'stale');
t('inverters shown; batteries with invalid price -> none', bd.inverters.length === 1 && bd.batteries.length === 0);
t('different wattage/model never merged', X.seBoard([rec({ model: 'M1', specs: '550 W' }), rec({ model: 'M1', specs: '585 W' })], NOW).panels.length === 2);
bd = X.seBoard([rec({ price: 20000, lastVerified: '2026-12-01' }), rec({ price: 26000, lastVerified: '2026-12-12' })], NOW);
t('same exact product: latest verification wins, no averaging', bd.panels.length === 1 && bd.panels[0].price === 26000);
bd = X.seBoard([rec({ price: 20000 }), rec({ price: 26000 })], NOW);
t('same product same day with conflicting prices -> dropped (no guess)', bd.panels.length === 0);
t('same product same day with same price -> one row', X.seBoard([rec({}), rec({})], NOW).panels.length === 1);
t('non-array input -> empty board', ['x', null, {}, 5].every(v => { const r = X.seBoard(v, NOW); return !r.panels.length && !r.inverters.length && !r.batteries.length; }));
// ── rendering
const html = (items, tab, failed) => X.seHtml(X.seBoard(items, NOW), tab, failed);
let h = html([rec({}), rec({ brand: 'C', model: 'S', lastVerified: '2026-11-20', sourceCount: 1 })], 'panels', false);
t('render: table + cards, brand/model/specs/price/unit/source/date all present', ['BrandA', 'M1', '550 W N-type', 'Rs 25,000', 'per panel', 'Distributor X price list', '12 Dec 2026', '4 days ago', 'se-tbl', 'se-cards'].every(x => h.includes(x)));
t('render: VERIFIED, SINGLE SOURCE and STALE badges', h.includes('>Verified<') && h.includes('Single source') && h.includes('Stale · 26 days'));
t('render: stale row/card greyed class', (h.match(/se-r stale/g) || []).length === 1 && (h.match(/se-c stale/g) || []).length === 1);
t('render: History column reserved as "Not yet"', h.includes('>History<') && h.includes('Not yet'));
t('render: no averaging / market-price claim in the single-source note', h.includes('not a market average'));
h = html([rec({ verificationStatus: 'Pending' })], 'panels', false);
t('render: only unverified -> Unavailable, no price, no table', h.includes('Unavailable') && !h.includes('Rs ') && !h.includes('<table'));
t('render: Unavailable message names the required fields', h.includes('brand, exact model, specifications, unit, source, verifier and verification date'));
h = html([rec({})], 'inverters', false);
t('render: category without records -> Unavailable for that tab only', h.includes('No verified inverter prices'));
h = html([], 'panels', true);
t('render: fetch failure -> Unavailable with load message', h.includes('Unavailable') && h.includes('could not be loaded'));
h = html([rec({ brand: '<img src=x onerror=alert(1)>', model: '"><script>1</script>' })], 'panels', false);
t('render: HTML in data is escaped', !h.includes('<img') && !h.includes('<script') && h.includes('&lt;img'));
t('render: three tabs, active tab marked', (html([], 'batteries', false).match(/class="se-tab[ "]/g) || []).length === 3 && html([], 'batteries', false).includes('se-tab on" role="tab" aria-selected="true" onclick="seSetTab(\'batteries\')"'));
t('render: no non-verified price appears even for unverified-with-price rows', !html([rec({ verificationStatus: 'Pending', price: 99999 })], 'panels', false).includes('99,999'));
t('formatting helpers', X.seMoney(380000) === 'Rs 380,000' && X.seMoney(1234.5) === 'Rs 1234.50' && X.seDate(X.seDay('2026-12-02')) === '2 Dec 2026' && X.seAgo(0) === 'today' && X.seAgo(1) === '1 day ago' && X.seAgo(9) === '9 days ago');
// ── page wiring
t('no hardcoded placeholder prices remain (the admin form\'s input hint text is not data and is excluded)', !/Longi 550W Mono PERC|Jinko 540W|Canadian Solar 580W|Local Brand 400W|Growatt 5kW Hybrid|Solis 8kW|Fronius Primo|Tesla\/NOYA|PV Star 3kW|AGS 200Ah|Phoenix 150Ah|BYD LiFePO4|Pylontech US|Local Lithium 100Ah/.test(H.replace('placeholder="e.g. Longi 550W Mono PERC"', '')));
t('SOLAR default is an empty structure (15 placeholders removed)', /var SOLAR=\{panels:\[\],inverters:\[\],batteries:\[\],others:\[\],allItems:\[\],source:'none',updatedAt:null\};/.test(H));
t('renderSolarTicker() kept and delegates to renderSolarEquipment()', /function renderSolarTicker\(\)\{ if\(typeof renderSolarEquipment==='function'\) renderSolarEquipment\(\); \}/.test(H));
t('admin editor still calls renderSolarTicker (integration point preserved) 2x', (H.match(/if\(typeof renderSolarTicker==='function'\) renderSolarTicker\(\);/g) || []).length >= 2);
t('board reads only SOLAR.allItems (not panels/inverters/batteries arrays)', /seBoard\(\(typeof SOLAR!=='undefined'&&SOLAR&&SOLAR\.allItems\)\?SOLAR\.allItems:\[\]/.test(H));
const iTick = H.indexOf('<div class="ticker-wrap">'), iEnd = H.indexOf('<section class="se-board"'), iHero = H.indexOf('<!-- HERO -->');
t('board sits directly after the ticker block and before the hero', iTick > 0 && iEnd > iTick && iHero > iEnd && /<\/div>\s*\n\s*<!-- SOLAR EQUIPMENT PRICE BOARD/.test(H.slice(iEnd - 400, iEnd + 60)) && !H.slice(H.indexOf('id="ticker-energy"'), iEnd).includes('<section'));
t('commit 32ee898 changes preserved: no solar ticker row/speedMap entry restored', !H.includes('id="ticker-solar"') && !/'ticker-solar'\s*:/.test(H) && !H.includes('id="solar-live-dot"'));
t('NASA solar card, LPG card, Brent history card, energy row, KSE rows still present', ['id="solar-card"', 'id="ticker-energy"', 'id="brent-history-body"', 'LPG Consumer Price (OGRA)', 'id="ticker-market"', 'id="ticker-market30"'].every(x => H.includes(x)));
t('loader renders on failure and on empty data (no silent blank board)', (H.match(/_seLoaded=true/g) || []).length === 2);
// ── verifier: NON-EMPTY only (documented limitation; authorization is Phase 1B)
t('verifier: any non-empty text is accepted by Phase 1A (this is NOT authorization)', ['Ali', 'x', 'somebody else', 'N/A'].every(v => C({ verifier: v }).state === 'verified'));
t('verifier: authorization limitation is documented next to seClassify()', /AUTHORIZATION NOTE: the verifier field is only checked for being NON-EMPTY[\s\S]{0,400}Phase 1B authorization system/.test(H) && H.indexOf('AUTHORIZATION NOTE') < H.indexOf('function seClassify'));
// ── isolation regression: Phase 1A must not introduce or alter the fixed MARKET / KSE-100 / KSE-30 redesign
if (process.env.HEAD_MARKET) {
  const B = fs.readFileSync(process.env.HEAD_MARKET, 'utf8');
  const bl = B.split('\n'), pl = H.split('\n');
  // line-multiset diff (added / removed lines relative to the committed HEAD)
  const cnt = ls => { const m = new Map(); ls.forEach(l => m.set(l, (m.get(l) || 0) + 1)); return m; };
  const cb = cnt(bl), cp = cnt(pl), added = [], removed = [];
  cp.forEach((n, l) => { const d = n - (cb.get(l) || 0); for (let i = 0; i < d; i++) added.push(l); });
  cb.forEach((n, l) => { const d = n - (cp.get(l) || 0); for (let i = 0; i < d; i++) removed.push(l); });
  // 18 Dec 2026: the fixed KSE-100/KSE-30 index panel (mkt-fixed) is an intentional, owner-requested change. The old guards are kept in SCOPED form: the ONLY
  // differences from HEAD that are tolerated are the approved fixed-panel lines/blocks below; everything else (Fuel row, Energy row, gold/silver, CSS, rendering) must stay byte-identical.
  const REDESIGN = /mkt-fixed|mkt-idx|ixFixedIndicator|KSE-100 and KSE-30 index indicators|\.mkt-stack|\.mkt-line|ticker-line-100|ticker-line-30|ixIdxLine|ixFixed/;
  const APPROVED_KSE = /mkt-fix|ixFixedIndex|ixSetFixed|ix-kse100|ix-kse30|mkt-fixed|#ticker-row-market \.ticker-label/;
  t('isolation: no added line touches the fixed MARKET / KSE redesign except the approved fixed-index panel lines', added.filter(l => REDESIGN.test(l)).length > 0 && added.filter(l => REDESIGN.test(l)).every(l => APPROVED_KSE.test(l)));
  t('isolation: no removed line touches the fixed MARKET / KSE redesign', !removed.some(l => REDESIGN.test(l)));
  const slice = (src, a, z) => { const i = src.indexOf(a), j = src.indexOf(z, i); return i < 0 || j < 0 ? null : src.slice(i, j); };
  const T1 = slice(B, '<div class="ticker-wrap">', B.includes('<!-- SOLAR EQUIPMENT PRICE BOARD') ? '<!-- SOLAR EQUIPMENT PRICE BOARD' : '<!-- HERO -->'), T2 = slice(H, '<div class="ticker-wrap">', '<!-- SOLAR EQUIPMENT PRICE BOARD');
  const T2n = T2 === null ? null : T2.replace(/<div class="mkt-fixed" id="mkt-fixed"[\s\S]*?<\/div>\s*<\/div>\s*(?=<div class="mkt-stack">)/, '');
  t('isolation: ticker markup (Market, Fuel, Energy rows) is byte-identical to HEAD once the approved mkt-fixed block is removed', T1 !== null && T2 !== null && T2n !== T2 && T1.trim() === T2n.trim());
  const F1 = slice(B, 'function buildTicker()', '// Consumer-cost movement'), F2 = slice(H, 'function buildTicker()', '// Consumer-cost movement');
  const F1x = F1 === null ? null : F1
    .replace("  var market = [];\n  market.push(ixIndexItem('KSE-100', p&&p.price?p:null, true));\n  var market30 = [ixIndexItem('KSE-30', _tickerData.kse30||null, true)];",
             "  // Indices are NOT in the scrolling tracks any more: they live in the fixed left panel (ixSetFixed), so they stay visible while companies scroll.\n  ixSetFixed();\n  var market = [];\n  var market30 = [];")
    .replace("  fillTrack('ticker-market', market);",
             "  if(!market.length)market.push('<span class=\"tna\">Market prices unavailable</span>');\n  if(!market30.length)market30.push('<span class=\"tna\">KSE-30 company prices unavailable</span>');\n  fillTrack('ticker-market', market);");
  t('isolation: buildTicker() (Fuel row, Energy hooks, gold/silver, rendering) is byte-identical to HEAD apart from the approved KSE-index move', F1 !== null && F2 !== null && F1x !== F1 && F1x === F2);
  const cssTouch = l => /^\s*\.(mkt|ix|ticker)[-\w]*|^\s*#mkt/.test(l);
  const cssB = B.split('\n').filter(cssTouch), cssH = H.split('\n').filter(cssTouch);
  t('isolation: every HEAD ticker / market / index CSS line is unchanged and in order; the only added lines are the approved .mkt-fix rules', cssH.length > cssB.length && cssH.filter(l => !/^\s*\.mkt-fix/.test(l)).join('\n') === cssB.join('\n'));
  const E1 = slice(B, '// ==== ENERGY_TICKER BEGIN', '// ==== ENERGY_TICKER END'), E2 = slice(H, '// ==== ENERGY_TICKER BEGIN', '// ==== ENERGY_TICKER END');
  // Deliberate change (Brent ticker: change rule + provider label). Only the EXACT approved text is swapped back to the
  // previous text; any other edit in these regions, including inside the helpers (pinned by hash), still fails below.
  const brentApproved = x => {
    const h0 = x.indexOf('  function brentSourceLabel(s){'), h1 = x.indexOf('  function energyItems(){');
    if (h0 < 0 || h1 < h0 || crypto.createHash('sha256').update(x.slice(h0, h1)).digest('hex') !== 'de4d5f24fe55c1a14e2b59f317a9a5c5e1c5b23ac66fedb6574009be7c6387c5') return x;
    return (x.slice(0, h0) + x.slice(h1)).replace("      var bl=b.latest,prev=brentPrev(b,Date.now());\n      out.push('\ud83d\udee2\ufe0f Brent Europe Spot <span class=\"tval neu\">'+num(bl.price,2)+'</span><span class=\"tu\">USD/bbl</span>'+(prev?move(bl.price-prev.price,2)+'<span class=\"tu\">vs '+esc(dm(prev.marketDate))+'</span>':'')\n        +'<span class=\"tu\">\u00b7 market date '+esc(dmy(bl.marketDate))+' \u00b7 '+esc(brentSourceLabel(bl.source))+'</span>'+(bl.stale?'<span class=\"tflag\">STALE</span>':''));\n    }\n", () => "      var bl=b.latest,prev=b.history&&b.history[1]&&isFinite(b.history[1].price)?b.history[1].price:null;\n      out.push('\ud83d\udee2\ufe0f Brent Europe Spot <span class=\"tval neu\">'+num(bl.price,2)+'</span><span class=\"tu\">USD/bbl</span>'+(prev!==null?move(bl.price-prev,2):'')\n        +'<span class=\"tu\">\u00b7 market date '+esc(dmy(bl.marketDate))+' \u00b7 EIA RBRTE</span>'+(bl.stale?'<span class=\"tflag\">STALE</span>':''));\n    }\n");
  };
  const E2a = E2 === null ? null : brentApproved(E2);
  const eL = x => x.split('\n'), eAdd = eL(E2a).filter(l => !eL(E1).includes(l)), eRem = eL(E1).filter(l => !eL(E2a).includes(l));
  const GET_NEW = "    fetch(url).then(function(r){if(!r.ok)throw 0;return r.json();}).then(function(d){ST[key]=d&&d.ok?d:(ST[key]||null);},function(){ST[key]=(ST[key]||null);}).then(function(){window.renderEnergyTicker();if(key==='solar')renderSolarCard();});";
  t('isolation: Energy ticker block differs from HEAD only in the LPG consumer lines and the exact approved last-valid-retention line in get() (Brent and solar-irradiation rows untouched)', E1 !== null && E2 !== null && eRem.every(l => /LPG Consumer|ST\[key\]=d&&d\.ok\?d:null/.test(l)) && eAdd.filter(l => l.trim() !== '}' && l !== GET_NEW).every(l => /lpgNoPriceText|lpgPolicyTail|Dated, explicit|var po=|verified===true|no OGRA consumer price on record|LPG Consumer|last-recorded/.test(l)) && eAdd.includes(GET_NEW) && eAdd.filter(l => l.trim() === '}').length <= 2);
  const L1 = slice(B, 'function loadKSE30()', 'loadKSE30();'), L2 = slice(H, 'function loadKSE30()', '// ==== SOLAR_EQ BEGIN');
  // Deliberate change (30 Dec 2026): only the request line differs (psxJson, one request per 5 minutes; see test_psx_refresh.mjs).
  const psxLine = x => x && x.replace("fetch('/api/psx-kse30').then(function(r){if(!r.ok)throw new Error('http');return r.json();})", "psxJson('/api/psx-kse30',function(p){return p&&p.ok;})").replace(/loadKSE30\(\);\s*setInterval\(loadKSE30,300000\);[\s\S]*$/, '');
  const body = x => x && x.split('\npsxEvery(')[0].trim();
  t('isolation: loadKSE30() is byte-identical to HEAD apart from its request line', L1 !== null && body(psxLine(L1)) === body(L2));
}
summary('solar equipment board');
