// Solar Phase 1B: recovery, row states, delete policy, signing secret, UpdatedAt and mixed Worker/Script versions.
// No network. Real Code.gs + the patch in a vm over a FAKE Sheet; real new Worker; real production-main Worker (from git).
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import vm from 'node:vm'; import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process'; import { pathToFileURL } from 'node:url';
import { t, summary, root, FakeKV } from './harness.mjs';
if (!process.env.PATCHED_WORKER) { console.error('Run via run_all.sh'); process.exit(2); }
const NEW = await import(process.env.PATCHED_WORKER);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oldw-'));
fs.writeFileSync(path.join(tmp, 'w.mjs'), execFileSync('git', ['show', 'fa53354ec199af152fe9fe3d27ded567ec138169:_worker.js'], { cwd: root, maxBuffer: 64 * 1024 * 1024 }));
const OLD = await import(pathToFileURL(path.join(tmp, 'w.mjs')).href);
const lim = await import('./fake_limiter.mjs');

// ---- fake Sheet with injectable faults: faults[op] = remaining number of times that operation throws
class Sheet {
  constructor(rows) { this.rows = rows; this.faults = {}; this.formats = {}; this.formulas = {}; }
  hit(op) { const f = this.faults[op]; if (!f) return false; if (f.skip > 0) { f.skip--; return false; } if (f.n-- > 0) return f; return false; }
  getLastRow() { return this.rows.length; } getLastColumn() { return Math.max(...this.rows.map((r) => r.length)); } getMaxRows() { return 100; } getMaxColumns() { return 26; }
  insertColumnsAfter() {} setFrozenRows() {}
  insertRowBefore(n) { const f = this.hit('insert'); if (f && !f.after) throw new Error('insert failed'); this.rows.splice(n - 1, 0, []); if (f) throw new Error('insert failed late'); }
  deleteRow(n) { const f = this.hit('delete'); if (f && !f.after) throw new Error('delete failed'); this.rows.splice(n - 1, 1); if (f) throw new Error('delete failed late'); }
  getRange(r, c, nr = 1, nc = 1) { const s = this;
    const grid = (fn) => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => fn(r + i, c + j)));
    const put = (v) => v.forEach((row, i) => { s.rows[r - 1 + i] ||= []; row.forEach((x, j) => { s.rows[r - 1 + i][c - 1 + j] = x; }); });
    const self = {
      getValues: () => { if (s.hit('read')) throw new Error('read failed'); return grid((y, x) => (s.rows[y - 1] || [])[x - 1] ?? ''); },
      setValues: (v) => { const f = s.hit('write'); if (f) { if (f.partial) { put([v[0].slice(0, f.partial)]); f.partial = 0; } if (!f.silent) throw new Error('write failed'); return self; } put(v); return self; },
      getFormulas: () => grid((y, x) => s.formulas[y + ':' + x] || ''), getNumberFormats: () => grid((y, x) => s.formats[y + ':' + x] || 'General'),
      setNumberFormats: (v) => { v.forEach((row, i) => row.forEach((x, j) => { s.formats[(r + i) + ':' + (c + j)] = x; })); return self; },
      setNumberFormat: (x) => { s.formats[r + ':' + c] = x; return self; },
      getValue: () => (s.rows[r - 1] || [])[c - 1] ?? '', setValue: (x) => { if (s.hit('setValue')) throw new Error('setValue failed'); put([[x]]); return self; }, setFontWeight: () => self };
    return self; }
}
const HEAD = ['Category', 'Name', 'Price', 'Unit', 'UpdatedAt', 'Brand', 'Model', 'Specs', 'Source', 'SourceCount', 'LastVerified', 'VerifiedBy', 'Status', 'GSTTreatment', 'VerifiedHash'];
const LEGACY = () => [['Panels', 'Longi 550W', 28500, 'per panel', '3 Dec 2026'], ['Inverters', 'Solis 5kW', 85000, 'per unit', '3 Dec 2026']];
const FUEL = 'TEST_FUEL_SECRET';
function script(sheet = new Sheet([HEAD.slice(), ...LEGACY()]), { signing = 'S'.repeat(40), patched = true, readRoute = true } = {}) {
  const props = { FUEL_API_SECRET: FUEL, SOLAR_SIGNING_SECRET: signing };
  const c = { console, Date, Math, JSON, parseFloat, parseInt, isNaN, isFinite, String, Number, Object, Array, RegExp, Error,
    SpreadsheetApp: { openById: () => ({ getSpreadsheetTimeZone: () => 'Asia/Karachi', getSheetByName: (n) => (n === 'Solar Prices' ? sheet : null) }), flush() { if (sheet.hit('flush')) throw new Error('flush failed'); } },
    Utilities: { DigestAlgorithm: { SHA_256: 'sha256' }, computeDigest: (a, v) => [...crypto.createHash(a).update(v, 'utf8').digest()].map((b) => (b > 127 ? b - 256 : b)), formatDate: (d) => d.toISOString().slice(0, 10), Charset: {}, base64Encode: (b) => Buffer.from(b).toString('base64'), computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()] },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType() { return this; }, getContent: () => s }) },
    LockService: { getScriptLock: () => ({ waitLock() { if (sheet.lockBusy) throw new Error('lock'); }, tryLock: () => !sheet.lockBusy && (sheet.locks = (sheet.locks || 0) + 1) > 0, releaseLock() { sheet.releases = (sheet.releases || 0) + 1; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null,
      setProperty: (k, v) => { if (sheet.hit('setProp')) throw new Error('property write failed'); props[k] = v; }, deleteProperty: (k) => { if (sheet.hit('delProp')) throw new Error('property delete failed'); delete props[k]; },
      getProperties: () => { if (sheet.hit('getProps')) throw new Error('properties unavailable'); return { ...props }; } }) }, Logger: { log() {} } };
  vm.createContext(c);
  let code = fs.readFileSync(root + 'Code.gs', 'utf8');
  if (patched) code = code.replace("body.action === 'solar-upsert' || body.action === 'solar-delete'", "/^solar-(upsert|delete)(-v2)?$/.test(body.action)");
  if (patched && readRoute) code = code.replace('  // ── 3. Lock', "  if (body.action === 'solar-read-v2') { return handleSolarRead_(body); }\n  if (/^solar-(upsert|delete)(-v2)?$/.test(body.action)) { return handleSolarPost_(body); }\n  // ── 3. Lock");
  vm.runInContext(code, c);
  if (patched) vm.runInContext(fs.readFileSync(root + 'phase1b/apps_script_v40_solar.gs', 'utf8'), c);
  return { sheet, props, c, post: (b) => JSON.parse(vm.runInContext('doPost', c)({ postData: { contents: JSON.stringify({ secret: FUEL, ...b }) } }).getContent()),
    read: () => vm.runInContext(typeof c.readSolarRowsFull_ === 'function' ? 'readSolarRowsFull_' : 'readAllSolarRows_', c)(sheet) };
}
const id = { category: 'Panels', name: 'ZZ-TEST' };
const four = { ...id, price: 100, unit: 'per panel' };
const full = { ...four, brand: 'ZZ', model: 'T1', specs: '1W', source: 'Test only', sourceCount: 1, lastVerified: '2026-12-20', status: 'verified', gstTreatment: 'unknown', verifiedBy: 'Tester' };
const { verifiedBy: _v, ...client } = full;   // the browser never sends verifiedBy
const up = (g, b) => g.post({ action: 'solar-upsert-v2', ...b });
const del = (g, extra = {}, who = id) => g.post({ action: 'solar-delete-v2', category: who.category, name: who.name, ...extra });
const snap = (g) => JSON.stringify(g.sheet.rows);
const row = (g, name = 'ZZ-TEST') => g.read().find((r) => r.name === name);
const seeded = () => { const g = script(); if (!up(g, full).ok) throw new Error('seed failed'); return g; };
const code = (r) => String(r.error || '').split(':')[0];

