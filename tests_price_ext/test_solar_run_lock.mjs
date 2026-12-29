// Run Now / cron lock and fencing for the Solar collector (SIMULATED: real Worker, real Durable Object class on an in-memory
// storage double, repo Code.gs in a vm with a fake Sheet, synthetic feed). No website, Google Sheet or Cloudflare account is contacted.
import fs from 'node:fs'; import vm from 'node:vm'; import crypto from 'node:crypto'; import os from 'node:os'; import path from 'node:path';
import { t, summary, root, FakeKV } from './harness.mjs';
const tmp = path.join(os.tmpdir(), 'sm_lock_worker.mjs');
// The run function and status view are not exported by the Worker; export them in a temporary copy for this test only.
fs.writeFileSync(tmp, fs.readFileSync(root + '_worker.js', 'utf8') + '\nexport const __run = runSolarAuto, __status = solarAutoStatus;\n');
const W = await import(tmp);
const LIM = (await import('./fake_limiter.mjs')).makeLimiterFactory(W.SvLimiter);

let now = Date.parse('2026-12-20T05:00:00Z'); Date.now = () => now;
const day = () => new Date(now + 5 * 3600000).toISOString().slice(0, 10);
const log = console.log; console.error = console.warn = () => {};
const gate = () => { let open; const p = new Promise(r => { open = r; }); return { p, open }; };
const tick = () => new Promise(r => setTimeout(r, 20));
const FEED = 'https://api.test/p';

function world() {
  const props = {}, sheets = {};
  class Sheet { constructor() { this.rows = []; } getLastRow() { return this.rows.length; } setFrozenRows() {}
    getRange(r, c, nr = 1, nc = 1) { const s = this; return { setNumberFormat() { return this; },
      setValues(v) { v.forEach((row, i) => { s.rows[r - 1 + i] = row.slice(); }); return this; },
      getValues() { return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (s.rows[r - 1 + i] || [])[c - 1 + j] ?? '')); } }; } }
  const gs = { console, Date, JSON, Math, String, Number, Object, Array, RegExp, Error, parseFloat, isNaN, isFinite,
    SpreadsheetApp: { openById: () => ({ getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = new Sheet()) }), flush() {} },
    ContentService: { MimeType: { JSON: 'j' }, createTextOutput: s => ({ setMimeType() { return this; }, getContent: () => s }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => k === 'SM_FENCE' ? props.SM_FENCE ?? null : 'fs', setProperty: (k, v) => { props[k] = v; } }) },
    Logger: { log() {} }, Utilities: { formatDate: d => d.toISOString().slice(0, 10) } };
  vm.createContext(gs); vm.runInContext(fs.readFileSync(root + 'Code.gs', 'utf8'), gs);
  const kv = new FakeKV(); kv.m.set('solar_auto_enabled', 'on');
  const env = { LICENSE_KV: kv, SV_LIMITER: LIM.forKv(kv), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs',
    SOLAR_MARKET_FEEDS: JSON.stringify([{ name: 'API', url: FEED, permission: 'test' }]) };
  env.SV_LIMITER._bind(env);
  const w = { kv, env, props, gs, calls: [], actions: [], price: 40, source: null, script: null,
    reply: price => new Response(JSON.stringify({ published: day(), items: [{ category: 'panel', model: 'Lock 585W', spec: 'x', unit: 'PKR/W', price }] })),
    post: body => new Response(vm.runInContext('doPost', gs)({ postData: { contents: body } }).getContent()) };
  w.fetchFn = async (u, o) => { u = String(u);
    if (u === FEED) { w.calls.push(u); const own = w.price; return w.source ? w.source(own) : w.reply(own); }
    const b = JSON.parse(o.body); w.actions.push(b.action); return w.script ? w.script(b, o.body) : w.post(o.body); };
  w.run = (force = true) => W.__run(env, { force, fetchFn: w.fetchFn });
  w.status = () => structuredClone(env.SV_LIMITER._store.get('smrun:status'));
  w.lock = () => env.SV_LIMITER._store.get('smrun:lock');
  w.rows = () => (sheets['Solar Market'] ? sheets['Solar Market'].rows.slice(1) : []);
  w.op = (op, body) => env.SV_LIMITER.get().fetch('https://sv-limiter/run-' + op, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());
  return w;
}
const statusView = W.__status;
const TTL = 5 * 60000, same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── simultaneous starts ──
{ const w = world(); const r = await Promise.all(Array.from({ length: 25 }, (_, i) => w.op('begin', { runId: 'r' + i })));
  t('25 simultaneous acquisitions: exactly one wins', r.filter(x => x.ok).length === 1 && r.filter(x => !x.ok && x.running).length === 24); }
{ const w = world(); const hold = gate(); w.source = async p => { await hold.p; return w.reply(p); };
  globalThis.fetch = w.fetchFn;
  const jobs = []; await W.default.scheduled({ cron: '30 * * * *' }, w.env, { waitUntil: p => jobs.push(p) }); await tick();
  const before = w.status(), lockBefore = structuredClone(w.lock());
  const second = await w.run(), view = await statusView(w.env, now);
  t('Run Now during a cron run is refused as already running', second.skipped === 'already-running');
  t('the refused run changes neither status nor lock and contacts nothing', same(w.status(), before) && same(w.lock(), lockBefore) && w.calls.length === 1);
  t('status view says running and hides the unfinished-run placeholder', view.running === true && view.error === null);
  hold.open(); await Promise.all(jobs);
  t('the first run completes, records success and releases the lock', !!w.status().lastSuccess && w.status().error === null && !w.lock() && w.rows().length === 1);
  t('same window: the cron does not process it again', (await w.run(false)).skipped === 'throttled' && w.calls.length === 1 && !w.lock()); }
{ const w = world(); const [a, b] = await Promise.all([w.run(false), w.run(false)]);
  t('two starts in the same instant: one runs, one is refused, one set of requests', [a.skipped, b.skipped].filter(x => x === 'already-running').length === 1 && w.calls.length === 1 && w.rows().length === 1 && w.status().history.length === 1); }

