/**
 * REAL Google Sheets self-test for the Solar patch. NOT part of the production patch.
 *
 * ONLY for a script BOUND to a new, blank spreadsheet named "ZZ Solar self-test". NEVER paste this into "OutreachNest
 * Fuel Rates": it is a test file. It refuses to run there, and defines no live function name when merely loaded.
 *
 * Authorization: spreadsheets.currentonly (see appsscript.json in this folder). It reaches that one spreadsheet only,
 * so this file never creates or opens a spreadsheet; it works in its own tabs ("ZZ-run", "ZZ-interrupt").
 *
 * Setup: README.md in this folder. No values need to be typed: the test keys are generated here.
 *
 * @OnlyCurrentDoc
 */
var SELFTEST_SHEET_ = null;
var SELFTEST_TABS_ = ['ZZ-run', 'ZZ-interrupt'];

// Stand-ins for the helpers that the live Code.gs provides. They are assigned only AFTER the guard has passed, so merely
// adding this file to a project cannot replace a real function of the same name.
function selftestStubs_() {
  getSolarSheet_ = function () { if (!SELFTEST_SHEET_) throw new Error('self-test sheet not created'); return SELFTEST_SHEET_; };
  jsonOut_ = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  todayStr_ = function () { return Utilities.formatDate(new Date(), SELFTEST_SHEET_.getParent().getSpreadsheetTimeZone(), 'd MMM yyyy'); };
  validSolarCategory_ = function (v) { var s = String(v || '').trim(); if (!s || s.length > 50) throw new Error('Invalid category.'); return s; };
  validSolarName_ = function (v) { var s = String(v || '').trim(); if (!s || s.length > 100) throw new Error('Invalid name.'); return s; };
  validSolarPrice_ = function (v) { var n = parseFloat(v); if (!(n >= 1 && n <= 10000000)) throw new Error('Invalid price.'); return n; };
}
// Refuses anything but a script bound to a blank test spreadsheet (or one holding only this test's tabs).
// Writes nothing until every check has passed.
function selftestGuard_() {
  var stop = function (why) { throw new Error(why + ' Stop: use a new empty project bound to a blank "ZZ Solar self-test" spreadsheet.'); };
  if (typeof doPost === 'function' || typeof doGet === 'function') stop('This project has web app handlers.');
  var book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book) stop('This script is not attached to a spreadsheet.');
  if (book.getName().indexOf('ZZ Solar self-test') !== 0) stop('The spreadsheet name does not start with "ZZ Solar self-test".');
  book.getSheets().forEach(function (s) {
    if (SELFTEST_TABS_.indexOf(s.getName()) === -1 && s.getLastRow() > 0) stop('Tab "' + s.getName() + '" holds data.');
  });
  var props = PropertiesService.getScriptProperties(), all = props.getProperties();
  Object.keys(all).forEach(function (k) {
    var ours = (k === 'FUEL_API_SECRET' || k === 'SOLAR_SIGNING_SECRET') ? String(all[k]).indexOf('SELFTEST-') === 0
      : (k.indexOf('SOLAR_HOLD_') === 0 || k.indexOf('SOLAR_REC_') === 0 || k.indexOf('SELFTEST_') === 0);
    if (!ours) stop('Unexpected script property "' + k + '".');
  });
  ['FUEL_API_SECRET', 'SOLAR_SIGNING_SECRET'].forEach(function (k) {
    if (!all[k]) props.setProperty(k, 'SELFTEST-' + Utilities.getUuid() + Utilities.getUuid());
  });
  selftestStubs_();
  return props;
}
// A fresh tab for one run. Inserted before the old one is deleted, so the spreadsheet is never left without a tab.
function selftestNewTab_(name) {
  var book = SpreadsheetApp.getActiveSpreadsheet(), old = book.getSheetByName(name), tab = book.insertSheet();
  if (old) book.deleteSheet(old);
  tab.setName(name);
  book.setSpreadsheetTimeZone('Asia/Karachi');
  return tab;
}
function selftestClearState_(props) {   // only ever reached in a project that passed the guard
  Object.keys(props.getProperties()).forEach(function (k) { if (k.indexOf('SOLAR_HOLD_') === 0 || k.indexOf('SOLAR_REC_') === 0) props.deleteProperty(k); });
}
function selftestRecord_(extra) {
  var o = { action: 'solar-upsert-v2', secret: PropertiesService.getScriptProperties().getProperty('FUEL_API_SECRET'), category: 'Panels', name: 'ZZ-TEST', price: 100,
    unit: 'per panel', brand: 'ZZ', model: '1/2', specs: '00550', source: 'Test only', sourceCount: 1, lastVerified: '2026-12-20', status: 'verified', gstTreatment: 'unknown', verifiedBy: 'Tester' };
  Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
  return o;
}

