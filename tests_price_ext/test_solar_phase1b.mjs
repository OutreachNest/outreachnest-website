import { createHmac } from 'node:crypto';
// Phase 1B tests: Worker svValidate (evidence-record mode) + Apps Script v40 solar section against a fake sheet. No network.
import fs from 'node:fs'; import vm from 'node:vm';
const W = fs.readFileSync(process.env.PATCHED_WORKER, 'utf8'); const MK = fs.readFileSync(process.env.PATCHED_MARKET, 'utf8');
let pass = 0, fail = 0; const t = (n, c) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + n); } };
const grab = (re) => { const m = re.exec(W); if (!m) throw new Error('missing ' + re); return m[0]; };
const code = [/const SV_CATEGORIES[^\n]*\n/, /const SV_UNITS[^\n]*\n/, /const SV_GST[^\n]*\n/, /const SV_REC_FIELDS[^\n]*\n/, /const SV_MAX_AGE_DAYS[^\n]*\n/, /const SV_CTRL[^\n]*\n/, /const SV_INVISIBLE[^\n]*\n/, /const SV_NAME_OK[^\n]*\n/,
  /function svNormName[\s\S]*?\n}\n/, /function svText[\s\S]*?\n}\n/, /function svPktDay[^\n]*\n/, /function svIsoDay[\s\S]*?\n}\n/, /function svValidate[\s\S]*?\n}\n/].map(grab).join('\n') + '\nsvValidate;';
const svValidate = vm.runInNewContext(code, {});
const day = (off) => new Date(Date.now() + 5 * 3600000 - off * 86400000).toISOString().slice(0, 10);
const legacy = { category: 'Panels', name: 'Longi 550W', price: 28500, unit: 'per panel' };
const full = { ...legacy, brand: 'Longi', model: 'Hi-MO X6', specs: '550W Mono PERC', source: 'Example Distributor quotation 2026-12-17', sourceCount: 2, lastVerified: day(0), status: 'verified', gstTreatment: 'inclusive' };
const bad = (o) => svValidate('solar-upsert', o).err;
t('legacy 4-field mode still valid', !!svValidate('solar-upsert', legacy).value);
t('legacy mode rejects extra evidence fields individually', bad({ ...legacy, source: 'x' })?.[0] === 'unexpected_field');
const ok = svValidate('solar-upsert', full); t('full record valid', !!ok.value && ok.value.gstTreatment === 'inclusive' && ok.value.status === 'verified');
for (const k of ['model', 'specs', 'source', 'sourceCount', 'lastVerified', 'status', 'gstTreatment']) { const o = { ...full }; delete o[k]; t('missing ' + k + ' -> missing_field', bad(o)?.[0] === 'missing_field'); }
t('verifiedBy cannot be client-supplied', bad({ ...full, verifiedBy: 'x' })?.[0] === 'unexpected_field');
for (const g of ['Inclusive', 'incl', '', 17, null, 'GST 18%']) t('bad gstTreatment ' + JSON.stringify(g), bad({ ...full, gstTreatment: g })?.[0] === 'bad_gst_treatment');
for (const g of ['inclusive', 'exclusive', 'unknown']) t('gst ' + g + ' accepted', !!svValidate('solar-upsert', { ...full, gstTreatment: g }).value);
t('no gst rate field accepted', bad({ ...full, gstRate: 18 })?.[0] === 'unexpected_field');
for (const s of ['unverified', 'pending', 'Verified', '', true]) t('bad status ' + JSON.stringify(s), bad({ ...full, status: s })?.[0] === 'bad_status');
for (const c of [0, 6, 1.5, '2', -1, NaN]) t('bad sourceCount ' + String(c), bad({ ...full, sourceCount: c })?.[0] === 'bad_source_count');
for (const d of ['2026-13-01', '2026-02-30', '17-12-2026', '2026-12-1', '', 20261217, null]) t('bad lastVerified ' + String(d), bad({ ...full, lastVerified: d })?.[0] === 'bad_last_verified');
t('future lastVerified rejected', bad({ ...full, lastVerified: day(-2) })?.[0] === 'future_last_verified');
t('15-day-old lastVerified rejected (would be stale on arrival)', bad({ ...full, lastVerified: day(15) })?.[0] === 'stale_last_verified');
t('14-day-old lastVerified accepted', !!svValidate('solar-upsert', { ...full, lastVerified: day(14) }).value);
for (const k of ['brand', 'model', 'specs', 'source']) for (const v of ['', '   ', '=SUM(1)', '+1', '@x', 'a<b', 'a\u0000b', 'x'.repeat(200)]) t(k + ' rejects ' + JSON.stringify(v).slice(0, 14), bad({ ...full, [k]: v })?.[0] === 'bad_' + k);
t('price still validated in full mode', bad({ ...full, price: 0 })?.[0] === 'bad_price' && bad({ ...full, unit: 'per kg' })?.[0] === 'bad_unit');
t('delete op unchanged (category,name only)', !!svValidate('solar-delete', { category: 'Panels', name: 'Longi 550W' }).value && svValidate('solar-delete', { category: 'Panels', name: 'Longi 550W', brand: 'x' }).err[0] === 'unexpected_field');
t('Worker sets verifiedBy server-side from verifier.name', /verifiedBy: verifier\.name/.test(W));
t('Phase A auth/limiter text untouched by Phase 1B (svRequireVerifier & SvLimiter bodies present)', /async function svRequireVerifier/.test(W) && /export class SvLimiter/.test(W));
// board GST pill
t('board reads gstTreatment', /gst:\['gsttreatment','gst'\]/.test(MK) && /GST status unknown/.test(MK) && /GST incl\./.test(MK) && /GST excl\./.test(MK));
// ---- Apps Script v40 against a fake sheet
const gs = fs.readFileSync(new URL('../phase1b/apps_script_v40_solar.gs', import.meta.url), 'utf8');
const rows = [['Category', 'Name', 'Price', 'Unit', 'UpdatedAt', 'Brand', 'Model', 'Specs', 'Source', 'SourceCount', 'LastVerified', 'VerifiedBy', 'Status', 'GSTTreatment'],
  ['Panels', 'Longi 550W Mono PERC', 28500, 'per panel', 'Thu Dec 03 2026']];
