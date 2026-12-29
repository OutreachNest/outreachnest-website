// SIMULATED end-to-end: real Worker (scheduled + fetch) + real Code.gs in a vm + in-memory Sheet/KV + mock feeds. No live service is used.
import fs from 'fs'; import vm from 'vm'; import os from 'os'; import path from 'path';
import { t, summary } from './harness.mjs';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..') + '/';
const tmp = path.join(os.tmpdir(), 'sm_worker.mjs'); fs.copyFileSync(root + '_worker.js', tmp);
const MOD = await import(tmp), W = MOD.default;
const LIM = (await import('./fake_limiter.mjs')).makeLimiterFactory(MOD.SvLimiter);
const fault = {}; const sheets = {};
class Sheet { constructor() { this.rows = []; } getLastRow() { return this.rows.length; } setFrozenRows() {}
  getRange(r, c, nr = 1, nc = 1) { const s = this; return { setNumberFormat() { return this; },
    setValues(v) { if (!fault.lost) v.forEach((row, i) => { s.rows[r - 1 + i] = row.slice(); }); return this; },
    getValues() { if (fault.read) throw new Error('read failed'); return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (s.rows[r - 1 + i] || [])[c - 1 + j] ?? '')); } }; } }
const props = {};
const gs = { console, Date, JSON, Math, String, Number, Object, Array, RegExp, Error, parseFloat, isNaN, isFinite,
  SpreadsheetApp: { openById: () => ({ getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = new Sheet()) }), flush() {} },
  ContentService: { MimeType: { JSON: 'j' }, createTextOutput: s => ({ setMimeType() { return this; }, getContent: () => s }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) }, PropertiesService: { getScriptProperties: () => ({ getProperty: k => k === 'SM_FENCE' ? props.SM_FENCE ?? null : 'fs', setProperty: (k, v) => { props[k] = v; } }) }, Logger: { log() {} }, Utilities: { formatDate: d => d.toISOString().slice(0, 10) } };
vm.createContext(gs); vm.runInContext(fs.readFileSync(root + 'Code.gs', 'utf8'), gs);
let feeds = {}; let calls = [];
const item = (price, extra) => Object.assign({ category: 'panel', model: 'Test N-type 585W', spec: 'bifacial', unit: 'PKR/W', price }, extra);
const feed = (published, items) => ({ published, items });
globalThis.fetch = async (u, o) => { u = String(u);
  if (u.startsWith('https://script.test')) { const b = JSON.parse(o.body); if (!/^solar-market-/.test(b.action)) return new Response('{"ok":false}'); calls.push(b.action); return new Response(vm.runInContext('doPost', gs)({ postData: { contents: o.body } }).getContent()); }
  if (u.startsWith('https://feed-')) { calls.push(u); const f = feeds[u]; if (!f) return new Response('', { status: 500 }); return new Response(typeof f === 'string' ? f : JSON.stringify(f)); }
  return new Response('', { status: 503 }); };