// ---- 1. every failure point on UPDATE and INSERT
const F = (n = 1, o = {}) => ({ n, ...o });
for (const [label, faults, want] of [
  ['write throws', { write: F() }, 'write_failed'], ['write throws half-way', { write: F(1, { partial: 4 }) }, 'write_failed'],
  ['write silently dropped', { write: F(1, { silent: true }) }, 'write_not_verified'], ['flush throws', { flush: F() }, 'write_failed'],
]) {
  const g = seeded(), before = snap(g); g.sheet.faults = faults;
  const r = up(g, { ...full, price: 555 });
  t('update, ' + label + ' -> ' + want + ', row restored', !r.ok && code(r) === want && snap(g) === before && row(g).status === 'verified');
}
{ const g = seeded(), before = snap(g); g.sheet.faults = { read: { n: 1, skip: 5 } };   // reads before the read-back: rows, state cells, snapshot, pre-write check
  const r = up(g, { ...full, price: 555 }); t('update, read-back throws -> readback_failed, row restored', code(r) === 'readback_failed' && snap(g) === before); }
{ const g = seeded(), before = snap(g); g.sheet.faults = { read: { n: 1, skip: 2 } };
  const r = up(g, { ...full, price: 555 }); t('update, snapshot read throws -> nothing written', !r.ok && snap(g) === before); }
{ const g = seeded(); g.sheet.faults = { write: F(2, { partial: 3 }) };
  const r = up(g, { ...full, price: 555 });
  t('update, write AND restore fail -> restore_failed with original error, cause and row', code(r) === 'restore_failed' && r.cause === 'write_failed' && r.originalError === 'write failed' && r.restoreError === 'write failed' && r.sheetRow === 2);
  t('...quarantined: the partial row is not verified', r.quarantined === true && row(g).status !== 'verified'); }
{ const g = seeded(); g.sheet.faults = { flush: { n: 1, skip: 0 }, write: { n: 1, skip: 1 }, setValue: F(2) };
  const r = up(g, { ...full, price: 555 });
  t('new values landed, restore and quarantine both fail -> reported as restore_failed, quarantined:false', code(r) === 'restore_failed' && r.quarantined === false); }
{ const g = seeded(); g.sheet.faults = { write: { n: 1, skip: 1 } }; g.sheet.faults.flush = F();
  const r = up(g, { ...full, price: 555 }); t('limitation: after that failure the Sheet can hold the NEW verified values; the reply still says restore_failed', !r.ok && code(r) === 'restore_failed'); }
for (const [label, faults, want] of [
  ['insert throws', { insert: F() }, 'write_failed'], ['insert throws after adding the row', { insert: F(1, { after: true }) }, 'write_failed'],
  ['write throws half-way', { write: F(1, { partial: 4 }) }, 'write_failed'], ['write silently dropped', { write: F(1, { silent: true }) }, 'write_not_verified'],
  ['read-back throws', { read: { n: 1, skip: 3 } }, 'readback_failed'], ['flush throws after write', { flush: { n: 1, skip: 1 } }, 'write_failed'],
]) {
  const g = script(), before = snap(g); g.sheet.faults = faults; const r = up(g, full);
  t('insert, ' + label + ' -> ' + want + ', no row left', !r.ok && code(r) === want && snap(g) === before);
}
{ const g = script(); g.sheet.faults = { write: F(1, { partial: 4 }), delete: F() }; const r = up(g, full);
  t('insert, write fails and row removal fails -> restore_failed, leftover not verified', code(r) === 'restore_failed' && r.restoreError === 'delete failed' && !g.read().some((x) => x.status === 'verified')); }
{ const g = script(); g.sheet.faults = { insert: F(1, { after: true }), delete: F() }; const r = up(g, full);
  t('insert throws late and cleanup fails -> restore_failed naming row 2', code(r) === 'restore_failed' && r.sheetRow === 2); }
{ const g = seeded(), before = snap(g); g.sheet.faults = { delete: F() }; const r = del(g);
  t('delete throws -> delete_failed, row intact', code(r) === 'delete_failed' && snap(g) === before); }
{ const g = seeded(); g.sheet.faults = { delete: F(1, { after: true }) }; t('delete throws after removing -> confirmed by reading, ok', del(g).ok && !row(g)); }

// ---- 2. legacy rows, stray F-O data, partial evidence
{ const g = script(); g.sheet.rows[1][20] = 'far column note'; const r = up(g, { ...four, name: 'Longi 550W', price: 28600 });
  t('clean legacy row: four-field update works, F-O stay empty, other columns preserved', r.ok && g.sheet.rows[1][2] === 28600 && g.sheet.rows[1].slice(5, 15).every((x) => !x) && g.sheet.rows[1][20] === 'far column note'); }
const stray = { Brand: 5, Specs: 7, SourceCount: 9, LastVerified: 10, VerifiedBy: 11, Status: 12, GST: 13, Hash: 14 };
for (const [label, col] of Object.entries(stray)) {
  const g = script(); g.sheet.rows[1][col] = 'stray'; const before = snap(g);
  const state = row(g, 'Longi 550W').status;
  const a = up(g, { ...four, name: 'Longi 550W' }), c = del(g, {}, { ...id, name: 'Longi 550W' }), untouched = snap(g) === before, b = up(g, { ...full, name: 'Longi 550W' });
  t('stray ' + label + ' only: four-field refused, full refused or re-verify-only, normal delete refused, nothing changed', code(a) === 'evidence_required' && code(c) === 'modified_row' && untouched && ((state === 'incomplete' && code(b) === 'unexpected_row_data' && snap(g) === before) || (state === 'modified' && b.ok === true)));
}
{ const g = script(); Object.assign(g.sheet.rows[1], { 5: 'ZZ', 6: 'T1', 8: 'note' }); const before = snap(g);
  t('partial evidence row reads as incomplete and a full write cannot overwrite it', row(g, 'Longi 550W').status === 'incomplete' && code(up(g, { ...full, name: 'Longi 550W' })) === 'unexpected_row_data' && snap(g) === before); }

// ---- 3. delete policy
{ const g = seeded(); t('verified: cleanup flag refused', code(del(g, { cleanup: true })) === 'cleanup_not_needed'); t('verified: normal delete works', del(g).ok); }
{ const g = seeded(); g.sheet.rows[1][2] = 999; const before = snap(g);
  t('modified: normal delete refused', code(del(g)) === 'modified_row' && snap(g) === before);
  t('modified: old-style solar-delete action refused too', code(g.post({ action: 'solar-delete', ...id })) === 'modified_row' && snap(g) === before);
  t('modified: deliberate cleanup delete removes exactly that row', del(g, { cleanup: true }).ok && !row(g) && g.sheet.rows.length === 3); }
{ const g = script(); const who = { ...id, name: 'Longi 550W' };
  t('unverified legacy: cleanup flag refused, normal delete works', code(del(g, { cleanup: true }, who)) === 'cleanup_not_needed' && del(g, {}, who).ok); }
{ const g = seeded(); g.sheet.rows.push(g.sheet.rows[1].slice()); const before = snap(g);
  t('duplicate rows: neither delete form removes anything', code(del(g)) === 'duplicate_record' && code(del(g, { cleanup: true })) === 'duplicate_record' && snap(g) === before); }

// ---- 4. signing secret
{ const g = script(undefined, { signing: '' }), before = snap(g);
  t('missing signing secret: verified write refused before any change', code(up(g, full)) === 'signing_secret_missing' && snap(g) === before);
  t('missing signing secret: legacy update still works', up(g, { ...four, name: 'Longi 550W' }).ok); }
for (const [label, bad] of [['too short', 'short'], ['equal to the fuel secret', FUEL]]) {
  const g = script(undefined, { signing: bad }); t('signing secret ' + label + ' is rejected', code(up(g, full)) === 'signing_secret_missing'); }
{ const g = seeded(); g.props.SOLAR_SIGNING_SECRET = '';
  t('secret removed after verification: unverifiable, and no delete (normal or cleanup)', row(g).status === 'unverifiable' && code(del(g)) === 'signing_secret_missing' && code(del(g, { cleanup: true })) === 'signing_secret_missing' && !!row(g)); }
{ const g = seeded(), old = g.props.SOLAR_SIGNING_SECRET; g.sheet.rows[1][2] = 999; up(g, { ...full, name: 'ZZ-2' }); g.props.SOLAR_SIGNING_SECRET = 'N'.repeat(40);
  t('rotated secret: nothing reads as verified', !g.read().some((r) => r.status === 'verified'));
  g.props.SOLAR_SIGNING_SECRET = old; t('old secret restored: only the untouched row is verified; the edited one stays modified', row(g, 'ZZ-2').status === 'verified' && row(g).status === 'modified'); }
{ const g = seeded(); g.props.FUEL_API_SECRET = 'F'.repeat(40); t('rotating the fuel API secret does not affect signatures', row(g).status === 'verified'); }
for (const [label, val] of [['blank', ''], ['garbage', 'abc'], ['copied from another row', null]]) {
  const g = seeded(); let v = val; if (v === null) { up(g, { ...full, name: 'ZZ-2' }); v = g.sheet.rows[1][14]; g.sheet.rows[2][14] = v; t('invalid signature (' + label + ') -> modified', row(g).status === 'modified'); continue; }
  g.sheet.rows[1][14] = v; t('invalid signature (' + label + ') -> modified', row(g).status === 'modified'); }

