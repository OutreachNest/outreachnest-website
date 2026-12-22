// Solar end to end, no network: verifier sign-in -> Worker write -> Apps Script (repo Code.gs + phase1b patch, same order as activation)
// -> fake five-column sheet -> public and verifier /api/solar -> market.html classification.
import fs from 'node:fs'; import vm from 'node:vm'; import crypto from 'node:crypto';
import { t, summary, root, FakeKV } from './harness.mjs';
if (!process.env.PATCHED_WORKER) { console.error('Run via run_all.sh'); process.exit(2); }
const W = await import(process.env.PATCHED_WORKER);
const LIM = (await import('./fake_limiter.mjs')).makeLimiterFactory(W.SvLimiter);
const H = fs.readFileSync(process.env.PATCHED_MARKET, 'utf8');
const seClassify = new Function(H.slice(H.indexOf('// ==== SOLAR_EQ BEGIN'), H.indexOf('// ==== SOLAR_EQ END ====')) + '\nreturn seClassify;')();

class Sheet {
  constructor(rows) { this.rows = rows; }
  getLastRow() { return this.rows.length; } getLastColumn() { return Math.max(...this.rows.map((r) => r.length)); } getMaxRows() { return 100; }
  insertRowBefore(n) { this.rows.splice(n - 1, 0, []); } deleteRow(n) { this.rows.splice(n - 1, 1); } setFrozenRows() {}
  getRange(r, c, nr = 1, nc = 1) { const s = this; const self = {
    getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (s.rows[r - 1 + i] || [])[c - 1 + j] ?? '')),
    setValues: (v) => { v.forEach((row, i) => { s.rows[r - 1 + i] ||= []; row.forEach((x, j) => { s.rows[r - 1 + i][c - 1 + j] = x; }); }); return self; },
    getValue: () => (s.rows[r - 1] || [])[c - 1] ?? '', setValue: (x) => { s.rows[r - 1] ||= []; s.rows[r - 1][c - 1] = x; return self; },
    setNumberFormat: () => self, setFontWeight: () => self }; return self; }
}
const HEAD = ['Category', 'Name', 'Price', 'Unit', 'UpdatedAt'];
const LEGACY = [['Panels', 'Longi 550W Mono PERC', 28500, 'per panel', '3 Dec 2026'], ['Inverters', 'Solis 5kW Hybrid', 85000, 'per unit', '3 Dec 2026']];
const FUEL_SECRET = 'TEST_FUEL_SECRET';
function script(patched) {
  const sheet = new Sheet([HEAD.slice(), ...LEGACY.map((r) => r.slice())]);
  const c = { console, Date, Math, JSON, parseFloat, parseInt, isNaN, isFinite, String, Number, Object, Array, RegExp, Error,
    SpreadsheetApp: { openById: () => ({ getSpreadsheetTimeZone: () => 'Asia/Karachi', getSheetByName: (n) => (n === 'Solar Prices' ? sheet : null) }), flush() {} },
    Utilities: { formatDate: (d) => d.toISOString().slice(0, 10) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType() { return this; }, getContent: () => s }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k === 'FUEL_API_SECRET' ? FUEL_SECRET : null) }) }, Logger: { log() {} } };
  vm.createContext(c); vm.runInContext(fs.readFileSync(root + 'Code.gs', 'utf8'), c);
  if (patched) vm.runInContext(fs.readFileSync(root + 'phase1b/apps_script_v40_solar.gs', 'utf8'), c);
  return { sheet, c };
}
let GS = script(true);
globalThis.fetch = async (u, o) => {
  u = String(u); if (!u.startsWith('https://script.test')) throw new Error('network blocked in test');
  const out = !o || !o.method || o.method === 'GET'
    ? vm.runInContext('doGet', GS.c)({ parameter: Object.fromEntries(new URL(u).searchParams) })
    : vm.runInContext('doPost', GS.c)({ postData: { contents: o.body } });
  return new Response(out.getContent());
};
const PW = 'pw-' + crypto.randomBytes(9).toString('hex'), salt = crypto.randomBytes(16);
const account = { id: 'editor-01', name: 'Test Editor', role: 'solar_admin', status: 'active', accountVersion: 1, salt: salt.toString('hex'), iterations: 10000, hash: crypto.pbkdf2Sync(PW, salt, 10000, 32, 'sha256').toString('hex') };
const kv = new FakeKV(), ORIGIN = 'https://getoutreachnest.com';
const env = { LICENSE_KV: kv, SV_LIMITER: LIM.forKv(kv), SESSION_SECRET: 'TEST_NOT_REAL_' + crypto.randomBytes(24).toString('hex'), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: FUEL_SECRET, SOLAR_VERIFIERS: JSON.stringify([account]), ASSETS: { fetch: async () => new Response('asset') } };
const req = async (path, init = {}) => { const r = await W.default.fetch(new Request(ORIGIN + path, init), env, { waitUntil() {} }); return { s: r.status, b: await r.json(), h: r.headers }; };
const base = { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' };
const li = await req('/api/verifier-login', { method: 'POST', headers: base, body: JSON.stringify({ id: 'editor-01', password: PW }) });
const cookie = (li.h.get('Set-Cookie') || '').split(';')[0];
t('verifier can sign in', li.s === 200 && cookie.startsWith('__Host-on_vsess='));
const write = (path, body) => req(path, { method: 'POST', headers: { ...base, Cookie: cookie, 'Idempotency-Key': crypto.randomUUID(), 'X-Request-Time': String(Date.now()) }, body: JSON.stringify(body) });
const pub = async () => (await req('/api/solar', { headers: { Referer: ORIGIN + '/market' } })).b;
const priv = async () => (await req('/api/solar', { headers: { Referer: ORIGIN + '/market', Cookie: cookie } })).b;
const day = (off) => new Date(Date.now() + 5 * 3600000 - off * 86400000).toISOString().slice(0, 10);
const legacy = { category: 'Panels', name: 'ZZ-TEST Panel', price: 100, unit: 'per panel' };
const full = { ...legacy, brand: 'ZZ', model: 'T1', specs: '1W', source: 'Test quotation (not real)', sourceCount: 1, lastVerified: day(0), status: 'verified', gstTreatment: 'unknown' };
const snap = () => JSON.stringify(GS.sheet.rows.filter((r) => LEGACY.some((l) => l[1] === r[1])).map((r) => r.slice(0, 5)));
const before = snap();

// backward compatibility: existing five-column rows
let p = await pub(), a = await priv();
t('five-column legacy rows are never public', p.allItems.length === 0 && p.panels.length === 0 && p.inverters.length === 0);
t('signed-in verifier still sees every legacy row (delete list)', a.allItems.length === 2);
t('legacy rows are not classified verified by the board', a.allItems.every((i) => seClassify(i, Date.now()).state === 'unverified'));

// invalid records never reach the sheet
const rowsBefore = GS.sheet.rows.length;
for (const [label, bad] of [['missing source', { ...full, source: '' }], ['client-supplied verifiedBy', { ...full, verifiedBy: 'x' }], ['future date', { ...full, lastVerified: day(-2) }], ['old date', { ...full, lastVerified: day(30) }], ['missing model', (({ model, ...r }) => r)(full)]]) {
  const r = await write('/api/solar-update', bad); t('invalid (' + label + ') -> 400 and nothing written', r.s === 400 && GS.sheet.rows.length === rowsBefore);
}
const anon = await req('/api/solar-update', { method: 'POST', headers: base, body: JSON.stringify(full) });
t('no session -> 401 and nothing written', anon.s === 401 && GS.sheet.rows.length === rowsBefore);

// save -> read -> public -> board
let r = await write('/api/solar-update', full);
t('verified save succeeds', r.s === 200 && r.b.ok === true);
t('sheet row carries evidence; verifier name is set by the server', GS.sheet.rows[1][5] === 'ZZ' && GS.sheet.rows[1][11] === 'Test Editor' && GS.sheet.rows[1][12] === 'verified');
p = await pub();
t('public API returns exactly the verified record', p.allItems.length === 1 && p.allItems[0].brand === 'ZZ' && p.allItems[0].verifiedBy === 'Test Editor' && p.panels.length === 1);
t('public API exposes no sheetRow and no legacy price', !/sheetRow|28500|85000/.test(JSON.stringify(p)));
t('board classifies the returned record as verified', seClassify(p.allItems[0], Date.now()).state === 'verified');
t('legacy rows A-E unchanged by the verified save', snap() === before);

// a price written without evidence must not stay verified
r = await write('/api/solar-update', { ...legacy, price: 999 });
p = await pub();
t('four-field write still accepted (backward compatible)', r.s === 200);
t('...and it drops the old verification, so the new price is not public', p.allItems.length === 0 && GS.sheet.rows[1][2] === 999 && GS.sheet.rows[1][12] === '' && !/999/.test(JSON.stringify(p)));

// delete
r = await write('/api/solar-delete', { category: 'Panels', name: 'ZZ-TEST Panel' });
t('delete removes the test row only', r.s === 200 && GS.sheet.rows.length === rowsBefore && snap() === before);

// Worker deployed before the Apps Script patch: no false success, nothing shown as verified
GS = script(false); await kv.delete('solar_prices');
r = await write('/api/solar-update', full);
t('unpatched Apps Script -> upstream_evidence_not_saved, not ok', r.s === 502 && r.b.error === 'upstream_evidence_not_saved');
t('...and the public API still shows nothing', (await pub()).allItems.length === 0);
summary('solar end-to-end');
