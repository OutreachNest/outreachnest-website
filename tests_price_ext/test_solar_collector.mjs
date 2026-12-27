// Solar collection framework (SIMULATED: real Worker + repo Code.gs in a vm, fake Sheet/KV, synthetic HTML fixtures). No website is contacted.
import fs from 'node:fs'; import vm from 'node:vm'; import crypto from 'node:crypto'; import os from 'node:os'; import path from 'node:path';
import { t, summary, root, FakeKV } from './harness.mjs';
const tmp = path.join(os.tmpdir(), 'sm_collector_worker.mjs'); fs.copyFileSync(root + '_worker.js', tmp);
const W = await import(tmp);
const LIM = (await import('./fake_limiter.mjs')).makeLimiterFactory(W.SvLimiter);
const fx = n => fs.readFileSync(root + 'tests_price_ext/fixtures/solar/' + n, 'utf8');
const pkt = (off = 0, now = Date.now()) => new Date(now + 5 * 3600000 - off * 86400000).toISOString().slice(0, 10);

const sheets = {}; const fault = {};
class Sheet { constructor() { this.rows = []; } getLastRow() { return this.rows.length; } setFrozenRows() {}
  getRange(r, c, nr = 1, nc = 1) { const s = this; return { setNumberFormat() { return this; },
    setValues(v) { if (!fault.lost) v.forEach((row, i) => { s.rows[r - 1 + i] = row.slice(); }); return this; },
    getValues() { return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (s.rows[r - 1 + i] || [])[c - 1 + j] ?? '')); } }; } }
const props = {};
const gs = { console, Date, JSON, Math, String, Number, Object, Array, RegExp, Error, parseFloat, isNaN, isFinite,
  SpreadsheetApp: { openById: () => ({ getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = new Sheet()) }), flush() {} },
  ContentService: { MimeType: { JSON: 'j' }, createTextOutput: s => ({ setMimeType() { return this; }, getContent: () => s }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) }, PropertiesService: { getScriptProperties: () => ({ getProperty: k => k === 'SM_FENCE' ? props.SM_FENCE ?? null : 'fs', setProperty: (k, v) => { props[k] = v; } }) }, Logger: { log() {} }, Utilities: { formatDate: d => d.toISOString().slice(0, 10) } };
vm.createContext(gs); vm.runInContext(fs.readFileSync(root + 'Code.gs', 'utf8'), gs);

let web = {}, calls = [], inits = [];
globalThis.fetch = async (u, o) => { u = String(u);
  if (u.startsWith('https://script.test')) return new Response(vm.runInContext('doPost', gs)({ postData: { contents: o.body } }).getContent());
  calls.push(u); inits.push(o); const v = web[u];
  if (v === undefined) return new Response('', { status: 404 });
  return typeof v === 'number' ? new Response('', { status: v, headers: v === 301 ? { Location: 'https://elsewhere.test/' } : {} }) : new Response(v); };
const page = (n, date = pkt()) => fx(n).replace(/\{\{DATE\}\}/g, date);
const U = { p: 'https://shop.test/panels/', i: 'https://shop.test/inverters/', b: 'https://shop.test/batteries/', r: 'https://shop.test/robots.txt' };
const goodWeb = (date) => ({ [U.r]: fx('robots.txt'), [U.p]: page('shop_panels.html', date), [U.i]: page('shop_inverters.html', date), [U.b]: page('shop_batteries.html', date) });
const src = (name, adapter, category, url) => ({ name, type: 'html', adapter, host: 'shop.test', permission: 'test only', pages: [{ category, url }] });
const SOURCES = [src('Panel shop', 'woocommerce', 'panel', U.p), src('Inverter shop', 'jsonld', 'inverter', U.i), src('Battery shop', 'table', 'battery', U.b)];

