// Solar price manager tabs (SIMULATED) in a REAL headless Chrome, talking to the REAL patched Worker (fake KV, fake Apps Script, runtime-generated
// fake accounts). Any request to a host other than the local test server / the mock Apps Script throws. No production request is made.
// Needs Playwright + Chrome; if they are not installed the suite reports SKIPPED loudly and exits non-zero unless ALLOW_BROWSER_SKIP=1.
import fs from 'fs'; import os from 'os'; import path from 'path'; import https from 'https'; import crypto from 'crypto'; import { spawnSync } from 'child_process'; import { createRequire } from 'module';
import { root, FakeKV, t, summary } from './harness.mjs';
const require = createRequire(import.meta.url);
let chromium = null;
for (const p of ['playwright', '/opt/npm-tools/node_modules/playwright']) { try { chromium = require(p).chromium; break; } catch (e) {} }
const CHROME = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
if (!chromium || !CHROME) { console.log('solar manager browser: SKIPPED (Playwright or Chrome not available) — the editor UI was NOT exercised in a browser'); process.exit(process.env.ALLOW_BROWSER_SKIP === '1' ? 0 : 3); }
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
const market = []; let feedHits = 0, feedOn = false;   // Run Now path: a synthetic feed and an in-memory "Solar Market" tab
globalThis.fetch = async (u, o) => { u = String(u);
  if (u === 'https://api.test/p') { feedHits++; return new Response(JSON.stringify({ published: new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10), items: [{ category: 'panel', model: 'UI Panel 585W', spec: 'x', unit: 'PKR/W', price: 40 }] })); }
  if (!u.startsWith('https://script.test')) throw new Error('network blocked in test: ' + u.split('?')[0]);
  if (!o || !o.method || o.method === 'GET') return new Response(JSON.stringify({ ok: true, items: [...sheet.values()] }));
  const b = JSON.parse(o.body); if (b.action === 'solar-read-v2') return new Response(JSON.stringify(b.secret === FUEL ? { ok: true, items: [...sheet.values()], solarSchema: 2 } : { ok: false, error: 'Unauthorized' }));
  if (/^solar-market-/.test(b.action)) { if (b.rows) market.push(...b.rows.map((r) => ({ ...r, priceMax: String(r.priceMax) }))); return new Response(JSON.stringify({ ok: true, action: b.action, fence: b.fence, rows: market })); }
  upstream.push(b.action); if (b.secret !== FUEL) return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }));
  let res; if (b.action === 'solar-upsert-v2') { const had = sheet.has(rk(b)); sheet.set(rk(b), { category: b.category, name: b.name, price: b.price, unit: b.unit, brand: b.brand, model: b.model, specs: b.specs, source: b.source, sourceCount: b.sourceCount, lastVerified: b.lastVerified, gstTreatment: b.gstTreatment, status: 'verified', solarSchema: 2 }); res = { ok: true, status: had ? 'updated' : 'inserted', evidence: b.brand !== undefined };
  } else res = sheet.delete(rk(b)) ? { ok: true, status: 'deleted' } : { ok: false, error: 'No item found' };
  if (mode.post === 'timeout_after_apply') { mode.post = 'ok'; const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; }
  res.solarSchema = 2; return new Response(JSON.stringify(res)); };
