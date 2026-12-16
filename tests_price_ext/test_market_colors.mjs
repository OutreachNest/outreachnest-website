// Regression tests: semantic colour mapping on /market. Consumer costs (fuel, Brent): UP = red, DOWN = green, NONE = neutral.
// Stock index/stocks keep market convention (UP green, DOWN red). Gold/Silver and currency rates carry no movement indicator -> never coloured as moves.
import fs from 'fs';
import { t, summary } from './harness.mjs';
const cur = fs.readFileSync(process.env.PATCHED_MARKET, 'utf8');
const fn = name => { const i = cur.indexOf('function ' + name + '('); if (i < 0) throw new Error('missing ' + name);
  let d = 0, j = cur.indexOf('{', i); for (let k = j; k < cur.length; k++) { if (cur[k] === '{') d++; else if (cur[k] === '}' && --d === 0) return cur.slice(i, k + 1); } };
const css = sel => { const m = cur.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}')); return m ? m[1] : null; };
const GREEN = '#4ade80', RED = '#f87171';
const chgBadge = new Function(fn('chgBadge') + '; return chgBadge;')();
const fuelMove = new Function(fn('fuelMove') + '; return fuelMove;')();
const txt = h => h.replace(/<[^>]+>/g, '');

// ── CSS tokens
t('--green is #4ade80 and --red is #f87171 (single source of the two colours)', /--green:#4ade80/.test(cur) && /--red:#f87171/.test(cur));
t('.row-change.cost-up (price increased) is RED', /\.row-change\.cost-up\{color:var\(--red\)\}/.test(cur));
t('.row-change.cost-dn (price decreased) is GREEN', /\.row-change\.cost-dn\{color:var\(--green\)\}/.test(cur));
t('.row-change.cost-flat is neutral (muted)', /\.row-change\.cost-flat\{color:var\(--muted\)\}/.test(cur));
t('stock convention retained: .psx-chg-pill.up green, .dn red; .st-chg.up green, .dn red', /\.psx-chg-pill\.up\{background:var\(--green\)/.test(cur) && /\.psx-chg-pill\.dn\{background:#ef4444/.test(cur) && /\.st-chg\.up\{[^}]*var\(--green\)/.test(cur) && /\.st-chg\.dn\{[^}]*#ef4444/.test(cur));
t('neutral classes exist for stocks (.psx-chg-pill.flat, .st-chg.flat, .tval.flat)', /\.psx-chg-pill\.flat,\.st-chg\.flat\{/.test(cur) && /\.tval\.flat\{/.test(cur));

// ── Fuel price history badges (petrol / diesel / LDO / kerosene / LPG all go through chgBadge)
let b = chgBadge(320, 310);
t('fuel increase +10 -> red, ▲, explicit +', b.includes(RED) && !b.includes(GREEN) && /▲\+10/.test(txt(b)));
b = chgBadge(300, 310);
t('fuel decrease -10 -> green, ▼, explicit −', b.includes(GREEN) && !b.includes(RED) && /▼−10/.test(txt(b)));
b = chgBadge(310, 310);
t('fuel unchanged -> neutral dash, no red/green', !b.includes(GREEN) && !b.includes(RED) && /—/.test(txt(b)));
b = chgBadge(207.27, 193.61);
t('LDO/kerosene decimals: +13.66 shown red with sign', b.includes(RED) && /▲\+13\.66/.test(txt(b)));
t('missing previous or current -> no badge (no invented movement)', chgBadge(310, null) === '' && chgBadge(null, 310) === '');
t('LPG 294.08 -> 211.96 is a decrease: green', chgBadge(211.96, 294.08).includes(GREEN));

// ── Fuel ticker
let f = fuelMove(5);   t('ticker fuel increase: class dn (red), ▲+5', /tval dn/.test(f) && /▲\+5/.test(txt(f)));
f = fuelMove(-5);      t('ticker fuel decrease: class up (green), ▼−5', /tval up/.test(f) && /▼−5/.test(txt(f)));
f = fuelMove(0);       t('ticker fuel unchanged: neutral flat, no arrow', /tval flat/.test(f) && !/[▲▼]/.test(f));
f = fuelMove(NaN);     t('ticker fuel invalid: neutral flat', /tval flat/.test(f));
t('.tval.up is green and .tval.dn is red (ticker classes)', /\.tval\.up\{color:var\(--green\)\}/.test(cur) && /\.tval\.dn\{color:var\(--red\)\}/.test(cur));

// ── Gold / Silver ticker no longer coloured as an "up" move (no movement is computed for them)
t('gold/silver ticker values are neutral, not "up"', !/Gold 2[24]K <span class="tval up"/.test(cur) && !/Silver <span class="tval up"/.test(cur) && /Gold 24K <span class="tval neu"/.test(cur) && /Silver <span class="tval neu"/.test(cur));
t('currency rows carry no up/dn movement colouring', (() => { const a = cur.indexOf('PAIRS.forEach'), z = cur.indexOf("document.getElementById('currency-body').innerHTML=html"); const seg = cur.slice(a, z); return !/tval (up|dn)|row-change|▲|▼/.test(seg); })());

// ── Stock market convention (kept): increase green, decrease red, zero neutral, explicit signs
t('KSE-100/KSE-30 ticker: green on up (▲ +), red on down (▼ −), neutral flat (NO CHANGE) — behaviour covered in test_kse30_ticker', /<b class="up">▲ \+/.test(cur) && /<b class="dn">▼ −/.test(cur) && /NO CHANGE/.test(cur) && /\.ix \.up\{color:var\(--green\)\}/.test(cur) && /\.ix \.dn\{color:var\(--red\)\}/.test(cur));
t('stock tickers: same mapping and signs', /s\.chg>0\?'up':s\.chg<0\?'dn':'flat'/.test(cur) && /s\.chg>0\?'▲\+':s\.chg<0\?'▼−'/.test(cur));
t('PSX card pill: up/dn/flat with signed arrow', /chg > 0 \? 'up' : chg < 0 \? 'dn' : 'flat'/.test(cur) && /chg > 0 \? '▲ \+' : chg < 0 \? '▼ −'/.test(cur));
t('stocks table: % and Rs. change share one mapping (mv) with signed arrow', /var mv = s\.chg > 0 \? 'up' : s\.chg < 0 \? 'dn' : 'flat'/.test(cur) && (cur.match(/st-chg '\+mv\+'/g) || []).length === 2);

// ── Brent card + Brent history use cost semantics, never the stock mapping
const A = cur.indexOf('// ==== BRENT_UI BEGIN'), B = cur.indexOf('// ==== BRENT_UI END ====');
const blk = cur.slice(A, B);
t('Brent code uses cost-up/cost-dn/cost-flat only (no raw up/dn colour classes)', /cost-up/.test(blk) && /cost-dn/.test(blk) && /cost-flat/.test(blk) && !/'row-change up'|'row-change dn'|rd>0\?'up'/.test(blk));
t('Brent card and history share the same mapping expression (identical dir logic)', (blk.match(/rd>0\?'cost-up':rd<0\?'cost-dn':'cost-flat'/g) || []).length === 2);
t('every movement text carries an arrow AND an explicit sign in Brent code', (blk.match(/\(rd>0\?'▲ ':rd<0\?'▼ ':''\)\+sg?n?/g) || []).length === 2 && /sign=rd>0\?'\+':rd<0\?'−':''/.test(blk) && /sg=rd>0\?'\+':rd<0\?'−':''/.test(blk));

// ── Layout regression
t('container max-width is within 1200-1400px', (() => { const m = cur.match(/\.wrap\{max-width:(\d+)px/); return m && +m[1] >= 1200 && +m[1] <= 1400; })());
t('desktop grid: explicit 3 columns >=1100px with dense flow (no auto-fit orphan rows)', /@media\(min-width:1100px\)\{[^@]*repeat\(3,minmax\(0,1fr\)\)[^@]*grid-auto-flow:row dense/.test(cur));
t('Brent spans 2 columns on desktop; Gold back-fills beside it', /#brent-card\{grid-column:span 2\}/.test(cur));
t('tablet (761-1099): 2 columns, Gold & Silver full row', /@media\(min-width:761px\) and \(max-width:1099px\)\{[^@]*repeat\(2,minmax\(0,1fr\)\)[^@]*#solar-card \+ \.card\{grid-column:1\/-1\}/.test(cur));
t('grid children can shrink (min-width:0) -> no overflow', /\.grid>\*\{min-width:0\}/.test(cur));
t('Brent Price History stays full width', /id="brent-history-card" style="grid-column:1\/-1"/.test(cur));
t('<=760px grid is one minmax(0,1fr) column (no 340px minimum track)', /@media\(max-width:760px\)\{ \.grid\{grid-template-columns:minmax\(0,1fr\)\} \}/.test(cur));
t('761-1100px: nav links collapse into the existing hamburger (no sideways overflow)', /@media\(min-width:761px\) and \(max-width:1100px\)\{[^@]*\.nav-links\{display:none!important\}[^@]*\.menu-btn\{display:flex\}/.test(cur));
t('<=400px: fuel history scrolls inside its box and the nav CTA moves into the hamburger', /#fuel-history-box\{overflow-x:auto\}/.test(cur) && /@media\(max-width:400px\)\{ \.nav-cta\{display:none\} \}/.test(cur) && /class="m-cta">Get in touch/.test(cur));
summary('market-colors');