const PW = 'pw-' + crypto.randomBytes(9).toString('hex'), salt = crypto.randomBytes(16);
const account = { id: 'admin-01', name: 'Test Admin', role: 'solar_admin', status: 'active', accountVersion: 1, salt: salt.toString('hex'), iterations: 10000, hash: crypto.pbkdf2Sync(PW, salt, 10000, 32, 'sha256').toString('hex') };
const kv = new FakeKV(), ORIGIN = 'https://getoutreachnest.com';
const env = { LICENSE_KV: kv, SV_LIMITER: LIM.forKv(kv), SESSION_SECRET: 'TEST_NOT_REAL_' + crypto.randomBytes(24).toString('hex'), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs', SOLAR_VERIFIERS: JSON.stringify([account]), SOLAR_MARKET_PUBLIC: 'yes', ASSETS: { fetch: async () => new Response('a') } };
env.SV_LIMITER._bind(env);
const req = async (p, init = {}) => { const r = await W.default.fetch(new Request(ORIGIN + p, init), env, { waitUntil() {} }); return { s: r.status, b: await r.json(), h: r.headers }; };
const base = { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' };
const cookie = ((await req('/api/verifier-login', { method: 'POST', headers: base, body: JSON.stringify({ id: 'admin-01', password: PW }) })).h.get('Set-Cookie') || '').split(';')[0];
const auto = a => req('/api/solar-auto/' + a, a === 'status' ? { headers: { Cookie: cookie } } : { method: 'POST', headers: { ...base, Cookie: cookie, 'Idempotency-Key': crypto.randomUUID(), 'X-Request-Time': String(Date.now()) }, body: '{}' });
const pub = async () => (await req('/api/solar-market', { headers: { Referer: ORIGIN + '/market' } })).b.items;
const table = () => { const s = sheets['Solar Market']; if (!s) return []; return s.rows.slice(1).map(r => Object.fromEntries(s.rows[0].map((h, i) => [h, r[i]]))); };
console.error = console.warn = () => {}; const log = console.log; const quiet = async f => { console.log = () => {}; try { return await f(); } finally { console.log = log; } };

// ── permission gate ──
web = goodWeb();
env.SOLAR_MARKET_FEEDS = JSON.stringify(SOURCES.map(({ permission, ...s }) => s));
await auto('run'); t('no recorded permission: not a single request', calls.length === 0);
env.SOLAR_MARKET_FEEDS = JSON.stringify([{ ...SOURCES[0], pages: [{ category: 'panel', url: 'https://other.test/p' }] }]);
t('page outside the permitted host is refused', (await auto('enable')).b.error === 'no_authorized_sources');
env.SOLAR_MARKET_FEEDS = JSON.stringify([{ name: 'R', type: 'html', adapter: 'roshanex', permission: 'test', pages: [{ category: 'panel', url: 'https://shop.test/p' }] }]);
t('a site profile is bound to its own host', (await auto('enable')).b.error === 'no_authorized_sources' && calls.length === 0);

// ── Run Now: three HTML adapters -> Sheet -> read-back -> public ──
env.SOLAR_MARKET_FEEDS = JSON.stringify(SOURCES);
t('admin enables', (await auto('enable')).b.status.enabled === true);
let r = await quiet(() => auto('run')), rows = table(), st = r.b.status;
const find = m => rows.find(x => x.Model.includes(m));
t('Run Now collects all three categories', r.b.run.ok === true && ['panel', 'inverter', 'battery'].every(c => st.categories[c] === 2));
t('six rows in the Sheet', rows.length === 6);
const a = find('Alpha 585W');
t('panel: per-panel price, wattage, brand, GST, product URL, dates', a.Price === 25800 && a.Unit === 'PKR/panel' && a.Spec === '585W' && a.GST === 'inclusive' && a.ProductURL === 'https://shop.test/product/item-1/' && a.Published === pkt() && !!a.FetchedAt && a.Source === 'Panel shop');
t('panel: sale price used, not the crossed-out one; out of stock noted', find('Beta').Price === 30240 && find('Beta').Available === 'no');
t('panel: system, implausible and unpriced cards rejected', !find('System') && !find('Gamma') && !find('Delta'));
t('rejections are reported with reasons', /duplicate 1/.test(st.sources[0].result) && /not-a-panel 1/.test(st.sources[0].result) && /implausible-for-wattage 1/.test(st.sources[0].result));
const inv = find('Hybrid Inverter 6kW');
t('inverter adapter: rating, brand, URL, GST from structured data', inv.Spec === '6kW' && inv.Brand === 'Testbrand' && inv.Price === 185000 && inv.ProductURL === 'https://shop.test/product/inv-6/' && find('On Grid').GST === 'exclusive' && a.City === '' && inv.GST === '');
t('inverter adapter: non-PKR and unrated items rejected', !find('Dollar') && !find('Mystery') && /no-rating 1/.test(st.sources[1].result));
const bat = find('Cell LFP');
t('battery adapter: capacity and price range', bat.Spec === '51.2V 100Ah' && bat.Price === 205000 && bat.PriceMax === '230000' && find('Tubular').Spec === '200Ah');
t('battery adapter: bundle and call-for-price rejected, generic table ignored', !find('Combo') && !find('Big LFP') && !rows.some(x => x.Model === '5kW'));
let items = await pub(); const pb = items.find(i => i.model.includes('Cell LFP'));
t('public route serves the read-back data with range and product link', items.length === 6 && pb.min === 205000 && pb.max === 230000 && items.find(i => i.model.includes('Alpha 585W')).sources[0].url === 'https://shop.test/product/item-1/');
const H = fs.readFileSync(root + 'market.html', 'utf8'), seg = H.slice(H.indexOf('<!-- SOLAR_MARKET BEGIN -->'), H.indexOf('<!-- SOLAR_MARKET END -->'));
const el = { innerHTML: '' };
new Function('document', 'fetch', seg.slice(seg.indexOf('<script>') + 8, seg.indexOf('</script>')))({ getElementById: () => el }, async () => ({ ok: true, json: async () => ({ ok: true, items }) }));
await new Promise(z => setTimeout(z, 20));
t('board renders categories, unit, GST and source', ['Panels', 'Inverters', 'Batteries', 'per panel', 'GST included', 'GST not stated', 'Panel shop'].every(x => el.innerHTML.includes(x)));
t('every request identifies itself and never follows redirects', inits.every(o => /OutreachNest/.test(o.headers['User-Agent']) && o.redirect === 'manual'));
t('robots.txt read once per source', calls.filter(c => c === U.r).length === 3);

// ── duplicates, changes, errors, stale ──
await quiet(() => auto('run')); t('second run adds no duplicate row', table().length === 6);
let now = Date.now(); const RealNow = Date.now; Date.now = () => now;
const cron = async () => { const p = []; await quiet(async () => { await W.default.scheduled({ cron: '30 * * * *' }, env, { waitUntil: x => p.push(x) }); await Promise.allSettled(p); }); };
const status = () => env.SV_LIMITER._store.get('smrun:status');   // run status lives in the Durable Object
now += 86400e3; web = goodWeb(pkt(0, now)); web[U.p] = web[U.p].replace('30,240', '31,000'); calls = [];
await cron(); t('daily cron collects without any click', calls.includes(U.p) && table().length === 12);
t('price change detected and listed', status().changes.length === 1 && status().changes[0].was === 30240 && status().changes[0].now === 31000 && (await pub()).find(i => i.model.includes('Beta')).min === 31000);
calls = []; now += 3600e3; await cron(); t('same day: cron does not fetch again', !calls.some(c => c.startsWith('https://shop.test')));
now += 86400e3; web = goodWeb(pkt(0, now)); web[U.p] = web[U.p].replace('30,240', '60,000'); await cron();
t('implausible jump held back', status().held.some(h => h.reason === 'jump') && (await pub()).find(i => i.model.includes('Beta')).min === 31000);
now += 86400e3; web = goodWeb(pkt(0, now)); web[U.i] = 500; await cron();
t('one source down: others collected, error reported', /HTTP 500/.test(status().sources['Inverter shop']) && status().retry.join() === 'Inverter shop' && !status().error);
now += 7 * 3600e3; web = goodWeb(pkt(0, now)); calls = []; const sameDay = pkt(0, now) === pkt(0, status().lastAttempt); await cron();
t('failed source retried later the same day, others left alone', !sameDay || (calls.filter(c => c.startsWith('https://shop.test')).join() === [U.r, U.i].join() && status().retry.length === 0));
now += 86400e3; web = goodWeb(pkt(0, now)); web[U.i] = 500; await cron(); calls = [];
for (let h = 0; h < 4; h++) { now += 6 * 3600e3; if (pkt(0, now) !== pkt(0, status().lastAttempt)) break; await cron(); }
t('a source that keeps failing is retried at most twice a day, alone', calls.filter(c => c === U.i).length <= 2 && !calls.includes(U.p));
for (const [name, mutate, want] of [
  ['redirect', w => { w[U.p] = 301; }, /HTTP 301/],
  ['robots disallow', w => { w[U.r] = 'User-agent: *\nDisallow: /panels/\n'; }, /blocked by robots/],
  ['robots unavailable', w => { w[U.r] = 503; }, /robots.txt unavailable/],
  ['layout changed', w => { w[U.p] = '<p>updated ' + pkt(0, now) + '</p><div>new design</div>'; }, /layout not recognised/],
  ['page without its own date', w => { w[U.p] = w[U.p].replace(/Prices updated [\d-]+/, ''); }, /missing publication date/],
  ['stale page', w => { w[U.p] = page('shop_panels.html', pkt(20, now)); }, /stale source/],
  ['oversized page', w => { w[U.p] = 'x'.repeat(1500001); }, /page too large/]]) {
  now += 86400e3; web = goodWeb(pkt(0, now)); mutate(web); const n = table().filter(x => x.Source === 'Panel shop').length; calls = []; await cron();
  t(name + ': reported, nothing added from that page', want.test(status().sources['Panel shop']) && table().filter(x => x.Source === 'Panel shop').length === n);
  if (/robots/.test(name)) t(name + ': page not requested', !calls.includes(U.p));
}
now += 86400e3; web = goodWeb(pkt(0, now)); fault.lost = true; const snap = kv.m.get('solar_market'); await cron(); fault.lost = false;
t('Sheet write lost: read-back fails, nothing new published', status().error === 'read-back did not confirm every row' && kv.m.get('solar_market') === snap);
env.SOLAR_MARKET_PUBLIC = 'no'; t('public display stays off unless switched on', (await pub()).length === 0); Date.now = RealNow;

// ── JSON/API sources keep working and accept the new fields ──
env.SOLAR_MARKET_FEEDS = JSON.stringify([{ name: 'API', url: 'https://api.test/p?key=SECRET', permission: 'test' }]);
web = { 'https://api.test/p?key=SECRET': JSON.stringify({ published: pkt(), items: [{ category: 'battery', model: 'API Cell', brand: 'Testbrand', spec: '5kWh', unit: 'PKR/unit', price: 200000, priceMax: 210000, gst: 'exclusive', productUrl: 'https://api.test/cell?token=x' }] }) };
r = await quiet(() => auto('run')); const api = table().find(x => x.Model === 'API Cell');
t('JSON source collected with brand, range, GST and URL (query stripped)', !!api && api.PriceMax === '210000' && api.GST === 'exclusive' && api.ProductURL === 'https://api.test/cell' && !JSON.stringify(r.b).includes('SECRET'));
t('JSON source request never follows redirects', inits.at(-1).redirect === 'manual');
const before = table().length;
web = { 'https://api.test/p?key=SECRET': 301 }; calls = []; r = await quiet(() => auto('run'));
t('redirecting JSON source: one request, reported, nothing added', calls.length === 1 && /HTTP 301/.test(r.b.status.sources[0].result) && table().length === before);
t('manual Solar Prices tab never created or touched', !sheets['Solar Prices']);

// ── robots.txt wildcard rules: same answers as a reference RegExp, and no stall ──
const src0 = fs.readFileSync(root + '_worker.js', 'utf8');
const RM = new Function(src0.slice(src0.indexOf('function smRuleMatches'), src0.indexOf('// robots.txt: longest')) + 'return smRuleMatches;')();
const ref = (rule, path) => new RegExp('^' + rule.replace(/\$$/, '\u0000').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace('\u0000', '$')).test(path);
let diff = 0; const pick = (a, n) => Array.from({ length: n }, () => a[crypto.randomInt(a.length)]).join('');
for (let i = 0; i < 20000; i++) { const rule = '/' + pick(['a', 'b', '/', '*'], crypto.randomInt(6)) + (i % 3 ? '' : '$'), path = '/' + pick(['a', 'b', '/'], crypto.randomInt(8)); if (ref(rule, path) !== RM(rule, path)) diff++; }
t('robots wildcard matching agrees with the reference on 20,000 cases', diff === 0);
const t0 = Date.now(); RM('/' + '*a'.repeat(200) + 'b', '/' + 'a'.repeat(2000));
t('a rule with 200 wildcards answers at once', Date.now() - t0 < 200);

// ── Run Now is refused without the right session ──
env.SOLAR_MARKET_FEEDS = JSON.stringify(SOURCES); web = goodWeb(); calls = [];
const post = h => req('/api/solar-auto/run', { method: 'POST', headers: { ...base, 'Idempotency-Key': crypto.randomUUID(), 'X-Request-Time': String(Date.now()), ...h }, body: '{}' });
t('Run Now: signed-out request refused', (await post({})).s === 401);
t('Run Now: cross-origin request refused', (await post({ Cookie: cookie, Origin: 'https://evil.test' })).s === 403);
env.SOLAR_VERIFIERS = JSON.stringify([{ ...account, role: 'solar_editor' }]);
t('Run Now: editor role refused', (await post({ Cookie: cookie })).s === 403);
env.SOLAR_VERIFIERS = JSON.stringify([account]);
await auto('disable');
t('Run Now: refused while automation is disabled', (await auto('run')).b.error === 'automation_disabled');
t('none of the refused calls contacted a source', calls.length === 0);
summary('solar collector');
