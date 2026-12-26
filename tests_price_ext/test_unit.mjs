import { loadBlock, FakeKV, t, summary , fakeSheet } from './harness.mjs';
const X = loadBlock();
const NOW = Date.parse('2026-12-15T10:00:00Z');
const csv = h => h + '\n2026-12-08,74.10\n2026-12-09,.\n2026-12-10,73.55\n2026-12-11,73.55\n2026-12-12,\n';
// ── parsing
let p = X.parseFredBrentCsv(csv('observation_date,DCOILBRENTEU'));
t('FRED parse ok', p.ok && p.rows.length === 3);
t('FRED holiday "." and empty skipped (no invented price)', !p.rows.find(r => r.date === '2026-12-09' || r.date === '2026-12-12'));
t('FRED bad header rejected', !X.parseFredBrentCsv('<html>blocked</html>').ok);
t('FRED garbage values skipped', X.parseFredBrentCsv('DATE,DCOILBRENTEU\n2026-12-01,abc\n2026-13-45,70\n').rows.length === 0);
const eia = { response: { data: [{ period: '2026-12-11', series: 'RBRTE', value: '73.55' }, { period: '2026-12-10', series: 'RWTC', value: '70' }, { period: '2026-12-09', series: 'RBRTE', value: null }] } };
p = X.parseEiaBrentJson(eia);
t('EIA parse only RBRTE with numeric value', p.ok && p.rows.length === 1 && p.rows[0].value === 73.55);
t('EIA unexpected shape rejected', !X.parseEiaBrentJson({ foo: 1 }).ok);
// ── validation
let v = X.validBrentRows([{ date: '2026-12-11', value: 73.55 }, { date: '2026-12-10', value: 5 }, { date: '2026-12-10', value: 900 }, { date: '2027-01-01', value: 70 }], '2026-12-15');
t('valid row kept', v.good.length === 1 && v.good[0].date === '2026-12-11');
t('out-of-range and future rejected', v.rejected.length === 3);
v = X.validBrentRows([{ date: '2026-12-11', value: 70 }, { date: '2026-12-11', value: 71 }], '2026-12-15');
t('conflicting duplicate date in source dropped entirely', v.good.length === 0);
// ── freshness: weekend / holiday / stale
t('Fri data on Sun: not stale', X.brentFreshness('2026-12-11', Date.parse('2026-12-13T10:00:00Z')).stale === false);
t('4-day holiday gap: not stale', X.brentFreshness('2026-12-11', Date.parse('2026-12-15T10:00:00Z')).stale === false);
t('7-day-old: stale', X.brentFreshness('2026-12-08', NOW).stale === true);
t('bad date: stale', X.brentFreshness(null, NOW).stale === true);
// ── history merge: duplicate prevention, consecutive identical, preservation
const meta = { source: 'S', series: 'X', fetchedAt: 'F' };
let m = X.mergeBrentHistory([], [{ date: '2026-12-10', value: 73.55 }, { date: '2026-12-11', value: 73.55 }], meta);
t('consecutive identical values both stored', m.history.length === 2 && m.added.length === 2);
t('stored with unit USD/bbl, source, fetchedAt', m.history[0].unit === 'USD/bbl' && m.history[0].source === 'S' && m.history[0].fetchedAt === 'F');
let m2 = X.mergeBrentHistory(m.history, [{ date: '2026-12-11', value: 73.55 }], meta);
t('same date same value -> unchanged, no duplicate', m2.history.length === 2 && m2.unchanged.length === 1 && m2.added.length === 0);
let m3 = X.mergeBrentHistory(m.history, [{ date: '2026-12-11', value: 99.99 }], meta);
t('same date different value -> conflict, original preserved', m3.conflicts.length === 1 && m3.history.find(h => h.date === '2026-12-11').price === 73.55);
// ── refreshBrent end-to-end with fake network
function net(map, calls) { return async (u, o) => { calls.push({ u: String(u).replace(/api_key=[^&]+/, 'api_key=***'), body: o && o.body });
  for (const [k, f] of Object.entries(map)) if (String(u).startsWith(k)) return f(u, o);
  throw new Error('unexpected url ' + u); }; }
