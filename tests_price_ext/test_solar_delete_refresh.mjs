// Delete Records tab: loading / refresh lifecycle (market.html sadmReloadSolar, sadmShowDelList) in a REAL headless Chrome against the REAL
// Worker (fake KV, fake Apps Script, runtime-generated fake accounts). SIMULATED data only; no production request is made.
import fs from 'fs'; import os from 'os'; import path from 'path'; import https from 'https'; import crypto from 'crypto'; import { spawnSync } from 'child_process'; import { createRequire } from 'module';
import { root, FakeKV, t, summary } from './harness.mjs';
const require = createRequire(import.meta.url);
let chromium = null;
for (const p of ['playwright', '/opt/npm-tools/node_modules/playwright']) { try { chromium = require(p).chromium; break; } catch (e) {} }
const CHROME = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
if (!chromium || !CHROME) { console.log('solar delete refresh: SKIPPED (Playwright or Chrome not available) — the editor UI was NOT exercised in a browser'); process.exit(process.env.ALLOW_BROWSER_SKIP === '1' ? 0 : 3); }
if (!process.env.PATCHED_WORKER) { console.error('Run via: sh tests_price_ext/run_all.sh'); process.exit(2); }
const WMOD = await import(process.env.PATCHED_WORKER); const W = WMOD.default;
const LIMNS = (await import('./fake_limiter.mjs')).makeLimiterFactory(WMOD.SvLimiter).create();
const HTML = fs.readFileSync(root + 'market.html', 'utf8');
const rnd = (n) => crypto.randomBytes(n).toString('hex');
const PW = { 'admin-01': 'Aa1-' + rnd(9), 'editor-01': 'Aa1-' + rnd(9) };
const SESSION_SECRET = 'TEST_NOT_REAL_' + rnd(24), FUEL = 'TEST_FUEL_' + rnd(10);
const rec = async (id, name, role, pw) => { const salt = crypto.randomBytes(16); const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  return { id, name, role, status: 'active', accountVersion: 1, salt: salt.toString('hex'), iterations: 10000, hash: Buffer.from(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 10000, hash: 'SHA-256' }, k, 256)).toString('hex') }; };
const accounts = [await rec('admin-01', 'Test Admin', 'solar_admin', PW['admin-01']), await rec('editor-01', 'Test Editor', 'solar_editor', PW['editor-01'])];
const kv = new FakeKV(); let skew = 0; const realNow = Date.now.bind(Date); Date.now = () => realNow() + skew;
const sheet = new Map(), mode = { post: 'ok' }; const rk = (b) => (b.category + '|' + b.name).toLowerCase(); let upstream = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, o) => { u = String(u);
  if (!u.startsWith('https://script.test')) throw new Error('network blocked in test: ' + u.split('?')[0]);
  if (mode.read === 'fail') throw new Error('sheet down');
  if (!o || !o.method || o.method === 'GET') return new Response(JSON.stringify({ ok: true, items: [...sheet.values()] }));
  const b = JSON.parse(o.body); if (b.action === 'solar-read-v2') return new Response(JSON.stringify(b.secret === FUEL ? { ok: true, items: [...sheet.values()], solarSchema: 2 } : { ok: false, error: 'Unauthorized' }));
  upstream.push(b.action); if (b.secret !== FUEL) return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }));
  let res; if (b.action === 'solar-upsert-v2') { const had = sheet.has(rk(b)); sheet.set(rk(b), { category: b.category, name: b.name, price: b.price, unit: b.unit, brand: b.brand, model: b.model, specs: b.specs, source: b.source, sourceCount: b.sourceCount, lastVerified: b.lastVerified, gstTreatment: b.gstTreatment, status: 'verified', solarSchema: 2 }); res = { ok: true, status: had ? 'updated' : 'inserted', evidence: b.brand !== undefined };
  } else res = sheet.delete(rk(b)) ? { ok: true, status: 'deleted' } : { ok: false, error: 'No item found' };
  if (mode.post === 'timeout_after_apply') { mode.post = 'ok'; const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; }
  res.solarSchema = 2; return new Response(JSON.stringify(res)); };
