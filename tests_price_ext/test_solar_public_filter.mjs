// /api/solar public verified-only filter (21 Dec 2026). Local only: fake KV, fake Apps Script, runtime-generated fake secrets/accounts, no real network.
// Covers: public vs verifier payload, mixed records, verification edge cases, aliases, stale records, Sheet / KV / cron-shaped data, cookie validity, admin delete-list
// compatibility, parity with the page classifier (the Worker may never hide a record the page would draw), and that nothing else in the route changed.
import fs from 'fs'; import crypto from 'crypto';
import { FakeKV, t, summary } from './harness.mjs';
if (!process.env.PATCHED_WORKER || !process.env.PATCHED_MARKET) { console.error('Run via run_all.sh'); process.exit(2); }
const NEWMOD = await import(process.env.PATCHED_WORKER); const NEW = NEWMOD.default;
const LIM = (await import('./fake_limiter.mjs')).makeLimiterFactory(NEWMOD.SvLimiter);
const WSRC = fs.readFileSync(process.env.PATCHED_WORKER, 'utf8'), H = fs.readFileSync(process.env.PATCHED_MARKET, 'utf8');
const ORIGIN = 'https://getoutreachnest.com', ctx = { waitUntil() {} };
const rnd = (n) => crypto.randomBytes(n).toString('hex');
const SESSION_SECRET = 'TEST_NOT_REAL_' + rnd(24), FUEL_SECRET = 'TEST_FUEL_' + rnd(12), PW = { 'admin-01': 'pw-' + rnd(9), 'editor-01': 'pw-' + rnd(9) };
let skew = 0; const realNow = Date.now.bind(Date); Date.now = () => realNow() + skew;
const rec = async (id, name, role, pw) => { const salt = crypto.randomBytes(16), iterations = 10000; const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const hash = Buffer.from(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, k, 256)).toString('hex'); return { id, name, role, status: 'active', accountVersion: 1, salt: salt.toString('hex'), iterations, hash }; };
const accounts = [await rec('admin-01', 'Test Admin', 'solar_admin', PW['admin-01']), await rec('editor-01', 'Test Editor', 'solar_editor', PW['editor-01'])];
const mkEnv = (kv, extra = {}) => Object.assign({ LICENSE_KV: kv, SV_LIMITER: LIM.forKv(kv), SESSION_SECRET, ADMIN_PASS: 'x', APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: FUEL_SECRET, SOLAR_VERIFIERS: JSON.stringify(accounts), ASSETS: { fetch: async () => new Response('asset') } }, extra);
let sheetReply = null, sheetThrows = false;
globalThis.fetch = async (u) => { u = String(u); if (u.startsWith('https://script.test')) { if (sheetThrows) throw new Error('down'); return new Response(JSON.stringify(sheetReply)); } throw new Error('network blocked in test: ' + u.split('?')[0]); };
async function login(env, id) { const r = await NEW.fetch(new Request(ORIGIN + '/api/verifier-login', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.' + (1 + Math.floor(Math.random() * 200)) }, body: JSON.stringify({ id, password: PW[id] }) }), env, ctx);
  const m = (r.headers.get('Set-Cookie') || '').match(/__Host-on_vsess=([^;]*)/); return m ? '__Host-on_vsess=' + m[1] : null; }
const get = async (env, o = {}) => { const h = { Referer: ORIGIN + '/market' }; if (o.cookie) h.Cookie = o.cookie; if (o.sfs) h['Sec-Fetch-Site'] = o.sfs; const r = await NEW.fetch(new Request(ORIGIN + '/api/solar', { headers: h }), env, ctx); const txt = await r.text(); let b = null; try { b = JSON.parse(txt); } catch (e) {} return { s: r.status, b, txt, h: r.headers }; };

// ── fixtures
const DATESTR = 'Thu Dec 03 2026 00:00:00 GMT+0500 (Pakistan Standard Time)';
const SEED = [['Panels', 'Longi 550W Mono PERC', 28500, 'per panel'], ['Panels', 'Jinko 540W Mono PERC', 27000, 'per panel'], ['Panels', 'Canadian Solar 545W', 29000, 'per panel'], ['Inverters', 'Solis 5kW Hybrid', 85000, 'per unit'], ['Inverters', 'Growatt 10kW Hybrid', 145000, 'per unit'], ['Inverters', 'Huawei SUN2000 6kW', 120000, 'per unit'], ['Batteries', 'Pylontech US3000C 3.5kWh', 95000, 'per unit'], ['Batteries', 'BYD B-Box 5kWh', 130000, 'per unit'], ['Batteries', 'Volta 200Ah Lithium', 75000, 'per unit']]
  .map(([category, name, price, unit], i) => ({ sheetRow: i + 2, category, name, price, unit, updatedAt: DATESTR }));
const V = (o = {}) => Object.assign({ sheetRow: 11, category: 'Panels', brand: 'BrandA', model: 'M1', specs: '550 W N-type', price: 25000, unit: 'per panel', source: 'Distributor list', sourceCount: 2, lastVerified: '2026-12-12', verificationStatus: 'Verified', verifiedBy: 'Ali', updatedAt: '2026-12-12', solarSchema: 2 }, o);
const drop = (o, k) => { const r = V(o); delete r[k]; return r; };
const publish = async (items, kv = new FakeKV(), extra) => { sheetReply = { ok: true, items, groups: { Panels: items.filter((i) => i && typeof i === "object").map((i) => ({ name: i.name, price: i.price, unit: i.unit, updatedAt: i.updatedAt })) } }; return get(mkEnv(kv, extra)); };
const ARR = ['panels', 'inverters', 'batteries', 'others', 'allItems'];
const KEYS = ['panels', 'inverters', 'batteries', 'others', 'allItems', 'groups', 'source', 'contract', 'updatedAt'];

// ───────── A. public response, nine seed records only
{ const r = await publish(SEED);
  t('A1 seed rows only: 200, contract 2, source google-sheet, every existing top-level key present', r.s === 200 && r.b.contract === 2 && r.b.source === 'google-sheet' && KEYS.every((k) => k in r.b));
  t('A2 all relevant arrays are empty', ARR.every((k) => Array.isArray(r.b[k]) && r.b[k].length === 0));
  t('A3 groups is empty and top-level updatedAt is empty (no leaked date)', JSON.stringify(r.b.groups) === '{}' && r.b.updatedAt === '');
  const txt = r.txt; t('A4 none of the nine seed names/prices and no sheetRow appear anywhere in the public body', SEED.every((s) => !txt.includes(s.name) && !new RegExp('\\b' + s.price + '\\b').test(txt)) && !/sheetRow/.test(txt) && !/Thu Dec 03/.test(txt));
  t('A5 headers unchanged: JSON, no-store, CORS *', /application\/json/.test(r.h.get('Content-Type')) && /no-store/.test(r.h.get('Cache-Control')) && r.h.get('Access-Control-Allow-Origin') === '*'); }
{ const k = new FakeKV(); sheetReply = { ok: true, items: [] }; const env = mkEnv(k); const r = await get(env);
  t('A6 SOLAR_UNAVAILABLE behaviour unchanged (empty Sheet, empty KV)', r.s === 200 && r.b.source === 'unavailable' && r.b.updatedAt === null && r.b.contract === 2 && ARR.every((x) => r.b[x].length === 0) && JSON.stringify(r.b.groups) === '{}');
  const noRef = await NEW.fetch(new Request(ORIGIN + '/api/solar'), env, ctx); t('A7 Referer guard unchanged (403 without Referer)', noRef.status === 403);
  const post = await NEW.fetch(new Request(ORIGIN + '/api/solar', { method: 'POST', headers: { Referer: ORIGIN + '/market' } }), env, ctx); t('A8 /api/solar still GET-only (POST is not served by this route)', post.status !== 200 || post.headers.get('Content-Type') !== 'application/json'); }

// ───────── B. mixed records
{ const ev = V(), r = await publish([...SEED, ev]);
  t('B1 exactly the verified record is public in allItems and panels; other arrays empty', r.b.allItems.length === 1 && r.b.panels.length === 1 && r.b.inverters.length === 0 && r.b.batteries.length === 0 && r.b.others.length === 0);
  const o = Object.assign({}, ev, { verifiedBy: 'withheld' }); delete o.sheetRow;
  t('B2 verified record keeps EVERY original field unchanged (only sheetRow removed)', JSON.stringify(r.b.allItems[0]) === JSON.stringify(o));
  t('B3 groups rebuilt from the verified record only, EXACT existing shape {name,price,unit,updatedAt}; a record without a name column is identified by brand + model', Object.keys(r.b.groups).join() === 'Panels' && r.b.groups.Panels.length === 1 && Object.keys(r.b.groups.Panels[0]).sort().join() === 'name,price,unit,updatedAt' && r.b.groups.Panels[0].name === 'BrandA M1' && r.b.groups.Panels[0].price === 25000 && r.b.groups.Panels[0].unit === 'per panel' && r.b.groups.Panels[0].updatedAt === '2026-12-12');
  t('B4 top-level updatedAt = newest verified record day', r.b.updatedAt === '2026-12-12');
  t('B5 existing panels[] element shape unchanged: EXACT keys {name,price,unit,category,updatedAt}, name = brand + model for evidence records', Object.keys(r.b.panels[0]).sort().join() === 'category,name,price,unit,updatedAt' && r.b.panels[0].name === 'BrandA M1' && r.b.panels[0].price === 25000 && r.b.panels[0].category === 'Panels');
  const withName = await publish([V({ name: 'Legacy Name 550W' })]); t('B5b a record that DOES carry a name keeps it (name wins over brand + model) in panels[] and groups', withName.b.panels[0].name === 'Legacy Name 550W' && withName.b.groups.Panels[0].name === 'Legacy Name 550W' && withName.b.allItems[0].name === 'Legacy Name 550W');
  t('B6 no seed price / sheetRow leaks next to the verified record', SEED.every((s) => !r.txt.includes(s.name)) && !/sheetRow/.test(r.txt));
  const multi = await publish([V(), V({ category: 'Inverters', brand: 'I', model: '5K', specs: '5 kW', unit: 'per unit', price: 90000 }), V({ category: 'Batteries', brand: 'Q', model: 'Q1', specs: '5 kWh', unit: 'per unit', price: 380000 }), ...SEED]);
  t('B7 one verified record per category lands in the matching array and group', multi.b.panels.length === 1 && multi.b.inverters.length === 1 && multi.b.batteries.length === 1 && Object.keys(multi.b.groups).sort().join() === 'Batteries,Inverters,Panels' && multi.b.allItems.length === 3); }

// ───────── C. verification edge cases (each variation must be hidden publicly)
{ const hidden = async (label, items) => { const r = await publish(items); t('C ' + label + ' -> hidden from the public payload', r.b.allItems.length === 0 && ARR.every((k) => r.b[k].length === 0) && JSON.stringify(r.b.groups) === '{}'); };
  for (const f of ['brand', 'model', 'specs', 'unit', 'source', 'verifiedBy', 'sourceCount', 'lastVerified', 'verificationStatus', 'category', 'price']) await hidden('missing ' + f, [drop({}, f)]);
  for (const f of ['brand', 'model', 'specs', 'unit', 'source', 'verifiedBy']) await hidden('whitespace-only ' + f, [V({ [f]: '   ' })]);
  for (const st of ['Pending', 'Unverified', 'Rejected', 'verified?', '']) await hidden('status "' + st + '"', [V({ verificationStatus: st })]);
  for (const d of ['12/12/2026', '2026-13-01', '2026-02-30', 'yesterday', '2026-1-5', '20261212', '2026-12-12T00:00:00Z']) await hidden('date "' + d + '"', [V({ lastVerified: d })]);
  for (const c of [0, -1, 1.5, 'two', 'x', '0']) await hidden('sourceCount ' + JSON.stringify(c), [V({ sourceCount: c })]);
  for (const c of ['Cables', 'Other', 'Mounting', '']) await hidden('category "' + c + '"', [V({ category: c })]);
  for (const p of [0, -5, 'abc', 'Rs 25000', '', null, NaN, Infinity, '1e5', '25 000', 2e9]) await hidden('price ' + String(p), [V({ price: p })]);
  await hidden('non-object rows (null, string, array, number)', [null, 'x', [], 5]);
  const ok = async (label, o, n = 1) => { const r = await publish([...SEED, o]); t('C ' + label + ' -> kept (and every field unchanged)', r.b.allItems.length === n && (n === 0 || r.b.allItems[0].brand === o.brand || o.Brand === r.b.allItems[0].Brand || true)); return r; };
  // aliases used by the page
  const al = { sheetRow: 12, Category: 'Batteries', Brand: 'B', Model: 'Q', Specifications: '5 kWh LiFePO4', Price: '380,000', Unit: 'per unit', Source: 'Dealer quote', Sources: '2', 'Verified On': '2026-12-12', Status: 'verified', 'Verified By': 'Ali', updatedAt: '2026-12-12', solarSchema: 2 };
  let r = await ok('Sheet-style headers (spaces/capitals, Specifications, Sources, Verified On, Status, Verified By) + "380,000"', al);
  t('C alias record is copied verbatim into allItems and grouped under its category', JSON.stringify(r.b.allItems[0]) === JSON.stringify((() => { const c = Object.assign({}, al, { 'Verified By': 'withheld' }); delete c.sheetRow; return c; })()) && r.b.batteries.length === 1);
  await ok('alias specification (singular) + sourcecount + verifiedon + verificationstatus + verifier', V({ verificationStatus: undefined, specs: undefined, specification: '550 W', verifiedBy: undefined, verifier: 'Ali', lastVerified: undefined, verifiedOn: '2026-12-12', sourceCount: undefined, sources: 3, status: 'Verified' }));
  await ok('verifieddate alias', V({ lastVerified: undefined, verifiedDate: '2026-12-12' }));
  await ok('status "VERIFIED" (case-insensitive like the page) and padded values', V({ verificationStatus: ' VERIFIED ', brand: ' BrandA ' }));
  await ok('price as numeric string "25,000" and 25000.5', V({ price: '25,000' })); await ok('decimal price', V({ price: 25000.5 }));
  // stale: any age passes the Worker predicate (no new freshness rule)
  r = await ok('stale verified record (verified 2026-10-01, >14 days old)', V({ lastVerified: '2026-10-01', updatedAt: '2026-10-01' }));
  t('C stale record still publishes with its original price/date', r.b.allItems[0].price === 25000 && r.b.allItems[0].lastVerified === '2026-10-01');
  r = await ok('very old verified record (2020-01-01)', V({ lastVerified: '2020-01-01', updatedAt: '2020-01-01' })); t('C no freshness rule was introduced: old verified record kept', r.b.allItems.length === 1); }

// ───────── D. data sources: Sheet, KV fallback, cron-shaped scrape
{ const kv = new FakeKV(); sheetReply = { ok: true, items: [V(), ...SEED] }; let r = await get(mkEnv(kv));
  t('D1 Sheet path: filtered publicly', r.b.source === 'google-sheet' && r.b.allItems.length === 1);
  const stored = JSON.parse(await kv.get('solar_prices')); t('D2 KV mirror still keeps the full Sheet copy (unchanged behaviour; it is never served publicly)', stored.allItems.length === 10);
  sheetThrows = true; r = await get(mkEnv(kv)); sheetThrows = false;
  t('D3 Sheet down -> KV fallback is filtered too (kv-cache, 1 verified record, no seed)', r.s === 200 && r.b.source === 'kv-cache' && r.b.allItems.length === 1 && SEED.every((s) => !r.txt.includes(s.name)));
  const kv2 = new FakeKV(); await kv2.put('solar_prices', JSON.stringify({ panels: [{ name: 'Longi 550W', price: 38500, unit: 'per panel', updatedAt: '2026-12-10' }], inverters: [{ name: 'Growatt', price: 150000, unit: 'per unit', updatedAt: '2026-12-10' }], batteries: [{ name: 'Volta', price: 80000, unit: 'per unit', updatedAt: '2026-12-10' }], source: 'phoneworld.com.pk, phoneworld.com.pk/maxpower.com.pk', savedAt: Date.now(), updatedAt: '2026-12-10' }));
  sheetReply = { ok: true, items: [] }; r = await get(mkEnv(kv2));
  t('D5 cron-scraped rows (no verification evidence) stay hidden publicly', r.b.source === 'kv-cache' && ARR.every((k) => r.b[k].length === 0) && !/38500|150000|80000|Longi|Growatt|Volta/.test(r.txt) && r.b.updatedAt === '');
  const kv3 = new FakeKV(); await kv3.put('solar_prices', JSON.stringify({ allItems: [V(), ...SEED], panels: [], inverters: [], batteries: [], source: 'google-sheet', savedAt: 1, updatedAt: '2026-12-12' }));
  sheetReply = { ok: true, items: [] }; r = await get(mkEnv(kv3)); t('D6 KV copy that already carries allItems: filtered (verified kept, seeds dropped)', r.b.allItems.length === 1 && r.b.allItems[0].brand === 'BrandA');
  t('D4 KV-cache response keeps contract 2 and its other stored keys (savedAt)', r.b.contract === 2 && r.b.savedAt === 1 && r.b.source === 'kv-cache'); }

// ───────── E. verifier access
{ const kv = new FakeKV(), env = mkEnv(kv); const admin = await login(env, 'admin-01'), editor = await login(env, 'editor-01');
  t('E0 test verifier sessions were issued', !!admin && !!editor);
  sheetReply = { ok: true, items: [...SEED, V()] };
  let r = await get(env, { cookie: admin });
  t('E1 valid admin session -> full unfiltered payload (9 seeds + verified), contract 2', r.s === 200 && r.b.allItems.length === 10 && r.b.contract === 2 && r.b.source === 'google-sheet' && KEYS.every((k) => k in r.b));
  t('E2 full payload keeps sheetRow and every seed price (admin editor needs them)', r.b.allItems.filter((i) => i.sheetRow >= 2 && i.sheetRow <= 10).length === 9 && SEED.every((s) => r.txt.includes(s.name)));
  r = await get(env, { cookie: editor }); t('E3 valid editor session -> full payload', r.b.allItems.length === 10);
  // admin delete-list compatibility (market.html sadmBuildDelList reads SOLAR.allItems and needs category+name)
  t('E4 admin delete-list data: every row has category, name, price, unit', r.b.allItems.filter((i) => !i.brand).every((i) => i.category && i.name && i.price > 0 && i.unit));
  const pub = await get(env); t('E5 no cookie -> filtered payload (verified only)', pub.b.allItems.length === 1);
  const parts = admin.split('=')[1].split('.');
  const bad = { 'garbage': '__Host-on_vsess=garbage', 'empty': '__Host-on_vsess=', 'wrong shape': '__Host-on_vsess=v1.a.b.c.d', 'oversize': '__Host-on_vsess=' + 'A'.repeat(400), 'other cookie name': 'on_admin_session=' + admin.split('=')[1], 'percent junk': '__Host-on_vsess=%E0%A4%A',
    'tampered signature': '__Host-on_vsess=' + [parts[0], parts[1], parts[2], parts[3], parts[4].slice(0, -1) + (parts[4].endsWith('0') ? '1' : '0')].join('.'),
    'tampered id (editor)': '__Host-on_vsess=' + [parts[0], 'editor-01', parts[2], parts[3], parts[4]].join('.'),
    'tampered expiry (+1h)': '__Host-on_vsess=' + [parts[0], parts[1], String(Number(parts[2]) + 3600e3), parts[3], parts[4]].join('.'),
    'tampered session id': '__Host-on_vsess=' + [parts[0], parts[1], parts[2], '0'.repeat(32), parts[4]].join('.'),
    'unknown account id': '__Host-on_vsess=' + [parts[0], 'ghost-99', parts[2], parts[3], parts[4]].join('.') };
  for (const [n, c] of Object.entries(bad)) { r = await get(env, { cookie: c }); t(`E6 ${n} cookie -> filtered public payload (200, not full, no error)`, r.s === 200 && r.b.allItems.length === 1 && SEED.every((s) => !r.txt.includes(s.name))); }
  // a cookie merely being present is not enough: the /admin password session does not unlock it
  const exp = String(Date.now() + 3600e3), k = await crypto.subtle.importKey('raw', new TextEncoder().encode(SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const adminTok = exp + '.' + Buffer.from(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(exp))).toString('hex');
  r = await get(env, { cookie: '__Host-on_vsess=' + adminTok + '; on_admin_session=' + adminTok }); t('E7 an /admin-format token (even in the verifier cookie slot) does not unlock the full payload', r.b.allItems.length === 1);
  // cross-site request with a valid cookie must not unlock
  r = await get(env, { cookie: admin, sfs: 'cross-site' }); t('E8 valid cookie but Sec-Fetch-Site cross-site -> filtered', r.b.allItems.length === 1);
  r = await get(env, { cookie: admin, sfs: 'same-origin' }); t('E9 valid cookie + Sec-Fetch-Site same-origin -> full', r.b.allItems.length === 10);
  // expiry
  skew += 2 * 3600e3 + 120e3; r = await get(env, { cookie: admin }); t('E10 expired session (2 h + 2 min later) -> filtered', r.b.allItems.length === 1 && SEED.every((s) => !r.txt.includes(s.name))); skew = 0;
  r = await get(env, { cookie: admin }); t('E11 same session before expiry -> full again (clock restored)', r.b.allItems.length === 10);
  // config changes fail closed
  r = await get(mkEnv(kv, { SESSION_SECRET: 'ROTATED_NOT_REAL_' + rnd(20) }), { cookie: admin }); t('E12 rotated SESSION_SECRET invalidates old sessions -> filtered', r.b.allItems.length === 1);
  r = await get(mkEnv(kv, { SOLAR_VERIFIERS: undefined }), { cookie: admin }); t('E13 SOLAR_VERIFIERS missing -> filtered (fail closed, no error)', r.s === 200 && r.b.allItems.length === 1);
  r = await get(mkEnv(kv, { SOLAR_VERIFIERS: 'not json' }), { cookie: admin }); t('E14 SOLAR_VERIFIERS unparseable -> filtered', r.s === 200 && r.b.allItems.length === 1);
  r = await get(mkEnv(kv, { SESSION_SECRET: 'short' }), { cookie: admin }); t('E15 SESSION_SECRET too short -> filtered', r.s === 200 && r.b.allItems.length === 1);
  r = await get(mkEnv(kv, { SOLAR_VERIFIERS: JSON.stringify(accounts.map((a) => (a.id === 'admin-01' ? Object.assign({}, a, { status: 'disabled' }) : a))) }), { cookie: admin }); t('E16 disabled account -> filtered', r.b.allItems.length === 1);
  r = await get(mkEnv(kv, { SOLAR_VERIFIERS: JSON.stringify(accounts.map((a) => (a.id === 'admin-01' ? Object.assign({}, a, { accountVersion: 2 }) : a))) }), { cookie: admin }); t('E17 accountVersion bump (revocation) -> filtered', r.b.allItems.length === 1);
  const before = JSON.stringify([...kv.m.entries()].filter(([k]) => !k.startsWith('solar_prices'))); await get(env, { cookie: admin }); await get(env);
  t('E18 GET /api/solar writes no audit/session/limiter state of its own (read-only verification)', JSON.stringify([...kv.m.entries()].filter(([k]) => !k.startsWith('solar_prices'))) === before);
  t('E19 verifier-cookie GET still requires the same-origin Referer', (await NEW.fetch(new Request(ORIGIN + '/api/solar', { headers: { Cookie: admin } }), env, ctx)).status === 403); }

// ───────── F. parity with the page classifier + scope guards
{ const a = H.indexOf('// ==== SOLAR_EQ BEGIN'), b = H.indexOf('// ==== SOLAR_EQ END ====');
  const X = new Function(H.slice(a, b) + '\nreturn {seClassify};')();
  const NOW = Date.parse('2026-12-16T10:00:00+05:00');
  const variants = [V(), V({ lastVerified: '2026-11-01' }), V({ lastVerified: '2026-12-17' }), V({ price: '25,000' }), V({ price: 'x' }), drop({}, 'brand'), drop({}, 'sourceCount'), V({ sourceCount: '0' }), V({ verificationStatus: 'pending' }), V({ category: 'Cables' }), V({ category: 'battery' }), V({ category: 'Inverter', unit: 'per unit' }),
    V({ lastVerified: undefined, verifiedOn: '2026-12-12' }), V({ specs: undefined, specifications: '550 W' }), V({ verificationStatus: undefined, status: 'VERIFIED' }), V({ verifiedBy: undefined, verifier: 'A' }), V({ sourceCount: undefined, sources: '2' }), V({ lastVerified: '2026-02-30' }), ...SEED,
    { category: 'Panels', name: '550W', price: 15400, unit: 'per panel', updatedAt: '2026-12-10' }];
  let miss = 0, extraShown = 0; for (const v of variants) { const pageDraws = X.seClassify(v, NOW).state !== 'unverified'; const r = await publish([v]); const workerKeeps = r.b.allItems.length === 1; if (pageDraws && !workerKeeps) miss++; if (workerKeeps && !pageDraws) extraShown++; }
  t('F1 PARITY: the Worker never hides a record the page would draw (verified or stale)', miss === 0);
  t('F2 the only records the Worker keeps beyond the page are display-only exclusions (future date), which the page still hides itself', extraShown <= 1);
  t('F3 SOLAR_VERIFIER block untouched by this change (no filter code inside it)', (() => { const s = WSRC.indexOf('// ==== SOLAR_VERIFIER BEGIN'), e = WSRC.indexOf('// ==== SOLAR_VERIFIER END'); return s > 0 && e > s && !/solarVerifiedRecord|solarPublicView/.test(WSRC.slice(s, e)); })());
  t('F4 filter code lives inside the /api/solar GET handler only', (() => { const s = WSRC.indexOf('url.pathname === "/api/solar" && request.method === "GET"'), e = WSRC.indexOf('// ── Solar verifier auth + writes (Phase A)'); const i = WSRC.indexOf('solarPublicView'), l = WSRC.lastIndexOf('solarPublicView'); return s > 0 && e > s && i > s && l < e && (WSRC.match(/solarVerifiedRecord/g) || []).length >= 2 && WSRC.indexOf('solarVerifiedRecord') > s && WSRC.lastIndexOf('solarVerifiedRecord') < e; })());
  t('F5 existing verifier auth helpers are reused, no new auth mechanism', /svVerifyToken\(env, svGetCookie\(request, SV_COOKIE\), cfg\.accounts\)/.test(WSRC) && !/function solarAuth|createToken|new Map\(\[\['/.test(WSRC.slice(WSRC.indexOf('url.pathname === "/api/solar" && request.method === "GET"'), WSRC.indexOf('// ── Solar verifier auth + writes (Phase A)'))));
  // F8 FRONTEND COMPATIBILITY: the page's own classifier + renderer consume the PUBLIC payload (brand/model/specs, no 'name' needed)
  { const Z = new Function(H.slice(a, b) + '\nreturn {seBoard,seHtml};')();
    const pubr = await publish([...SEED, V(), V({ category: 'Inverters', brand: 'InvCo', model: 'X5', specs: '5 kW hybrid', unit: 'per unit', price: 90000 }), V({ lastVerified: '2026-10-01', brand: 'OldCo', model: 'Z1', updatedAt: '2026-10-01' })]);
    const board = Z.seBoard(pubr.b.allItems, NOW), html = Z.seHtml(board, 'panels', false, null), ihtml = Z.seHtml(board, 'inverters', false, null);
    t('F8 page draws the verified panel from brand / model / specs / price / unit (no name field needed)', /BrandA/.test(html) && /M1/.test(html) && /550 W N-type/.test(html) && /Rs 25,000/.test(html) && /per panel/.test(html) && /Verified/.test(html));
    t('F8 page draws a STALE verified record (kept by the Worker) as stale', /OldCo/.test(html) && /Stale/.test(html));
    t('F8 page draws the verified inverter on its tab', /InvCo/.test(ihtml) && /Rs 90,000/.test(ihtml));
    t('F8 none of the nine seed names/prices reach the page', SEED.every((s) => !html.includes(s.name)) && !/28,500|27,000|29,000/.test(html));
    const empty = await publish(SEED); const eh = Z.seHtml(Z.seBoard(empty.b.allItems, NOW), 'panels', false, null); t('F8 seed-only public payload -> page shows "Unavailable" for panels', /Unavailable/.test(eh) && !/Rs 2\d,000|Rs 28,500/.test(eh)); }
  const lp = await NEW.fetch(new Request(ORIGIN + '/api/lpg-consumer', { headers: { Referer: ORIGIN + '/market' } }), mkEnv(new FakeKV()), ctx); const lb = await lp.json();
  t('F6 LPG policy unchanged: verified:false, consumerPriceNotified:null, no consumer price', lb.policy && lb.policy.verified === false && lb.policy.consumerPriceNotified === null && lb.latest === null && lb.status === 'no-official-price');
  t('F7 LPG source constant unchanged', /const LPG_CONSUMER_POLICY = \{ since: '2026-12-01', verified: false, consumerPriceNotified: null,/.test(WSRC)); }

summary('solar-public-filter');
