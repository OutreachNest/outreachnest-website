// Frontend tests for the Brent card (market.html). Runs the REAL BRENT_UI block from the page against a tiny fake DOM
// with injected fetch and a fixed clock. No jsdom, no network. Run via: sh tests_price_ext/run_all.sh
import fs from 'fs';
import { t, summary, stripSolarMarket } from './harness.mjs';
if (!process.env.BASE_MARKET || !process.env.PATCHED_MARKET) { console.error('Run via run_all.sh (needs BASE_MARKET and PATCHED_MARKET)'); process.exit(2); }
const base = fs.readFileSync(process.env.BASE_MARKET, 'utf8'), cur = stripSolarMarket(fs.readFileSync(process.env.PATCHED_MARKET, 'utf8'));
const A = cur.indexOf('// ==== BRENT_UI BEGIN'), B = cur.indexOf('// ==== BRENT_UI END ====');
t('BRENT_UI block markers present', A > 0 && B > A);
const block = cur.slice(A, B);

// ── fake DOM
class N {
  constructor(tag) { this.tag = tag; this.className = ''; this.children = []; this._t = ''; this.style = {}; }
  set textContent(v) { this._t = String(v); this.children = []; }
  get textContent() { return this._t + this.children.map(c => c.textContent).join(''); }
  appendChild(c) { this.children.push(c); return c; }
}
const flat = n => [n, ...n.children.flatMap(flat)];
const NOW = Date.parse('2026-12-15T17:30:00Z');
class FixedDate extends Date { static now() { return NOW; } constructor(...a) { if (a.length) super(...a); else super(NOW); } }
async function show(api, opts = {}) {
  const box = new N('div'); let onload = null;
  const document = { createElement: tag => new N(tag), getElementById: id => id === 'brent-body' ? box : null };
  const window = { addEventListener: (ev, fn) => { if (ev === 'load') onload = fn; } };
  const fetchFn = async url => {
    if (opts.reject) throw new Error('network');
    if (opts.status && opts.status !== 200) return { ok: false, status: opts.status, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => { if (opts.badJson) throw new Error('bad json'); return api; } };
  };
  new Function('document', 'window', 'fetch', 'Date', block)(document, window, fetchFn, FixedDate);
  onload(); await new Promise(r => setTimeout(r, 5));
  return { box, text: box.textContent, nodes: flat(box) };
}
const row = (marketDate, price) => ({ marketDate, price, unit: 'USD/bbl', source: 'S' });
const latest = (o = {}) => ({ marketDate: '2026-12-11', price: 73.55, unit: 'USD/bbl', source: 'FRED / U.S. EIA (DCOILBRENTEU) Europe Brent spot', fetchedAt: '2026-12-14T00:00:00.000Z', ageDays: 4, stale: false, ...o });
const api = (o = {}) => ({ ok: true, unit: 'USD per barrel', latest: latest(), history: [row('2026-12-11', 73.55), row('2026-12-10', 72.10)],
  status: { lastSuccess: Date.parse('2026-12-15T17:00:47Z'), lastProviderFetch: Date.parse('2026-12-15T17:00:47Z'), lastAttempt: Date.parse('2026-12-15T17:00:47Z'), sourceError: null, sheetError: null }, ...o });
const priceNode = r => r.nodes.find(n => /^\$\d/.test(n._t) && n.style.cssText && /font-size:30px/.test(n.style.cssText));

// ── 1. valid data: every required element, correct format
let r = await show(api());
t('title area data: "Europe Brent Spot" subtitle shown', /Europe Brent Spot/.test(r.text));
t('price formatted $XX.XX / bbl', /\$73\.55/.test(r.text) && /\/ bbl/.test(r.text));
t('market date shown with label (11 Dec 2026)', /Market date/.test(r.text) && /11 Dec 2026/.test(r.text));
t('source shown with label and mapped to FRED (U.S. EIA data)', /Source/.test(r.text) && /FRED \(U\.S\. EIA data\)/.test(r.text));
t('last fetched shown in PKT with label', /Last fetched/.test(r.text) && /PKT/.test(r.text) && /15 Dec 2026/.test(r.text) && /(10:00\s?(am|pm))|22:00/i.test(r.text));
t('fresh data labelled "LATEST PUBLISHED", not stale', /LATEST PUBLISHED/.test(r.text) && !/STALE/.test(r.text));
t('price uses the Gold-card accent colour (var(--yellow))', /var\(--yellow\)/.test(priceNode(r).style.cssText));
t('header row reuses Gold card classes (gold-row / gold-name)', r.nodes.some(n => n.className === 'gold-row') && r.nodes.some(n => n.className === 'gold-name'));
t('market date and fetch time are SEPARATE rows with different values', (() => {
  const md = r.nodes.find(n => n._t === 'Market date'), lf = r.nodes.find(n => n._t === 'Last fetched');
  return md && lf && /11 Dec 2026/.test(r.text.split('Market date')[1].split('Source')[0]) && /15 Dec 2026/.test(r.text.split('Last fetched')[1]) && !/15 Dec 2026/.test(r.text.split('Market date')[1].split('Source')[0]); })());