// ---- 5. UpdatedAt
{ const g = seeded(); g.sheet.rows[1][4] = '1 Jan 2027'; t('manual UpdatedAt change -> modified', row(g).status === 'modified'); }
{ const g = seeded(); const day = g.sheet.rows[1][4];
  g.sheet.rows[1][4] = new Date(day.length > 10 ? day : day + 'T00:00:00Z'); t('same day re-typed by Sheets as a date value stays verified', row(g).status === 'verified'); }

// ---- 6. Worker x Script version matrix
const PW = 'pw-' + crypto.randomBytes(9).toString('hex'), salt = crypto.randomBytes(16);
const account = { id: 'admin-01', name: 'Test Admin', role: 'solar_admin', status: 'active', accountVersion: 1, salt: salt.toString('hex'), iterations: 10000, hash: crypto.pbkdf2Sync(PW, salt, 10000, 32, 'sha256').toString('hex') };
const ORIGIN = 'https://getoutreachnest.com';
let GS;
let CALLS = [], POST_DOWN = false;
globalThis.fetch = async (u, o) => { u = String(u); CALLS.push({ url: u, method: (o && o.method) || 'GET', body: (o && o.body) || '' }); if (POST_DOWN && o && o.method === 'POST') throw new Error('network down'); if (!u.startsWith('https://script.test')) throw new Error('network blocked in test');
  const out = !o || !o.method || o.method === 'GET' ? vm.runInContext('doGet', GS.c)({ parameter: Object.fromEntries(new URL(u).searchParams) }) : vm.runInContext('doPost', GS.c)({ postData: { contents: o.body } });
  return new Response(out.getContent()); };
