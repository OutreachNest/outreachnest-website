// Unknown blog slugs must answer 404; a failed post list must answer 503.
import assert from 'node:assert';
import worker from '../_worker.js';

const tpl = '<html><head><meta name="robots" content="noindex, follow"><title>x</title></head><body></body></html>';
const env = (dataOk) => ({ ASSETS: { fetch: async (r) => new URL(r.url).pathname === '/posts-data.json'
  ? (dataOk ? Response.json([{ slug: 'fresh-new-post', title: 'T', excerpt: 'd', date: 'September 2026', content: '' }]) : new Response('', { status: 500 }))
  : new Response(tpl, { headers: { 'Content-Type': 'text/html' } }) } });
const get = (p, ok = true) => worker.fetch(new Request('https://getoutreachnest.com' + p), env(ok), { waitUntil() {} });
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
let pass = 0;
const is = async (p, status, ok) => { const r = await get(p, ok); assert.strictEqual(r.status, status, p); pass++; return r; };
await is('/blog/no-such-article', 404);
await is('/blog/no-such-article', 503, false);
await is('/blog/fresh-new-post', 200);
assert.strictEqual((await is('/post', 301)).headers.get('location'), 'https://getoutreachnest.com/blog'); pass++;
console.log(`seo soft404: ${pass} passed`);
