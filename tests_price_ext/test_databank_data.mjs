// Data Bank data route: reads the shared Google Sheet tabs (mocked), serves JSON {tab:[rows]}, caches, fails safe.
import { t, summary } from './harness.mjs';
const W = (await import(process.env.PATCHED_WORKER)).default;
const store = new Map(); globalThis.caches = { default: { match: async (k) => { const r = store.get(k.url); return r ? r.clone() : undefined; }, put: async (k, r) => { store.set(k.url, r); } } };
let calls = [], mode = 'ok';
const csv = (tab) => tab === 'Solar Sites'
  ? 'Niche,Domain,DA,Emails,Client Notes\nSolar Sites,a.org,52,info@a.org,"line one\nline two, with comma and ""quote"""\n,,,,\nSolar Sites,b.org,38,,\n'
  : 'Niche,Domain,DA\n' + tab + ',x.com,10\n';
globalThis.fetch = async (u) => { u = String(u); calls.push(u); if (!u.startsWith('https://docs.google.com/spreadsheets/d/1K6fgKlTO3gxrc6G1id9OVQv8MCglgbiQ2vIxCnIEYZo/gviz/tq?tqx=out:csv&sheet=')) throw new Error('blocked ' + u);
  if (mode === 'down') return new Response('nope', { status: 500 }); if (mode === 'html') return new Response('<!DOCTYPE html><html>login</html>');
  const tab = decodeURIComponent(u.split('sheet=')[1]); return new Response(csv(tab)); };
const env = { ASSETS: { fetch: async () => new Response('a') } }; const ctx = () => { const c = { p: [], waitUntil: (p) => c.p.push(p) }; return c; };
let c = ctx(); let r = await W.fetch(new Request('https://getoutreachnest.com/api/databank-data'), env, c); await Promise.all(c.p);
const j = await r.json();
t('B1 200 JSON with exactly the four niche tabs (private tabs never requested)', r.status === 200 && JSON.stringify(Object.keys(j)) === JSON.stringify(['Solar Sites', 'Electrical Contractors', 'Industrial Automation', 'Electronics Repair']) && calls.length === 4 && !calls.some((u) => /GBOB|Publisher/.test(u)));
t('B2 rows keyed by header, empty rows dropped', j['Solar Sites'].length === 2 && j['Solar Sites'][0].Domain === 'a.org' && j['Solar Sites'][0].DA === '52' && j['Solar Sites'][1].Domain === 'b.org');
t('B3 quoted multi-line field with comma and escaped quote preserved', j['Solar Sites'][0]['Client Notes'] === 'line one\nline two, with comma and "quote"');
const n = calls.length; c = ctx(); r = await W.fetch(new Request('https://getoutreachnest.com/api/databank-data'), env, c);
t('B4 second request served from edge cache (no new sheet fetches)', r.status === 200 && calls.length === n);
store.clear(); mode = 'down'; r = await W.fetch(new Request('https://getoutreachnest.com/api/databank-data'), env, ctx());
t('B5 sheet down -> 502 JSON error, not cached', r.status === 502 && (await r.json()).error && store.size === 0);
mode = 'html'; r = await W.fetch(new Request('https://getoutreachnest.com/api/databank-data'), env, ctx());
t('B6 HTML (login/permission) page is rejected, not served as data', r.status === 502 && store.size === 0);
summary('databank data');
