// The Market page reloads every 5 minutes, shows a matching countdown, and requests PSX data once per 300,000 ms.
// Runs the real code from market.html against a simulated clock; each reload is a fresh script context with the same sessionStorage.
import fs from 'node:fs';
import vm from 'node:vm';
const H = fs.readFileSync(process.argv[2] || new URL('../market.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
let fails = 0, n = 0;
const t = (name, ok) => { n++; if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + name); };
const cut = (a, z) => H.slice(H.indexOf(a), H.indexOf(z, H.indexOf(a)) + z.length);
const page = cut('// ── Auto-refresh every 5 minutes', '// ── Ticker — 3 simultaneous stacked rows');
const helper = cut('// ==== PSX_REFRESH BEGIN', '// ==== PSX_REFRESH END');
const stocks = cut('function fetchKSEStocks(){', "psxEvery(fetchKSEStocks,'/api/stocks?page=1');");
const k100 = cut('function loadPSX(){', "psxEvery(loadPSX,'/api/psx-session');");
const k30 = cut("var _k30Key='';", "psxEvery(loadKSE30,'/api/psx-kse30');");
const flush = () => new Promise(r => setImmediate(r));
const T0 = 1000000;

async function sim({ seconds, nav = 0, manual = [], modal = () => false, down = () => false, storage = true }) {
  let now = T0, timers = [], ctx, unload = [], reloadWanted = false, seq = 0;
  const store = new Map(), log = {}, shown = [], loads = [], countdown = [];
  const el = { textContent: '' };
  const load = () => {
    timers = []; unload = []; loads.push((now - T0) / 1000);
    ctx = vm.createContext({
      Promise, JSON, Error, Math, Date: class extends Date { static now() { return now; } },
      sessionStorage: storage ? { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) } : undefined,
      window: { location: { href: 'https://getoutreachnest.com/market', reload: () => { reloadWanted = true; } }, addEventListener: (e, f) => unload.push(f) },
      setTimeout: (f, ms) => timers.push({ f, at: now + ms, id: ++seq }),
      setInterval: (f, ms) => timers.push({ f, at: now + ms, every: ms, id: ++seq }),
      document: { getElementById: id => id === 'refresh-countdown' ? el : /-admin-overlay$/.test(id) ? { style: { display: modal((now - T0) / 1000) ? 'flex' : 'none' } } : null },
      _tickerData: {}, buildTicker() {}, PSX_STATE: null, updateMarketOpenClass() {}, psxFeedTicker() {},
      renderPSX: p => shown.push({ at: (now - T0) / 1000, v: p.v }),
      applyStocksData() {},
      fetch: async url => {
        (log[url] ||= []).push((now - T0) / 1000);
        if (down((now - T0) / 1000)) return { ok: false };
        return { ok: true, json: async () => ({ ok: true, status: {}, symbol: 'KSE30', display: null, v: (now - T0) / 1000, stocks: [{ sym: 'A' }] }) };
      },
    });
    vm.runInContext(page + '\n' + helper + '\n' + stocks + '\n' + k100 + '\n' + k30, ctx);
    countdown.push([(now - T0) / 1000, el.textContent]);
  };
  const reload = async () => { unload.forEach(f => f()); now += nav; reloadWanted = false; load(); await flush(); await flush(); };
  load(); await flush();
  const end = T0 + seconds * 1000, pending = manual.map(s => T0 + s * 1000);
  for (;;) {
    timers.sort((a, b) => a.at - b.at || a.id - b.id);
    const due = Math.min(timers[0]?.at ?? Infinity, pending[0] ?? Infinity);
    if (due > end) break;
    now = due;
    if (pending[0] === due) { pending.shift(); await reload(); continue; }
    const x = timers.shift();
    if (x.every) timers.push({ ...x, at: now + x.every });
    x.f();
    countdown.push([(now - T0) / 1000, el.textContent]);
    await flush(); await flush();
    if (reloadWanted) await reload();
  }
  const at = s => countdown.filter(c => c[0] <= s).pop()[1];
  return { log, shown, loads, at };
}
const URLS = ['/api/psx-session', '/api/psx-kse30', '/api/stocks?page=1', '/api/stocks?page=2'];
const all = (r, want) => URLS.every(u => JSON.stringify(r.log[u]) === JSON.stringify(want));

let r = await sim({ seconds: 1000 });
t('the page reloads after 300 s, not 120 s', JSON.stringify(r.loads) === '[0,300,600,900]');
t('countdown starts at 5:00', r.at(0) === 'Next refresh in 5:00');
t('countdown decreases with the clock', r.at(1) === 'Next refresh in 4:59' && r.at(150) === 'Next refresh in 2:30' && r.at(299) === 'Next refresh in 0:01');
t('countdown starts again at 5:00 after the reload', r.at(300) === 'Next refresh in 5:00');
t('one PSX request per endpoint per 300 s, none doubled by the reload', all(r, [0, 300, 600, 900]));
r = await sim({ seconds: 1000, nav: 700 });
t('with 0.7 s page load time, still one request per reload', all(r, [0, 300.7, 601.4]) || all(r, [0, 300.7, 601.4, 902.1]));
r = await sim({ seconds: 700, manual: [100] });
t('a manual reload inside the window adds no PSX request', all(r, [0, 300, 600]));
t('after a manual reload the countdown starts at 5:00 and the page reloads 300 s later', r.at(100) === 'Next refresh in 5:00' && JSON.stringify(r.loads) === '[0,100,400,700]');
t('after a manual reload the saved data is shown at once', r.shown.some(x => x.at === 100 && x.v === 0));
r = await sim({ seconds: 700, modal: s => s >= 250 && s < 450 });
t('an open admin dialog postpones the reload, and PSX keeps its schedule', JSON.stringify(r.loads) === '[0,600]' && all(r, [0, 300, 600]));
r = await sim({ seconds: 1000, down: s => s >= 300 && s < 900 });
t('failed requests keep the 5-minute pace', all(r, [0, 300, 600, 900]));
t('during the failure the last good data is shown after a reload', r.shown.some(x => x.at === 600 && x.v === 0));
r = await sim({ seconds: 700, storage: false });
t('without sessionStorage: one request per page load, every 300 s', all(r, [0, 300, 600]));
t('no 2-minute reload or countdown remains', !/REFRESH_SECS|every 2 minutes|Next refresh in 2:/.test(H) && /PAGE_REFRESH_MS = 300000,/.test(H) && /var PSX_REFRESH_MS=300000,/.test(H));
console.log(fails ? `${fails}/${n} FAILED` : `${n}/${n} passed`);
process.exit(fails ? 1 : 0);
