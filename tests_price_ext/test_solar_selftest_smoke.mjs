// Smoke test ONLY: proves the real-Sheets self-test script runs to the end against a stand-in. It says nothing about real Google Sheets.
import fs from 'fs'; import vm from 'vm'; import crypto from 'crypto';
const dir = new URL('../phase1b/', import.meta.url);
const props = {}, rows = [], formulas = {}, formats = {};
const blank = (x) => (x === undefined || x === null ? '' : x);
let maxCols = 5;
let tabName = 'Sheet1', tabId = 0, inserted = 0, others = [], bookName = 'ZZ Solar self-test', bound = true;
const sheet = {
  getName: () => tabName, setName: (n) => { tabName = n; }, getSheetId: () => tabId,
  getMaxColumns: () => maxCols, insertColumnsAfter: (_, n) => { maxCols += n; }, getLastRow: () => rows.length,
  getLastColumn: () => Math.max(...rows.map((r) => r.length)), getParent: () => ss,
  insertRowBefore: (r) => { rows.splice(r - 1, 0, []); shift(r, 1); }, deleteRow: (r) => { rows.splice(r - 1, 1); shift(r, -1); }, insertRowAfter: () => {},
  getRange(r, c, nr = 1, nc = 1) {
    const grid = (f) => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => f(r + i, c + j)));
    const put = (y, x, v) => { while (rows.length < y) rows.push([]); const k = y + ':' + x; delete formulas[k];
      if (typeof v === 'string' && v.startsWith("'")) v = v.slice(1); else if (typeof v === 'string' && v.startsWith('=')) { formulas[k] = v; v = 0; }
      rows[y - 1][x - 1] = v; };
    const api = {
      getValues: () => grid((y, x) => blank((rows[y - 1] || [])[x - 1])), getValue: () => api.getValues()[0][0],
      setValues: (v) => v.forEach((line, i) => line.forEach((x, j) => put(r + i, c + j, x))), setValue: (v) => put(r, c, v), setFormula: (v) => put(r, c, v),
      getFormulas: () => grid((y, x) => formulas[y + ':' + x] || ''), getFormula: () => api.getFormulas()[0][0],
      getNumberFormats: () => grid((y, x) => formats[y + ':' + x] || ''), getNumberFormat: () => api.getNumberFormats()[0][0],
      copyTo: (d) => { const v = api.getValues(); d.setValues(v.map((l) => l.map((x) => (typeof x === 'string' && x.startsWith('=') ? "'" + x : x)))); },
      setNumberFormats: (v) => v.forEach((line, i) => line.forEach((x, j) => { formats[(r + i) + ':' + (c + j)] = x; })), setNumberFormat: (v) => { formats[r + ':' + c] = v; },
    };
    return api;
  },
};
function shift(from, by) { for (const m of [formulas, formats]) { const next = {}; for (const [k, v] of Object.entries(m)) { const [y, x] = k.split(':').map(Number); if (by < 0 && y === from) continue; next[(y >= from ? y + by : y) + ':' + x] = v; } for (const k in m) delete m[k]; Object.assign(m, next); } }
let logs = [];
const wipe = () => { rows.length = 0; maxCols = 5; for (const k in formulas) delete formulas[k]; for (const k in formats) delete formats[k]; };
const ss = { getName: () => bookName, getSheets: () => [...others, sheet], getSheetByName: (n) => (n === tabName ? sheet : null),
  insertSheet: () => { inserted++; tabId++; tabName = 'Sheet' + (tabId + 1); wipe(); return sheet; }, deleteSheet() {},
  setSpreadsheetTimeZone() {}, getSpreadsheetTimeZone: () => 'Asia/Karachi', getUrl: () => 'fake://sheet' };
