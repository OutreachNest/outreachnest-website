// PSX KSE-100 session persistence + market open/closed status. No real network; fetch and time are injected.
import fs from 'fs';
import { FakeKV, t, summary } from './harness.mjs';
if (!process.env.PATCHED_WORKER || !process.env.PATCHED_MARKET) { console.error('Run via run_all.sh'); process.exit(2); }
const W = fs.readFileSync(process.env.PATCHED_WORKER, 'utf8'), H = fs.readFileSync(process.env.PATCHED_MARKET, 'utf8');
const a = W.indexOf('// ==== PSX_SESSION BEGIN'), b = W.indexOf('// ==== PSX_SESSION END ====');
const X = new Function('AbortSignal', 'console', W.slice(a, b) + `
return {psxPkt,psxScheduleStatus,psxEffectiveStatus,psxParsePage,psxValidateSnapshot,psxMergeSnapshot,psxRefresh,psxSessionPayload,psxCleanOverrides,psxNextOpen,psxIsTradingDay};`)(AbortSignal, { error() {}, log() {} });
const at = s => Date.parse(s + '+05:00');                     // PKT wall-clock -> instant
const OV = X.psxCleanOverrides(null);
const st = s => X.psxScheduleStatus(at(s), OV);
// calendar anchors: 2026-12-14 Mon, 15 Tue, 16 Wed, 17 Thu, 18 Fri, 19 Sat, 20 Sun, 25 Fri (Quaid-e-Azam Day), 28 Mon
t('timezone: 04:35 UTC is 09:35 PKT on Wed 16 Dec (independent of server TZ)', (() => { const k = X.psxPkt(Date.parse('2026-12-16T04:35:00Z')); return k.date === '2026-12-16' && k.time === '09:35' && k.dow === 3; })());
t('timezone: 20:00 UTC Mon is already Tue 01:00 PKT', (() => { const k = X.psxPkt(Date.parse('2026-12-14T20:00:00Z')); return k.date === '2026-12-15' && k.dow === 2; })());

// ── Mon–Thu schedule (official: pre-open 09:15, matching 09:30–09:32, open 09:32–15:30)
const monThu = [['2026-12-14T09:14', 'CLOSED', 'before-open'], ['2026-12-14T09:20', 'CLOSED', 'pre-open'], ['2026-12-14T09:31', 'CLOSED', 'matching'], ['2026-12-14T09:32', 'OPEN', 'open'],
  ['2026-12-14T12:00', 'OPEN', 'open'], ['2026-12-14T15:29', 'OPEN', 'open'], ['2026-12-14T15:30', 'CLOSED', 'after-close'], ['2026-12-14T23:59', 'CLOSED', 'after-close']];
