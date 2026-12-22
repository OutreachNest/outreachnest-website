/**
 * OutreachNest Apps Script v40 (revision 2) — SOLAR SECTION ONLY (patch for the project "OutreachNest Fuel Rates").
 * NOT DEPLOYED. Keep the current deployment version as rollback (deploy this as a NEW version of the SAME deployment).
 *
 * Owner steps in the live project (do NOT paste the repository Code.gs over it):
 *  1. Replace readAllSolarRows_ and handleSolarPost_ with everything below.
 *  2. In doPost, extend the one solar routing condition so it also matches 'solar-upsert-v2' and 'solar-delete-v2':
 *       if (/^solar-(upsert|delete)(-v2)?$/.test(body.action)) { return handleSolarPost_(body); }
 *     If step 2 is missed, v2 requests stop at the fuel path's date check and write nothing.
 *  3. Run setupSolarColumnsV40 once.
 *
 * Sheet "Solar Prices" columns:
 *  A Category | B Name | C Price | D Unit | E UpdatedAt            (unchanged)
 *  F Brand | G Model | H Specs | I Source | J SourceCount | K LastVerified (yyyy-mm-dd TEXT) | L VerifiedBy | M Status | N GSTTreatment | O VerifiedHash
 * VerifiedHash signs A–D and F–N with the script secret. A verified row whose cells no longer match it is read as status "modified".
 * Legacy rows keep A–E only and stay unverified until re-entered with evidence.
 */
var SOLAR_SCHEMA_ = 2;
var SOLAR_NCOL_ = 15;
var SOLAR_COLS_ = ['Category','Name','Price','Unit','UpdatedAt','Brand','Model','Specs','Source','SourceCount','LastVerified','VerifiedBy','Status','GSTTreatment','VerifiedHash'];
var SOLAR_GST_ = ['inclusive','exclusive','unknown'];

function setupSolarColumnsV40() {            // owner runs once from the editor; writes ONLY header cells F1:O1 (never data rows)
  var sh = getSolarSheet_();
  for (var c = 6; c <= SOLAR_NCOL_; c++) {
    var cell = sh.getRange(1, c);
    if (String(cell.getValue() || '').trim() === '') cell.setValue(SOLAR_COLS_[c - 1]);
    else if (String(cell.getValue()).trim() !== SOLAR_COLS_[c - 1]) throw new Error('Header mismatch in column ' + c + ' — stop.');
  }
}

function solarIsoDate_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v)) return Utilities.formatDate(v, 'Asia/Karachi', 'yyyy-MM-dd');
  return String(v || '').trim();
}

function solarCell_(v) { return String(v === undefined || v === null ? '' : v).trim(); }

// Signature over one row's cells (array A..O). UpdatedAt (E) is not signed: Sheets may re-type it as a date.
function solarHash_(r) {
  var parts = [solarCell_(r[0]), solarCell_(r[1]), String(Number(r[2])), solarCell_(r[3]), solarCell_(r[5]), solarCell_(r[6]), solarCell_(r[7]),
               solarCell_(r[8]), String(Number(r[9])), solarIsoDate_(r[10]), solarCell_(r[11]), solarCell_(r[12]), solarCell_(r[13])];
  return Utilities.base64Encode(Utilities.computeHmacSha256Signature('solar-evidence-v1' + JSON.stringify(parts), getSecret_(), Utilities.Charset.UTF_8));
}

function readAllSolarRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var ncol = Math.min(Math.max(sheet.getLastColumn(), 5), SOLAR_NCOL_);
  var data = sheet.getRange(2, 1, last - 1, ncol).getValues();
  var rows = [];
  for (var i = 0; i < data.length; i++) {
    var r = data[i];
    var cat = solarCell_(r[0]), name = solarCell_(r[1]);
    if (!cat && !name) continue;
    var price = parseFloat(r[2]);
    var status = solarCell_(r[12]);
    if (status.toLowerCase() === 'verified') {
      var ok = false;
      try { ok = solarCell_(r[14]) !== '' && solarCell_(r[14]) === solarHash_(r); } catch (e) { ok = false; }
      if (!ok) status = 'modified';
    }
    rows.push({
      sheetRow: i + 2, category: cat, name: name,
      price: isNaN(price) ? 0 : price,
      unit: solarCell_(r[3]), updatedAt: String(r[4] || '').trim(),
      brand: solarCell_(r[5]), model: solarCell_(r[6]), specs: solarCell_(r[7]),
      source: solarCell_(r[8]), sourceCount: solarCell_(r[9]),
      lastVerified: solarIsoDate_(r[10]), verifiedBy: solarCell_(r[11]),
      status: status, gstTreatment: solarCell_(r[13]), solarSchema: SOLAR_SCHEMA_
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

function solarKey_(cat, name) { return (String(cat) + '|' + String(name)).replace(/\s+/g, ' ').trim().toLowerCase(); }

function solarReply_(o) { o.solarSchema = SOLAR_SCHEMA_; return jsonOut_(o); }

function handleSolarPost_(body) {
  try { return handleSolarWrite_(body); }
  catch (e) { return solarReply_({ ok: false, error: e.message }); }
}

function handleSolarWrite_(body) {
  var sheet = getSolarSheet_();
  var rows = readAllSolarRows_(sheet);
  var isDelete = body.action === 'solar-delete' || body.action === 'solar-delete-v2';
  var cat = validSolarCategory_(body.category), name = validSolarName_(body.name);
  var key = solarKey_(cat, name);
  var existing = rows.filter(function (r) { return solarKey_(r.category, r.name) === key; });
  if (existing.length > 1) {   // never guess which row was meant; the owner resolves it in the Sheet
    return solarReply_({ ok: false, error: 'duplicate_record: ' + existing.length + ' rows match (' + existing.map(function (r) { return r.sheetRow; }).join(', ') + ').' });
  }

  if (isDelete) {
    if (existing.length === 0) return solarReply_({ ok: false, error: 'No item found: "' + cat + ' / ' + name + '".' });
    sheet.deleteRow(existing[0].sheetRow);
    SpreadsheetApp.flush();
    return solarReply_({ ok: true, action: 'solar-deleted', category: cat, name: name, rowsDeleted: 1 });
  }

  var price = validSolarPrice_(body.price);
  var unit = String(body.unit || 'per unit').trim().substring(0, 50);
  var full = body.brand !== undefined && body.brand !== null;
  var now = todayStr_();
  var values = [cat, name, price, unit, now];
  if (full) {                                                 // evidence record: every field mandatory, nothing defaulted
    if (String(body.status) !== 'verified') throw new Error('status must be "verified".');
    if (SOLAR_GST_.indexOf(String(body.gstTreatment)) < 0) throw new Error('Invalid gstTreatment.');
    var sc = Number(body.sourceCount);
    if (!(sc >= 1 && sc <= 5 && Math.floor(sc) === sc)) throw new Error('Invalid sourceCount.');
    var lv = String(body.lastVerified || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lv)) throw new Error('Invalid lastVerified.');
    values = values.concat([validSolarText_(body.brand, 'brand', 50), validSolarText_(body.model, 'model', 80), validSolarText_(body.specs, 'specs', 120),
      validSolarText_(body.source, 'source', 160), sc, lv, validSolarText_(body.verifiedBy, 'verifiedBy', 60), 'verified', String(body.gstTreatment)]);
    values.push(solarHash_(values));
  }

  var old = existing[0];
  if (old) {
    var hasEvidence = !!(old.brand || old.model || old.source || old.status);
    if (hasEvidence && !full) return solarReply_({ ok: false, error: 'evidence_required: this row has verification data; send the full record.' });
    if (hasEvidence && (solarKey_(old.brand, old.model) !== solarKey_(values[5], values[6])))
      return solarReply_({ ok: false, error: 'identity_conflict: same name but different brand/model.' });
  }

  var sheetRow, previous = null, width = values.length;
  if (old) { sheetRow = old.sheetRow; previous = sheet.getRange(sheetRow, 1, 1, width).getValues(); }
  else { sheet.insertRowBefore(2); sheetRow = 2; }

  var good = false, saved;
  try {
    if (full) {   // text columns stay text, so Sheets cannot turn a spec such as 1/2 into a date
      [2, 6, 7, 8, 9, 11, 12, 13, 14, 15].forEach(function (c) { sheet.getRange(sheetRow, c).setNumberFormat('@'); });
    }
    sheet.getRange(sheetRow, 1, 1, width).setValues([values]);      // one call: price and evidence are written together
    SpreadsheetApp.flush();
    saved = sheet.getRange(sheetRow, 1, 1, width).getValues()[0];
    good = Math.abs(parseFloat(saved[2]) - price) <= 0.01 && (!full || (solarCell_(saved[14]) === values[14] && solarHash_(saved) === values[14]));
  } finally {
    if (!good) {   // put the sheet back as it was; a half-written row also fails the signature check
      if (previous) sheet.getRange(sheetRow, 1, 1, width).setValues(previous); else sheet.deleteRow(sheetRow);
      SpreadsheetApp.flush();
    }
  }
  if (!good) return solarReply_({ ok: false, error: 'write_not_verified: previous values restored.' });
  return solarReply_({ ok: true, action: old ? 'solar-updated' : 'solar-inserted', sheetRow: sheetRow, evidence: full,
    written: { category: String(saved[0]), name: String(saved[1]), price: parseFloat(saved[2]), unit: String(saved[3]), updatedAt: String(saved[4]) } });
}