const ok = (body, json) => ({ ok: true, status: 200, json: async () => json ?? JSON.parse(body), text: async () => body });
const sheetOK = fakeSheet();
{ // EIA valid
  const kv = new FakeKV(), calls = [], env = { LICENSE_KV: kv, EIA_API_KEY: 'SECRETKEY123', APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs' };
  const f = net({ 'https://api.eia.gov': () => ok('', eia), 'https://script.test': sheetOK }, calls);
  const r = await X.refreshBrent(env, { fetchFn: f, nowMs: NOW });
  const h = JSON.parse(kv.m.get('brent_history'));
  t('valid Brent update stored (1 row)', r.ok && h.length === 1 && h[0].price === 73.55 && h[0].date === '2026-12-11');
  t('Sheet sync marked done', h[0].sheetSynced === true && calls.some(c => c.body && JSON.parse(c.body).action === 'brent-upsert'));
  t('API key never stored in KV status/history', !JSON.stringify([...kv.m.values()]).includes('SECRETKEY123'));
  const c0 = calls.length;
  const r2 = await X.refreshBrent(env, { fetchFn: f, nowMs: NOW + 3600e3 });
  t('second run within 6h is throttled (no network)', r2.skipped === 'throttled' && calls.length === c0);
  const r3 = await X.refreshBrent(env, { fetchFn: f, nowMs: NOW + 7 * 3600e3 });
  const h3 = JSON.parse(kv.m.get('brent_history'));
  t('re-fetch same data: no duplicate, no extra Sheet write', r3.added === 0 && h3.length === 1 && calls.filter(c => c.body && c.body.includes('brent-upsert')).length === 1);
}
{ // EIA fails -> FRED fallback; key leak check on error
  const kv = new FakeKV(), calls = [], env = { LICENSE_KV: kv, EIA_API_KEY: 'SECRETKEY123' };
  const f = net({ 'https://api.eia.gov': () => { throw new Error('boom https://api.eia.gov/?api_key=SECRETKEY123'); },
                  'https://fred.stlouisfed.org': () => ok(csv('observation_date,DCOILBRENTEU')) }, calls);
  const r = await X.refreshBrent(env, { fetchFn: f, nowMs: NOW });
  const h = JSON.parse(kv.m.get('brent_history'));
  t('EIA failure falls back to FRED', r.ok && h.length === 3 && /FRED/.test(h[0].source));
  t('FRED holiday date not stored as a price', !h.find(x => x.date === '2026-12-09'));
  t('error text redacts api_key', !JSON.stringify([...kv.m.values()]).includes('SECRETKEY123'));
  t('no Sheet config -> rows stay pending, error recorded, nothing invented', h.every(x => !x.sheetSynced) && JSON.parse(kv.m.get('brent_status')).sheetError);
}
{ // total source failure keeps history, invents nothing
  const kv = new FakeKV(); const env = { LICENSE_KV: kv };
  await kv.put('brent_history', JSON.stringify([{ date: '2026-12-10', price: 73.55, unit: 'USD/bbl', source: 'S', series: 'X', fetchedAt: 'F', sheetSynced: true }]));
  const f = net({ 'https://fred.stlouisfed.org': () => ({ ok: false, status: 503 }) }, []);
  const r = await X.refreshBrent(env, { fetchFn: f, nowMs: NOW, force: true });
  const h = JSON.parse(kv.m.get('brent_history')); const st = JSON.parse(kv.m.get('brent_status'));
  t('source failure: ok=false, history untouched, error logged', !r.ok && h.length === 1 && h[0].price === 73.55 && st.error);
  t('source failure: API shows OLD price flagged stale (not a new price)', (() => { const a = X.brentApiPayload(h, st, NOW + 10 * 86400e3); return a.latest.price === 73.55 && a.latest.stale === true && a.latest.marketDate === '2026-12-10'; })());
}
{ // missing data / garbage page
  const kv = new FakeKV(); const f = net({ 'https://fred.stlouisfed.org': () => ok('<html>captcha</html>') }, []);
  const r = await X.refreshBrent({ LICENSE_KV: kv }, { fetchFn: f, nowMs: NOW });
  t('missing/garbage source data -> no records created', !r.ok && JSON.parse(kv.m.get('brent_history')).length === 0);
}
{ // Sheet failure -> pending then retried
  const kv = new FakeKV(), env = { LICENSE_KV: kv, EIA_API_KEY: 'k', APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs' };
  let fail = true; const f = net({ 'https://api.eia.gov': () => ok('', eia), 'https://script.test': (u, o) => fail ? ok('', { ok: false, error: 'busy' }) : sheetOK(u, o) }, []);
  await X.refreshBrent(env, { fetchFn: f, nowMs: NOW });
  t('Sheet error leaves row pending', JSON.parse(kv.m.get('brent_history'))[0].sheetSynced === false);
  fail = false; await X.refreshBrent(env, { fetchFn: f, nowMs: NOW + 1000 });
  t('pending row retried next run even within throttle window', JSON.parse(kv.m.get('brent_history'))[0].sheetSynced === true);
}
// ── LPG consumer validation
const good = { verified: true, kind: 'consumer', pricePerKg: '250.5', effective: '2026-12-01', notified: '2026-11-30', reference: 'OGRA-C-1', composition: 'C3 40 / C4 60', sourceUrl: 'https://www.ogra.org.pk/download/1' };
t('valid LPG consumer entry', X.validateLpgConsumerEntry(good).ok);
const bad = (patch, why) => t('LPG rejected: ' + why, !X.validateLpgConsumerEntry({ ...good, ...patch }).ok);
bad({ verified: false }, 'unverified'); bad({ pricePerKg: '250,5' }, 'non-numeric'); bad({ pricePerKg: '250500' }, 'Rs/MT value in Rs/kg field');
bad({ pricePerKg: '20' }, 'too low'); bad({ pricePerMt: '999' }, 'MT mismatch'); bad({ cylinder11_8: '100' }, 'cylinder mismatch');
bad({ effective: '2026-02-30' }, 'impossible date'); bad({ notified: '2026-12-05' }, 'notified after effective'); bad({ reference: '' }, 'no reference');
bad({ sourceUrl: 'https://pakpetrolprice.pk/lpg' }, 'non-OGRA source'); bad({ sourceUrl: 'https://ogra.org.pk.evil.com/x' }, 'lookalike host'); bad({ kind: 'producer' }, 'producer kind');
const rec = X.validateLpgConsumerEntry({ ...good, pricePerMt: '250500' }).record;
t('derived cylinder = kg x 11.8, MT = kg x 1000', rec.cylinder11_8 === 2955.9 && rec.pricePerMt === 250500 && rec.unit === 'Rs./kg');
let l1 = X.mergeLpgConsumerHistory([], rec);
t('LPG insert', l1.status === 'inserted');
t('LPG same effective same value -> unchanged', X.mergeLpgConsumerHistory(l1.history, rec).status === 'unchanged');
t('LPG same effective different value -> conflict (never overwrite)', X.mergeLpgConsumerHistory(l1.history, { ...rec, pricePerKg: 260 }).status === 'conflict');
t('LPG identical price next month allowed', X.mergeLpgConsumerHistory(l1.history, { ...rec, effective: '2027-01-01' }).history.length === 2);

// ══ corrections round ══
const mkRec = (i, extra = {}) => ({ date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), price: 60 + (i % 40), unit: 'USD/bbl', source: 'S', series: 'X', fetchedAt: 'F', sheetSynced: false, ...extra });
{ // >100 pending records -> batches <=100, per-row marking
  const kv = new FakeKV(), env = { LICENSE_KV: kv, APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs' };
  const recs = Array.from({ length: 250 }, (_, i) => mkRec(i)); await kv.put('brent_history', JSON.stringify(recs.slice().reverse()));
  const sizes = []; const held = new Map();
  const f = async (u, o) => { u = String(u);
    if (u.startsWith('https://script.test')) { if (o.body.includes('brent-read')) return ok('', { ok: true, action: 'brent-read', rows: [...held.values()] }); const rows = JSON.parse(o.body).rows; sizes.push(rows.length); for (const x of rows) if (![recs[5].date, recs[120].date, recs[7].date].includes(x.date)) held.set(x.date, x);
      return ok('', { ok: true, results: rows.map(r => ({ date: r.date, status: r.date === recs[5].date ? 'conflict' : r.date === recs[120].date ? 'verify-failed' : r.date === recs[130].date ? 'unchanged' : r.date === recs[7].date ? undefined : 'inserted' }))
        .filter(x => x.status !== undefined) }); }
    return { ok: false, status: 503 }; };      // FRED down: Sheet sync still runs for old pending rows
  const r = await X.refreshBrent(env, { fetchFn: f, nowMs: NOW, force: true });
  const h = JSON.parse(kv.m.get('brent_history')); const by = d => h.find(x => x.date === d);
  t('250 pending -> 3 batches [100,100,50], none > 100', JSON.stringify(sizes) === '[100,100,50]');
  t('inserted/unchanged rows marked synced individually', by(recs[0].date).sheetSynced === true && by(recs[130].date).sheetSynced === true && h.filter(x => x.sheetSynced).length === 247);
  t('conflict row preserved, not synced, state=conflict', by(recs[5].date).sheetSynced === false && by(recs[5].date).sheetState === 'conflict');
  t('verify-failed row preserved as failed (retryable)', by(recs[120].date).sheetSynced === false && by(recs[120].date).sheetState === 'failed');
  t('row with no individual result stays unsynced (failed)', by(recs[7].date).sheetSynced === false && by(recs[7].date).sheetState === 'failed');
  t('no record deleted on source failure (250 kept)', h.length === 250 && !r.ok);
  const st = JSON.parse(kv.m.get('brent_status'));
  t('conflicts listed in status for investigation', st.sheetConflicts.length === 1 && st.sheetConflicts[0].date === recs[5].date && !!st.sheetError);
  sizes.length = 0; const calls2 = [];
  const f2 = async (u, o) => { u = String(u); if (u.startsWith('https://script.test')) { if (o.body.includes('brent-read')) return ok('', { ok: false, error: 'read off' }); const rows = JSON.parse(o.body).rows; calls2.push(rows.map(x => x.date)); return ok('', { ok: true, results: rows.map(x => ({ date: x.date, status: 'inserted' })) }); } return { ok: false, status: 503 }; };
  await X.refreshBrent(env, { fetchFn: f2, nowMs: NOW + 1000, force: true });
  const flat = calls2.flat();
  t('retry sends only failed rows; conflict row NOT re-sent', flat.length === 2 && !flat.includes(recs[5].date) && flat.includes(recs[120].date) && flat.includes(recs[7].date));
  t('conflict still preserved after retry', JSON.parse(kv.m.get('brent_history')).find(x => x.date === recs[5].date).sheetState === 'conflict');
}
{ // batch HTTP-level failure stops later batches; nothing marked synced
  const kv = new FakeKV(), env = { LICENSE_KV: kv, APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs' };
  await kv.put('brent_history', JSON.stringify(Array.from({ length: 150 }, (_, i) => mkRec(i)).reverse())); let n = 0;
  const f = async (u, o) => { if (String(u).startsWith('https://script.test')) { if (o.body.includes('brent-read')) return ok('', { ok: false, error: 'busy' }); n++; return ok('', { ok: false, error: 'busy' }); } return { ok: false, status: 503 }; };
  await X.refreshBrent(env, { fetchFn: f, nowMs: NOW, force: true });
  t('failed batch: stops after first call, no row marked synced', n === 1 && JSON.parse(kv.m.get('brent_history')).every(x => !x.sheetSynced));
}
{ // EIA returns only INVALID observations -> FRED fallback succeeds
  const bad = { response: { data: [{ period: '2026-12-11', series: 'RBRTE', value: '0' }, { period: '2026-12-10', series: 'RBRTE', value: '9999' }, { period: '2030-01-01', series: 'RBRTE', value: '70' }, { period: '2026-12-09', series: 'RBRTE', value: null }, { period: 'junk', series: 'RBRTE', value: '70' }] } };
  const kv = new FakeKV(), calls = [], env = { LICENSE_KV: kv, EIA_API_KEY: 'SECRETKEY123' };
  const f = net({ 'https://api.eia.gov': () => ok('', bad), 'https://fred.stlouisfed.org': () => ok(csv('observation_date,DCOILBRENTEU')) }, calls);
  const r = await X.refreshBrent(env, { fetchFn: f, nowMs: NOW });
  const h = JSON.parse(kv.m.get('brent_history')), st = JSON.parse(kv.m.get('brent_status'));
  t('EIA invalid-only -> FRED fallback used', r.ok && calls.some(c => c.u.startsWith('https://fred')) && h.length === 3 && /FRED/.test(h[0].source));
  t('EIA invalid values never stored (0, 9999, future, null, bad date)', !h.some(x => [0, 9999].includes(x.price)) && !h.some(x => x.date >= '2027'));
  t('lastSuccess set because FRED observations were accepted', st.lastSuccess === NOW && st.error === null);
}
{ // EIA invalid-only AND FRED unusable -> lastSuccess untouched, history preserved
  const bad = { response: { data: [{ period: '2026-12-11', series: 'RBRTE', value: '0' }] } };
  const kv = new FakeKV(), env = { LICENSE_KV: kv, EIA_API_KEY: 'k' };
  await kv.put('brent_history', JSON.stringify([{ date: '2026-12-10', price: 73.55, unit: 'USD/bbl', source: 'S', series: 'X', fetchedAt: 'F', sheetSynced: true }]));
  await kv.put('brent_status', JSON.stringify({ lastSuccess: 111, lastAttempt: 0 }));
  const f = net({ 'https://api.eia.gov': () => ok('', bad), 'https://fred.stlouisfed.org': () => ok('observation_date,DCOILBRENTEU\n2026-12-11,.\n2026-12-12,abc\n') }, []);
  const r = await X.refreshBrent(env, { fetchFn: f, nowMs: NOW });
  const st = JSON.parse(kv.m.get('brent_status')), h = JSON.parse(kv.m.get('brent_history'));
  t('no valid observation anywhere: ok=false', !r.ok);
  t('lastSuccess NOT updated (stays 111)', st.lastSuccess === 111 && !!st.error);
  t('old history preserved exactly', h.length === 1 && h[0].price === 73.55 && h[0].date === '2026-12-10');
}
{ // EIA parses but only same-date conflicting duplicates -> not success
  const dup = { response: { data: [{ period: '2026-12-11', series: 'RBRTE', value: '70' }, { period: '2026-12-11', series: 'RBRTE', value: '71' }] } };
  const kv = new FakeKV(); const f = net({ 'https://api.eia.gov': () => ok('', dup), 'https://fred.stlouisfed.org': () => ({ ok: false, status: 500 }) }, []);
  const r = await X.refreshBrent({ LICENSE_KV: kv, EIA_API_KEY: 'k' }, { fetchFn: f, nowMs: NOW });
  t('EIA ambiguous duplicates -> failure, nothing stored', !r.ok && JSON.parse(kv.m.get('brent_history')).length === 0 && !JSON.parse(kv.m.get('brent_status')).lastSuccess);
}
{ // exact origin helper
  const u = new URL('https://getoutreachnest.com/api/brent'); const R = ref => ({ headers: { get: () => ref } });
  t('origin: exact same origin accepted (with path/query)', X.pxSameOrigin(R('https://getoutreachnest.com/market?x=1'), u) && X.pxSameOrigin(R('https://getoutreachnest.com'), u));
  for (const bad of [null, '', 'not a url', 'https://getoutreachnest.com.evil.com/x', 'https://getoutreachnest.com@evil.com/', 'http://getoutreachnest.com/', 'https://getoutreachnest.com:8443/', 'https://evil.com/https://getoutreachnest.com/', 'javascript:alert(1)', '//getoutreachnest.com/'])
    t('origin rejected: ' + JSON.stringify(bad), X.pxSameOrigin(R(bad), u) === false);
}
summary('unit');
