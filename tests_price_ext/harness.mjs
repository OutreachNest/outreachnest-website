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
