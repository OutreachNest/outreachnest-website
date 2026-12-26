import fs from 'fs'; import vm from 'vm'; import { t, summary, root } from './harness.mjs';
class Sheet { constructor(n){this.name=n;this.rows=[];this.touched=0;}
  getLastRow(){return this.rows.length;} setFrozenRows(){}
  getRange(r,c,nr=1,nc=1){const s=this;return{setValues(v){s.touched++;for(let i=0;i<nr;i++){s.rows[r-1+i]=s.rows[r-1+i]||[];for(let j=0;j<nc;j++)s.rows[r-1+i][c-1+j]=v[i][j];}return this;},
    getValues(){const o=[];for(let i=0;i<nr;i++){const row=[];for(let j=0;j<nc;j++)row.push((s.rows[r-1+i]||[])[c-1+j]??'');o.push(row);}return o;},setFontWeight(){return this;},setNumberFormat(){return this;},
    sort({column,ascending}){const part=s.rows.slice(r-1,r-1+nr).sort((a,b)=>String(a[column-1]).localeCompare(String(b[column-1]))*(ascending?1:-1));s.rows.splice(r-1,nr,...part);return this;}};} }
const sheets = {}; const fuelSheet = new Sheet('Fuel Prices'); sheets['Fuel Prices'] = fuelSheet; fuelSheet.rows = [['hdr'], ['12 Dec 2026', 313]];
const ctx = { console, Date, Math, JSON, parseFloat, isNaN, isFinite, String, Object, Array, RegExp, Error,
  SpreadsheetApp: { openById: () => ({ getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = new Sheet(n)) }), flush() {} },
  Utilities: { formatDate: (d) => d.toISOString().slice(0, 10) },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ s, setMimeType() { return this; }, getContent() { return s; } }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k === 'FUEL_API_SECRET' ? 'TESTSECRET' : null) }) },
  Logger: { log() {} } };
vm.createContext(ctx); vm.runInContext(fs.readFileSync(root + 'Code.gs', 'utf8'), ctx);
const call = async b => JSON.parse(vm.runInContext('doPost', ctx)({ postData: { contents: JSON.stringify(b) } }).getContent());
const S = 'TESTSECRET';
let r = await call({ secret: 'wrong', action: 'brent-upsert', rows: [] }); t('wrong secret rejected', r.ok === false && /Unauthorized/.test(r.error));
r = await call({ secret: S, action: 'brent-upsert', rows: [{ date: '2026-12-10', price: 73.55, source: 'S', series: 'X', fetchedAt: 'F' }, { date: '2026-12-11', price: 73.55, source: 'S', series: 'X', fetchedAt: 'F' }] });
t('Brent: two consecutive identical prices both inserted', r.ok && r.results.every(x => x.status === 'inserted') && sheets['Brent'].rows.length === 3);
t('Brent tab created with headers incl. unit/source/fetched', sheets['Brent'].rows[0].includes('Price (USD/bbl)') && sheets['Brent'].rows[0].includes('Fetched At') && sheets['Brent'].rows[1][2] === 'USD/bbl');
r = await call({ secret: S, action: 'brent-upsert', rows: [{ date: '2026-12-10', price: 73.55 }] }); t('Brent duplicate date same price -> unchanged, no new row', r.results[0].status === 'unchanged' && sheets['Brent'].rows.length === 3);
r = await call({ secret: S, action: 'brent-upsert', rows: [{ date: '2026-12-10', price: 80 }] }); t('Brent duplicate date different price -> conflict, not overwritten', r.results[0].status === 'conflict' && sheets['Brent'].rows[1][1] === 73.55);
r = await call({ secret: S, action: 'brent-upsert', rows: [{ date: '2026-12-12', price: 5 }, { date: 'bad', price: 70 }] }); t('Brent invalid rows not written', r.results.every(x => x.status === 'invalid') && sheets['Brent'].rows.length === 3);
r = await call({ secret: S, action: 'brent-upsert', rows: [] }); t('Brent empty batch rejected', r.ok === false);
r = await call({ secret: S, action: 'brent-read' }); t('brent-read returns the stored rows with source, newest first', r.ok && r.action === 'brent-read' && r.rows.length === 2 && r.rows[0].date === '2026-12-11' && r.rows[0].source === 'S' && sheets['Brent'].rows.length === 3);
r = await call({ secret: 'wrong', action: 'brent-read' }); t('brent-read requires the secret', r.ok === false && !r.rows);
const rec = { effective: '2026-12-01', notified: '2026-11-30', reference: 'OGRA-C-1', composition: 'C3/C4', pricePerMt: 250500, pricePerKg: 250.5, cylinder11_8: 2955.9, sourceUrl: 'https://www.ogra.org.pk/download/1' };
r = await call({ secret: S, action: 'lpg-consumer-upsert', record: rec }); t('LPG consumer inserted into its own tab', r.ok && r.status === 'inserted' && sheets['LPG Consumer'].rows[1][5] === 250.5);
r = await call({ secret: S, action: 'lpg-consumer-upsert', record: rec }); t('LPG consumer repeat -> unchanged', r.status === 'unchanged' && sheets['LPG Consumer'].rows.length === 2);
r = await call({ secret: S, action: 'lpg-consumer-upsert', record: { ...rec, pricePerKg: 260 } }); t('LPG consumer different value same date -> conflict', r.status === 'conflict' && sheets['LPG Consumer'].rows[1][5] === 250.5);
r = await call({ secret: S, action: 'lpg-consumer-upsert', record: { ...rec, pricePerKg: 250500 } }); t('LPG consumer Rs/MT in kg field rejected', r.ok === false);
t('existing "Fuel Prices" tab never touched by new actions', fuelSheet.touched === 0 && fuelSheet.rows.length === 2 && fuelSheet.rows[1][1] === 313);