async function worker(W, secret = FUEL) {
  const kv = new FakeKV(), LIM = lim.makeLimiterFactory(W.SvLimiter);
  const env = { LICENSE_KV: kv, SOLAR_SHOW_TEST_RECORDS: 'yes', /* these fixtures are named ZZ-TEST, which the public board now hides */ SV_LIMITER: LIM.forKv(kv), SESSION_SECRET: 'TEST_NOT_REAL_' + 'x'.repeat(40), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: secret, SOLAR_VERIFIERS: JSON.stringify([account]), ASSETS: { fetch: async () => new Response('asset') } };
  const req = async (p, init = {}) => { const r = await W.default.fetch(new Request(ORIGIN + p, init), env, { waitUntil() {} }); return { s: r.status, b: await r.json(), h: r.headers }; };
  const base = { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' };
  const li = await req('/api/verifier-login', { method: 'POST', headers: base, body: JSON.stringify({ id: 'admin-01', password: PW }) });
  const cookie = (li.h.get('Set-Cookie') || '').split(';')[0];
  // 27 Dec 2026 (intentional): a delete through the NEW Worker names the revision it was shown. The OLD Worker rejects that field, so it gets none.
  const rawWrite = (p, body) => req(p, { method: 'POST', headers: { ...base, Cookie: cookie, 'Idempotency-Key': crypto.randomUUID(), 'X-Request-Time': String(Date.now()) }, body: JSON.stringify(body) });
  const write = async (p, body) => {
    if (p !== '/api/solar-delete' || W === OLD) return rawWrite(p, body);
    await kv.delete('solar_prices');
    const items = (await req('/api/solar', { headers: { Referer: ORIGIN + '/market', Cookie: cookie } })).b.allItems || [];
    const cur = items.find((i) => i.name === body.name);
    await kv.delete('solar_prices');
    return rawWrite(p, { ...body, expectRev: cur ? cur.rev : '0'.repeat(64) });
  };
  return { kv, write,
    pub: async () => { await kv.delete('solar_prices'); return (await req('/api/solar', { headers: { Referer: ORIGIN + '/market' } })).b; },
    priv: async () => { await kv.delete('solar_prices'); return (await req('/api/solar', { headers: { Referer: ORIGIN + '/market', Cookie: cookie } })).b; },
    pubCached: async () => (await req('/api/solar', { headers: { Referer: ORIGIN + '/market' } })).b,
    audits: async () => [...kv.m].filter(([k]) => k.startsWith('solar_audit:')).map(([, v]) => JSON.parse(v)) };
}
{ // old Worker (production main) + new Script: the window between script deployment and merge
  const w = await worker(OLD); GS = seeded(); let before = snap(GS);
  let r = await w.write('/api/solar-update', four);
  t('old Worker + new Script: cannot change a verified row', r.b.ok !== true && snap(GS) === before && row(GS).status === 'verified');
  r = await w.write('/api/solar-update', { ...four, name: 'Longi 550W', price: 28700 });
  t('old Worker + new Script: legacy update still works', r.s === 200 && GS.sheet.rows.find((x) => x[1] === 'Longi 550W')[2] === 28700);
  GS.sheet.rows[1][2] = 999; before = snap(GS); r = await w.write('/api/solar-delete', id);
  t('old Worker + new Script: cannot delete a modified row', r.b.ok !== true && snap(GS) === before);
  const p = await w.pub();
  t('production-main public API still returns every row, but the patched script sends it no evidence fields', p.allItems.length === 3 && !/verifiedBy/.test(JSON.stringify(p)));
}
{ const w = await worker(NEW); GS = script(undefined, { patched: false }); const before = snap(GS);
  const r = await w.write('/api/solar-update', client);
  t('new Worker + old Script: rejected, nothing written', r.b.error === 'upstream_script_outdated' && snap(GS) === before); }
{ const w = await worker(OLD); GS = script(undefined, { patched: false });
  const r = await w.write('/api/solar-update', { ...four, name: 'Longi 550W', price: 28800 }); t('old Worker + old Script: unchanged production behaviour', r.s === 200); }
{ const w = await worker(NEW); GS = seeded(); GS.sheet.rows[1][2] = 999;
  let r = await w.write('/api/solar-delete', id); t('new Worker: modified row -> 409 upstream_modified_row', r.s === 409 && r.b.error === 'upstream_modified_row');
  r = await w.write('/api/solar-delete', { ...id, cleanup: 'yes' }); t('new Worker: cleanup must be boolean true', r.s === 400 && !!row(GS));
  r = await w.write('/api/solar-delete', { ...id, cleanup: true }); t('new Worker: admin cleanup delete works and is audited', r.s === 200 && !row(GS) && (await w.audits()).some((a) => a.cleanup === true && a.outcome === 'ok')); }
// 27 Dec 2026 (intentional): /api/solar-update is add-only now, so tests that changed an existing row use /api/solar-edit with the row's revision.
const update = async (w, o) => w.write('/api/solar-edit', { ...o, originalCategory: o.category, expectRev: (await w.priv()).allItems.find((i) => i.name === o.name).rev, reverified: true });
{ const w = await worker(NEW); GS = seeded(); const cur = (await w.priv()).allItems[0].rev; GS.sheet.faults = { write: F(2, { partial: 3 }) };
  const r = await w.write('/api/solar-edit', { ...client, price: 555, originalCategory: client.category, expectRev: cur, reverified: true });
  const a = (await w.audits())[0];
  t('new Worker: restore_failed is a distinct 502; diagnostics in the audit only', r.s === 502 && r.b.error === 'upstream_restore_failed' && a.outcome === 'restore_failed' && a.upstreamDetail.originalError === 'write failed' && !/write failed/.test(JSON.stringify(r.b))); }

// ================= ROUND 3 =================
const holds = (g) => Object.keys(g.props).filter((k) => k.startsWith('SOLAR_HOLD_'));
const verified = (g) => g.read().filter((r) => r.status === 'verified').map((r) => r.price);
// ---- R3-1. deployment window: old Worker + new Script
{ const w = await worker(OLD); GS = seeded(); const before = snap(GS);
  const r = await w.write('/api/solar-delete', id);
  t('R3-1 old Worker cannot delete a VERIFIED row', r.b.ok !== true && snap(GS) === before && row(GS).status === 'verified');
  const l = await w.write('/api/solar-delete', { ...id, name: 'Longi 550W' });
  t('R3-1 old Worker can still delete a clean legacy row', l.s === 200 && !GS.sheet.rows.some((x) => x[1] === 'Longi 550W'));
  const n = await worker(NEW); const d = await n.write('/api/solar-delete', id);
  t('R3-1 new Worker deletes a verified row normally', d.s === 200 && !row(GS)); }
// ---- R3-2. failed restore
{ const g = seeded(); g.sheet.faults = { read: { n: 1, skip: 5 }, write: { n: 1, skip: 1 }, setValue: { n: 2 } };   // write lands, read-back fails, restore fails, both clears fail
  const r = up(g, { ...full, price: 555 });
  t('R3-2 new values + valid signature survive in the Sheet, but are NOT served as verified', g.sheet.rows[1][2] === 555 && !verified(g).includes(555));
  t('R3-2 reply is not ok and says the state is unknown', r.ok === false && code(r) === 'restore_failed' && r.sheetState === 'unknown' && holds(g).length === 1);
  g.sheet.faults = {}; const again = up(g, { ...full, price: 556 });
  t('R3-2 a later complete, confirmed save clears the hold', again.ok && verified(g).includes(556) && holds(g).length === 0); }
for (const [label, extra, want] of [
  ['Status clear fails', { setValue: { n: 1 } }, 'quarantined'], ['signature clear fails', { setValue: { n: 1, skip: 1 } }, 'quarantined'],
  ['both clears fail', { setValue: { n: 2 } }, 'unknown'], ['flush after clearing fails', { flush: { n: 1, skip: 1 } }, 'unknown'],
]) {
  const g = seeded(); g.sheet.faults = { write: { n: 2, partial: 3 }, ...extra };
  const r = up(g, { ...full, price: 555 });
  t('R3-2 ' + label + ' -> ' + want + ', never served as verified', r.ok === false && r.sheetState === want && !verified(g).includes(555));
}
{ const g = seeded(); g.sheet.faults = { write: { n: 1 }, flush: { n: 1 } };
  const r = up(g, { ...full, price: 555 });
  t('R3-2 restore whose flush fails is not called confirmed', r.ok === false && r.sheetState !== 'restored' && !verified(g).includes(555)); }
{ const g = seeded(); g.sheet.faults = { write: { n: 1, partial: 4 } }; const r = up(g, { ...full, price: 555 });
  t('R3-2 confirmed restoration is reported as restored and releases the hold', r.sheetState === 'restored' && holds(g).length === 0 && verified(g).includes(100)); }
{ const g = script(); g.sheet.rows.splice(1, 0, ['Panels', 'Other', 5, 'per panel', '1 Dec 2026']); if (!up(g, { ...full, name: 'Other', price: 5 }).ok) throw new Error('seed');
  g.sheet.faults = { write: { n: 1, partial: 4 }, flush: { n: 1, skip: 1 } };   // row removed, flush of the removal fails
  up(g, full); g.sheet.faults = {};
  t('R3-2 quarantine never clears a DIFFERENT row that moved into the position', row(g, 'Other').status === 'verified'); }
{ const g = script(), before = snap(g); g.sheet.faults = { setProp: { n: 1 } }; const r = up(g, full);
  t('R3-2 hold cannot be recorded -> nothing is written', code(r) === 'hold_unavailable' && snap(g) === before); }
{ const g = script(); g.sheet.faults = { delProp: { n: 1 } }; const r = up(g, full);
  t('R3-2 hold cannot be released -> not reported as success, row stays hidden', r.ok === false && code(r) === 'hold_not_cleared' && !verified(g).includes(100)); }
{ const g = seeded(); g.sheet.faults = { getProps: { n: 9 } };
  t('R3-2 holds unreadable -> nothing is served as verified', verified(g).length === 0); }
{ const g = seeded(); g.props['SOLAR_HOLD_panels|zz-test'] = 'script killed mid-write';
  t('R3-2 a hold left by a killed execution hides the row; delete releases it', row(g).status === 'unconfirmed' && del(g).ok && holds(g).length === 0); }
{ const g = seeded(); g.sheet.faults = { flush: { n: 1 } }; const r = del(g);
  t('R3-2 delete whose flush fails is not reported as success', r.ok === false && code(r) === 'delete_unconfirmed'); }
// ---- R3-3. rollback exposure
const PRIVATE = /verifiedBy|Tester|"source":"Test only"|brand|model|specs|sourceCount|lastVerified|gstTreatment|VerifiedHash|solarSchema/;
{ const w = await worker(OLD); GS = seeded(); up(GS, { ...full, name: 'ZZ-2' }); GS.sheet.rows[1][2] = 999;
  const p = await w.pub();
  t('R3-3 rolled-back Worker: no evidence, verifier name or internal field from the script', p.allItems.length === 4 && !PRIVATE.test(JSON.stringify(p)));
  t('R3-3 rolled-back Worker: item keys are exactly today\'s contract', p.allItems.every((i) => Object.keys(i).every((k) => ['sheetRow', 'category', 'name', 'price', 'unit', 'updatedAt'].includes(k)))); }
{ GS = seeded(); up(GS, { ...full, name: 'ZZ-HIDDEN', source: 'private-note' }); GS.sheet.rows[1][2] = 999;   // ZZ-HIDDEN is now modified
  const n = await worker(NEW), o = await worker(OLD); await n.pub();
  const cached = await n.kv.get('solar_prices');
  t('R3-3 cache written by the new Worker holds no sheetRow and no evidence of unverified rows', !!cached && !/sheetRow|private-note|ZZ-HIDDEN[^}]*brand/.test(cached));
  await n.kv.delete('solar_prices'); }
{ GS = seeded(); const w = await worker(NEW); const p = await w.pub();
  t('R3-3 new Worker still receives verified records', p.allItems.length === 1 && p.allItems[0].verifiedBy === 'withheld'); }
{ const w = await worker(NEW); GS = script(undefined, { readRoute: false }); const before = snap(GS); const r = await w.write('/api/solar-update', client); const p = await w.pub();
  t('R3-3 read route forgotten: the write is refused (nothing can be checked) and nothing is published', r.b.error === 'upstream_script_outdated' && snap(GS) === before && p.allItems.length === 0); }
// ---- R3-4. behaviour assumed about real Sheets (still a FAKE)
{ const g = script(); g.sheet.formulas['2:3'] = '=28000+500';
  g.sheet.faults = { write: { n: 1, partial: 3 } }; let wrote; const real = g.sheet.getRange.bind(g.sheet);
  g.sheet.getRange = (...a) => { const x = real(...a), set = x.setValues; x.setValues = (v) => { wrote = v; return set(v); }; return x; };
  up(g, { ...four, name: 'Longi 550W', price: 1 });
  t('R3-4 a formula in a restored row is written back as its formula', wrote && wrote[0][2] === '=28000+500'); }
{ const g = script(); g.sheet.rows[1][3] = '=abc';   // literal text, not a formula
  g.sheet.faults = { write: { n: 1, partial: 3 } }; let wrote; const real = g.sheet.getRange.bind(g.sheet);
  g.sheet.getRange = (...a) => { const x = real(...a), set = x.setValues; x.setValues = (v) => { wrote = v; return set(v); }; return x; };
  up(g, { ...four, name: 'Longi 550W', price: 1 });
  t('R3-4 literal text starting with = is written back as text, not as a formula', wrote && wrote[0][3] === "'=abc"); }
{ const g = script(); g.sheet.rows[1][4] = new Date('2026-12-03T00:00:00Z');
  g.sheet.faults = { write: { n: 1, partial: 3 } }; const r = up(g, { ...four, name: 'Longi 550W', price: 1 });
  t('R3-4 a date-typed UpdatedAt is restored and confirmed', r.sheetState === 'restored' && g.sheet.rows[1][4] instanceof Date); }

