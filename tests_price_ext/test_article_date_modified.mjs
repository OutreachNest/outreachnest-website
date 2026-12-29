// Article structured data: datePublished stays, dateModified follows posts-data.json "modified".
import assert from 'node:assert';
import fs from 'node:fs';
import worker from '../_worker.js';

const posts = JSON.parse(fs.readFileSync(new URL('../posts-data.json', import.meta.url), 'utf8'));
const tpl = fs.readFileSync(new URL('../post.html', import.meta.url), 'utf8');
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const env = { ASSETS: { fetch: async (r) => new URL(r.url).pathname === '/posts-data.json'
  ? Response.json(posts) : new Response(tpl, { headers: { 'Content-Type': 'text/html' } }) } };
const MONTHS = { January: '01', February: '02', March: '03', April: '04', May: '05', June: '06', July: '07',
  August: '08', September: '09', October: '10', November: '11', December: '12' };

let pass = 0;
for (const p of posts) {
  const [month, year] = p.date.split(' ');
  const published = `${year}-${MONTHS[month]}-01`;
  const res = await worker.fetch(new Request('https://getoutreachnest.com/blog/' + p.slug), env, { waitUntil() {} });
  const html = await res.text();
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]));
  const article = blocks.flat().find(b => b['@type'] === 'Article' || b['@type'] === 'BlogPosting');
  assert.ok(article, p.slug);
  assert.strictEqual(article.datePublished, published, p.slug);
  assert.strictEqual(article.dateModified, p.modified || published, p.slug);
  assert.ok(article.dateModified >= article.datePublished, p.slug);
  pass++;
}
// The live sitemap is the static file (the Worker passes *.xml straight to assets).
const sitemap = fs.readFileSync(new URL('../sitemap.xml', import.meta.url), 'utf8');
for (const p of posts.filter(x => x.modified)) {
  assert.match(sitemap, new RegExp(`/blog/${p.slug}</loc>\\s*<lastmod>${p.modified}</lastmod>`), 'sitemap ' + p.slug);
  pass++;
}
console.log(`article date modified: ${pass} passed`);
