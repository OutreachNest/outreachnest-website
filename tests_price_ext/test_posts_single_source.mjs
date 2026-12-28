// The server-rendered article and the browser-rendered article must be the same.
import assert from 'node:assert';
import fs from 'node:fs';
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const data = JSON.parse(read('posts-data.json'));
const window = {}; new Function('window', read('posts.js'))(window);
assert.deepStrictEqual(window.POSTS, data, 'posts.js differs from posts-data.json');
assert.strictEqual(new Set(data.map(p => p.slug)).size, data.length, 'duplicate slug');
for (const p of data) assert.ok(!/(free )?(for )?3[- ]days?\b/i.test(p.content + p.excerpt), 'old trial length: ' + p.slug);
console.log('posts single source: ' + data.length + ' ok');
