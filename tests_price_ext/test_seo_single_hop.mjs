// Every legacy page address must reach its final URL in a single 301.
import assert from 'node:assert';
import worker from '../_worker.js';

const env = { ASSETS: { fetch: async () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }) } };
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const run = async (url, method = 'GET') => {
  try { const r = await worker.fetch(new Request(url, { method }), env, { waitUntil() {} }); return [r.status, r.headers.get('location')]; }
  catch { return ['passed-through', null]; }
};
const B = 'https://getoutreachnest.com';
const W = 'http://www.getoutreachnest.com';
const LONG = 'how-to-build-1-000-link-building-prospects-in-minu';
let pass = 0;
const oneHop = async (from, to, method = 'GET') => {
  assert.deepStrictEqual(await run(from, method), [301, to], from);
  const [status] = await run(to, method);
  assert.ok(![301, 302, 307, 308].includes(status), 'second hop from ' + to);
  pass++;
};

await oneHop(W + ':8080/index.html', B + '/');
await oneHop(W + '/niches.html?x=1', B + '/niches?x=1');
await oneHop(B + ':8443/blog/' + LONG + '/', B + '/blog/link-building-prospects');
await oneHop(W + '/post.html?p=' + LONG, B + '/blog/link-building-prospects');
await oneHop(B + '/post?p=cold-email-that-gets-replies', B + '/blog/cold-email-that-gets-replies');
await oneHop(B + ':8443/post', B + '/blog');
await oneHop(B + '/blog/electrical-contractor-lead-generation/', B + '/blog/b2b-lead-generation-electrical-contractors');
await oneHop(B + '/market.html', B + '/market');
await oneHop(B + '/marketplace.html', B + '/marketplace', 'HEAD');
await oneHop(B + '/solar-calculator.html', B + '/solar-calculator');
await oneHop(B + '/about.html', B + '/about');
await oneHop(W + '/?utm_source=badge', B + '/');
await oneHop(B + '/index.html?ref=x', B + '/');
await oneHop(B + ':8443/8443', B + '/');

// Untouched: API, form posts, clean pages, other hosts.
for (const [u, m] of [[B + ':8443/api/activate', 'POST'], [B + ':8443/api/gold', 'GET'], [B + '/activate', 'POST'],
  [B + ':8443/activate', 'POST'], [B + '/activate', 'GET'], [B + '/', 'GET'], [B + '/market', 'GET'],
  [B + '/blog?page=2', 'GET'], ['https://localhost:8787/market.html', 'GET']]) {
  const [status] = await run(u, m);
  assert.notStrictEqual(status, 301, m + ' ' + u);
  pass++;
}
// Protocol-relative paths must stay on this site.
const [, loc] = await run(W + '//evil.example/a');
assert.ok(loc.startsWith(B + '/'), loc); pass++;
console.log(`seo single hop: ${pass} passed`);