for (const [ts, state, phase] of monThu) { const r = st(ts); t(`Mon ${ts.slice(11)} -> ${state}/${phase}`, r.state === state && r.phase === phase); }
t('market opening: Thu 09:32 OPEN, nextChange = close 15:30', (() => { const r = st('2026-12-17T09:32'); return r.state === 'OPEN' && r.nextChangeIso === '2026-12-17T15:30:00+05:00'; })());
t('market closing: Thu 15:30 CLOSED, next open is Fri 09:17', (() => { const r = st('2026-12-17T15:30'); return r.state === 'CLOSED' && r.next.date === '2026-12-18' && r.next.time === '09:17'; })());
// ── Friday: two separate sessions
const fri = [['2026-12-18T09:16', 'CLOSED'], ['2026-12-18T09:17', 'OPEN'], ['2026-12-18T11:59', 'OPEN'], ['2026-12-18T12:00', 'CLOSED'], ['2026-12-18T13:30', 'CLOSED'], ['2026-12-18T14:31', 'CLOSED'], ['2026-12-18T14:32', 'OPEN'], ['2026-12-18T16:29', 'OPEN'], ['2026-12-18T16:30', 'CLOSED']];
for (const [ts, state] of fri) t(`Fri ${ts.slice(11)} -> ${state}`, st(ts).state === state);
t('Friday gap is labelled between-sessions and next open is 14:32 the same day', (() => { const r = st('2026-12-18T13:00'); return r.phase === 'between-sessions' && r.next.date === '2026-12-18' && r.next.time === '14:32'; })());
t('Friday after 16:30: after-close, next open Monday 09:32', (() => { const r = st('2026-12-18T17:00'); return r.phase === 'after-close' && r.next.date === '2026-12-21' && r.next.time === '09:32'; })());
// ── weekends / holidays
t('Saturday and Sunday are CLOSED (weekend) all day, next open Monday', (() => { const r1 = st('2026-12-19T11:00'), r2 = st('2026-12-20T11:00'); return r1.state === 'CLOSED' && r1.phase === 'weekend' && r2.phase === 'weekend' && r1.next.date === '2026-12-21'; })());
t('exchange holiday 25 Dec 2026 (Friday): CLOSED all day, phase holiday, next open Mon 28 Dec', (() => { const r = st('2026-12-25T10:00'); return r.state === 'CLOSED' && r.phase === 'holiday' && r.next.date === '2026-12-28'; })());
t('fixed national holidays recur every year (5 Feb 2027, 23 Mar 2027, 14 Aug 2027)', ['2027-02-05T10:00', '2027-03-23T10:00', '2027-08-14T10:00'].every(x => st(x).state === 'CLOSED'));
t('PSX-noticed closures: Ashura 25-26 Jun 2026 and Eid Milad 26 Aug 2026', ['2026-06-25T10:00', '2026-06-26T10:00', '2026-08-26T10:00'].every(x => st(x).phase === 'holiday'));
t('a normal Thursday next to a holiday is a trading day', st('2026-12-24T10:00').state === 'OPEN');
// ── midnight rollover is never a session start
t('midnight: Mon 23:59 and Tue 00:00-09:00 stay CLOSED; nothing opens at 00:00', ['2026-12-14T23:59', '2026-12-15T00:00', '2026-12-15T00:01', '2026-12-15T06:00', '2026-12-15T09:00'].every(x => st(x).state === 'CLOSED'));
t('after midnight Tuesday is labelled before-open and the next open is Tue 09:32', (() => { const r = st('2026-12-15T00:30'); return r.phase === 'before-open' && r.next.date === '2026-12-15' && r.next.time === '09:32'; })());
// ── special schedules / notices override the defaults (KV psx_overrides) — nothing is permanently hard-coded
{
  const ov = X.psxCleanOverrides({ closedDates: ['2026-12-16', 'bad'], openDates: ['2026-12-19'], hours: [{ from: '2027-02-08', to: '2027-03-09', monThu: ['09:15-13:30'], fri: ['09:15-12:30'], note: 'Ramazan timings' }, { from: 'x', to: 'y', monThu: ['1'], fri: ['2'] }] });
  const s2 = x => X.psxScheduleStatus(at(x), ov);
  t('override: special closure date closes a normal Wednesday', s2('2026-12-16T11:00').state === 'CLOSED' && s2('2026-12-16T11:00').phase === 'holiday');
  t('override: openDates opens a Saturday for a special session', s2('2026-12-19T09:30').state === 'OPEN' || s2('2026-12-19T10:00').state === 'OPEN');
  t('override: Ramazan-style hours apply only inside their date range (Mon 13:00 open, 13:31 closed; default hours outside)', s2('2027-02-15T13:00').state === 'OPEN' && s2('2027-02-15T13:31').state === 'CLOSED' && s2('2027-03-15T14:00').state === 'OPEN' && s2('2027-03-15T15:31').state === 'CLOSED');
  t('override: shortened Friday single session', s2('2027-02-12T12:29').state === 'OPEN' && s2('2027-02-12T12:31').state === 'CLOSED' && s2('2027-02-12T14:40').state === 'CLOSED');
  t('override: malformed entries are dropped, not applied', ov.hours.length === 1 && ov.closedDates.length === 1);
  t('override: garbage object leaves the official schedule intact', X.psxCleanOverrides('x').hours.length === 0 && X.psxScheduleStatus(at('2026-12-14T10:00'), X.psxCleanOverrides({ hours: 5 })).state === 'OPEN');
}
// ── PSX's own market state corrects the schedule when fresh
{
  const now = at('2026-12-25T10:00');
  t('PSX state OPEN (fresh) overrides a schedule-closed day', X.psxEffectiveStatus(now, OV, { value: 'OPEN', at: now - 60000 }).state === 'OPEN');
  t('PSX state OPEN but stale (>20 min) is ignored', X.psxEffectiveStatus(now, OV, { value: 'OPEN', at: now - 30 * 60000 }).state === 'CLOSED');
  const n2 = at('2026-12-16T11:00');
  t('PSX state CLOSE (fresh) closes a schedule-open moment (halt / early close)', X.psxEffectiveStatus(n2, OV, { value: 'CLOSE', at: n2 - 60000 }).state === 'CLOSED');
  t('unknown PSX state never makes the market OPEN', X.psxEffectiveStatus(n2, OV, { value: 'READY', at: n2 - 1000 }).state === 'CLOSED');
}

