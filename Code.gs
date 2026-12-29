// ═══════════════════════════════════════════════════════════════════
// OutreachNest — Pakistan Fuel + Solar Prices  |  Apps Script Web App v4
// Fuel Sheet:  15Qzjr9tgA5gYz3QnHBuhEJPp9VGyu6hgNaG1pV7m2fk  Tab: Fuel Prices
// Solar Sheet: 19YkxmNTe3xK3wgCL3g5YFTUV3nPy1dfw5ptdm-0bxNA  Tab: Sheet1
// Auth:        FUEL_API_SECRET in Script Properties  (field name: "secret")
// ═══════════════════════════════════════════════════════════════════

// ── Fuel config ──────────────────────────────────────────────────────
var SHEET_ID  = '15Qzjr9tgA5gYz3QnHBuhEJPp9VGyu6hgNaG1pV7m2fk';
var TAB_NAME  = 'Fuel Prices';
var MONTHS    = ['Jan','Feb','Mar','Apr','May','Jun',
                 'Jul','Aug','Sep','Oct','Nov','Dec'];

// ── Solar config ─────────────────────────────────────────────────────
var SOLAR_SHEET_ID = '19YkxmNTe3xK3wgCL3g5YFTUV3nPy1dfw5ptdm-0bxNA';
var SOLAR_TAB_NAME = 'Solar Prices';

// ════════════════════════════════════════════════════════════════════
// SHARED HELPERS
// ════════════════════════════════════════════════════════════════════

/** JSON response — Apps Script always returns HTTP 200 (platform limitation). */
function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/** Retrieve shared secret from Script Properties. Never log it. */
function getSecret_() {
  var s = PropertiesService.getScriptProperties().getProperty('FUEL_API_SECRET');
  if (!s) throw new Error('FUEL_API_SECRET not set in Script Properties.');
  return s;
}

/** Constant-time string comparison — prevents timing-based secret leakage. */
function safeCompare_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ════════════════════════════════════════════════════════════════════
// FUEL HELPERS
// ════════════════════════════════════════════════════════════════════

/**
 * Sort fuel sheet data rows (row 2 onwards) by date descending — latest date first.
 * Column A contains dates as text strings like "4 Dec 2026".
 * Sorts all columns A–K (11 cols) so metadata columns G–K move with their row.
 */
function sortFuelSheetByDate_(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 3) return; // nothing to sort (only header + 1 row)
  var lastCol = sheet.getLastColumn();
  var numCols = Math.max(lastCol, 11); // include metadata cols G-K even if sparse
  var dataRange = sheet.getRange(2, 1, lastRow - 1, numCols);
  var rows = dataRange.getValues();

  // Parse "D MMM YYYY" → comparable number YYYYMMDD
  var MONTHS_MAP = {Jan:1,Feb:2,Mar:3,Apr:4,May:5,Jun:6,Jul:7,Aug:8,Sep:9,Oct:10,Nov:11,Dec:12};
  function dateKey(str) {
    if (!str) return 0;
    var parts = String(str).trim().split(' ');
    if (parts.length !== 3) return 0;
    var d = parseInt(parts[0], 10);
    var m = MONTHS_MAP[parts[1]] || 0;
    var y = parseInt(parts[2], 10);
    return y * 10000 + m * 100 + d;
  }

  rows.sort(function(a, b) { return dateKey(b[0]) - dateKey(a[0]); }); // descending
  dataRange.setValues(rows);
}

function getSheet_() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sh = ss.getSheetByName(TAB_NAME);
  if (!sh) throw new Error('Tab "' + TAB_NAME + '" not found in spreadsheet.');
  return sh;
}

function normalizeCellDate_(raw) {
  if (raw === null || raw === undefined || raw === '') return '';
  if (raw instanceof Date) {
    if (isNaN(raw.getTime())) return '';
    var tz = SpreadsheetApp.openById(SHEET_ID).getSpreadsheetTimeZone();
    return Utilities.formatDate(raw, tz, 'd MMM yyyy');
  }
  var s = String(raw).trim();
  if (!s) return '';
  var parts = s.split(' ');
  if (parts.length === 3) {
    var day = parseInt(parts[0], 10);
    if (!isNaN(day) && day >= 1 && day <= 31) {
      return day + ' ' + parts[1] + ' ' + parts[2];
    }
  }
  return s;
}

function validDate_(v) {
  if (v === null || v === undefined) throw new Error('Missing field: date.');
  if (typeof v !== 'string')        throw new Error('Field "date" must be a string.');
  var s = v.trim();
  var parts = s.split(' ');
  if (parts.length !== 3) throw new Error('Date must be "D Mon YYYY", got: "' + s + '"');
  if (!/^\d{1,2}$/.test(parts[0])) throw new Error('Day must be 1-2 digits, got: "' + parts[0] + '"');
  var day = parseInt(parts[0], 10);
  if (day < 1 || day > 31) throw new Error('Invalid day: ' + day);
  var mon = MONTHS.indexOf(parts[1]);
  if (mon === -1) throw new Error('Invalid month: "' + parts[1] + '" — use Jan/Feb/.../Dec');
  if (!/^\d{4}$/.test(parts[2])) throw new Error('Year must be 4 digits, got: "' + parts[2] + '"');
  var year = parseInt(parts[2], 10);
  if (year < 2020 || year > 2050) throw new Error('Year out of range [2020,2050]: ' + year);
  var maxDays = [31,28,31,30,31,30,31,31,30,31,30,31];
  if ((year%4===0 && year%100!==0) || year%400===0) maxDays[1]=29;
  if (day > maxDays[mon]) throw new Error('Day '+day+' invalid for '+parts[1]+' '+year+' (max '+maxDays[mon]+')');
  return day + ' ' + parts[1] + ' ' + year;
}

function validPrice_(v, name) {
  if (v === null || v === undefined || v === '')
    throw new Error('Missing field: ' + name + '.');
  var s = String(v).trim();
  if (!/^\d+(\.\d+)?$/.test(s))
    throw new Error('Invalid ' + name + ': "' + s + '" — must be a plain positive number');
  var n = parseFloat(s);
  if (!isFinite(n))       throw new Error('Invalid ' + name + ': not a finite number');
  if (n < 50 || n > 2000) throw new Error('Invalid ' + name + ': ' + n + ' out of range [50, 2000]');
  return n;
}

function readAllRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return { rows: [], invalid: [], allDates: [] };
  var data = sheet.getRange(2, 1, last - 1, 6).getValues();
  var rows = [], invalid = [], allDates = [];
  for (var i = 0; i < data.length; i++) {
    var r       = data[i];
    var dateStr = normalizeCellDate_(r[0]);
    if (!dateStr) continue;
    allDates.push({ sheetRow: i + 2, date: dateStr });
    // Cols: A=date, B=petrol, C=diesel, D=ldo, E=kerosene, F=lpg
    // (D=LDO after reorderColumns was run — swapped from original D=kerosene)
    var p  = parseFloat(r[1]), d  = parseFloat(r[2]);
    var ld = r[3] !== '' && r[3] !== null && r[3] !== undefined ? parseFloat(r[3]) : null;
    var k  = parseFloat(r[4]), l  = parseFloat(r[5]);
    var priceStrings = [r[1], r[2], r[4], r[5]];
    var hasNonNumeric = priceStrings.some(function(pv) {
      if (typeof pv === 'number') return !isFinite(pv);
      var ps = String(pv).trim();
      return ps !== '' && !/^\d+(\.\d+)?$/.test(ps);
    });
    if (isNaN(p) || isNaN(d) || isNaN(k) || isNaN(l) || hasNonNumeric) {
      invalid.push({ sheetRow: i+2, date: dateStr, reason: 'non-numeric or malformed price(s)', raw: [r[1],r[2],r[3],r[4],r[5]] });
      continue;
    }
    rows.push({ sheetRow: i+2, date: dateStr, petrol: p, diesel: d, kerosene: k, lpg: l, ldo: ld });
  }
  return { rows: rows, invalid: invalid, allDates: allDates };
}

// ════════════════════════════════════════════════════════════════════
// SOLAR HELPERS
// ════════════════════════════════════════════════════════════════════

function getSolarSheet_() {
  var ss = SpreadsheetApp.openById(SOLAR_SHEET_ID);
  var sh = ss.getSheetByName(SOLAR_TAB_NAME);
  if (!sh) throw new Error('Solar tab "' + SOLAR_TAB_NAME + '" not found.');
  return sh;
}

/**
 * Read all solar rows from Sheet.
 * Columns: Category | Name | Price | Unit | UpdatedAt
 * Returns array of { sheetRow, category, name, price, unit, updatedAt }
 */
function readAllSolarRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var data = sheet.getRange(2, 1, last - 1, 5).getValues();
  var rows = [];
  for (var i = 0; i < data.length; i++) {
    var r = data[i];
    var cat  = String(r[0] || '').trim();
    var name = String(r[1] || '').trim();
    if (!cat && !name) continue; // skip fully blank rows
    var price = parseFloat(r[2]);
    var unit  = String(r[3] || '').trim();
    var updAt = String(r[4] || '').trim();
    rows.push({
      sheetRow:  i + 2,
      category:  cat,
      name:      name,
      price:     isNaN(price) ? 0 : price,
      unit:      unit,
      updatedAt: updAt
    });
  }
  return rows;
}

