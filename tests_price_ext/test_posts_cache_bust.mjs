// posts.js is cached for 24 h: every page must load it under a URL that changes with its content.
import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const builder = path.join(root, 'tests_price_ext/build_posts_js.js');
const pages = ['blog.html', 'post.html', 'index.html'];
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const hash = dir => crypto.createHash('sha256').update(read(dir, 'posts.js')).digest('hex').slice(0, 10);
const refs = (dir, f) => [...read(dir, f).matchAll(/(["'])(posts\.js(?:\?[^"']*)?)\1/g)].map(m => m[2]);
const versioned = dir => { for (const p of pages) assert.deepStrictEqual(refs(dir, p), ['posts.js?v=' + hash(dir)], p + ': run node tests_price_ext/build_posts_js.js'); };
// No other page loads posts.js, so none can be left on an old URL.
for (const f of fs.readdirSync(root).filter(f => f.endsWith('.html') && !pages.includes(f)))
  assert.ok(!/<script[^>]+src=["']\/?posts\.js|\.src\s*=\s*["']\/?posts\.js/.test(read(root, f)), f + ' loads posts.js but is not stamped');
versioned(root);
// Publishing an article (new entry in posts-data.json) changes the URL; rebuilding unchanged data does not.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'posts-'));
try {
  for (const f of ['posts-data.json', 'posts.js', ...pages]) fs.copyFileSync(path.join(root, f), path.join(tmp, f));
  const before = pages.map(p => read(tmp, p));
  execFileSync(process.execPath, [builder, tmp]);
  assert.deepStrictEqual(pages.map(p => read(tmp, p)), before, 'rebuild with unchanged data must change nothing');
  const old = hash(tmp), data = JSON.parse(read(tmp, 'posts-data.json'));
  fs.writeFileSync(path.join(tmp, 'posts-data.json'), JSON.stringify([{ ...data[0], slug: 'zz-test-new-article' }, ...data]));
  execFileSync(process.execPath, [builder, tmp]);
  assert.notStrictEqual(hash(tmp), old);
  versioned(tmp);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log('posts cache-bust: OK');
