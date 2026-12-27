/**
 * OutreachNest Apps Script v40 (revision 13) — SOLAR SECTION ONLY (patch for the project "OutreachNest Fuel Rates").
 * NOT DEPLOYED. Keep the current deployment version as rollback (deploy this as a NEW version of the SAME deployment).
 *
 * Owner steps in the live project (do NOT paste the repository Code.gs over it):
 *  0. Project Settings > Script properties: add SOLAR_SIGNING_SECRET, a NEW random value of 32+ characters. It must differ from FUEL_API_SECRET.
 *     Without it nothing can be saved as verified and no row reads as verified.
 *  1. Replace readAllSolarRows_ and handleSolarPost_ with everything below.
 *     doGet stays as it is: ?type=solar keeps returning the six legacy fields, to anyone, whatever parameters are added.
 *  2. In doPost, add these two lines directly AFTER the line that parses the request into `body`. Change and remove nothing else:
 *       if (body && body.action === 'solar-read-v2') { return handleSolarRead_(body); }
 *       if (body && /^solar-(upsert|delete)(-v2)?$/.test(body.action)) { return handleSolarPost_(body); }
 *     Both handlers check FUEL_API_SECRET and take the script lock themselves, so they do not depend on where doPost does either.
 *     The old solar route further down becomes unreachable. All other actions continue exactly as before.
 *     If the lines are missed: v2 writes are rejected (nothing written) and nothing is published as verified.
 *  3. Run setupSolarColumnsV40 once.
 *
 * Row states (decided from columns F–O):
 *   legacy        F–O all empty. Four-field update, full update and normal delete allowed.
 *   verified      signature matches. Full update and normal delete allowed.
 *   modified      was signed or says "verified" but the signature does not match. Full update (re-verification) or cleanup delete only.
 *   incomplete    something in F–O, never signed. No update; cleanup delete only (or fix it in the Sheet).
 *   unverifiable  claims verification but SOLAR_SIGNING_SECRET is missing. No delete until the property is restored.
 *
 * Hold marker: before a full write the script records SOLAR_HOLD_<category|name> in Script Properties and removes it only after a
 * confirmed save, confirmed restoration or confirmed quarantine. A held row is never reported as verified (status "unconfirmed").
 * A complete, confirmed re-save of the record, or deleting it, releases a left-over hold.
 * Locking: every solar write, delete and evidence read runs under the script lock, so a reader never sees a row mid-write.
 * The hold marker covers what a lock cannot: an execution that is killed. It stays after a quarantine until the row is deleted or re-saved.
 * Two rows with the same category+name are reported as "duplicate", never as verified.
 * Replay protection: a signature only proves that a row was once saved. The registry (script property SOLAR_REC_<category|name>)
 * holds the signature of the CURRENT saved version; an older or deleted version put back (e.g. from version history) is "superseded".
 * Delete actions without "-v2" (the Worker on main) can only delete legacy rows.
 *
 * Hand edits: the script lock only serialises script executions. It does not stop a person, or another tool, editing the Sheet.
 * The script checks a row's identity immediately before writing, restoring or deleting it, which narrows but cannot close the gap
 * between that check and the change. Do not edit the tab while the editor is in use.
 *
 * Writes are NOT a transaction: Google Sheets has none. A write is read back and, on failure, the previous cells are put back.
 * If the script is stopped between those steps (time limit, outage), a row can stay partly written; its signature then fails.
 *
 * Sheet "Solar Prices" columns:
 *  A Category | B Name | C Price | D Unit | E UpdatedAt            (unchanged)
 *  F Brand | G Model | H Specs | I Source | J SourceCount | K LastVerified (yyyy-mm-dd TEXT) | L VerifiedBy | M Status | N GSTTreatment | O VerifiedHash
 * VerifiedHash signs A–N (including the UpdatedAt day) with SOLAR_SIGNING_SECRET. A verified row whose cells no longer match it reads as "modified".
 * Legacy rows keep A–E only and stay unverified until re-entered with evidence.
 */
var SOLAR_SCHEMA_ = 2;
var SOLAR_NCOL_ = 15;
var SOLAR_COLS_ = ['Category','Name','Price','Unit','UpdatedAt','Brand','Model','Specs','Source','SourceCount','LastVerified','VerifiedBy','Status','GSTTreatment','VerifiedHash'];
var SOLAR_GST_ = ['inclusive','exclusive','unknown'];

// The one place the script reaches Script Properties (the self-test replaces it to inject failures).
function solarProps_() { return PropertiesService.getScriptProperties(); }

