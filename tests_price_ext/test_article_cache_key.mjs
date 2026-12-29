// The article page cache key must change with CACHE_VERSION. The Cache API ignores URL fragments.
import assert from 'node:assert';
import fs from 'node:fs';
import worker from '../_worker.js';

const version = fs.readFileSync(new URL('../_worker.js', import.meta.url), 'utf8').match(/const CACHE_VERSION = "(v\d+)"/)[1];
const keys = [];
globalThis.caches = { default: { match: async (r) => { keys.push(r.url); return undefined; }, put: async () => {} } };
const tpl = '<html><head><title>x</title></head><body></body></html>';
const env = { ASSETS: { fetch: async (r) => new URL(r.url).pathname === '/posts-data.json'
  ? Response.json([{ slug: 'a-post', title: 'T', excerpt: 'd', date: 'September 2026', content: '' }])
  : new Response(tpl, { headers: { 'Content-Type': 'text/html' } }) } };
await worker.fetch(new Request('https://getoutreachnest.com/blog/a-post'), env, { waitUntil() {} });
assert.strictEqual(keys.length, 1);
const key = new URL(keys[0]);
key.hash = '';
assert.strictEqual(key.searchParams.get('_cv'), version, key.href);
console.log('article cache key: 1 passed');
