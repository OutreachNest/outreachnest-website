// Sheet-first publication: the public Brent data is only what was read back from the "Brent" tab.
import { loadBlock, FakeKV, t, summary, fakeSheet } from './harness.mjs';
const X = loadBlock();
const NOW = Date.parse('2026-12-15T10:00:00Z'), H = 3600e3;
const csv = extra => 'observation_date,DCOILBRENTEU\n2026-12-10,73.55\n2026-12-11,73.90\n' + (extra || '');
const sheet = fakeSheet(); let mode = 'ok', body = csv();
const res = j => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => j });
const f = async (u, o) => {
  if (!String(u).startsWith('https://script.test')) return { ok: true, status: 200, headers: { get: () => null }, text: async () => body };
  const act = JSON.parse(o.body).action;
  if (mode === 'down') throw new Error('network');
  if (mode === 'readfail' && act === 'brent-read') return res({ ok: false, error: 'busy' });
  if (mode === 'oldscript' && act === 'brent-read') return res({ ok: false, error: 'Invalid date' });
  return sheet(u, o);
};
const env = { LICENSE_KV: new FakeKV(), APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'fs' };
const get = k => JSON.parse(env.LICENSE_KV.m.get(k) || 'null');
const run = at => X.refreshBrent(env, { fetchFn: f, nowMs: at, sleepFn: async () => {} });

await run(NOW);
t('write + read-back: rows published and marked confirmed', get('brent_public').length === 2 && get('brent_history').every(h => h.sheetSynced) && get('brent_status').sheetConfirmedAt === NOW);
await run(NOW + 7 * H);
t('duplicate prevention: same data again adds no Sheet row', sheet.rows.size === 2 && get('brent_public').length === 2);

for (const [i, m] of ['down', 'readfail', 'oldscript'].entries()) {
  mode = m; body = csv('2026-12-14,75.00\n'); const at = NOW + (14 + 7 * i) * H; await run(at);
  const pub = get('brent_public'), a = X.brentApiPayload(pub, get('brent_status'), at);
  t(m + ': new observation NOT published, last Sheet-backed data kept', a.latest.marketDate === '2026-12-11' && pub.length === 2);
  t(m + ': failure recorded and shown generically', get('brent_status').readBackFailed === true && a.status.sheetError === 'archive sync pending' && a.status.lastSuccess === NOW + 7 * H);
  t(m + ': new row kept in KV as pending', get('brent_history').find(h => h.date === '2026-12-14').sheetSynced === false);
}
mode = 'ok'; await run(NOW + 40 * H);
t('next run retries and publishes after successful read-back', get('brent_public')[0].date === '2026-12-14' && !get('brent_status').sheetError && sheet.rows.size === 3);

sheet.rows.set('2026-12-11', { ...sheet.rows.get('2026-12-11'), price: 80 }); await run(NOW + 47 * H);
t('conflict: Sheet value is published, KV value kept, nothing overwritten', get('brent_public').find(r => r.date === '2026-12-11').price === 80 && get('brent_history').find(h => h.date === '2026-12-11').price === 73.9 && get('brent_status').sheetConflicts.some(c => c.state === 'conflict') && sheet.rows.get('2026-12-11').price === 80);

sheet.rows.delete('2026-12-10'); await run(NOW + 54 * H); await run(NOW + 61 * H);
t('row removed from the Sheet: leaves public data, not re-inserted, history kept', !get('brent_public').some(r => r.date === '2026-12-10') && !sheet.rows.has('2026-12-10') && get('brent_history').some(h => h.date === '2026-12-10'));

const keep = [...sheet.rows.entries()]; sheet.rows.clear(); const before = JSON.stringify(get('brent_public')); await run(NOW + 68 * H);
t('empty read-back never wipes the public data', JSON.stringify(get('brent_public')) === before);
keep.forEach(([k, v]) => sheet.rows.set(k, v));
summary('brent-sheet-first');
