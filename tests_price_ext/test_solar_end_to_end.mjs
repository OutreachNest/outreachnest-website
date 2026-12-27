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
  getLastRow() { return this.rows.length; } getLastColumn() { return Math.max(...this.rows.map((r) => r.length)); } getMaxRows() { return 100; } getMaxColumns() { return 26; }
  insertRowBefore(n) { this.rows.splice(n - 1, 0, []); } deleteRow(n) { this.rows.splice(n - 1, 1); } setFrozenRows() {}
  getRange(r, c, nr = 1, nc = 1) { const s = this; const self = {
    getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (s.rows[r - 1 + i] || [])[c - 1 + j] ?? '')),
    setValues: (v) => { v.forEach((row, i) => { s.rows[r - 1 + i] ||= []; row.forEach((x, j) => { s.rows[r - 1 + i][c - 1 + j] = x; }); }); return self; },
    getValue: () => (s.rows[r - 1] || [])[c - 1] ?? '', setValue: (x) => { s.rows[r - 1] ||= []; s.rows[r - 1][c - 1] = x; return self; },
    setNumberFormat: () => self, getNumberFormats: () => Array.from({ length: nr }, () => Array(nc).fill('General')), setNumberFormats: () => self, getFormulas: () => Array.from({ length: nr }, () => Array(nc).fill('')), setFontWeight: () => self }; return self; }
}
const HEAD = ['Category', 'Name', 'Price', 'Unit', 'UpdatedAt'];
const LEGACY = [['Panels', 'Longi 550W Mono PERC', 28500, 'per panel', '3 Dec 2026'], ['Inverters', 'Solis 5kW Hybrid', 85000, 'per unit', '3 Dec 2026']];
const FUEL_SECRET = 'TEST_FUEL_SECRET';
// mode: 'v40' = patch + doPost routing edit; 'no-route' = patch pasted but routing edit forgotten; 'old' = live script before the patch
function script(mode) {
  const sheet = new Sheet([HEAD.slice(), ...LEGACY.map((r) => r.slice())]);
  const c = { console, Date, Math, JSON, parseFloat, parseInt, isNaN, isFinite, String, Number, Object, Array, RegExp, Error,
    SpreadsheetApp: { openById: () => ({ getSpreadsheetTimeZone: () => 'Asia/Karachi', getSheetByName: (n) => (n === 'Solar Prices' ? sheet : null) }), flush() {} },
    Utilities: { DigestAlgorithm: { SHA_256: 'sha256' }, computeDigest: (a, v) => [...crypto.createHash(a).update(v, 'utf8').digest()].map((b) => (b > 127 ? b - 256 : b)), formatDate: (d) => d.toISOString().slice(0, 10), Charset: {}, base64Encode: (b) => Buffer.from(b).toString('base64'), computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()] },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType() { return this; }, getContent: () => s }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
    PropertiesService: (() => { const mem = { FUEL_API_SECRET: FUEL_SECRET, SOLAR_SIGNING_SECRET: 'TEST_SIGNING_'.repeat(3) }; return { getScriptProperties: () => ({ getProperty: (k) => mem[k] ?? null, setProperty: (k, v) => { mem[k] = v; }, deleteProperty: (k) => { delete mem[k]; }, getProperties: () => ({ ...mem }) }) }; })(), Logger: { log() {} } };
  let code = fs.readFileSync(root + 'Code.gs', 'utf8');
  const OLD_ROUTE = "body.action === 'solar-upsert' || body.action === 'solar-delete'";
  if (!code.includes(OLD_ROUTE)) throw new Error('doPost routing line moved');
  if (mode === 'v40') code = code.replace(OLD_ROUTE, "/^solar-(upsert|delete)(-v2)?$/.test(body.action)");
  if (mode === 'v40') code = code.replace('  // ── 3. Lock', "  if (body.action === 'solar-read-v2') { return handleSolarRead_(body); }\n  if (/^solar-(upsert|delete)(-v2)?$/.test(body.action)) { return handleSolarPost_(body); }\n  // ── 3. Lock");
  vm.createContext(c); vm.runInContext(code, c);
  if (mode !== 'old') vm.runInContext(fs.readFileSync(root + 'phase1b/apps_script_v40_solar.gs', 'utf8'), c);
  return { sheet, c };
}
let GS = script('v40');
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
const env = { LICENSE_KV: kv, SOLAR_SHOW_TEST_RECORDS: 'yes', /* these fixtures are named ZZ-TEST, which the public board now hides */ SV_LIMITER: LIM.forKv(kv), SESSION_SECRET: 'TEST_NOT_REAL_' + crypto.randomBytes(24).toString('hex'), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: FUEL_SECRET, SOLAR_VERIFIERS: JSON.stringify([account]), ASSETS: { fetch: async () => new Response('asset') } };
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
// 27 Dec 2026 (intentional): /api/solar-update is add-only now, so tests that changed an existing row use /api/solar-edit with the row's revision.
// Revision of the last matching ZZ-TEST row as a signed-in verifier sees it.
const delRev = async () => { await kv.delete('solar_prices'); const hit = (await priv()).allItems.filter((i) => /^zz-test/i.test(i.name.trim())).pop(); return hit ? hit.rev : '0'.repeat(64); };
const update = async (o) => write('/api/solar-edit', { ...o, originalCategory: o.category, expectRev: (await priv()).allItems.find((i) => i.name === o.name).rev, reverified: true });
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
t('public API returns exactly the verified record', p.allItems.length === 1 && p.allItems[0].brand === 'ZZ' && p.allItems[0].verifiedBy === 'withheld' && !JSON.stringify(p).includes('Test Editor') && p.panels.length === 1);
t('public API exposes no sheetRow and no legacy price', !/sheetRow|28500|85000/.test(JSON.stringify(p)));
t('board classifies the returned record as verified', seClassify(p.allItems[0], Date.now()).state === 'verified');
t('legacy rows A-E unchanged by the verified save', snap() === before);

