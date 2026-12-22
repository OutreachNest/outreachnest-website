/**
 * REAL Google Sheets self-test for the Solar patch. NOT part of the production patch.
 *
 * ONLY for a NEW, EMPTY, standalone Apps Script project. NEVER paste this into "OutreachNest Fuel Rates":
 * it defines getSolarSheet_ and would override the live one.
 *
 * Setup: script.google.com > New project; add this file and ../apps_script_v40_solar.gs as a second file;
 * set the project time zone to Asia/Karachi; run runSolarSheetSelfTest; read the log; then delete the
 * spreadsheet it created and the project. No values need to be typed: the test keys are generated here.
 */
var SELFTEST_SHEET_ = null;

function getSolarSheet_() { if (!SELFTEST_SHEET_) throw new Error('self-test sheet not created'); return SELFTEST_SHEET_; }
function jsonOut_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function todayStr_() { return Utilities.formatDate(new Date(), SELFTEST_SHEET_.getParent().getSpreadsheetTimeZone(), 'd MMM yyyy'); }
function validSolarCategory_(v) { var s = String(v || '').trim(); if (!s || s.length > 50) throw new Error('Invalid category.'); return s; }
function validSolarName_(v) { var s = String(v || '').trim(); if (!s || s.length > 100) throw new Error('Invalid name.'); return s; }
function validSolarPrice_(v) { var n = parseFloat(v); if (!(n >= 1 && n <= 10000000)) throw new Error('Invalid price.'); return n; }

function runSolarSheetSelfTest() {
  var props = PropertiesService.getScriptProperties();
  ['FUEL_API_SECRET', 'SOLAR_SIGNING_SECRET'].forEach(function (k) {
    var v = props.getProperty(k);
    if (v && v.indexOf('SELFTEST-') !== 0) throw new Error('This project already has a real ' + k + '. Stop: use a new empty project.');
    if (!v) props.setProperty(k, 'SELFTEST-' + Utilities.getUuid() + Utilities.getUuid());
  });
  var ss = SpreadsheetApp.create('ZZ Solar self-test ' + new Date().toISOString());
  ss.setSpreadsheetTimeZone('Asia/Karachi');
  var sh = SELFTEST_SHEET_ = ss.getSheets()[0];
  sh.getRange(1, 1, 1, 5).setValues([['Category', 'Name', 'Price', 'Unit', 'UpdatedAt']]);
  sh.getRange(2, 1, 1, 5).setValues([['Panels', 'Legacy', 28000, 'per panel', '3 Dec 2026']]);

  var lines = [], fails = 0;
  function check(name, ok, detail) { if (!ok) fails++; lines.push((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); }
  function info(name, detail) { lines.push('INFO ' + name + '  [' + detail + ']'); }
  function type(v) { return Object.prototype.toString.call(v).slice(8, -1); }
  function post(b) { return JSON.parse(handleSolarPost_(b).getContent()); }
  function row(name) { return readSolarRowsFull_(sh).filter(function (r) { return r.name === name; })[0]; }
  function holds() { return Object.keys(props.getProperties()).filter(function (k) { return k.indexOf('SOLAR_HOLD_') === 0; }); }
  function step(name, fn) { try { fn(); } catch (e) { check(name, false, 'threw: ' + e.message); } }
  var four = { action: 'solar-upsert-v2', category: 'Panels', name: 'ZZ-TEST', price: 100, unit: 'per panel' };
  var full = { action: 'solar-upsert-v2', category: 'Panels', name: 'ZZ-TEST', price: 100, unit: 'per panel', brand: 'ZZ', model: '1/2', specs: '00550', source: 'Test only',
    sourceCount: 1, lastVerified: '2026-12-20', status: 'verified', gstTreatment: 'unknown', verifiedBy: 'Tester' };
  function copy(o, extra) { var c = {}; Object.keys(o).forEach(function (k) { c[k] = o[k]; }); Object.keys(extra).forEach(function (k) { c[k] = extra[k]; }); return c; }

  step('columns', function () {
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
  step('quarantine', function () {
    var realHash = solarHash_, realRestore = solarRestore_, n = 0;
    solarHash_ = function (r) { n++; return n >= 3 ? 'forced-' + n : realHash(r); };
    solarRestore_ = function () { return 'forced restore failure'; };
    var r; try { r = post(copy(full, { price: 140 })); } finally { solarHash_ = realHash; solarRestore_ = realRestore; }
    check('quarantine confirmed on the real sheet', r.ok === false && r.sheetState === 'quarantined', r.error + ' / ' + r.sheetState);
    check('quarantined row is not verified', row('ZZ-TEST').status !== 'verified', row('ZZ-TEST').status);
    check('quarantined row refuses a re-save', post(full).ok === false);
    var d = post({ action: 'solar-delete-v2', category: 'Panels', name: 'ZZ-TEST', cleanup: true });
    check('recovery: cleanup delete, then a new save verifies', d.ok === true && post(full).ok === true && row('ZZ-TEST').status === 'verified', d.error);
  });
  step('hold marker', function () {
    props.setProperty('SOLAR_HOLD_panels|zz-test', 'selftest');   // as left by an interrupted execution
    check('held row is unconfirmed', row('ZZ-TEST').status === 'unconfirmed', row('ZZ-TEST').status);
    check('complete re-save releases the hold', post(full).ok === true && holds().length === 0);
  });
  step('authorization', function () {
    var no = JSON.parse(handleSolarRead_({ secret: 'wrong' }).getContent());
    var yes = JSON.parse(handleSolarRead_({ secret: props.getProperty('FUEL_API_SECRET') }).getContent());
    check('read refused without the credential', no.ok === false && no.items === undefined);
    check('read allowed with the credential', yes.ok === true && yes.items.length === 2);
  });
  step('lock', function () {
    var lock = LockService.getScriptLock(); check('script lock can be taken', lock.tryLock(1000)); lock.releaseLock();
  });
  step('delete', function () {
    var r = post({ action: 'solar-delete', category: 'Panels', name: 'ZZ-TEST' });
    check('delete without -v2 refuses a verified row', r.ok === false && !!row('ZZ-TEST'), r.error);
    r = post({ action: 'solar-delete-v2', category: 'Panels', name: 'ZZ-TEST' });
    check('v2 delete removes exactly that row', r.ok === true && !row('ZZ-TEST') && !!row('Legacy'), r.error);
  });

  holds().forEach(function (k) { props.deleteProperty(k); });
  lines.push((fails ? 'FAILED ' + fails + ' check(s)' : 'ALL CHECKS PASSED') + '. Delete this spreadsheet: ' + ss.getUrl());
  Logger.log(lines.join('\n'));
  return lines.join('\n');
}