// ══ corrections round: header verification + locking + concurrent duplicates ══
{ // wrong existing headers -> nothing written, header untouched
  const wrong = new Sheet('Brent'); wrong.rows = [['Date', 'Price', 'Foo']]; const snap = JSON.stringify(wrong.rows); sheets['Brent'] = wrong;
  let r = await call({ secret: S, action: 'brent-upsert', rows: [{ date: '2026-12-20', price: 70 }] });
  t('Brent wrong headers -> rejected with clear error, nothing written', r.ok === false && /unexpected headers/.test(r.error) && JSON.stringify(wrong.rows) === snap);
  const wrong2 = new Sheet('LPG Consumer'); wrong2.rows = [['Effective', 'Notified', 'Reference', 'Composition', 'Consumer Rs/kg', 'Consumer Rs/MT']]; const snap2 = JSON.stringify(wrong2.rows); sheets['LPG Consumer'] = wrong2;
  r = await call({ secret: S, action: 'lpg-consumer-upsert', record: rec });
  t('LPG Consumer swapped/wrong headers -> rejected, nothing written', r.ok === false && /unexpected headers/.test(r.error) && JSON.stringify(wrong2.rows) === snap2);
  const empty = new Sheet('Brent'); sheets['Brent'] = empty;
  r = await call({ secret: S, action: 'brent-upsert', rows: [{ date: '2026-12-20', price: 70 }] });
  t('existing completely empty tab gets headers then the row', r.ok && empty.rows[0][1] === 'Price (USD/bbl)' && empty.rows.length === 2);
  const right = new Sheet('Brent'); right.rows = [['Market Date', 'Price (USD/bbl)', 'Unit', 'Source', 'Series', 'Fetched At', 'Entered At'], ['2026-12-01', 71, 'USD/bbl', 's', 'x', 'f', 'e']]; sheets['Brent'] = right;
  r = await call({ secret: S, action: 'brent-upsert', rows: [{ date: '2026-12-01', price: 71 }, { date: '2026-12-02', price: 72 }] });
  t('correct existing headers + prior data preserved, new date added on top', r.ok && right.rows.length === 3 && right.rows[1][0] === '2026-12-02' && right.rows[2][0] === '2026-12-01' && right.rows[2][1] === 71 && r.results[0].status === 'unchanged');
  t('"Fuel Prices" tab still untouched after all header tests', fuelSheet.touched === 0 && fuelSheet.rows.length === 2 && fuelSheet.rows[1][1] === 313);
}
{ // locking: direct (non-doPost) calls take the lock; held-path does not re-acquire
  const log = []; let held = false;
  ctx.LockService = { getScriptLock: () => ({ waitLock() { if (held) throw new Error('already held'); held = true; log.push('acquire'); }, releaseLock() { held = false; log.push('release'); } }) };
  const fresh = new Sheet('Brent'); sheets['Brent'] = fresh;
  const H = vm.runInContext('handleBrentUpsert_', ctx);
  const out = x => JSON.parse(x.getContent());
  const row = [{ date: '2026-12-21', price: 70.5, source: 's', series: 'x', fetchedAt: 'f' }];
  // two "concurrent" duplicate requests: second must see the first's row because the check+insert is inside the lock
  const r1 = out(H({ rows: row }, false)), r2 = out(H({ rows: row }, false));
  t('concurrent duplicate requests (serialised by lock): exactly one row inserted', r1.results[0].status === 'inserted' && r2.results[0].status === 'unchanged' && fresh.rows.length === 2);
  t('lock acquired and released around each call, never leaked', JSON.stringify(log) === '["acquire","release","acquire","release"]' && held === false);
  log.length = 0; held = true;   // doPost already holds the lock: routed call (lockHeld=true) must not try to re-acquire (would throw)
  const r3 = out(H({ rows: [{ date: '2026-12-22', price: 71 }] }, true)); held = false;
  t('routed call under doPost lock does not re-acquire (no deadlock)', r3.ok && log.length === 0);
  ctx.LockService = { getScriptLock: () => ({ waitLock() { throw new Error('timeout'); }, releaseLock() { log.push('release!'); } }) };
  const before = fresh.rows.length; log.length = 0;
  const r4 = out(H({ rows: [{ date: '2026-12-23', price: 72 }] }, false));
  t('lock timeout -> busy error, nothing written, no release of a lock never held', r4.ok === false && /busy/.test(r4.error) && fresh.rows.length === before && log.length === 0);
  const L = vm.runInContext('handleLpgConsumerUpsert_', ctx);
  ctx.LockService = { getScriptLock: () => ({ waitLock() { log.push('a'); }, releaseLock() { log.push('r'); } }) }; delete sheets['LPG Consumer']; log.length = 0;
  const l1 = out(L({ record: rec }, false)), l2 = out(L({ record: rec }, false));
  t('LPG consumer concurrent duplicates: one insert, one unchanged, locked', l1.status === 'inserted' && l2.status === 'unchanged' && sheets['LPG Consumer'].rows.length === 2 && log.join('') === 'arar');
}
summary('appsscript');