t('EIA source mapped to "Direct EIA API"', /Direct EIA API · RBRTE/.test((await show(api({ latest: latest({ source: 'EIA (api.eia.gov) spot price, Europe Brent' }) }))).text));
t('never labelled ICE Brent in the rendered card', !/\bICE\b/.test(r.text));

// ── 2. daily change from valid previous observation only
t('up move: ▲ +$1.45 (+2.01%) vs 10 Dec 2026', /▲ \+\$1\.45 \(\+2\.01%\)/.test(r.text) && /vs .*10 Dec 2026/.test(r.text) && r.nodes.some(n => n.className === 'row-change cost-up'));
let d = await show(api({ history: [row('2026-12-11', 73.55), row('2026-12-10', 75.00)] }));
t('down move: ▼ −$1.45 (−1.93%) styled dn', /▼ −\$1\.45 \(−1\.93%\)/.test(d.text) && d.nodes.some(n => n.className === 'row-change cost-dn'));
d = await show(api({ history: [row('2026-12-11', 73.55), row('2026-12-10', 73.55)] }));
t('unchanged: no arrow, neutral, $0.00 (0.00%)', /\$0\.00 \(0\.00%\)/.test(d.text) && !/[▲▼]/.test(d.text) && d.nodes.some(n => n.className === 'row-change cost-flat'));
d = await show(api({ latest: latest({ marketDate: '2026-12-14', ageDays: 1 }), history: [row('2026-12-14', 73.55), row('2026-12-11', 71.00)] }));
t('Friday -> Monday (3-day gap) is a valid previous observation', /▲ \+\$2\.55 \(\+3\.59%\)/.test(d.text) && /vs .*11 Dec 2026/.test(d.text));
d = await show(api({ history: [row('2026-12-11', 73.55), row('2026-12-04', 70)] }));
t('7-day gap is NOT used as a "daily" change', !/[▲▼]/.test(d.text) && /Daily change not available/.test(d.text) && !/vs /.test(d.text));
d = await show(api({ history: [row('2026-12-11', 73.55)] }));
t('no previous observation -> no change, honest note', !/[▲▼]/.test(d.text) && /Daily change not available/.test(d.text));
d = await show(api({ history: undefined }));
t('history missing -> no change, card still shows the price', /\$73\.55/.test(d.text) && /Daily change not available/.test(d.text));
d = await show(api({ history: [row('2026-12-11', 73.55), { marketDate: '2026-12-10', price: 0 }, row('2026-12-09', 72.00)] }));
t('invalid previous price (0) skipped; next valid one used if within gap', /▲ \+\$1\.55/.test(d.text) && /vs .*09 Dec 2026|vs .*9 Dec 2026/.test(d.text));
d = await show(api({ history: [row('2026-12-11', 73.55), { marketDate: '2026-12-10', price: NaN }, { marketDate: '2026-12-09', price: 'abc' }] }));
t('only invalid previous prices -> no change invented', !/[▲▼]/.test(d.text) && /Daily change not available/.test(d.text));
d = await show(api({ history: [row('2026-12-11', 99.99), row('2026-12-10', 72.10)] }));
t('history[0] inconsistent with latest -> change suppressed', !/[▲▼]/.test(d.text));
d = await show(api({ history: [row('2026-12-11', 73.55), row('2026-12-12', 70), row('2026-12-10', 72.10)] }));
t('future-dated history row ignored', /vs .*10 Dec 2026/.test(d.text) && /\+\$1\.45/.test(d.text));

