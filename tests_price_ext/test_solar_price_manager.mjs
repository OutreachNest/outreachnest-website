// Solar price manager (SIMULATED: real Worker + repo Code.gs + phase1b patch in a vm, fake Sheet/KV; no live service). Harness as in verifier sign-in -> Worker write -> Apps Script (repo Code.gs + phase1b patch, same order as activation)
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
const env = { LICENSE_KV: kv, SV_LIMITER: LIM.forKv(kv), SESSION_SECRET: 'TEST_NOT_REAL_' + crypto.randomBytes(24).toString('hex'), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: FUEL_SECRET, SOLAR_VERIFIERS: JSON.stringify([account]), ASSETS: { fetch: async () => new Response('asset') } };
env.SV_LIMITER._bind(env);   // the collector runs inside the Durable Object, which sees the same bindings
const req = async (path, init = {}) => { const r = await W.default.fetch(new Request(ORIGIN + path, init), env, { waitUntil() {} }); return { s: r.status, b: await r.json(), h: r.headers }; };
const base = { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' };
const li = await req('/api/verifier-login', { method: 'POST', headers: base, body: JSON.stringify({ id: 'editor-01', password: PW }) });
const cookie = (li.h.get('Set-Cookie') || '').split(';')[0];
t('verifier can sign in', li.s === 200 && cookie.startsWith('__Host-on_vsess='));
const write = (path, body) => req(path, { method: 'POST', headers: { ...base, Cookie: cookie, 'Idempotency-Key': crypto.randomUUID(), 'X-Request-Time': String(Date.now()) }, body: JSON.stringify(body) });
const pub = async () => (await req('/api/solar', { headers: { Referer: ORIGIN + '/market' } })).b;
const priv = async () => (await req('/api/solar', { headers: { Referer: ORIGIN + '/market', Cookie: cookie } })).b;
const day = (off) => new Date(Date.now() + 5 * 3600000 - off * 86400000).toISOString().slice(0, 10);

const F = { category: 'Panels', name: 'QA-ITEM PM', price: 100, unit: 'per panel', brand: 'QA', model: 'M1', specs: '1W', source: 'Test only', sourceCount: 1, lastVerified: day(2), status: 'verified', gstTreatment: 'unknown' };
const rowsFor = () => GS.sheet.rows.filter((r) => r[1] === F.name);
const revOf = async (name = F.name, category) => ((await priv()).allItems.find((i) => i.name === name && (!category || i.category === category)) || {}).rev || '0'.repeat(64);
const edit = async ({ staleRev, ...o } = {}) => write('/api/solar-edit', { ...F, originalCategory: 'Panels', expectRev: staleRev || await revOf(o.name || F.name), reverified: false, ...o });
const audits = () => [...kv.m.keys()].filter((k) => k.startsWith('solar_audit:')).map((k) => JSON.parse(kv.m.get(k)));
let r = await write('/api/solar-update', F); t('1 add temporary record', r.s === 200 && rowsFor().length === 1);
r = await edit({ price: 120 }); t('price change without re-verification is refused', r.s === 409 && r.b.error === 'reverification_required' && rowsFor()[0][2] === 100);
r = await edit({ source: 'Other', reverified: false }); t('evidence change without re-verification is refused', r.b.error === 'reverification_required');
r = await edit({ price: 120, reverified: true, lastVerified: day(3) }); t('verification date cannot move back', r.b.error === 'date_moved_back');
r = await edit({ price: 120, reverified: true, staleRev: 'a'.repeat(64) }); t('stale copy is refused', r.b.error === 'stale_record');
r = await edit({ price: 120, reverified: true, lastVerified: day(0) });
t('2 edit saves', r.s === 200 && rowsFor()[0][2] === 120);
t('3 no duplicate, same name (record ID)', rowsFor().length === 1 && rowsFor()[0][10] === day(0));
t('6 audit keeps who and the previous values', audits().some((a) => a.op === 'solar-edit' && a.outcome === 'ok' && a.verifierId === 'editor-01' && a.previous && a.previous.price === 100 && a.previous.lastVerified === day(2)));
const now = { price: 120, lastVerified: day(0) };
r = await edit({ ...now, brand: 'QA2', model: 'M2', reverified: true });
t('brand/model edit in place (with the Apps Script line)', r.s === 200 && rowsFor().length === 1 && rowsFor()[0][5] === 'QA2' && rowsFor()[0][6] === 'M2');
{ const patched = GS; GS = script('v40'); const src = fs.readFileSync(root + 'phase1b/apps_script_v40_solar.gs', 'utf8').replace('body.identityChange !== true && ', ''); vm.runInContext(src, GS.c);   // the script as installed today
  await write('/api/solar-update', F); const before = JSON.stringify(GS.sheet.rows);
  r = await edit({ price: 100, brand: 'QA3', reverified: true });
  t('today\'s live script: brand edit refused clearly, nothing changed', r.b.error === 'identity_change_not_installed' && JSON.stringify(GS.sheet.rows) === before);
  r = await edit({ price: 130, reverified: true, lastVerified: day(0) }); t('today\'s live script: price edit works', r.s === 200 && rowsFor().length === 1 && rowsFor()[0][2] === 130); GS = patched; }
r = await edit({ ...now, category: 'Inverters', unit: 'per unit', reverified: true });
t('category move leaves one row, in the new category', r.s === 200 && rowsFor().length === 1 && rowsFor()[0][0] === 'Inverters');
r = await edit({ name: 'QA-ITEM missing', ...now }); t('unknown record -> nothing created', r.b.error === 'record_not_found' && !GS.sheet.rows.some((x) => x[1] === 'QA-ITEM missing'));
for (const [label, bad] of [['zero price', { price: 0 }], ['text price', { price: '5' }], ['future date', { lastVerified: day(-2) }], ['old date', { lastVerified: day(30) }], ['bad date', { lastVerified: '1 Jan' }]]) {
  r = await edit({ ...now, originalCategory: 'Inverters', category: 'Inverters', unit: 'per unit', ...bad }); t('7 ' + label + ' rejected', r.s === 400);
}
r = await req('/api/solar-edit', { method: 'POST', headers: base, body: JSON.stringify(F) }); t('8 edit without sign-in -> 401', r.s === 401);
const prevPriceRow = JSON.stringify(rowsFor());
r = await req('/api/solar-delete', { method: 'POST', headers: base, body: JSON.stringify({ category: 'Inverters', name: F.name }) }); t('8 delete without sign-in -> 401, row kept', r.s === 401 && JSON.stringify(rowsFor()) === prevPriceRow);
const others = JSON.stringify(GS.sheet.rows.filter((x) => x[1] !== F.name));
r = await write('/api/solar-delete', { category: 'Inverters', name: F.name, expectRev: await revOf(F.name) });
t('4+5 delete confirmed by Sheet read-back', r.s === 200 && r.b.readback === 'confirmed' && rowsFor().length === 0);
t('other rows untouched', JSON.stringify(GS.sheet.rows.filter((x) => x[1] !== F.name)) === others);
r = await write('/api/solar-update', { ...F, name: 'ZZ-TEST hidden' }); const pl = await pub();
t('internal ZZ-TEST records never public', r.s === 200 && !JSON.stringify(pl).includes('ZZ-TEST'));

// ── Automation ──
const auto = (a, h = {}) => req('/api/solar-auto/' + a, a === 'status' ? { headers: { Cookie: cookie, ...h } } : { method: 'POST', headers: { ...base, Cookie: cookie, 'Idempotency-Key': crypto.randomUUID(), 'X-Request-Time': String(Date.now()), ...h }, body: '{}' });
r = await auto('status'); t('status: off, nothing configured', r.s === 200 && r.b.enabled === false && r.b.sources.length === 0 && r.b.nextRun === null);
r = await req('/api/solar-auto/status'); t('8 status needs sign-in', r.s === 401);
r = await auto('enable'); t('cannot enable without an authorized source', r.s === 409 && r.b.error === 'no_authorized_sources');
r = await auto('run'); t('cannot run without an authorized source', r.s === 409);
const FEED = 'https://feed.test/p.json?key=SECRETKEY'; let feedUp = false, feedCalls = 0;
const gsFetch = globalThis.fetch;
globalThis.fetch = async (u, o) => { if (String(u).startsWith('https://feed.test')) { feedCalls++; return feedUp ? new Response(JSON.stringify({ published: day(0), items: [{ category: 'panel', model: 'Feed Panel', spec: '550W', unit: 'PKR/W', price: 30 }] })) : new Response('', { status: 500 }); } return gsFetch(u, o); };
const sheets = { 'Solar Prices': GS.sheet };
GS.c.SpreadsheetApp.openById = () => ({ getSpreadsheetTimeZone: () => 'Asia/Karachi', getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = new Sheet([])) });
env.SOLAR_MARKET_FEEDS = JSON.stringify([{ name: 'Test feed', url: FEED, permission: 'test only' }]);
const Code = fs.readFileSync(root + 'Code.gs', 'utf8');
t('Code.gs carries the Solar Market routes', Code.includes('solar-market-upsert'));
r = await auto('run'); t('run refused while disabled, feed untouched', r.s === 409 && r.b.error === 'automation_disabled' && feedCalls === 0);
await W.default.scheduled({}, { ...env, LICENSE_KV: kv }, { waitUntil: (p) => p.catch(() => {}) }); await new Promise((z) => setTimeout(z, 200));
t('cron does not collect while disabled', feedCalls === 0);
r = await auto('enable'); t('admin enables', r.s === 200 && r.b.status.enabled === true && !!r.b.status.nextRun);
t('feed URL (may hold a key) never sent to the browser', !JSON.stringify(r.b).includes('SECRETKEY'));
r = await auto('run'); t('10 collector failure reported', r.s === 200 && r.b.run.ok === false && !!r.b.status.error && !r.b.status.lastSuccess);
feedUp = true; const solarBefore = JSON.stringify(GS.sheet.rows);
r = await auto('run'); t('10 recovers on the next run', r.s === 200 && r.b.run.ok === true && !!r.b.status.lastSuccess && r.b.status.history.length === 2);
t('11 collected data is Pending only', r.b.status.pending.length === 1 && JSON.stringify(GS.sheet.rows) === solarBefore && !JSON.stringify(await pub()).includes('Feed Panel'));
r = await req('/api/solar-market', { headers: { Referer: ORIGIN + '/market' } }); t('11 pending prices not on the public market route', r.s === 200 && r.b.items.length === 0);
r = await auto('run'); t('9 second collection adds no duplicate', r.b.status.pending.length === 1);
const key = crypto.randomUUID(); await auto('disable', { 'Idempotency-Key': key }); r = await auto('disable', { 'Idempotency-Key': key }); t('replayed admin request refused', r.s === 409 && r.b.error === 'duplicate_request');
r = await auto('enable', { Origin: 'https://evil.test' }); t('cross-origin admin request refused', r.s === 403);
env.SOLAR_VERIFIERS = JSON.stringify([{ ...account, role: 'solar_editor' }]);
r = await auto('enable'); t('8 editor role cannot control automation', r.s === 403 || r.s === 401);
summary('solar price manager');