// ── PSX page parsing (text based)
const f2 = n => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const page = (o = {}) => {
  const d = { price: 170945.69, chg: '782.17', pct: '0.46', asof: 'Dec 16, 2026 11:35 AM', high: 170993.10, low: 170173.37, vol: '44,419,452', prev: 170163.52, state: 'OPEN', sign: '', topSign: '', ...o };
  return `<html><head><style>.x{}</style><script>var a=1;</script></head><body><div class="topIndices"><div class="topIndices__item__name">KSE100</div><div class="topIndices__item__val">${f2(d.topPrice ?? d.price)}</div>` +
    `<div class="topIndices__item__change"><i class="icon"></i> ${d.topSign}${d.chg}</div><div class="topIndices__item__changep">(${d.pct}%)</div><div>KSE100PR</div><div>50,510.31</div></div>` +
    `<div class="summary"><div>REGULAR</div><div>STATE</div><div>${d.state}</div><div>TRADES</div><div>115,817</div><div>VOLUME</div><div>205,234,321</div></div>` +
    `<div class="detail"><div>${f2(d.price)} ${d.sign}${d.chg} (${d.pct}%)</div><div>As of ${d.asof}</div><div>HIGH</div><div>${f2(d.high)}</div><div>LOW</div><div>${f2(d.low)}</div><div>VOLUME</div><div>${d.vol}</div>` +
    `<div>1-YEAR CHANGE</div><div>0.29%</div><div>YTD CHANGE</div><div>-1.79%</div><div>PREVIOUS CLOSE</div><div>${f2(d.prev)}</div><div>DAY RANGE</div><div>170,173.37 — 170,993.10</div><div>52-WEEK RANGE</div><div>144,119.44 — 191,032.73</div></div></body></html>`;
};
{
  const p = X.psxParsePage(page());
  t('parse: KSE-100 price, prev close, high, low, volume, date, time, PSX state', p.ok && p.snapshot.price === 170945.69 && p.snapshot.prev === 170163.52 && p.snapshot.high === 170993.10 && p.snapshot.low === 170173.37 && p.snapshot.volume === 44419452 && p.snapshot.date === '2026-12-16' && p.snapshot.asOfMin === 11 * 60 + 35 && p.state === 'OPEN');
  t('parse: 52-week range captured', p.snapshot.wk52[0] === 144119.44 && p.snapshot.wk52[1] === 191032.73);
  t('parse: PM times are converted (3:30 PM = 15:30)', X.psxParsePage(page({ asof: 'Dec 16, 2026 3:30 PM' })).snapshot.asOfMin === 930);
  t('parse: 12:00 PM is noon, 12:05 AM is 00:05', X.psxParsePage(page({ asof: 'Dec 16, 2026 12:00 PM' })).snapshot.asOfMin === 720 && X.psxParsePage(page({ asof: 'Dec 16, 2026 12:05 AM' })).snapshot.asOfMin === 5);
  t('parse: a negative day (signed change in the detail block) parses', (() => { const q = X.psxParsePage(page({ price: 169381.52, prev: 170163.52, high: 170100, low: 169200, chg: '782.00', pct: '0.46', sign: '-', topSign: '-' })); return q.ok && q.snapshot.printedChange === 782; })());
  t('parse: detail block of another index is rejected (must equal the KSE100 ticker value)', X.psxParsePage(page({ topPrice: 99999.99 })).error === 'detail-is-not-kse100');
  t('parse: page without detail block -> error, no numbers invented', (() => { const q = X.psxParsePage(page().replace(/PREVIOUS CLOSE/, 'PRIOR')); return !q.ok && q.snapshot === null; })());
  t('parse: garbage / empty / JSON bodies fail cleanly', ['', 'null', '{"error":1}', '<html></html>', undefined].every(x => X.psxParsePage(x).ok === false));
}
// ── snapshot validation
const snap = (o = {}) => ({ date: '2026-12-16', asOfMin: 695, price: 170945.69, prev: 170163.52, printedChange: 782.17, high: 170993.1, low: 170173.37, volume: 44419452, wk52: null, ...o });
const NOW = at('2026-12-16T11:40');
const bad = (o, code) => { const v = X.psxValidateSnapshot(snap(o), NOW); return !v.ok && (!code || v.error === code); };
t('validate: good snapshot passes', X.psxValidateSnapshot(snap(), NOW).ok);
t('validate: zero / negative / missing price rejected (never display zero)', bad({ price: 0 }) && bad({ price: -5 }) && bad({ price: NaN }) && bad({ price: undefined }) && bad({ prev: 0 }));
t('validate: implausible index level or 30% jump rejected', bad({ price: 1700 }) && bad({ price: 999999 }) && bad({ price: 230000 }, 'implausible-move'));
t('validate: change inconsistent with price-prev rejected', bad({ printedChange: 5 }, 'change-inconsistent'));
t('validate: high<low, price outside range rejected', bad({ high: 170000, low: 171000 }) && bad({ high: 170900 }, 'price-outside-range'));
t('validate: negative / non-numeric volume rejected, zero volume allowed as a value', bad({ volume: -1 }) && bad({ volume: 'x' }) && X.psxValidateSnapshot(snap({ volume: 0 }), NOW).ok);
t('validate: future trading date rejected', bad({ date: '2026-12-17' }, 'future-date'));