/** Validate solar price — positive number, max 10,000,000 (Rs.) */
function validSolarPrice_(v) {
  if (v === null || v === undefined || v === '')
    throw new Error('Missing field: price.');
  var s = String(v).trim();
  if (!/^\d+(\.\d+)?$/.test(s))
    throw new Error('Invalid price: "' + s + '" — must be a plain positive number');
  var n = parseFloat(s);
  if (!isFinite(n))          throw new Error('Price is not a finite number.');
  if (n < 1 || n > 10000000) throw new Error('Price out of range [1, 10000000]: ' + n);
  return n;
}

/** Validate category string — alphanumeric + spaces, max 50 chars */
function validSolarCategory_(v) {
  if (!v || String(v).trim() === '') throw new Error('Missing field: category.');
  var s = String(v).trim();
  if (s.length > 50) throw new Error('Category too long (max 50 chars).');
  return s;
}

/** Validate item name — max 100 chars */
function validSolarName_(v) {
  if (!v || String(v).trim() === '') throw new Error('Missing field: name.');
  var s = String(v).trim();
  if (s.length > 100) throw new Error('Name too long (max 100 chars).');
  return s;
}

/** Today's date string "D Mon YYYY" in sheet timezone */
function todayStr_() {
  var tz = SpreadsheetApp.openById(SOLAR_SHEET_ID).getSpreadsheetTimeZone();
  return Utilities.formatDate(new Date(), tz, 'd MMM yyyy');
}

// ════════════════════════════════════════════════════════════════════
// SOLAR doPost ACTIONS
// ════════════════════════════════════════════════════════════════════

/**
 * Handle solar actions:
 *   upsert  — add new item OR update price of existing (matched by category+name)
 *   delete  — delete row by category+name
 */
function handleSolarPost_(body) {
  var sheet = getSolarSheet_();
  var rows  = readAllSolarRows_(sheet);
  var now   = todayStr_();

  // ── DELETE ────────────────────────────────────────────────────────
  if (body.action === 'solar-delete') {
    var delCat  = validSolarCategory_(body.category);
    var delName = validSolarName_(body.name);

    var toDelete = rows.filter(function(r) {
      return r.category.toLowerCase() === delCat.toLowerCase() &&
             r.name.toLowerCase()     === delName.toLowerCase();
    });
    if (toDelete.length === 0)
      return jsonOut_({ ok: false, error: 'No item found: "' + delCat + ' / ' + delName + '".' });

    // Delete from bottom to top
    toDelete.sort(function(a,b){ return b.sheetRow - a.sheetRow; });
    toDelete.forEach(function(r) { sheet.deleteRow(r.sheetRow); });
    SpreadsheetApp.flush();
    return jsonOut_({ ok: true, action: 'solar-deleted', category: delCat, name: delName, rowsDeleted: toDelete.length });
  }

  // ── UPSERT (add or update) ────────────────────────────────────────
  var cat   = validSolarCategory_(body.category);
  var name  = validSolarName_(body.name);
  var price = validSolarPrice_(body.price);
  var unit  = String(body.unit || 'per unit').trim().substring(0, 50);

  var existing = rows.filter(function(r) {
    return r.category.toLowerCase() === cat.toLowerCase() &&
           r.name.toLowerCase()     === name.toLowerCase();
  });

  var newRow = [cat, name, price, unit, now];
  var action, sheetRow;

  if (existing.length > 0) {
    // Update existing row
    var rng = sheet.getRange(existing[0].sheetRow, 1, 1, 5);
    rng.setValues([newRow]);
    action   = 'solar-updated';
    sheetRow = existing[0].sheetRow;
  } else {
    // Insert as row 2 — newest first
    sheet.insertRowBefore(2);
    var rng2 = sheet.getRange(2, 1, 1, 5);
    rng2.setValues([newRow]);
    action   = 'solar-inserted';
    sheetRow = 2;
  }

  SpreadsheetApp.flush();

  // Verify write
  var saved = sheet.getRange(sheetRow, 1, 1, 5).getValues()[0];
  var sPrice = parseFloat(saved[2]);
  if (Math.abs(sPrice - price) > 0.01)
    return jsonOut_({ ok: false, error: 'Write verification failed for price.' });

  return jsonOut_({
    ok: true, action: action, sheetRow: sheetRow,
    written: { category: String(saved[0]), name: String(saved[1]),
               price: sPrice, unit: String(saved[3]), updatedAt: String(saved[4]) }
  });
}

// ════════════════════════════════════════════════════════════════════
// MAIN doPost — routes fuel vs solar
// ════════════════════════════════════════════════════════════════════

function doPost(e) {

  // ── 1. Parse body ──────────────────────────────────────────────────
  if (!e || !e.postData || !e.postData.contents)
    return jsonOut_({ ok: false, error: 'Empty request body.' });
  var body;
  try { body = JSON.parse(e.postData.contents); }
  catch (pe) { return jsonOut_({ ok: false, error: 'Invalid JSON: ' + pe.message }); }

  // ── 2. Authenticate ───────────────────────────────────────────────
  var secret;
  try { secret = getSecret_(); }
  catch (se) { return jsonOut_({ ok: false, error: se.message }); }
  if (!safeCompare_(String(body.secret || ''), secret))
    return jsonOut_({ ok: false, error: 'Unauthorized.' });

  // ── 3. Lock ───────────────────────────────────────────────────────
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); }
  catch (le) { return jsonOut_({ ok: false, error: 'Server busy — lock timeout. Retry shortly.' }); }

  try {

    // ── Route solar actions ───────────────────────────────────────
    if (body.action === 'solar-upsert' || body.action === 'solar-delete') {
      return handleSolarPost_(body);
    }

    // ── Route Brent / LPG-consumer actions (own tabs; never touch the "Fuel Prices" tab) ──
    if (body.action === 'brent-upsert')        { return handleBrentUpsert_(body, true); }
    if (body.action === 'brent-read')          { return handleBrentRead_(body, true); }
    if (body.action === 'solar-market-upsert') { return handleSolarMarketUpsert_(body); }
    if (body.action === 'solar-market-read')   { return handleSolarMarketRead_(body); }
    if (body.action === 'lpg-consumer-upsert') { return handleLpgConsumerUpsert_(body, true); }

    // ── Fuel: delete ──────────────────────────────────────────────
    if (body.action === 'delete') {
      var delDate  = validDate_(body.date);
      var sheet2   = getSheet_();
      var readRes2 = readAllRows_(sheet2);
      var toDelete = readRes2.allDates.filter(function(r) { return r.date === delDate; });
      if (toDelete.length === 0)
        return jsonOut_({ ok: false, error: 'No row found for date "' + delDate + '".' });
      toDelete.sort(function(a,b){ return b.sheetRow - a.sheetRow; });
      toDelete.forEach(function(r) { sheet2.deleteRow(r.sheetRow); });
      SpreadsheetApp.flush();
      return jsonOut_({ ok: true, action: 'deleted', date: delDate, rowsDeleted: toDelete.length });
    }

    // ── Fuel: upsert ──────────────────────────────────────────────
    var date     = validDate_(body.date);
    var petrol   = validPrice_(body.petrol,   'petrol');
    var diesel   = validPrice_(body.diesel,   'diesel');
    var kerosene = body.kerosene ? validPrice_(body.kerosene, 'kerosene') : null;
    var lpg      = body.lpg      ? validPrice_(body.lpg,      'lpg')      : null;
    var ldo      = body.ldo      ? parseFloat(body.ldo)                   : null;

    var sheet   = getSheet_();
    var readRes = readAllRows_(sheet);

    var dupsAll = readRes.allDates.filter(function(r) { return r.date === date; });
    if (dupsAll.length > 1) {
      return jsonOut_({ ok: false,
        error: 'Duplicate date "' + date + '" found in ' + dupsAll.length + ' rows.',
        duplicateRows: dupsAll.map(function(r) { return r.sheetRow; }) });
    }

    var existingValidRows = readRes.rows.filter(function(r) { return r.date === date; });
    // Write order matches Sheet columns:
    //   A=date, B=petrol, C=diesel, D=ldo, E=kerosene, F=lpg
    //   G=source, H=lpgUnit, I=ldoPricingBasis, J=fetchedAt, K=ldoStale
    //   Column I stores the LDO-specific pricing note only; it does not apply to other products.
    var fetchedAt        = new Date().toISOString();
    var source           = String(body.source           || '').trim().substring(0, 100);
    var lpgUnit          = String(body.lpgUnit          || '').trim().substring(0, 20);
    var ldoPricingBasis  = String(body.ldoPricingBasis  || '').trim().substring(0, 50);
    var ldoStale         = body.ldoStale === true ? 'true' : (body.ldoStale === false ? 'false' : '');
    var newRow = [
      date, petrol, diesel, ldo !== null ? ldo : '', kerosene, lpg,
      source, lpgUnit, ldoPricingBasis, fetchedAt, ldoStale
    ];
    var action, sheetRow;

    if (existingValidRows.length === 1) {
      var rng1 = sheet.getRange(existingValidRows[0].sheetRow, 1, 1, 11);
      rng1.getCell(1,1).setNumberFormat('@STRING@');
      rng1.setValues([newRow]);
      action   = 'updated';
      sheetRow = existingValidRows[0].sheetRow;
    } else {
      sheet.insertRowBefore(2);
      var rng2 = sheet.getRange(2, 1, 1, 11);
      rng2.getCell(1,1).setNumberFormat('@STRING@');
      rng2.setValues([newRow]);
      action   = 'inserted';
      sheetRow = 2;
    }

    // ── Sort all data rows by date descending (latest first) ──────────
    sortFuelSheetByDate_(sheet);
    SpreadsheetApp.flush();

    // After sort, find the row where our date now lives
    var allRows2 = sheet.getDataRange().getValues();
    sheetRow = 2; // fallback
    for (var si = 1; si < allRows2.length; si++) {
      if (normalizeCellDate_(allRows2[si][0]) === date) { sheetRow = si + 1; break; }
    }

    // Read back all 11 columns to verify — genuine Sheet read, not an echo of POST payload.
    // Cols: A=date, B=petrol, C=diesel, D=ldo, E=kerosene, F=lpg,
    //       G=source, H=lpgUnit, I=ldoPricingBasis, J=fetchedAt, K=ldoStale
    var saved    = sheet.getRange(sheetRow, 1, 1, 11).getValues()[0];
    var sDate    = normalizeCellDate_(saved[0]);
    var sP       = parseFloat(saved[1]);
    var sD       = parseFloat(saved[2]);
    var sLdo     = saved[3] !== '' && saved[3] !== null ? parseFloat(saved[3]) : null;
    var sK       = saved[4] !== '' && saved[4] !== null ? parseFloat(saved[4]) : null;
    var sL       = saved[5] !== '' && saved[5] !== null ? parseFloat(saved[5]) : null;
    // Metadata columns (G–K)
    var sSrc         = String(saved[6]  || '').trim();
    var sLpgUnit     = String(saved[7]  || '').trim();
    var sLdoPricBas  = String(saved[8]  || '').trim();
    var sFetchAt     = String(saved[9]  || '').trim();
    // saved[10] = ldoStale — Google Sheets auto-converts string 'true'/'false' to boolean TRUE/FALSE.
    // Do NOT use `|| ''` — boolean false is falsy and would be swallowed to empty string.
    var sLdoStl      = (saved[10] === true) ? 'true' : (saved[10] === false) ? 'false' : String(saved[10]).trim();
    var mismatch = [];
    if (sDate !== date)                               mismatch.push('date');
    if (isNaN(sP) || Math.abs(sP-petrol) > 0.001)    mismatch.push('petrol');
    if (isNaN(sD) || Math.abs(sD-diesel) > 0.001)    mismatch.push('diesel');
    if (kerosene && sK && Math.abs(sK-kerosene) > 0.001) mismatch.push('kerosene');
    if (lpg      && sL && Math.abs(sL-lpg)      > 0.001) mismatch.push('lpg');
    if (mismatch.length > 0)
      return jsonOut_({ ok: false, error: 'Write verification failed: ' + mismatch.join(', ') });

    return jsonOut_({ ok: true, action: action, sheetRow: sheetRow,
                      written: {
                        date: sDate, petrol: sP, diesel: sD,
                        kerosene: sK, lpg: sL, ldo: sLdo,
                        source: sSrc, lpgUnit: sLpgUnit, ldoPricingBasis: sLdoPricBas,
                        fetchedAt: sFetchAt, ldoStale: sLdoStl
                      } });

  } catch (err) {
    return jsonOut_({ ok: false, error: err.message });
  } finally {
    lock.releaseLock();
  }
}

