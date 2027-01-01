// Frontend tests for the "Brent Price History" section (market.html). Runs the REAL BRENT_UI block against a tiny fake DOM.
import fs from 'fs';
import { t, summary } from './harness.mjs';
if (!process.env.PATCHED_MARKET) { console.error('Run via run_all.sh'); process.exit(2); }
const cur = fs.readFileSync(process.env.PATCHED_MARKET, 'utf8');
const A = cur.indexOf('// ==== BRENT_UI BEGIN'), B = cur.indexOf('// ==== BRENT_UI END ====');
const block = cur.slice(A, B);
class N {
  constructor(tag) { this.tag = tag; this.className = ''; this.children = []; this._t = ''; this.style = {}; }
  set textContent(v) { this._t = String(v); this.children = []; }
  get textContent() { return this._t + this.children.map(c => c.textContent).join(''); }
  appendChild(c) { this.children.push(c); return c; }
  addEventListener(ev, fn) { (this._h = this._h || {})[ev] = fn; }
  setAttribute(k, v) { (this.attrs = this.attrs || {})[k] = v; }
  click() { this._h.click(); }
}
const flat = n => [n, ...n.children.flatMap(flat)];
const NOW = Date.parse('2026-12-15T17:30:00Z');
class FixedDate extends Date { static now() { return NOW; } constructor(...a) { if (a.length) super(...a); else super(NOW); } }
let fetchCount = 0, lastUrl = null;
async function show(api, opts = {}) {
  const box = new N('div'), hbox = new N('div'); let onload = null;
  const document = { createElement: tag => new N(tag), getElementById: id => id === 'brent-body' ? box : (id === 'brent-history-body' && !opts.noHistoryBox) ? hbox : null };
  const window = { addEventListener: (ev, fn) => { if (ev === 'load') onload = fn; } };
  const fetchFn = async url => { fetchCount++; lastUrl = url; if (opts.reject) throw new Error('network');
    return { ok: true, status: 200, json: async () => api }; };
  new Function('document', 'window', 'fetch', 'Date', block)(document, window, fetchFn, FixedDate);
  onload(); await new Promise(r => setTimeout(r, 5));
  return { hbox, text: hbox.textContent, nodes: flat(hbox), card: box.textContent };
}
const row = (marketDate, price, source = 'EIA (api.eia.gov) spot price, Europe Brent') => ({ marketDate, price, unit: 'USD/bbl', source });
const latest = (o = {}) => ({ marketDate: '2026-12-11', price: 73.55, unit: 'USD/bbl', source: 'EIA (api.eia.gov) spot price, Europe Brent', fetchedAt: '2026-12-15T00:00:00.000Z', ageDays: 4, stale: false, ...o });
const api = (o = {}) => ({ ok: true, latest: latest(), history: [row('2026-12-11', 73.55), row('2026-12-10', 72.10), row('2026-12-09', 74.00)],
  status: { lastSuccess: Date.parse('2026-12-15T17:00:47Z'), sourceError: null }, ...o });
const gen = n => { const out = []; let d = Date.parse('2026-12-11T00:00:00Z'); for (let i = 0; i < n; i++) { out.push(row(new Date(d).toISOString().slice(0, 10), 70 + i * 0.1)); d -= 86400000; } return out; };

let r = await show(api());
t('uses the single existing /api/brent endpoint (one fetch, no new API)', fetchCount === 1 && lastUrl === '/api/brent');
t('headers shown', ['Market date', 'Price (USD/bbl)', 'Daily movement', 'Source'].every(h => r.text.includes(h)));
t('three rows rendered with dates, prices, source EIA', /11 Dec 2026/.test(r.text) && /10 Dec 2026/.test(r.text) && /9 Dec 2026/.test(r.text) && /\$73\.55/.test(r.text) && /\$72\.10/.test(r.text) && /\$74\.00/.test(r.text) && (r.text.match(/Direct EIA API · RBRTE/g) || []).length === 3);
t('newest row labelled "latest published", not "live"/"current"', /latest published/.test(r.text) && !/\blive\b|\bcurrent\b/i.test(r.text));
t('daily movement up vs previous obs: ▲ +$1.45 (+2.01%)', /▲ \+\$1\.45 \(\+2\.01%\)/.test(r.text));
t('daily movement down: ▼ −$1.90 (−2.57%) styled dn', /▼ −\$1\.90 \(−2\.57%\)/.test(r.text) && r.nodes.some(n => n.className === 'row-change cost-dn'));
t('oldest row has no previous observation -> dash, no invented change', (() => { const rows = r.nodes.filter(n => n.style.cssText && /grid-template-columns/.test(n.style.cssText) && n.children.length === 4); return rows.length === 4 && rows[3].children[2].textContent === '—'; })());
t('no stale warning for fresh data', !/STALE|Stale/.test(r.text));