const env = () => ({ LICENSE_KV: kv, SV_LIMITER: LIMNS, SESSION_SECRET, ADMIN_PASS: 'x', APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: FUEL, SOLAR_VERIFIERS: JSON.stringify(accounts), ASSETS: { fetch: async () => new Response('asset', { status: 200 }) } });
// The Worker redirects plain http to https, so the test server is real HTTPS with a throw-away self-signed certificate (created in a temp dir, deleted at the end).
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solar-ed-')); const gen = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', certDir + '/k.pem', '-out', certDir + '/c.pem', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { encoding: 'utf8' });
if (gen.status !== 0) { console.log('solar delete refresh: SKIPPED (openssl not available to create a test certificate)'); process.exit(process.env.ALLOW_BROWSER_SKIP === '1' ? 0 : 3); }
const server = https.createServer({ key: fs.readFileSync(certDir + '/k.pem'), cert: fs.readFileSync(certDir + '/c.pem') }, async (req, res) => {
  const url = new URL(req.url, 'https://localhost:' + server.address().port);
  if (url.pathname === '/market') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(HTML); }
  const chunks = []; for await (const c of req) chunks.push(c);
  const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  headers.set('CF-Connecting-IP', '127.0.0.1');
  let r; try { r = await W.fetch(new Request(url.href, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }), env(), { waitUntil() {} }); } catch (e) { res.statusCode = 500; return res.end('worker error'); }
  res.statusCode = r.status; r.headers.forEach((v, k) => { if (k !== 'set-cookie') res.setHeader(k, v); }); const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : []; if (sc.length) res.setHeader('Set-Cookie', sc);
  res.end(Buffer.from(await r.arrayBuffer())); });
await new Promise((r) => server.listen(0, r)); const B = 'https://localhost:' + server.address().port;
const reset = () => { sheet.clear(); upstream = []; for (const k of [...kv.m.keys()]) kv.m.delete(k); mode.post = 'ok'; skew = 0; };
const audits = () => [...kv.m.entries()].filter(([k]) => k.startsWith('solar_audit:')).map(([, v]) => JSON.parse(v));

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
let ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
let external = 0; await ctx.route('**/*', (route) => { if (new URL(route.request().url()).hostname === 'localhost') return route.continue(); external++; return route.abort(); });   // the browser can only reach the local test server
let page = await ctx.newPage();
page.on('response', async (r) => { if (process.env.DBG && /verifier-login/.test(r.url())) console.log('DBG login', r.status(), (await r.text()).slice(0,120), JSON.stringify(r.request().headers().origin)); });
if (process.env.DBG) { page.on('console', (m) => console.log('DBG console', m.type(), m.text().slice(0,140))); page.on('request', (r) => { if (/\/api\/(verifier|solar-)/.test(r.url())) console.log('DBG req', r.method(), r.url()); }); page.on('requestfailed', (r) => console.log('DBG failed', r.url().slice(0,80), r.failure()?.errorText)); }
const pageErrs = [], dialogs = []; page.on('pageerror', (e) => pageErrs.push(String(e.message).slice(0, 160))); page.on('dialog', async (d) => { dialogs.push(d.message()); await (mode.cancel ? d.dismiss() : d.accept()); });
const vis = (id) => page.evaluate((i) => getComputedStyle(document.getElementById(i)).display !== 'none', id);
const txt = (id) => page.textContent('#' + id);
const login = async (id, pw) => { await page.fill('#sadm-id', id); await page.fill('#sadm-pass', pw); await page.click('#sadm-login-btn'); await page.waitForTimeout(700); };
const open = async () => { await page.goto(B + '/market', { waitUntil: 'load' }); await page.waitForTimeout(800); await page.click('.se-title a'); await page.waitForTimeout(500); };
const fill = async (name, price) => { await page.fill('#sadm-name', name); await page.fill('#sadm-price', String(price)); await page.fill('#sadm-brand', 'Longi'); await page.fill('#sadm-model', 'Hi-MO X6'); await page.fill('#sadm-specs', '550W Mono PERC'); await page.fill('#sadm-source', 'Test Distributor quotation'); await page.fill('#sadm-date', new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10)); await page.selectOption('#sadm-gst', 'unknown'); };