// ---- incomplete evidence on a previously verified record
const row = () => GS.sheet.rows[1];
const frozen = () => JSON.stringify(GS.sheet.rows);
let keep = frozen();
r = await write('/api/solar-update', { ...legacy, price: 999 });
t('four-field write onto a verified row is refused (409), sheet untouched', r.s === 409 && r.b.error === 'record_exists' && frozen() === keep);
t('...and the old verified price stays public', (await pub()).allItems[0]?.price === 100);
r = await write('/api/solar-update', { ...full, price: 999, source: '' });
t('partial evidence is rejected before the script is called', r.s === 400 && frozen() === keep);
r = await write('/api/solar-update', { ...full, price: 101 });
t('a complete record sent to the add route cannot change the row either', r.s === 409 && r.b.error === 'record_exists' && frozen() === keep);
r = await update({ ...full, price: 101 });
t('complete update is accepted and re-verified', r.s === 200 && r.b.verified === true && (await pub()).allItems[0].price === 101);
r = await write('/api/solar-update', { ...full, price: 5, model: 'T9' });
t('same name with a different model -> refused, nothing written', r.s === 409 && r.b.error === 'record_exists' && row()[2] === 101);

// ---- manual Sheet edits
for (const [col, label, val] of [[2, 'price', 777], [8, 'source', 'typed by hand'], [10, 'verification date', day(1)], [1, 'name', 'Renamed'], [14, 'signature', 'forged']]) {
  const orig = row()[col]; row()[col] = val; await kv.delete('solar_prices');
  const hidden = (await pub()).allItems.length === 0, seen = (await priv()).allItems.find((i) => i.sheetRow === 2);
  t('manual edit of ' + label + ' -> not public, verifier sees "modified"', hidden && seen.status === 'modified' && seClassify(seen, Date.now()).state !== 'verified');
  row()[col] = orig;
}
await kv.delete('solar_prices');
t('restoring the cells restores verification', (await pub()).allItems.length === 1);
row()[2] = 777;
r = await update({ ...full, price: 102 });
t('a full re-verification repairs a modified row', r.s === 200 && (await pub()).allItems[0].price === 102);
t('the signature never leaves the script (public or verifier)', !JSON.stringify([await pub(), await priv()]).includes(row()[14]));

// ---- stale verification (14-day policy)
const realNow = Date.now; const item = (await pub()).allItems[0];
t('15 days later the same record is classified stale, not verified', seClassify(item, realNow() + 15 * 86400000).state !== 'verified');

