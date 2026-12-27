// Fuel effective-date guard + OGRA ledger (incident 17 Dec 2026). Drives the real cron (scheduled()) with mocked sources; no network.
import { FakeKV, t, summary } from './harness.mjs';
const NEW = (await import(process.env.PATCHED_WORKER)).default;
const ctx = () => { const c = { p: [], waitUntil: (p) => c.p.push(p) }; return c; };
let aut, hist, posts, soft = {};
const realFetch = globalThis.fetch, realNow = Date.now;
globalThis.fetch = async (u, o) => { u = String(u);
  if (u.startsWith('https://script.test')) {
    if (!o || o.method === 'GET') return new Response(JSON.stringify({ ok: true, history: hist }));
    const b = JSON.parse(o.body); posts.push(b);
    const w = { date: b.date, petrol: b.petrol, diesel: b.diesel, kerosene: b.kerosene ?? null, lpg: b.lpg ?? null, ldo: b.ldo ?? null, source: b.source, lpgUnit: b.lpgUnit, ldoPricingBasis: b.ldoPricingBasis || '', fetchedAt: '2026-12-17T07:00:00Z', ldoStale: b.ldoStale ? 'true' : 'false' };
    return new Response(JSON.stringify({ ok: true, action: 'updated', sheetRow: 2, written: w })); }
  if (u.startsWith('https://api2.autoones.com')) { if (!aut) throw new Error('down'); return new Response(JSON.stringify(aut)); }
  throw new Error('network blocked in test: ' + u.split('?')[0]); };
const row = (p, d, extra = {}) => ({ fuel: p, price_pkr: d, ...extra });
async function cron(nowIso) {
  const kv = new FakeKV(); const env = { LICENSE_KV: kv, APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 's', SESSION_SECRET: 'x', ASSETS: { fetch: async () => new Response('a') } };
  posts = []; if (nowIso) Date.now = () => new Date(nowIso).getTime();
  const c = ctx(); await NEW.scheduled({}, env, c); await Promise.allSettled(c.p); Date.now = realNow; return { kv, env };
}
const stored1716 = [{ date: '17 Dec 2026', effective: '2026-12-17', petrol: 311, diesel: 319 }, { date: '16 Dec 2026', effective: '2026-12-16', petrol: 311, diesel: 319 }];
// S1: the incident — undated aggregator with the OLD prices on 17 Dec
aut = { prices: [row('Petrol', 311), row('Diesel', 319)] }; hist = stored1716;
let r = await cron('2026-12-17T06:00:00Z'); const p1 = posts.filter((x) => x.petrol);
t('S1 incident: cron writes OGRA 306/315 (never the aggregator 311/319) to the 17 Dec row', p1.length === 1 && p1[0].petrol === 306 && p1[0].diesel === 315 && p1[0].date === '17 Dec 2026');
t('S1 source recorded as OGRA with effective date 2026-12-17 for petrol and diesel', p1[0].source === 'ogra.org.pk' && p1[0].meta.petrol.source === 'ogra.org.pk' && p1[0].meta.petrol.effective === '2026-12-17' && p1[0].meta.diesel.effective === '2026-12-17');
t('S1 disagreement flagged in KV (diagnostic)', /source_disagrees_with_ogra/.test(r.kv.m.get('fuel_source_flags') || ''));
t('S1 LDO/kerosene/LPG not sent as new values (nothing invented)', p1[0].ldo == null && p1[0].kerosene == null && p1[0].lpg == null);
// S2: repeat hourly run does not revert
aut = { prices: [row('Petrol', 311), row('Diesel', 319)] }; hist = [{ date: '17 Dec 2026', effective: '2026-12-17', petrol: 306, diesel: 315 }, ...stored1716.slice(1)];
await cron('2026-12-17T07:00:00Z'); const p2 = posts.filter((x) => x.petrol);
t('S2 next hourly run still writes 306/315 (aggregator cannot revert it)', p2.every((x) => x.petrol === 306 && x.diesel === 315));
// S3: aggregator down -> ledger value kept, no fabricated fallback
aut = null; await cron('2026-12-17T08:00:00Z'); const p3 = posts.filter((x) => x.petrol);
t('S3 aggregator down: last verified OGRA value kept (306/315), effective 17 Dec', p3.every((x) => x.petrol === 306 && x.diesel === 315 && x.date === '17 Dec 2026'));
// S4: next day, undated aggregator with DIFFERENT prices.
// CHANGED 27 Dec 2026: this used to be written under today's date with a blank meta effective, which still created a
// dated price row from a source that gave no date. It is now held and flagged.
aut = { prices: [row('Petrol', 300), row('Diesel', 310)] }; hist = [{ date: '17 Dec 2026', effective: '2026-12-17', petrol: 306, diesel: 315 }];
r = await cron('2026-12-18T05:00:00Z'); const p4 = posts.filter((x) => x.petrol);
t('S4 undated different price is never written under an invented date', p4.every((x) => x.petrol === 306 && x.date === '17 Dec 2026'));
t('S4 the held price is flagged in KV', /undated_price_change_held/.test(r.kv.m.get('fuel_source_flags') || ''));
// S5: next day, undated aggregator repeating the stored prices -> confirms, no new 18 Dec row
aut = { prices: [row('Petrol', 306), row('Diesel', 315)] };
await cron('2026-12-18T05:00:00Z'); const p5 = posts.filter((x) => x.petrol);
t('S5 undated repeat of stored prices does not open a new effective date (stays 17 Dec, OGRA)', p5.every((x) => x.date === '17 Dec 2026' && x.source === 'ogra.org.pk'));
// S6: dated aggregator record OLDER than the stored one cannot overwrite
aut = { prices: [row('Petrol', 311, { effective_date: '2026-12-16' }), row('Diesel', 319, { effective_date: '2026-12-16' })] };
await cron('2026-12-17T09:00:00Z'); const p6 = posts.filter((x) => x.petrol);
t('S6 dated 16 Dec aggregator record never writes 311/319 over the 17 Dec price', p6.every((x) => x.petrol === 306));
// S7: dated NEWER aggregator record is accepted with its own date
aut = { prices: [row('Petrol', 301, { effective_date: '2026-12-24' }), row('Diesel', 311, { effective_date: '2026-12-24' })] };
await cron('2026-12-24T05:00:00Z'); const p7 = posts.filter((x) => x.petrol);
t('S7 properly dated newer aggregator price accepted (effective 24 Dec)', p7.length === 1 && p7[0].petrol === 301 && p7[0].date === '24 Dec 2026' && p7[0].meta.petrol.effective === '2026-12-24');
// Incident 25-27 Dec 2026: the aggregator rolled its own date forward while the prices stayed the same.
const ograRow = (day, extra = {}) => ({ date: day + ' Dec 2026', effective: '2026-12-' + day, petrol: 305, diesel: 314, kerosene: 229.16, ldo: 183.55, source: 'ogra.org.pk',
  meta: { petrol: { source: 'ogra.org.pk', effective: '2026-12-' + day }, diesel: { source: 'ogra.org.pk', effective: '2026-12-' + day } }, ...extra });