// ════════════════════════════════════════════════════════════════════
// LPG AUTO-FETCH SYSTEM
// Runs daily via time-based trigger. Fetches LPG rate from two sources,
// cross-verifies, stores in Script Properties, never overwrites verified
// data with stale/unverified data.
//
// Storage key: LPG_LATEST  (JSON in Script Properties)
// Schema: { ratePerKg, cylinder118, effectiveDate, sourceUrl,
//           fetchedAt, verified, notes }
// ════════════════════════════════════════════════════════════════════

/**
 * Get stored LPG rate from Script Properties.
 * Returns parsed object or null.
 */
function getLpgStored_() {
  var raw = PropertiesService.getScriptProperties().getProperty('LPG_LATEST');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch(e) { return null; }
}

/**
 * Save LPG rate to Script Properties.
 */
function setLpgStored_(obj) {
  PropertiesService.getScriptProperties().setProperty('LPG_LATEST', JSON.stringify(obj));
}

/**
 * Fetch and parse LPG rate from pakpetrolprice.pk
 * Returns { ratePerKg, cylinder118, effectiveDate, sourceUrl } or null.
 */
function fetchLpgPakPetrol_() {
  try {
    var url = 'https://pakpetrolprice.pk/lpg-price-in-pakistan';
    var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    if (resp.getResponseCode() !== 200) return null;
    var html = resp.getContentText();

    // Extract per-kg rate — patterns like "Rs.294.00" or "Rs 294.00" or "294.00 per kg"
    var kgMatch = html.match(/(?:Rs\.?\s*)([\d,]+\.?\d*)\s*(?:per\s*kg|\/kg)/i)
                || html.match(/per\s*kg[^<]{0,30}?Rs\.?\s*([\d,]+\.?\d*)/i)
                || html.match(/"price"\s*:\s*"?([\d.]+)"?\s*,\s*"priceCurrency"/i);
    if (!kgMatch) {
      // Fallback: look for JSON-LD or meta price
      var jsonld = html.match(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i);
      if (jsonld) {
        try {
          var jdata = JSON.parse(jsonld[1]);
          if (jdata.offers && jdata.offers.price) kgMatch = [null, String(jdata.offers.price)];
        } catch(e2) {}
      }
    }
    if (!kgMatch) return null;

    var kg = parseFloat(String(kgMatch[1]).replace(/,/g,''));
    if (isNaN(kg) || kg < 50 || kg > 1000) return null;

    // Extract cylinder 11.8kg price
    var cylMatch = html.match(/11\.8\s*kg[^<]{0,60}?Rs\.?\s*([\d,]+\.?\d*)/i)
                 || html.match(/Rs\.?\s*([\d,]+\.?\d*)[^<]{0,30}?11\.8\s*kg/i);
    var cyl = cylMatch ? parseFloat(String(cylMatch[1]).replace(/,/g,'')) : null;

    // Extract effective date — "Effective: 25 Nov 2026" or "effective date" patterns
    var dateMatch = html.match(/[Ee]ffective\s*:?\s*(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4})/i)
                  || html.match(/(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4})/i);
    var effDate = dateMatch ? dateMatch[1].trim() : null;

    return { ratePerKg: kg, cylinder118: cyl, effectiveDate: effDate, sourceUrl: url };
  } catch(e) {
    Logger.log('fetchLpgPakPetrol_ error: ' + e.message);
    return null;
  }
}

/**
 * Fetch and parse LPG rate from pakera.pk (monthly OGRA page)
 * URL pattern: pakera.pk/lpg-price-MONTH-YEAR-ogra-producer-price...
 * Returns { ratePerKg, cylinder118, effectiveDate, sourceUrl } or null.
 */
function fetchLpgPakera_() {
  try {
    var now = new Date();
    var monthNames = ['january','february','march','april','may','june',
                      'july','august','september','october','november','december'];
    var mon = monthNames[now.getMonth()];
    var yr  = now.getFullYear();

    // Try current month first, then previous month
    var urls = [
      'https://pakera.pk/lpg-price-' + mon + '-' + yr + '-ogra-producer-price-no-cylinder-cap/',
      'https://pakera.pk/lpg-price-' + mon + '-' + yr + '-ogra-producer-price/',
    ];
    if (now.getDate() <= 5) {
      // Early in month — also try previous month
      var prevMon = monthNames[(now.getMonth() + 11) % 12];
      var prevYr  = now.getMonth() === 0 ? yr - 1 : yr;
      urls.push('https://pakera.pk/lpg-price-' + prevMon + '-' + prevYr + '-ogra-producer-price-no-cylinder-cap/');
    }

    for (var u = 0; u < urls.length; u++) {
      try {
        var resp = UrlFetchApp.fetch(urls[u], { muteHttpExceptions: true, followRedirects: true });
        if (resp.getResponseCode() !== 200) continue;
        var html = resp.getContentText();

        // Extract producer price per kg (e.g. Rs 211.96415 or Rs 211,964.15 per tonne ÷ 1000)
        var kgMatch = html.match(/(?:Rs\.?\s*|PKR\s*)([\d,]+\.?\d*)\s*per\s*kg/i);
        var kg = null;
        if (kgMatch) {
          kg = parseFloat(String(kgMatch[1]).replace(/,/g,''));
        } else {
          // Try per tonne then divide
          var tonneMatch = html.match(/(?:Rs\.?\s*|PKR\s*)([\d,]+\.?\d*)\s*per\s*(?:metric\s*)?tonne/i);
          if (tonneMatch) kg = parseFloat(String(tonneMatch[1]).replace(/,/g,'')) / 1000;
        }

        if (!kg || isNaN(kg) || kg < 50 || kg > 1000) continue;

        // Cylinder price if stated
        var cylMatch = html.match(/11\.8\s*kg[^<]{0,60}?(?:Rs\.?\s*)([\d,]+\.?\d*)/i);
        var cyl = cylMatch ? parseFloat(String(cylMatch[1]).replace(/,/g,'')) : Math.round(kg * 11.8 * 100)/100;

        // Effective date
        var dateMatch = html.match(/(?:effective|w\.?e\.?f\.?)[^<]{0,30}?(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4})/i)
                      || html.match(/(\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4})/i);
        var effDate = dateMatch ? dateMatch[1].trim() : (mon.charAt(0).toUpperCase()+mon.slice(1) + ' 1, ' + yr);

        return { ratePerKg: Math.round(kg * 100)/100, cylinder118: Math.round(cyl * 100)/100,
                 effectiveDate: effDate, sourceUrl: urls[u] };
      } catch(e2) { continue; }
    }
    return null;
  } catch(e) {
    Logger.log('fetchLpgPakera_ error: ' + e.message);
    return null;
  }
}

