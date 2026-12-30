// The Market page must request PSX data once per 300,000 ms, even though it reloads itself every 2 minutes.
// Runs the real code from market.html against a simulated clock; each "reload" is a fresh script context with the same sessionStorage.
import fs from 'node:fs';
import vm from 'node:vm';
const H = fs.readFileSync(process.argv[2] || new URL('../market.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
let fails = 0, n = 0;
const t = (name, ok) => { n++; if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + name); };
const cut = (a, z) => H.slice(H.indexOf(a), H.indexOf(z, H.indexOf(a)) + z.length);
const helper = cut('// ==== PSX_REFRESH BEGIN', '// ==== PSX_REFRESH END');
const stocks = cut('function fetchKSEStocks(){', "psxEvery(fetchKSEStocks,'/api/stocks?page=1');");
const k100 = cut('function loadPSX(){', "psxEvery(loadPSX,'/api/psx-session');");
const k30 = cut("var _k30Key='';", "psxEvery(loadKSE30,'/api/psx-kse30');");
const flush = () => new Promise(r => setImmediate(r));

async function sim({ minutes, reloadEvery, down = () => false, storage = true }) {
  let now = 1000000, timers = [], ctx, unload = [];
  const store = new Map(), log = {}, shown = [];
  const load = () => {
    timers = []; unload = [];
    ctx = vm.createContext({
      Promise, JSON, Error, Date: class extends Date { static now() { return now; } },
      sessionStorage: storage ? { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) } : undefined,
      window: { location: { href: 'https://getoutreachnest.com/market' }, addEventListener: (e, f) => unload.push(f) },
      setTimeout: (f, ms) => timers.push({ f, at: now + ms }),
      document: { getElementById: () => null }, _tickerData: {}, buildTicker() {},
      PSX_STATE: null, updateMarketOpenClass() {}, psxFeedTicker() {},
      renderPSX: p => shown.push({ at: now - 1000000, v: p.v }),
      applyStocksData: s => { if (s.length) shown.push({ at: now - 1000000, stocks: s.length }); },
      fetch: async url => {
        (log[url] ||= []).push(now - 1000000);
        if (down(now - 1000000)) return { ok: false };
        return { ok: true, json: async () => ({ ok: true, status: {}, symbol: 'KSE30', display: null, v: now - 1000000, stocks: [{ sym: 'A' }] }) };
      },
    });
    vm.runInContext(helper + '\n' + stocks + '\n' + k100 + '\n' + k30, ctx);
  };
  load(); await flush();
  const end = 1000000 + minutes * 60000;
  let nextReload = reloadEvery ? 1000000 + reloadEvery : Infinity, maxTimers = 0;
  for (;;) {
    timers.sort((a, b) => a.at - b.at);
    const due = Math.min(timers[0]?.at ?? Infinity, nextReload);
    if (due > end) break;
    now = due;
    if (timers[0]?.at === due) timers.shift().f();
    else { unload.forEach(f => f()); load(); nextReload += reloadEvery; }
    await flush(); await flush();
    maxTimers = Math.max(maxTimers, timers.length);
  }
  return { log, shown, maxTimers };
}
const URLS = ['/api/psx-session', '/api/psx-kse30', '/api/stocks?page=1', '/api/stocks?page=2'];
const every5 = JSON.stringify([0, 300000, 600000, 900000, 1200000, 1500000, 1800000]);

let r = await sim({ minutes: 30, reloadEvery: 120000 });
for (const u of URLS) t(u + ': with 2-minute page reloads, requested every 300,000 ms', JSON.stringify(r.log[u]) === every5);
t('three loaders -> never more than three PSX timers', r.maxTimers === 3);
t('after a reload the last data is shown at once, without a request', r.shown.some(x => x.at === 120000 && x.v === 0));
t('a successful refresh updates what is shown', r.shown.some(x => x.at === 300000 && x.v === 300000));
r = await sim({ minutes: 30, reloadEvery: 0 });
t('without reloads the interval is also 300,000 ms', URLS.every(u => JSON.stringify(r.log[u]) === every5));
r = await sim({ minutes: 30, reloadEvery: 120000, down: ms => ms >= 300000 && ms < 900000 });
t('failed requests keep the 5-minute pace (no extra or overlapping loop)', URLS.every(u => JSON.stringify(r.log[u]) === every5) && r.maxTimers === 3);
t('during the failure a reload still shows the last good data', r.shown.some(x => x.at === 720000 && x.v === 0));
t('data updates again after recovery', r.shown.some(x => x.at === 900000 && x.v === 900000));
r = await sim({ minutes: 10, reloadEvery: 0, storage: false });
t('without sessionStorage the page still refreshes every 300,000 ms', JSON.stringify(r.log['/api/psx-session']) === '[0,300000,600000]');
t('the interval constant is exactly 300000 and no other PSX timer remains', /var PSX_REFRESH_MS=300000,/.test(H) && !/setInterval\((loadPSX|loadKSE30|fetchKSEStocks)/.test(H));
console.log(fails ? `${fails}/${n} FAILED` : `${n}/${n} passed`);
process.exit(fails ? 1 : 0);