const sheet = { getLastRow: () => rows.length, getLastColumn: () => 15, getMaxColumns: () => 26, getMaxRows: () => 50,
  getRange(r, c, nr = 1, nc = 1) { const self = this; return { getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (rows[r - 1 + i] || [])[c - 1 + j] ?? '')),
    setValues: (v) => { v.forEach((row, i) => { rows[r - 1 + i] = rows[r - 1 + i] || []; row.forEach((x, j) => { rows[r - 1 + i][c - 1 + j] = x; }); }); }, setNumberFormat() {}, setNumberFormats() {}, getNumberFormats: () => Array.from({ length: nr }, () => Array(nc).fill('General')), getFormulas: () => Array.from({ length: nr }, () => Array(nc).fill('')), getValue: () => (rows[r - 1] || [])[c - 1] ?? '', setValue: (x) => { rows[r - 1] = rows[r - 1] || []; rows[r - 1][c - 1] = x; } }; },
  insertRowBefore: (n) => rows.splice(n - 1, 0, []), deleteRow: (n) => rows.splice(n - 1, 1) };
const ctx = { SpreadsheetApp: { flush() {} }, Utilities: { formatDate: (d) => d.toISOString().slice(0, 10), Charset: {}, base64Encode: (b) => Buffer.from(b).toString('base64'), computeHmacSha256Signature: (v, k) => [...createHmac('sha256', k).update(v).digest()] }, PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k === 'SOLAR_SIGNING_SECRET' ? 'TEST_SIGNING_'.repeat(3) : /^SOLAR_HOLD_/.test(k) ? null : 'TEST_FUEL'), setProperty() {}, deleteProperty() {}, getProperties: () => ({}) }) }, Buffer, jsonOut_: (o) => o, getSolarSheet_: () => sheet, todayStr_: () => '17 Dec 2026',
  validSolarPrice_: (v) => { const n = parseFloat(v); if (!(n >= 1)) throw new Error('bad'); return n; }, validSolarCategory_: (v) => String(v).trim(), validSolarName_: (v) => String(v).trim(), Date, Object, String, Math, parseFloat, isNaN, Number };
vm.createContext(ctx); vm.runInContext(gs, ctx);
ctx.LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) };
const h = (b) => vm.runInContext('handleSolarPost_', ctx)({ secret: 'TEST_FUEL', ...b });
const legacyRowBefore = JSON.stringify(rows[1]);
let r = h({ action: 'solar-upsert', category: 'Panels', name: 'Longi 550W Mono PERC', price: 29000, unit: 'per panel' });
t('v39-compatible legacy update works and leaves F–N untouched', r.ok && rows[1][2] === 29000 && !rows[1][5]);
rows[1][2] = 28500; rows[1][4] = 'Thu Dec 03 2026';
r = h({ action: 'solar-upsert', category: 'Panels', name: 'ZZ-TEST Panel', price: 100, unit: 'per panel', brand: 'ZZ', model: 'M', specs: '1W', source: 'S', sourceCount: 2, lastVerified: '2026-12-17', status: 'verified', gstTreatment: 'unknown', verifiedBy: 'Khurram' });
t('full upsert inserts at row 2 with all 15 columns', r.ok && r.action === 'solar-inserted' && rows[1][5] === 'ZZ' && rows[1][9] === 2 && rows[1][10] === '2026-12-17' && rows[1][11] === 'Khurram' && rows[1][12] === 'verified' && rows[1][13] === 'unknown');
t('legacy row preserved byte-for-byte after insert (shifted to row 3)', JSON.stringify(rows[2]) === legacyRowBefore);
let threw = ''; try { threw = h({ action: 'solar-upsert', category: 'Panels', name: 'X', price: 5, unit: 'per panel', brand: 'B', model: 'M', specs: 'S', source: 'S', sourceCount: 1, lastVerified: '2026-12-17', status: 'pending', gstTreatment: 'unknown', verifiedBy: 'K' }).error; } catch (e) { threw = e.message; }
t('non-verified status rejected by Apps Script too', /status/.test(threw));
threw = ''; try { threw = h({ action: 'solar-upsert', category: 'Panels', name: 'X', price: 5, unit: 'per panel', brand: 'B', model: 'M', specs: 'S', source: '=HYPERLINK()', sourceCount: 1, lastVerified: '2026-12-17', status: 'verified', gstTreatment: 'unknown', verifiedBy: 'K' }).error; } catch (e) { threw = e.message; }
t('formula-injection source rejected', /source/.test(threw));
const read = vm.runInContext('readSolarRowsFull_', ctx)(sheet);
t('read returns evidence fields', read[0].brand === 'ZZ' && read[0].gstTreatment === 'unknown' && read[0].lastVerified === '2026-12-17' && read[1].brand === '');
r = h({ action: 'solar-delete-v2', category: 'Panels', name: 'ZZ-TEST Panel' }); t('delete test row restores original sheet', r.ok && rows.length === 2 && JSON.stringify(rows[1]) === legacyRowBefore);
console.log(`solar phase1b: ${pass} passed, ${fail} failed`); if (fail) process.exit(1);