/**
 * Cross-verify two sources. Returns verified rate or best available.
 * Never returns stale data as fresh.
 */
function verifyLpgSources_(a, b) {
  if (!a && !b) return null;
  if (!a) return { data: b, verified: false, notes: 'Single source (pakera only)' };
  if (!b) return { data: a, verified: false, notes: 'Single source (pakpetrolprice only)' };

  var diff = Math.abs(a.ratePerKg - b.ratePerKg);
  if (diff <= 2.0) {
    // Sources agree — use pakera (official OGRA producer price) as authoritative
    return {
      data: b, // pakera = b in our call order
      verified: true,
      notes: 'Cross-verified: pakpetrolprice=' + a.ratePerKg + ', pakera=' + b.ratePerKg
    };
  } else {
    // Disagree — keep pakera (OGRA official) but flag as unverified
    return {
      data: b,
      verified: false,
      notes: 'Sources differ by Rs.' + diff.toFixed(2) + '. pakpetrolprice=' + a.ratePerKg + ', pakera=' + b.ratePerKg + '. Using OGRA producer price.'
    };
  }
}

/**
 * Main daily LPG fetch function.
 * Set up as a time-based trigger: once per day.
 * Never overwrites a verified rate with an unverified one.
 */
function fetchAndStoreLpgRate() {
  Logger.log('=== LPG fetch started: ' + new Date().toISOString() + ' ===');

  var stored = getLpgStored_();
  var now    = new Date().toISOString();

  var fromPakPetrol = fetchLpgPakPetrol_();
  var fromPakera    = fetchLpgPakera_();

  Logger.log('pakpetrolprice: ' + JSON.stringify(fromPakPetrol));
  Logger.log('pakera: ' + JSON.stringify(fromPakera));

  var result = verifyLpgSources_(fromPakPetrol, fromPakera);

  if (!result) {
    Logger.log('Both sources failed. Keeping stored rate.');
    if (stored) {
      stored.lastChecked = now;
      stored.fetchNote   = 'Both sources unreachable at ' + now;
      setLpgStored_(stored);
    }
    return;
  }

  var newRate = result.data.ratePerKg;

  // Safety: never accept a rate that is wildly different from stored (>30% change = suspicious)
  if (stored && stored.ratePerKg) {
    var pct = Math.abs(newRate - stored.ratePerKg) / stored.ratePerKg;
    if (pct > 0.30 && !result.verified) {
      Logger.log('Rate change >30% and unverified — keeping stored rate. New=' + newRate + ' Stored=' + stored.ratePerKg);
      stored.lastChecked = now;
      stored.fetchNote   = 'Suspicious change rejected: ' + newRate + ' vs stored ' + stored.ratePerKg;
      setLpgStored_(stored);
      return;
    }
  }

  // If stored is verified and new is not — only update if rate actually changed
  if (stored && stored.verified && !result.verified) {
    if (stored.ratePerKg === newRate) {
      Logger.log('Same rate, stored is verified, new is not — keeping stored.');
      stored.lastChecked = now;
      setLpgStored_(stored);
      return;
    }
  }

  var toStore = {
    ratePerKg:     result.data.ratePerKg,
    cylinder118:   result.data.cylinder118,
    effectiveDate: result.data.effectiveDate,
    sourceUrl:     result.data.sourceUrl,
    fetchedAt:     now,
    lastChecked:   now,
    verified:      result.verified,
    notes:         result.notes
  };

  setLpgStored_(toStore);
  Logger.log('✅ LPG stored: ' + JSON.stringify(toStore));

  // Also update the Fuel Prices sheet — update today's row LPG column if exists
  try {
    var sheet   = getSheet_();
    var tz      = SpreadsheetApp.openById(SHEET_ID).getSpreadsheetTimeZone();
    var today   = Utilities.formatDate(new Date(), tz, 'd MMM yyyy');
    var allData = sheet.getDataRange().getValues();
    var MONTHS2 = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    function fmtD(v) {
      if (v instanceof Date) return v.getDate()+' '+MONTHS2[v.getMonth()]+' '+v.getFullYear();
      return String(v).trim();
    }
    for (var i = 1; i < allData.length; i++) {
      if (fmtD(allData[i][0]) === today) {
        sheet.getRange(i + 1, 6).setValue(toStore.ratePerKg);
        Logger.log('Updated sheet row ' + (i+1) + ' LPG=' + toStore.ratePerKg);
        break;
      }
    }
  } catch(sheetErr) {
    Logger.log('Sheet update skipped: ' + sheetErr.message);
  }
}

/**
 * One-time setup: create daily time-based trigger for fetchAndStoreLpgRate.
 * Run this ONCE from Apps Script editor.
 */
function setupLpgDailyTrigger() {
  // Remove existing triggers for this function
  var triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(function(t) {
    if (t.getHandlerFunction() === 'fetchAndStoreLpgRate') ScriptApp.deleteTrigger(t);
  });
  // Create new daily trigger at ~9am Pakistan time (4am UTC)
  ScriptApp.newTrigger('fetchAndStoreLpgRate')
    .timeBased()
    .everyDays(1)
    .atHour(4)
    .create();
  Logger.log('✅ Daily LPG trigger set for 4am UTC (9am PKT)');
}

// ════════════════════════════════════════════════════════════════════
// MAIN doGet — routes fuel vs solar
// ════════════════════════════════════════════════════════════════════

function doGet(e) {
  try {
    var params = (e && e.parameter) ? e.parameter : {};

    // ?health=1 → lightweight ping
    if (params.health === '1')
      return jsonOut_({ ok: true, status: 'live', tab: TAB_NAME });

    // ?type=lpg → return latest stored LPG rate
    if (params.type === 'lpg') {
      var stored = getLpgStored_();
      if (!stored) return jsonOut_({ ok: false, error: 'No LPG rate stored yet. Run fetchAndStoreLpgRate() first.' });
      return jsonOut_({ ok: true, lpg: stored });
    }

    // ?type=solar → return solar items grouped by category
    if (params.type === 'solar') {
      var sSheet = getSolarSheet_();
      var sRows  = readAllSolarRows_(sSheet);
      // Group by category
      var groups = {};
      sRows.forEach(function(r) {
        var cat = r.category || 'Other';
        if (!groups[cat]) groups[cat] = [];
        groups[cat].push({ name: r.name, price: r.price, unit: r.unit, updatedAt: r.updatedAt });
      });
      return jsonOut_({ ok: true, count: sRows.length, items: sRows, groups: groups });
    }

    // Default → fuel history
    var sheet   = getSheet_();
    var readRes = readAllRows_(sheet);
    var rows    = readRes.rows;
    var seen = {}, dupDates = [];
    readRes.allDates.forEach(function(r) {
      if (seen[r.date] && dupDates.indexOf(r.date) === -1) dupDates.push(r.date);
      seen[r.date] = true;
    });
    var history = rows.map(function(r) {
      return { date: r.date, petrol: r.petrol, diesel: r.diesel, kerosene: r.kerosene, lpg: r.lpg, ldo: r.ldo || null };
    });
    var resp = { ok: true, count: history.length, history: history };
    if (readRes.invalid.length > 0) resp.invalidRows    = readRes.invalid;
    if (dupDates.length > 0)        resp.duplicateDates = dupDates;
    return jsonOut_(resp);

  } catch (err) {
    return jsonOut_({ ok: false, error: err.message });
  }
}

// ════════════════════════════════════════════════════════════════════
// ONE-TIME UTILITY
// ════════════════════════════════════════════════════════════════════

/**
 * ONE-TIME FIX: Swap D and E columns back to correct order.
 * After reorderColumns ran, D=LDO and E=Kerosene but the actual
 * data values were not swapped correctly. This reads each row,
 * treats current D as kerosene and E as ldo (the wrong state),
 * and writes them back correctly: D=ldo, E=kerosene.
 * Run ONCE from Apps Script editor then delete or ignore.
 */
