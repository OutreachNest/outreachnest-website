// Five-minute refresh policy: no content response may be cacheable for longer than 300 s.
import fs from 'node:fs';
const root = new URL('../', import.meta.url);
const src = fs.readFileSync(new URL('_worker.js', root), 'utf8');
fs.writeFileSync('/tmp/_cache_worker.mjs', src);
const worker = (await import('/tmp/_cache_worker.mjs?' + Date.now())).default;
let pass = 0, fail = 0;
const t = (n, c, d = '') => { if (c) pass++; else { fail++; console.log('FAIL:', n, d); } };
const store = new Map();
globalThis.caches = { default: { match: async k => store.get(k.url)?.clone(), put: async (k, r) => { store.set(k.url, r); } } };
// Static responses carry the Cache-Control from _headers, as Cloudflare does.
const staticCC = fs.readFileSync(new URL('_headers', root), 'utf8').match(/^\s+Cache-Control:\s*(.+?)\s*$/m)[1];
const env = { ASSETS: { fetch: async req => {
  const p = new URL(req.url).pathname;
  const file = p === '/post' ? 'post.html' : p.slice(1) || 'index.html';
  const u = new URL(file, root);
  return fs.existsSync(u) ? new Response(fs.readFileSync(u), { headers: { 'Cache-Control': staticCC } }) : new Response('nf', { status: 404 });
} }, LICENSE_KV: { get: async () => null, put: async () => {} } };
const get = p => worker.fetch(new Request('https://getoutreachnest.com' + p), env, { waitUntil() {} });
const ttl = (cc, k) => { const m = cc.match(new RegExp('(?:^|[ ,])' + k + '=(\\d+)')); return m ? +m[1] : null; };
const check = async (p, label = p) => {
  const r = await get(p), cc = r.headers.get('Cache-Control') || '';
  const browser = ttl(cc, 'max-age'), edge = ttl(cc, 's-maxage');
  const ok = /no-store/.test(cc) || (browser !== null && browser <= 300 && (edge === null || edge + browser <= 300));
  t(label + ' fresh within 300 s', r.status === 200 && ok, r.status + ' ' + cc);
  return cc;
};
for (const p of ['/', '/blog', '/download', '/services', '/niches', '/contact', '/market', '/marketplace', '/solar-calculator']) await check(p);
const post = JSON.parse(fs.readFileSync(new URL('posts-data.json', root), 'utf8'))[0].slug;
await check('/blog/' + post, 'article (first request)');
await check('/blog/' + post, 'article (edge copy)');
// Live, the cache hands back the zone's Browser Cache TTL instead of the stored value.
for (const [k, r] of store) { const h = new Headers(r.headers); h.set('Cache-Control', 'public, max-age=14400, s-maxage=86400'); store.set(k, new Response(await r.clone().arrayBuffer(), { headers: h })); }
await check('/blog/' + post, 'article (edge copy with zone TTL applied)');
await check('/sitemap.xml');
const realFetch = globalThis.fetch;
globalThis.fetch = async () => new Response('"Name","Email"\n"A","a@example.com"\n');
await check('/api/databank-data', 'databank data (first request)');
for (const [k, r] of store) if (k.includes('databank')) { const h = new Headers(r.headers); h.set('Cache-Control', 'public, max-age=14400'); store.set(k, new Response(await r.clone().arrayBuffer(), { headers: h })); }
await check('/api/databank-data', 'databank data (edge copy with zone TTL applied)');
globalThis.fetch = realFetch;
const rules = fs.readFileSync(new URL('_headers', root), 'utf8').split(/\r?\n/).filter(l => l && !/^[\s#]/.test(l));
const values = [...fs.readFileSync(new URL('_headers', root), 'utf8').matchAll(/^\s+Cache-Control:\s*(.+?)\s*$/gm)].map(m => m[1]);
t('_headers: a single catch-all rule, so no comma-joined values', rules.length === 1 && rules[0] === '/*', rules.join(' '));
t('_headers: static files max-age=300', values.length === 1 && ttl(values[0], 'max-age') === 300, values.join(' '));
console.log(`cache-policy: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