// ---- partial failure and rollback inside the script
const realRange = GS.sheet.getRange.bind(GS.sheet);
function failing(kind) {          // break only the 15-cell row write
  let done = false;
  GS.sheet.getRange = (...a) => { const g = realRange(...a); if (a[3] !== 15 || done) return g;
    const set = g.setValues;
    g.setValues = (v) => { done = true; if (kind === 'throw-half') { set([v[0].slice(0, 5).concat(realRange(a[0], 6, 1, 10).getValues()[0])]); throw new Error('Service Spreadsheets failed'); }
      set([v[0].slice(0, 14).concat([''])]); return g; };
    return g; };
}
for (const kind of ['throw-half', 'drop-cell']) {
  await kv.delete('solar_prices'); keep = frozen(); failing(kind);
  r = await write('/api/solar-update', { ...full, price: 555 });
  GS.sheet.getRange = realRange;
  t(kind + ' on update: not ok, previous row restored exactly', r.b.ok !== true && frozen() === keep);
  t(kind + ' on update: unverified price is not public', !/555/.test(JSON.stringify(await pub())));
  keep = frozen(); failing(kind);
  r = await write('/api/solar-update', { ...full, name: 'ZZ-TEST New', price: 556 });
  GS.sheet.getRange = realRange;
  t(kind + ' on insert: not ok, inserted row removed', r.b.ok !== true && frozen() === keep);
}

// ---- duplicates and delete safety
GS.sheet.rows.push(row().slice()); keep = frozen(); await kv.delete('solar_prices');
r = await write('/api/solar-update', { ...full, price: 600 });
t('duplicate category/name: update refused, nothing changed', r.s === 409 && r.b.error === 'duplicate_record' && frozen() === keep);
// 27 Dec 2026 (intentional): every delete now names the revision of the row it was shown, so these delete calls send it.
r = await write('/api/solar-delete', { category: 'Panels', name: '  zz-test   PANEL ', expectRev: await delRev() });
t('duplicate category/name: delete refused, no row removed', r.s === 409 && frozen() === keep);
GS.sheet.rows.pop();
r = await write('/api/solar-delete', { category: 'Panels', name: 'ZZ-TEST Panel', expectRev: await delRev() });
t('delete removes exactly the test row', r.s === 200 && GS.sheet.rows.length === rowsBefore && snap() === before);
r = await write('/api/solar-update', { ...legacy, name: 'ZZ-TEST Legacy' });
t('four-field write on a row without evidence still works and stays unpublished', r.s === 200 && r.b.verified === false && (await pub()).allItems.length === 0);
r = await write('/api/solar-delete', { category: 'Panels', name: 'ZZ-TEST Legacy', expectRev: await delRev() });
t('legacy rows A-E unchanged after the whole run', r.s === 200 && snap() === before);

// ---- new Worker + script without the patch (or without the routing line): nothing may be written
for (const mode of ['old', 'no-route']) {
  GS = script(mode); await kv.delete('solar_prices'); keep = frozen();
  for (const [label, path, body] of [['evidence write', '/api/solar-update', full], ['four-field write', '/api/solar-update', { ...legacy, name: LEGACY[0][1], price: 1 }], ['delete', '/api/solar-delete', { category: 'Panels', name: LEGACY[0][1], expectRev: '0'.repeat(64) }]]) {
    r = await write(path, body);
    t(mode + ' script, ' + label + ' -> upstream_script_outdated, sheet unchanged', r.s === 502 && r.b.error === 'upstream_script_outdated' && frozen() === keep);
  }
}

// ---- script rolled back after verified rows exist: stale status must not be trusted
GS = script('v40'); await kv.delete('solar_prices');
r = await write('/api/solar-update', full);
const rowsV40 = GS.sheet.rows;
GS = script('old'); GS.sheet.rows = rowsV40; rowsV40[1][2] = 888; await kv.delete('solar_prices');
p = await pub();
t('after script rollback nothing is published as verified', r.s === 200 && p.allItems.length === 0 && !/888/.test(JSON.stringify(p)));
t('after script rollback the verifier sees the row without a status', (await priv()).allItems.some((i) => i.price === 888 && !i.status));
summary('solar end-to-end');