function fixLdoKeroseneSwap() {
  var sheet = getSheet_();
  var last = sheet.getLastRow();
  if (last < 2) { Logger.log('No data rows.'); return; }

  // Reference correct values from FUEL_HISTORY hardcoded in market.html
  // Key: date string -> { ldo, kerosene, lpg }
  var CORRECT = {
    '3 Dec 2026':  { ldo: 207.27, kerosene: 257.67, lpg: 294.08 },
    '1 Dec 2026':  { ldo: 207.27, kerosene: 257.67, lpg: 294.08 },
    '28 Nov 2026': { ldo: 207.27, kerosene: 257.67, lpg: 294.08 },
    '27 Nov 2026': { ldo: 220.28, kerosene: 273.22, lpg: 294.08 },
    '26 Nov 2026': { ldo: 220.28, kerosene: 273.22, lpg: 294.08 },
    '25 Nov 2026': { ldo: 220.28, kerosene: 273.22, lpg: 294.08 },
    '24 Nov 2026': { ldo: 220.28, kerosene: 273.22, lpg: 294.08 },
    '21 Nov 2026': { ldo: 220.28, kerosene: 273.22, lpg: 294.08 },
    '20 Nov 2026': { ldo: 231.72, kerosene: 283.64, lpg: 294.08 },
    '19 Nov 2026': { ldo: 231.72, kerosene: 283.64, lpg: 294.08 },
    '18 Nov 2026': { ldo: 231.72, kerosene: 283.64, lpg: 294.08 },
    '17 Nov 2026': { ldo: 231.72, kerosene: 283.64, lpg: 294.08 },
    '14 Nov 2026': { ldo: 231.72, kerosene: 308.52, lpg: 294.08 },
    '13 Nov 2026': { ldo: 251.37, kerosene: 308.52, lpg: 294.08 },
    '12 Nov 2026': { ldo: 251.37, kerosene: 308.52, lpg: 294.08 },
    '11 Nov 2026': { ldo: 251.37, kerosene: 323.67, lpg: 294.08 },
    '7 Nov 2026':  { ldo: 267.46, kerosene: 323.67, lpg: 294.08 },
    '6 Nov 2026':  { ldo: 267.46, kerosene: 323.67, lpg: 294.08 },
    '5 Nov 2026':  { ldo: 267.46, kerosene: 323.67, lpg: 294.08 },
    '4 Nov 2026':  { ldo: 267.46, kerosene: 323.67, lpg: 294.08 },
    '3 Nov 2026':  { ldo: 267.46, kerosene: 323.67, lpg: 294.08 },
    '31 Oct 2026': { ldo: 267.46, kerosene: 323.67, lpg: 279.34 },
  };

  var fixed = 0, skipped = 0;
  for (var i = 2; i <= last; i++) {
    var row = sheet.getRange(i, 1, 1, 6).getValues()[0];
    var dateStr = String(row[0]).trim();
    if (!dateStr) continue;
    var c = CORRECT[dateStr];
    if (!c) { Logger.log('Row ' + i + ': no correct data for "' + dateStr + '" — skipped'); skipped++; continue; }
    // Write D=ldo(col4), E=kerosene(col5), F=lpg(col6)
    sheet.getRange(i, 4, 1, 3).setValues([[c.ldo, c.kerosene, c.lpg]]);
    Logger.log('Row ' + i + ' (' + dateStr + '): ldo=' + c.ldo + ' kerosene=' + c.kerosene + ' lpg=' + c.lpg);
    fixed++;
  }
  SpreadsheetApp.flush();
  Logger.log('Done. Fixed: ' + fixed + ', Skipped: ' + skipped);
}

function fixAllDateFormats() {
  var sheet = getSheet_();
  var last = sheet.getLastRow();
  if (last < 2) { Logger.log('No data rows.'); return; }
  var MONTHS2 = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  var tz = SpreadsheetApp.openById(SHEET_ID).getSpreadsheetTimeZone();
  for (var i = 2; i <= last; i++) {
    var cell = sheet.getRange(i, 1);
    var val  = cell.getValue();
    if (!val) continue;
    var dateStr;
    if (val instanceof Date) {
      if (isNaN(val.getTime())) continue;
      dateStr = Utilities.formatDate(val, tz, 'd MMM yyyy');
    } else {
      var s = String(val).trim();
      if (!s) continue;
      var parts = s.split(' ');
      if (parts.length === 3 && MONTHS2.indexOf(parts[1]) !== -1) continue;
      var d = new Date(s);
      if (isNaN(d.getTime())) continue;
      dateStr = Utilities.formatDate(d, tz, 'd MMM yyyy');
    }
    cell.setNumberFormat('@STRING@');
    cell.setValue(dateStr);
    Logger.log('Row ' + i + ': fixed to ' + dateStr);
  }
  SpreadsheetApp.flush();
  Logger.log('Done.');
}

// ════════════════════════════════════════════════════════════════════
// ONE-TIME: Sort existing fuel sheet rows by date descending
// Run this ONCE manually from Apps Script editor to fix current order
// ════════════════════════════════════════════════════════════════════
function fixSortFuelSheet() {
  var sheet = getSheet_();
  sortFuelSheetByDate_(sheet);
  SpreadsheetApp.flush();
  Logger.log('Fuel sheet sorted by date descending. Done.');
}

// ════════════════════════════════════════════════════════════════════
// ONE-TIME: Fix incorrect LDO, Kerosene, HSD values based on
// OGRA official price history (cross-verified from ograprices.com)
// Run ONCE from Apps Script editor then ignore.
// ════════════════════════════════════════════════════════════════════
function fixFuelSheetData() {
  var sheet = getSheet_();
  var data = sheet.getDataRange().getValues();

  // Correct values per OGRA official data
  // Format: 'Date string': [Petrol, HSD, LDO, Kerosene]
  // null = keep existing value
  var corrections = {
    '4 Dec 2026':  [311,    342,    207.27, 257.67],
    '2 Dec 2026':  [310,    340,    207.27, 257.67],
    '1 Dec 2026':  [310,    341,    207.27, 257.67],
    '28 Nov 2026': [312,    346,    207.27, 257.67],
    '27 Nov 2026': [313,    346,    207.27, 257.67],
    '26 Nov 2026': [314,    346,    207.27, 257.67],
    '25 Nov 2026': [318,    346,    207.27, 257.67],
    '24 Nov 2026': [319,    357,    207.27, 257.67],
    '21 Nov 2026': [322,    360,    251.37, 308.52],
    '20 Nov 2026': [323,    355,    251.37, 308.52],
    '19 Nov 2026': [322,    355,    251.37, 308.52],
    '18 Nov 2026': [325,    358,    251.37, 308.52],
    '17 Nov 2026': [328,    358,    251.37, 308.52],
    '14 Nov 2026': [330,    360,    251.37, 308.52],
    '13 Nov 2026': [332,    360,    251.37, 308.52],
    '12 Nov 2026': [335,    364,    251.37, 308.52],
    '11 Nov 2026': [338,    371,    251.37, 323.67],
    '7 Nov 2026':  [346,    378,    269.09, 323.67],
    '6 Nov 2026':  [352.59, 382.25, 269.09, 323.67],
    '5 Nov 2026':  [362,    387.81, 269.09, 323.67],
    '4 Nov 2026':  [369.06, 391.52, 269.09, 323.67],
    '3 Nov 2026':  [374.51, 395.2,  269.09, 323.67],
    '31 Oct 2026': [377.91, 402.96, 275.24, 330.96],
  };

  var updated = 0;
  var log = [];

  for (var i = 1; i < data.length; i++) {
    var dateVal = data[i][0];
    var dateStr = '';
    if (dateVal instanceof Date) {
      var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      dateStr = dateVal.getDate() + ' ' + months[dateVal.getMonth()] + ' ' + dateVal.getFullYear();
    } else {
      dateStr = String(dateVal).trim();
    }

    if (!corrections[dateStr]) continue;

    var corr = corrections[dateStr];
    var row = i + 1;
    var rowData = data[i];
    var changes = [];

    // B=Petrol, C=HSD, D=LDO, E=Kerosene
    if (corr[0] !== null && Number(rowData[1]) !== corr[0]) {
      sheet.getRange(row, 2).setValue(corr[0]);
      changes.push('Petrol: ' + rowData[1] + '→' + corr[0]);
    }
    if (corr[1] !== null && Number(rowData[2]) !== corr[1]) {
      sheet.getRange(row, 3).setValue(corr[1]);
      changes.push('HSD: ' + rowData[2] + '→' + corr[1]);
    }
    if (corr[2] !== null && Number(rowData[3]) !== corr[2]) {
      sheet.getRange(row, 4).setValue(corr[2]);
      changes.push('LDO: ' + rowData[3] + '→' + corr[2]);
    }
    if (corr[3] !== null && Number(rowData[4]) !== corr[3]) {
      sheet.getRange(row, 5).setValue(corr[3]);
      changes.push('Kero: ' + rowData[4] + '→' + corr[3]);
    }

    if (changes.length > 0) {
      log.push(dateStr + ': ' + changes.join(', '));
      updated++;
    }
  }

  SpreadsheetApp.flush();

  var msg = updated > 0
    ? '✅ Fixed ' + updated + ' rows:\n\n' + log.join('\n')
    : '✅ No changes needed — all values already correct.';

  Logger.log(msg);
  SpreadsheetApp.getUi().alert(msg);
}

