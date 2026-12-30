// Five-minute refresh policy for pages and data (300 s at most); static assets keep their own lifetime.
import fs from 'node:fs';
const root = new URL('../', import.meta.url);
const src = fs.readFileSync(new URL('_worker.js', root), 'utf8');
fs.writeFileSync('/tmp/_cache_worker.mjs', src);
const worker = (await import('/tmp/_cache_worker.mjs?' + Date.now())).default;
let pass = 0, fail = 0;
const t = (n, c, d = '') => { if (c) pass++; else { fail++; console.log('FAIL:', n, d); } };
const store = new Map();
globalThis.caches = { default: { match: async k => store.get(k.url)?.clone(), put: async (k, r) => { store.set(k.url, r); } } };
// _headers as Cloudflare documents it: rules run in byte order of the pattern, "! Name" detaches, repeats join with ", ".
const rules = [];
for (const line of fs.readFileSync(new URL('_headers', root), 'utf8').split(/\r?\n/)) {
  if (!line.trim() || line.startsWith('#')) continue;
  if (!/^\s/.test(line)) rules.push({ pattern: line.trim(), unset: [], set: [] });
  else if (line.trim().startsWith('! ')) rules.at(-1).unset.push(line.trim().slice(2));
  else { const i = line.indexOf(':'); rules.at(-1).set.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]); }
}
rules.sort((a, b) => Buffer.compare(Buffer.from(a.pattern), Buffer.from(b.pattern)));
const staticHeaders = path => {
  const h = new Headers();
  for (const r of rules) {
    const re = new RegExp('^' + r.pattern.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
    if (!re.test(path)) continue;
    r.unset.forEach(n => h.delete(n));
    r.set.forEach(([n, v]) => h.append(n, v));
  }
  return h;
};
const env = { ASSETS: { fetch: async req => {
  const p = new URL(req.url).pathname;
  const file = p === '/post' ? 'post.html' : p.slice(1) || 'index.html';
  const u = new URL(file, root);
  return fs.existsSync(u) ? new Response(fs.readFileSync(u), { headers: staticHeaders(p) }) : new Response('nf', { status: 404 });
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
// Data files follow the 5-minute policy.
await check('/posts-data.json');
// Static assets keep their own lifetime: exactly one value, never comma-joined with the 5-minute one.
const assets = [['/main.js?v=131', 86400], ['/posts.js?v=seo8', 86400], ['/style.css?v=2', 86400],
  ['/images/blog/solar-system-components-diagram.webp', 3600], ['/badges/launchnest.svg', 3600], ['/robots.txt', 3600]];
for (const [p, age] of assets) {
  const r = await get(p), cc = r.headers.get('Cache-Control');
  t(p + ' keeps max-age=' + age, r.status === 200 && cc === 'public, max-age=' + age, r.status + ' ' + cc);
  t(p + ' keeps the CSP header', r.headers.has('Content-Security-Policy'));
}
console.log(`cache-policy: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