// ── release on failure ──
for (const [name, set] of [['source error', w => { w.source = () => { throw new Error('down'); }; }],
  ['Sheet call throws', w => { w.script = () => { throw new Error('sheet down'); }; }],
  ['snapshot write fails', w => { w.kv.put = async () => { throw new Error('kv down'); }; }]]) {
  const w = world(); set(w); const r = await w.run();
  t(name + ': recorded as an error and the lock is released', r.ok === false && !!w.status().error && !w.lock() && !w.status().lastSuccess);
}
{ const w = world(); w.env.LICENSE_KV.get = async k => k === 'solar_auto_enabled' ? 'on' : null; w.env.SV_LIMITER = LIM.forKv(w.kv);
  const real = w.env.SV_LIMITER.get().fetch; let n = 0;
  w.env.SV_LIMITER = { idFromName: x => x, get: () => ({ fetch: (u, i) => u.endsWith('run-beat') && ++n === 2 ? Promise.reject(new Error('blip')) : real(u, i) }), _store: w.env.SV_LIMITER._store };
  let threw = false; try { await w.run(); } catch (e) { threw = true; }
  t('unexpected lock-service error mid-run: the lease is still released', threw && !w.lock()); }

// ── expiry and stale ownership ──
{ const w = world(); const a = await w.op('begin', { runId: 'A' });
  now += TTL - 1000; t('before expiry the lease still blocks', (await w.op('begin', { runId: 'B' })).ok === false);
  now += 2000; const b = await w.op('begin', { runId: 'B' });
  t('after expiry an interrupted run is recovered with a higher token', b.ok === true && b.token > a.token);
  await w.op('beat', { runId: 'B', token: b.token, status: { mark: 'B' } });
  const stale = [];
  for (const op of ['beat', 'publish', 'end']) stale.push(await w.op(op, { runId: 'A', token: a.token, status: { mark: 'A' }, snapshot: '["A"]' }));
  t('stale owner cannot beat, publish or finish', stale.every(x => x.lost) && w.status().mark === 'B' && !w.kv.m.has('solar_market') && w.lock().runId === 'B');
  t('wrong token or wrong run ID alone is not ownership', (await w.op('end', { runId: 'B', token: a.token })).lost && (await w.op('end', { runId: 'X', token: b.token })).lost);
  now += TTL + 1; t('an expired lease cannot write even with no successor', (await w.op('end', { runId: 'B', token: b.token, status: { mark: 'late' } })).lost && w.status().mark === 'B'); }
{ const w = world(); const a = await w.op('begin', { runId: 'A' }); await w.op('end', { runId: 'A', token: a.token });
  w.env.SV_LIMITER._store.delete('smrun:token'); now += 1; t('token keeps rising even if the counter is lost', (await w.op('begin', { runId: 'B' })).token > a.token); }