// ── Manual check 1: concurrency. Run selftestHoldLock; while it runs, open the project in a second tab and run selftestWhileLocked.
function selftestHoldLock() {
  selftestGuard_();
  var lock = LockService.getScriptLock(); lock.waitLock(1000);
  Logger.log('Lock held for 60 seconds. Run selftestWhileLocked in the other tab NOW.');
  try { Utilities.sleep(60000); } finally { lock.releaseLock(); }
}
function selftestWhileLocked() {
  var props = selftestGuard_();
  var write = JSON.parse(handleSolarPost_(selftestRecord_()).getContent());
  var read = JSON.parse(handleSolarRead_({ secret: props.getProperty('FUEL_API_SECRET') }).getContent());
  var ok = /busy/i.test(write.error || '') && /busy/i.test(read.error || '') && read.items === undefined;
  Logger.log((ok ? 'PASS' : 'FAIL (was selftestHoldLock still running?)') + ' write: ' + write.error + ' | read: ' + read.error);
}

// ── Manual check 2: interrupted execution. Run selftestInterrupt and wait until Apps Script kills it (about 6 minutes,
// "Exceeded maximum execution time" is the EXPECTED result). Then run selftestAfterInterrupt.
function selftestInterrupt() {
  var props = selftestGuard_();
  selftestClearState_(props);
  SELFTEST_SHEET_ = selftestNewTab_('ZZ-interrupt');
  SELFTEST_SHEET_.getRange(1, 1, 1, 5).setValues([['Category', 'Name', 'Price', 'Unit', 'UpdatedAt']]);
  setupSolarColumnsV40();
  props.setProperty('SELFTEST_SHEET_ID', String(SELFTEST_SHEET_.getSheetId()));
  props.deleteProperty('SELFTEST_STALL_AT'); props.deleteProperty('SELFTEST_NOT_KILLED');
  // Stalls at the last step: row written and registered, hold not yet released. Only the hold keeps it from reading as verified.
  // The two markers prove that the stall was reached, and that the execution did not simply carry on past it.
  solarRelease_ = function () {
    props.setProperty('SELFTEST_STALL_AT', String(Date.now()));
    Utilities.sleep(240000); Utilities.sleep(240000);
    props.setProperty('SELFTEST_NOT_KILLED', 'yes');
    return true;
  };
  handleSolarPost_(selftestRecord_());
  Logger.log('FAIL: the execution was not interrupted.');
}
// Run at least 9 minutes after selftestInterrupt started.
function selftestAfterInterrupt() {
  var props = selftestGuard_();
  var stalledAt = Number(props.getProperty('SELFTEST_STALL_AT'));
  if (!stalledAt) { Logger.log('FAIL: selftestInterrupt never reached the stall point.'); return; }
  if (props.getProperty('SELFTEST_NOT_KILLED')) { Logger.log('FAIL: the execution was NOT interrupted (both waits finished). Nothing is proven.'); return; }
  var wait = Math.ceil((540000 - (Date.now() - stalledAt)) / 1000);
  if (wait > 0) { Logger.log('TOO EARLY: the first execution may still be running. Run this again in ' + wait + ' seconds.'); return; }
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = SELFTEST_SHEET_ = ss.getSheetByName('ZZ-interrupt');
  if (!sh || String(sh.getSheetId()) !== props.getProperty('SELFTEST_SHEET_ID')) { Logger.log('FAIL: the tab written by selftestInterrupt is missing or was replaced.'); return; }
  var row = readSolarRowsFull_(sh).filter(function (r) { return r.name === 'ZZ-TEST'; })[0];
  var held = props.getProperty('SOLAR_HOLD_panels|zz-test') !== null;
  var registered = !!row && props.getProperty('SOLAR_REC_panels|zz-test') === String(sh.getRange(row.sheetRow, 15).getValue());
  var status = row ? row.status : 'not written';
  var ok = !!row && held && registered && status === 'unconfirmed';
  if (ok) {   // recovery, in this separate execution: saving the record again makes it verified and releases the hold
    var again = JSON.parse(handleSolarPost_(selftestRecord_()).getContent());
    ok = again.ok === true && readSolarRowsFull_(sh).filter(function (r) { return r.name === 'ZZ-TEST'; })[0].status === 'verified' && props.getProperty('SOLAR_HOLD_panels|zz-test') === null;
  }
  Logger.log((ok ? 'PASS' : 'FAIL') + ' interrupted row: ' + status + ', hold ' + (held ? 'present' : 'missing') + ', registry ' + (registered ? 'matches row' : 'does not match') + '. Delete the spreadsheet: ' + ss.getUrl());
}

