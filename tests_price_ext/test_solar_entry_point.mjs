// Phase A supporting change 1: the solar editor entry point (one pencil link in the Solar board title). Static checks on market.html.
import fs from 'fs'; import { root, t, summary, stripSolarLink } from './harness.mjs';
const html = fs.readFileSync(root + 'market.html', 'utf8');
const head = process.env.HEAD_MARKET ? fs.readFileSync(process.env.HEAD_MARKET, 'utf8') : null;
const callers = [...html.matchAll(/openSolarAdmin\s*\(/g)].length;
const defs = [...html.matchAll(/function\s+openSolarAdmin\s*\(/g)].length;
const title = html.match(/<div class="se-title">([\s\S]*?)<\/div>/);
t('Solar board title exists exactly once', (html.match(/class="se-title"/g) || []).length === 1 && !!title);
const links = title ? [...title[1].matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/g)] : [];
t('exactly one link inside the Solar board title', links.length === 1);
const a = links[0] ? links[0][0] : '';
t('the link is the pencil ✏️', /✏️\s*<\/a>$/.test(a));
t('the link invokes openSolarAdmin();return false;', /onclick="openSolarAdmin\(\);return false;"/.test(a));
t('the link has href="#" and an accessible title', /href="#"/.test(a) && /title="Update solar prices"/.test(a));
t('title text is otherwise unchanged', title && title[1].replace(/<a\b[\s\S]*?<\/a>/, '').trim() === '☀️ Solar Equipment Price Board');
const fuel = html.match(/<a href="#" onclick="openFuelAdmin\(\);return false;"[^>]*>✏️<\/a>/);
const sty = (s) => (s.match(/style="([^"]*)"/) || [])[1];
t('visual style is identical to the Fuel admin pencil link', fuel && sty(fuel[0]) === sty(a));
t('hover handlers match the Fuel pencil link', fuel && (fuel[0].match(/onmouse\w+="[^"]*"/g) || []).join() === (a.match(/onmouse\w+="[^"]*"/g) || []).join());
t('exactly one openSolarAdmin() call site + one definition (no duplicate entry point)', callers === 2 && defs === 1);
t('no other element opens the solar editor (no id/event wiring to solar-admin-overlay besides the function)', (html.match(/getElementById\('solar-admin-overlay'\)/g) || []).length >= 1 && !/addEventListener\([^)]*openSolarAdmin/.test(html));
t('Fuel admin entry point untouched (exactly one openFuelAdmin() link)', (html.match(/onclick="openFuelAdmin\(\);return false;"/g) || []).length === 1);
if (head) {
  const strip = (s) => s.replace(/<a href="#" onclick="openSolarAdmin\(\);return false;"[^>]*>✏️<\/a>/, '');
  const norm = (sec) => sec.replace(/<a href="#" onclick="openSolarAdmin\(\);return false;"[^>]*>✏️<\/a>/, '').replace(/Board \s*<\/div>/, 'Board</div>');
  t('Solar board section equals HEAD once the new link is removed (nothing else in it changed)', norm(stripSolarLink(html).match(/<section class="se-board"[\s\S]*?<\/section>/)[0]) === norm(head.match(/<section class="se-board"[\s\S]*?<\/section>/)[0]));
  // 30 Dec 2026: compare markup only. The pattern also matched runs of script text between '<' and '>', so editing the reload script failed it.
  const markup = x => x.replace(/<script\b[\s\S]*?<\/script>/g, '');
  t('KSE ticker markup identical to HEAD apart from the new fixed index cells (ix-kse100 / ix-kse30, 18 Dec 2026)', (markup(html).match(/<[^>]*(?:kse|KSE)[^>]*>/g) || []).filter(x => !/id="ix-kse(100|30)"/.test(x)).join('\n') === (markup(head).match(/<[^>]*(?:kse|KSE)[^>]*>/g) || []).join('\n'));
  t('Fuel card markup identical to HEAD', html.match(/<!-- Fuel -->[\s\S]*?<div id="fuel-body">/)[0] === head.match(/<!-- Fuel -->[\s\S]*?<div id="fuel-body">/)[0]);
}
t('access is still server-side: the editor needs a verifier session (login endpoint used by the UI)', /\/api\/verifier-login/.test(html) && /\/api\/verifier-session/.test(html));
summary('solar editor entry point');
