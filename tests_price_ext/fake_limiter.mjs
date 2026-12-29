// Test double for the SV_LIMITER Durable Object binding. It runs the REAL SvLimiter class from the Worker under test
// against an in-memory storage that mimics the DO storage API (get/put/delete/list/getAlarm/setAlarm) and serialises
// blockConcurrencyWhile callbacks like the platform does. It cannot prove the platform's own guarantees; those are
// checked against production (see the closure report).
export function makeLimiterFactory(SvLimiter) {
  const byKey = new WeakMap();
  function create(env = {}) {
    const store = new Map(); let alarm = null, chain = Promise.resolve();
    const stats = { calls: 0, fail: false, hang: false, bad: false };
    const state = {
      storage: {
        get: async (k) => { const v = store.get(k); return v === undefined ? undefined : structuredClone(v); },
        put: async (k, v) => { store.set(k, structuredClone(v)); },
        delete: async (k) => store.delete(k),
        list: async ({ prefix }) => new Map([...store].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])),
        getAlarm: async () => alarm, setAlarm: async (t) => { alarm = t; },
      },
      blockConcurrencyWhile: (fn) => { const p = chain.then(fn); chain = p.then(() => {}, () => {}); return p; },
    };
    const inst = new SvLimiter(state, env);
    const ns = {
      idFromName: (n) => n,
      get: () => ({ fetch: async (u, init) => {
        stats.calls++;
        if (stats.fail) throw new Error('limiter down');
        if (stats.hang) return new Promise(() => {});
        if (stats.bad) return new Response('boom', { status: 500 });
        return inst.fetch(new Request(u, init));
      } }),
      _store: store, _stats: stats, _inst: inst, _bind(e) { inst.env = e; return this; }, _getAlarm: () => alarm,
    };
    return ns;
  }
  return { create, forKv(kv) { if (!kv || typeof kv !== 'object') return create(); if (!byKey.has(kv)) byKey.set(kv, create({ LICENSE_KV: kv })); return byKey.get(kv); } };
}