const c = { console,
  SpreadsheetApp: { getActiveSpreadsheet: () => (bound ? ss : null), flush() {} }, Logger: { log: (m) => logs.push(m) },   // no create/openById: the narrow scope has neither
  Utilities: { sleep() { throw new Error('killed'); }, getUuid: () => crypto.randomUUID(), formatDate: (d) => d.toISOString().slice(0, 10), Charset: {}, base64Encode: (b) => Buffer.from(b).toString('base64'), computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()] },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: (k) => { delete props[k]; }, getProperties: () => ({ ...props }) }) },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType() { return this; }, getContent: () => s }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) }, Buffer,
};
vm.createContext(c);
vm.runInContext(fs.readFileSync(new URL('apps_script_v40_solar.gs', dir), 'utf8') + '\n' + fs.readFileSync(new URL('selftest/solar_sheet_selftest.gs', dir), 'utf8'), c);
const out = vm.runInContext('runSolarSheetSelfTest()', c);
let pass = 0, fail = 0; const t = (n, ok) => { if (ok) pass++; else { fail++; console.log('  FAIL: ' + n); } };
t('self-test script runs to the end with every check passing on the stand-in', /ALL CHECKS PASSED/.test(out)); if (fail) console.log(out);
// manual checks, driven against the stand-in: a thrown sleep plays the part of the killed execution
const realRelease = c.solarRelease_; logs = []; vm.runInContext('selftestInterrupt()', c); c.solarRelease_ = realRelease; logs = []; vm.runInContext('selftestAfterInterrupt()', c);
t('interruption check refuses to judge while the first execution could still be running', logs.some((m) => /^TOO EARLY/.test(m)) && !logs.some((m) => /^PASS/.test(m)));
props.SELFTEST_NOT_KILLED = 'yes'; logs = []; vm.runInContext('selftestAfterInterrupt()', c);
t('interruption check fails when the execution was not killed', logs.some((m) => /^FAIL: the execution was NOT interrupted/.test(m)));
delete props.SELFTEST_NOT_KILLED; props.SELFTEST_STALL_AT = String(Date.now() - 600000); logs = []; vm.runInContext('selftestAfterInterrupt()', c);
t('interruption check passes on the stand-in', logs.some((m) => /^PASS interrupted row: unconfirmed, hold present/.test(m)));
c.LockService = { getScriptLock: () => ({ tryLock: () => false, releaseLock() {} }) }; logs = []; vm.runInContext('selftestWhileLocked()', c);
t('concurrency check reports PASS when the lock is held', logs.some((m) => /^PASS write: Server busy/.test(m)));
c.LockService = { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) };
props.FUEL_API_SECRET = 'something-real';
let refused = false; try { vm.runInContext('runSolarSheetSelfTest()', c); } catch (e) { refused = /new empty project/.test(e.message); }
t('self-test refuses to run in a project that already has a real secret', refused);
delete props.FUEL_API_SECRET; props.OTHER_SERVICE_KEY = 'x';
let refused2 = false; try { vm.runInContext('runSolarSheetSelfTest()', c); } catch (e) { refused2 = /new empty project/.test(e.message); }
t('self-test refuses a project holding any other script property', refused2 && !props.FUEL_API_SECRET);
delete props.OTHER_SERVICE_KEY; c.doPost = () => {};
let refused3 = false; try { vm.runInContext('runSolarSheetSelfTest()', c); } catch (e) { refused3 = /web app handlers/.test(e.message); }
t('self-test refuses a project with web app handlers', refused3);
delete c.doPost;
{ // the guard accepts only a bound, blank test spreadsheet, and writes nothing otherwise
  const refuses = (why) => { const before = JSON.stringify(props) + inserted; try { vm.runInContext('runSolarSheetSelfTest()', c); return false; } catch (e) { return why.test(e.message) && JSON.stringify(props) + inserted === before; } };
  bound = false; t('self-test refuses a script that is not bound to a spreadsheet', refuses(/not attached/)); bound = true;
  bookName = 'OutreachNest Fuel Rates'; t('self-test refuses any other spreadsheet name', refuses(/name does not start/)); bookName = 'ZZ Solar self-test';
  others = [{ getName: () => 'Solar Prices', getLastRow: () => 10 }]; t('self-test refuses a spreadsheet with another tab holding data', refuses(/holds data/)); others = [];
}
{ // least privilege: exactly one scope, and no code that would need a wider one
  const manifest = JSON.parse(fs.readFileSync(new URL('selftest/appsscript.json', dir), 'utf8'));
  t('test manifest requests spreadsheets.currentonly and nothing else', JSON.stringify(manifest.oauthScopes) === '["https://www.googleapis.com/auth/spreadsheets.currentonly"]' && !manifest.dependencies && !manifest.webapp);
  const test = fs.readFileSync(new URL('selftest/solar_sheet_selftest.gs', dir), 'utf8');
  const both = test + fs.readFileSync(new URL('apps_script_v40_solar.gs', dir), 'utf8');
  t('test file is annotated @OnlyCurrentDoc', /^ \* @OnlyCurrentDoc$/m.test(test));
  t('no call that needs a wider scope', !/SpreadsheetApp\.(create|open|openById|openByUrl)\b|\b(DriveApp|UrlFetchApp|GmailApp|MailApp|ScriptApp|DocumentApp|Session)\./.test(both));
}
{ // loading the test file must not define any name the live script has
  const bare = vm.createContext({});
  vm.runInContext(fs.readFileSync(new URL('selftest/solar_sheet_selftest.gs', dir), 'utf8'), bare);
  const live = [...fs.readFileSync(new URL('../Code.gs', dir), 'utf8').matchAll(/^(?:function|var|const|let) (\w+)/gm)].map((m) => m[1]);
  t('loading the self-test file replaces no live function', live.length > 20 && live.every((n) => vm.runInContext(`typeof ${n}`, bare) === 'undefined'));
}
console.log(`solar self-test smoke (stand-in only): ${pass} passed, ${fail} failed`); if (fail) process.exitCode = 1;
