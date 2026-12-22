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
function script(sheet = new Sheet([HEAD.slice(), ...LEGACY()]), { signing = 'S'.repeat(40), patched = true } = {}) {
  const props = { FUEL_API_SECRET: FUEL, SOLAR_SIGNING_SECRET: signing };
  const c = { console, Date, Math, JSON, parseFloat, parseInt, isNaN, isFinite, String, Number, Object, Array, RegExp, Error,
    SpreadsheetApp: { openById: () => ({ getSpreadsheetTimeZone: () => 'Asia/Karachi', getSheetByName: (n) => (n === 'Solar Prices' ? sheet : null) }), flush() { if (sheet.hit('flush')) throw new Error('flush failed'); } },
    Utilities: { formatDate: (d) => d.toISOString().slice(0, 10), Charset: {}, base64Encode: (b) => Buffer.from(b).toString('base64'), computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()] },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType() { return this; }, getContent: () => s }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null }) }, Logger: { log() {} } };
  vm.createContext(c);
  let code = fs.readFileSync(root + 'Code.gs', 'utf8');
  if (patched) code = code.replace("body.action === 'solar-upsert' || body.action === 'solar-delete'", "/^solar-(upsert|delete)(-v2)?$/.test(body.action)");
  vm.runInContext(code, c);
  if (patched) vm.runInContext(fs.readFileSync(root + 'phase1b/apps_script_v40_solar.gs', 'utf8'), c);
  return { sheet, props, c, post: (b) => JSON.parse(vm.runInContext('doPost', c)({ postData: { contents: JSON.stringify({ secret: FUEL, ...b }) } }).getContent()),
    read: () => vm.runInContext('readAllSolarRows_', c)(sheet) };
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
{ const g = seeded(), before = snap(g); g.sheet.faults = { read: { n: 1, skip: 3 } };   // reads before the read-back: rows, state cells, snapshot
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
  ['read-back throws', { read: { n: 1, skip: 1 } }, 'readback_failed'], ['flush throws after write', { flush: { n: 1, skip: 1 } }, 'write_failed'],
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
globalThis.fetch = async (u, o) => { u = String(u); if (!u.startsWith('https://script.test')) throw new Error('network blocked in test');
  const out = !o || !o.method || o.method === 'GET' ? vm.runInContext('doGet', GS.c)({ parameter: Object.fromEntries(new URL(u).searchParams) }) : vm.runInContext('doPost', GS.c)({ postData: { contents: o.body } });
  return new Response(out.getContent()); };
async function worker(W) {
  const kv = new FakeKV(), LIM = lim.makeLimiterFactory(W.SvLimiter);
  const env = { LICENSE_KV: kv, SV_LIMITER: LIM.forKv(kv), SESSION_SECRET: 'TEST_NOT_REAL_' + 'x'.repeat(40), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: FUEL, SOLAR_VERIFIERS: JSON.stringify([account]), ASSETS: { fetch: async () => new Response('asset') } };
  const req = async (p, init = {}) => { const r = await W.default.fetch(new Request(ORIGIN + p, init), env, { waitUntil() {} }); return { s: r.status, b: await r.json(), h: r.headers }; };
  const base = { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' };
  const li = await req('/api/verifier-login', { method: 'POST', headers: base, body: JSON.stringify({ id: 'admin-01', password: PW }) });
  const cookie = (li.h.get('Set-Cookie') || '').split(';')[0];
  return { kv, write: (p, body) => req(p, { method: 'POST', headers: { ...base, Cookie: cookie, 'Idempotency-Key': crypto.randomUUID(), 'X-Request-Time': String(Date.now()) }, body: JSON.stringify(body) }),
    pub: async () => { await kv.delete('solar_prices'); return (await req('/api/solar', { headers: { Referer: ORIGIN + '/market' } })).b; },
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
  t('KNOWN: the production-main public API is unfiltered (returns every row, including evidence fields)', p.allItems.length === 3 && /verifiedBy/.test(JSON.stringify(p)));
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
{ const w = await worker(NEW); GS = seeded(); GS.sheet.faults = { write: F(2, { partial: 3 }) };
  const r = await w.write('/api/solar-update', { ...client, price: 555 });
  const a = (await w.audits())[0];
  t('new Worker: restore_failed is a distinct 502; diagnostics in the audit only', r.s === 502 && r.b.error === 'upstream_restore_failed' && a.outcome === 'restore_failed' && a.upstreamDetail.originalError === 'write failed' && !/write failed/.test(JSON.stringify(r.b))); }

// ---- Fuel path is not changed by installing the patch
{ const names = (s) => [...s.matchAll(/^(?:function|var|const|let)\s+([A-Za-z0-9_]+)/gm)].map((m) => m[1]);
  const base = new Set(names(fs.readFileSync(root + 'Code.gs', 'utf8'))), patch = names(fs.readFileSync(root + 'phase1b/apps_script_v40_solar.gs', 'utf8'));
  t('patch redefines only the two solar functions it replaces', JSON.stringify(patch.filter((n) => base.has(n)).sort()) === JSON.stringify(['handleSolarPost_', 'readAllSolarRows_']));
  const route = /^solar-(upsert|delete)(-v2)?$/;
  t('the new doPost route matches only the four solar actions', ['solar-upsert', 'solar-delete', 'solar-upsert-v2', 'solar-delete-v2'].every((a) => route.test(a)) && ![undefined, 'delete', 'brent-upsert', 'lpg-consumer-upsert', 'solar-upsert-v3'].some((a) => route.test(a)));
  const a = script(undefined, { patched: false }), b = script();
  for (const [label, body] of [['fuel upsert', { date: '2026-12-22', petrol: 1, diesel: 1 }], ['fuel delete', { action: 'delete', date: '2026-12-22' }]])
    t(label + ' answers identically before and after the patch', JSON.stringify(a.post(body)) === JSON.stringify(b.post(body))); }
summary('solar recovery and compatibility');