function setupSolarColumnsV40() {            // owner runs once from the editor; writes ONLY header cells F1:O1 (never data rows)
  var sh = getSolarSheet_();
  if (!solarSigningSecret_()) throw new Error('Add the SOLAR_SIGNING_SECRET script property (32+ characters, not the fuel secret) first.');
  if (sh.getMaxColumns() < SOLAR_NCOL_) sh.insertColumnsAfter(sh.getMaxColumns(), SOLAR_NCOL_ - sh.getMaxColumns());
  var last = sh.getLastRow(), blank = [];
  for (var c = 6; c <= SOLAR_NCOL_; c++) {             // check every column before writing any header
    var head = String(sh.getRange(1, c).getValue() || '').trim();
    if (head === '') {
      if (last > 1 && sh.getRange(2, c, last - 1, 1).getValues().some(function (r) { return solarCell_(r[0]) !== ''; }))
        throw new Error('Column ' + c + ' has data but no header — move it away first.');
      blank.push(c);
    } else if (head !== SOLAR_COLS_[c - 1]) throw new Error('Header mismatch in column ' + c + ' — stop.');
  }
  blank.forEach(function (col) { sh.getRange(1, col).setValue(SOLAR_COLS_[col - 1]); });
}

function solarIsoDate_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v)) return Utilities.formatDate(v, 'Asia/Karachi', 'yyyy-MM-dd');
  return String(v || '').trim();
}

function solarCell_(v) { return String(v === undefined || v === null ? '' : v).trim(); }

// Dedicated signing key, separate from the API secret. Returns '' when unusable, so every caller fails closed. Never log it.
function solarSigningSecret_() {
  var p = solarProps_();
  var k = String(p.getProperty('SOLAR_SIGNING_SECRET') || '');
  return (k.length >= 32 && k !== p.getProperty('FUEL_API_SECRET')) ? k : '';
}

// The day in column E, the same whether Sheets holds it as text ("23 Dec 2026") or as a date value.
function solarDay_(v) {
  var s = solarIsoDate_(v);
  var m = /^(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})$/.exec(s);
  var mon = m ? 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(m[2].toLowerCase()) : -1;
  return mon < 0 ? s : m[3] + '-' + ('0' + (mon + 1)).slice(-2) + '-' + ('0' + m[1]).slice(-2);
}

// Signature over one row's cells (array A..N).
function solarHash_(r) {
  var key = solarSigningSecret_();
  if (!key) throw new Error('signing_secret_missing: SOLAR_SIGNING_SECRET is not set.');
  var parts = [solarCell_(r[0]), solarCell_(r[1]), String(Number(r[2])), solarCell_(r[3]), solarDay_(r[4]), solarCell_(r[5]), solarCell_(r[6]), solarCell_(r[7]),
               solarCell_(r[8]), String(Number(r[9])), solarIsoDate_(r[10]), solarCell_(r[11]), solarCell_(r[12]), solarCell_(r[13])];
  return Utilities.base64Encode(Utilities.computeHmacSha256Signature('solar-evidence-v2' + JSON.stringify(parts), key, Utilities.Charset.UTF_8));
}

// r = array A..O (shorter rows are treated as empty on the right).
function solarRowState_(r) {
  var extra = false;
  for (var c = 5; c < SOLAR_NCOL_; c++) if (solarCell_(r[c]) !== '') extra = true;
  if (!extra) return 'legacy';
  var claims = solarCell_(r[12]).toLowerCase() === 'verified';
  if (!claims && solarCell_(r[14]) === '') return 'incomplete';
  if (!solarSigningSecret_()) return 'unverifiable';
  return (claims && solarCell_(r[14]) === solarHash_(r)) ? 'verified' : 'modified';
}

function solarHoldKey_(key) { return 'SOLAR_HOLD_' + key; }
function solarRecKey_(key) { return 'SOLAR_REC_' + key; }

// Forget the registered version, so no copy of this record can read as verified. False when it could not be removed.
function solarUnregister_(key) {
  try { solarProps_().deleteProperty(solarRecKey_(key)); return true; } catch (e) { return false; }
}

// All hold markers, or null when they cannot be read (callers then treat every row as held).
function solarHolds_() {
  try { return solarProps_().getProperties(); } catch (e) { return null; }
}

function solarRelease_(key) {
  try { solarProps_().deleteProperty(solarHoldKey_(key)); return true; } catch (e) { return false; }
}

// Default reader: exactly the fields the production reader returns today, so a Worker that does not filter cannot publish evidence.
// It never touches Script Properties, so the legacy public route keeps working when they are unavailable.
function readAllSolarRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, 5).getValues().map(function (r, i) {
    var price = parseFloat(r[2]);
    return { sheetRow: i + 2, category: solarCell_(r[0]), name: solarCell_(r[1]), price: isNaN(price) ? 0 : price, unit: solarCell_(r[3]), updatedAt: String(r[4] || '').trim() };
  }).filter(function (r) { return r.category || r.name; });
}

