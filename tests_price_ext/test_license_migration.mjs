// Licensing: /api/migrate and Ed25519-only issuing, with in-memory KV and Durable Object stand-ins.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
const tmp = new URL('./.lic_worker.mjs', import.meta.url);
writeFileSync(tmp, readFileSync(new URL('../_worker.js', import.meta.url)));
const mod = await import(tmp); rmSync(tmp);
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; if (!c) console.log('  FAIL: ' + m); };
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const privHex = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32).toString('hex');
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32 = (buf) => { let v = 0, n = 0, o = ''; for (const b of buf) { v = ((v << 8) | b) & 0xfff; n += 8; while (n >= 5) { n -= 5; o += A[(v >> n) & 31]; } } if (n) o += A[(v << (5 - n)) & 31]; return o; };
const unb32 = (s) => { let v = 0, n = 0; const o = []; for (const c of s.replace(/-/g, '')) { v = ((v << 5) | A.indexOf(c)) & 0xfff; n += 5; if (n >= 8) { n -= 8; o.push((v >> n) & 255); } } return Buffer.from(o); };
const sha = (s) => createHash('sha256').update(s).digest();
const HW = '0123456789ABCDEF', HW2 = 'FEDCBA9876543210';
const legacy = (plan, hw, tag) => b32(Buffer.concat([Buffer.from([plan, 0, 30, 0, 0, tag]), sha(hw).subarray(0, 4), Buffer.alloc(4, tag)]));
const day = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const kv = new Map(), gates = new Map();
const env = {
  ED25519_PRIVATE_KEY_HEX: privHex, MIGRATION_DEADLINE: day(60),
  LICENSE_KV: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => void kv.set(k, v) },
  MIGRATE_GATE: { idFromName: (n) => n, get: (id) => {
    if (!gates.has(id)) { const m = new Map(); gates.set(id, new mod.MigrateGate({ storage: { get: async (k) => m.get(k), put: async (k, v) => void m.set(k, v) } })); }
    return { fetch: (u, i) => gates.get(id).fetch(new Request(u, i)) }; } },
  ASSETS: { fetch: async () => new Response('', { status: 404 }) },
};
let ip = 0;
const call = async (body, path = '/api/migrate', e = env, addr) => {
  const r = await mod.default.fetch(new Request('https://getoutreachnest.com' + path, { method: 'POST', body: JSON.stringify(body), headers: { 'CF-Connecting-IP': addr || 'ip' + ip++ } }), e, { waitUntil() {} });
  return { status: r.status, ...(await r.json()) };
};
const allow = (k, plan, expires) => kv.set('mig:' + sha(k).toString('hex'), JSON.stringify({ plan, expires }));
const k1 = legacy(5, HW, 1); allow(k1, 'monthly', day(12));
let r = await call({ key: k1, hwid: HW });
ok(r.status === 200 && r.success && r.plan === 'monthly' && r.days === 12, 'listed key migrates with remaining days ' + JSON.stringify(r));
const raw = unb32(r.key || '');
ok(raw.length === 78 && raw.subarray(10, 14).equals(Buffer.alloc(4)), 'new key has no HMAC');
ok(verify(null, raw.subarray(0, 10), publicKey, raw.subarray(14, 78)), 'new key signature verifies with the new public key');
ok((await call({ key: k1, hwid: HW })).key === r.key, 'same PC gets the same key again');
ok((await call({ key: k1, hwid: HW2 })).status === 409, 'other PC refused');
ok((await call({ key: legacy(1, HW, 2), hwid: HW })).status === 403, 'unlisted (forged) key refused');
const k3 = legacy(5, HW, 3); allow(k3, 'annual', day(99));
ok((await call({ key: k3, hwid: HW })).status === 403, 'plan that does not match the key refused');
const k4 = legacy(5, HW, 4); allow(k4, 'monthly', day(-1));
ok((await call({ key: k4, hwid: HW })).status === 403, 'expired licence refused');
const k5 = legacy(1, HW, 5); allow(k5, 'annual', day(100));
const both = await Promise.all([call({ key: k5, hwid: HW }), call({ key: k5, hwid: HW })]);
ok(both[0].key && both[0].key === both[1].key, 'parallel retries give one key');
ok((await call({ key: 'junk!', hwid: HW })).status === 400, 'malformed input refused');
let last; for (let i = 0; i < 20; i++) last = await call({ key: k3, hwid: HW }, '/api/migrate', env, 'one');
ok(last.status === 429, 'rate limited');
ok((await call({ key: k1, hwid: HW }, '/api/migrate', { ...env, MIGRATION_DEADLINE: day(-2) })).status === 410, 'closed after deadline');
ok((await call({ key: k1, hwid: HW }, '/api/migrate', { ...env, ED25519_PRIVATE_KEY_HEX: '' })).status === 503, 'no signing key: fails closed');
ok((await call({ license_key: 'x', hwid: HW }, '/api/activate', { ...env, ED25519_PRIVATE_KEY_HEX: '' })).status === 503, 'activate without signing key: clear 503');
console.log(`license-migration: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