const dated = (p, d, day, more = []) => ({ prices: [row('Petrol', p, { effective_date: '2026-12-' + day }), row('Diesel', d, { effective_date: '2026-12-' + day }), ...more] });
const same = { effective: '2026-12-25', petrol: 305, diesel: 314, kerosene: 229.16, ldo: 183.55 };
// cron() with KV already holding the published record
async function cronKv(nowIso, kvRec) {
  const kv = new FakeKV(); if (kvRec) await kv.put('fuel_rates', JSON.stringify(kvRec));
  const env = { LICENSE_KV: kv, APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 's', SESSION_SECRET: 'x', ASSETS: { fetch: async () => new Response('a') } };
  posts = []; Date.now = () => new Date(nowIso).getTime();
  const c = ctx(); await NEW.scheduled({}, env, c); await Promise.allSettled(c.p); Date.now = realNow; return { kv, rows: posts.filter((x) => x.petrol) };
}
hist = [ograRow('25')];
let q;
for (const [n, now, day] of [['26', '2026-12-26T05:00:00Z', '26'], ['27', '2026-12-27T05:00:00Z', '27']]) {
  aut = dated(305, 314, day); q = await cronKv(now, same);
  t('U1 ' + n + ' Dec: dated repeat of the same prices writes nothing (no new row, OGRA row untouched)', q.rows.length === 0);
  t('U1 ' + n + ' Dec: KV record left as it was', JSON.parse(q.kv.m.get('fuel_rates')).effective === '2026-12-25');
}
aut = dated(305, 314, '27'); q = await cronKv('2026-12-27T05:00:00Z', null);
t('U2 missing KV is repaired with the stored date and OGRA provenance', q.rows.length === 1 && q.rows[0].date === '25 Dec 2026' && q.rows[0].source === 'ogra.org.pk' && q.rows[0].meta.petrol.effective === '2026-12-25' && JSON.parse(q.kv.m.get('fuel_rates')).effective === '2026-12-25');
aut = dated(305, 314, '27', [row('Kerosene', 231)]); q = await cronKv('2026-12-27T05:00:00Z', same);
t('U3 a changed, dated kerosene price IS a new event with its own source; petrol/diesel stay OGRA 25 Dec', q.rows.length === 1 && q.rows[0].date === '27 Dec 2026' && q.rows[0].kerosene === 231 &&
  q.rows[0].meta.kerosene.source === 'autoones.com' && q.rows[0].meta.petrol.source === 'ogra.org.pk' && q.rows[0].meta.petrol.effective === '2026-12-25');
aut = { prices: [row('Petrol', 305), row('Diesel', 314), row('Kerosene', 231)] }; q = await cronKv('2026-12-27T05:00:00Z', same);
t('U4 an undated changed kerosene is not recorded against the stored date', q.rows.length === 0);
aut = dated(309, 318, '27'); q = await cronKv('2026-12-27T05:00:00Z', same);
t('U5 NEW PRICE with a source date is written with that date and source', q.rows.length === 1 && q.rows[0].date === '27 Dec 2026' && q.rows[0].petrol === 309 && q.rows[0].meta.petrol.source === 'autoones.com' && q.rows[0].meta.petrol.effective === '2026-12-27');
// Stored row already carries the aggregator label (production state on 27 Dec): left alone, not rewritten.
hist = [ograRow('27', { source: 'autoones.com', meta: { petrol: { source: 'autoones.com', effective: '2026-12-27' }, diesel: { source: 'autoones.com', effective: '2026-12-27' } } }), ograRow('25')];
aut = dated(305, 314, '28'); q = await cronKv('2026-12-28T05:00:00Z', { ...same, effective: '2026-12-27' });
t('U6 existing 27 Dec aggregator row is not rewritten and no 28 Dec row is added', q.rows.length === 0);
globalThis.fetch = realFetch; Date.now = realNow;
summary('fuel effective guard');
