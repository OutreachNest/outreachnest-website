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
// S4: next day, undated aggregator DIFFERENT prices: accepted but date is NOT recorded as effective
aut = { prices: [row('Petrol', 300), row('Diesel', 310)] }; hist = [{ date: '17 Dec 2026', effective: '2026-12-17', petrol: 306, diesel: 315 }];
await cron('2026-12-18T05:00:00Z'); const p4 = posts.filter((x) => x.petrol);
t('S4 undated newer-looking price: written, but effective NOT recorded (meta effective empty) and source stays the aggregator', p4.length === 1 && p4[0].petrol === 300 && p4[0].meta.petrol.effective === '' && p4[0].meta.petrol.source === 'autoones.com');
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
globalThis.fetch = realFetch; Date.now = realNow;
summary('fuel effective guard');