// Full reader: the write handler and the authenticated read. Holds are sampled before AND after the cells are read, so a
// write that starts or finishes in between cannot slip through.
function readSolarRowsFull_(sheet, strict) {
  var holdsBefore = solarHolds_();
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var ncol = Math.min(Math.max(sheet.getLastColumn(), 5), SOLAR_NCOL_);
  var data = sheet.getRange(2, 1, last - 1, ncol).getValues();
  var holdsAfter = solarHolds_();
  // An evidence read must not answer "nothing is verified" just because the properties could not be read.
  if (strict && (!holdsBefore || !holdsAfter)) throw new Error('properties_unreadable');
  var rows = [], seen = {};
  data.forEach(function (r) { var k = '#' + solarKey_(solarCell_(r[0]), solarCell_(r[1])); seen[k] = (seen[k] || 0) + 1; });
  for (var i = 0; i < data.length; i++) {
    var r = data[i];
    var cat = solarCell_(r[0]), name = solarCell_(r[1]);
    if (!cat && !name) continue;
    var price = parseFloat(r[2]);
    var state = solarRowState_(r);
    if (state === 'verified' && (!holdsBefore || !holdsAfter || holdsBefore[solarHoldKey_(solarKey_(cat, name))] !== undefined || holdsAfter[solarHoldKey_(solarKey_(cat, name))] !== undefined)) state = 'unconfirmed';
    if (state === 'verified' && holdsAfter[solarRecKey_(solarKey_(cat, name))] !== solarCell_(r[14])) state = 'superseded';
    if ((state === 'verified' || state === 'unconfirmed') && seen['#' + solarKey_(cat, name)] > 1) state = 'duplicate';
    var status = state === 'legacy' ? '' : state === 'verified' ? solarCell_(r[12]) : state;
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

// Identity of a record: two parts, each normalised on its own. "|" and "\\" inside a part are escaped, so "a|b"+"c" is not "a"+"b|c".
// Look-alike spellings (Unicode forms, invisible characters, repeated spaces, letter case) are the same identity.
function solarKeyPart_(v) {
  var s = String(v === undefined || v === null ? '' : v);
  if (s.normalize) s = s.normalize('NFKC');
  return s.replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[\\|]/g, '\\$&');
}
function solarKey_(cat, name) { return solarKeyPart_(cat) + '|' + solarKeyPart_(name); }

function solarReply_(o) { o.solarSchema = SOLAR_SCHEMA_; return jsonOut_(o); }

// The API credential (never the signing secret). Constant-time; false when the property is unset.
function solarApiSecretOk_(given) {
  var want = String(solarProps_().getProperty('FUEL_API_SECRET') || '');
  if (!want || typeof given !== 'string' || given.length !== want.length) return false;
  var diff = 0;
  for (var i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

// Runs fn under the script lock. A caller that already holds it through another Lock object is unaffected: tryLock then has no effect.
function solarLocked_(waitMs, fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(waitMs)) return solarReply_({ ok: false, error: 'Server busy — lock timeout. Retry shortly.' });
  try { return fn(); } finally { lock.releaseLock(); }
}

// Full evidence rows, for the Worker only. POST, so the credential is never in a URL. Reads only.
function handleSolarRead_(body) {
  try {
    if (!body || !solarApiSecretOk_(body.secret)) return jsonOut_({ ok: false, error: 'Unauthorized.' });
    return solarLocked_(5000, solarReadLocked_);
  } catch (e) { return solarReply_({ ok: false, error: 'read_failed' }); }
}

function solarReadLocked_() {
    var rows = readSolarRowsFull_(getSolarSheet_(), true), groups = {};
    rows.forEach(function (r) {
      var cat = r.category || 'Other';
      (groups[cat] = groups[cat] || []).push({ name: r.name, price: r.price, unit: r.unit, updatedAt: r.updatedAt });
    });
    return solarReply_({ ok: true, count: rows.length, items: rows, groups: groups });
}

function handleSolarPost_(body) {
  try {
    if (!body || !solarApiSecretOk_(body.secret)) return jsonOut_({ ok: false, error: 'Unauthorized.' });
    return solarLocked_(10000, function () { return handleSolarWrite_(body); });
  }
  catch (e) { return solarReply_({ ok: false, error: e.message }); }
}

function handleSolarWrite_(body) {
  var sheet = getSolarSheet_();
  var rows = readSolarRowsFull_(sheet);
  var isDelete = body.action === 'solar-delete' || body.action === 'solar-delete-v2';
  var cat = validSolarCategory_(body.category), name = validSolarName_(body.name);
  var key = solarKey_(cat, name);
  var existing = rows.filter(function (r) { return solarKey_(r.category, r.name) === key; });
  if (existing.length > 1) {   // never guess which row was meant; the owner resolves it in the Sheet
    return solarReply_({ ok: false, error: 'duplicate_record: ' + existing.length + ' rows match (' + existing.map(function (r) { return r.sheetRow; }).join(', ') + ').' });
  }
  var old = existing[0];
  var ncol = Math.min(sheet.getMaxColumns(), SOLAR_NCOL_);
  var cells = old ? sheet.getRange(old.sheetRow, 1, 1, ncol).getValues()[0] : null;
  var state = old ? solarRowState_(cells) : 'none';

  if (isDelete) {
    if (!old) return solarReply_({ ok: false, error: 'No item found: "' + cat + ' / ' + name + '".' });
    var cleanup = body.cleanup === true;
    if (state === 'unverifiable') return solarReply_({ ok: false, error: 'signing_secret_missing: restore SOLAR_SIGNING_SECRET before deleting this row.' });
    var needsCleanup = state === 'modified' || state === 'incomplete';
    if (needsCleanup && !cleanup) return solarReply_({ ok: false, error: 'modified_row: this row is ' + state + '; only a cleanup delete removes it.' });
    if (!needsCleanup && cleanup) return solarReply_({ ok: false, error: 'cleanup_not_needed: this row is ' + state + '; use the normal delete.' });
    if (state !== 'legacy' && body.action !== 'solar-delete-v2') return solarReply_({ ok: false, error: 'legacy_action: this row is ' + state + '; delete it after the new Worker is deployed.' });
    // expectRev: the revision the editor was shown. A caller that sends none (the production-main Worker) keeps the earlier behaviour.
    if (body.expectRev === undefined) return solarDeleteRow_(sheet, old.sheetRow, cat, name, key, null);
    var changed = 'stale_record: the row changed after it was listed; nothing was deleted.';
    var kept = solarKeptCells_(sheet, old, key, body.expectRev, ncol);
    if (!kept) return solarReply_({ ok: false, error: changed });
    return solarDeleteRow_(sheet, old.sheetRow, cat, name, key, kept);
  }

  // Category move: the SAME row gets the new category in one write, so there is never a moment with two rows or none.
  var from = null;
  if (body.moveFrom !== undefined && body.moveFrom !== null) {
    var fromKey = solarKey_(validSolarCategory_(body.moveFrom), name);
    if (body.brand === undefined || body.brand === null || fromKey === key || body.expectRev === undefined) return solarReply_({ ok: false, error: 'invalid_move: a move needs a full record, another category and the revision that was shown.' });
    if (old) return solarReply_({ ok: false, error: 'record_exists: the target category already has this name; nothing was written.' });
    var source = rows.filter(function (r) { return solarKey_(r.category, r.name) === fromKey; });
    if (source.length > 1) return solarReply_({ ok: false, error: 'duplicate_record: ' + source.length + ' rows match the record to move.' });
    if (!source.length) return solarReply_({ ok: false, error: 'stale_record: the record to move is no longer there; nothing was written.' });
    old = source[0]; from = fromKey;
    state = solarRowState_(sheet.getRange(old.sheetRow, 1, 1, ncol).getValues()[0]);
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
    values.push(solarHash_(values));                          // throws before any write when the signing secret is missing
  }

  if (!old && [cat, name, unit].some(function (s) { return /^[=+\-@]/.test(s) || /[\u0000-\u001f]/.test(s); })) throw new Error('Invalid text in category, name or unit.');
  if (old) {
    if (!full && state !== 'legacy') return solarReply_({ ok: false, error: 'evidence_required: this row is ' + state + '; a four-field write is not allowed.' });
    if (full && state === 'incomplete' && !from) return solarReply_({ ok: false, error: 'unexpected_row_data: row ' + old.sheetRow + ' has data in F-O that was never verified. Check it in the Sheet.' });
    // identityChange: sent only by the editor's Edit action, after the Worker has checked the loaded row and the re-verification tick.
    if (body.identityChange !== true && (old.brand || old.model) && solarKey_(old.brand, old.model) !== solarKey_(values[5], values[6]))
      return solarReply_({ ok: false, error: 'identity_conflict: same name but different brand/model.' });
  }
  // createOnly (Add New) and expectRev (Edit): checked here, under the lock. A caller that sends neither keeps the earlier behaviour.
  if (body.createOnly === true && old) return solarReply_({ ok: false, error: 'record_exists: a row of this name is already there; nothing was written.' });
  var expect = null;
  if (body.expectRev !== undefined) {
    var cellsNow = old ? solarKeptCells_(sheet, old, from || key, body.expectRev, ncol) : null;
    if (!cellsNow) return solarReply_({ ok: false, error: 'stale_record: the row changed after it was listed; nothing was written.' });
    expect = { cells: cellsNow, wasKey: from || key, moved: !!from };
  }
  if (!full) return solarWriteRow_(sheet, old ? old.sheetRow : null, values, full, expect).reply;
  if (!from) return solarHeldWrite_(sheet, old ? old.sheetRow : null, values, key, expect);
  return solarMoveWrite_(sheet, old.sheetRow, values, key, from, expect);
}

// The cells of the row, only if it is still the revision that was shown: checked, kept, and checked again. null otherwise.
function solarKeptCells_(sheet, old, key, rev, ncol) {
  var shown = function () {
    var hit = readSolarRowsFull_(sheet).filter(function (r) { return solarKey_(r.category, r.name) === key; });
    return hit.length === 1 && hit[0].sheetRow === old.sheetRow && solarRev_(hit[0]) === rev;
  };
  if (solarRev_(old) !== rev) return null;
  var kept = sheet.getRange(old.sheetRow, 1, 1, ncol).getValues()[0];
  return shown() ? kept : null;
}

// Moving a record: the old category's safety record is removed first (fail closed) and put back if nothing was saved.
function solarMoveWrite_(sheet, sheetRow, values, key, fromKey, expect) {
  var registered = null;
  try { registered = solarProps_().getProperty(solarRecKey_(fromKey)); }
  catch (e) { return solarReply_({ ok: false, error: 'record_not_removed: the safety record could not be read; nothing was written.' }); }
  if (!solarUnregister_(fromKey)) return solarReply_({ ok: false, error: 'record_not_removed: the safety record could not be cleared; nothing was written.' });
  var info = {};
  var reply = solarHeldWrite_(sheet, sheetRow, values, key, expect, info);
  if (info.state === 'saved') solarRelease_(fromKey);
  else if (registered && (info.state === undefined || info.state === 'restored')) {
    try { solarProps_().setProperty(solarRecKey_(fromKey), registered); }
    catch (e) { return solarReply_({ ok: false, error: 'record_not_registered: the record was not moved, and its safety record could not be put back, so it is not public. Save the record again.' }); }
  }
  return reply;
}

// A full write under a hold marker, which survives a failed restore or a killed execution.
function solarHeldWrite_(sheet, oldRow, values, key, expect, info) {
  var wasHeld = false;
  try {
    var p = solarProps_();
    wasHeld = p.getProperty(solarHoldKey_(key)) !== null;
    p.setProperty(solarHoldKey_(key), new Date().toISOString());
  } catch (e) { return solarReply_({ ok: false, error: 'hold_unavailable: the safety marker could not be recorded; nothing was written.' }); }
  var out = solarWriteRow_(sheet, oldRow, values, true, expect);
  if (info) info.state = out.state;
  if (out.state === 'saved') {
    try { solarProps_().setProperty(solarRecKey_(key), values[14]); }
    catch (e) { return solarReply_({ ok: false, error: 'record_not_registered: saved, but not public yet. Save the record again.' }); }   // hold stays
  }
  if (out.state === 'quarantined' || out.state === 'unknown') solarUnregister_(key);
  // Putting back a row that was already held brings back unconfirmed cells, so that hold stays.
  var release = out.state === 'saved' || (out.state === 'restored' && !wasHeld);   // after a quarantine the marker stays until delete or re-save
  if (release && !solarRelease_(key) && out.state === 'saved') {
    return solarReply_({ ok: false, error: 'hold_not_cleared: saved, but still marked unconfirmed. Save the record again.' });
  }
  return out.reply;
}

function solarRowIsBlank_(sheet, row) {
  var v = sheet.getRange(row, 1, 1, Math.min(sheet.getMaxColumns(), SOLAR_NCOL_)).getValues()[0];
  return v.every(function (x) { return solarCell_(x) === ''; });
}

// Write one row, read it back, and on any failure put the previous state back. Each failure point has its own error code.
function solarWriteRow_(sheet, oldRow, values, full, expect) {
  var width = values.length, sheetRow = oldRow || 2, before = null, lastBefore = sheet.getLastRow();

  if (oldRow) {                       // snapshot first; if this fails nothing has been changed
    var src = sheet.getRange(sheetRow, 1, 1, width);
    before = { values: src.getValues(), formulas: src.getFormulas(), formats: src.getNumberFormats() };
    if (solarKey_(before.values[0][0], before.values[0][1]) !== (expect ? expect.wasKey : solarKey_(values[0], values[1])))   // rows moved by hand since they were listed
      return { state: 'restored', reply: solarReply_({ ok: false, error: 'row_moved: the Sheet changed while saving; nothing was written.', sheetState: 'restored' }) };
    // The snapshot that a restore would put back must be the revision that was shown.
    if (expect && !before.values[0].every(function (v, i) { return solarSameValue_(v, expect.cells[i]); }))
      return { state: 'restored', reply: solarReply_({ ok: false, error: 'stale_record: the row changed while saving; nothing was written.', sheetState: 'restored' }) };
  } else {
    try { sheet.insertRowBefore(2); SpreadsheetApp.flush(); }
    catch (e) {
      try {
        if (sheet.getLastRow() > lastBefore && solarRowIsBlank_(sheet, 2)) { sheet.deleteRow(2); SpreadsheetApp.flush(); }
      } catch (e2) {
        return { state: 'unknown', reply: solarReply_({ ok: false, error: 'restore_failed: an empty row may be left at row 2.', cause: 'write_failed', originalError: String(e.message), restoreError: String(e2.message), sheetRow: 2, quarantined: false, sheetState: 'unknown' }) };
      }
      return { state: 'restored', reply: solarReply_({ ok: false, error: 'write_failed: row could not be inserted.', originalError: String(e.message), sheetState: 'restored' }) };
    }
  }

  var cause = '', original = '', saved = null, edited = false;
  var wasKey = expect ? expect.wasKey : null;
  try {
    var range = sheet.getRange(sheetRow, 1, 1, width);
    // Each Sheet call is separate and hand edits are not locked out: check the row before the first change to it (formats)...
    if (!solarOwnsRow_(sheet, sheetRow, values, !!oldRow, wasKey)) throw new Error('row_moved: the Sheet changed before the write.');
    if (full) {   // text columns stay text, so Sheets cannot turn a date or a spec such as 1/2 into something else
      [2, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15].forEach(function (c) { sheet.getRange(sheetRow, c).setNumberFormat('@'); });
    }
    // ...and again immediately before the values are written.
    if (!solarOwnsRow_(sheet, sheetRow, values, !!oldRow, wasKey)) throw new Error('row_moved: the Sheet changed before the write.');
    if (expect) {   // last look for a hand edit; dates (E, K) are left out because the text format above may change how they read
      var latest = range.getValues()[0];
      edited = [0, 1, 2, 3, 5, 6, 7, 8, 9, 11, 12, 13, 14].some(function (i) { return i < latest.length && solarCell_(latest[i]) !== solarCell_(expect.cells[i]); });
    }
    if (edited) {   // somebody else's cells: write nothing and put nothing "back"; only the formats return
      try { sheet.getRange(sheetRow, 1, 1, width).setNumberFormats(before.formats); } catch (e3) {}
      return { state: 'restored', reply: solarReply_({ ok: false, error: 'stale_record: the row changed while saving; nothing was written.', sheetState: 'restored' }) };
    }
    range.setValues([values]);        // one call for price and evidence
    SpreadsheetApp.flush();
  } catch (e) { cause = 'write_failed'; original = String(e.message); }

  if (!cause) {
    try { saved = sheet.getRange(sheetRow, 1, 1, width).getValues()[0]; }
    catch (e) { cause = 'readback_failed'; original = String(e.message); }
  }
  if (!cause) {
    try {
      var match = Math.abs(parseFloat(saved[2]) - values[2]) <= 0.01 &&
        [0, 1, 3].every(function (i) { return solarCell_(saved[i]) === solarCell_(values[i]); }) &&
        (!full || (solarCell_(saved[14]) === values[14] && solarHash_(saved) === values[14]));
      if (!match) { cause = 'write_not_verified'; original = 'read-back does not match what was written'; }
    } catch (e) { cause = 'readback_failed'; original = String(e.message); }   // e.g. the signing secret became unreadable
  }

  if (!cause) {
    return { state: 'saved', reply: solarReply_({ ok: true, action: oldRow ? 'solar-updated' : 'solar-inserted', sheetRow: sheetRow, evidence: full, revChecked: !!expect, moved: !!(expect && expect.moved),
      written: { category: String(saved[0]), name: String(saved[1]), price: parseFloat(saved[2]), unit: String(saved[3]), updatedAt: String(saved[4]) } }) };
  }

  if (!solarOwnsRow_(sheet, sheetRow, values, !!before, wasKey)) {   // rows may have moved: change nothing, keep the hold, ask the owner
    return { state: 'unknown', reply: solarReply_({ ok: false, error: 'restore_failed: recovery required. Row ' + sheetRow + ' no longer provably holds this record, so it was left untouched. Check the Sheet.',
      cause: cause, originalError: original, restoreError: 'row ownership not proven', sheetRow: sheetRow, recoveryRequired: true, quarantined: false, sheetState: 'unknown' }) };
  }

  var restoreError = solarRestore_(sheet, sheetRow, before, lastBefore);
  if (!restoreError) {
    return { state: 'restored', reply: solarReply_({ ok: false, error: cause + ': not saved; previous state restored.', originalError: original, sheetState: 'restored' }) };
  }
  var state = solarQuarantine_(sheet, sheetRow, values) ? 'quarantined' : 'unknown';
  return { state: state, reply: solarReply_({ ok: false, error: 'restore_failed: check row ' + sheetRow + ' in the Sheet.', cause: cause, originalError: original, restoreError: restoreError, sheetRow: sheetRow, quarantined: state === 'quarantined', sheetState: state }) };
}

// May the recovery change this row? Only with proof that it is the row this write worked on.
// Update: the row still carries this record's identity. Insert (which would be undone by deleting the row): the row is
// completely empty, or it carries this record's category and name and every other cell is empty or exactly what was written
// (a partial write), so deleting it cannot lose anything else. False when it cannot be read.
function solarOwnsRow_(sheet, sheetRow, values, existed, wasKey) {
  try {
    var range = sheet.getRange(sheetRow, 1, 1, Math.min(sheet.getMaxColumns(), SOLAR_NCOL_));
    var v = range.getValues()[0];
    if (existed) return solarKey_(v[0], v[1]) === solarKey_(values[0], values[1]) || solarKey_(v[0], v[1]) === wasKey;
    if (range.getFormulas()[0].some(function (f) { return !!f; })) return false;
    if (v.every(function (x) { return solarCell_(x) === ''; })) return true;
    if (solarCell_(v[0]) !== solarCell_(values[0]) || solarCell_(v[1]) !== solarCell_(values[1])) return false;
    return v.every(function (x, i) {
      if (solarCell_(x) === '') return true;
      if (i >= values.length) return false;
      if (i === 2 || i === 9) return Number(x) === Number(values[i]);
      if (i === 4) return solarDay_(x) === solarDay_(values[i]);
      if (i === 10) return solarIsoDate_(x) === solarIsoDate_(values[i]);
      return solarCell_(x) === solarCell_(values[i]);
    });
  } catch (e) { return false; }
}

// Same stored value: same type, and the same instant or the same text/number.
function solarSameValue_(a, b) {
  var date = function (x) { return Object.prototype.toString.call(x) === '[object Date]'; };
  if (date(a) || date(b)) return date(a) && date(b) && a.getTime() === b.getTime();
  return a === b;
}

// Restore failed: clear Status and signature, independently, and only on the row that still carries this record's name.
// True only when the flush succeeded AND reading back shows the row is no longer verified.
function solarQuarantine_(sheet, sheetRow, values) {
  function mine() {
    var v = sheet.getRange(sheetRow, 1, 1, SOLAR_NCOL_).getValues()[0];
    return solarKey_(v[0], v[1]) === solarKey_(values[0], values[1]) ? v : null;
  }
  try { if (!mine()) return false; } catch (e) { return false; }   // another row may have moved here: touch nothing
  try { sheet.getRange(sheetRow, 13).setValue(''); } catch (e1) {}
  try { sheet.getRange(sheetRow, 15).setValue(''); } catch (e2) {}
  try {
    SpreadsheetApp.flush();
    var now = mine();
    return !!now && (solarCell_(now[12]) === '' || solarCell_(now[14]) === '');
  } catch (e3) { return false; }
}

// Returns '' when the previous state is confirmed back, otherwise the reason. Success is judged by reading, not by the absence of an exception.
function solarRestore_(sheet, sheetRow, before, lastBefore) {
  var error = '';
  try {
    if (!before) { sheet.deleteRow(sheetRow); }
    else {
      var range = sheet.getRange(sheetRow, 1, 1, before.values[0].length);
      range.setNumberFormats(before.formats);
      range.setValues([before.values[0].map(function (v, i) {
        if (before.formulas[0][i]) return before.formulas[0][i];
        return typeof v === 'string' && /^[=+]/.test(v) ? "'" + v : v;   // literal text must not come back as a formula
      })]);
    }
  } catch (e) { error = String(e.message); }
  try { SpreadsheetApp.flush(); }
  catch (e) { return error || String(e.message); }   // unflushed cells can read back correctly: never call that confirmed
  try {
    var restored;
    if (!before) restored = sheet.getLastRow() === lastBefore;
    else {
      var now = sheet.getRange(sheetRow, 1, 1, before.values[0].length);
      var v = now.getValues()[0], f = now.getFormulas()[0], nf = now.getNumberFormats()[0];
      restored = v.every(function (x, i) {
        if (f[i] !== before.formulas[0][i] || nf[i] !== before.formats[0][i]) return false;
        return before.formulas[0][i] ? true : solarSameValue_(x, before.values[0][i]);   // a formula's result may change by itself
      });
    }
    return restored ? '' : (error || 'previous values not confirmed');
  } catch (e) { return error || String(e.message); }
}

// Revision of a row as the Worker computes it (svRev in _worker.js): the same fields, in the same order, as strings.
function solarRev_(row) {
  var fields = ['category', 'name', 'price', 'unit', 'brand', 'model', 'specs', 'source', 'sourceCount', 'lastVerified', 'gstTreatment', 'status'];
  var text = JSON.stringify(fields.map(function (k) { return String(row[k] === undefined || row[k] === null ? '' : row[k]); }));
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

// kept: the row's cells for a revision-checked delete, or null.
function solarDeleteRow_(sheet, sheetRow, cat, name, key, kept) {
  var original = '';
  var registered = null;
  // Without the current entry it could not be put back if the delete did not happen.
  try { registered = solarProps_().getProperty(solarRecKey_(key)); }
  catch (e) { return solarReply_({ ok: false, error: 'record_not_removed: the safety record could not be read; nothing was deleted.' }); }
  // Puts the entry back after a delete that did not happen. Returns null, or the reply that says it could not be done.
  function reRegister(cause, original) {
    if (!registered) return null;
    try { solarProps_().setProperty(solarRecKey_(key), registered); return null; }
    catch (e) {
      return solarReply_({ ok: false, error: 'record_not_registered: the row was not removed, and its safety record could not be put back, so it is not public. Save the record again.',
        cause: cause, originalError: original || cause, restoreError: String(e.message), registryRestored: false });
    }
  }
  if (!solarUnregister_(key)) return solarReply_({ ok: false, error: 'record_not_removed: the safety record could not be cleared; nothing was deleted.' });
  // Looked at last, with no property call in between: never delete whatever moved into this position.
  var at = null;
  try { at = sheet.getRange(sheetRow, 1, 1, 2).getValues()[0]; } catch (e) {}
  if (!at || solarKey_(at[0], at[1]) !== key) {
    var lost = reRegister('row_moved', '');
    if (lost) return lost;
    return solarReply_({ ok: false, error: 'row_moved: the Sheet changed while deleting; nothing was removed.' });
  }
  if (kept) {   // last look, directly before the delete: every cell as checked, and still the only row of this name
    var same = false;
    try {
      var cells = sheet.getRange(sheetRow, 1, 1, kept.length).getValues()[0];
      var names = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
      same = cells.every(function (x, i) { return solarSameValue_(x, kept[i]); }) &&
        names.filter(function (r) { return solarKey_(solarCell_(r[0]), solarCell_(r[1])) === key; }).length === 1;
    } catch (e) {}
    if (!same) {
      var notBack = reRegister('stale_record', '');
      if (notBack) return notBack;
      return solarReply_({ ok: false, error: 'stale_record: the row changed while deleting; nothing was removed.' });
    }
  }
  try { sheet.deleteRow(sheetRow); }
  catch (e) { original = String(e.message); }
  try { SpreadsheetApp.flush(); }
  catch (e) { return solarReply_({ ok: false, error: 'delete_unconfirmed: check the Sheet.', originalError: original || String(e.message), restoreError: String(e.message) }); }
  if (original) {        // find out what really happened before answering
    try {
      var still = readAllSolarRows_(sheet).some(function (r) { return solarKey_(r.category, r.name) === key; });
      if (still) {   // the row is intact: register it again, or it stays unverified until re-saved
        var unrestored = reRegister('delete_failed', original);
        if (unrestored) return unrestored;
        return solarReply_({ ok: false, error: 'delete_failed: the row was not removed.', originalError: original });
      }
    } catch (e2) {
      return solarReply_({ ok: false, error: 'delete_unconfirmed: check the Sheet.', originalError: original, restoreError: String(e2.message) });
    }
  }
  if (kept && !original) {   // read back before reporting success
    try {
      if (readAllSolarRows_(sheet).some(function (r) { return solarKey_(r.category, r.name) === key; }))
        return solarReply_({ ok: false, error: 'delete_unconfirmed: a row with this name is still there. Check the Sheet.' });
    } catch (e3) { return solarReply_({ ok: false, error: 'delete_unconfirmed: check the Sheet.', originalError: String(e3.message) }); }
  }
  solarRelease_(key);
  var done = { ok: true, action: 'solar-deleted', category: cat, name: name, rowsDeleted: 1 };
  if (kept) done.revChecked = true;
  return solarReply_(done);
}

// ── Registry maintenance. Owner runs these from the editor; no web request reaches them.

// Read-only: how much of the 500 KB property store the solar entries use (characters, so an estimate for non-Latin names).
function solarRegistryReport() {
  var all = solarProps_().getProperties(), out = { records: 0, holds: 0, approxChars: 0, allProperties: 0 };
  Object.keys(all).forEach(function (k) {
    out.allProperties += k.length + String(all[k]).length;
    var rec = k.indexOf('SOLAR_REC_') === 0, hold = k.indexOf('SOLAR_HOLD_') === 0;
    if (!rec && !hold) return;
    out[rec ? 'records' : 'holds']++;
    out.approxChars += k.length + String(all[k]).length;
  });
  Logger.log(JSON.stringify(out));
  return out;
}

// Removes entries only for records that have no row at all (rows removed by hand). It can never make a row verified:
// without its registry entry a row put back later reads "superseded" until it is saved again.
function solarPruneRegistry() {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = getSolarSheet_(), last = sh.getLastRow();
    if (last < 2 || sh.getRange(1, 1, 1, SOLAR_NCOL_).getValues()[0].join() !== SOLAR_COLS_.join())
      throw new Error('The Solar tab is empty or its headers differ. Nothing was removed.');
    var present = {};
    sh.getRange(2, 1, last - 1, 2).getValues().forEach(function (r) { present['#' + solarKey_(solarCell_(r[0]), solarCell_(r[1]))] = true; });
    var props = solarProps_(), keys = Object.keys(props.getProperties()), removed = 0;
    ['SOLAR_REC_', 'SOLAR_HOLD_'].forEach(function (prefix) {      // records first: a leftover hold alone is harmless
      keys.forEach(function (k) {
        if (k.indexOf(prefix) === 0 && !present['#' + k.substring(prefix.length)]) { props.deleteProperty(k); removed++; }
      });
    });
    Logger.log('Removed ' + removed + ' unused registry entries.');
    return removed;
  } finally { lock.releaseLock(); }
}
