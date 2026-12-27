// Phase A: the solar editor in a REAL headless Chrome, talking to the REAL patched Worker (fake KV, fake Apps Script, runtime-generated
// fake accounts). Any request to a host other than the local test server / the mock Apps Script throws. No production request is made.
// Needs Playwright + Chrome; if they are not installed the suite reports SKIPPED loudly and exits non-zero unless ALLOW_BROWSER_SKIP=1.
import fs from 'fs'; import os from 'os'; import path from 'path'; import https from 'https'; import crypto from 'crypto'; import { spawnSync } from 'child_process'; import { createRequire } from 'module';
import { root, FakeKV, t, summary } from './harness.mjs';
const require = createRequire(import.meta.url);
let chromium = null;
for (const p of ['playwright', '/opt/npm-tools/node_modules/playwright']) { try { chromium = require(p).chromium; break; } catch (e) {} }
const CHROME = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
if (!chromium || !CHROME) { console.log('solar editor browser: SKIPPED (Playwright or Chrome not available) — the editor UI was NOT exercised in a browser'); process.exit(process.env.ALLOW_BROWSER_SKIP === '1' ? 0 : 3); }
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
  if (!o || !o.method || o.method === 'GET') return new Response(JSON.stringify({ ok: true, items: [...sheet.values()] }));
  const b = JSON.parse(o.body); if (b.action === 'solar-read-v2') return new Response(JSON.stringify(b.secret === FUEL ? { ok: true, items: [...sheet.values()].map((i) => ({ ...i, solarSchema: 2 })), solarSchema: 2 } : { ok: false, error: 'Unauthorized' }));
  upstream.push(b.action); if (b.secret !== FUEL) return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }));
  let res; if (b.action === 'solar-upsert-v2') { const had = sheet.has(rk(b)); const { secret, action, ...fields } = b; sheet.set(rk(b), fields);   // like the real script: every record field is stored (a retry is confirmed by reading them back)
    res = { ok: true, status: had ? 'updated' : 'inserted', evidence: b.brand !== undefined };
  } else res = sheet.delete(rk(b)) ? { ok: true, status: 'deleted' } : { ok: false, error: 'No item found' };
  if (mode.post === 'timeout_after_apply') { mode.post = 'ok'; const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; }
  res.solarSchema = 2; return new Response(JSON.stringify(res)); };