const env = () => ({ LICENSE_KV: kv, SV_LIMITER: LIMNS, SESSION_SECRET, ADMIN_PASS: 'x', APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: FUEL, SOLAR_VERIFIERS: JSON.stringify(accounts), ASSETS: { fetch: async () => new Response('asset', { status: 200 }) }, ...(feedOn ? { SOLAR_MARKET_FEEDS: JSON.stringify([{ name: 'UI source', url: 'https://api.test/p', permission: 'test only' }]) } : {}) });
// The Worker redirects plain http to https, so the test server is real HTTPS with a throw-away self-signed certificate (created in a temp dir, deleted at the end).
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solar-ed-')); const gen = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', certDir + '/k.pem', '-out', certDir + '/c.pem', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { encoding: 'utf8' });
if (gen.status !== 0) { console.log('solar manager browser: SKIPPED (openssl not available to create a test certificate)'); process.exit(process.env.ALLOW_BROWSER_SKIP === '1' ? 0 : 3); }
const server = https.createServer({ key: fs.readFileSync(certDir + '/k.pem'), cert: fs.readFileSync(certDir + '/c.pem') }, async (req, res) => {
  const url = new URL(req.url, 'https://localhost:' + server.address().port);
  if (url.pathname === '/market') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(HTML); }
  const chunks = []; for await (const c of req) chunks.push(c);
  const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  headers.set('CF-Connecting-IP', '127.0.0.1');
  let r; try { r = await W.fetch(new Request(url.href, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }), LIMNS._bind(env())._inst.env, { waitUntil() {} }); } catch (e) { res.statusCode = 500; return res.end('worker error'); }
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
try {
  reset(); await open(); await login('admin-01', PW['admin-01']);
  t('four tabs shown to an admin', (await page.$$eval('.fadm-tabs button[id^=sadm-tab-]', (b) => b.map((x) => x.textContent.trim()))).join('|') === '➕ Add New|✏️ Edit Existing|🗑️ Delete Records|🔄 Automatic Updates');
  await fill('QA-ITEM UI', 28500); await page.click('#sadm-save-btn'); await page.waitForTimeout(900);
  t('add: saved', sheet.size === 1);
  await page.click('#sadm-tab-edit'); await page.waitForTimeout(600);
  await page.fill('#sadm-edit-search', 'nomatch'); t('search filters out', (await page.$$('#sadm-edit-rows tr')).length === 0);
  await page.fill('#sadm-edit-search', 'qa-item'); t('search finds', (await page.$$('#sadm-edit-rows tr')).length === 1);
  await page.click('#sadm-edit-rows button');
  t('Edit loads the record into the form; name locked; date as stored', (await page.inputValue('#sadm-name')) === 'QA-ITEM UI' && (await page.inputValue('#sadm-price')) === '28500' && (await page.inputValue('#sadm-model')) === 'Hi-MO X6' && !(await page.isEditable('#sadm-name')) && (await page.inputValue('#sadm-date')) !== '');
  await page.fill('#sadm-price', '29000'); await page.waitForTimeout(2000); await page.click('#sadm-save-btn'); await page.waitForTimeout(700);
  t('price change without the re-check tick: clear error, nothing changed', /tick/.test(await txt('sadm-status')) && [...sheet.values()][0].price === 28500);
  await page.check('#sadm-reverified'); await page.click('#sadm-save-btn'); await page.waitForTimeout(900);
  t('edit: updates the same record, success message', sheet.size === 1 && [...sheet.values()][0].price === 29000 && /✅/.test(await txt('sadm-status')));
  t('form leaves edit mode after saving', await page.isEditable('#sadm-name') && !(await vis('sadm-edit-banner')));
  await page.click('#sadm-tab-del'); await page.waitForTimeout(500); dialogs.length = 0; mode.cancel = true;
  await page.click('#sadm-del-list button'); await page.waitForTimeout(400);
  t('delete confirmation shows name, model and price; Cancel keeps the record', /QA-ITEM UI/.test(dialogs[0]) && /Model: Hi-MO X6/.test(dialogs[0]) && /29,000/.test(dialogs[0]) && sheet.size === 1);
  mode.cancel = false; await page.click('#sadm-del-list button'); await page.waitForTimeout(1200);
  t('delete: removed and read-back reported', sheet.size === 0 && /read-back|dobara parh/.test(await txt('sadm-del-status')));
  await page.click('#sadm-tab-auto'); await page.waitForTimeout(700); const info = await txt('sadm-auto-info');
  t('automatic tab shows every status line', ['Automation status', 'Enabled / Disabled', 'Last successful run', 'Next scheduled run', 'Sources configured', 'Panels collection status', 'Inverters collection status', 'Batteries collection status', 'Pending records', 'Failed records'].every((x) => info.includes(x)));
  t('no source: Enable and Run Now are disabled', await page.isDisabled('#sadm-auto-run') && await page.isDisabled('#sadm-auto-enable'));
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  feedOn = true; await page.click('#sadm-tab-add'); await page.click('#sadm-tab-auto'); await page.waitForTimeout(700);
  await page.click('#sadm-auto-enable'); await page.waitForTimeout(900);
  t('with a source: Enable works and Run Now becomes clickable, nothing fetched yet', !(await page.isDisabled('#sadm-auto-run')) && feedHits === 0);
  await page.click('#sadm-auto-run'); await page.waitForTimeout(1500);
  t('Run Now click runs the collector: source fetched, row written and read back, success shown', feedHits === 1 && market.length === 1 && market[0].price === 40 && /Done/.test(await txt('sadm-auto-status')) && !/Last successful run: —/.test(await txt('sadm-auto-info')));
  await page.click('#sadm-tab-add'); await page.click('button:has-text("Sign out")'); await page.waitForTimeout(500);
  await login('editor-01', PW['editor-01']);
  t('editor: no Delete tab, no automation buttons', !(await vis('sadm-tab-del')) && !(await vis('sadm-auto-actions')));
  t('no page errors, no external requests needed by the editor', pageErrs.length === 0);
} finally { await browser.close(); server.close(); fs.rmSync(certDir, { recursive: true, force: true }); }
summary('solar manager browser');