// ================= ROUND 4: evidence read authorization =================
const EVIDENCE = /verifiedBy|Tester|Test only|brand|model|specs|sourceCount|lastVerified|gstTreatment|solarSchema/;
const SIX = ['sheetRow', 'category', 'name', 'price', 'unit', 'updatedAt'].join();
const get = (g, parameter) => JSON.parse(vm.runInContext('doGet', g.c)({ parameter }).getContent());
const read = (g, extra) => g.post({ action: 'solar-read-v2', ...extra });
const rawPost = (g, body) => JSON.parse(vm.runInContext('doPost', g.c)({ postData: { contents: JSON.stringify(body) } }).getContent());
{ const g = seeded(), before = snap(g);
  for (const extra of [{}, { solar: '2' }, { solar: '2', secret: FUEL }, { action: 'solar-read-v2', secret: FUEL }, { full: '1', evidence: 'true' }]) {
    const d = get(g, { type: 'solar', ...extra });
    t('R4 direct public GET ' + JSON.stringify(Object.keys(extra)) + ' -> six legacy fields only', d.ok && d.items.every((i) => Object.keys(i).join() === SIX) && !EVIDENCE.test(JSON.stringify(d)));
  }
  for (const [label, body] of [['missing secret', {}], ['empty secret', { secret: '' }], ['wrong secret', { secret: 'x'.repeat(FUEL.length) }], ['wrong length', { secret: FUEL + 'x' }],
    ['non-string secret', { secret: [FUEL] }], ['signing secret used as credential', { secret: g.props.SOLAR_SIGNING_SECRET }]]) {
    const d = rawPost(g, { action: 'solar-read-v2', ...body });
    t('R4 read with ' + label + ' -> refused, no rows', d.ok === false && d.items === undefined && !EVIDENCE.test(JSON.stringify(d)));
    const direct = JSON.parse(vm.runInContext('handleSolarRead_', g.c)(body).getContent());
    t('R4 handler itself refuses ' + label + ' (route placed before the secret check)', direct.ok === false && direct.items === undefined);
  }
  const d = rawPost(g, { action: 'solar-read-v2', secret: FUEL }), row1 = d.items.find((i) => i.name === 'ZZ-TEST');
  t('R4 valid credential -> exactly the evidence fields, no signature', d.ok && d.solarSchema === 2 && Object.keys(row1).join() === SIX + ',brand,model,specs,source,sourceCount,lastVerified,verifiedBy,status,gstTreatment,solarSchema' && !JSON.stringify(d).includes(g.sheet.rows[1][14]));
  t('R4 reading changes nothing', snap(g) === before);
  g.sheet.lockBusy = true;
  { const b = rawPost(g, { action: 'solar-read-v2', secret: FUEL }); t('R5 read waits on the script lock: busy, no rows while a write holds it', b.ok === false && /busy/.test(b.error) && b.items === undefined); }
  g.sheet.lockBusy = false; g.props.FUEL_API_SECRET = '';
  t('R4 API secret property unset -> refused', vm.runInContext('solarApiSecretOk_', g.c)('') === false && JSON.parse(vm.runInContext('handleSolarRead_', g.c)({ secret: '' }).getContent()).ok === false); }
for (const [label, when] of [['set while the cells are read', 'after'], ['released while the cells are read', 'before']]) {
  const g = seeded(), k = 'SOLAR_HOLD_panels|zz-test', real = g.sheet.getRange.bind(g.sheet);
  if (when === 'before') g.props[k] = 'x';
  g.sheet.getRange = (...a) => { const x = real(...a), gv = x.getValues; x.getValues = () => { const v = gv(); if (when === 'after') g.props[k] = 'x'; else delete g.props[k]; return v; }; return x; };
  t('R4 hold ' + label + ' -> not verified', g.read()[0].status === 'unconfirmed'); }
{ GS = seeded(); up(GS, { ...full, name: 'ZZ-HIDDEN' }); GS.sheet.rows[1][2] = 999; const w = await worker(NEW); CALLS = [];
  const p = await w.pub(), e = await w.priv();
  t('R4 Worker: public board gets the verified record only', p.allItems.length === 1 && p.allItems[0].verifiedBy === 'withheld' && !JSON.stringify(p).includes('Tester'));
  t('R4 Worker: verifier session gets evidence for unverified rows too', e.allItems.length === 4 && e.allItems.some((i) => i.status === 'modified' && i.source === 'Test only'));
  t('R4 Worker: the credential is never in a URL, a response or the KV copy', CALLS.every((c) => !c.url.includes(FUEL)) && !JSON.stringify([p, e]).includes(FUEL) && ![...w.kv.m.values()].join().includes(FUEL));
  t('R4 Worker: evidence read is a POST with no public fallback call', CALLS.filter((c) => c.url.startsWith('https://script.test')).every((c) => c.method === 'POST' && JSON.parse(c.body).action === 'solar-read-v2'));
  await w.pub(); POST_DOWN = true; const c = await w.pubCached(); POST_DOWN = false;
  t('R4 Worker: script unreachable -> KV copy of verified records', c.source === 'kv-cache' && c.allItems.length === 1); }
{ GS = seeded(); const w = await worker(NEW, 'W'.repeat(FUEL.length)); const p = await w.pub();
  t('R4 Worker with a wrong credential publishes nothing as verified', p.allItems.length === 0 && !EVIDENCE.test(JSON.stringify(p.allItems))); }

// ---- Fuel path is not changed by installing the patch
{ const names = (s) => [...s.matchAll(/^(?:function|var|const|let)\s+([A-Za-z0-9_]+)/gm)].map((m) => m[1]);
  const base = new Set(names(fs.readFileSync(root + 'Code.gs', 'utf8'))), patch = names(fs.readFileSync(root + 'phase1b/apps_script_v40_solar.gs', 'utf8'));
  t('patch redefines only the two solar functions it replaces', JSON.stringify(patch.filter((n) => base.has(n)).sort()) === JSON.stringify(['handleSolarPost_', 'readAllSolarRows_']));
  const route = /^solar-(upsert|delete)(-v2)?$/;
  t('the new doPost route matches only the four solar actions', ['solar-upsert', 'solar-delete', 'solar-upsert-v2', 'solar-delete-v2'].every((a) => route.test(a)) && ![undefined, 'delete', 'brent-upsert', 'lpg-consumer-upsert', 'solar-upsert-v3'].some((a) => route.test(a)));
  const a = script(undefined, { patched: false }), b = script();
  for (const [label, body] of [['fuel upsert', { date: '2026-12-22', petrol: 1, diesel: 1 }], ['fuel delete', { action: 'delete', date: '2026-12-22' }]])
    t(label + ' answers identically before and after the patch', JSON.stringify(a.post(body)) === JSON.stringify(b.post(body))); }

// ---- R5. locking, own authorization, quarantine marker, moved rows, duplicates, setup, caching
{ const g = seeded(), before = snap(g), h = (b) => JSON.parse(vm.runInContext('handleSolarPost_', g.c)(b).getContent());
  const no = h({ action: 'solar-delete-v2', ...id });
  t('R5 write handler refuses without the credential (route placed before the secret check)', no.error === 'Unauthorized.' && snap(g) === before);
  g.sheet.lockBusy = true; const busy = h({ action: 'solar-delete-v2', secret: FUEL, ...id });
  t('R5 write handler takes the lock itself: busy -> nothing written', /busy/.test(busy.error) && snap(g) === before);
  g.sheet.lockBusy = false; g.sheet.locks = g.sheet.releases = 0; const patched = g.c.readSolarRowsFull_;
  g.c.readSolarRowsFull_ = () => { throw new Error('boom'); }; const thrown = h({ action: 'solar-delete-v2', secret: FUEL, ...id }); g.c.readSolarRowsFull_ = patched;
  t('R5 lock released when the write throws', thrown.ok === false && g.sheet.locks === 1 && g.sheet.releases === 1); }
{ const g = seeded(); g.sheet.faults = { write: F(2, { partial: 3 }) };
  const r = up(g, { ...full, price: 555 }), held = () => Object.keys(g.props).filter((k) => k.startsWith('SOLAR_HOLD_')).length;
  g.sheet.faults = {};
  t('R5 quarantine keeps the hold marker', r.sheetState === 'quarantined' && held() === 1);
  t('R5 cleanup delete releases it', del(g, { cleanup: true }).ok === true && held() === 0); }
