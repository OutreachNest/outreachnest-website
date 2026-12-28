// Public marketplace listings must not carry internal notes.
import assert from 'node:assert';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../marketplace.html', import.meta.url), 'utf8');
assert.ok(!/best margin|internal only|publisher cost/i.test(html), 'internal wording in marketplace.html');
const script = html.match(/var LISTINGS = (\[[\s\S]*?\n\]);/);
const listings = Function('return ' + script[1])();
assert.strictEqual(listings.length, 6);
for (const l of listings) assert.ok(l.name && l.desc && l.price > 0, 'incomplete listing ' + l.id);
for (const m of html.matchAll(/<script(?![^>]*src)(?![^>]*ld\+json)[^>]*>([\s\S]*?)<\/script>/g)) new Function(m[1]);
console.log('marketplace wording: ok');
