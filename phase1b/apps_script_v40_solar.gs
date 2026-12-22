/**
 * OutreachNest Apps Script v40 — SOLAR SECTION ONLY (patch for the project "OutreachNest Fuel Rates").
 * NOT DEPLOYED. v39 stays untouched as rollback (deploy v40 as a NEW version; roll back by re-pointing the deployment to v39).
 *
 * Replaces in v39: readAllSolarRows_  and  handleSolarPost_  (all other functions unchanged).
 * Adds: SOLAR_COLS_, setupSolarColumnsV40 (run once by the owner, idempotent, headers only).
 *
 * Sheet "Solar Prices" columns:
 *  A Category | B Name | C Price | D Unit | E UpdatedAt            (v39, unchanged)
 *  F Brand | G Model | H Specs | I Source | J SourceCount | K LastVerified (yyyy-mm-dd TEXT) | L VerifiedBy | M Status | N GSTTreatment
 * Legacy 9 rows keep columns A–E; F–N stay blank, so they remain "unverified" (hidden on the board) until replaced.
 * Full-record mode is entered only when body.brand is present; otherwise columns A–E are written as in v39 and any old verification in F–N is cleared.
 */
var SOLAR_COLS_ = ['Category','Name','Price','Unit','UpdatedAt','Brand','Model','Specs','Source','SourceCount','LastVerified','VerifiedBy','Status','GSTTreatment'];
var SOLAR_GST_ = ['inclusive','exclusive','unknown'];

function setupSolarColumnsV40() {            // owner runs once from the editor; writes ONLY header cells F1:N1 (never data rows)
  var sh = getSolarSheet_();
  for (var c = 6; c <= 14; c++) {
    var cell = sh.getRange(1, c);
    if (String(cell.getValue() || '').trim() === '') cell.setValue(SOLAR_COLS_[c - 1]);
    else if (String(cell.getValue()).trim() !== SOLAR_COLS_[c - 1]) throw new Error('Header mismatch in column ' + c + ' — stop.');
  }
  sh.getRange(2, 11, Math.max(sh.getMaxRows() - 1, 1), 1).setNumberFormat('@');   // LastVerified as plain text (ISO date stays a string)
}

function solarIsoDate_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v)) return Utilities.formatDate(v, 'Asia/Karachi', 'yyyy-MM-dd');
  return String(v || '').trim();
}

function readAllSolarRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var ncol = Math.min(Math.max(sheet.getLastColumn(), 5), 14);
  var data = sheet.getRange(2, 1, last - 1, ncol).getValues();
  var rows = [];
  for (var i = 0; i < data.length; i++) {
    var r = data[i];
    var cat = String(r[0] || '').trim(), name = String(r[1] || '').trim();
    if (!cat && !name) continue;
    var price = parseFloat(r[2]);
    rows.push({
      sheetRow: i + 2, category: cat, name: name,
      price: isNaN(price) ? 0 : price,
      unit: String(r[3] || '').trim(), updatedAt: String(r[4] || '').trim(),
      brand: String(r[5] || '').trim(), model: String(r[6] || '').trim(), specs: String(r[7] || '').trim(),
      source: String(r[8] || '').trim(), sourceCount: r[9] === '' || r[9] === undefined ? '' : String(r[9]).trim(),
      lastVerified: solarIsoDate_(r[10]), verifiedBy: String(r[11] || '').trim(),
      status: String(r[12] || '').trim(), gstTreatment: String(r[13] || '').trim()
    });
  }
  return rows;
}

function validSolarText_(v, field, max) {
  var s = String(v === undefined || v === null ? '' : v).trim();
  if (!s) throw new Error('Missing field: ' + field + '.');
  if (s.length > max) throw new Error(field + ' too long (max ' + max + ').');
  if (/^[=+\-@]/.test(s) || /[\u0000-\u001f]/.test(s)) throw new Error('Invalid ' + field + '.');   // formula-injection / control chars
  return s;
}