// ordering / dedupe / validation
r = await show(api({ history: [row('2026-12-09', 74.00), row('2026-12-11', 73.55), row('2026-12-10', 72.10), row('2026-12-10', 99)] }));
t('unsorted input is sorted newest first; duplicate date dropped', r.text.indexOf('11 Dec') < r.text.indexOf('10 Dec') && r.text.indexOf('10 Dec') < r.text.indexOf('9 Dec') && !/\$99\.00/.test(r.text));
r = await show(api({ history: [row('2026-12-11', 73.55), { marketDate: '2026-12-10', price: 0 }, { marketDate: 'bad', price: 70 }, { marketDate: '2026-12-08', price: NaN }, row('2026-12-07', 71)] }));
t('invalid prices/dates are not displayed or fabricated', !/Dec 2026/.test(r.text.replace(/11 Dec 2026|7 Dec 2026/g, '')) && !/\$0\.00|NaN|bad/.test(r.text));
t('after skipping invalid rows, 11 Dec vs 7 Dec (4-day gap, allowed) gives ▲ +$2.55', /▲ \+\$2\.55 \(\+3\.59%\)/.test(r.text));
r = await show(api({ history: [row('2026-12-11', 73.55), row('2026-12-04', 70)] }));
t('7-day gap: movement blank (not computed across missing observations)', !/[▲▼]/.test(r.text) && (r.text.match(/—/g) || []).length === 2);
r = await show(api({ history: [row('2026-12-14', 75), row('2026-12-11', 73)] }));
t('Friday->Monday 3-day gap is valid', /▲ \+\$2\.00/.test(r.text));
r = await show(api({ history: [row('2026-12-11', 73.55), row('2026-12-11', 73.55)] }));
t('single observation: one row, dash movement', /\$73\.55/.test(r.text) && !/[▲▼]/.test(r.text));

// window: the section shows the newest 5 by default, "Show All (N)" reveals the complete available history (at most 30), "Show Less" returns to 5
const dataRows = n => flat(n).filter(x => x.style.cssText && /grid-template-columns/.test(x.style.cssText) && x.children.length === 4);
const toggle = n => flat(n).find(x => x.id === 'brent-hist-toggle');
r = await show(api({ history: gen(45) }));
t('45 input records -> only 30 are available; collapsed shows the latest 5 (header + 5 rows), newest first', dataRows(r.hbox).length === 1 + 5 && /11 Dec 2026/.test(r.text) && /7 Dec 2026/.test(r.text) && !/6 Dec 2026/.test(r.text));
t('collapsed: button reads "Show All (30)", aria-expanded=false, label "Latest 5 of 30"', toggle(r.hbox).textContent === 'Show All (30)' && toggle(r.hbox).attrs['aria-expanded'] === 'false' && /Latest 5 of 30/.test(r.text));
toggle(r.hbox).click();
t('expanded: complete available history (30 rows) newest first, button reads "Show Less"', dataRows(r.hbox).length === 1 + 30 && toggle(r.hbox).textContent === 'Show Less' && toggle(r.hbox).attrs['aria-expanded'] === 'true' && /All 30 readings/.test(r.hbox.textContent) && /12 Nov 2026/.test(r.hbox.textContent));
toggle(r.hbox).click();
t('Show Less returns to the latest 5 readings and "Show All (30)"', dataRows(r.hbox).length === 1 + 5 && toggle(r.hbox).textContent === 'Show All (30)');
r = await show(api({ history: gen(30) }));
t('exactly 30 records: collapsed 5, button "Show All (30)"; expanded 30', dataRows(r.hbox).length === 6 && toggle(r.hbox).textContent === 'Show All (30)' && (toggle(r.hbox).click(), dataRows(r.hbox).length === 31));
r = await show(api({ history: gen(6) }));
t('6 records: collapsed 5 + "Show All (6)"; expanded 6 rows', dataRows(r.hbox).length === 6 && toggle(r.hbox).textContent === 'Show All (6)' && (toggle(r.hbox).click(), dataRows(r.hbox).length === 7 && toggle(r.hbox).textContent === 'Show Less'));
r = await show(api({ history: gen(5) }));
t('exactly 5 records: all shown, no toggle button', dataRows(r.hbox).length === 6 && !toggle(r.hbox));
r = await show(api());
t('3 records: all shown, no toggle button, count label only', dataRows(r.hbox).length === 4 && !toggle(r.hbox) && /3 readings/.test(r.text));
r = await show(api({ history: gen(12) }));
t('latest reading keeps its "latest published" badge and the price/movement/source fields in both states', (() => { const c = r.text; const c1 = /latest published/.test(c) && /\$70\.00|\$70\.0/.test(c) || /▲|▼/.test(c); toggle(r.hbox).click(); const e = r.hbox.textContent; return c1 && /latest published/.test(e) && (e.match(/Direct EIA API · RBRTE/g) || []).length === 12 && (e.match(/latest published/g) || []).length === 1; })());
r = await show(api({ latest: latest({ marketDate: '2026-12-04', ageDays: 11, stale: true }), history: gen(12).map((x, i) => ({ ...x, marketDate: new Date(Date.parse('2026-12-04') - i * 86400000).toISOString().slice(0, 10) })) }));
t('stale status is kept in the collapsed and expanded states (tag + warning note)', (() => { const c = /STALE · latest published/.test(r.text) && /Stale: the newest observation is 11 days old/.test(r.text); toggle(r.hbox).click(); return c && /STALE · latest published/.test(r.hbox.textContent) && /Stale: the newest observation is 11 days old/.test(r.hbox.textContent); })());