// ── 3. stale data is identified and never shown as current
d = await show(api({ latest: latest({ marketDate: '2026-12-04', ageDays: 11, stale: true }), history: [row('2026-12-04', 73.55), row('2026-12-03', 72.10)] }));
t('stale: chip "STALE · 11 days old", not "LATEST"', /STALE · 11 days old/.test(d.text) && !/LATEST PUBLISHED/.test(d.text));
t('stale: "Last available price — not current" and explicit warning', /Last available price — not current/.test(d.text) && /Do not treat it as the current price/.test(d.text));
t('stale: price drawn muted (not the "current" accent colour)', /var\(--muted\)/.test(priceNode(d).style.cssText) && !/var\(--yellow\)/.test(priceNode(d).style.cssText));
t('stale: no daily change shown (even though history exists)', !/[▲▼]/.test(d.text) && !/Daily change not available/.test(d.text));
t('stale: market date still shown truthfully', /4 Dec 2026/.test(d.text));
d = await show(api({ latest: latest({ marketDate: '2026-11-20', ageDays: 2, stale: false }), history: [row('2026-11-20', 73.55)] }));
t('client-side guard: API says fresh but date is 25 days old -> treated as stale', /STALE/.test(d.text) && !/LATEST PUBLISHED/.test(d.text));
d = await show(api({ latest: latest({ ageDays: 2 }) }));
t('weekend/holiday lag note shown for 1-5 day old data', /not a live quote/.test(d.text));
d = await show(api({ status: { lastSuccess: Date.parse('2026-12-15T17:00:47Z'), sourceError: 'source temporarily unavailable' } }));
t('failing refresh: neutral note, last stored price still labelled with its real market date', /most recent refresh attempt failed/.test(d.text) && /11 Dec 2026/.test(d.text));
// Regression (live case 22 Dec 2026): stale price AND the latest refresh attempt failed. The card must not claim that the source has nothing newer.
const STALE_FAIL = { latest: latest({ marketDate: '2026-12-04', ageDays: 11, stale: true }), history: [row('2026-12-04', 73.55), row('2026-12-03', 72.10)], status: { lastSuccess: Date.parse('2026-12-05T10:00:00Z'), sourceError: 'source temporarily unavailable' } };
d = await show(api(STALE_FAIL));
t('stale + failed refresh: says the refresh failed and a newer observation may exist', /most recent refresh attempt also failed/.test(d.text) && /newer observation may exist/.test(d.text));
t('stale + failed refresh: does NOT claim the source has not published a newer one', !/has not published a newer one/.test(d.text));
t('stale + failed refresh: stale chip, "not current" label, warning and real market date are all kept', /STALE · 11 days old/.test(d.text) && /Last available price — not current/.test(d.text) && /Do not treat it as the current price/.test(d.text) && /4 Dec 2026/.test(d.text));
t('stale + failed refresh: no new price, no fetch time used as the market date', !/\$7[0-9]\.\d\d.*\$7[0-9]\.\d\d/.test(d.text.slice(0, 40)) && /Market date[\s\S]*4 Dec 2026/.test(d.text) && !/Market date[^A-Za-z]*05 Dec/.test(d.text));
d = await show(api({ ...STALE_FAIL, status: { lastSuccess: Date.parse('2026-12-05T10:00:00Z'), sourceError: null } }));
t('stale, refresh healthy: original wording kept (source genuinely has nothing newer)', /has not published a newer one/.test(d.text) && !/also failed/.test(d.text));

// ── 4. no valid price -> "Data temporarily unavailable" (and never $0.00)
const bad = [
  ['latest null (no data yet)', api({ latest: null, history: [] })],
  ['ok:false', api({ ok: false })],
  ['price 0', api({ latest: latest({ price: 0 }) })],
  ['price negative', api({ latest: latest({ price: -5 }) })],
  ['price NaN', api({ latest: latest({ price: NaN }) })],
  ['price string', api({ latest: latest({ price: '73.55' }) })],
  ['price missing', api({ latest: { marketDate: '2026-12-11', source: 'S' } })],
  ['price absurd (>=1000)', api({ latest: latest({ price: 5000 }) })],
  ['market date missing', api({ latest: latest({ marketDate: undefined }) })],
  ['market date garbage', api({ latest: latest({ marketDate: 'yesterday' }) })],
  ['market date impossible', api({ latest: latest({ marketDate: '2026-13-45' }) })],
  ['empty object', {}], ['null body', null],
];
for (const [label, body] of bad) { const x = await show(body); t('unavailable: ' + label, x.text === 'Data temporarily unavailable' && !/\$/.test(x.text)); }
t('unavailable: HTTP 500', (await show(api(), { status: 500 })).text === 'Data temporarily unavailable');
t('unavailable: HTTP 403', (await show(api(), { status: 403 })).text === 'Data temporarily unavailable');
t('unavailable: network error', (await show(api(), { reject: true })).text === 'Data temporarily unavailable');
t('unavailable: invalid JSON', (await show(api(), { badJson: true })).text === 'Data temporarily unavailable');
d = await show(api({ latest: latest({ marketDate: undefined, fetchedAt: '2026-12-15T17:00:47Z' }) }));
t('fetch timestamp is NEVER promoted to market date (unavailable instead)', d.text === 'Data temporarily unavailable');