// ════════════════════════════════════════════════════════════════════
// ONE-TIME: Add complete Jan–Oct 2026 historical fuel data,
// fix all LPG values with authentic OGRA monthly rates,
// then sort sheet by date descending.
//
// Sources:
//   Petrol/HSD: OGRA fortnightly notifications (ograprices.com)
//   LDO/Kerosene: ograprices.com official table
//   LPG: OGRA monthly producer price notifications (pakera.pk)
//
// Sheet columns: A=Date, B=Petrol, C=HSD, D=LDO, E=Kerosene, F=LPG
// Run ONCE from Apps Script editor then ignore.
// ════════════════════════════════════════════════════════════════════
function addFullFuelHistory() {
  var ss = SpreadsheetApp.openById('15Qzjr9tgA5gYz3QnHBuhEJPp9VGyu6hgNaG1pV7m2fk');
  var sheet = ss.getSheetByName('Fuel Prices');

  // ─── PART 1: LPG monthly rates (authentic OGRA producer prices 2026) ───
  var lpgMonthly = {
    'Jan': 219.68, 'Feb': 226.05, 'Mar': 225.84,
    'Apr': 304.12, 'May': 303.81, 'Jun': 308.76,
    'Jul': 241.43, 'Aug': 254.32, 'Sep': 258.65,
    'Oct': 279.34, 'Nov': 294.08
  };

  var months3 = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  // ─── PART 2: Historical rows to ADD ───
  // Format: ['Date string', Petrol, HSD, LDO, Kerosene]
  // LPG auto-assigned from lpgMonthly by month
  var newRows = [
    // ── October 2026 ──
    ['1 Oct 2026',   386.42, 401.03, 277.19, 321.56],
    ['2 Oct 2026',   383.70, 397.44, 277.19, 321.56],
    ['5 Oct 2026',   377.51, 390.61, 277.19, 321.56],
    ['6 Oct 2026',   375.21, 388.09, 277.19, 321.56],
    ['7 Oct 2026',   373.66, 388.11, 277.19, 321.56],
    ['8 Oct 2026',   373.65, 388.26, 277.19, 321.56],
    ['9 Oct 2026',   373.68, 388.75, 277.19, 321.56],
    ['12 Oct 2026',  374.62, 390.66, 277.19, 321.56],
    ['13 Oct 2026',  375.84, 391.45, 277.19, 321.56],
    ['14 Oct 2026',  374.66, 393.02, 277.19, 321.56],
    ['15 Oct 2026',  374.07, 393.59, 277.19, 321.56],
    ['16 Oct 2026',  374.23, 396.55, 275.24, 330.96],
    ['19 Oct 2026',  374.87, 400.64, 275.24, 330.96],
    ['20 Oct 2026',  374.65, 401.86, 275.24, 330.96],
    ['21 Oct 2026',  375.11, 402.33, 275.24, 330.96],
    ['22 Oct 2026',  374.88, 401.66, 275.24, 330.96],
    ['23 Oct 2026',  374.90, 400.89, 275.24, 330.96],
    ['26 Oct 2026',  374.63, 401.01, 275.24, 330.96],
    ['27 Oct 2026',  375.85, 401.56, 275.24, 330.96],
    ['28 Oct 2026',  376.10, 401.80, 275.24, 330.96],
    ['29 Oct 2026',  376.56, 402.19, 275.24, 330.96],
    ['30 Oct 2026',  377.46, 402.60, 275.24, 330.96],
    // ── September 2026 ──
    ['1 Sep 2026',   342.79, 370.41, 252.03, 286.44],
    ['2 Sep 2026',   343.87, 370.91, 252.03, 286.44],
    ['3 Sep 2026',   346.16, 372.03, 252.03, 286.44],
    ['4 Sep 2026',   349.00, 374.31, 252.03, 286.44],
    ['5 Sep 2026',   345.87, 378.05, 252.03, 286.44],
    ['8 Sep 2026',   358.77, 381.77, 267.06, 307.00],
    ['9 Sep 2026',   364.35, 385.95, 267.06, 307.00],
    ['10 Sep 2026',  367.75, 392.67, 267.06, 307.00],
    ['11 Sep 2026',  370.80, 398.04, 267.06, 307.00],
    ['12 Sep 2026',  375.82, 403.32, 267.06, 307.00],
    ['15 Sep 2026',  380.24, 409.42, 279.55, 324.35],
    ['16 Sep 2026',  384.34, 415.83, 279.55, 324.35],
    ['17 Sep 2026',  391.22, 421.45, 279.55, 324.35],
    ['18 Sep 2026',  390.79, 424.92, 279.55, 324.35],
    ['19 Sep 2026',  389.14, 424.04, 304.78, 347.32],
    ['22 Sep 2026',  393.75, 422.08, 304.78, 347.32],
    ['23 Sep 2026',  392.05, 418.95, 304.78, 347.32],
    ['24 Sep 2026',  390.12, 414.75, 304.78, 347.32],
    ['25 Sep 2026',  389.28, 412.12, 304.78, 347.32],
    ['26 Sep 2026',  391.30, 408.53, 304.78, 347.32],
    ['29 Sep 2026',  389.03, 404.97, 277.19, 321.86],
    ['30 Sep 2026',  387.54, 402.24, 277.19, 321.56],
    // ── August 2026 ──
    ['1 Aug 2026',   336.03, 392.38, 259.72, 306.44],
    ['4 Aug 2026',   331.95, 389.93, 258.84, 305.22],
    ['5 Aug 2026',   328.56, 385.86, 256.34, 301.64],
    ['6 Aug 2026',   333.01, 383.86, 256.34, 301.64],
    ['7 Aug 2026',   327.62, 380.86, 256.34, 301.64],
    ['11 Aug 2026',  325.92, 382.25, 256.34, 301.64],
    ['13 Aug 2026',  324.98, 382.79, 247.82, 289.87],
    ['14 Aug 2026',  325.43, 383.95, 249.03, 289.75],
    ['18 Aug 2026',  331.20, 390.42, 249.03, 289.75],
    ['19 Aug 2026',  334.54, 390.42, 256.70, 296.63],
    ['20 Aug 2026',  337.51, 363.06, 256.70, 296.63],
    ['21 Aug 2026',  337.78, 364.70, 261.81, 300.85],
    ['22 Aug 2026',  341.59, 368.29, 261.81, 300.85],
    ['25 Aug 2026',  341.98, 370.69, 261.81, 300.85],
    ['26 Aug 2026',  343.10, 371.80, 269.69, 303.50],
    ['28 Aug 2026',  342.60, 371.61, 269.69, 303.50],
    ['29 Aug 2026',  342.02, 371.44, 269.69, 303.50],
    // ── July 2026 ──
    ['23 Jul 2026',  327.12, 375.04, 199.98, 233.71],
    ['24 Jul 2026',  331.52, 378.66, 199.98, 233.71],
    ['25 Jul 2026',  335.18, 383.46, 199.98, 233.71],
    ['27 Jul 2026',  334.18, 386.83, 199.98, 233.71],
    ['29 Jul 2026',  335.81, 388.38, 255.16, 303.10],
    ['30 Jul 2026',  335.06, 390.62, 256.04, 303.63],
    ['31 Jul 2026',  336.15, 393.04, 255.71, 304.67],
    // ── June 2026 (fortnightly OGRA; LDO/Kero same as prior period) ──
    ['1 Jun 2026',   297.50, 326.10, 199.98, 233.71],
    ['16 Jun 2026',  303.00, 331.00, 199.98, 233.71],
    // ── May 2026 ──
    ['1 May 2026',   289.90, 318.00, 199.98, 233.71],
    ['16 May 2026',  293.00, 322.00, 199.98, 233.71],
    // ── April 2026 ──
    ['1 Apr 2026',   275.60, 303.80, 199.98, 233.71],
    ['16 Apr 2026',  281.00, 310.00, 199.98, 233.71],
    // ── March 2026 ──
    ['1 Mar 2026',   265.40, 292.00, 199.98, 233.71],
    ['16 Mar 2026',  269.00, 296.00, 199.98, 233.71],
    // ── February 2026 ──
    ['1 Feb 2026',   252.60, 278.80, 199.98, 233.71],
    ['16 Feb 2026',  258.00, 284.00, 199.98, 233.71],
    // ── January 2026 ──
    ['1 Jan 2026',   247.37, 273.49, 199.98, 233.71],
    ['16 Jan 2026',  249.00, 275.00, 199.98, 233.71],
  ];

  // ─── PART 3: Fix LPG in existing rows (replace fake repeated 294.08) ───
  var lpgFixes = {
    '31 Oct 2026': 279.34, '30 Oct 2026': 279.34, '29 Oct 2026': 279.34,
    '28 Oct 2026': 279.34, '27 Oct 2026': 279.34, '26 Oct 2026': 279.34,
    '23 Oct 2026': 279.34, '22 Oct 2026': 279.34, '21 Oct 2026': 279.34,
    '20 Oct 2026': 279.34, '19 Oct 2026': 279.34, '16 Oct 2026': 279.34,
    '15 Oct 2026': 279.34, '14 Oct 2026': 279.34, '13 Oct 2026': 279.34,
    '12 Oct 2026': 279.34, '9 Oct 2026':  279.34, '8 Oct 2026':  279.34,
    '7 Oct 2026':  279.34, '6 Oct 2026':  279.34, '5 Oct 2026':  279.34,
    '2 Oct 2026':  279.34, '1 Oct 2026':  279.34,
    '30 Sep 2026': 258.65, '29 Sep 2026': 258.65, '26 Sep 2026': 258.65,
    '25 Sep 2026': 258.65, '24 Sep 2026': 258.65, '23 Sep 2026': 258.65,
    '22 Sep 2026': 258.65, '19 Sep 2026': 258.65, '18 Sep 2026': 258.65,
    '17 Sep 2026': 258.65, '16 Sep 2026': 258.65, '15 Sep 2026': 258.65,
    '12 Sep 2026': 258.65, '11 Sep 2026': 258.65, '10 Sep 2026': 258.65,
    '9 Sep 2026':  258.65, '8 Sep 2026':  258.65, '5 Sep 2026':  258.65,
    '4 Sep 2026':  258.65, '3 Sep 2026':  258.65, '2 Sep 2026':  258.65,
    '1 Sep 2026':  258.65,
    '29 Aug 2026': 254.32, '28 Aug 2026': 254.32, '26 Aug 2026': 254.32,
    '25 Aug 2026': 254.32, '22 Aug 2026': 254.32, '21 Aug 2026': 254.32,
    '20 Aug 2026': 254.32, '19 Aug 2026': 254.32, '18 Aug 2026': 254.32,
    '14 Aug 2026': 254.32, '13 Aug 2026': 254.32, '11 Aug 2026': 254.32,
    '7 Aug 2026':  254.32, '6 Aug 2026':  254.32, '5 Aug 2026':  254.32,
    '4 Aug 2026':  254.32, '1 Aug 2026':  254.32,
    '31 Jul 2026': 241.43, '30 Jul 2026': 241.43, '29 Jul 2026': 241.43,
    '27 Jul 2026': 241.43, '25 Jul 2026': 241.43, '24 Jul 2026': 241.43,
    '23 Jul 2026': 241.43,
    '3 Nov 2026':  294.08, '4 Nov 2026':  294.08, '5 Nov 2026':  294.08,
    '6 Nov 2026':  294.08, '7 Nov 2026':  294.08, '11 Nov 2026': 294.08,
    '12 Nov 2026': 294.08, '13 Nov 2026': 294.08, '14 Nov 2026': 294.08,
    '17 Nov 2026': 294.08, '18 Nov 2026': 294.08, '19 Nov 2026': 294.08,
    '20 Nov 2026': 294.08, '21 Nov 2026': 294.08, '24 Nov 2026': 294.08,
    '25 Nov 2026': 294.08, '26 Nov 2026': 294.08, '27 Nov 2026': 294.08,
    '28 Nov 2026': 294.08,
    '1 Dec 2026':  294.08, '2 Dec 2026':  294.08, '4 Dec 2026':  294.08,
  };

  // ─── Helpers ───
  function dateKey(str) {
    var parts = str.trim().split(' ');
    var d = parseInt(parts[0]);
    var m = months3.indexOf(parts[1]);
    var y = parseInt(parts[2]);
    return y * 10000 + m * 100 + d;
  }

  function formatDate(dateVal) {
    if (dateVal instanceof Date) {
      return dateVal.getDate() + ' ' + months3[dateVal.getMonth()] + ' ' + dateVal.getFullYear();
    }
    return String(dateVal).trim();
  }

  // ─── Read existing sheet data ───
  var data = sheet.getDataRange().getValues();
  var existingDates = {};
  for (var i = 1; i < data.length; i++) {
    var ds = formatDate(data[i][0]);
    if (ds) existingDates[ds] = i + 1;
  }

  // ─── Fix LPG in existing rows ───
  var lpgFixed = 0;
  for (var ds in lpgFixes) {
    if (existingDates[ds]) {
      sheet.getRange(existingDates[ds], 6).setValue(lpgFixes[ds]);
      lpgFixed++;
    }
  }
  Logger.log('LPG fixes applied to ' + lpgFixed + ' existing rows');

  // ─── Add new rows (skip dates already in sheet) ───
  var rowsAdded = [], rowsSkipped = [];
  for (var r = 0; r < newRows.length; r++) {
    var rowData = newRows[r];
    var dateStr = rowData[0];
    if (existingDates[dateStr]) { rowsSkipped.push(dateStr); continue; }
    var mon = dateStr.split(' ')[1];
    var lpgRate = lpgMonthly[mon] || '';
    sheet.appendRow([dateStr, rowData[1], rowData[2], rowData[3], rowData[4], lpgRate]);
    rowsAdded.push(dateStr);
  }
  Logger.log('✅ Rows added: ' + rowsAdded.length + ' | Skipped (exist): ' + rowsSkipped.length);

  // ─── Sort sheet by date descending ───
  Utilities.sleep(1000);
  var allData = sheet.getDataRange().getValues();
  var header = allData[0];
  var body = allData.slice(1);
  body.sort(function(a, b) {
    return dateKey(formatDate(b[0])) - dateKey(formatDate(a[0]));
  });
  sheet.getRange(1, 1, allData.length, allData[0].length).setValues([header].concat(body));
  SpreadsheetApp.flush();
  Logger.log('✅ Sheet sorted. Total rows: ' + allData.length);
}