for (const [label, run] of [['delete', (g) => del(g)], ['update', (g) => up(g, { ...full, price: 555 })]]) {
  const g = seeded(), real = g.c.readSolarRowsFull_; let moved;
  g.c.readSolarRowsFull_ = (sh) => { const rows = real(sh); sh.rows.splice(1, 0, ['Panels', 'Inserted by hand', 1, 'per panel', 'x']); moved = snap(g); return rows; };
  const r = run(g);
  t('R5 row inserted by hand during a ' + label + ' -> row_moved, no other record touched', code(r) === 'row_moved' && snap(g) === moved);
}
{ const g = seeded(); g.sheet.rows.push(g.sheet.rows[1].slice());
  t('R5 copied signed row -> both are duplicate, none verified', g.read().filter((x) => x.name === 'ZZ-TEST').every((x) => x.status === 'duplicate'));
  const w = await worker(NEW); GS = g; const p = await w.pub(), e = await w.priv();
  t('R5 duplicates are not public but the verifier sees them', p.allItems.length === 0 && e.allItems.filter((x) => x.status === 'duplicate').length === 2); }
{ const r = up(script(), { ...full, name: '=HYPERLINK("x")' }); t('R5 formula-like name is refused on insert', r.ok === false && /Invalid text/.test(r.error)); }
{ const g = script(new Sheet([HEAD.slice(0, 5), ['Panels', 'Old', 1, 'per panel', 'x', 'stray']])), before = snap(g);
  let threw = false; try { vm.runInContext('setupSolarColumnsV40', g.c)(); } catch (e) { threw = /no header/.test(e.message); }
  t('R5 setup refuses data under a blank header and writes nothing', threw && snap(g) === before); }
{ GS = seeded(); const w = await worker(NEW); await w.pub(); CALLS = [];
  await w.pubCached(); await w.pubCached();
  t('R5 public requests within 60s do not call Apps Script again', CALLS.length === 0);
  const c = await w.pubCached(); t('R5 cached copy is filtered, carries no verifier name or internal time', c.allItems.length === 1 && !/Tester|sheetAt|sheetRow/.test(JSON.stringify(c)));
  const stored = JSON.parse(await w.kv.get('solar_prices')); stored.sheetAt -= 61000; await w.kv.put('solar_prices', JSON.stringify(stored)); await w.pubCached();
  t('R5 copy older than 60s is refreshed from the Sheet', CALLS.length === 1);
  await update(w, { ...client, price: 111 }); CALLS = []; const n = await w.pubCached();
  t('R5 a write drops the copy, so the new price shows at once', CALLS.length === 1 && n.allItems[0].price === 111);
  const aged = JSON.parse(await w.kv.get('solar_prices')); aged.sheetAt -= 61000; await w.kv.put('solar_prices', JSON.stringify(aged)); await w.kv.delete('solar_written_at');
  POST_DOWN = true; CALLS = []; await w.pubCached(); const first = CALLS.length; await w.pubCached(); POST_DOWN = false;
  t('R5 after a failed read the next public request does not retry at once', first > 0 && CALLS.length === first);
  const real = globalThis.fetch, jobs = [], copy = await w.kv.get('solar_prices');
  globalThis.fetch = async () => new Response('<table><tr><td>Longi 550W</td><td>Rs. 28,500</td></tr></table>', { status: 200 });
  try { await NEW.default.scheduled({ cron: '0 * * * *', scheduledTime: Date.now() }, { LICENSE_KV: w.kv }, { waitUntil: (x) => jobs.push(x) }); await Promise.allSettled(jobs); } finally { globalThis.fetch = real; }
  t('R5 cron scrape does not replace the Sheet copy', (await w.kv.get('solar_prices')) === copy); }
{ GS = seeded(); const w = await worker(NEW); await w.pub(); const stale = await w.kv.get('solar_prices');
  del(GS); GS.sheet.rows.length = 1; const stored = JSON.parse(stale); stored.sheetAt -= 61000; await w.kv.put('solar_prices', JSON.stringify(stored));
  const p = await w.pubCached();
  t('R5 emptied Sheet -> empty board, old KV records do not come back', p.allItems.length === 0 && p.source === 'google-sheet' && !/ZZ-TEST/.test(await w.kv.get('solar_prices'))); }

// ---- R6. replay registry, failed reads, write marker, documented install position
{ const g = seeded(), old = g.sheet.rows[1].slice();
  t('R6 update registers the new version', up(g, { ...full, price: 155 }).ok === true && row(g).status === 'verified');
  g.sheet.rows[1] = old.slice();
  t('R6 older signed row restored -> superseded', row(g).status === 'superseded');
  const w = await worker(NEW); GS = g; const p = await w.pub(), e = await w.priv();
  t('R6 superseded row is not public; verifier sees it', p.allItems.length === 0 && e.allItems.some((i) => i.status === 'superseded'));
  t('R6 four-field write cannot bless it', up(g, four).ok === false && row(g).status === 'superseded');
  t('R6 re-save recovers it', up(g, full).ok === true && row(g).status === 'verified'); }
{ const g = seeded(), saved = g.sheet.rows[1].slice();
  t('R6 delete removes the registry entry', del(g).ok === true && !Object.keys(g.props).some((k) => k.startsWith('SOLAR_REC_')));
  g.sheet.rows.splice(1, 0, saved);
  t('R6 deleted row restored -> superseded', row(g).status === 'superseded'); }
{ const g = seeded(); for (const k of Object.keys(g.props)) if (k.startsWith('SOLAR_REC_')) delete g.props[k];
  t('R6 registry lost -> nothing verified', row(g).status === 'superseded'); }
{ const g = seeded(), old = g.sheet.rows[1].slice(); g.sheet.faults = { setProp: { n: 1, skip: 1 } };   // hold succeeds, registry fails
  const r = up(g, { ...full, price: 155 }); g.sheet.faults = {};
  t('R6 registry write fails -> reported, row not verified', code(r) === 'record_not_registered' && row(g).status !== 'verified');
  g.sheet.rows[1] = old; t('R6 ...and the previous version does not come back as verified while held', row(g).status !== 'verified'); }
{ const g = seeded(), before = snap(g); g.sheet.faults = { delProp: { n: 1 } }; const r = del(g); g.sheet.faults = {};
  t('R6 registry cannot be cleared -> nothing deleted', code(r) === 'record_not_removed' && snap(g) === before && row(g).status === 'verified'); }
{ const g = seeded(); g.sheet.faults = { delete: { n: 1 } }; const r = del(g); g.sheet.faults = {};
  t('R6 delete fails -> row stays verified', code(r) === 'delete_failed' && row(g).status === 'verified'); }
{ GS = seeded(); const w = await worker(NEW); await w.pub(); const good = await w.kv.get('solar_prices');
  const st = JSON.parse(good); st.sheetAt -= 61000; await w.kv.put('solar_prices', JSON.stringify(st));
  GS.props.FUEL_API_SECRET = 'rotated-' + 'x'.repeat(20); CALLS = []; const p = await w.pubCached();
  t('R6 refused credential: no public-field fallback, last verified copy served and kept', CALLS.length === 1 && p.source === 'kv-cache' && p.allItems.length === 1 && (await w.kv.get('solar_prices')) === JSON.stringify(st)); }
{ GS = seeded(); const w = await worker(NEW); await w.pub(); const preWrite = await w.kv.get('solar_prices');
  await w.write('/api/solar-delete', id);
  await w.kv.put('solar_prices', preWrite);                       // an in-flight older read stores its copy after the delete
  const p = await w.pubCached();
  t('R6 copy read before a write is not served fresh', p.allItems.length === 0);
  await w.kv.put('solar_prices', preWrite); POST_DOWN = true; const q = await w.pubCached(); POST_DOWN = false;
  t('R6 ...nor as outage fallback: the deleted record stays gone', q.allItems.length === 0); }
{ const c = script(undefined, { patched: false });
  let src = fs.readFileSync(root + 'Code.gs', 'utf8');
  const anchor = "catch (pe) { return jsonOut_({ ok: false, error: 'Invalid JSON: ' + pe.message }); }";
  const lines = "if (body && body.action === 'solar-read-v2') { return handleSolarRead_(body); }\n  if (body && /^solar-(upsert|delete)(-v2)?$/.test(body.action)) { return handleSolarPost_(body); }";
  const header = fs.readFileSync(root + 'phase1b/apps_script_v40_solar.gs', 'utf8');
  t('R6 the documented lines are the ones tested', lines.split('\n').every((l) => header.includes(l.trim())) && src.includes(anchor));
  vm.runInContext(src.replace(anchor, anchor + '\n  ' + lines), c.c);      // old solar route left in place
  vm.runInContext(header, c.c);
  t('R6 lines right after parsing: write and read work', up(c, full).ok === true && rawPost(c, { action: 'solar-read-v2', secret: FUEL }).items.some((i) => i.status === 'verified'));
  const before = snap(c);
  t('R6 ...wrong secret still refused, nothing written', rawPost(c, { action: 'solar-delete-v2', secret: 'no', ...id }).error === 'Unauthorized.' && snap(c) === before);
  c.sheet.locks = c.sheet.releases = 0; up(c, { ...full, price: 160 });
  t('R6 ...one lock taken and released (no outer lock on solar actions)', c.sheet.locks === 1 && c.sheet.releases === 1);
  const base = script(undefined, { patched: false });
  t('R6 ...fuel and unknown actions answer as before', [{ date: '2026-12-22', petrol: 1, diesel: 1 }, { action: 'delete', date: '2026-12-22' }, { action: 'nope' }].every((b) => JSON.stringify(base.post(b)) === JSON.stringify(c.post(b)))); }