function runSolarSheetSelfTest() {
  var props = selftestGuard_();
  selftestClearState_(props);
  var sh = SELFTEST_SHEET_ = selftestNewTab_('ZZ-run'), ss = sh.getParent();
  sh.getRange(1, 1, 1, 5).setValues([['Category', 'Name', 'Price', 'Unit', 'UpdatedAt']]);
  sh.getRange(2, 1, 1, 5).setValues([['Panels', 'Legacy', 28000, 'per panel', '3 Dec 2026']]);

  var lines = [], fails = 0;
  function check(name, ok, detail) { if (!ok) fails++; lines.push((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); }
  function info(name, detail) { lines.push('INFO ' + name + '  [' + detail + ']'); }
  function type(v) { return Object.prototype.toString.call(v).slice(8, -1); }
  var secret = props.getProperty('FUEL_API_SECRET');
  function post(b) { return JSON.parse(handleSolarPost_(copy(b, { secret: secret })).getContent()); }
  function row(name) { return readSolarRowsFull_(sh).filter(function (r) { return r.name === name; })[0]; }
  function holds() { return Object.keys(props.getProperties()).filter(function (k) { return k.indexOf('SOLAR_HOLD_') === 0; }); }
  function step(name, fn) { try { fn(); } catch (e) { check(name, false, 'threw: ' + e.message); } }
  var four = { action: 'solar-upsert-v2', category: 'Panels', name: 'ZZ-TEST', price: 100, unit: 'per panel' };
  var full = { action: 'solar-upsert-v2', category: 'Panels', name: 'ZZ-TEST', price: 100, unit: 'per panel', brand: 'ZZ', model: '1/2', specs: '00550', source: 'Test only',
    sourceCount: 1, lastVerified: '2026-12-20', status: 'verified', gstTreatment: 'unknown', verifiedBy: 'Tester' };
  function copy(o, extra) { var c = {}; Object.keys(o).forEach(function (k) { c[k] = o[k]; }); Object.keys(extra).forEach(function (k) { c[k] = extra[k]; }); return c; }

  step('columns', function () {
    if (sh.getMaxColumns() < 8) sh.insertColumnsAfter(sh.getMaxColumns(), 8 - sh.getMaxColumns());
    sh.getRange(2, 8).setValue('stray');
    var refused = false; try { setupSolarColumnsV40(); } catch (e) { refused = true; }
    check('setup refuses data under a blank header, writing no header', refused && sh.getRange(1, 6).getValue() === '');
    sh.getRange(2, 8).setValue('');
    setupSolarColumnsV40();
    check('columns F-O created with headers', sh.getRange(1, 1, 1, 15).getValues()[0].join() === SOLAR_COLS_.join());
    check('existing row unchanged by setup', sh.getRange(2, 2, 1, 2).getValues()[0].join() === 'Legacy,28000');
    var h = sh.getRange(1, 6); h.setValue('Other'); var threw = false;
    try { setupSolarColumnsV40(); } catch (e) { threw = true; }
    h.setValue('Brand'); check('header mismatch is refused', threw);
    info('type of a text date typed into General column E', type(sh.getRange(2, 5).getValue()));
  });
  step('insert', function () {
    var r = post(full);
    check('verified insert accepted and read back', r.ok === true, r.error);
    var v = sh.getRange(2, 1, 1, 15).getValues()[0];
    check('row inserted at 2, legacy row moved to 3', v[1] === 'ZZ-TEST' && sh.getRange(3, 2).getValue() === 'Legacy');
    check('LastVerified stays text', type(v[10]) === 'String' && v[10] === '2026-12-20', type(v[10]));
    check('text-like values not converted (1/2, 00550)', v[6] === '1/2' && v[7] === '00550', v[6] + ' / ' + v[7]);
    info('UpdatedAt stored as', type(v[4]));
    check('row reads as verified', row('ZZ-TEST').status === 'verified', row('ZZ-TEST').status);
    check('no hold left after success', holds().length === 0);
    check('default reader has six fields', Object.keys(readAllSolarRows_(sh)[0]).length === 6);
  });
  step('update', function () {
    var r = post(copy(full, { price: 120 }));
    check('verified update accepted', r.ok === true && row('ZZ-TEST').status === 'verified', r.error);
  });
  step('manual edit', function () {
    sh.getRange(2, 3).setValue(999); check('manual price edit reads as modified', row('ZZ-TEST').status === 'modified');
    sh.getRange(2, 3).setValue(120); check('original price reads as verified again', row('ZZ-TEST').status === 'verified');
  });
  step('number format and formula', function () {
    var c = sh.getRange(3, 3); c.setNumberFormat('#,##0'); c.setFormula('=28000+500'); SpreadsheetApp.flush();
    var rg = sh.getRange(3, 1, 1, 5);
    var before = { values: rg.getValues(), formulas: rg.getFormulas(), formats: rg.getNumberFormats() };
    rg.setValues([['Panels', 'Legacy', 1, 'x', 'y']]); c.setNumberFormat('@'); SpreadsheetApp.flush();
    var err = solarRestore_(sh, 3, before, sh.getLastRow());
    check('restore confirmed', err === '', err);
    check('formula restored', c.getFormula() === '=28000+500', c.getFormula());
    check('number format restored', c.getNumberFormat() === '#,##0', c.getNumberFormat());
    check('date cell restored with same type', type(sh.getRange(3, 5).getValue()) === type(before.values[0][4]));
  });
  step('literal text starting with =', function () {
    var c = sh.getRange(3, 4); c.setValue("'=abc"); SpreadsheetApp.flush();
    var rg = sh.getRange(3, 1, 1, 5);
    var before = { values: rg.getValues(), formulas: rg.getFormulas(), formats: rg.getNumberFormats() };
    var err = solarRestore_(sh, 3, before, sh.getLastRow());
    check('literal "=abc" text survives a restore', err === '' && c.getFormula() === '', 'formula now: ' + c.getFormula() + ' ' + err);
    c.setValue('per panel');
  });
  step('failed write and restore', function () {
    var real = solarHash_, n = 0, start = sh.getRange(2, 1, 1, 15).getValues()[0].join('|');
    solarHash_ = function (r) { n++; return n >= 3 ? 'forced-' + n : real(r); };   // makes the read-back comparison fail
    var r; try { r = post(copy(full, { price: 130 })); } finally { solarHash_ = real; }
    info('forced failure reply', r.error + ' / ' + r.sheetState);
    check('failed write is not reported as success', r.ok === false);
    check('previous row restored', sh.getRange(2, 1, 1, 15).getValues()[0].join('|') === start && r.sheetState === 'restored');
  });
  step('failed insert after rows moved', function () {
    var real = solarHash_, moved = false, hand = 'Panels|ZZ Hand Row|1|per panel';
    solarHash_ = function (r) {   // at the read-back of the new row, put a hand-typed row above it and fail the comparison
      if (!moved && r[1] === 'ZZ-MOVE' && r.length === 15) { moved = true; sh.insertRowBefore(2); sh.getRange(2, 1, 1, 4).setValues([hand.split('|')]); SpreadsheetApp.flush(); return 'forced'; }
      return real(r);
    };
    var r; try { r = post(copy(full, { name: 'ZZ-MOVE' })); } finally { solarHash_ = real; }
    check('recovery required is reported', r.ok === false && r.recoveryRequired === true, r.error);
    check('the hand-typed row is left untouched', sh.getRange(2, 1, 1, 4).getValues()[0].join('|') === hand);
    check('the moved new row is kept, held and not verified', row('ZZ-MOVE').status === 'unconfirmed' && holds().length === 1, row('ZZ-MOVE').status);
    sh.deleteRow(2);
    check('it can then be removed', post({ action: 'solar-delete-v2', category: 'Panels', name: 'ZZ-MOVE' }).ok === true && holds().length === 0);
  });
  step('identity spelling and separator', function () {
    check('"|" cannot merge two identities', solarKey_('a|b', 'c') !== solarKey_('a', 'b|c'));
    check('Unicode forms and invisible characters are one identity', solarKey_('Panels', 'Cafe\u0301 X') === solarKey_('panels', 'Caf\u00e9\u200b  x'));
    var r = post(copy(full, { name: 'ZZ\u200b-TEST' }));   // looks the same as ZZ-TEST, so it must update that record, not add one
    check('a look-alike name updates the same record', r.ok === true && r.action === 'solar-updated' && sh.getLastRow() === 3, r.error || r.action);
    check('and that record verifies', post(full).ok === true && row('ZZ-TEST').status === 'verified');
  });
  step('registry write and read failure (injected)', function () {
    var real = solarProps_;
    function failing(method, prefix) {
      return function () {
        var p = real(), o = {};
        ['getProperty', 'setProperty', 'deleteProperty', 'getProperties'].forEach(function (m) {
          o[m] = function (a, b) {
            if (m === method && (!prefix || String(a).indexOf(prefix) === 0)) throw new Error('injected ' + m + ' failure');
            return m === 'setProperty' ? p.setProperty(a, b) : m === 'getProperties' ? p.getProperties() : p[m](a);
          };
        });
        return o;
      };
    }
    var r;
    try { solarProps_ = failing('setProperty', 'SOLAR_REC_'); r = post(copy(full, { price: 166 })); } finally { solarProps_ = real; }
    check('a failed registry write is reported', r.ok === false && /record_not_registered/.test(r.error), r.error);
    check('and the row is not verified', row('ZZ-TEST').status !== 'verified', row('ZZ-TEST').status);
    var reply;
    try { solarProps_ = failing('getProperties'); reply = JSON.parse(handleSolarRead_({ secret: secret }).getContent()); } finally { solarProps_ = real; }
    check('unreadable properties fail the evidence read', reply.ok === false && reply.items === undefined, reply.error);
    check('saving again recovers', post(full).ok === true && row('ZZ-TEST').status === 'verified' && holds().length === 0);
  });
  step('quarantine', function () {
    var realHash = solarHash_, realRestore = solarRestore_, n = 0;
    solarHash_ = function (r) { n++; return n >= 3 ? 'forced-' + n : realHash(r); };
    solarRestore_ = function () { return 'forced restore failure'; };
    var r; try { r = post(copy(full, { price: 140 })); } finally { solarHash_ = realHash; solarRestore_ = realRestore; }
    check('quarantine confirmed on the real sheet', r.ok === false && r.sheetState === 'quarantined', r.error + ' / ' + r.sheetState);
    check('quarantined row is not verified', row('ZZ-TEST').status !== 'verified', row('ZZ-TEST').status);
    check('quarantined row refuses a re-save', post(full).ok === false);
    check('quarantine keeps the hold marker', holds().length === 1);
    var d = post({ action: 'solar-delete-v2', category: 'Panels', name: 'ZZ-TEST', cleanup: true });
    check('recovery: cleanup delete, then a new save verifies', d.ok === true && post(full).ok === true && row('ZZ-TEST').status === 'verified', d.error);
  });
  step('hold marker', function () {
    props.setProperty('SOLAR_HOLD_panels|zz-test', 'selftest');   // as left by an interrupted execution
    check('held row is unconfirmed', row('ZZ-TEST').status === 'unconfirmed', row('ZZ-TEST').status);
    check('complete re-save releases the hold', post(full).ok === true && holds().length === 0);
  });
  step('replay of an older or deleted version', function () {
    var whole = sh.getRange(2, 1, 1, 15), old = whole.getValues();
    check('new price saved', post(copy(full, { price: 155 })).ok === true);
    whole.setValues(old); SpreadsheetApp.flush();   // what restoring from version history does
    check('older signed row put back is superseded', row('ZZ-TEST').status === 'superseded', row('ZZ-TEST').status);
    check('saving again makes it verified', post(full).ok === true && row('ZZ-TEST').status === 'verified');
    var last = whole.getValues();
    check('delete', post({ action: 'solar-delete-v2', category: 'Panels', name: 'ZZ-TEST' }).ok === true);
    sh.insertRowBefore(2); sh.getRange(2, 1, 1, 15).setNumberFormat('@'); sh.getRange(2, 1, 1, 15).setValues(last); SpreadsheetApp.flush();
    check('deleted row put back is not verified', row('ZZ-TEST').status === 'superseded', row('ZZ-TEST').status);
    check('saving again verifies it', post(full).ok === true && row('ZZ-TEST').status === 'verified');
  });
  step('duplicate rows', function () {
    sh.insertRowAfter(sh.getLastRow());
    var last = sh.getLastRow() + 1;
    sh.getRange(2, 1, 1, 15).copyTo(sh.getRange(last, 1, 1, 15));
    check('two rows with one identity are never verified', row('ZZ-TEST').status === 'duplicate', row('ZZ-TEST').status);
    check('write to a duplicated record is refused', post(full).ok === false);
    sh.deleteRow(last);
    check('removing the copy restores verified', row('ZZ-TEST').status === 'verified', row('ZZ-TEST').status);
  });
  step('authorization', function () {
    var w = JSON.parse(handleSolarPost_(copy(full, { secret: 'wrong' })).getContent());
    check('write refused without the credential', w.ok === false && w.error === 'Unauthorized.');
    var no = JSON.parse(handleSolarRead_({ secret: 'wrong' }).getContent());
    var yes = JSON.parse(handleSolarRead_({ secret: props.getProperty('FUEL_API_SECRET') }).getContent());
    check('read refused without the credential', no.ok === false && no.items === undefined);
    check('read allowed with the credential', yes.ok === true && yes.items.length === 2);
  });
  step('unit that looks like a date', function () {
    var r = post(copy(full, { name: 'ZZ-UNIT', unit: '1-2' }));
    check('unit "1-2" stays text', r.ok === true && row('ZZ-UNIT').unit === '1-2', r.error);
    post({ action: 'solar-delete-v2', category: 'Panels', name: 'ZZ-UNIT' });
  });
  step('registry maintenance', function () {
    props.setProperty('SOLAR_REC_panels|zz-orphan', 'x');
    var n = solarPruneRegistry();
    check('prune removes only entries without a row', n === 1 && row('ZZ-TEST').status === 'verified', 'removed ' + n);
  });
  step('lock', function () {
    var a = LockService.getScriptLock(), b = LockService.getScriptLock();
    check('script lock can be taken', a.tryLock(1000));
    check('a second Lock object in the same execution is not blocked', b.tryLock(1000));
    a.releaseLock();
  });
  step('delete', function () {
    var r = post({ action: 'solar-delete', category: 'Panels', name: 'ZZ-TEST' });
    check('delete without -v2 refuses a verified row', r.ok === false && !!row('ZZ-TEST'), r.error);
    r = post({ action: 'solar-delete-v2', category: 'Panels', name: 'ZZ-TEST' });
    check('v2 delete removes exactly that row', r.ok === true && !row('ZZ-TEST') && !!row('Legacy'), r.error);
  });

  selftestClearState_(props);
  lines.push((fails ? 'FAILED ' + fails + ' check(s)' : 'ALL CHECKS PASSED') + '. Delete this spreadsheet: ' + ss.getUrl());
  Logger.log(lines.join('\n'));
  return lines.join('\n');
}