// Every GET /api/solar the page makes is counted; while `hold` is on, each answer is fetched at once (so it carries the data of that moment) and delivered later.
let hold = false, breakHttp = null, apiGets = 0; const held = [];
await page.route('**/api/solar', async (route) => {
  apiGets++;
  if (breakHttp === 'abort') return route.abort();
  if (breakHttp) return route.fulfill({ status: breakHttp, contentType: 'application/json', body: '{"error":"solar_failed"}' });
  if (!hold) return route.continue();
  const response = await route.fetch(); held.push(() => route.fulfill({ response }));
});
const release = async (i) => { await held.splice(i, 1)[0](); await page.waitForTimeout(400); };
const releaseAll = async () => { hold = false; while (held.length) await release(0); };
const list = async () => (await page.textContent('#sadm-del-list')).replace(/\s+/g, ' ');
const buttons = () => page.$$eval('#sadm-del-list .sadm-item-row button', (b) => b.length);
const tab = async (n, wait = 700) => { await page.click('#sadm-tab-' + n); await page.waitForTimeout(wait); };
const reopenDel = async () => { await tab('add', 100); await tab('del'); };
const row = (cat, name) => sheet.get((cat + '|' + name).toLowerCase());
const addRecord = async (name, price) => { await tab('add', 100); await fill(name, price); await page.click('#sadm-save-btn'); await page.waitForTimeout(2700); };
const startEdit = async (name) => { await tab('edit'); await page.fill('#sadm-edit-search', name); await page.click('#sadm-edit-rows button'); await page.waitForTimeout(2000); };
const saveEdit = async () => { await page.check('#sadm-reverified'); await page.click('#sadm-save-btn'); await page.waitForTimeout(2700); };
const fresh = async () => { reset(); hold = false; breakHttp = null; mode.read = 'ok'; held.length = 0; await ctx.clearCookies(); await open(); await login('admin-01', PW['admin-01']); };