// ── 5. fetch-time handling
d = await show(api({ status: { sourceError: null } }));
t('no lastSuccess: falls back to the record fetch time (14 Dec 2026, PKT), labelled First fetched', /First fetched/.test(d.text) && /14 Dec 2026/.test(d.text) && /PKT/.test(d.text));
d = await show(api({ status: {}, latest: latest({ fetchedAt: 'not a date' }) }));
t('no usable fetch time anywhere: "Not available", nothing fabricated', /Last fetched\s*Not available/.test(d.text.replace(/\s+/g, ' ').replace('Last fetchedNot available', 'Last fetched Not available')) || /Not available/.test(d.text));
d = await show(api({ latest: latest({ source: '<img src=x onerror=alert(1)>' }) }));
t('unrecognised or hostile source text is never shown', !/<img|onerror/.test(d.text) && /source not recognised/.test(d.text));

// ── 6. static markup and safety
t('block never uses innerHTML / insertAdjacentHTML / document.write', !/innerHTML|insertAdjacentHTML|document\.write/.test(block));
const card = cur.slice(cur.indexOf('<div class="card" id="brent-card">'), cur.indexOf('<!-- Gold & Silver -->'));
t('card title is "🛢️ Brent Crude Oil" with USD / bbl badge', /<div class="card-title">🛢️ Brent Crude Oil <span class="badge-src">USD \/ bbl<\/span><\/div>/.test(card));
t('card text says spot, NOT ICE Brent futures; ICE only appears in a negation', /not an ICE Brent futures quote/.test(card) && (card.match(/ICE Brent/g) || []).length === 1);
t('card explains Market date vs Last fetched', /Market date<\/strong> is the trading day/.test(card) && /Last fetched<\/strong> is when this site last retrieved/.test(card));
t('card keeps id="brent-body" loader placeholder', /id="brent-body"><div class="loading"><\/div>/.test(card));

