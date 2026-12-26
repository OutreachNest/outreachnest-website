// Admin delete list (market.html, sadmBuildDelList / sadmLabel / sadmHasDeleteId) in a REAL headless Chrome, loaded from the local file.
// Every network request is aborted; no production request is made. Needs Playwright + Chrome (SKIPPED loudly otherwise, like the editor suite).
// Covered: readable label for evidence-format records (brand + model), Delete ENABLED + unchanged handler arguments for records with a valid name,
// Delete DISABLED + "Not deletable — missing delete ID" for records without a name (never calls the delete function), no HTML injection.
import fs from 'fs'; import { createRequire } from 'module';
import { root, t, summary } from './harness.mjs';
const require = createRequire(import.meta.url);
let chromium = null;
for (const p of ['playwright', '/opt/npm-tools/node_modules/playwright']) { try { chromium = require(p).chromium; break; } catch (e) {} }
const CHROME = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
if (!chromium || !CHROME) { console.log('solar delete list: SKIPPED (Playwright or Chrome not available)'); process.exit(process.env.ALLOW_BROWSER_SKIP === '1' ? 0 : 1); }
const H = fs.readFileSync(root + 'market.html', 'utf8');
t('static: delete handler call is unchanged for valid names', H.includes("btn.addEventListener('click', function(){ sadmDeleteItem(item.category, item.name); });"));
t('static: sadmDeleteItem body unchanged (confirm + { category: cat, name: name })', /var body = \{ category: cat, name: name \};/.test(H) && /if\(!confirm\('Delete karo: "'\+name\+'" \('\+cat\+'\)\?/.test(H));
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
try {
  const pg = await browser.newPage(); const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.route('**/*', (r) => (r.request().url().startsWith('file:') ? r.continue() : r.abort()));
  await pg.goto('file://' + root + 'market.html', { waitUntil: 'domcontentloaded' }); await pg.waitForTimeout(1500);
  const out = await pg.evaluate(() => {
    const items = [
      { category: 'Panels', name: 'Legacy 550W', price: 30000, unit: 'PKR/panel' },
      { category: 'Panels', brand: 'BrandA', model: 'M1', specs: '550W', price: 25000, unit: 'PKR/panel' },
      { category: 'Inverters', brand: 'OnlyBrand', price: 1, unit: 'x' },
      { category: 'Inverters', price: 2, unit: 'y' },
      { category: 'Batteries', name: '   ', brand: 'B', model: 'M', price: 3, unit: 'z' },
      { category: 'Batteries', name: 42, brand: 'N', model: 'M', price: 4, unit: 'z' },
      { category: 'Other', name: '<img src=x onerror=window.__x=1>', price: 5, unit: 'u' }];
    SOLAR = Object.assign({}, SOLAR || {}, { allItems: items });
    const calls = []; window.sadmDeleteItem = function (c, n) { calls.push([c, n]); };
    document.body.insertAdjacentHTML('beforeend', '<div id="sadm-del-list"></div>');
    sadmBuildDelList();
    const rows = [...document.querySelectorAll('#sadm-del-list .sadm-item-row')];
    const info = rows.map((r) => { const b = r.querySelector('button'); return { label: r.firstChild.firstChild.textContent, disabled: b.disabled, aria: b.getAttribute('aria-disabled'), title: b.title, text: r.innerText.replace(/\s+/g, ' ').trim() }; });
    rows.forEach((r) => r.querySelector('button').click());
    return { info, calls, xss: !!window.__x, imgs: document.querySelectorAll('#sadm-del-list img').length };
  });
  const I = out.info, MSG = 'Not deletable \u2014 missing delete ID';
  t('enabled: legacy record with a name -> Delete enabled, label = name', I[0].label === 'Legacy 550W' && !I[0].disabled && !/Not deletable/.test(I[0].text));
  t('enabled: the click passes exactly (category, name) to sadmDeleteItem', JSON.stringify(out.calls[0]) === '["Panels","Legacy 550W"]');
  t('disabled: evidence record (brand+model, no name) -> readable label, Delete disabled, explanation shown', I[1].label === 'BrandA M1' && I[1].disabled && I[1].aria === 'true' && I[1].text.includes(MSG) && I[1].title === MSG);
  t('disabled: brand only / nothing at all -> labels "OnlyBrand" / "(unnamed record)", both disabled with the explanation', I[2].label === 'OnlyBrand' && I[2].disabled && I[2].text.includes(MSG) && I[3].label === '(unnamed record)' && I[3].disabled && I[3].text.includes(MSG));
  t('disabled: blank-string name and non-string name are NOT deletable', I[4].disabled && I[4].label === 'B M' && I[5].disabled && I[5].text.includes(MSG));
  t('enabled: a name that merely looks like HTML is a valid name, shown as text only, never executed', !I[6].disabled && I[6].label === '<img src=x onerror=window.__x=1>' && !out.xss && out.imgs === 0);
  t('disabled buttons never reach sadmDeleteItem (only the 2 enabled rows called it)', out.calls.length === 2 && out.calls[1][0] === 'Other');
  t('no page errors', errs.length === 0);
} finally { await browser.close(); }
summary('solar delete list');