let puts = []; const kv = { m: new Map(), async get(k, type) { const v = this.m.get(k) ?? null; return type === 'json' && v ? JSON.parse(v) : v; }, async put(k, v) { puts.push(k); this.m.set(k, v); }, async delete() {}, async list() { return { keys: [] }; } };
const A = 'https://feed-a.test/p.json', B = 'https://feed-b.test/p.json';
kv.m.set('solar_auto_enabled', 'on');   // collection is off until an administrator enables it
const env = { SV_LIMITER: LIM.forKv(kv), SOLAR_MARKET_PUBLIC: 'yes', LICENSE_KV: kv, APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs', SESSION_SECRET: 's', ADMIN_PASS: 'x', ASSETS: { fetch: async () => new Response('a') } };
env.SV_LIMITER._bind(env);
let now = Date.parse('2026-12-20T01:00:00Z'); const RealNow = Date.now; Date.now = () => now; const log = console.log; console.error = console.warn = () => {};
const cron = async () => { const p = []; console.log = () => {}; await W.scheduled({ cron: '30 * * * *' }, env, { waitUntil: x => p.push(x) }); await Promise.allSettled(p); console.log = log; };
const smPuts = () => puts.filter(k => k.startsWith('solar_market')).length;
const api = async () => { const o = 'https://getoutreachnest.com'; return (await W.fetch(new Request(o + '/api/solar-market', { headers: { Referer: o + '/market' } }), env, { waitUntil() {} })).json(); };
const status = () => env.SV_LIMITER._store.get('smrun:status') || {};   // run status lives in the Durable Object, not KV
const rows = () => (sheets['Solar Market'] ? sheets['Solar Market'].rows.length - 1 : 0);

await cron(); t('no permitted feed configured: nothing fetched, no KV writes', !calls.length && smPuts() === 0);
env.SOLAR_MARKET_FEEDS = JSON.stringify([{ name: 'No permission', url: A }]); await cron(); t('feed without recorded permission is never fetched', !calls.some(c => c === A) && smPuts() === 0);
env.SOLAR_MARKET_FEEDS = JSON.stringify([{ name: 'Alpha', url: A, permission: 'test' }, { name: 'Beta', url: B, permission: 'test' }]);
feeds = { [A]: feed('2026-12-19', [item(40)]), [B]: feed('2026-12-19', [item(44)]) };
await cron(); let d = await api();
t('daily cron: collect -> Sheet -> read-back -> publish range with both sources', d.items.length === 1 && d.items[0].min === 40 && d.items[0].max === 44 && d.items[0].sources.length === 2 && rows() === 2);
t('order is read, write, read', calls.filter(c => /solar-market/.test(c)).join() === 'solar-market-read,solar-market-upsert,solar-market-read');
// Run status moved from KV to the Durable Object, so the only KV write left is the public snapshot, and only when it changes.
t('KV cost on a change day is 1 write', smPuts() === 1);
puts = []; calls = []; now += 3600e3; await cron(); t('second run the same day is skipped (no fetch, no write)', !calls.length && smPuts() === 0);
now += 86400e3; await cron(); t('unchanged page next day: no new observation, snapshot not rewritten', rows() === 2 && smPuts() === 0);
now += 86400e3; delete feeds[A]; feeds[B] = feed('2026-12-22', [item(45)]); await cron(); d = await api();
t('primary source down: fallback still publishes', d.items[0].max === 45 && /HTTP 500/.test(status().sources.Alpha));
t('history is kept (old rows not overwritten)', rows() === 3);
now += 86400e3; feeds = { [B]: feed('2026-12-23', [item(90)]) }; await cron(); d = await api();
t('implausible jump is held back, not written', rows() === 3 && d.items[0].max === 45 && status().held[0].reason === 'jump');
now += 86400e3; feeds = { [A]: feed('2026-12-24', [item(30, { model: 'Other 600W' })]), [B]: feed('2026-12-24', [item(60, { model: 'Other 600W' })]) }; await cron();
t('sources that disagree are both held', rows() === 3 && status().held.every(h => h.reason === 'sources-disagree'));
now += 86400e3; feeds = { [A]: '<html>', [B]: feed('2026-12-25', [item(-5), item('abc'), item(41, { unit: 'USD' }), item(41, { model: '=HYPERLINK(1)' }), item(41, { category: 'x' })]) };
await cron(); d = await api(); t('malformed page and invalid prices: rejected, last snapshot stays', rows() === 3 && d.items.length === 1 && status().error === 'no source available');
now += 7 * 3600e3; feeds = { [A]: feed('2026-11-01', [item(40)]) }; await cron(); t('stale source is rejected (retry after 6h)', rows() === 3 && /stale source/.test(status().sources.Alpha));
for (const [name, key] of [['Sheet write silently lost', 'lost'], ['Sheet read-back fails', 'read']]) {
  now += 86400e3; const before = kv.m.get('solar_market'); feeds = { [B]: feed(new Date(now).toISOString().slice(0, 10), [item(46)]) };
  fault[key] = true; await cron(); t(name + ': nothing new is published', kv.m.get('solar_market') === before && !!status().error); fault[key] = false;
  now += 7 * 3600e3; await cron(); t(name + ': next retry publishes without duplicates', (await api()).items[0].max === 46 && new Set(sheets['Solar Market'].rows.map(r => r.join('|'))).size === sheets['Solar Market'].rows.length);
}
now += 40 * 86400e3; d = await api(); t('old data keeps its real date and is marked stale', d.items[0].stale === true && d.items[0].updated < '2027-01-10');
const res = await W.fetch(new Request('https://getoutreachnest.com/api/solar-market'), env, { waitUntil() {} }); t('API refuses requests without same-origin Referer', res.status === 403);
const html = fs.readFileSync(root + 'market.html', 'utf8'); const script = html.slice(html.indexOf('// Solar Market Price Range'), html.lastIndexOf('</script>'));
const render = async payload => { const el = { innerHTML: '' }; new Function('document', 'fetch', script)({ getElementById: () => el }, async () => ({ ok: true, json: async () => payload })); await new Promise(r => setTimeout(r, 10)); return el.innerHTML; };
let h = await render({ ok: true, items: [] }); t('page: nothing to show -> section stays empty', h === '');
h = await render(d); t('page: title, range, source link, real date, no Verified/Unverified wording', h.includes('Solar Market Price Range') && h.includes('Rs 46') && h.includes('https://feed-b.test') && h.includes('Last updated') && !/verified/i.test(h));
h = await render({ ok: true, items: [{ category: 'panel', model: '<img src=x>', spec: '', unit: 'PKR/W', city: '', min: 1, max: 1, updated: '2026-12-01', sources: [{ name: 'x', url: 'javascript:alert(1)' }] }] });
t('page: text is escaped and non-https links are dropped', !h.includes('<img') && !h.includes('javascript:'));
// A feed address can carry an access key; it must not reach the Sheet, the KV copy or any response.
{
  const K = 'https://feed-k.test/v1/TOKEN123/p.json?apikey=SECRET456';
  kv.m.delete('solar_market'); env.SV_LIMITER._store.delete('smrun:status'); delete sheets['Solar Market'];
  env.SOLAR_MARKET_FEEDS = JSON.stringify([{ name: 'Keyed', url: K, permission: 'test' }]); feeds = { [K]: feed(new Date(now).toISOString().slice(0, 10), [item(41)]) };
  await cron(); const out = await api(); const everywhere = JSON.stringify([out, [...kv.m.values()], sheets['Solar Market'] && sheets['Solar Market'].rows]);
  t('keyed feed URL: rows are collected and published with the site address only', out.items.length === 1 && out.items[0].sources[0].url === 'https://feed-k.test/');
  t('keyed feed URL: no key or path token in the Sheet, KV or response', !/TOKEN123|SECRET456/.test(everywhere));
}
Date.now = RealNow; summary('solar market');