// ---- R7. unreadable properties, text units, registry maintenance
{ GS = seeded(); const w = await worker(NEW); await w.pub(); const st = JSON.parse(await w.kv.get('solar_prices')); st.sheetAt -= 61000; const aged = JSON.stringify(st); await w.kv.put('solar_prices', aged);
  GS.sheet.faults = { getProps: { n: 99 } };
  const reply = rawPost(GS, { action: 'solar-read-v2', secret: FUEL }), p = await w.pubCached(); GS.sheet.faults = {};
  t('R7 properties unreadable -> read fails instead of answering "nothing verified"', reply.ok === false && reply.error === 'read_failed' && reply.items === undefined);
  t('R7 ...so the board keeps the last verified copy and the cache is not emptied', p.source === 'kv-cache' && p.allItems.length === 1 && (await w.kv.get('solar_prices')) === aged); }
{ const g = seeded(), formats = []; const real = g.sheet.getRange.bind(g.sheet);
  g.sheet.getRange = (r, c, ...a) => { const x = real(r, c, ...a); const f = x.setNumberFormat; x.setNumberFormat = (v) => { formats.push([c, v]); return f.call(x, v); }; return x; };
  up(g, { ...full, unit: '1-2' });
  t('R7 unit column is forced to text on a full write', formats.some(([c, v]) => c === 4 && v === '@')); }
{ const g = seeded(), prune = () => vm.runInContext('solarPruneRegistry', g.c)();
  g.c.Logger = { log() {} };
  g.props['SOLAR_REC_panels|gone'] = 'x'; g.props['SOLAR_HOLD_panels|gone'] = 'x'; const kept = Object.keys(g.props).filter((k) => k.startsWith('SOLAR_REC_') && !k.endsWith('gone'));
  t('R7 report counts registry entries', vm.runInContext('solarRegistryReport', g.c)().records === kept.length + 1);
  t('R7 prune removes only entries without a row', prune() === 2 && kept.every((k) => k in g.props) && row(g).status === 'verified' && 'FUEL_API_SECRET' in g.props);
  const saved = g.sheet.rows[1].slice(); g.sheet.rows.splice(1, 1); prune(); g.sheet.rows.splice(1, 0, saved);
  t('R7 row removed by hand, pruned, then put back -> superseded', row(g).status === 'superseded');
  const head = g.sheet.rows[0].slice(), before = JSON.stringify(g.props); g.sheet.rows[0][14] = 'Other'; let a = false; try { prune(); } catch (e) { a = true; }
  g.sheet.rows[0] = head; g.sheet.rows.length = 1; let b = false; try { prune(); } catch (e) { b = true; }
  t('R7 prune refuses a wrong or empty tab and removes nothing', a && b && JSON.stringify(g.props) === before); }
// ---- R8: final closure (recovery ownership, restore checks, identity, property failures, outage label)
const meddle = (g, at, fn) => { const real = g.sheet.getRange.bind(g.sheet); let done = false;   // runs fn once, right after the first data write
  g.sheet.getRange = (...a) => { const x = real(...a), set = x.setValues; x.setValues = (v) => { const out = set(v); if (!done) { done = true; fn(g.sheet); if (at) throw new Error('write failed'); } return out; }; return x; }; };
const OTHER = ['Panels', 'Hand Added', 1, 'per panel', '3 Dec 2026'];
{ const g = script(); meddle(g, true, (s) => s.rows.splice(1, 0, OTHER.slice())); const r = up(g, full);
  t('R8 insert failure after a row was inserted by hand: that row is untouched', JSON.stringify(g.sheet.rows[1]) === JSON.stringify(OTHER) && g.sheet.rows.length === 5);
  t('R8 ...reply says recovery required, hold stays, nothing verified', !r.ok && r.recoveryRequired === true && code(r) === 'restore_failed' && holds(g).length === 1 && !g.read().some((x) => x.status === 'verified')); }
{ const g = script(); const twin = ['Panels', full.name, 999, 'per panel', '3 Dec 2026', 'Hand brand'];
  meddle(g, true, (s) => s.rows.splice(1, 0, twin.slice())); const r = up(g, full);
  t('R8 same name but different content is not proof of ownership: not deleted, not cleared', r.recoveryRequired === true && JSON.stringify(g.sheet.rows[1]) === JSON.stringify(twin)); }
{ const g = seeded(); const other = g.sheet.rows[2].slice(); meddle(g, true, (s) => s.rows.splice(1, 0, OTHER.slice())); const r = up(g, { ...full, price: 777 });
  t('R8 update failure after rows moved: old values are not written over another row', r.recoveryRequired === true && JSON.stringify(g.sheet.rows[1]) === JSON.stringify(OTHER) && g.sheet.rows.some((x) => JSON.stringify(x) === JSON.stringify(other)) && holds(g).length === 1); }
for (const [label, fn] of [
  ['a number format was not restored', (s) => { s.getRange = ((real) => (...a) => { const x = real(...a); x.setNumberFormats = () => x; return x; })(s.getRange.bind(s)); }],
  ['a value came back with another type', (s) => { s.getRange = ((real) => (...a) => { const x = real(...a), set = x.setValues; if (a[3] > 1) x.setValues = (v) => set(v.map((l) => l.map((y, j) => (j === 2 && s.restoring ? String(y) : y)))); return x; })(s.getRange.bind(s)); }],
]) {
  const g = seeded(); g.sheet.formats['2:2'] = 'custom'; const real = g.sheet.getRange.bind(g.sheet);
  fn(g.sheet); const wrapped = g.sheet.getRange; let writes = 0;
  g.sheet.getRange = (...a) => { const x = wrapped(...a), set = x.setValues; x.setValues = (v) => { writes++; if (writes === 1) { set(v); g.sheet.restoring = true; throw new Error('write failed'); } return set(v); }; return x; };
  const r = up(g, { ...full, price: 888 });
  t('R8 restore is not reported successful when ' + label, !r.ok && code(r) === 'restore_failed' && !g.read().some((x) => x.status === 'verified'));
}
{ const g = script(); const key = (c, n) => vm.runInContext(`solarKey_(${JSON.stringify(c)}, ${JSON.stringify(n)})`, g.c);
  t('R8 "|" cannot make two identities collide', key('a|b', 'c') !== key('a', 'b|c') && key('a\\', '|b') !== key('a\\|', 'b'));
  t('R8 look-alike spellings are one identity', key('Panels', 'Longi  550W') === key(' panels ', 'longi 550w\u200b') && key('Panels', '\uff2congi 550W') === key('Panels', 'longi\u00a0550w') && key('Panels', 'Cafe\u0301') === key('Panels', 'Caf\u00e9')); }
{ const g = seeded(); g.c.PropertiesService = { getScriptProperties: () => { throw new Error('properties service down'); } };
  let rows = []; try { rows = vm.runInContext('readAllSolarRows_(SHEET)', Object.assign(g.c, { SHEET: g.sheet })); } catch (e) {}
  t('R8 legacy six-field read does not depend on Script Properties', rows.length === g.sheet.rows.length - 1 && Object.keys(rows[0] || {}).join() === 'sheetRow,category,name,price,unit,updatedAt'); }
{ const w = await worker(NEW); GS = seeded(); const fresh = await w.pubCached();
  const c = JSON.parse(await w.kv.get('solar_prices')); c.sheetAt = Date.now() - 3600000; await w.kv.put('solar_prices', JSON.stringify(c)); POST_DOWN = true;
  const old = await w.pubCached(); POST_DOWN = false;
  t('R8 a live answer is not labelled old', !fresh.stale);
  t('R8 the outage copy is labelled, with its time', old.source === 'kv-cache' && old.stale === true && Date.parse(old.asOf) === c.sheetAt); }

