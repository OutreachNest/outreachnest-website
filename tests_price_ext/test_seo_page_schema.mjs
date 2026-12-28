// JSON-LD on /market and /marketplace: one block, valid, and matching the page.
import assert from 'node:assert';
import fs from 'node:fs';
import worker from '../_worker.js';

globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const env = { ASSETS: { fetch: async (r) => new Response(read(new URL(r.url).pathname.slice(1)), { headers: { 'Content-Type': 'text/html' } }) } };
let pass = 0;
for (const [path, label] of [['/market', 'Market'], ['/marketplace', 'Marketplace']]) {
  const res = await worker.fetch(new Request('https://getoutreachnest.com' + path), env, { waitUntil() {} });
  assert.strictEqual(res.headers.get('cache-control'), 'no-store');
  const html = await res.text();
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.strictEqual(blocks.length, 1, path + ' block count');
  assert.ok(!/itemscope|itemtype=/.test(html), path + ' has microdata');
  const [page, crumbs] = JSON.parse(blocks[0][1]);
  assert.strictEqual(page['@type'], 'WebPage');
  assert.strictEqual(crumbs['@type'], 'BreadcrumbList');
  const url = 'https://getoutreachnest.com' + path;
  assert.strictEqual(page.url, url);
  assert.ok(html.includes(`rel="canonical" href="${url}"`), path + ' canonical');
  assert.ok(html.match(/<h1>([\s\S]*?)<\/h1>/)[1].replace(/<[^>]+>/g, '').length > 0);
  assert.deepStrictEqual(crumbs.itemListElement.map((i) => [i.position, i.name, i.item]),
    [[1, 'Home', 'https://getoutreachnest.com/'], [2, label, url]]);
  pass++;
}
// The marketplace description names exactly the niches that have listings.
const niches = new Set([...read('marketplace.html').matchAll(/niche:"([a-z]+)", da:/g)].map((m) => m[1]));
assert.deepStrictEqual([...niches].sort(), ['automation', 'electrical', 'electronics', 'general']); pass++;
console.log(`seo page schema: ${pass} passed`);
