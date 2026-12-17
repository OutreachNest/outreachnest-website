// OGRA notification monitor: extraction, validation, duplicate/conflict handling, alerts, approval workflow, effective-date publication.
// Uses SIMULATED notices only (synthetic PDFs). Drives the real scheduled() and fetch() handlers with mocked network; no real price is fabricated.
import zlib from 'zlib';
import { FakeKV, t, summary } from './harness.mjs';
import { createHmac } from 'crypto';
const W = (await import(process.env.PATCHED_WORKER)).default;
const ctx = () => { const c = { p: [], waitUntil: (p) => c.p.push(p) }; return c; };
const realNow = Date.now;

// ── synthetic OGRA-style PDF (Skia/Chrome layout: flipped page matrix, per-run Tm, hex glyph ids, ToUnicode CMap, Flate) ──
function buildPdf(rows, o = {}) {
  const chars = [...new Set(rows.flatMap((r) => r.runs.flatMap(([, s]) => [...s])))];
  const code = (c) => (chars.indexOf(c) + 3).toString(16).padStart(4, '0');
  const cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n' + chars.length + ' beginbfchar\n'
    + chars.map((c) => `<${code(c)}> <${c.charCodeAt(0).toString(16).padStart(4, '0')}>`).join('\n') + '\nendbfchar\nendcmap\nend\nend';
  let content = '0.750000 0.000000 0.000000 -0.750000 0.000000 792.000000 cm\nq\n0 0 m\n10 10 l\nS\nQ\n';
  for (const r of rows) for (const [x, s] of r.runs) {
    const hex = [...s].map((c) => (o.badGlyph === s ? 'fffe' : code(c))).join('');
    content += `q\nBT\n0 Tr\n/F1 12.46 Tf\n1 0 0.000000 -1 ${x}.000000 ${r.y}.000000 Tm\n[<${hex}>] TJ\nET\nQ\n`;
  }
  const fl = (s) => zlib.deflateSync(Buffer.from(s, 'latin1'));
  const parts = [];
  const obj = (n, body) => parts.push(Buffer.from(`${n} 0 obj\n`), Buffer.isBuffer(body) ? body : Buffer.from(body), Buffer.from('\nendobj\n'));
  const stream = (dict, data) => Buffer.concat([Buffer.from(`<<${dict}/Length ${data.length}>>\nstream\n`), data, Buffer.from('\r\nendstream')]);
  parts.push(Buffer.from('%PDF-1.7\n'));
  obj(1, '<</Type/Catalog/Pages 2 0 R>>');
  obj(2, '<</Type/Pages/Kids[3 0 R]/Count 1>>');
  obj(3, '<</Type/Page/Parent 2 0 R/Resources<</Font<</F1 4 0 R>>>>/Contents 7 0 R>>');
  obj(4, '<</Type/Font/Subtype/Type0/BaseFont/CIDFont+F1/Encoding/Identity-H/ToUnicode 5 0 R>>');
  obj(5, stream('/Filter/FlateDecode', fl(cmap)));
  obj(6, stream('/Filter/FlateDecode/Length1 5000/Type/Stream', zlib.deflateSync(Buffer.alloc(5000, 7))));
  obj(7, stream('/Filter/FlateDecode', fl(content)));
  parts.push(Buffer.from('trailer\n<</Root 1 0 R' + (o.encrypted ? '/Encrypt 9 0 R' : '') + '>>\n%%EOF\n'));
  return new Uint8Array(Buffer.concat(parts));
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = (iso) => { const [y, m, d] = iso.split('-'); return [String(+d), MON[+m - 1], y.slice(2)]; };
function noticeRows({ issued = 'December 16, 2026', exD, newD, ep, np, ed, nd, withDelta = true, ograWord = true }) {
  const [a, b, c] = dmy(exD), [d, e, f] = dmy(newD);
  const dl = (n, o) => { const v = Math.abs(n - o).toFixed(2); return n < o ? [`(${v}`, ')'] : [v, '']; };
  const pd = dl(np, ep), dd = dl(nd, ed);
  return [
    { y: 60, runs: [[100, 'PRESS RELEASE']] },
    { y: 100, runs: [[100, 'Islamabad, the ' + issued]] },
    { y: 140, runs: [[100, 'Based on the petroleum products pricing mechanism approved by the Federal']] },
    { y: 160, runs: [[100, 'Government, the revised ' + 'ex-depot prices of petroleum products (Rs./litre) are as follows:']] },
    { y: 220, runs: [[100, 'Product'], [200, 'Existing ('], [260, a], [275, '-'], [282, b], [300, '-'], [307, c], [320, ')'], [350, 'New ('], [400, d], [415, '-'], [422, e], [440, '-'], [447, f], [460, ')'], [500, 'Increase/(Decrease)']] },
    { y: 250, runs: [[100, 'Petrol (MS)'], [200, ep.toFixed(2)], [350, np.toFixed(2)], ...(withDelta ? [[500, pd[0]], [530, pd[1]]] : [])] },
    { y: 280, runs: [[100, 'Diesel (HSD)'], [200, ed.toFixed(2)], [350, nd.toFixed(2)], ...(withDelta ? [[500, dd[0]], [530, dd[1]]] : [])] },
    { y: 330, runs: [[100, ograWord ? 'Spokesperson, OGRA' : 'Spokesperson']] },
  ];
}
const pdfFor = (o, extra) => buildPdf(noticeRows(o), extra);

// ── E: extraction + parsing (pure functions, taken from the real Worker module) ──
const src = (await import('fs')).readFileSync(process.env.PATCHED_WORKER, 'utf8');
const a = src.indexOf('// ==== OGRA_MONITOR BEGIN'), b = src.indexOf('// ==== OGRA_MONITOR END ====');
const pure = new Function('fuelPktToday', 'fuelNormEffective', 'FUEL_OGRA_NOTICES', 'requireFuelAdmin', 'fetchAndSaveFuelRates', src.slice(a, b) + '\nreturn {ogPdfLines,ogmParseNotice,ogmParseListing,ogmClassify,ogmRelevant,ogmIso};')(() => '2026-12-17', (x) => x, [], null, null);
const base = { exD: '2026-12-16', newD: '2026-12-17', ep: 311, np: 306, ed: 319, nd: 315 };
let ex = await pure.ogPdfLines(pdfFor(base));
t('E1 extractor reads the synthetic OGRA PDF without uncertainty', !ex.uncertain && ex.lines.length >= 7);
let pn = pure.ogmParseNotice(ex.lines);
t('E2 parser: effective 2026-12-17, existing date 2026-12-16, issued 2026-12-16', pn.ok && pn.effective === '2026-12-17' && pn.existingEffective === '2026-12-16' && pn.issued === '2026-12-16');
t('E3 parser: Petrol 311 -> 306 and HSD 319 -> 315 with printed decreases', pn.existing.petrol === 311 && pn.next.petrol === 306 && pn.existing.diesel === 319 && pn.next.diesel === 315 && pn.delta.petrol === -5 && pn.delta.diesel === -4);
t('E4 parser: OGRA text present, no flags', pn.hasOgra && pn.flags.length === 0);
const inc = pure.ogmParseNotice((await pure.ogPdfLines(pdfFor({ exD: '2026-12-17', newD: '2026-12-18', ep: 306, np: 311.5, ed: 315, nd: 316 }))).lines);
t('E5 increases parse as positive deltas', inc.ok && inc.delta.petrol === 5.5 && inc.next.petrol === 311.5);
const mm = pure.ogmParseNotice((await pure.ogPdfLines(buildPdf(noticeRows(base).map((r) => r.y === 250 ? { y: 250, runs: r.runs.map(([x, s]) => s === '(5.00' ? [x, '(9.00'] : [x, s]) } : r)))).lines);
t('E6 printed change that disagrees with the two prices is flagged delta_mismatch', mm.flags.includes('delta_mismatch'));
const bad = await pure.ogPdfLines(pdfFor(base, { badGlyph: '306.00' }));
t('E7 an undecodable glyph makes the extraction uncertain (manual review), never a guessed number', bad.uncertain && bad.reason === 'unmapped_glyph');
t('E8 non-PDF bytes rejected', (await pure.ogPdfLines(new TextEncoder().encode('<html>not a pdf</html>'))).reason === 'not_pdf');
t('E9 encrypted PDF is not read', (await pure.ogPdfLines(pdfFor(base, { encrypted: true }))).reason === 'encrypted');
t('E10 oversized input rejected', (await pure.ogPdfLines(new Uint8Array(4000000))).reason === 'size');
t('E11 truncated/corrupt Flate stream -> uncertain', (await pure.ogPdfLines(new Uint8Array([...pdfFor(base)].map((v, i, arr) => (i > arr.length - 260 && i < arr.length - 120) ? 0x41 : v)))).uncertain === true);
const nodate = pure.ogmParseNotice(['Petrol (MS) 311.00 306.00', 'Diesel (HSD) 319.00 315.00']);
t('E12 a notice with no effective-date header is NOT ok (current date is never substituted)', nodate.ok === false && nodate.effective === null);
t('E13 listing parser: id, title, URL from the listing markup; relevant-title filter', (() => { const l = pure.ogmParseListing('<li><div class="dowload-title"><p>OGRA Announces Fuel Prices for December 17, 2026</p></div><a href="https://www.ogra.org.pk/download/19311?lang=en" class="download-pdf"> EN </a></li><li><div class="dowload-title"><p>Public Hearing X</p></div><a href="https://evil.example/download/1?lang=en">EN</a></li>'); return l.length === 1 && l[0].id === '19311' && pure.ogmRelevant(l[0].title); })());
t('E14 off-site download links are ignored by the listing parser', pure.ogmParseListing('<div class="dowload-title"><p>Fuel Prices for X</p></div><a href="https://evil.example/download/5?lang=en">EN</a>').length === 0);

// ── I: integration through scheduled()/fetch() ──
let listing = [], pdfs = {}, hist = [], mails = [], posts = [], calls = { listing: 0, pdf: 0 }, ograDown = false, listingHtml = null, pdfMeta = {};
globalThis.fetch = async (u, o) => { u = String(u);
  if (u.startsWith('https://script.test')) {
    if (!o || o.method === 'GET') return new Response(JSON.stringify({ ok: true, history: hist }));
    const bd = JSON.parse(o.body); posts.push(bd);
    return new Response(JSON.stringify({ ok: true, action: 'updated', sheetRow: 2, written: { date: bd.date, petrol: bd.petrol, diesel: bd.diesel, kerosene: bd.kerosene ?? null, lpg: bd.lpg ?? null, ldo: bd.ldo ?? null, source: bd.source, lpgUnit: bd.lpgUnit, ldoPricingBasis: bd.ldoPricingBasis, ldoStale: bd.ldoStale, meta: bd.meta } })); }
  if (u === 'https://www.ogra.org.pk/press-releases-2') { calls.listing++; if (ograDown) throw new Error('down'); if (listingHtml !== null) return new Response(listingHtml); return new Response(listing.map((e) => `<li><div class="dowload-title"><p>${e.title}</p></div><a href="https://www.ogra.org.pk/download/${e.id}?lang=en" class="download-pdf"> EN </a></li>`).join('\n')); }
  if (/^https:\/\/www\.ogra\.org\.pk\/download\/\d+\?lang=en$/.test(u)) { calls.pdf++; const id = u.match(/download\/(\d+)/)[1]; const m = pdfMeta[id] || {}; if (!pdfs[id]) return new Response('nf', { status: 404 }); return new Response(pdfs[id], { headers: { 'content-type': m.ct || 'application/pdf' } }); }
  if (u === 'https://api.resend.com/emails') { mails.push(JSON.parse(o.body)); return new Response('{"id":"x"}'); }
  throw new Error('network blocked in test: ' + u.split('?')[0]); };
const kv = new FakeKV();
const env = { LICENSE_KV: kv, APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 's', SESSION_SECRET: 'sess-secret', RESEND_API_KEY: 'rk', RECOVERY_EMAIL: 'owner@example.com', ASSETS: { fetch: async () => new Response('<html>page</html>') } };
const T0 = Date.parse('2026-12-17T07:00:00Z');
let now = T0;
async function cron(deltaMin = 26) { now += deltaMin * 60000; Date.now = () => now; posts = []; const c = ctx(); await W.scheduled({}, env, c); await Promise.allSettled(c.p); Date.now = realNow; }
const st = async () => JSON.parse(await kv.get('ogm:state') || '{}');
const doc = async (id) => JSON.parse(await kv.get('ogm:doc:' + id) || 'null');
const L = (id, d) => ({ id, title: `OGRA Announces Fuel Prices for ${d}` });
hist = [{ date: '17 Dec 2026', petrol: 306, diesel: 315 }, { date: '16 Dec 2026', petrol: 311, diesel: 319 }, { date: '15 Dec 2026', petrol: 311, diesel: 323 }, { date: '14 Dec 2026', petrol: 313, diesel: 328 }];
listing = [L('19311', 'December 17, 2026'), L('19260', 'December 16, 2026'), L('19217', 'December 15, 2026'), L('19165', 'December 12, 2026'), { id: '18964', title: 'Public Hearing on the SSGC Petition' }];
pdfs['19311'] = pdfFor({ exD: '2026-12-16', newD: '2026-12-17', ep: 311, np: 306, ed: 319, nd: 315 });
pdfs['19260'] = pdfFor({ issued: 'December 15, 2026', exD: '2026-12-15', newD: '2026-12-16', ep: 311, np: 311, ed: 323, nd: 319 });
pdfs['19217'] = pdfFor({ issued: 'December 14, 2026', exD: '2026-12-14', newD: '2026-12-15', ep: 313, np: 311, ed: 328, nd: 323 });
await cron(0);
let s1 = await st();
t('I1 first run: baseline recorded (old notice + unrelated item are not downloaded), one document examined', s1.boot && s1.idx['19165'].s === 'baseline' && ['baseline', 'ignored'].includes(s1.idx['18964'].s) && calls.pdf === 1 && (await doc('19217')).status === 'matches_production');
await cron(); await cron();
t('I2 the 3 newest real-looking notices that equal production are recorded as matches_production and cause NO alert', (await doc('19260')).status === 'matches_production' && (await doc('19311')).status === 'matches_production' && mails.length === 0);
const sPub = await (await W.fetch(new Request('https://getoutreachnest.com/api/ogra-monitor-status', { headers: { Referer: 'https://getoutreachnest.com/' } }), env, ctx())).json();
t('I3 public status shows monitor health and counts, no secrets', sPub.ok && sPub.lastOkAt && sPub.consecutiveFailures === 0 && sPub.counts.matches_production === 3 && !/rk|owner@example|sess-secret/.test(JSON.stringify(sPub)));
t('I4 monitor writes only ogm:* keys of its own (plus the pre-existing pipelines)', [...kv.m.keys()].filter((k) => k.startsWith('ogm:')).every((k) => /^ogm:(state|doc:\d+|log|notices)$/.test(k)));

// new notice effective 18 Dec (issued 17 Dec): fully verified -> published AUTOMATICALLY (scheduled, as 18 Dec is still in the future)
listing = [L('19400', 'December 18, 2026'), ...listing]; pdfs['19400'] = pdfFor({ issued: 'December 17, 2026', exD: '2026-12-17', newD: '2026-12-18', ep: 306, np: 300, ed: 315, nd: 310 });
const pdfBefore = calls.pdf; await cron();
const d1 = await doc('19400');
t('I5 verified notice detected -> AUTO-PUBLISHED as scheduled with extracted values, no flags, no owner approval', d1.status === 'scheduled' && d1.autoPublished === true && d1.parsed.effective === '2026-12-18' && d1.parsed.next.petrol === 300 && d1.flags.length === 0 && d1.decision.action === 'auto_publish' && calls.pdf === pdfBefore + 1);
t('I6 one informational e-mail (AUTO-PUBLISHED) with all fields', mails.length === 1 && /AUTO-PUBLISHED/.test(mails[0].subject) && ['19400', '2026-12-17', '2026-12-18', '306 / 315', '300 / 310', 'https://www.ogra.org.pk/download/19400?lang=en', 'ogra-monitor'].every((x) => mails[0].html.includes(x)));
t('I7 evidence recorded: SHA-256, size, extracted lines; dates kept apart (issued vs effective vs detected)', /^[0-9a-f]{64}$/.test(d1.evidence.sha256) && d1.evidence.lines.length > 5 && d1.parsed.issued === '2026-12-17' && d1.parsed.effective === '2026-12-18' && d1.discoveredAt.startsWith('2026-12-17'));
const ntAuto = JSON.parse(await kv.get('ogm:notices') || '[]');
t('I8 audit trail + ledger: automatic notice recorded (who/when/URL/hash); no Sheet write before its effective date', ntAuto.length === 1 && ntAuto[0].effective === '2026-12-18' && ntAuto[0].auto === true && /automatic/.test(ntAuto[0].approvedBy) && d1.decision.sha256 === d1.evidence.sha256 && !posts.some((p) => p.petrol === 300));
const pdfAfter = calls.pdf, mailsAfter = mails.length; await cron(); await cron();
t('I9 re-runs do not re-download, re-process or re-alert (no repeated alerts)', calls.pdf === pdfAfter && mails.length === mailsAfter);

// duplicate + conflict + uncertain + non-PDF
listing = [L('19401', 'December 18, 2026'), ...listing]; pdfs['19401'] = pdfFor({ issued: 'December 17, 2026', exD: '2026-12-17', newD: '2026-12-18', ep: 306, np: 300, ed: 315, nd: 310 });
await cron(); t('I10 identical second document for the same effective date -> duplicate, no alert', (await doc('19401')).status === 'duplicate' && mails.length === mailsAfter);
listing = [L('19402', 'December 18, 2026'), ...listing]; pdfs['19402'] = pdfFor({ issued: 'December 17, 2026', exD: '2026-12-17', newD: '2026-12-18', ep: 306, np: 301, ed: 315, nd: 311 });
await cron(); t('I11 conflicting figures for the same effective date -> conflict, flagged, alert sent', (await doc('19402')).status === 'conflict' && /CONFLICTING/.test(mails[mails.length - 1].subject));
listing = [L('19403', 'December 19, 2026'), ...listing]; pdfs['19403'] = pdfFor({ issued: 'December 18, 2026', exD: '2026-12-18', newD: '2026-12-19', ep: 300, np: 295, ed: 310, nd: 305 }, { badGlyph: '295.00' });
await cron(); const d3 = await doc('19403'); t('I12 uncertain PDF extraction -> needs_review (manual review alert), no price taken from it', d3.status === 'needs_review' && d3.flags.some((f) => /extraction_uncertain/.test(f)) && /NEEDS MANUAL REVIEW/.test(mails[mails.length - 1].subject));
listing = [L('19404', 'December 19, 2026'), ...listing]; pdfs['19404'] = '<html>x</html>'; pdfMeta['19404'] = { ct: 'text/html' }; const mc = mails.length;
await cron(); t('I13 a non-PDF response is rejected automatically (no alert)', (await doc('19404')).status === 'rejected_auto' && mails.length === mc);
listing = [L('19405', 'December 19, 2026'), ...listing]; pdfs['19405'] = pdfFor({ issued: 'December 18, 2026', exD: '2026-12-18', newD: '2026-12-19', ep: 300, np: 296, ed: 310, nd: 306, ograWord: false }).slice(0);
await cron(); t('I14 text without the OGRA/ex-depot wording is flagged for review, not accepted', (await doc('19405')).flags.includes('ogra_text_not_found') || (await doc('19405')).status === 'needs_review');
listing = [L('19406', 'December 20, 2026'), ...listing]; pdfs['19406'] = pdfFor({ issued: 'December 19, 2026', exD: '2026-12-19', newD: '2026-12-20', ep: 296, np: 296, ed: 306, nd: 306, withDelta: false }); // title says 20th, table says 20th: fine, but prices wrong vs prod existing
await cron(); const d6 = await doc('19406'); t('I15 "existing" prices that differ from production are flagged', d6.flags.includes('existing_differs_from_production') && d6.status === 'needs_review');

// failure handling
const fp = posts.length; ograDown = true; await cron(); let sf = await st();
t('I16 OGRA unreachable: failure recorded, last verified price untouched, no aggregator fallback treated as official', sf.fails === 1 && /down/.test(sf.lastError) && !posts.some((p) => p.source && p.source !== 'ogra.org.pk'));
await cron(); await cron(); sf = await st(); t('I17 repeated failures counted; one log entry for the first failure only', sf.fails === 3 && JSON.parse(await kv.get('ogm:log')).filter((e) => e.type === 'monitor_failure').length === 1);
ograDown = false; listingHtml = '<html>redesigned</html>'; await cron(); t('I18 changed listing markup is a recorded monitoring failure, not a silent success', (await st()).lastError === 'listing_format_changed');
listingHtml = null; await cron(); sf = await st(); t('I19 recovery resets the failure counter and is logged', sf.fails === 0 && JSON.parse(await kv.get('ogm:log')).some((e) => e.type === 'monitor_recovered'));

// ── approval workflow over HTTP ──
const cookie = (secret) => { const e = String(now + 3600000); return 'on_admin_session=' + e + '.' + createHmac('sha256', secret).update(e).digest('hex'); };
const req = (path, o = {}) => new Request('https://getoutreachnest.com' + path, Object.assign({ headers: Object.assign({ Referer: 'https://getoutreachnest.com/ogra-monitor.html' }, o.headers) }, o.init, o.method ? { method: o.method, body: o.body } : {}));
const call = async (path, o) => { Date.now = () => now; const r = await W.fetch(req(path, o), env, ctx()); Date.now = realNow; return r; };
const post = (obj, over = {}) => call('/api/ogra-monitor-action', { method: 'POST', body: JSON.stringify(obj), headers: Object.assign({ 'Content-Type': 'application/json', 'X-OGM-Action': '1', Cookie: cookie('sess-secret') }, over) });
t('A1 monitor data needs the admin session (401 without it)', (await call('/api/ogra-monitor')).status === 401);
t('A2 approving without a session is refused and changes nothing', (await call('/api/ogra-monitor-action', { method: 'POST', body: JSON.stringify({ id: '19403', action: 'approve', petrol: 295, diesel: 305, effective: '2026-12-19' }), headers: { 'X-OGM-Action': '1' } })).status === 401 && JSON.parse(await kv.get('ogm:notices')).length === 1);
t('A3 a forged/invalid session cookie is refused', (await call('/api/ogra-monitor-action', { method: 'POST', body: '{}', headers: { 'X-OGM-Action': '1', Cookie: cookie('wrong') } })).status === 401);
t('A4 cross-origin approval is refused even with a valid session', (await post({ id: '19403', action: 'approve', petrol: 295, diesel: 305, effective: '2026-12-19' }, { Origin: 'https://evil.example', Referer: 'https://evil.example/' })).status === 403);
t('A5 the custom action header is required (CSRF defence in depth)', (await post({ id: '19403', action: 'approve', petrol: 295, diesel: 305, effective: '2026-12-19' }, { 'X-OGM-Action': '0' })).status === 403);
const ov = await (await call('/api/ogra-monitor', { headers: { Cookie: cookie('sess-secret') } })).json();
t('A6 admin view lists documents, pending counts, audit log and e-mail channel state', ov.ok && ov.docs.some((d) => d.id === '19400' && d.status === 'scheduled') && ov.docs.some((d) => d.id === '19403' && d.status === 'needs_review') && ov.emailConfigured === true && ov.log.length > 5);
t('A7 invalid prices are refused', (await post({ id: '19403', action: 'approve', petrol: 5, diesel: 305, effective: '2026-12-19' })).status === 400);
// the 18 Dec notice was auto-published while "today" is 17 Dec: future effective date -> scheduled, not published early
t('A8 future effective date: automatic publication is SCHEDULED, nothing written yet', (await doc('19400')).status === 'scheduled' && !posts.some((p) => p.petrol === 300));
const nt = JSON.parse(await kv.get('ogm:notices'));
t('A9 automatic notice recorded with who/when/source reference and OGRA URL', nt.length === 1 && nt[0].effective === '2026-12-18' && nt[0].approvedBy && nt[0].approvedAt && /19400/.test(nt[0].ref) && nt[0].url.startsWith('https://www.ogra.org.pk/download/19400'));
await cron(0); t('A10 before the effective date the cron writes NO 18 Dec record (never published early)', !posts.some((p) => p.date === '18 Dec 2026'));
t('A11 approving an already auto-published document is refused', (await post({ id: '19400', action: 'approve', petrol: 300, diesel: 310, effective: '2026-12-18' })).status === 409);
t('A12 a different price for an already-approved effective date is refused unless explicitly superseded', (await post({ id: '19402', action: 'approve', petrol: 301, diesel: 311, effective: '2026-12-18' })).status === 409);
// on the effective date (00:00 PKT = 19:00Z): cron publishes OGRA values through the existing path, even if the aggregator is down
now = Date.parse('2026-12-17T19:00:00Z') - 60000; hist = [{ date: '17 Dec 2026', petrol: 306, diesel: 315 }, ...hist.slice(1)];
await cron(); const p18 = posts.filter((p) => p.petrol);
t('A13 on the effective date the notice is published: 300/310, date 18 Dec 2026, source ogra.org.pk, reference kept', p18.length >= 1 && p18.every((p) => p.petrol === 300 && p18[0].diesel === 310 && p.date === '18 Dec 2026' && p.source === 'ogra.org.pk' && p.meta.petrol.effective === '2026-12-18'));
t('A14 only the effective-date row is written: earlier days are never rewritten (history preserved)', posts.every((p) => !p.date || p.date === '18 Dec 2026'));
hist = [{ date: '18 Dec 2026', petrol: 300, diesel: 310, kerosene: 241.41, ldo: 193.61, meta: { petrol: { source: 'ogra.org.pk', effective: '2026-12-18', fetchedAt: '2026-12-17T19:59:00.000Z' }, diesel: { source: 'ogra.org.pk', effective: '2026-12-18', fetchedAt: '2026-12-17T19:59:00.000Z' } } }, ...hist];
await cron(); t('A15 publication is confirmed against production history and logged', (await doc('19400')).status === 'published' && JSON.parse(await kv.get('ogm:log')).some((e) => e.type === 'published' && e.id === '19400'));
const apiFuel = await (await call('/api/fuel')).json(); t('A16 /api/fuel shows 300/310 with the OGRA source, effective date, reference and URL of the approved notice', apiFuel.petrol === 300 && apiFuel.diesel === 310 && apiFuel.meta.petrol.source === 'ogra.org.pk' && apiFuel.meta.petrol.effective === '2026-12-18' && /19400/.test(apiFuel.meta.petrol.reference || '') && /download\/19400/.test(apiFuel.meta.petrol.sourceUrl || ''));
t('A17 an older notice than the newest stored record cannot be approved (history preserved)', (await post({ id: '19406', action: 'approve', petrol: 296, diesel: 306, effective: '2026-12-17' })).status === 409);
t('A18 reject needs the admin session and records the decision', (await post({ id: '19402', action: 'reject', note: 'duplicate of wrong source' })).status === 200 && (await doc('19402')).status === 'rejected_owner' && (await doc('19402')).decision.by);
t('A19 owner-entered values differing from the extraction are marked as an override (manual-review path)', await (async () => { const r = await (await post({ id: '19403', action: 'approve', petrol: 294, diesel: 304, effective: '2026-12-19' })).json(); return r.ok && r.ownerOverrodeExtraction === true; })());
const nt2 = JSON.parse(await kv.get('ogm:notices')); t('A20 withdraw removes a not-yet-published approval; a published one cannot be withdrawn', (await post({ id: '19403', action: 'withdraw' })).status === 200 && JSON.parse(await kv.get('ogm:notices')).length === nt2.length - 1 && (await post({ id: '19400', action: 'withdraw' })).status === 409);
// legacy state: a notice left in the retired awaiting_approval state is re-verified against the original PDF and published automatically
{ const lid = '19407'; listing = [L(lid, 'December 22, 2026'), ...listing]; pdfs[lid] = pdfFor({ issued: 'December 18, 2026', exD: '2026-12-18', newD: '2026-12-22', ep: 300, np: 298, ed: 310, nd: 308 });
  const lurl = 'https://www.ogra.org.pk/download/' + lid + '?lang=en';
  await kv.put('ogm:doc:' + lid, JSON.stringify({ id: lid, title: 'OGRA Announces Fuel Prices for December 22, 2026', url: lurl, status: 'awaiting_approval', discoveredAt: '2026-12-17T20:00:00Z', attempts: 1 }));
  const s0 = await st(); s0.idx[lid] = { s: 'awaiting_approval', t: 'OGRA Announces Fuel Prices for December 22, 2026', at: '2026-12-17T20:00:00Z' }; await kv.put('ogm:state', JSON.stringify(s0));
  const pdfN = calls.pdf; await cron(); const dl = await doc(lid);
  t('A23 legacy awaiting_approval notice is re-verified from the original PDF and auto-published (scheduled)', calls.pdf === pdfN + 1 && dl.status === 'scheduled' && dl.autoPublished === true && JSON.parse(await kv.get('ogm:notices')).some((x) => x.effective === '2026-12-22' && x.petrol === 298 && x.auto === true));
  t('A24 uncertain / conflicting notices were NOT auto-published (19402 conflict, 19403 uncertain, 19406 differs from production)', !JSON.parse(await kv.get('ogm:notices')).some((x) => ['19402', '19406'].includes(x.docId)) && (await doc('19406')).status === 'needs_review'); }
const page = await call('/ogra-monitor'); t('A21 review page is served noindex, no-store', page.status === 200 && /noindex/.test(page.headers.get('x-robots-tag')) && page.headers.get('cache-control') === 'no-store');
t('A22 Phase A verifier routes and fuel-update still gated (unauthenticated writes refused)', (await call('/api/fuel-update', { method: 'POST', body: '{}' })).status === 401);
summary('ogra monitor');