// ── late results from a superseded run ──
for (const late of ['failure', 'success']) {
  const w = world(); const hold = gate(); let first = true;
  w.source = async p => { if (first) { first = false; await hold.p; if (late === 'failure') throw new Error('late failure'); } return w.reply(p); };
  w.price = 30; const A = w.run(); await tick();
  now += TTL + 1000; w.price = 40; const b = await w.run(); const after = w.status(), snap = w.kv.m.get('solar_market'), rows = JSON.stringify(w.rows()), n = w.actions.length;
  t(`late ${late}: the newer run succeeded meanwhile`, b.ok === true && after.error === null);
  hold.open(); const a = await A;
  t(`late ${late}: old run is superseded; status, snapshot and Sheet stay as the newer run left them`, a.superseded === true && same(w.status(), after) && w.kv.m.get('solar_market') === snap && JSON.stringify(w.rows()) === rows && w.actions.length === n && !w.lock());
}
// The Sheet write is already on its way when the lease expires: Code.gs itself must refuse it.
{ const w = world(); const hold = gate(); let first = true, reply;
  w.script = async (b, raw) => { if (b.action === 'solar-market-upsert' && first) { first = false; await hold.p; const r = w.post(raw); reply = await r.clone().json(); return r; } return w.post(raw); };
  w.price = 30; const A = w.run(); await tick();
  now += TTL + 1000; w.price = 40; await w.run(); const after = w.status(), rows = JSON.stringify(w.rows());
  hold.open(); const a = await A;
  t('delayed upsert of an old run is refused by the Sheet script', reply && reply.ok === false && reply.error === 'superseded run');
  t('...and leaves Sheet and status unchanged', JSON.stringify(w.rows()) === rows && !rows.includes(',30,') && same(w.status(), after) && a.superseded === true); }
{ const w = world(); w.price = 40; await w.run();
  const res = await w.post(JSON.stringify({ secret: 'fs', action: 'solar-market-upsert', rows: [{ category: 'panel' }] })).json();
  t('Sheet script refuses a collector write without a token', res.ok === false && res.error === 'missing run token'); }
{ const w = world(); w.script = async (b, raw) => { const j = await w.post(raw).json(); delete j.fence; return new Response(JSON.stringify(j)); };
  const r = await w.run();
  t('a Sheet script without fencing is refused before any write', r.ok === false && /fencing/.test(w.status().error) && !w.actions.includes('solar-market-upsert') && !w.lock()); }