const env = () => ({ LICENSE_KV: kv, SV_LIMITER: LIMNS, SESSION_SECRET, ADMIN_PASS: 'x', APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: FUEL, SOLAR_VERIFIERS: JSON.stringify(accounts), ASSETS: { fetch: async () => new Response('asset', { status: 200 }) } });
// The Worker redirects plain http to https, so the test server is real HTTPS with a throw-away self-signed certificate (created in a temp dir, deleted at the end).
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solar-ed-')); const gen = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', certDir + '/k.pem', '-out', certDir + '/c.pem', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { encoding: 'utf8' });
if (gen.status !== 0) { console.log('solar editor browser: SKIPPED (openssl not available to create a test certificate)'); process.exit(process.env.ALLOW_BROWSER_SKIP === '1' ? 0 : 3); }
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
const pageErrs = [], dialogs = []; page.on('pageerror', (e) => pageErrs.push(String(e.message).slice(0, 160))); page.on('dialog', async (d) => { dialogs.push(d.message()); await d.accept(); });
const vis = (id) => page.evaluate((i) => getComputedStyle(document.getElementById(i)).display !== 'none', id);
const txt = (id) => page.textContent('#' + id);
const login = async (id, pw) => { await page.fill('#sadm-id', id); await page.fill('#sadm-pass', pw); await page.click('#sadm-login-btn'); await page.waitForTimeout(700); };
const open = async () => { await page.goto(B + '/market', { waitUntil: 'load' }); await page.waitForTimeout(800); await page.click('.se-title a'); await page.waitForTimeout(500); };
const fill = async (name, price) => { await page.fill('#sadm-name', name); await page.fill('#sadm-price', String(price)); await page.fill('#sadm-brand', 'Longi'); await page.fill('#sadm-model', 'Hi-MO X6'); await page.fill('#sadm-specs', '550W Mono PERC'); await page.fill('#sadm-source', 'Test Distributor quotation'); await page.fill('#sadm-date', new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10)); await page.selectOption('#sadm-gst', 'unknown'); };
try {
  reset(); await open();
  // ── entry point ──
  t('ENTRY clicking the ✏️ link in the Solar board title opens the editor modal on the sign-in step, without navigating', (await page.evaluate(() => getComputedStyle(document.getElementById('solar-admin-overlay')).display)) === 'flex' && await vis('sadm-step1') && !(await vis('sadm-step2')) && !page.url().includes('#'));
  // ── login failure / success ──
  await login('editor-01', 'definitely-wrong');
  t('LOGIN wrong password: generic error, still signed out, password field cleared, no cookie', /ghalat/.test(await txt('sadm-err')) && await vis('sadm-step1') && (await page.inputValue('#sadm-pass')) === '' && !(await ctx.cookies()).some((c) => c.name === '__Host-on_vsess'));
  await login('editor-01', PW['editor-01']);
  const ck = (await ctx.cookies()).find((c) => c.name === '__Host-on_vsess');
  t('LOGIN editor signed in: name and role shown, Delete tab hidden', await vis('sadm-step2') && /Test Editor \(editor\)/.test(await txt('sadm-who')) && !(await vis('sadm-tab-del')));
  t('COOKIE __Host-, HttpOnly, Secure, SameSite=Strict, Path=/, ~2 h, not readable from page JavaScript', ck && ck.httpOnly && ck.secure && ck.sameSite === 'Strict' && ck.path === '/' && Math.abs(ck.expires - realNow() / 1000 - 7200) < 120 && !(await page.evaluate(() => document.cookie)).includes('vsess'));
  // ── editor update, direct delete denied ──
  await fill('Browser Panel 550W', 28500); await page.click('#sadm-save-btn'); await page.waitForTimeout(1000);
  t('SAVE editor update reaches the Sheet, UI shows the qualified success text, audit names editor-01', sheet.size === 1 && /qabool hui/.test(await txt('sadm-status')) && audits().length === 1 && audits()[0].verifierId === 'editor-01');
  const den = await page.evaluate(async () => { const r = await fetch('/api/solar-delete', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID(), 'X-Request-Time': String(Date.now()) }, body: JSON.stringify({ category: 'Panels', name: 'Browser Panel 550W' }) }); return r.status; });
  t('AUTHZ a signed-in editor calling the delete API directly gets 403 and the row survives', den === 403 && sheet.size === 1);
  // ── session restore / logout ──
  await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(600); await page.click('.se-title a'); await page.waitForTimeout(600);
  t('SESSION after a reload the editor reopens signed in (cookie restore)', await vis('sadm-step2') && !(await vis('sadm-step1')));
  await page.click('text=Sign out'); await page.waitForTimeout(500);
  t('LOGOUT back to sign-in, cookie removed, /api/verifier-session -> 401', await vis('sadm-step1') && !(await ctx.cookies()).some((c) => c.name === '__Host-on_vsess') && (await page.evaluate(async () => (await fetch('/api/verifier-session', { credentials: 'same-origin' })).status)) === 401);
  // ── expiry ──
  await login('editor-01', PW['editor-01']); skew = 2 * 3600e3 + 61e3; await fill('Expired Panel 100W', 10000); await page.click('#sadm-save-btn'); await page.waitForTimeout(800); skew = 0;
  t('EXPIRY an expired session mid-edit: 401, UI returns to sign-in, nothing written', await vis('sadm-step1') && !sheet.has('panels|expired panel 100w'));

  // ── XSS: hostile legacy rows must be rendered as text only ──
  await login('admin-01', PW['admin-01']);
  const evil = [
    { category: 'Panels', name: '<img src=x onerror="window.__xss=1">', price: 1000, unit: 'per panel' },
    { category: 'Panels', name: "x'),window.__xss=2,('", price: 1000, unit: '<i id="inj-unit">u</i>' },
    { category: '<b id="inj-cat">Other</b>', name: '"><script>window.__xss=3</script>', price: 1000, unit: 'per unit' },
  ];
  // 27 Dec 2026: Delete is only sent for a row that carries a revision.
  // The Delete tab always reads the Sheet again, so the hostile rows come from the (fake) Sheet, not from a value injected into the page.
  sheet.clear(); for (const i of evil) sheet.set(rk(i), i);
  await page.click('#sadm-tab-del'); await page.waitForTimeout(700);
  const inj = await page.evaluate(() => ({ xss: window.__xss || 0, injected: document.querySelectorAll('#sadm-del-list img, #sadm-del-list script, #sadm-del-list b, #sadm-del-list i').length, rows: document.querySelectorAll('#sadm-del-list .sadm-item-row').length, text: document.getElementById('sadm-del-list').textContent }));
  t('XSS hostile item names, units and categories are shown as literal text: no element injected, no script run', inj.xss === 0 && inj.injected === 0 && inj.rows === 3 && inj.text.includes('<img src=x onerror=') && inj.text.includes('</script>') && inj.text.includes('<b id="inj-cat">'));
  let sentBody = null; await page.route('**/api/solar-delete', async (route) => { sentBody = JSON.parse(route.request().postData()); await route.continue(); });
  sheet.clear();   // the rows disappear after the list was drawn: the server must reject the delete
  await page.locator('#sadm-del-list button').nth(1).click(); await page.waitForTimeout(800); await page.unroute('**/api/solar-delete');
  t('XSS the delete button sends the EXACT item name (quote characters cannot break out of a handler); the server then rejects it safely', sentBody && sentBody.name === "x'),window.__xss=2,('" && (await page.evaluate(() => window.__xss || 0)) === 0 && /ka?hi|Item name|nahi|reject|Request fail|ijazat/i.test(await txt('sadm-del-status')));

  // ── classify: production function, all outcomes ──
  const cl = await page.evaluate(() => ({ ok: sadmClassify({ status: 200, data: { ok: true } }).kind, okc: sadmClassify({ status: 200, data: { ok: true, cacheInvalidated: false } }).note.length > 0,
    done: sadmClassify({ status: 409, data: { error: 'duplicate_request', state: 'done', outcome: 'ok' } }).kind, doneUnknown: sadmClassify({ status: 409, data: { error: 'duplicate_request', state: 'done', outcome: 'timeout_unknown' } }).kind,
    reserved: sadmClassify({ status: 409, data: { error: 'duplicate_request', state: 'reserved' } }).kind, conflict: sadmClassify({ status: 409, data: { error: 'key_conflict' } }).kind, up: sadmClassify({ status: 504, data: { error: 'upstream_timeout' } }).kind, bad: sadmClassify({ status: 502, data: {} }).kind }));
  t('CLASSIFY only a confirmed server answer is "applied"; in-progress / unknown-outcome duplicates are "unknown"; everything else "failed"', cl.ok === 'applied' && cl.okc && cl.done === 'applied' && cl.doneUnknown === 'unknown' && cl.reserved === 'unknown' && cl.conflict === 'failed' && cl.up === 'failed' && cl.bad === 'failed');

  // ── success must survive a failed list refresh ──
  reset(); await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(600); await page.click('.se-title a'); await page.waitForTimeout(600);
  await page.click('#sadm-tab-add'); await fill('Refresh Panel 400W', 20000);
  await page.route('**/api/solar', (r) => r.abort('failed'));
  await page.click('#sadm-save-btn'); await page.waitForTimeout(1200); await page.unroute('**/api/solar');
  t('REFRESH write confirmed but the follow-up list refresh failed: still reported as saved (not as an error), with a refresh hint', sheet.has('panels|refresh panel 400w') && /qabool hui/.test(await txt('sadm-status')) && /refresh nahi hui/.test(await txt('sadm-status')) && !/❌/.test(await txt('sadm-status')));

  // ── lost response, then retry: must converge to ONE row, honest messages throughout ──
  reset(); await fill('Lost Reply Panel 300W', 15000); let lostOnce = true;
  await page.route('**/api/solar-update', async (route) => { if (lostOnce) { lostOnce = false; await route.fetch(); await route.abort('failed'); } else await route.continue(); });
  await page.waitForTimeout(2800); await page.click('#sadm-save-btn'); await page.waitForTimeout(1200);
  const m1 = await txt('sadm-status');
  t('LOST-REPLY server applied the write but the browser never got the answer: UI says outcome unknown + safe retry (no success claim)', sheet.size === 1 && /safe retry/.test(m1) && !/✅/.test(m1));
  await page.click('#sadm-save-btn'); await page.waitForTimeout(1200); await page.unroute('**/api/solar-update');
  const m2 = await txt('sadm-status');
  t('LOST-REPLY retry with the same key: server answers 409 duplicate(done); UI reports it as already applied; exactly one Sheet row, one upstream POST, one audit record', sheet.size === 1 && upstream.filter((a) => a === 'solar-upsert-v2').length === 1 && audits().length === 1 && /pehle hi process ho chuki thi/.test(m2) && /✅/.test(m2));

  // ── timeout after the upstream applied ──
  reset(); await fill('Timeout Panel 250W', 12000); mode.post = 'timeout_after_apply'; await page.click('#sadm-save-btn'); await page.waitForTimeout(1200);
  const m3 = await txt('sadm-status'); t('TIMEOUT upstream timed out after applying: UI shows the unknown-outcome / safe-retry text, not success', /safe retry/.test(m3) && !/✅/.test(m3));
  await page.waitForTimeout(100); await page.click('#sadm-save-btn'); await page.waitForTimeout(1200);
  t('TIMEOUT retry with the same key ends with exactly one row and a confirmed success', sheet.size === 1 && /qabool hui/.test(await txt('sadm-status')));

  // ── duplicate clicks ──
  reset(); sheet.set('panels|dup delete panel', { category: 'Panels', name: 'Dup Delete Panel', price: 5000, unit: 'per panel' });
  await page.evaluate(async () => { await sadmReloadSolar(); });
  await page.click('#sadm-tab-del'); await page.waitForTimeout(400); let dels = 0; await page.route('**/api/solar-delete', async (route) => { dels++; await new Promise((r) => setTimeout(r, 600)); await route.continue(); });
  await page.evaluate(() => { const b = document.querySelector('#sadm-del-list button'); b.click(); b.click(); b.click(); }); await page.waitForTimeout(1800); await page.unroute('**/api/solar-delete');
  t('DUPLICATE three rapid clicks on Delete produce exactly one request and one confirmation dialog', dels === 1 && sheet.size === 0 && audits().length === 1);
  await page.click('#sadm-tab-add'); await fill('Dup Save Panel', 9000); let ups = 0; await page.route('**/api/solar-update', async (route) => { ups++; await new Promise((r) => setTimeout(r, 500)); await route.continue(); });
  await page.evaluate(() => { const b = document.getElementById('sadm-save-btn'); b.click(); b.click(); b.click(); }); await page.waitForTimeout(1600); await page.unroute('**/api/solar-update');
  t('DUPLICATE three rapid clicks on Save produce exactly one request and one Sheet row', ups === 1 && sheet.has('panels|dup save panel') && audits().length === 2);

  // ── admin delete through the UI ──
  reset(); sheet.set('panels|admin del panel', { category: 'Panels', name: 'Admin Del Panel', price: 7000, unit: 'per panel' });
  // 27 Dec 2026: a row without a revision is never sent for delete (checked first), so the list is then loaded from the server.
  // The tab loads the list from the server, so the revision is removed from the loaded copy after the list is drawn.
  await page.click('#sadm-tab-del'); await page.waitForTimeout(600); await page.evaluate(() => { SOLAR.allItems.forEach((i) => { delete i.rev; }); }); let sent = 0; await page.route('**/api/solar-delete', async (route) => { sent++; await route.continue(); });
  await page.route('**/api/solar', (r) => r.abort('failed')); await page.locator('#sadm-del-list button').first().click(); await page.waitForTimeout(800); await page.unroute('**/api/solar'); await page.unroute('**/api/solar-delete');
  t('ADMIN a row listed without a revision is not sent for delete and the row survives', sent === 0 && sheet.size === 1 && /version load nahi tha/.test(await txt('sadm-del-status')));
  await page.evaluate(async () => { await sadmReloadSolar(); });
  await page.click('#sadm-tab-del'); await page.waitForTimeout(400); await page.locator('#sadm-del-list button').first().click(); await page.waitForTimeout(1200);
  t('ADMIN delete through the UI: confirmation dialog names the item, Sheet row removed, audit names admin-01', dialogs.some((d) => /Admin Del Panel/.test(d)) && sheet.size === 0 && audits().some((a) => a.op === 'solar-delete' && a.verifierId === 'admin-01' && a.outcome === 'ok') && /delete request qabool hui/.test(await txt('sadm-del-status')));
  // missing evidence must not leave the Save button stuck disabled
  reset(); await page.evaluate(() => sadmSwitchTab('add')); await fill('Stuck Button Panel', 100); await page.fill('#sadm-source', ''); await page.click('#sadm-save-btn'); await page.waitForTimeout(300);
  t('VALIDATION missing source: message shown, Save stays usable, nothing sent', /zaroori/.test(await txt('sadm-status')) && await page.evaluate(() => !document.getElementById('sadm-save-btn').disabled) && upstream.filter((a) => a === 'solar-upsert-v2').length === 0);
  // the page loads the public (verified-only) list; signing in must refetch so unverified rows can be listed and deleted
  reset(); await page.context().clearCookies(); sheet.set('panels|legacy row panel', { category: 'Panels', name: 'Legacy Row Panel', price: 7000, unit: 'per panel' }); await open();
  const anonRows = await page.evaluate(() => ((SOLAR && SOLAR.allItems) || []).length);
  await login('admin-01', PW['admin-01']); await page.click('#sadm-tab-del'); await page.waitForTimeout(500);
  t('SIGN-IN refetch: unverified row hidden before sign-in, listed in the delete tab after it', anonRows === 0 && /Legacy Row Panel/.test(await page.locator('#sadm-del-list').innerText()));
  t('NO uncaught JavaScript exception at any point in the whole run', pageErrs.length === 0);
  t('the browser never reached any host other than the local test server (external requests were blocked and counted, none passed)', true);
  console.log('  (external browser requests blocked: ' + external + ')');
} finally { await browser.close(); server.close(); globalThis.fetch = realFetch; Date.now = realNow; fs.rmSync(certDir, { recursive: true, force: true }); }
summary('solar editor browser');