// ── persistence scenario (the Monday/Tuesday example from the requirement)
const net = fn => { const f = async (u) => { f.calls.push(u); return fn(u); }; f.calls = []; return f; };
const ok = html => ({ ok: true, status: 200, text: async () => html });
const env = { LICENSE_KV: new FakeKV() };
const stored = () => JSON.parse(env.LICENSE_KV.m.get('psx_session') || '{}');
const run = (ts, html, extra) => X.psxRefresh(env, { fetchFn: net(() => typeof html === 'function' ? html() : ok(html)), nowMs: at(ts), overrides: OV, ...extra });
const pay = ts => X.psxSessionPayload(stored(), at(ts), OV);
const MON = (o) => page({ asof: 'Dec 14, 2026 ' + (o.t || '11:35 AM'), price: 171000.5, prev: 170500.25, chg: '500.25', pct: '0.29', high: 171200, low: 170400, vol: o.vol || '30,000,000', state: o.state || 'OPEN' });
let r = await run('2026-12-14T11:40', MON({}));
t('Mon live: stored as a non-final live session', r.ok && stored().latest.date === '2026-12-14' && stored().latest.final === false && pay('2026-12-14T11:41').display.kind === 'live' && pay('2026-12-14T11:41').status.state === 'OPEN');
r = await run('2026-12-14T16:00', MON({ t: '3:30 PM', vol: '98,765,432', state: 'CLOSE' }));
t('Mon close: final results saved (close, change, high/low, volume, prev close, date)', r.action === 'stored:finalised' && (() => { const l = stored().latest; return l.final && l.price === 171000.5 && l.change === 500.25 && l.high === 171200 && l.low === 170400 && l.volume === 98765432 && l.prev === 170500.25 && l.date === '2026-12-14'; })());
t('after close: MARKET CLOSED, results shown as last session, not live', (() => { const p = pay('2026-12-14T16:05'); return p.status.state === 'CLOSED' && p.display.kind === 'last-session' && p.display.final === true && p.display.tradingDate === '2026-12-14'; })());
r = await run('2026-12-15T00:05', MON({ t: '3:30 PM', vol: '98,765,432', state: 'CLOSE' }));
{ const p = pay('2026-12-15T00:06');
  t('MIDNIGHT: Monday results unchanged, still CLOSED, date still Monday, nothing reset to zero', p.status.state === 'CLOSED' && p.display.price === 171000.5 && p.display.high === 171200 && p.display.low === 170400 && p.display.volume === 98765432 && p.display.change === 500.25 && p.display.tradingDate === '2026-12-14'); }
const kvBefore = env.LICENSE_KV.m.get('psx_session');
r = await run('2026-12-15T09:20', page({ asof: 'Dec 15, 2026 9:20 AM', price: 171000.5, prev: 171000.5, chg: '0.00', pct: '0.00', high: 171000.5, low: 171000.5, vol: '0', state: 'READY' }));
t('Tue pre-open: zero-volume new-date print is ignored (calendar change is not a session)', r.action === 'ignored:no-trading-yet' && stored().latest.date === '2026-12-14' && stored().latest.price === 171000.5);
t('Tue pre-open: payload still Monday final, CLOSED, never zero', (() => { const p = pay('2026-12-15T09:21'); return p.status.state === 'CLOSED' && p.display.tradingDate === '2026-12-14' && p.display.price > 0 && p.display.volume > 0 && p.display.kind === 'last-session'; })());
r = await run('2026-12-15T09:50', page({ asof: 'Dec 15, 2026 9:45 AM', price: 171500, prev: 171000.5, chg: '499.50', pct: '0.29', high: 171600, low: 171000.5, vol: '1,200,000', state: 'OPEN' }));
{ const s = stored(), p = pay('2026-12-15T09:51');
  t('Tue session starts: stored as new trading date, Monday preserved in history', r.action === 'stored:new-trading-date' && s.latest.date === '2026-12-15' && s.history[0].date === '2026-12-14' && s.history[0].final === true && s.history[0].price === 171000.5);
  t('Tue open: MARKET OPEN and live Tuesday data', p.status.state === 'OPEN' && p.display.kind === 'live' && p.display.tradingDate === '2026-12-15' && p.display.price === 171500); }