// ── 7. no regression: only the Brent card, the old Brent loader and its listener changed
const idx = (s, x) => { const i = s.indexOf(x); if (i < 0) throw new Error('missing ' + x); return i; };
const bCardS = idx(base, '    <!-- Brent crude'), bGold = idx(base, '    <!-- Gold & Silver -->');
const cCardS = idx(cur, '    <!-- Brent crude'), cGold = idx(cur, '    <!-- Gold & Silver -->');
const bIife = idx(base, '// ── LPG consumer'), cIife = idx(cur, '// ── LPG consumer');
// Colour/layout work (market-layout-and-colors) intentionally touches CSS and the movement colouring code, so the old whole-page
// byte-identity checks are narrowed to what must NEVER change: the page markup before the Brent card, and all data loaders.
const bodyOf = (s, end) => s.slice(idx(s, '<body'), end);
// The ticker block (<div class="ticker-wrap"> … </div> before <!-- HERO -->) is redesigned on purpose (two-row energy ticker): compare everything else.
const noTicker = h => { const a = h.indexOf('<!-- TICKER'), b = h.indexOf('<!-- HERO -->'); return (h.slice(0, a) + h.slice(b)).replace(/ aria-label="[^"]*"/g, ''); };
t('page markup from <body> to the Brent card is unchanged apart from the redesigned ticker (header, exchange rates, fuel, LPG card)', noTicker(bodyOf(base, bCardS)).replace('Next refresh in 2:00', 'Next refresh in 5:00') === noTicker(bodyOf(cur, cCardS)));   // deliberate (30 Dec 2026): page reload is 5 minutes
// Deliberate change (30 Dec 2026): the three PSX loaders call fetch through psxJson (one request per 5 minutes). Same URLs, same order;
// psxJson is read as fetch here so the URL comparison stays exact. Behaviour is covered by test_psx_refresh.mjs.
const fetches = s => (s.replace(/psxJson\('/g, "fetch('").match(/fetch\(['"][^'"]+['"]/g) || []).join('|');
// Deliberate change: the KSE-100 panel now reads one stored-session endpoint (/api/psx-session) instead of the live /api/psx + client-side stooq fallback.
// Deliberate change: the Market ticker also reads the stored KSE-30 session (/api/psx-kse30), fetched right after the KSE-100 panel loader.
const psxSwap = list => list.replace("fetch('/api/psx'|fetch('https://stooq.com/q/l/?s=%5Ekse100&f=sd2t2ohlcvn'", "fetch('/api/psx-session'|fetch('/api/psx-kse30'");
// Deliberate change (Phase A): the solar editor no longer calls the write routes with literal fetch('/api/solar-update'|'/api/solar-delete') URLs; it restores a server session via
// fetch('/api/verifier-session') and sends writes through one helper (sadmApi, variable path) and refreshes the board through one helper (sadmReloadSolar). Covered by test_solar_admin_security.mjs.
const phaseASolar = list => list.replace("fetch('/api/solar-update'|", "fetch('/api/verifier-session'|").replace("|fetch('/api/solar-delete'", '').replace("fetch('/api/verifier-session'|fetch('/api/solar'|fetch('/api/solar'|", "fetch('/api/verifier-session'|fetch('/api/solar'|");   // the two identical post-write /api/solar refreshes (save + delete) are now one helper, sadmReloadSolar
t('every data endpoint fetched by the page is unchanged except the KSE-100 panel and the Phase A solar editor (same fetch() URLs, same order)', phaseASolar(psxSwap(fetches(base))) === fetches(cur).replace("|fetch('/api/solar-auto/status'", ''));   // deliberate: admin-only Automatic Updates status (solar price manager)
const bEnd = idx(base, 'loadLpgConsumer();loadBrent();});\n})();\n') + 'loadLpgConsumer();loadBrent();});\n})();\n'.length;
const cEnd = idx(cur, '// ==== BRENT_UI END ====\n') + '// ==== BRENT_UI END ====\n'.length;
t('everything after the Brent script (rest of page) is byte-identical', base.slice(bEnd) === cur.slice(cEnd));
const lpgFn = (s, end) => s.slice(idx(s, '  function loadLpgConsumer(){'), idx(s, end));
// Only deliberate difference: the empty-state shows the server's explanation (d.message) instead of a fixed sentence.
const lpgBase = lpgFn(base, '  function loadBrent(){').replace("fail(box,'Consumer price not yet verified for this month. Last verified value will appear here once the OGRA notification is confirmed.')", "fail(box,(d&&d.message)||'No verified LPG consumer price is currently available.')");
// 18 Dec 2026 (intentional): the loader additionally renders status==='superseded'. The comparison stays EXACT: HEAD loader + exactly these approved edits must equal the current loader, byte for byte.
const HEADL = "      var l=d.latest;\n      box.appendChild(row('🟠 LPG (consumer)',num(l.pricePerKg,2),'Rs./kg','Effective '+l.effective+' · '+l.source+(l.reference?' · Ref '+l.reference:'')));";
const NEWL = "      var l=d.latest,old=d.status==='last-recorded';\n      if(old)box.appendChild(row('⚠ Last recorded OGRA consumer price (not current)','','','No newer consumer price is on record. Press reports say OGRA stopped notifying consumer prices from '+((d.policy&&d.policy.since)||'1 Dec 2026')+', but this has not been verified against the original OGRA notification.'));\n      box.appendChild(row(old?'🟠 LPG (last recorded, consumer)':'🟠 LPG (consumer)',num(l.pricePerKg,2),'Rs./kg','Effective '+l.effective+' · '+l.source+(l.reference?' · Ref '+l.reference:'')));";
const lpgApproved = lpgBase.replace(HEADL, NEWL);
t('LPG consumer loader is byte-identical to HEAD except the empty-state message and the approved last-recorded-status rendering', lpgApproved !== lpgBase && lpgApproved === lpgFn(cur, "  window.addEventListener('load',function(){loadLpgConsumer();});"));
// ── backup-source indicator and FRED API attribution
{
  const b = await show(api({ status: { lastSuccess: 1, lastAttempt: 1, sourceError: null, sheetError: null, backup: true } }));
  t('backup refresh is clearly indicated', /Backup source in use/.test(b.text));
  const s = await show(api({ latest: latest({ marketDate: '2026-12-01', stale: true }), history: [row('2026-12-01', 73.55)], status: { lastSuccess: 1, lastAttempt: 1, sourceError: null, sheetError: null, backup: true } }));
  t('stale backup data makes no claim about what the source has published', /no newer price has reached this page/.test(s.text) && !/has not published/.test(s.text));
  const n = await show(api());
  t('no backup or FRED API notice on a normal refresh', !/Backup source in use|FRED® API/.test(n.text));
  const f = await show(api({ latest: latest({ source: 'FRED API / U.S. EIA (DCOILBRENTEU) Europe Brent spot' }) }));
  t('FRED API data shows the required notice and terms link', /not endorsed or certified/.test(f.text) && f.nodes.some(x => x.href === 'https://fred.stlouisfed.org/docs/api/terms_of_use.html'));
}
summary('brent-ui');
