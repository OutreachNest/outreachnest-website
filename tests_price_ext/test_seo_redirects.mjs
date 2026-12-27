// Redirect rules: alternate ports and old truncated blog slugs.
import assert from 'node:assert';
import worker from '../_worker.js';

const env = { ASSETS: { fetch: async () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }) } };
const run = async (url, method = 'GET') => {
  try { const r = await worker.fetch(new Request(url, { method }), env, { waitUntil() {} }); return [r.status, r.headers.get('location')]; }
  catch { return ['passed-through', null]; }
};
const B = 'https://getoutreachnest.com';
let pass = 0;
const redirects = async (from, to, method) => { assert.deepStrictEqual(await run(from, method), [301, to], from); pass++; };
const notRedirected = async (url, method) => { const [s] = await run(url, method); assert.notStrictEqual(s, 301, url); pass++; };

await redirects(B + ':8443/', B + '/');
await redirects(B + ':8443/niches', B + '/niches');
await redirects(B + ':2053/blog/solar-niche-goldmine?x=1', B + '/blog/solar-niche-goldmine?x=1');
await redirects(B + ':8443/download', B + '/download', 'HEAD');
await notRedirected(B + ':8443/api/activate', 'POST');
await notRedirected(B + ':8443/api/gold');
await notRedirected(B + ':8443/activate', 'POST');
await notRedirected(B + '/niches');
await notRedirected('https://localhost:8787/niches');
await redirects(B + '/blog/how-to-build-1-000-link-building-prospects-in-minu', B + '/blog/link-building-prospects');
await redirects(B + '/post.html?p=finding-electrical-contractors-and-panel-builders-', B + '/blog/electrical-contractors-panel-builders');
await redirects(B + '/post.html?p=cold-email-that-gets-replies', B + '/blog/cold-email-that-gets-replies');
await redirects(B + '/post.html?p=constructor', B + '/blog/constructor');
console.log(`seo redirects: ${pass} passed`);