function handleSolarPost_(body) {
  var sheet = getSolarSheet_();
  var rows = readAllSolarRows_(sheet);
  var now = todayStr_();

  if (body.action === 'solar-delete') {                       // unchanged from v39
    var delCat = validSolarCategory_(body.category), delName = validSolarName_(body.name);
    var toDelete = rows.filter(function (r) { return r.category.toLowerCase() === delCat.toLowerCase() && r.name.toLowerCase() === delName.toLowerCase(); });
    if (toDelete.length === 0) return jsonOut_({ ok: false, error: 'No item found: "' + delCat + ' / ' + delName + '".' });
    toDelete.sort(function (a, b) { return b.sheetRow - a.sheetRow; });
    toDelete.forEach(function (r) { sheet.deleteRow(r.sheetRow); });
    SpreadsheetApp.flush();
    return jsonOut_({ ok: true, action: 'solar-deleted', category: delCat, name: delName, rowsDeleted: toDelete.length });
  }

  var cat = validSolarCategory_(body.category), name = validSolarName_(body.name);
  var price = validSolarPrice_(body.price);
  var unit = String(body.unit || 'per unit').trim().substring(0, 50);
  var full = body.brand !== undefined && body.brand !== null;
  var rec = null;
  if (full) {                                                 // evidence record: every field mandatory, nothing defaulted
    if (String(body.status) !== 'verified') throw new Error('status must be "verified".');
    if (SOLAR_GST_.indexOf(String(body.gstTreatment)) < 0) throw new Error('Invalid gstTreatment.');
    var sc = Number(body.sourceCount);
    if (!(sc >= 1 && sc <= 5 && Math.floor(sc) === sc)) throw new Error('Invalid sourceCount.');
    var lv = String(body.lastVerified || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lv)) throw new Error('Invalid lastVerified.');
    rec = [validSolarText_(body.brand, 'brand', 50), validSolarText_(body.model, 'model', 80), validSolarText_(body.specs, 'specs', 120),
           validSolarText_(body.source, 'source', 160), sc, lv, validSolarText_(body.verifiedBy, 'verifiedBy', 60), 'verified', String(body.gstTreatment)];
  }

  var existing = rows.filter(function (r) { return r.category.toLowerCase() === cat.toLowerCase() && r.name.toLowerCase() === name.toLowerCase(); });
  var action, sheetRow;
  if (existing.length > 0) { sheetRow = existing[0].sheetRow; action = 'solar-updated'; }
  else { sheet.insertRowBefore(2); sheetRow = 2; action = 'solar-inserted'; }
  sheet.getRange(sheetRow, 1, 1, 5).setValues([[cat, name, price, unit, now]]);
  if (full) {
    sheet.getRange(sheetRow, 11).setNumberFormat('@');
    sheet.getRange(sheetRow, 6, 1, 9).setValues([rec]);
  } else if (existing.length > 0 && String(existing[0].status || '') !== '') {
    sheet.getRange(sheetRow, 6, 1, 9).setValues([['', '', '', '', '', '', '', '', '']]);   // new price has no evidence: drop the old verification
  }
  SpreadsheetApp.flush();

  var saved = sheet.getRange(sheetRow, 1, 1, full ? 14 : 5).getValues()[0];
  var sPrice = parseFloat(saved[2]);
  if (Math.abs(sPrice - price) > 0.01) return jsonOut_({ ok: false, error: 'Write verification failed for price.' });
  if (full && (String(saved[5]) !== rec[0] || String(saved[12]) !== 'verified' || String(saved[13]) !== rec[8] || solarIsoDate_(saved[10]) !== rec[5]))
    return jsonOut_({ ok: false, error: 'Write verification failed for evidence fields.' });
  return jsonOut_({ ok: true, action: action, sheetRow: sheetRow, evidence: full,
    written: { category: String(saved[0]), name: String(saved[1]), price: sPrice, unit: String(saved[3]), updatedAt: String(saved[4]) } });
}