{ const page = fs.readFileSync(root + 'market.html', 'utf8'); const src = /function seStaleNote\(\)\{[\s\S]*?\n\}/.exec(page)[0];
  const note = (SOLAR) => vm.runInNewContext(src + '\nseStaleNote()', { SOLAR, Date, isFinite });
  t('R8 board shows a notice for an old copy, with its time, and none for a live answer', /last saved copy from .*PKT/.test(note({ stale: true, asOf: '2026-12-23T05:00:00Z' })) && note({ stale: false }) === '' && /el\.innerHTML=seStaleNote\(\)\+/.test(page)); }
// ---- R9: a row that moves between the check and the change; identity keys written by the previous revision
const onCall = (g, match, fn) => { const real = g.sheet.getRange.bind(g.sheet); let done = false;
  g.sheet.getRange = (...a) => { const x = real(...a); for (const m of Object.keys(match)) { const f = x[m]; x[m] = (v) => { if (!done && match[m](a, v)) { done = true; fn(g.sheet); } return f(v); }; } return x; }; };
{ const g = seeded(); const other = ['Panels', 'Hand Added', 1, 'per panel', '3 Dec 2026'];
  onCall(g, { setNumberFormat: () => true }, (s) => s.rows.splice(1, 0, other.slice()));   // lands after the snapshot, before the write
  const r = up(g, { ...full, price: 999 });
  t('R9 row inserted just before the write is not overwritten', !r.ok && r.recoveryRequired === true && JSON.stringify(g.sheet.rows[1]) === JSON.stringify(other) && holds(g).length === 1 && !g.read().some((x) => x.price === 999)); }
{ const g = seeded(); const other = ['Panels', 'Hand Added', 1, 'per panel', '3 Dec 2026'];
  const realProps = g.c.PropertiesService.getScriptProperties(); let done = false;   // lands while the registry entry is being cleared
  g.c.PropertiesService = { getScriptProperties: () => Object.assign({}, realProps, { deleteProperty: (k) => { realProps.deleteProperty(k); if (!done && k.startsWith('SOLAR_REC_')) { done = true; g.sheet.rows.splice(1, 0, other.slice()); } } }) };
  const r = del(g);
  t('R9 delete re-checks the row after clearing the registry', !r.ok && code(r) === 'row_moved' && g.sheet.rows.some((x) => x[1] === 'Hand Added') && g.sheet.rows.some((x) => x[1] === 'ZZ-TEST'));
  t('R9 ...and the record stays registered and verified', row(g).status === 'verified'); }
{ const patch = fs.readFileSync(root + 'phase1b/apps_script_v40_solar.gs', 'utf8');
  const rev8 = execFileSync('git', ['show', '482bb81f96fe5c8e8c25fc183f90794e31327d1c:phase1b/apps_script_v40_solar.gs'], { cwd: root, encoding: 'utf8' });
  const g = script(); vm.runInContext(rev8, g.c);
  const names = ['ZZ-TEST', 'ZZ|PIPE', 'ZZ\u200bHIDDEN'];
  const saved = names.every((name) => up(g, { ...full, name }).ok);
  vm.runInContext('solarHoldKey_', g.c); g.props['SOLAR_HOLD_panels|zz|pipe'] = 'left by the previous revision';
  vm.runInContext(patch, g.c);
  const st = (n) => g.read().find((r) => r.name === n).status;
  t('R9 keys from the previous revision: an ordinary name stays verified', saved && st('ZZ-TEST') === 'verified');
  t('R9 ...a name whose key changed is not verified (fails closed)', st('ZZ|PIPE') === 'superseded' && st('ZZ\u200bHIDDEN') === 'superseded');
  t('R9 ...an old hold under the old key blocks nothing: saving again verifies', up(g, { ...full, name: 'ZZ|PIPE' }).ok === true && st('ZZ|PIPE') === 'verified');
  vm.runInContext('solarPruneRegistry()', g.c);
  t('R9 ...pruning removes the old-format entries and keeps the current ones', g.props['SOLAR_HOLD_panels|zz|pipe'] === undefined && g.props['SOLAR_REC_panels|zz|pipe'] === undefined && st('ZZ|PIPE') === 'verified' && st('ZZ-TEST') === 'verified'); }
// ---- R10: no change at all to a row that moved; a registry entry that cannot be put back is reported
{ const g = seeded(); const other = ['Panels', 'Hand Added', 1, 'per panel', '3 Dec 2026']; let moved = false; const formatted = [];
  const real = g.sheet.getRange.bind(g.sheet);
  g.sheet.getRange = (...a) => { const x = real(...a), gf = x.getNumberFormats, sf = x.setNumberFormat, sfs = x.setNumberFormats;
    x.getNumberFormats = () => { const out = gf(); if (!moved && a[3] > 1) { moved = true; g.sheet.rows.splice(1, 0, other.slice()); } return out; };   // right after the snapshot
    x.setNumberFormat = (v) => { if (moved) formatted.push(a[0]); return sf(v); }; x.setNumberFormats = (v) => { if (moved) formatted.push(a[0]); return sfs(v); }; return x; };
  const r = up(g, { ...full, price: 999 });
  t('R10 row moved after the snapshot: no format or value change at all', !r.ok && r.recoveryRequired === true && moved && formatted.length === 0 && JSON.stringify(g.sheet.rows[1]) === JSON.stringify(other)); }
const moveOnUnregister = (g) => { const real = g.c.PropertiesService.getScriptProperties(); let done = false;
  g.c.PropertiesService = { getScriptProperties: () => Object.assign({}, real, { deleteProperty: (k) => { real.deleteProperty(k); if (!done && k.startsWith('SOLAR_REC_')) { done = true; g.sheet.rows.splice(1, 0, ['Panels', 'Hand Added', 1, 'per panel', '3 Dec 2026']); } } }) }; };
{ const g = seeded(); moveOnUnregister(g); g.sheet.faults = { setProp: { n: 1 } }; const r = del(g); g.sheet.faults = {};
  t('R10 delete: row moved and registry restore fails -> reported, not swallowed', !r.ok && code(r) === 'record_not_registered' && r.cause === 'row_moved' && r.registryRestored === false && !!r.restoreError);
  t('R10 ...the row is kept, not verified, and a re-save recovers it', row(g).status === 'superseded' && up(g, full).ok === true && row(g).status === 'verified'); }
{ const g = seeded(); g.sheet.faults = { delete: { n: 1 }, setProp: { n: 1 } }; const r = del(g); g.sheet.faults = {};
  t('R10 delete fails and registry restore fails -> reported with both errors', !r.ok && code(r) === 'record_not_registered' && r.cause === 'delete_failed' && /delete failed/.test(r.originalError) && /property write failed/.test(r.restoreError) && row(g).status === 'superseded'); }
{ const g = seeded(), before = snap(g); const real = g.c.PropertiesService.getScriptProperties();
  g.c.PropertiesService = { getScriptProperties: () => Object.assign({}, real, { getProperty: (k) => { if (k.startsWith('SOLAR_REC_')) throw new Error('property read failed'); return real.getProperty(k); } }) };
  const r = del(g); g.c.PropertiesService = { getScriptProperties: () => real };
  t('R10 delete is refused, changing nothing, when the registry entry cannot be read', !r.ok && code(r) === 'record_not_removed' && snap(g) === before && row(g).status === 'verified'); }
{ const w = await worker(NEW); GS = seeded(); GS.sheet.faults = { delete: { n: 1 }, setProp: { n: 1 } };
  const r = await w.write('/api/solar-delete', id); GS.sheet.faults = {};
  t('R10 the Worker reports it as not registered, not as a plain delete failure', r.b.ok !== true && r.b.error === 'upstream_record_not_registered'); }
summary('solar recovery and compatibility');
