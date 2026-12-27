// Solar price manager: concurrency, failure recovery and public exposure (SIMULATED: real Worker + repo Code.gs + phase1b patch in a vm, fake Sheet/KV; no live service). Harness as in verifier sign-in -> Worker write -> Apps Script (repo Code.gs + phase1b patch, same order as activation)
// -> fake five-column sheet -> public and verifier /api/solar -> market.html classification.
import fs from 'node:fs'; import vm from 'node:vm'; import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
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
const req = async (path, init = {}) => { const r = await W.default.fetch(new Request(ORIGIN + path, init), env, { waitUntil() {} }); return { s: r.status, b: await r.json(), h: r.headers }; };
const base = { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' };
const li = await req('/api/verifier-login', { method: 'POST', headers: base, body: JSON.stringify({ id: 'editor-01', password: PW }) });
const cookie = (li.h.get('Set-Cookie') || '').split(';')[0];
t('verifier can sign in', li.s === 200 && cookie.startsWith('__Host-on_vsess='));
const write = (path, body) => req(path, { method: 'POST', headers: { ...base, Cookie: cookie, 'Idempotency-Key': crypto.randomUUID(), 'X-Request-Time': String(Date.now()) }, body: JSON.stringify(body) });
const pub = async () => (await req('/api/solar', { headers: { Referer: ORIGIN + '/market' } })).b;
const priv = async () => (await req('/api/solar', { headers: { Referer: ORIGIN + '/market', Cookie: cookie } })).b;
const day = (off) => new Date(Date.now() + 5 * 3600000 - off * 86400000).toISOString().slice(0, 10);


const F = { category: 'Panels', name: 'QA-ITEM Safe', price: 100, unit: 'per panel', brand: 'QA', model: 'M1', specs: '1W', source: 'Test only', sourceCount: 1, lastVerified: day(2), status: 'verified', gstTreatment: 'unknown' };
const real = globalThis.fetch; let hook = null, delay = 0;
globalThis.fetch = async (u, o) => { const b = o && o.body ? JSON.parse(o.body) : null;
  if (delay && String(u).startsWith('https://script.test')) await new Promise((z) => setTimeout(z, delay));
  if (hook) { const out = await hook(b, () => real(u, o)); if (out !== undefined) return out; }
  return real(u, o); };
const reply = (o) => new Response(JSON.stringify(o));
const reset = async () => { hook = null; delay = 0; GS = script('v40'); for (const k of [...kv.m.keys()]) kv.m.delete(k); env.SV_LIMITER = LIM.forKv({}); await write('/api/solar-update', { ...F, createOnly: true }); };
const rows = (name = F.name) => GS.sheet.rows.filter((x) => x[1] === name);
const rev = async (name = F.name) => (await priv()).allItems.find((i) => i.name === name).rev;
const audits = () => [...kv.m.keys()].filter((k) => k.startsWith('solar_audit:')).map((k) => JSON.parse(kv.m.get(k)));
const edit = (expectRev, o) => write('/api/solar-edit', { ...F, originalCategory: 'Panels', expectRev, reverified: true, ...o });
const del = async (o) => write('/api/solar-delete', { category: 'Panels', name: F.name, ...o, expectRev: (o && o.expectRev) || await rev() });
let r;

// ── concurrency ──
await reset(); let token = await rev();
t('token is given to signed-in verifiers only', /^[0-9a-f]{64}$/.test(token) && !JSON.stringify(await pub()).includes('"rev"'));
delay = 15; let both = await Promise.all([edit(token, { price: 111 }), edit(token, { price: 222 })]); delay = 0;
const won = both.filter((x) => x.s === 200), lost = both.filter((x) => x.s === 409);
t('two simultaneous edits: exactly one succeeds, the other is told', won.length === 1 && lost.length === 1 && ['write_in_progress', 'stale_record'].includes(lost[0].b.error));
const winner = rows()[0][2]; r = await edit(token, { price: winner === 111 ? 222 : 111 });
t('the loser retrying with its old copy is refused; winner value stays', r.b.error === 'stale_record' && rows().length === 1 && rows()[0][2] === winner);
// The live script (main, patch revision 11): stand-in for the deployed version. It ignores createOnly, expectRev and moveFrom.
const liveSrc = execFileSync('git', ['show', 'bdb9c25:phase1b/apps_script_v40_solar.gs'], { cwd: root, encoding: 'utf8' });
// control: without the lock and with the live script the same two requests BOTH succeed, so the test above really reproduces the race
await reset(); vm.runInContext(liveSrc, GS.c); token = await rev(); const lim = env.SV_LIMITER;
env.SV_LIMITER = { idFromName: (n) => n, get: () => ({ fetch: async (u, i) => /\/(un)?lock$/.test(u) ? reply({ ok: true }) : lim.get().fetch(u, i) }) };
delay = 15; both = await Promise.all([edit(token, { price: 111 }), edit(token, { price: 222 })]); delay = 0;
t('control (lock removed, live script): both report success, one value is silently lost', both.every((x) => x.s === 200));
await reset(); token = await rev(); env.SV_LIMITER = { idFromName: (n) => n, get: () => ({ fetch: async (u, i) => /\/(un)?lock$/.test(u) ? reply({ ok: true }) : lim.get().fetch(u, i) }) };
delay = 15; both = await Promise.all([edit(token, { price: 111 }), edit(token, { price: 222 })]); delay = 0;
t('lock removed, patched script: its own revision check still lets only one edit through', both.filter((x) => x.s === 200).length === 1);
await reset(); token = await rev(); r = await edit(token, { source: 'Changed by A' }); r = await edit(token, { specs: 'Changed by B' });
t('same price and date but another field changed: old copy still refused', r.b.error === 'stale_record' && rows()[0][8] === 'Changed by A');
await reset(); token = await rev(); GS.sheet.rows.find((x) => x[1] === F.name)[2] = 999; r = await edit(token, { price: 111 });
t('hand edit in the Sheet after loading: edit refused', r.b.error === 'stale_record' && rows()[0][2] === 999);
await reset(); token = await rev(); await edit(token, { price: 111 }); r = await del({ expectRev: token });
t('delete from an outdated list is refused', r.b.error === 'stale_record' && rows().length === 1);
r = await write('/api/solar-update', { ...F, price: 500, createOnly: true }); t('Add New cannot overwrite an existing record', r.s === 409 && r.b.error === 'record_exists' && rows()[0][2] === 111);
await reset(); delay = 15; const G = { ...F, name: 'QA-ITEM Twin', createOnly: true };
both = await Promise.all([write('/api/solar-update', { ...G, price: 1 }), write('/api/solar-update', { ...G, price: 2 })]); delay = 0;
t('two simultaneous Add New of one name: one row, one winner', rows(G.name).length === 1 && both.filter((x) => x.s === 200).length === 1);
await reset(); token = await rev(); hook = async (b, go) => { if (b && b.action === 'solar-upsert-v2') { await go(); const e = new Error('t'); e.name = 'TimeoutError'; throw e; } };
r = await edit(token, { price: 111 }); hook = null; const other = await edit(await rev(), { price: 333 });
t('after an unknown outcome other writes wait (lease kept)', r.s === 504 && other.b.error === 'write_in_progress');

// ── category move: every failure keeps at least one copy and is reported ──
// These cover the two-step fallback that runs while the live script cannot move a row itself.
const move = async (fault) => { await reset(); vm.runInContext(liveSrc, GS.c); const tk = await rev(); hook = fault; const res = await edit(tk, { category: 'Inverters', unit: 'per unit' }); hook = null; return { res, tk }; };
const cats = () => rows().map((x) => x[0]).sort().join();
const timeout = () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; };
let m;
m = await move(async (b) => b && b.action === 'solar-upsert-v2' ? reply({ ok: false, error: 'write_failed', solarSchema: 2 }) : undefined);
t('move / new row refused: old row only', m.res.b.ok !== true && cats() === 'Panels');
m = await move(async (b) => b && b.action === 'solar-upsert-v2' ? reply({ ok: true, evidence: true, solarSchema: 2 }) : undefined);
t('move / script says saved but row is absent: old row NOT deleted', m.res.b.error === 'category_move_incomplete' && m.res.b.reason === 'new_row_unconfirmed' && cats() === 'Panels');
let wrote = false;
m = await move(async (b, go) => { if (b && b.action === 'solar-upsert-v2') wrote = true; if (wrote && b && b.action === 'solar-read-v2') return reply({ ok: false }); });
t('move / cannot read back the new row: old row NOT deleted', m.res.b.reason === 'new_row_unconfirmed' && cats() === 'Inverters,Panels');
m = await move(async (b, go) => { if (b && b.action === 'solar-upsert-v2') { const x = await go(); GS.sheet.rows.find((y) => y[1] === F.name && y[0] === 'Panels')[2] = 999; return x; } });
t('move / old row changed by hand meanwhile: kept', m.res.b.reason === 'old_row_changed' && cats() === 'Inverters,Panels');
m = await move(async (b) => b && b.action === 'solar-delete-v2' ? reply({ ok: false, error: 'delete_failed', solarSchema: 2 }) : undefined);
t('move / delete refused: both rows, reported with reason', m.res.s === 502 && m.res.b.reason === 'old_row_not_removed' && cats() === 'Inverters,Panels' && audits().some((a) => a.outcome === 'category_move_incomplete'));
r = await edit(m.tk, { category: 'Inverters', unit: 'per unit' });
t('move / saving again finishes it: exactly one row', r.s === 200 && cats() === 'Inverters');
r = await edit(m.tk, { category: 'Inverters', unit: 'per unit' }); t('move / saving once more is a no-op, not an error or a duplicate', r.b.status === 'already_applied' && cats() === 'Inverters');
m = await move(async (b, go) => { if (b && b.action === 'solar-delete-v2') { await go(); timeout(); } });
t('move / delete reply lost after it applied: reported unconfirmed, new row intact', m.res.b.reason === 'old_row_unconfirmed' && cats() === 'Inverters');
let deleted = false;
m = await move(async (b) => { if (b && b.action === 'solar-delete-v2') deleted = true; else if (deleted && b && b.action === 'solar-read-v2') return reply({ ok: false }); });
t('move / cannot confirm removal: reported, new row intact', m.res.b.reason === 'old_row_unconfirmed' && cats() === 'Inverters');
await reset(); GS.sheet.rows.push(['Inverters', 'qa-item  SAFE\u200b', 1, 'per unit', '1 Jan 2026']); r = await edit(await rev(), { category: 'Inverters', unit: 'per unit' });
t('move onto a look-alike name in the target category is refused', r.b.error === 'duplicate_record' && GS.sheet.rows.some((x) => x[1] === 'qa-item  SAFE\u200b' && x[2] === 1) && rows().length === 1);

