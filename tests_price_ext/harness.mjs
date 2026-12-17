import fs from 'fs'; import vm from 'vm';
export const root = new URL('..', import.meta.url).pathname;
export function loadBlock(file = root + '_worker.js') {
  const src = fs.readFileSync(file, 'utf8');
  const a = src.indexOf('// ==== PRICE_EXT BEGIN'), b = src.indexOf('// ==== PRICE_EXT END ====');
  if (a < 0 || b < 0) throw new Error('block markers missing');
  const code = src.slice(a, b) + '\nreturn {pxSameOrigin,parseFredBrentCsv,parseEiaBrentJson,validBrentRows,brentFreshness,mergeBrentHistory,fetchBrentRows,refreshBrent,brentApiPayload,validateLpgConsumerEntry,mergeLpgConsumerHistory};';
  return new Function('AbortSignal', 'Response', 'console', code)(AbortSignal, Response, console);
}
export class FakeKV { constructor(){this.m=new Map();this.puts=[];}
  async get(k){return this.m.has(k)?this.m.get(k):null;} async put(k,v){this.m.set(k,v);this.puts.push(k);} async delete(k){this.m.delete(k);} }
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
  return r;
};
