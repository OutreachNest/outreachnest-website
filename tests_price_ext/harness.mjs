import fs from 'fs'; import vm from 'vm';
export const root = new URL('..', import.meta.url).pathname;
export function loadBlock(file = root + '_worker.js') {
  const src = fs.readFileSync(file, 'utf8');
  const a = src.indexOf('// ==== PRICE_EXT BEGIN'), b = src.indexOf('// ==== PRICE_EXT END ====');
  if (a < 0 || b < 0) throw new Error('block markers missing');
  const code = src.slice(a, b) + '\nreturn {pxSameOrigin,parseFredBrentCsv,parseBrentMirrorCsv,parseEiaBrentJson,validBrentRows,brentFreshness,mergeBrentHistory,fetchBrentRows,refreshBrent,brentApiPayload,validateLpgConsumerEntry,mergeLpgConsumerHistory};';
  return new Function('AbortSignal', 'Response', 'console', code)(AbortSignal, Response, console);
}
export class FakeKV { constructor(){this.m=new Map();this.puts=[];}
  async get(k){return this.m.has(k)?this.m.get(k):null;} async put(k,v){this.m.set(k,v);this.puts.push(k);} async delete(k){this.m.delete(k);} }
// Fake "Brent" tab: upsert never overwrites a date; brent-read returns what is stored. reset() = a new empty Sheet.
export function fakeSheet() { const rows = new Map(); const ok = j => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => j });
  const f = (u, o) => { const b = JSON.parse(o.body);
    if (b.action === 'brent-read') return ok({ ok: true, action: 'brent-read', rows: [...rows.values()] });
    return ok({ ok: true, results: b.rows.map(r => { const had = rows.get(r.date); if (!had) rows.set(r.date, r); return { date: r.date, status: !had ? 'inserted' : had.price === r.price ? 'unchanged' : 'conflict' }; }) }); };
  f.rows = rows; f.reset = () => rows.clear(); return f; }