// ── delete read-back ──
await reset(); hook = async (b) => b && b.action === 'solar-delete-v2' ? reply({ ok: true, status: 'deleted', solarSchema: 2 }) : undefined; r = await del({});
t('delete / script says deleted but row is there: not reported as success', r.s === 502 && r.b.error === 'upstream_delete_unconfirmed' && rows().length === 1);
await reset(); let gone = false; hook = async (b) => { if (b && b.action === 'solar-delete-v2') gone = true; else if (gone && b && b.action === 'solar-read-v2') return reply({ ok: false }); };
r = await del({}); t('delete / read-back impossible: says so and audit records it', r.s === 200 && r.b.readback === 'unavailable' && audits().some((a) => a.readback === 'unavailable'));
await reset(); hook = async (b) => b && b.action === 'solar-delete-v2' ? timeout() : undefined; r = await del({});
t('delete / timeout: not success, row kept', r.s === 504 && rows().length === 1);

// ── public exposure ──
await reset();
kv.m.set('solar_market', JSON.stringify([{ category: 'panel', model: 'PENDING-ONLY', spec: '550W', unit: 'PKR/W', price: 30, city: '', source: 'x', url: 'https://x.test', published: day(0) }]));
const market = async () => (await req('/api/solar-market', { headers: { Referer: ORIGIN + '/market' } })).b;
for (const v of [undefined, '', 'true', '1', 'YES', 'yes ', 'on']) { env.SOLAR_MARKET_PUBLIC = v; t('SOLAR_MARKET_PUBLIC=' + JSON.stringify(v) + ' publishes nothing', (await market()).items.length === 0); }
delete env.SOLAR_MARKET_PUBLIC;
t('pending rows never appear in the verified list', !JSON.stringify(await pub()).includes('PENDING-ONLY') && !JSON.stringify(await priv()).includes('PENDING-ONLY'));
t('wrangler.toml does not set the public or test-record switches', !/SOLAR_MARKET_PUBLIC|SOLAR_SHOW_TEST_RECORDS/.test(fs.readFileSync(root + 'wrangler.toml', 'utf8')));
const src = fs.readFileSync(root + '_worker.js', 'utf8');
t('no code path assigns either switch', !/env\.(SOLAR_MARKET_PUBLIC|SOLAR_SHOW_TEST_RECORDS)\s*=[^=]/.test(src) && !/put\(\s*'SOLAR_MARKET_PUBLIC/.test(src));
await write('/api/solar-update', { ...F, name: 'ZZ\u200b-TEST look-alike', createOnly: true });
t('test records hidden by default, including look-alike spelling', !(await pub()).allItems.some((i) => /TEST look/.test(i.name)));

// ── live script today (no Solar Market routes): the new actions are refused and nothing is written ──
{ const code = fs.readFileSync(root + 'Code.gs', 'utf8').replace(/    if \(body\.action === 'solar-market-[^\n]*\n/g, '').replace(/\n\/\/ ==== SOLAR_MARKET BEGIN[\s\S]*?\/\/ ==== SOLAR_MARKET END ====\n/, '');
  t('simulated live script has no Solar Market code', !/solar-market|SM_TAB/.test(code));
  const g = script('v40'); let touched = 0; g.c.SpreadsheetApp.openById = () => { touched++; return { getSheetByName: () => null, insertSheet: () => { touched++; } }; };
  vm.runInContext(code, g.c);
  for (const action of ['solar-market-read', 'solar-market-upsert']) { const out = JSON.parse(vm.runInContext('doPost', g.c)({ postData: { contents: JSON.stringify({ secret: FUEL_SECRET, action, rows: [] }) } }).getContent()); t('live script rejects ' + action + ' before opening any sheet', out.ok === false && /date/i.test(out.error) && touched === 0); } }
// Lease retry: holding the lease must never skip createOnly / expectRev (a failed unlock or a lost lock reply leaves a lease behind).
{
  const G = { category: 'Panels', name: 'ZZ-TEST Retry', price: 100, unit: 'per panel', brand: 'QA', model: 'M1', specs: '1W', source: 'Test only', sourceCount: 1, lastVerified: day(2), status: 'verified', gstTreatment: 'unknown' };
  const rows = () => GS.sheet.rows.filter((x) => x[1] === G.name);
  const reset = () => { GS = script('v40'); for (const k of [...kv.m.keys()]) kv.m.delete(k); env.SV_LIMITER = LIM.forKv({}); };
  const send = (path, body, key) => req(path, { method: 'POST', headers: { ...base, Cookie: cookie, 'Idempotency-Key': key, 'X-Request-Time': String(Date.now()) }, body: JSON.stringify(body) });
  const faulty = (when) => { const lim = env.SV_LIMITER; env.SV_LIMITER = { idFromName: (n) => n, get: () => ({ fetch: async (u, i) => when(u, () => lim.get().fetch(u, i)) }) }; };

  // Rejected Delete, then the unlock fails: the same key retried must not delete the modified row.
  reset(); await write('/api/solar-update', G);
  const old = (await priv()).allItems.find((i) => i.name === G.name).rev;
  await write('/api/solar-edit', { ...G, price: 111, originalCategory: 'Panels', expectRev: old, reverified: true });
  faulty((u, go) => { if (/\/unlock$/.test(u)) throw new Error('unlock lost'); return go(); });
  let key = crypto.randomUUID(); const del = { category: 'Panels', name: G.name, expectRev: old };
  let a = await send('/api/solar-delete', del, key); let b = await send('/api/solar-delete', del, key);
  t('rejected Delete retry stays rejected', a.b.error === 'stale_record' && b.b.error === 'stale_record');
  t('rejected Delete retry does not delete the modified row', rows().length === 1 && rows()[0][2] === 111);

  // Lock reply lost (lease stored, 503): the same key retried must not overwrite an existing row through Add New.
  reset(); await write('/api/solar-update', G);
  let lose = true;
  faulty(async (u, go) => { const out = await go(); if (lose && /\/lock$/.test(u)) { lose = false; throw new Error('reply lost'); } return out; });
  key = crypto.randomUUID(); const add = { ...G, price: 999, createOnly: true };
  a = await send('/api/solar-update', add, key); b = await send('/api/solar-update', add, key);
  t('lost lock reply is a 503', a.s === 503);
  t('rejected Add New retry does not overwrite the existing row', b.b.error === 'record_exists' && rows().length === 1 && rows()[0][2] === 100);
  const other = await write('/api/solar-delete', { category: 'Panels', name: G.name, expectRev: (await priv()).allItems.find((i) => i.name === G.name).rev });
  t('refused retry does not release the lease it resumed', other.b.error === 'write_in_progress' && rows().length === 1);
  env.SV_LIMITER = LIM.forKv({});

  // A write that landed but timed out is confirmed by reading the Sheet, so the same-key retry still succeeds.
  reset(); const realFetch = globalThis.fetch; let lost = true;
  globalThis.fetch = async (u, o) => { const out = await realFetch(u, o); if (lost && o && /solar-upsert-v2/.test(o.body || '')) { lost = false; const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; } return out; };
  key = crypto.randomUUID(); const fresh = { ...G, createOnly: true };
  a = await send('/api/solar-update', fresh, key); b = await send('/api/solar-update', fresh, key);
  globalThis.fetch = realFetch;
  t('timed-out Add New that landed: retry confirms it from the Sheet, one row', a.s === 504 && b.s === 200 && rows().length === 1);
}

// /api/solar-update is add-only, with or without createOnly (old cached page, direct authenticated call).
{
  const L = { category: 'Panels', name: 'Longi 550W Mono PERC', price: 28500, unit: 'per panel' };
  const ev = { brand: 'QA', model: 'M1', specs: '1W', source: 'Test only', sourceCount: 1, lastVerified: day(2), status: 'verified', gstTreatment: 'unknown' };
  const V = { category: 'Panels', name: 'QA-ITEM Overwrite', price: 100, unit: 'per panel', ...ev };
  const at = (name) => GS.sheet.rows.filter((x) => x[1] === name);
  const snapshot = () => JSON.stringify(GS.sheet.rows);
  const realFetch = globalThis.fetch; let upserts = 0, fail = null;
  globalThis.fetch = async (u, o) => { const b = o && o.body ? JSON.parse(o.body) : {}; if (fail) fail(b); if (b.action === 'solar-upsert-v2') upserts++; return realFetch(u, o); };
  const send = (path, body, key = crypto.randomUUID()) => req(path, { method: 'POST', headers: { ...base, Cookie: cookie, 'Idempotency-Key': key, 'X-Request-Time': String(Date.now()) }, body: JSON.stringify(body) });
  const reset = () => { fail = null; upserts = 0; GS = script('v40'); for (const k of [...kv.m.keys()]) kv.m.delete(k); env.SV_LIMITER = LIM.forKv({}); };
  const refused = async (label, body) => { const before = snapshot(), n = upserts; const x = await send('/api/solar-update', body); t('no overwrite: ' + label, x.s === 409 && x.b.error === 'record_exists' && snapshot() === before && upserts === n); };

  reset();
  await refused('legacy row, new price (old page shape)', { ...L, price: 1 });
  await refused('legacy row, new unit', { ...L, unit: 'per unit' });
  await refused('legacy row, complete record', { ...L, ...ev, price: 1 });
  await refused('legacy row, look-alike spelling', { ...L, name: '  longi 550w  MONO perc ', price: 1 });
  let before = snapshot(); let x = await send('/api/solar-update', L);
  t('identical legacy add: reported already applied, nothing rewritten', x.s === 200 && x.b.status === 'already_applied' && snapshot() === before && upserts === 0);
  x = await send('/api/solar-update', V);
  t('a new record without the flag is still added', x.s === 200 && at(V.name).length === 1);
  await refused('verified row, new price', { ...V, price: 5 });
  await refused('verified row, four fields', { category: V.category, name: V.name, price: 5, unit: V.unit });
  await refused('verified row, same price but new source', { ...V, source: 'Other' });
  at(V.name)[0][2] = 777;
  await refused('hand-modified row', { ...V, price: 100 });

  // Unknown outcome of a four-field add that did land: the same key is confirmed from the Sheet, not written twice.
  reset(); const N = { category: 'Panels', name: 'QA-ITEM Four', price: 7, unit: 'per panel' }; let key = crypto.randomUUID();
  const passthrough = globalThis.fetch; let lost = true;
  globalThis.fetch = async (u, o) => { const out = await passthrough(u, o); if (lost && /solar-upsert-v2/.test((o && o.body) || '')) { lost = false; const e = new Error('t'); e.name = 'TimeoutError'; throw e; } return out; };
  let a = await send('/api/solar-update', N, key); let b = await send('/api/solar-update', N, key); globalThis.fetch = passthrough;
  t('unknown outcome, landed: retry confirms it, one write, one row', a.s === 504 && b.s === 200 && b.b.status === 'already_applied' && upserts === 1 && at(N.name).length === 1);

  // Delete, outcome unknown, lease expired, row changed: the retry of the original request must not delete it.
  reset(); await send('/api/solar-update', V); key = crypto.randomUUID();
  const rev0 = (await priv()).allItems.find((i) => i.name === V.name).rev;
  const D = { category: V.category, name: V.name }, DR = { ...D, expectRev: rev0 };
  fail = (body) => { if (body.action === 'solar-delete-v2') { const e = new Error('t'); e.name = 'TimeoutError'; throw e; } };
  a = await send('/api/solar-delete', DR, key); fail = null;
  b = await send('/api/solar-edit', { ...V, price: 222, originalCategory: 'Panels', expectRev: rev0, reverified: true });
  t('unknown outcome: another write waits while the lease lives', a.s === 504 && b.b.error === 'write_in_progress');
  const realNow = Date.now; Date.now = () => realNow() + 121000;
  b = await send('/api/solar-edit', { ...V, price: 222, originalCategory: 'Panels', expectRev: rev0, reverified: true });
  t('lease expiry: writes work again', b.s === 200 && at(V.name)[0][2] === 222);
  const late = await send('/api/solar-delete', DR, key);
  t('retry after record modification is refused, row kept', late.s === 409 && late.b.error === 'stale_record' && at(V.name).length === 1 && at(V.name)[0][2] === 222);
  const lateAgain = await send('/api/solar-delete', DR, key);
  t('...and stays refused on every further retry', lateAgain.b.error === 'stale_record' && at(V.name).length === 1);
  // Same rule when the first request was killed and left only a 'reserved' record.
  const k3 = crypto.randomUUID(); const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
  await kv.put('solar_idem:editor-01:' + sha(k3), JSON.stringify({ payloadHash: sha(JSON.stringify({ op: 'solar-delete', category: V.category, name: V.name, price: null, unit: null, expectRev: rev0 })), state: 'reserved', ts: Date.now() - 3600000 }));
  const crashed = await send('/api/solar-delete', DR, k3);
  t('retry of a delete left reserved by a killed request is refused, row kept', crashed.b.error === 'stale_record' && at(V.name).length === 1);
  const stale = await send('/api/solar-edit', { ...V, price: 333, originalCategory: 'Panels', expectRev: rev0, reverified: true });
  t('an edit holding the old revision cannot overwrite after expiry', stale.b.error === 'stale_record' && at(V.name)[0][2] === 222);
  Date.now = realNow;

  // Add, Edit and Delete of one record at the same moment: exactly one of the changing requests acts.
  reset(); await send('/api/solar-update', V); const rv = (await priv()).allItems.find((i) => i.name === V.name).rev;
  const all = await Promise.all([send('/api/solar-update', { ...V, price: 1, createOnly: true }), send('/api/solar-edit', { ...V, price: 2, originalCategory: 'Panels', expectRev: rv, reverified: true }), send('/api/solar-delete', { ...D, expectRev: rv })]);
  const acted = all.slice(1).filter((y) => y.s === 200).length;
  t('concurrent Add/Edit/Delete: Add never wins, one of Edit/Delete acts, no extra row', all[0].s === 409 && acted === 1 && at(V.name).length === (all[2].s === 200 ? 0 : 1));
  globalThis.fetch = realFetch;
}

// ── Delete needs the revision it was shown (27 Dec 2026 final gate) ──
{
  const V = { category: 'Panels', name: 'QA-ITEM Delete', price: 100, unit: 'per panel', brand: 'QA', model: 'M1', specs: '1W', source: 'Test only', sourceCount: 1, lastVerified: day(2), status: 'verified', gstTreatment: 'unknown' };
  const D = { category: V.category, name: V.name };
  const at = () => GS.sheet.rows.filter((x) => x[1] === V.name);
  const realFetch = globalThis.fetch; let deletes = 0, fail = null;
  globalThis.fetch = async (u, o) => { const b = o && o.body ? JSON.parse(o.body) : {}; if (b.action === 'solar-delete-v2') deletes++; if (fail) fail(b); return realFetch(u, o); };
  const send = (path, body, key = crypto.randomUUID()) => req(path, { method: 'POST', headers: { ...base, Cookie: cookie, 'Idempotency-Key': key, 'X-Request-Time': String(Date.now()) }, body: JSON.stringify(body) });
  const cur = async () => (await priv()).allItems.find((i) => i.name === V.name).rev;
  const reset = async () => { fail = null; deletes = 0; GS = script('v40'); for (const k of [...kv.m.keys()]) kv.m.delete(k); env.SV_LIMITER = LIM.forKv({}); await send('/api/solar-update', V); };
  const snapshot = () => JSON.stringify(GS.sheet.rows);
  const edit = (rv, price) => send('/api/solar-edit', { ...V, price, originalCategory: 'Panels', expectRev: rv, reverified: true });
  let r, before;

  await reset(); before = snapshot(); r = await send('/api/solar-delete', D);
  t('delete without a revision: rejected, nothing sent to the script, row kept', r.s === 428 && r.b.code === 'revision_required' && deletes === 0 && snapshot() === before);
  // What a page cached from production sends, and what it shows: it prints an error text it does not know.
  for (const [label, body] of [['normal', D], ['cleanup', { ...D, cleanup: true }]]) {
    r = await send('/api/solar-delete', body);
    const shown = 'Request fail hui (' + r.b.error + ')';
    t('old cached page, ' + label + ' delete: clear reload message, row kept', r.s === 428 && /Kuch delete nahi hua/.test(shown) && /page reload karein/.test(shown) && snapshot() === before && deletes === 0);
  }
  for (const [label, bad] of [['empty', ''], ['null', null], ['number', 1], ['short', 'ab']]) {
    r = await send('/api/solar-delete', { ...D, expectRev: bad });
    t('delete with ' + label + ' revision: rejected', r.s === 400 && r.b.error === 'bad_revision' && deletes === 0 && snapshot() === before);
  }
  r = await send('/api/solar-delete', { ...D, expectRev: '0'.repeat(64) });
  t('delete with a mismatched revision: rejected', r.s === 409 && r.b.error === 'stale_record' && deletes === 0 && snapshot() === before);

  r = await send('/api/solar-delete', { ...D, expectRev: await cur() });
  t('delete with the correct revision: the row is deleted once', r.s === 200 && at().length === 0 && deletes === 1);

  await reset(); let rv = await cur(); await edit(rv, 111); r = await send('/api/solar-delete', { ...D, expectRev: rv });
  t('delete with a stale revision (edited since listing): rejected', r.b.error === 'stale_record' && at()[0][2] === 111 && deletes === 0);
  await reset(); rv = await cur(); at()[0][2] = 999; r = await send('/api/solar-delete', { ...D, expectRev: rv });
  t('delete after a hand edit in the Sheet: rejected', r.b.error === 'stale_record' && at()[0][2] === 999 && deletes === 0);

  // Retry after modification while the request STILL holds its lease (lock re-entry).
  await reset(); rv = await cur(); let key = crypto.randomUUID();
  fail = (b) => { if (b.action === 'solar-delete-v2') { const e = new Error('t'); e.name = 'TimeoutError'; throw e; } };
  r = await send('/api/solar-delete', { ...D, expectRev: rv }, key); fail = null; deletes = 0;
  at()[0][2] = 555;
  r = await send('/api/solar-delete', { ...D, expectRev: rv }, key);
  t('lock re-entry does not bypass the revision: retry refused, changed row kept', r.b.error === 'stale_record' && at()[0][2] === 555 && deletes === 0);
  r = await send('/api/solar-delete', D, key);
  t('lock re-entry without a revision is refused too', r.s === 428 && at().length === 1 && deletes === 0);

  // Retry of an unknown outcome that did delete: reported as already applied, nothing sent again, even after a new row of that name appears.
  await reset(); rv = await cur(); key = crypto.randomUUID();
  const inner = globalThis.fetch; let lost = true;
  globalThis.fetch = async (u, o) => { const out = await inner(u, o); if (lost && /solar-delete-v2/.test((o && o.body) || '')) { lost = false; const e = new Error('t'); e.name = 'TimeoutError'; throw e; } return out; };
  await send('/api/solar-delete', { ...D, expectRev: rv }, key); r = await send('/api/solar-delete', { ...D, expectRev: rv }, key);
  globalThis.fetch = inner;
  t('retry after a delete that landed: already applied, one script delete only', r.s === 200 && r.b.status === 'already_applied' && deletes === 1 && at().length === 0);
  env.SV_LIMITER = LIM.forKv({}); await send('/api/solar-update', { ...V, price: 700 });
  r = await send('/api/solar-delete', { ...D, expectRev: rv }, key);
  t('replay of that key cannot delete a newer row of the same name', r.s !== 200 && at().length === 1 && at()[0][2] === 700 && deletes === 1);

  // Concurrent edit and delete holding the same revision, in both arrival orders.
  for (const order of ['edit-first', 'delete-first']) {
    await reset(); rv = await cur(); delay = 15;
    const reqs = [() => edit(rv, 222), () => send('/api/solar-delete', { ...D, expectRev: rv })];
    if (order === 'delete-first') reqs.reverse();
    const both = await Promise.all(reqs.map((f) => f())); delay = 0;
    const ok = both.filter((x) => x.s === 200).length, refused = both.filter((x) => x.s === 409).length;
    const edited = both[order === 'edit-first' ? 0 : 1].s === 200;
    t('concurrent ' + order + ': exactly one acts and the Sheet matches it', ok === 1 && refused === 1 && (edited ? at().length === 1 && at()[0][2] === 222 : at().length === 0));
    // the loser tries again with its old revision
    r = edited ? await send('/api/solar-delete', { ...D, expectRev: rv }) : await edit(rv, 222);
    t('concurrent ' + order + ': the loser retrying with the old copy is refused', r.s === 409 && (edited ? r.b.error === 'stale_record' && at().length === 1 : at().length === 0));
  }

  await reset(); rv = await cur(); GS.sheet.rows.push(at()[0].slice()); before = snapshot(); r = await send('/api/solar-delete', { ...D, expectRev: rv });
  t('two rows with one name: delete refused, neither removed', r.s === 409 && r.b.error === 'duplicate_record' && deletes === 0 && snapshot() === before);
  await reset(); rv = await cur(); before = snapshot(); fail = (b) => { if (b.action === 'solar-read-v2') throw new Error('down'); };
  r = await send('/api/solar-delete', { ...D, expectRev: rv }); fail = null;
  t('Sheet unreadable: delete refused, row kept', r.s === 502 && r.b.error === 'read_failed' && deletes === 0 && snapshot() === before);
  globalThis.fetch = realFetch;
}

// ── The script checks the revision again under its own lock (patch revision 12) ──
{
  const V = { category: 'Panels', name: 'QA-ITEM Atomic', price: 100, unit: 'per panel', brand: 'QA', model: 'M1', specs: '1W', source: 'Test only', sourceCount: 1, lastVerified: day(2), status: 'verified', gstTreatment: 'unknown' };
  const D = { category: V.category, name: V.name };
  const at = () => GS.sheet.rows.filter((x) => x[1] === V.name);
  const realFetch = globalThis.fetch; let onDelete = null, sent = null, replies = [];
  globalThis.fetch = async (u, o) => { const b = o && o.body ? JSON.parse(o.body) : {};
    if (b.action !== 'solar-delete-v2') return realFetch(u, o);
    sent = b; if (onDelete) await onDelete(b); const out = await realFetch(u, o); replies.push(await out.clone().json()); return out; };
  const send = (path, body, key = crypto.randomUUID()) => req(path, { method: 'POST', headers: { ...base, Cookie: cookie, 'Idempotency-Key': key, 'X-Request-Time': String(Date.now()) }, body: JSON.stringify(body) });
  const cur = async () => (await priv()).allItems.find((i) => i.name === V.name).rev;
  const reset = async (row = V) => { onDelete = null; replies = []; GS = script('v40'); for (const k of [...kv.m.keys()]) kv.m.delete(k); env.SV_LIMITER = LIM.forKv({}); await send('/api/solar-update', row); sent = null; };
  const direct = (body) => JSON.parse(vm.runInContext('doPost', GS.c)({ postData: { contents: JSON.stringify({ secret: FUEL_SECRET, action: 'solar-delete-v2', ...D, ...body }) } }).getContent());
  const snapshot = () => JSON.stringify(GS.sheet.rows);
  const registry = () => GS.c.PropertiesService.getScriptProperties().getProperty('SOLAR_REC_panels|qa-item atomic');
  let r, rv, before, reg;

  await reset(); rv = await cur(); r = await send('/api/solar-delete', { ...D, expectRev: rv });
  t('script computes the same revision as the Worker: delete accepted and marked as script-checked', r.s === 200 && r.b.scriptRevChecked === true && sent.expectRev === rv && at().length === 0);
  await reset({ category: 'Panels', name: V.name, price: 28500.5, unit: 'per panel' }); r = await send('/api/solar-delete', { ...D, expectRev: await cur() });
  t('same revision for a legacy four-field row with decimals', r.s === 200 && r.b.scriptRevChecked === true && at().length === 0);

  for (const [label, col, val] of [['price', 2, 999], ['source', 8, 'Hand'], ['GST', 13, 'inclusive'], ['status', 12, ''], ['verified date', 10, '2026-01-01']]) {
    await reset(); rv = await cur(); reg = registry(); onDelete = () => { at()[0][col] = val; };
    r = await send('/api/solar-delete', { ...D, expectRev: rv });
    t('manual ' + label + ' edit between the Worker check and the script: refused, row kept', r.s === 409 && at().length === 1 && at()[0][col] === val && (r.b.error === 'stale_record' || r.b.error === 'upstream_modified_row') && registry() === reg);
  }
  await reset(); before = snapshot(); let out = direct({ expectRev: '0'.repeat(64) });
  t('stale revision sent straight to the script: stale_record, nothing changed', !out.ok && /^stale_record/.test(out.error) && snapshot() === before);
  for (const bad of ['', null, 5]) { out = direct({ expectRev: bad }); t('script refuses revision ' + JSON.stringify(bad), !out.ok && /^stale_record/.test(out.error) && snapshot() === before); }

  // A hand edit while the script itself is running (between its check and its delete).
  await reset(); rv = await cur(); reg = registry();
  let props = GS.c.PropertiesService.getScriptProperties(), svc = GS.c.PropertiesService;
  GS.c.PropertiesService = { getScriptProperties: () => Object.assign({}, props, { deleteProperty: (k) => { if (k.startsWith('SOLAR_REC_')) at()[0][2] = 888; return props.deleteProperty(k); } }) };
  r = await send('/api/solar-delete', { ...D, expectRev: rv }); GS.c.PropertiesService = svc;
  t('manual edit inside the script run is caught at the last look: row kept, safety record restored', r.s === 409 && r.b.error === 'stale_record' && at()[0][2] === 888 && registry() === reg);
  await reset(); rv = await cur(); props = GS.c.PropertiesService.getScriptProperties(); svc = GS.c.PropertiesService;
  GS.c.PropertiesService = { getScriptProperties: () => Object.assign({}, props, { deleteProperty: (k) => { if (k.startsWith('SOLAR_REC_')) GS.sheet.rows.push(at()[0].slice()); return props.deleteProperty(k); } }) };
  r = await send('/api/solar-delete', { ...D, expectRev: rv }); GS.c.PropertiesService = svc;
  t('a duplicate row appearing inside the script run: nothing removed', r.s === 409 && at().length === 2);
  await reset(); rv = await cur(); GS.sheet.rows.push(at()[0].slice()); before = snapshot(); out = direct({ expectRev: rv });
  t('duplicate matching rows: script refuses, both kept', !out.ok && /^duplicate_record/.test(out.error) && snapshot() === before);
  await reset(); rv = await cur(); GS.sheet.deleteRow = () => {}; out = direct({ expectRev: rv });
  t('delete that did nothing is caught by the read-back', !out.ok && /^delete_unconfirmed/.test(out.error) && at().length === 1);

  // Concurrent edit and delete at the script itself (no Worker lease in front).
  await reset(); rv = await cur(); at()[0][2] = 1; out = direct({ expectRev: rv });
  t('edit lands first: the delete holding the old revision is refused', !out.ok && at().length === 1);

  // Unknown outcome: the first script call is delayed past the lease and the row has changed by then.
  await reset(); rv = await cur(); let late = null;
  onDelete = (b) => { late = b; const e = new Error('t'); e.name = 'TimeoutError'; throw e; };
  const key = crypto.randomUUID(); r = await send('/api/solar-delete', { ...D, expectRev: rv }, key); onDelete = null;
  at()[0][2] = 555; before = snapshot();
  out = JSON.parse(vm.runInContext('doPost', GS.c)({ postData: { contents: JSON.stringify(late) } }).getContent());
  t('unknown outcome, the original call runs late after a change: refused by the script', r.s === 504 && !out.ok && /^(stale_record|modified_row)/.test(out.error) && snapshot() === before);
  r = await send('/api/solar-delete', { ...D, expectRev: rv }, key);
  t('...and the same-key retry is refused too', r.b.error === 'stale_record' && snapshot() === before);
  // A legacy row has no signature, so only the revision can notice a change to it.
  const L = { category: 'Panels', name: V.name, price: 100, unit: 'per panel' };
  await reset(L); rv = await cur(); onDelete = () => { at()[0][2] = 999; }; r = await send('/api/solar-delete', { ...D, expectRev: rv });
  t('legacy row, manual edit between the Worker check and the script: stale_record, row kept', r.s === 409 && r.b.error === 'stale_record' && at()[0][2] === 999);

  // Category move also hands the script the revision of the old row.
  const liveMove = execFileSync('git', ['show', 'bdb9c25:phase1b/apps_script_v40_solar.gs'], { cwd: root, encoding: 'utf8' });
  await reset(); vm.runInContext(liveMove, GS.c); rv = await cur(); onDelete = () => { at().find((x) => x[0] === 'Panels')[2] = 321; };
  r = await send('/api/solar-edit', { ...V, category: 'Inverters', unit: 'per unit', originalCategory: 'Panels', expectRev: rv, reverified: true });
  t('category move: old row changed by hand just before its removal is kept and reported', r.b.error === 'category_move_incomplete' && at().some((x) => x[0] === 'Panels' && x[2] === 321) && /^(stale_record|modified_row)/.test(replies[0].error));

  // KNOWN LIMIT, recorded on purpose: LockService does not stop a person typing. After the last look nothing can notice an edit.
  await reset(); rv = await cur(); const realDelete = GS.sheet.deleteRow.bind(GS.sheet);
  GS.sheet.deleteRow = (n) => { at()[0][2] = 4242; return realDelete(n); };
  r = await send('/api/solar-delete', { ...D, expectRev: rv });
  t('KNOWN LIMIT: a hand edit between the last look and deleteRow is not seen', r.s === 200 && at().length === 0);

  // The live script (main, patch revision 11) ignores the revision: it still works, and the reply says it was not script-checked.
  const asLive = async () => { await reset(); vm.runInContext(liveSrc, GS.c); };
  await asLive(); rv = await cur(); r = await send('/api/solar-delete', { ...D, expectRev: rv });
  t('live script: delete still works and is reported as not script-checked', r.s === 200 && r.b.scriptRevChecked === false && at().length === 0);
  await asLive(); rv = await cur(); onDelete = () => { at()[0][2] = 999; };
  r = await send('/api/solar-delete', { ...D, expectRev: rv });
  t('live script: a hand edit of a VERIFIED row in the gap is already refused by its signature check', r.b.error === 'upstream_modified_row' && at()[0][2] === 999);
  await asLive(); await reset(L); vm.runInContext(liveSrc, GS.c); rv = await cur(); onDelete = () => { at()[0][2] = 999; };
  r = await send('/api/solar-delete', { ...D, expectRev: rv });
  t('OPEN until the script is updated: with the live script a LEGACY row edited in the gap is still deleted', r.s === 200 && at().length === 0);
  globalThis.fetch = realFetch;
}

// ── patch revision 13: the script guards Edit and Add New, and moves a record in one write ──
{
  const prop = (k) => GS.c.PropertiesService.getScriptProperties().getProperty(k);
  const sent = []; const spy = (fault) => { sent.length = 0; hook = async (b, go) => { if (b && b.action !== 'solar-read-v2') sent.push(b); if (fault && b && b.action === 'solar-upsert-v2') return fault(b, go); }; };
  const moveIt = (tk, o) => edit(tk, { category: 'Inverters', unit: 'per unit', ...o });
  const snap = () => JSON.stringify(GS.sheet.rows);
  let r, tk, before;

  await reset(); tk = await rev(); spy(); r = await moveIt(tk); hook = null;
  t('rev13 move: one script write, no delete call, one row in the new category', r.s === 200 && sent.length === 1 && sent[0].moveFrom === 'Panels' && rows().length === 1 && rows()[0][0] === 'Inverters');
  t('rev13 move: old safety record removed, new one set, no hold left', prop('SOLAR_REC_panels|qa-item safe') === null && prop('SOLAR_REC_inverters|qa-item safe') === rows()[0][14] && prop('SOLAR_HOLD_inverters|qa-item safe') === null);
  t('rev13 move: moved row reads as verified', (await priv()).allItems.find((i) => i.name === F.name).status === 'verified');
  await reset(); tk = await rev(); spy(); r = await moveIt(tk, { brand: 'Other' }); hook = null;
  t('rev13 move with a brand change is one write and succeeds', r.s === 200 && rows().length === 1 && rows()[0][5] === 'Other' && sent[0].identityChange === true);

  await reset(); tk = await rev(); spy(async (b, go) => { rows()[0][2] = 999; return go(); }); r = await moveIt(tk); hook = null;
  t('rev13 move: hand edit just before the script runs: stale_record, nothing moved', r.b.error === 'stale_record' && rows().length === 1 && rows()[0][0] === 'Panels' && rows()[0][2] === 999);
  await reset(); tk = await rev(); spy(async (b, go) => { GS.sheet.rows.push(['Inverters', F.name, 5, 'per unit', '1 Jan 2026']); return go(); }); r = await moveIt(tk); hook = null;
  t('rev13 move: a target row added meanwhile is not overwritten', r.b.error === 'record_exists' && rows().length === 2 && rows().some((x) => x[0] === 'Inverters' && x[2] === 5) && rows().some((x) => x[0] === 'Panels' && x[2] === 100));

  await reset(); tk = await rev(); spy(async (b, go) => { await go(); const e = new Error('t'); e.name = 'TimeoutError'; throw e; }); r = await moveIt(tk); hook = null;
  t('rev13 move, reply lost: exactly one row exists', r.s === 504 && rows().length === 1 && rows()[0][0] === 'Inverters');

  await reset(); tk = await rev(); const reg = prop('SOLAR_REC_panels|qa-item safe'); before = snap(); const flush = GS.c.SpreadsheetApp.flush; let n = 0;
  GS.c.SpreadsheetApp.flush = () => { if (n++ === 0) throw new Error('flush'); return flush(); }; r = await moveIt(tk); GS.c.SpreadsheetApp.flush = flush;
  t('rev13 move, write fails: old row and its safety record are put back', r.s !== 200 && snap() === before && prop('SOLAR_REC_panels|qa-item safe') === reg && (await priv()).allItems.find((i) => i.name === F.name).status === 'verified');

  await reset(); tk = await rev(); spy(async (b, go) => { rows()[0][2] = 999; return go(); }); r = await edit(tk, { price: 111 }); hook = null;
  t('rev13 edit: hand edit between the Worker check and the script: stale_record, edit not written', r.b.error === 'stale_record' && rows()[0][2] === 999);
  await reset(); tk = await rev(); const get = GS.sheet.getRange.bind(GS.sheet); let armed = false;
  GS.sheet.getRange = (...a) => { const range = get(...a); if (a[2] === 1 && a[3] === 15) { const set = range.setNumberFormat.bind(range), sv = range.getFormulas.bind(range); range.getFormulas = () => { if (!armed) { armed = true; rows()[0][2] = 888; } return sv(); }; } return range; };
  r = await edit(tk, { price: 111 }); GS.sheet.getRange = get;
  t('rev13 edit: hand edit after the script took its snapshot is not overwritten', armed && r.s !== 200 && rows()[0][2] === 888);
  await reset(); tk = await rev(); spy(); r = await edit(tk, { price: 111 }); hook = null;
  t('rev13 edit: normal edit succeeds and carries the revision read under the lock', r.s === 200 && sent[0].expectRev === tk && rows()[0][2] === 111);
  const Z = { ...F, name: 'QA-ITEM New', createOnly: true };
  await reset(); spy(async (b, go) => { GS.sheet.rows.push(['Panels', Z.name, 7, 'per panel', '1 Jan 2026']); return go(); }); r = await write('/api/solar-update', Z); hook = null;
  t('rev13 Add New: a row added by hand meanwhile is not overwritten', r.b.error === 'record_exists' && rows(Z.name).length === 1 && rows(Z.name)[0][2] === 7 && sent[0].createOnly === true);
}

summary('solar safety');