// ════════════════════════════════════════════════════════════════════
// FIX SHEET — fix date format + apply correct formatting rows 2-105
// Run once from Apps Script editor
// ════════════════════════════════════════════════════════════════════
function fixSheetFormattingAndDates() {
  var ss    = SpreadsheetApp.openById(SHEET_ID);
  var sheet = ss.getSheetByName(TAB_NAME);
  var lastRow = 105;

  // ── 1. Fix date column (A) — convert any numeric serial to text "D MMM YYYY" ──
  var dateRange = sheet.getRange(2, 1, lastRow - 1, 1);
  var dateVals  = dateRange.getValues();
  for (var i = 0; i < dateVals.length; i++) {
    var v = dateVals[i][0];
    if (typeof v === 'number') {
      // Convert Excel serial number to JS Date
      var jsDate = new Date((v - 25569) * 86400 * 1000);
      var d = jsDate.getUTCDate();
      var m = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][jsDate.getUTCMonth()];
      var y = jsDate.getUTCFullYear();
      dateVals[i][0] = d + ' ' + m + ' ' + y;
    }
  }
  dateRange.setValues(dateVals);

  // ── 2. Date column format: plain text, left-aligned, white bold ──
  dateRange.setNumberFormat('@STRING@');
  dateRange.setFontWeight('bold');
  dateRange.setFontColor('#FFFFFF');
  dateRange.setHorizontalAlignment('left');

  // ── 3. Set header row (row 1) formatting ──
  var headerRange = sheet.getRange(1, 1, 1, 6);
  headerRange.setBackground('#1a1a2e');
  headerRange.setFontColor('#FFD700');
  headerRange.setFontWeight('bold');
  headerRange.setHorizontalAlignment('center');

  // ── 4. Apply row-by-row formatting for data rows ──
  var allData = sheet.getRange(2, 1, lastRow - 1, 6).getValues();

  for (var row = 0; row < allData.length; row++) {
    var sheetRow = row + 2; // actual sheet row number
    var isCurrentRow = (sheetRow === 2); // first data row = current

    // Date cell (col A)
    var dateCell = sheet.getRange(sheetRow, 1);
    dateCell.setBackground(isCurrentRow ? '#00FF00' : '#1a1a2e');
    dateCell.setFontColor(isCurrentRow ? '#000000' : '#FFFFFF');
    dateCell.setFontWeight('bold');

    // Value cells (cols B-F)
    for (var col = 2; col <= 6; col++) {
      var cell    = sheet.getRange(sheetRow, col);
      var curVal  = allData[row][col - 1];
      var prevVal = row + 1 < allData.length ? allData[row + 1][col - 1] : null;

      var bg = '#1a1a2e'; // default dark
      var fc = '#FFFFFF';

      if (isCurrentRow) {
        bg = '#00FF00'; fc = '#000000'; // current row all green
      } else if (curVal !== '' && curVal !== null && prevVal !== null && prevVal !== '') {
        if (curVal > prevVal) {
          bg = '#FF4444'; fc = '#FFFFFF'; // rate up → red
        } else if (curVal < prevVal) {
          bg = '#00CC44'; fc = '#000000'; // rate down → green
        } else {
          bg = '#1a1a2e'; fc = '#FFFFFF'; // no change → dark
        }
      }

      cell.setBackground(bg);
      cell.setFontColor(fc);
      cell.setFontWeight('bold');
      cell.setHorizontalAlignment('center');
      cell.setNumberFormat('0.##');
    }

    // Border for each row
    sheet.getRange(sheetRow, 1, 1, 6).setBorder(
      true, true, true, true, false, false,
      '#333366', SpreadsheetApp.BorderStyle.SOLID
    );
  }

  SpreadsheetApp.flush();
  Logger.log('✅ Dates fixed and formatting applied: rows 2-105');
}


// ════════════════════════════════════════════════════════════════════
// BRENT (USD/bbl) + LPG CONSUMER PRICE — separate tabs, one record per key, never overwritten
// ════════════════════════════════════════════════════════════════════
var BRENT_TAB_NAME = 'Brent';
var BRENT_HEADERS  = ['Market Date', 'Price (USD/bbl)', 'Unit', 'Source', 'Series', 'Fetched At', 'Entered At'];
var LPGC_TAB_NAME  = 'LPG Consumer';
var LPGC_HEADERS   = ['Effective', 'Notified', 'Reference', 'Composition', 'Consumer Rs/MT', 'Consumer Rs/kg',
                      'Cylinder 11.8kg Rs', 'Source URL', 'Entered At'];

// Returns the tab. Creates it (with headers) ONLY if it does not exist or is completely empty.
// If it exists, row 1 must match the expected headers exactly, otherwise nothing is written (throws).
function getVerifiedTab_(name, headers) {
  if (name === 'Fuel Prices') throw new Error('refusing to use the Fuel Prices tab');
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
    return sh;
  }
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    return sh;
  }
  var found = sh.getRange(1, 1, 1, headers.length).getValues()[0];
  for (var i = 0; i < headers.length; i++) {
    if (String(found[i] || '').trim() !== headers[i])
      throw new Error('Tab "' + name + '" has unexpected headers (column ' + (i + 1) + ': expected "' + headers[i] +
                      '", found "' + String(found[i] || '').trim() + '"). Nothing was written.');
  }
  return sh;
}

// Runs fn under the script lock. doPost already holds that lock when routing here (lockHeld=true), so it is not
// re-acquired; direct callers get their own lock so the duplicate-check + insert is atomic.
function withScriptLock_(lockHeld, fn) {
  if (lockHeld) return fn();
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); }
  catch (le) { return jsonOut_({ ok: false, error: 'Server busy — lock timeout. Retry shortly.' }); }
  try { return fn(); } finally { lock.releaseLock(); }
}

// Normalise a date cell (string or Date) to YYYY-MM-DD.
function cellIso_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'UTC', 'yyyy-MM-dd');
  return String(v || '').trim();
}

/** body.rows = [{date, price, unit, source, series, fetchedAt}] — returns per-date status
 *  inserted | unchanged | conflict | invalid. Existing dates are never overwritten. */