// stale
r = await show(api({ latest: latest({ marketDate: '2026-12-04', ageDays: 11, stale: true }), history: [row('2026-12-04', 73.55), row('2026-12-03', 72.10)] }));
t('stale latest: STALE tag on newest row + warning note with age', /STALE · latest published/.test(r.text) && /Stale: the newest observation is 11 days old/.test(r.text));
t('stale: movement still computed only from valid previous obs (fine) and not labelled live', /▲ \+\$1\.45/.test(r.text) && !/\blive\b/i.test(r.text));
r = await show(api({ latest: latest({ marketDate: '2026-12-04', ageDays: 11, stale: true }), history: [row('2026-12-04', 73.55), row('2026-12-03', 72.10)], status: { lastSuccess: Date.parse('2026-12-05T10:00:00Z'), sourceError: 'source temporarily unavailable' } }));
t('stale + failed refresh (history card): does not claim the source has nothing newer; says refresh failed', /Stale: the newest observation is 11 days old/.test(r.text) && /most recent refresh attempt also failed/.test(r.text) && !/has not published a newer one/.test(r.text));
r = await show(api({ latest: latest({ marketDate: '2026-12-04', ageDays: 11, stale: true }), history: [row('2026-12-04', 73.55), row('2026-12-03', 72.10)] }));
t('stale, refresh healthy (history card): original wording kept', /has not published a newer one/.test(r.text) && !/also failed/.test(r.text));

// failures
for (const [name, a, o] of [['reject', api(), { reject: true }], ['ok:false', { ok: false }, {}], ['no history', api({ history: undefined }), {}], ['all invalid', api({ history: [{ marketDate: 'x', price: 1 }] }), {}], ['null', null, {}]]) {
  r = await show(a, o);
  t('failure (' + name + ') -> "Data temporarily unavailable", no rows', /Data temporarily unavailable/.test(r.text) && !/\$\d/.test(r.text));
}
r = await show(api(), { noHistoryBox: true });
t('missing history container does not break the Brent card', /Europe Brent Spot/.test(r.card));
r = await show(api({ history: [row('2026-12-11', 73.55, '<img src=x onerror=alert(1)>'), row('2026-12-10', 72)] }));
t('unrecognised or hostile source text is never shown', !/<img|onerror/.test(r.text) && /source not recognised/.test(r.text));

// static markup
const m = cur.indexOf('<div class="card" id="brent-history-card"'), g = cur.indexOf('<!-- Gold & Silver -->'), bc = cur.indexOf('<div class="card" id="brent-card">');
t('history card sits directly below the Brent card and above Gold', bc > 0 && bc < m && m < g && cur.slice(cur.indexOf('</div>\n    </div>', bc), m).replace(/\s|<!--.*?-->|<\/div>/g, '') === '');
const hc = cur.slice(m, g);
t('title "Brent Price History", states historical not live, spans full grid row', /Brent Price History/.test(hc) && /not a live quote/.test(hc) && /grid-column:1\/-1/.test(hc) && /id="brent-history-body"/.test(hc));
t('no innerHTML in block; history code has no ICE claim', !/innerHTML|insertAdjacentHTML/.test(block) && !/ICE/.test(hc));
summary('brent-history');