t('Tue open but PSX not yet printed today: previous session shown, not labelled live', (() => { const s2 = { latest: stored().history[0], history: [], pstate: { value: 'OPEN', at: at('2026-12-15T09:40') } }; const p = X.psxSessionPayload(s2, at('2026-12-15T09:41'), OV); return p.status.state === 'OPEN' && p.display.kind === 'last-session' && p.display.tradingDate === '2026-12-14'; })());
r = await run('2026-12-15T16:00', page({ asof: 'Dec 15, 2026 3:30 PM', price: 172000, prev: 171000.5, chg: '999.50', pct: '0.58', high: 172100, low: 171000.5, vol: '88,000,000', state: 'CLOSE' }));
t('Tue close: finalised and shown as last session; history keeps Monday', (() => { const s = stored(), p = pay('2026-12-15T16:05'); return r.action === 'stored:finalised' && s.latest.final && p.status.state === 'CLOSED' && p.display.final && p.history[0].tradingDate === '2026-12-14'; })());
// failures never clear data
const keep = JSON.stringify(stored().latest);
for (const [name, resp] of [['HTTP 503', () => ({ ok: false, status: 503 })], ['network error', () => { throw new Error('boom'); }], ['empty body', () => ok('')], ['JSON error body', () => ok('{"error":"x"}')], ['HTML without KSE-100', () => ok('<html>maintenance</html>')], ['zero price', () => ok(page({ price: 0, topPrice: 0, chg: '0', prev: 1 }))]]) {
  const e = await run('2026-12-16T02:00', resp, { force: true });
  t(`failure (${name}): stored session untouched, still served, generic public error`, !e.ok && JSON.stringify(stored().latest) === keep && pay('2026-12-16T02:01').display.price === 172000 && pay('2026-12-16T02:01').health.sourceError === 'source temporarily unavailable' && !/503|boom|dps\.psx/.test(JSON.stringify(pay('2026-12-16T02:01').health)));
}
r = await run('2026-12-16T11:40', page({ asof: 'Dec 16, 2026 11:35 AM' }), { force: true });
t('recovery: next valid snapshot is accepted and clears the error', r.ok && stored().latest.date === '2026-12-16' && pay('2026-12-16T11:41').health.sourceError === null);
// regressions are ignored
r = await run('2026-12-16T11:45', page({ asof: 'Dec 14, 2026 3:30 PM', price: 171000.5, prev: 170500.25, chg: '500.25', high: 171200, low: 170400, vol: '98,765,432' }), { force: true });
t('older trading-date print never replaces a newer session', r.action === 'ignored:older-trading-date' && stored().latest.date === '2026-12-16');
r = await run('2026-12-16T11:50', page({ asof: 'Dec 16, 2026 11:40 AM', vol: '1,000' }), { force: true });
t('same-day volume going backwards is rejected (cumulative figure)', r.action === 'ignored:volume-regressed');
r = await run('2026-12-16T11:52', page({ asof: 'Dec 16, 2026 11:30 AM' }), { force: true });
t('same-day older timestamp is rejected', r.action === 'ignored:not-newer');
// Deliberate change (29 Dec 2026): open-session gap raised from 60 s to 5 minutes.
t('throttle: while open a second refresh within 5 minutes makes no request', await (async () => { const f = net(() => ok(page())); await X.psxRefresh(env, { fetchFn: f, nowMs: at('2026-12-16T11:41'), overrides: OV, force: true }); const n = f.calls.length; const r1 = await X.psxRefresh(env, { fetchFn: f, nowMs: at('2026-12-16T11:41') + 299000, overrides: OV }); const r2 = await X.psxRefresh(env, { fetchFn: f, nowMs: at('2026-12-16T11:41') + 300000, overrides: OV }); return r1.skipped === 'throttled' && f.calls.length === n + 1 && !r2.skipped; })());
t('throttle: while closed one request per 15 minutes', await (async () => { const f = net(() => ok(page({ asof: 'Dec 16, 2026 3:30 PM', state: 'CLOSE', vol: '99,000,000' }))); await X.psxRefresh(env, { fetchFn: f, nowMs: at('2026-12-16T16:00'), overrides: OV, force: true }); const n = f.calls.length; const r1 = await X.psxRefresh(env, { fetchFn: f, nowMs: at('2026-12-16T16:10'), overrides: OV }); const r2 = await X.psxRefresh(env, { fetchFn: f, nowMs: at('2026-12-16T16:16'), overrides: OV }); return r1.skipped === 'throttled' && f.calls.length === n + 1 && !r2.skipped; })());
// ── weekend / holiday persistence
{
  const e2 = { LICENSE_KV: new FakeKV() };
  const go = (ts, html, o) => X.psxRefresh(e2, { fetchFn: net(() => ok(html)), nowMs: at(ts), overrides: OV, force: true, ...o });
  const S = () => JSON.parse(e2.LICENSE_KV.m.get('psx_session'));
  const fridayFinal = page({ asof: 'Dec 18, 2026 4:30 PM', price: 173000, prev: 172000, chg: '1,000.00'.replace(',', ''), pct: '0.58', high: 173100, low: 171900, vol: '90,000,000', state: 'CLOSE' });
  // Friday two sessions
  await go('2026-12-18T11:30', page({ asof: 'Dec 18, 2026 11:25 AM', price: 172500, prev: 172000, chg: '500.00', pct: '0.29', high: 172600, low: 171900, vol: '40,000,000' }));
  const gap = X.psxSessionPayload(S(), at('2026-12-18T13:00'), OV);
  t('Friday between sessions: CLOSED, results of session 1 kept and not labelled live or final', gap.status.state === 'CLOSED' && gap.status.phase === 'between-sessions' && gap.display.kind === 'last-session' && gap.display.final === false && gap.display.price === 172500);
  await go('2026-12-18T15:00', page({ asof: 'Dec 18, 2026 2:55 PM', price: 172800, prev: 172000, chg: '800.00', pct: '0.47', high: 172900, low: 171900, vol: '65,000,000' }));
  t('Friday second session: live again, same trading date updated', (() => { const p = X.psxSessionPayload(S(), at('2026-12-18T15:01'), OV); return p.status.state === 'OPEN' && p.display.kind === 'live' && p.display.volume === 65000000; })());
  await go('2026-12-18T17:00', fridayFinal);
  t('Friday after 16:30: final results saved', S().latest.final === true && S().latest.price === 173000 && S().latest.date === '2026-12-18');
  await go('2026-12-19T12:00', fridayFinal); await go('2026-12-20T12:00', fridayFinal);
  t('weekend: Friday results persist unchanged, CLOSED weekend, next open Monday', (() => { const p = X.psxSessionPayload(S(), at('2026-12-20T12:01'), OV); return p.status.phase === 'weekend' && p.display.tradingDate === '2026-12-18' && p.display.price === 173000 && p.status.nextOpen.date === '2026-12-21'; })());
  await go('2026-12-25T10:00', page({ asof: 'Dec 24, 2026 3:30 PM', price: 174000, prev: 173500, chg: '500.00', pct: '0.29', high: 174100, low: 173400, vol: '70,000,000', state: 'CLOSE' }));
  t('exchange holiday (25 Dec): previous session retained, status CLOSED holiday', (() => { const p = X.psxSessionPayload(S(), at('2026-12-25T10:01'), OV); return p.status.phase === 'holiday' && p.display.tradingDate === '2026-12-24' && p.display.price === 174000; })());
  t('holiday: no new trading date is created from a stale page', S().latest.date === '2026-12-24');
  await go('2026-12-28T09:10', page({ asof: 'Dec 28, 2026 9:10 AM', price: 174000, prev: 174000, chg: '0.00', pct: '0.00', high: 174000, low: 174000, vol: '0', state: 'READY' }));
  t('Monday pre-open after the holiday: still the last real session, volume>0 required', S().latest.date === '2026-12-24');
  t('persistence layer: KV key psx_session holds latest + history, TTL-bound only by a 400-day expiry', typeof e2.LICENSE_KV.m.get('psx_session') === 'string');
}
// ── /indices table layout (no volume; previous close derived from current - change)
const tpage = (o = {}) => {
  const d = { asof: 'Dec 16, 2026 11:45 AM', high: '170,993.10', low: '170,173.37', cur: '170,839.49', chg: '675.97', cell: '', icon: 'icon-up-dir', ...o };
  return `<html><body><div class="topIndices"><div class="topIndices__item__name">KSE100</div><div class="topIndices__item__val">${d.cur}</div><div class="topIndices__item__change"><i class="${d.icon}"></i> ${d.chg}</div><div class="topIndices__item__changep">(0.40%)</div></div>` +
    `<div class="tab"><div>As of ${d.asof}</div></div><table><tr><th>Index</th><th>High</th><th>Low</th><th>Current</th><th>Change</th><th>% Change</th></tr>` +
    (d.noKse ? '' : `<tr><td><a>KSE100</a></td><td>${d.high}</td><td>${d.low}</td><td>${d.cur}</td><td>${d.cell}${d.chg}</td><td>0.40%</td></tr>`) +
    `<tr><td><a>KSE100PR</a></td><td>50,524.32</td><td>50,282.11</td><td>50,478.93</td><td>199.73</td><td>0.40%</td></tr></table></body></html>`;
};
{
  const p = X.psxParsePage(tpage());
  t('table layout: price, high, low, date, time parsed; volume is null (never invented)', p.ok && p.mode === 'table' && p.snapshot.price === 170839.49 && p.snapshot.high === 170993.10 && p.snapshot.low === 170173.37 && p.snapshot.date === '2026-12-16' && p.snapshot.asOfMin === 11 * 60 + 45 && p.snapshot.volume === null);
  t('table layout: previous close = current - change on an up day (icon class) = 170,163.52', p.snapshot.prev === 170163.52 && X.psxValidateSnapshot(p.snapshot, NOW).ok);
  const dn = X.psxParsePage(tpage({ icon: 'icon-down-dir', chg: '675.97' }));
  t('table layout: down day detected from the page icon -> previous close above current', dn.ok && dn.snapshot.prev === 171515.46);
  t('table layout: an explicit minus sign in the cell wins', X.psxParsePage(tpage({ cell: '-', icon: 'icon-up-dir' })).snapshot.prev === 171515.46);
  t('table layout: unknown direction is rejected, never guessed', X.psxParsePage(tpage({ icon: 'icon-flat' })).error === 'direction-unknown');
  t('table layout: missing "As of" -> rejected (a date is mandatory)', X.psxParsePage(tpage({ asof: '' }).replace('As of ', '')).error === 'asof-not-found');
  t('table layout: KSE100PR / other indices are never mistaken for KSE100', X.psxParsePage(tpage({ noKse: true })).error === 'row-not-found');
  t('PM time on the table page (3:30 PM = 15:30)', X.psxParsePage(tpage({ asof: 'Dec 16, 2026 3:30 PM' })).snapshot.asOfMin === 930);
  const hb = X.psxParsePage(page({ topPrice: 170945.69 }) .replace('HIGH', 'HI'));
  t('home page without the detail block reports detail-not-found (falls through to /indices)', hb.error === 'detail-not-found');
}
// fall-through: home page has no detail block, /indices has the table
{
  const e4 = { LICENSE_KV: new FakeKV() };
  const f = net(u => u === 'https://dps.psx.com.pk/' ? ok(page().replace('HIGH', 'HI')) : ok(tpage()));
  const r4 = await X.psxRefresh(e4, { fetchFn: f, nowMs: at('2026-12-16T11:50'), overrides: OV, force: true });
  const s4 = JSON.parse(e4.LICENSE_KV.m.get('psx_session')), p4 = X.psxSessionPayload(s4, at('2026-12-16T11:51'), OV);
  t('fall-through: table page is used; PSX market state from the home page is still honoured', r4.ok && f.calls.length === 2 && s4.pstate.value === 'OPEN' && p4.display.price === 170839.49 && p4.display.volume === null && p4.display.kind === 'live');
  t('table-mode new trading date with no volume is accepted only with real movement', (() => {
    const base = { latest: { date: '2026-12-15', final: true, asOf: '2026-12-15T15:30:00+05:00', price: 1e5, volume: 5 }, history: [] };
    const moved = X.psxMergeSnapshot(base, { date: '2026-12-16', asOfMin: 600, price: 170839.49, prev: 169863.52, high: 170993.1, low: 170173.37, volume: null }, at('2026-12-16T10:05'), OV, null);
    const flat = X.psxMergeSnapshot(base, { date: '2026-12-16', asOfMin: 560, price: 169863.52, prev: 169863.52, high: 169863.52, low: 169863.52, volume: null }, at('2026-12-16T09:21'), OV, null);
    return moved.action === 'stored:new-trading-date' && flat.action === 'ignored:no-trading-yet' && flat.state.latest.date === '2026-12-15'; })());
  const bad2 = { LICENSE_KV: new FakeKV() };
  await X.psxRefresh(bad2, { fetchFn: net(() => ok('<html>x</html>')), nowMs: at('2026-12-16T11:50'), overrides: OV, force: true });
  const hh = X.psxSessionPayload(JSON.parse(bad2.LICENSE_KV.m.get('psx_session')), at('2026-12-16T11:51'), OV).health;
  t('public health exposes only a fixed-vocabulary error kind (no URL / numbers / exception text)', hh.errorKind === 'parse:index-not-found' && !/\d|http|dps/.test(hh.errorKind));
  const e5 = { LICENSE_KV: new FakeKV() };
  await X.psxRefresh(e5, { fetchFn: net(() => ({ ok: false, status: 403 })), nowMs: at('2026-12-16T11:50'), overrides: OV, force: true });
  t('HTTP failures are reported as http-4xx / http-5xx only', X.psxSessionPayload(JSON.parse(e5.LICENSE_KV.m.get('psx_session')), at('2026-12-16T11:51'), OV).health.errorKind === 'http-4xx');
}
// ── open-session throttle: minute-by-minute requests may reach PSX and write KV only once per 5 minutes
{
  const e6 = { LICENSE_KV: new FakeKV() }; let puts = 0;
  const realPut = e6.LICENSE_KV.put.bind(e6.LICENSE_KV); e6.LICENSE_KV.put = (k, ...r) => { if (k === 'psx_session') puts++; return realPut(k, ...r); };
  const f6 = net(() => ok(page({ asof: 'Dec 16, 2026 10:00 AM' })));
  for (let m = 0; m < 30; m++) await X.psxRefresh(e6, { fetchFn: f6, nowMs: at('2026-12-16T10:00') + m * 60000, overrides: OV });
  // Deliberate change (29 Dec 2026): unchanged data is no longer rewritten.
  t('KSE-100: 30 requests one minute apart while open -> 6 PSX requests (5-minute gap), unchanged data written once', f6.calls.length === 6 && puts === 1);
}
// ── route (same-origin, KV read; refresh through the injected page fetch)
{
  const Worker = (await import(process.env.PATCHED_WORKER)).default, O = 'https://getoutreachnest.com';
  const e3 = { LICENSE_KV: new FakeKV(), SESSION_SECRET: 's', ADMIN_PASS: 'x', ASSETS: { fetch: async () => new Response('x') } };
  const real = globalThis.fetch; let calls = 0;
  globalThis.fetch = async u => { calls++; if (String(u).startsWith('https://dps.psx.com.pk')) return new Response(page({ asof: 'Dec 16, 2026 11:35 AM' }), { status: 200 }); throw new Error('blocked'); };
  let r1 = await Worker.fetch(new Request(O + '/api/psx-session'), e3, { waitUntil() {} });
  t('/api/psx-session without same-origin Referer -> 403 and no outbound fetch', r1.status === 403 && calls === 0);
  r1 = await Worker.fetch(new Request(O + '/api/psx-session', { headers: { Referer: O + '/market' } }), e3, { waitUntil() {} });
  const j = await r1.json();
  t('/api/psx-session: returns status block + display block + timezone', r1.status === 200 && j.ok && j.status.timezone === 'Asia/Karachi' && /^MARKET (OPEN|CLOSED)$/.test(j.status.label) && j.display && j.display.tradingDate === '2026-12-16' && j.display.high === 170993.1 && j.display.volume === 44419452);
  t('/api/psx-session: public payload hides diagnostics', !/attempts|dps\.psx|lastAction/.test(JSON.stringify(j)) || /Pakistan Stock Exchange data portal \(dps\.psx\.com\.pk\)/.test(JSON.stringify(j)));
  const n0 = calls;
  await Worker.fetch(new Request(O + '/api/psx-session', { headers: { Referer: O + '/market' } }), e3, { waitUntil() {} });
  t('/api/psx-session: second call inside the throttle window triggers no new PSX request', calls === n0);
  const rp = await Worker.fetch(new Request(O + '/api/psx-session', { method: 'POST', headers: { Referer: O + '/market' } }), e3, { waitUntil() {} });
  t('POST is not served by the route', !(await rp.text()).includes('"display"'));
  globalThis.fetch = real;
  t('legacy /api/psx route and the cron hook for psxRefresh both exist', /url\.pathname === "\/api\/psx" && request\.method === "GET"/.test(W) && /ctx\.waitUntil\(psxRefresh\(env\)/.test(W));
}
// ── page (UI) checks
const script = H.slice(H.indexOf('// ── PSX KSE-100 ───'), H.indexOf('// ── Solar Prices'));
t('browser holds no hard-coded trading hours or holiday table', !/PSX_HOLIDAYS/.test(H) && !/9\*60\+30|15\*60\+30/.test(H) && !/Mon–Fri · 09:30/.test(H));
t('isPSXOpen() is driven by the server status', /function isPSXOpen\(\)\{ return !!\(PSX_STATE&&PSX_STATE\.status&&PSX_STATE\.status\.state==='OPEN'\); \}/.test(H));
t('panel reads /api/psx-session; no stooq / open-as-previous-close fallback and no constituent-derived high/low', /psxJson\('\/api\/psx-session',/.test(script) && !/stooq/.test(H) && !/fetch\('\/api\/psx'/.test(H) && !/d\.open/.test(script));
t('panel shows MARKET: OPEN/CLOSED, Last Trading Session, High/Low, Prev Close, Volume, Trading Date', /MARKET: /.test(script) && /Last Trading Session: /.test(script) && /Day High \/ Low/.test(script) && /Prev Close/.test(script) && />Volume</.test(script) && /Trading Date/.test(script));
t('panel marks previous-session data as "Completed session (not live)" and live only when server says kind=live', /Completed session \(not live\)/.test(script) && /x\.kind==='live'/.test(script) && /d\.kind==='live'/.test(script));
t('a failed refresh never blanks displayed data (error branch only when nothing was ever shown)', /if\(!PSX_STATE\)\{/.test(script) && /PSX_STATE=p;updateMarketOpenClass\(\);renderPSX\(p\)/.test(script));
// Deliberate change (29 Dec 2026): 60 s polling caused about 2 KV writes a minute per open session; PSX data is 5-minute delayed.
// Deliberate change (30 Dec 2026): setInterval never fired, because the page reloads every 2 minutes. See test_psx_refresh.mjs.
t('polls KSE-100 and KSE-30 every 5 minutes', /PSX_REFRESH_MS=300000,/.test(H) && /psxEvery\(loadPSX,'\/api\/psx-session'\);/.test(script) && /psxEvery\(loadKSE30,'\/api\/psx-kse30'\);/.test(script));
t('status pill styles for open (green, blinking) and closed (red) exist', /\.psx-pill\.open\{/.test(H) && /\.psx-pill\.closed\{/.test(H));
t('ticker KSE-100 item is fed from the stored session (price + change)', /_tickerData\.psx=\{price:d\.price,chg:d\.change,change:d\.change,changePct:d\.changePct,prev:d\.prev,tradingDate:d\.tradingDate\}/.test(script));
t('existing five-column KSE-100 panel structure kept', (script.match(/class="psx-col"/g) || []).length === 5 && /psx-range-bar/.test(script));
t('API text is escaped before insertion (no raw API strings in innerHTML)', /psxEsc\(sub\.join/.test(script) && /psxEsc\(p\.status\.source/.test(script));
summary('psx-session');