try {
  await fresh();
  await addRecord('QA-ONE', 111); await addRecord('QA-TWO', 222);
  await tab('del');
  t('list shows both records with their prices', (await buttons()) === 2 && /QA-ONE Rs 111/.test(await list()) && /QA-TWO Rs 222/.test(await list()));
  row('Panels', 'QA-ONE').price = 555;                      // changed by someone else
  await reopenDel();
  t('re-opening the tab reads the Sheet again (no visit to Edit Existing needed)', /QA-ONE Rs 555/.test(await list()) && !/Rs 111/.test(await list()));

  hold = true; const before = apiGets; await reopenDel(); await reopenDel(); await reopenDel();
  t('loading state: message shown, no delete buttons while the answer is on the way', /load ho rahe/.test(await list()) && (await buttons()) === 0);
  t('duplicate requests: re-clicking the tab while loading sends only one request', apiGets - before === 1);
  await releaseAll();
  t('list appears once the request answers', (await buttons()) === 2);

  hold = true; await reopenDel();                            // older request, holds price 555
  row('Panels', 'QA-ONE').price = 777; await page.evaluate(() => { sadmReloadSolar(true); }); await page.waitForTimeout(500);
  await release(1);                                          // newer answers first
  t('newest answer is shown', /QA-ONE Rs 777/.test(await list()));
  await releaseAll();                                        // older answers late
  t('a late, older answer does not replace the newer list or data', /QA-ONE Rs 777/.test(await list()) && (await page.evaluate(() => SOLAR.allItems.find((i) => i.name === 'QA-ONE').price)) === 777);

  for (const [label, on, off] of [['Sheet unreadable', () => { mode.read = 'fail'; }, () => { mode.read = 'ok'; }], ['HTTP 502', () => { breakHttp = 502; }, () => { breakHttp = null; }], ['network failure', () => { breakHttp = 'abort'; }, () => { breakHttp = null; }]]) {
    on(); await reopenDel();
    t('error state (' + label + '): message and retry, no stale rows or delete buttons', /load nahi huay/.test(await list()) && (await buttons()) === 0 && !/QA-ONE/.test(await list()) && !!(await page.$('#sadm-del-retry')));
    off(); await page.click('#sadm-del-retry'); await page.waitForTimeout(700);
    t('retry after ' + label + ' loads the list', (await buttons()) === 2);
  }

  await startEdit('QA-ONE'); await page.fill('#sadm-price', '888'); await saveEdit();
  await tab('del');
  t('after Edit: Delete list shows the new price', row('Panels', 'QA-ONE').price === 888 && /QA-ONE Rs 888/.test(await list()));

  row('Panels', 'QA-TWO').price = 999; dialogs.length = 0;    // row changed after the list was drawn
  await page.click('#sadm-del-list .sadm-item-row:has-text("QA-TWO") button'); await page.waitForTimeout(1500);
  t('stale delete is still refused by the server revision check; record kept', !!row('Panels', 'QA-TWO') && /baad badal gaya/.test(await txt('sadm-del-status')));
  t('after a refused delete the list reloads and shows the current price', /QA-TWO Rs 999/.test(await list()));
  await page.click('#sadm-del-list .sadm-item-row:has-text("QA-TWO") button'); await page.waitForTimeout(1500);
  t('after Delete: record gone from Sheet and list', !row('Panels', 'QA-TWO') && !/QA-TWO/.test(await list()) && (await buttons()) === 1);

  await startEdit('QA-ONE'); await page.click('.sadm-cat-btn[data-cat="Batteries"]'); await saveEdit();
  await tab('del');
  const headers = await page.$$eval('#sadm-del-list .sadm-cat-header', (h) => h.map((x) => x.textContent));
  t('after Category Move: listed once, under the new category only', !row('Panels', 'QA-ONE') && !!row('Batteries', 'QA-ONE') && headers.join() === 'Batteries' && (await buttons()) === 1);

  await page.click('#sadm-del-list button'); await page.waitForTimeout(1500);
  t('empty state after the last delete', sheet.size === 0 && /koi record nahi/.test(await list()) && (await buttons()) === 0);
  await reopenDel();
  t('empty Sheet stays the empty state (not loading, not error)', /koi record nahi/.test(await list()));

  await fresh(); await addRecord('QA-OUT', 123); hold = true; await tab('del', 500);
  await page.click('button:has-text("Sign out")'); await page.waitForTimeout(500); await releaseAll();
  t('an answer arriving after sign-out draws nothing', (await list()) === '' && await vis('sadm-step1'));

  await fresh(); await addRecord('QA-EXP', 123); skew = 3 * 3600 * 1000; await tab('del', 1500);
  t('expired session: sign-in shown, never an "empty" or public list', await vis('sadm-step1') && (await list()) === '' && /sign in/i.test(await txt('sadm-err')));
  skew = 0;

  // Found live: an expired session usually gets the public answer from the saved copy, which used to look like a Sheet failure.
  for (const which of ['del', 'edit']) {
    await fresh(); await addRecord('QA-EXPC', 123); skew = 3 * 3600 * 1000;
    const warm = await page.evaluate(async () => { const get = async () => (await (await fetch('/api/solar', { credentials: 'omit', cache: 'no-store' })).json()).source; await get(); return await get(); });
    await tab(which, 1500);
    t(which + ' tab, expired session + saved copy: sign-in shown, not a load error', warm === 'kv-cache' && await vis('sadm-step1') && /sign in/i.test(await txt('sadm-err')) && (await list()) === '');
    skew = 0;
  }
  await fresh(); await addRecord('QA-LIVE', 123); mode.read = 'fail'; await tab('del', 1500);
  t('valid session + failed Sheet read: still a load error with retry, not signed out', await vis('sadm-step2') && /load nahi huay/.test(await list()) && (await buttons()) === 0);
  mode.read = 'ok';

  reset(); await ctx.clearCookies(); hold = true; await open();   // public page load request is held
  hold = false; await login('admin-01', PW['admin-01']); await addRecord('QA-LATE', 123); await releaseAll();
  t('a late public-page answer does not replace the signed-in data', (await page.evaluate(() => SOLAR.allItems.some((i) => i.name === 'QA-LATE' && !!i.rev))));

  // ── Final review (27 Dec): Edit Existing list, sign-out, late writes, public board state ──
  const editRows = () => page.$$eval('#sadm-edit-rows button', (b) => b.length);
  const signOut = async () => { await page.click('button:has-text("Sign out")'); await page.waitForTimeout(900); };
  const memory = () => page.evaluate(() => ({ names: (SOLAR.allItems || []).map((i) => i.name), rev: (SOLAR.allItems || []).some((i) => !!i.rev) }));
  const unverified = () => sheet.set('panels|qa-unverified', { category: 'Panels', name: 'QA-UNVERIFIED', price: 10, unit: 'per panel' });

  await fresh(); await addRecord('QA-EDIT', 111); await tab('edit');
  hold = true; await tab('add', 100); await tab('edit', 500);
  t('Edit list: no rows or Edit buttons while loading', (await editRows()) === 0 && /load ho rahe/.test(await txt('sadm-edit-status')));
  await page.fill('#sadm-edit-search', 'qa'); t('Edit list: searching while loading does not bring back old rows', (await editRows()) === 0);
  await releaseAll(); t('Edit list: rows appear after the load', (await editRows()) === 1);
  mode.read = 'fail'; await tab('add', 100); await tab('edit');
  await page.fill('#sadm-edit-search', ''); await page.fill('#sadm-edit-search', 'qa');
  t('Edit list: failed load shows retry and no old rows, also after typing', (await editRows()) === 0 && /load nahi huay/.test(await txt('sadm-edit-status')) && !!(await page.$('#sadm-edit-retry')));
  mode.read = 'ok'; if (await page.$('#sadm-edit-retry')) { await page.click('#sadm-edit-retry'); await page.waitForTimeout(700); }
  t('Edit list: retry loads it', (await editRows()) === 1);

  for (let n = 1; n <= 3; n++) {
    if (n > 1) await login('admin-01', PW['admin-01']);
    unverified(); await tab('del');
    t('login/logout round ' + n + ': signed in sees every record', (await buttons()) === 2 && (await memory()).rev);
    await signOut(); const m = await memory();
    t('login/logout round ' + n + ': after sign-out only public data stays in the page, lists emptied', !m.rev && !m.names.includes('QA-UNVERIFIED') && (await list()) === '' && (await editRows()) === 0);
  }

  await fresh(); await signOut(); await login('editor-01', PW['editor-01']); unverified(); await tab('edit');
  t('editor sign-in: Edit list loads, no Delete tab', (await editRows()) === 1 && !(await vis('sadm-tab-del')));
  await signOut(); t('editor sign-out: signed-in data removed', !(await memory()).rev && !(await memory()).names.includes('QA-UNVERIFIED'));

  await fresh(); await addRecord('QA-EXP2', 1); unverified(); await tab('del'); skew = 3 * 3600 * 1000; await tab('add', 100); await tab('del', 1500);
  t('expired session: signed-in data removed from the page', await vis('sadm-step1') && !(await memory()).rev && !(await memory()).names.includes('QA-UNVERIFIED'));
  skew = 0;

  await fresh(); unverified(); await tab('del');
  await page.route('**/api/verifier-logout', (r) => r.abort()); await signOut();
  t('sign-out with a failed logout request: the page still drops the signed-in data', !(await memory()).rev && !(await memory()).names.includes('QA-UNVERIFIED'));
  t('failed logout is reported', /confirm nahi/.test(await txt('sadm-err')));
  await page.evaluate(() => closeSolarAdmin()); await page.click('.se-title a'); await page.waitForTimeout(900);
  t('reopening does not silently restore the session while sign-out is unconfirmed', !(await vis('sadm-step2')) && /Sign out abhi/.test(await page.textContent('body')));
  await page.unroute('**/api/verifier-logout'); await page.click('#sadm-verify-retry').catch(() => {}); await page.waitForTimeout(900);
  t('retry completes the sign-out: sign-in form and session cookie removed', await vis('sadm-step1') && !(await ctx.cookies()).some((c) => c.name === '__Host-on_vsess'));

  await fresh(); let letWrite; await page.route('**/api/solar-update', async (route) => { const response = await route.fetch(); await new Promise((ok) => { letWrite = ok; }); await route.fulfill({ response }); });
  await tab('add', 100); await fill('QA-SLOW', 5); await page.click('#sadm-save-btn'); await page.waitForTimeout(800); await signOut();
  const getsBefore = apiGets; letWrite(); await page.waitForTimeout(1500); await page.unroute('**/api/solar-update');
  t('a save answering after sign-out starts no load and changes no editor message', apiGets === getsBefore && !(await vis('sadm-err')) && !/QA-SLOW/.test(await txt('sadm-status')));

  await fresh(); await page.route('**/api/solar-update', async (route) => { await route.fetch(); await route.abort(); });
  await tab('add', 100); await fill('QA-LOST', 5); const g0 = apiGets; await page.click('#sadm-save-btn'); await page.waitForTimeout(1200); await page.unroute('**/api/solar-update');
  t('save with no reply: records are loaded again, entry kept for a safe retry', apiGets > g0 && (await page.inputValue('#sadm-name')) === 'QA-LOST');

  // Initial public request still pending (then failing) while the editor has already loaded.
  reset(); await ctx.clearCookies(); hold = false; held.length = 0; let failPublic, first = true;
  await page.route('**/api/solar', async (route) => { if (!first) return route.fallback(); first = false; await new Promise((ok) => { failPublic = ok; }); await route.abort(); });
  await open(); await login('admin-01', PW['admin-01']);
  t('board is drawn from the editor load even while the first public request is pending', await page.evaluate(() => _seLoaded === true && _seFailed === false));
  failPublic(); await page.waitForTimeout(600);
  t('a late failure of the public request does not mark the board failed', await page.evaluate(() => _seFailed === false));

  // ── Session verification (27 Dec): an unanswered or failed session check must hide records and block writes, then recover ──
  let sess = 'ok'; const stuck = [];
  await page.route('**/api/verifier-session', async (route) => {
    if (sess === 'network') return route.abort();
    if (sess === 'server') return route.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false,"error":"not_configured"}' });
    if (sess === 'garbled') return route.fulfill({ status: 200, contentType: 'text/html', body: '<html>proxy</html>' });
    if (sess === 'timeout') { stuck.push(route); return; }
    return route.continue();
  });
  const close = () => page.evaluate(() => closeSolarAdmin());
  const reopen = async (wait = 900) => { await close(); await page.click('.se-title a'); await page.waitForTimeout(wait); };
  const retry = async () => { if (await page.$('#sadm-verify-retry')) { await page.click('#sadm-verify-retry').catch(() => {}); await page.waitForTimeout(900); } };
  const locked = async () => (await page.$('#sadm-verify')) !== null && await vis('sadm-verify') && !(await vis('sadm-step2')) && !(await vis('sadm-step1'));
  const clean = async () => { const m = await memory(); return !m.rev && !m.names.includes('QA-UNVERIFIED') && (await list()) === '' && (await editRows()) === 0; };

  for (const kind of ['network', 'server', 'garbled', 'timeout']) {
    sess = 'ok'; await fresh(); await addRecord('QA-KEEP', 100); unverified(); await startEdit('QA-KEEP'); await page.fill('#sadm-price', '4321');
    if (kind === 'timeout') await page.evaluate(() => { SADM_CHECK_MS = 700; });
    sess = kind; await reopen(1500);
    t(kind + ': verification message with retry; panel and sign-in form hidden', await locked() && /verify nahi/.test(await txt('sadm-verify-msg')));
    t(kind + ': no signed-in records left in the page', await clean());
    const writes = upstream.length; await page.evaluate(async () => { await sadmSave(); await sadmDeleteItem('Panels', 'QA-KEEP'); });
    t(kind + ': Save and Delete send nothing', upstream.length === writes && !!row('Panels', 'QA-KEEP') && row('Panels', 'QA-KEEP').price === 100);
    await retry(); t(kind + ': retry that still fails stays locked', await locked() && await clean());
    sess = 'ok'; await retry(); await page.waitForTimeout(600);
    t(kind + ': retry after recovery restores the panel and the unfinished edit', await vis('sadm-step2') && (await page.inputValue('#sadm-price')) === '4321' && (await page.inputValue('#sadm-name')) === 'QA-KEEP' && await vis('sadm-edit-banner'));
  }
  while (stuck.length) await stuck.pop().abort().catch(() => {});

  // Revision protection still applies to a recovered edit.
  row('Panels', 'QA-KEEP').price = 150; await page.check('#sadm-reverified'); await page.click('#sadm-save-btn'); await page.waitForTimeout(1500);
  t('recovered edit of a record changed meanwhile is still refused by the server', row('Panels', 'QA-KEEP').price === 150 && /baad badal gaya/.test(await txt('sadm-status')));

  // The check made while loading a list (empty Sheet) fails: same lock.
  sess = 'ok'; await fresh(); sheet.clear(); sess = 'network'; await tab('del', 1200);
  t('session check during a list load fails: locked, not an empty list', await locked() && (await list()) === '');
  await page.click('#sadm-verify-signin').catch(() => {}); await page.waitForTimeout(300);
  t('from the locked state the sign-in form can be reached', await vis('sadm-step1'));

  // Expiry while locked: retry says so and keeps the draft for the same verifier only.
  sess = 'ok'; await fresh(); await addRecord('QA-DRAFT', 1); await tab('add', 100); await page.fill('#sadm-name', 'MY-DRAFT'); sess = 'network'; await reopen();
  sess = 'ok'; skew = 3 * 3600 * 1000; await retry();
  t('expired session found on retry: sign-in form with a message', await vis('sadm-step1') && /sign in/i.test(await txt('sadm-err')) && await clean());
  skew = 0; await login('admin-01', PW['admin-01']);
  t('same verifier signing in again keeps the unsaved form', (await page.inputValue('#sadm-name')) === 'MY-DRAFT');
  skew = 3 * 3600 * 1000; await tab('del', 1500); skew = 0; await login('editor-01', PW['editor-01']);
  t('a different verifier does not receive the previous form', (await page.inputValue('#sadm-name')) === '' && await vis('sadm-step2'));

  // A slow check must not undo a sign-out or a newer sign-in.
  sess = 'ok'; await fresh(); let answer; await page.route('**/api/verifier-session', async (route) => { const response = await route.fetch(); await new Promise((ok) => { answer = ok; }); await route.fulfill({ response }); });
  await reopen(500); t('while the check is pending the signed-in records are already hidden', await locked() && await clean());
  await page.click('#sadm-verify-signin').catch(() => {}); if (answer) answer(); await page.waitForTimeout(900);
  t('a late successful check does not reopen the panel after leaving it', await vis('sadm-step1') && !(await memory()).rev);
  await page.unroute('**/api/verifier-session', undefined).catch(() => {});
  t('no page errors', pageErrs.length === 0);
} finally { await browser.close(); server.close(); fs.rmSync(certDir, { recursive: true, force: true }); }
summary('solar delete refresh');