// Reviewed Sheet-first change: Code.gs gains only the read-only brent-read route + handler; strip them so every other line stays byte-compared.
export const stripBrentRead = s => s.replace(/  if \(sh\.getLastRow\(\) > 2\) sh\.getRange[^\n]*newest date on top\n/, '').replace(/    if \(body\.action === 'brent-read'\)[^\n]*\n/, '').replace(/\/\*\* Read-only: returns the "Brent" tab rows[\s\S]*?\n}\n\n(?=\/\*\* body\.record)/, '');
// Reviewed addition: the self-contained Solar Market script is stripped so the rest of market.html stays byte-compared.
export const stripSolarMarket = s => s.replace(/<!-- SOLAR_MARKET BEGIN -->\n[\s\S]*?<!-- SOLAR_MARKET END -->\n/, '');
// Reviewed additions: the append-only Solar Market Apps Script routes/block, and the range box + daily-rates link on the board.
export const stripSolarCode = s => s.replace(/    if \(body\.action === 'solar-market-[^\n]*\n/g, '').replace(/\n\/\/ ==== SOLAR_MARKET BEGIN[\s\S]*?\/\/ ==== SOLAR_MARKET END ====\n/, '');
export const stripSolarLink = s => s.replace(/      <div id="sm-range"><\/div>\n      <a id="se-daily-link"[\s\S]*?<\/a>\n/, '');
let pass=0, fail=0; const failures=[];
export function t(name, cond){ if(cond){pass++;} else {fail++;failures.push(name);console.log('  FAIL:',name);} }
export function summary(label){ console.log(`${label}: ${pass} passed, ${fail} failed`); if(fail){console.log(failures.join('\n'));process.exit(1);} }

// Reviewed fuel fix (17 Dec 2026): strips the effective-date guard + its in-place edits so other fuel lines stay byte-compared.
export const stripFuelFix = s => {
  let r = s.replace(/\/\/ ==== OGRA_MONITOR BEGIN[\s\S]*?\/\/ ==== OGRA_MONITOR END ====\n\n\n/, '');
  r = r.replace(/\/\/ ==== FUEL_EFFECTIVE_GUARD BEGIN[\s\S]*?\/\/ ==== FUEL_EFFECTIVE_GUARD END ====\n\n/, '');
  // OGRA monitor hooks (reviewed 17 Dec 2026): reverse the four one-line insertions so every other line stays byte-compared
  r = r.split('FUEL_OGRA_NOTICES.concat(FUEL_DYNAMIC_NOTICES).find(').join('FUEL_OGRA_NOTICES.find(');
  r = r.replace("    // OGRA notification monitor: detects/validates official notices and alerts the owner; never publishes a price by itself.\n    ctx.waitUntil(ogmRun(env).catch(e => console.error('[ogm] cron error:', e && e.message)));\n", '');
  r = r.replace('    { const _ogm = await ogmRoute(request, url, env, ctx); if (_ogm) return _ogm; }   // OGRA monitor routes (/ogra-monitor, /api/ogra-monitor*)\n', '');
  r = r.replace('      await ogmLoadNotices(env);\n      const fuelRef', '      const fuelRef');
  const rev = (a, b) => { r = r.split(b).join(a); };
  rev("      const effective  = (petrolRow && petrolRow.effective_date)\n        ? String(petrolRow.effective_date).slice(0, 10)\n        : new Date().toISOString().slice(0, 10);", "      // No invented date: a missing/invalid effective_date is flagged (effectiveInferred) and handled by fuelApplyEffectiveGuard.\n      const srcEff     = (petrolRow && petrolRow.effective_date) ? pxIsoDate(String(petrolRow.effective_date).slice(0, 10)) : null;\n      const effective  = srcEff || fuelPktToday();");
  rev("          effective,\n          fetchedAt: Date.now(),\n          source: 'autoones.com',", "          effective,\n          ...(srcEff ? {} : { effectiveInferred: true }),\n          fetchedAt: Date.now(),\n          source: 'autoones.com',");
  rev("  // ── Both sources failed — keep existing KV record intact ─────────────────────\n  if (!result) return;\n", "  // ── Effective-date guard + OGRA authority (see FUEL_EFFECTIVE_GUARD). null = nothing safe to write this run. ──\n  result = await fuelApplyEffectiveGuard(result, env);\n  if (!result) return;   // both sources failed or the record is older than the stored one — keep existing records intact\n");
  rev("        const item = pending[i];\n        if (out.busy) { stillPending.push(item); continue; }   // do not hammer a busy Apps Script", "        let item = pending[i];\n        if (out.busy) { stillPending.push(item); continue; }   // do not hammer a busy Apps Script\n        item = await fuelApplyEffectiveGuard(item, env);       // a queued record that is now stale/superseded is corrected or dropped, never replayed as-is\n        if (!item) continue;");
  rev("    petrol: pick(result.petrolSource || result.source, result.petrolEffective || result.effective),\n    diesel: pick(result.dieselSource || result.source, result.dieselEffective || result.effective),", "    petrol: pick(result.petrolSource || result.source, result.petrolEffective || (result.effectiveInferred ? '' : result.effective)),\n    diesel: pick(result.dieselSource || result.source, result.dieselEffective || (result.effectiveInferred ? '' : result.effective)),");
  rev("      effective: (f === 'lpg' ? (t.lpgEffective || rm.effective) : (rm.effective || t[f + 'Effective'])) || null,", "      effective: fuelNormEffective(f === 'lpg' ? (t.lpgEffective || rm.effective) : (rm.effective || t[f + 'Effective'])) || null,");
  rev("      ...(f === 'lpg' ? { reference: rm.reference || t.lpgRef || null } : {}),\n    };\n", "      ...(f === 'lpg' ? { reference: rm.reference || t.lpgRef || null } : {}),\n    };\n    if ((f === 'petrol' || f === 'diesel') && meta[f].source === FUEL_OGRA_SOURCE) {\n      const n = FUEL_OGRA_NOTICES.find((x) => x.effective === meta[f].effective && x[f] === t[f]);\n      if (n) { meta[f].reference = n.ref; meta[f].sourceUrl = n.url; }\n    }\n");
  // Security hardening (17 Dec 2026): reverse the reviewed Data Bank / headers edits so every other line stays byte-compared
  r = r.replace(/\n\/\/ ==== SECURITY_HEADERS BEGIN[\s\S]*?\/\/ ==== SECURITY_HEADERS END ====\n/, '');
  r = r.split('\nconst __siteWorker = {\n').join('\nexport default {\n');
  r = r.split("        let storedHash = null;\n        try { storedHash = await env.LICENSE_KV.get(\"databank_admin_hash\"); } catch(e) {}\n        // SECURITY: the former built-in default password is gone. With no stored hash (or the old default hash) writes are refused.\n        if (!storedHash || storedHash === DEFAULT_ADMIN_HASH) {\n          return new Response('{\"error\":\"Data Bank admin password is not set. Sign in at /admin, then set it with POST /api/databank-change-password.\"}', { status: 403, headers: { \"Content-Type\": \"application/json\", \"Cache-Control\": \"no-store\" } });\n        }\n        const enc = new TextEncoder().encode(token);").join("        let storedHash = DEFAULT_ADMIN_HASH;\n        try { storedHash = await env.LICENSE_KV.get(\"databank_admin_hash\") || DEFAULT_ADMIN_HASH; } catch(e) {}\n        const enc = new TextEncoder().encode(token);");
  r = r.split("        let storedHash = null;\n        try { storedHash = await env.LICENSE_KV.get(\"databank_admin_hash\"); } catch(e) {}\n        if (!storedHash || storedHash === DEFAULT_ADMIN_HASH) {\n          // No real password yet: only the signed-in site admin (existing /admin session) may set the first one.\n          const denied = await requireFuelAdmin(request, url);\n          if (denied) return denied;\n        } else {\n          const enc = new TextEncoder().encode(currentToken);\n          const buf = await crypto.subtle.digest(\"SHA-256\", enc);\n          const hash = Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,\"0\")).join(\"\");\n          if (hash !== storedHash) {\n            return new Response('{\"error\":\"Current password is incorrect\"}', { status: 401, headers: { \"Content-Type\": \"application/json\", \"Access-Control-Allow-Origin\": \"*\" } });\n          }\n        }\n").join("        let storedHash = DEFAULT_ADMIN_HASH;\n        try { storedHash = await env.LICENSE_KV.get(\"databank_admin_hash\") || DEFAULT_ADMIN_HASH; } catch(e) {}\n        const enc = new TextEncoder().encode(currentToken);\n        const buf = await crypto.subtle.digest(\"SHA-256\", enc);\n        const hash = Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,\"0\")).join(\"\");\n        if (hash !== storedHash) {\n          return new Response('{\"error\":\"Current password is incorrect\"}', { status: 401, headers: { \"Content-Type\": \"application/json\", \"Access-Control-Allow-Origin\": \"*\" } });\n        }\n");
  r = r.split("        if (newHash === DEFAULT_ADMIN_HASH) {\n          return new Response('{\"error\":\"Choose a different password.\"}', { status: 400, headers: { \"Content-Type\": \"application/json\", \"Access-Control-Allow-Origin\": \"*\" } });\n        }\n").join('');
  // Windows-app settings feed (reviewed 18 Dec 2026): the new read-only /api/app-settings route, its block, and the one-line authenticated settings fetch
  r = r.replace(/\n\/\/ ==== APP_SETTINGS BEGIN[\s\S]*?\/\/ ==== APP_SETTINGS END ====\n/, '');
  r = r.replace(/    \/\/ GET \/api\/app-settings[\s\S]*?appSettingsRoute\(request, env, ctx\); }\n\n/, '');
  // Data Bank source (reviewed 17 Dec 2026): the new read-only /api/databank-data route and its block
  r = r.replace(/\n\/\/ ==== DATABANK_DATA BEGIN[\s\S]*?\/\/ ==== DATABANK_DATA END ====\n/, '');
  r = r.replace(/    \/\/ GET \/api\/databank-data[\s\S]*?return await databankData\(request, ctx\);\n    }\n\n/, '');
  return r;
};