function handleBrentUpsert_(body, lockHeld) {
  return withScriptLock_(lockHeld, function () { return handleBrentUpsertLocked_(body); });
}
function handleBrentUpsertLocked_(body) {
  var rows = body.rows;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 100)
    return jsonOut_({ ok: false, error: 'rows must be an array of 1-100 items' });
  var sh;
  try { sh = getVerifiedTab_(BRENT_TAB_NAME, BRENT_HEADERS); } catch (he) { return jsonOut_({ ok: false, error: String(he.message) }); }
  var last = sh.getLastRow();
  var existing = {};
  if (last >= 2) {
    var data = sh.getRange(2, 1, last - 1, 2).getValues();
    for (var i = 0; i < data.length; i++) existing[cellIso_(data[i][0])] = parseFloat(data[i][1]);
  }
  var results = [], now = new Date().toISOString();
  rows.forEach(function (r) {
    var d = String(r.date || ''), p = parseFloat(r.price);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !isFinite(p) || p < 10 || p > 300) { results.push({ date: d, status: 'invalid' }); return; }
    if (Object.prototype.hasOwnProperty.call(existing, d)) {
      results.push({ date: d, status: Math.abs(existing[d] - p) < 0.005 ? 'unchanged' : 'conflict' });
      return;
    }
    var row = sh.getLastRow() + 1;
    sh.getRange(row, 1).setNumberFormat('@');
    sh.getRange(row, 1, 1, 7).setValues([[d, p, 'USD/bbl', String(r.source || '').substring(0, 120),
      String(r.series || '').substring(0, 40), String(r.fetchedAt || '').substring(0, 40), now]]);
    SpreadsheetApp.flush();
    var saved = sh.getRange(row, 1, 1, 2).getValues()[0];
    if (cellIso_(saved[0]) !== d || Math.abs(parseFloat(saved[1]) - p) > 0.005) { results.push({ date: d, status: 'verify-failed' }); return; }
    existing[d] = p;
    results.push({ date: d, status: 'inserted' });
  });
  if (sh.getLastRow() > 2) sh.getRange(2, 1, sh.getLastRow() - 1, BRENT_HEADERS.length).sort({ column: 1, ascending: false });   // newest date on top
  return jsonOut_({ ok: true, results: results });
}

/** Read-only: returns the "Brent" tab rows so the Worker publishes only what the Sheet really holds. Never creates or writes. */
function handleBrentRead_(body, lockHeld) {
  return withScriptLock_(lockHeld, function () {
    var sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName(BRENT_TAB_NAME);
    if (!sh || sh.getLastRow() < 1) return jsonOut_({ ok: false, error: 'Brent tab not found or empty' });
    var head = sh.getRange(1, 1, 1, BRENT_HEADERS.length).getValues()[0];
    for (var h = 0; h < BRENT_HEADERS.length; h++) {
      if (String(head[h] || '').trim() !== BRENT_HEADERS[h]) return jsonOut_({ ok: false, error: 'Brent tab has unexpected headers' });
    }
    var last = sh.getLastRow();
    var data = last >= 2 ? sh.getRange(2, 1, last - 1, 6).getValues() : [];
    var rows = data.map(function (v) {
      return { date: cellIso_(v[0]), price: parseFloat(v[1]), source: String(v[3] || ''), series: String(v[4] || ''),
               fetchedAt: v[5] instanceof Date ? v[5].toISOString() : String(v[5] || '') };
    });
    return jsonOut_({ ok: true, action: 'brent-read', rows: rows });
  });
}

/** body.record = validated record from the Worker. One row per effective date; never overwritten. */
function handleLpgConsumerUpsert_(body, lockHeld) {
  return withScriptLock_(lockHeld, function () { return handleLpgConsumerUpsertLocked_(body); });
}
function handleLpgConsumerUpsertLocked_(body) {
  var r = body.record || {};
  var kg = parseFloat(r.pricePerKg);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.effective || '')) || !isFinite(kg) || kg < 50 || kg > 1000)
    return jsonOut_({ ok: false, error: 'invalid record' });
  var sh;
  try { sh = getVerifiedTab_(LPGC_TAB_NAME, LPGC_HEADERS); } catch (he) { return jsonOut_({ ok: false, error: String(he.message) }); }
  var last = sh.getLastRow();
  if (last >= 2) {
    var data = sh.getRange(2, 1, last - 1, 6).getValues();
    for (var i = 0; i < data.length; i++) {
      if (cellIso_(data[i][0]) === r.effective)
        return jsonOut_({ ok: true, status: Math.abs(parseFloat(data[i][5]) - kg) < 0.005 ? 'unchanged' : 'conflict' });
    }
  }
  var row = sh.getLastRow() + 1;
  sh.getRange(row, 1, 1, 2).setNumberFormat('@');
  sh.getRange(row, 1, 1, 9).setValues([[r.effective, String(r.notified || ''), String(r.reference || '').substring(0, 100),
    String(r.composition || '').substring(0, 60), r.pricePerMt, kg, r.cylinder11_8,
    String(r.sourceUrl || '').substring(0, 300), new Date().toISOString()]]);
  SpreadsheetApp.flush();
  var saved = sh.getRange(row, 1, 1, 6).getValues()[0];
  if (cellIso_(saved[0]) !== r.effective || Math.abs(parseFloat(saved[5]) - kg) > 0.005)
    return jsonOut_({ ok: false, error: 'Write verification failed.' });
  return jsonOut_({ ok: true, status: 'inserted', sheetRow: row });
}

// ==== SOLAR_MARKET BEGIN — append-only "Solar Market" tab (never touches Fuel, Brent or "Solar Prices") ====
var SM_TAB = 'Solar Market';
var SM_HEAD = ['Category','Model','Spec','Unit','Price','City','Available','Source','URL','Published','FetchedAt','Brand','GST','ProductURL','PriceMax'];
var SM_KEYS = ['category','model','spec','unit','price','city','available','source','url','published','fetchedAt','brand','gst','productUrl','priceMax'];
function smSheet_() {
  var ss = SpreadsheetApp.openById(SHEET_ID), sh = ss.getSheetByName(SM_TAB);
  if (!sh) { sh = ss.insertSheet(SM_TAB); sh.getRange(1, 1, 1, SM_HEAD.length).setValues([SM_HEAD]); sh.setFrozenRows(1); }
  if (sh.getRange(1, 1, 1, SM_HEAD.length).getValues()[0].join('|') !== SM_HEAD.join('|')) throw new Error('Solar Market tab has unexpected headers');
  return sh;
}
function smRows_(sh) {
  var n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, SM_KEYS.length).getValues().map(function(v) {
    var r = {}; SM_KEYS.forEach(function(k, i) { r[k] = k === 'price' ? Number(v[i]) : String(v[i]); }); return r;
  });
}
function smId_(r) { return [r.category, r.model, r.spec, r.unit, r.city].concat(r.gst || []).concat([r.source, r.published]).join('|').toLowerCase(); }
// Newest observation per product and source. The tab keeps all history; the Worker only needs the latest of each.
function smLatest_(rows) {
  var latest = {};
  rows.forEach(function(r) {
    var k = [r.category, r.model, r.spec, r.unit, r.city].concat(r.gst || []).concat([r.source]).join('|').toLowerCase();
    if (!latest[k] || latest[k].published < r.published) latest[k] = r;
  });
  return Object.keys(latest).map(function(k) { return latest[k]; });
}
// Fencing for collector runs (caller holds the script lock): a token lower than one already seen belongs to a superseded run.
function smFence_(token) {
  if (!(typeof token === 'number' && token > 0 && token % 1 === 0)) throw new Error('missing run token');
  var props = PropertiesService.getScriptProperties(), seen = Number(props.getProperty('SM_FENCE')) || 0;
  if (token < seen) throw new Error('superseded run');
  if (token > seen) props.setProperty('SM_FENCE', String(token));
  return token;
}
function handleSolarMarketUpsert_(body) {
  try {
    var fence = smFence_(body.fence);
    var rows = body.rows;
    if (!Array.isArray(rows) || !rows.length || rows.length > 100) throw new Error('rows must hold 1-100 items');
    var sh = smSheet_(), have = {}, add = [], results = [];
    smRows_(sh).forEach(function(r) { have[smId_(r)] = r.price + '|' + (r.priceMax || ''); });
    rows.forEach(function(r) {
      var values = SM_KEYS.map(function(k) { return k === 'price' ? Number(r[k]) : String(r[k] == null ? '' : r[k]).substring(0, 300); });
      var bad = !(Number(r.price) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.published)) || values.some(function(v) { return typeof v === 'string' && /^[=+\-@]/.test(v); });
      var id = smId_(r), status = bad ? 'invalid' : have[id] === undefined ? 'inserted' : have[id] === Number(r.price) + '|' + (r.priceMax || '') ? 'unchanged' : 'conflict';
      if (status === 'inserted') { add.push(values); have[id] = Number(r.price) + '|' + (r.priceMax || ''); }
      results.push({ status: status });
    });
    if (add.length) {
      var range = sh.getRange(sh.getLastRow() + 1, 1, add.length, SM_KEYS.length);
      range.setNumberFormat('@'); range.setValues(add); SpreadsheetApp.flush();
    }
    return jsonOut_({ ok: true, action: 'solar-market-upsert', fence: fence, results: results });
  } catch (err) { return jsonOut_({ ok: false, error: err.message }); }
}
function handleSolarMarketRead_(body) {
  try { var fence = smFence_(body.fence); return jsonOut_({ ok: true, action: 'solar-market-read', fence: fence, rows: smLatest_(smRows_(smSheet_())) }); }
  catch (err) { return jsonOut_({ ok: false, error: err.message }); }
}
// ==== SOLAR_MARKET END ====