// ── the cron trigger hands the work to the collector object: the Worker invocation itself fetches and parses nothing ──
{ const w = world(); const seen = [];
  const env = { ...w.env, SV_LIMITER: { idFromName: n => n, get: n => ({ fetch: async (u, i) => { seen.push([n, u.split('/').pop(), i.body]); return new Response(JSON.stringify({ ok: true, result: {} })); } }) } };
  globalThis.fetch = w.fetchFn; const jobs = []; await W.default.scheduled({ cron: '30 * * * *' }, env, { waitUntil: p => jobs.push(p) }); await Promise.all(jobs);
  t('cron: one call to the collector object (not forced), no outbound request from the Worker', seen.length === 1 && seen[0][0] === 'solar-market-exec-v1' && seen[0][1] === 'run-exec' && seen[0][2] === '{"force":false}' && !w.calls.length); }

// ── the Sheet read stays small: newest row per product and source, however long the history ──
{ const w = world(); for (let d = 0; d < 40; d++) { w.price = 40 + (d % 3); const r = await w.run(); if (!r.ok) throw new Error('run ' + d); now += 86400e3; }
  const read = await w.post(JSON.stringify({ secret: 'fs', action: 'solar-market-read', fence: Number.MAX_SAFE_INTEGER })).json();
  t('40 days of runs: history kept in the tab, one row returned to the Worker', w.rows().length === 40 && read.rows.length === 1 && Number(read.rows[0].price) === 40 + (39 % 3)); }

// ── lock service unavailable: fail closed ──
for (const mode of ['missing', 'fail', 'bad']) {
  const w = world(); if (mode === 'missing') delete w.env.SV_LIMITER; else w.env.SV_LIMITER._stats[mode] = true;
  const r = await w.run();
  t(`lock ${mode}: nothing fetched or written`, r.skipped === 'lock-unavailable' && !w.calls.length && !w.actions.length && !w.kv.puts.length);
}

// ── the lease used by manual writes is separate ──
{ const w = world(); await w.op('begin', { runId: 'A' });
  const m = await w.env.SV_LIMITER.get().fetch('https://sv-limiter/lock', { method: 'POST', body: JSON.stringify({ name: 'solar-write', owner: 'o', ttlMs: 30000 }) }).then(r => r.json());
  t('a running collector does not block the manual-write lease', m.ok === true); }

// ── HTTP answer for a refused Run Now ──
{ const w = world(); const ORIGIN = 'https://getoutreachnest.com';
  const PW = 'pw-' + crypto.randomBytes(9).toString('hex'), salt = crypto.randomBytes(16);
  Object.assign(w.env, { SESSION_SECRET: 'TEST_NOT_REAL_' + crypto.randomBytes(24).toString('hex'), ASSETS: { fetch: async () => new Response('a') },
    SOLAR_VERIFIERS: JSON.stringify([{ id: 'admin-01', name: 'Test Admin', role: 'solar_admin', status: 'active', accountVersion: 1, salt: salt.toString('hex'), iterations: 10000, hash: crypto.pbkdf2Sync(PW, salt, 10000, 32, 'sha256').toString('hex') }]) });
  const base = { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' };
  const req = (p, init) => W.default.fetch(new Request(ORIGIN + p, init), w.env, { waitUntil() {} });
  const cookie = ((await req('/api/verifier-login', { method: 'POST', headers: base, body: JSON.stringify({ id: 'admin-01', password: PW }) })).headers.get('Set-Cookie') || '').split(';')[0];
  await w.op('begin', { runId: 'cron' });
  globalThis.fetch = w.fetchFn;
  const r = await req('/api/solar-auto/run', { method: 'POST', headers: { ...base, Cookie: cookie, 'Idempotency-Key': crypto.randomUUID(), 'X-Request-Time': String(now) }, body: '{}' });
  const body = await r.json();
  t('Run Now over HTTP: 409 already_running, no source request', r.status === 409 && body.error === 'already_running' && !w.calls.length);
  t('the editor shows "Already running"', /already_running:'Already running/.test(fs.readFileSync(root + 'market.html', 'utf8'))); }
console.log = log; summary('solar run lock');
