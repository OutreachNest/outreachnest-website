#!/usr/bin/env node
// make_verifier_record.mjs — OFFLINE helper: builds ONE account record for the Cloudflare `SOLAR_VERIFIERS` secret.
//
// Usage:   node make_verifier_record.mjs --id editor-01 --name "Full Name" --role solar_editor [--iterations 10000]
//          (the password is typed at a hidden prompt; it is NEVER taken from a command-line argument)
// Output:  exactly one JSON record on stdout (prompts and errors go to stderr). Combine records into a JSON array yourself.
//
// Guarantees (enforced by tests_price_ext/test_verifier_helper.mjs):
//   * only node:crypto and node:readline are imported; no network, no Cloudflare/KV, no filesystem access;
//   * the environment is never read; the plaintext password is never printed, logged or stored.
// Error messages never include any value the user typed (arguments or password): fixed text only.
// Contract copied from the Worker (_worker.js: svParseVerifiers / svPbkdf2): PBKDF2-SHA256, 256-bit output,
// UTF-8 password, random 16-byte salt (32 hex), iterations 10,000..100,000, id /^[a-z0-9-]{3,32}$/, name <= 64 chars.
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';

export const ROLES = ['solar_admin', 'solar_editor'];
export const ITER_MIN = 10000, ITER_MAX = 100000, ITER_DEFAULT = 10000;   // default stays low: Cloudflare plan is not verified
export const PW_MIN = 14, PW_MAX = 256;                                   // Worker login accepts at most 256 characters
const ID_RE = /^[a-z0-9-]{3,32}$/;

export class UsageError extends Error {}

export function parseArgs(argv) {
  const out = {}; const known = new Set(['id', 'name', 'role', 'iterations']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--password' || a.startsWith('--password=') || a === '--pass' || a.startsWith('--pass=')) throw new UsageError('The password cannot be given as an argument; you will be asked for it at a hidden prompt.');
    if (!a.startsWith('--')) throw new UsageError('Unexpected positional argument. Do not pass passwords as arguments.');
    let k = a.slice(2), v;
    const eq = k.indexOf('=');
    if (eq >= 0) { v = k.slice(eq + 1); k = k.slice(0, eq); } else { v = argv[++i]; }
    if (!known.has(k)) throw new UsageError('Unknown option. Allowed options: --id, --name, --role, --iterations. Do not pass passwords as arguments.');
    if (typeof v !== 'string' || v.startsWith('--')) throw new UsageError('Missing value for --' + k);
    if (Object.prototype.hasOwnProperty.call(out, k)) throw new UsageError('Duplicate option: --' + k);
    out[k] = v;
  }
  return out;
}

export function validateArgs(o) {
  for (const k of ['id', 'name', 'role']) if (typeof o[k] !== 'string' || o[k].length === 0) throw new UsageError('Missing required option: --' + k);
  if (!ID_RE.test(o.id)) throw new UsageError('--id must be 3-32 characters: lowercase letters, digits, hyphen.');
  const name = o.name.normalize('NFC').trim();
  if (name.length < 2 || name.length > 64 || /[\u0000-\u001f\u007f-\u009f]/.test(name)) throw new UsageError('--name must be 2-64 printable characters.');   // .length (UTF-16 units) = the Worker's own limit
  if (!ROLES.includes(o.role)) throw new UsageError('--role must be one of: ' + ROLES.join(', '));
  let iterations = ITER_DEFAULT;
  if (o.iterations !== undefined) {
    if (!/^[0-9]{1,7}$/.test(o.iterations)) throw new UsageError('--iterations must be a whole number.');
    iterations = Number(o.iterations);
  }
  if (iterations < ITER_MIN || iterations > ITER_MAX) throw new UsageError(`--iterations must be between ${ITER_MIN} and ${ITER_MAX}.`);
  return { id: o.id, name, role: o.role, iterations };
}

export function checkPassword(pw, id, name) {
  if (typeof pw !== 'string') throw new UsageError('No password received.');
  const n = [...pw].length;
  if (n < PW_MIN) throw new UsageError(`Password is too short (minimum ${PW_MIN} characters).`);
  if (pw.length > PW_MAX) throw new UsageError(`Password is too long (maximum ${PW_MAX} characters).`);
  if (/[\u0000-\u001f\u007f-\u009f]/.test(pw)) throw new UsageError('Password must not contain control characters or key sequences (arrow keys, Tab, Esc).');
  if (pw !== pw.trim()) throw new UsageError('Password must not start or end with whitespace.');
  if (new Set(pw).size < 6) throw new UsageError('Password is too repetitive (use at least 6 different characters).');
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (classes < 3 && n < 20) throw new UsageError('Use at least 3 of: lowercase, uppercase, digits, symbols — or a passphrase of 20+ characters.');
  const low = pw.toLowerCase();
  if (low.includes(id) || (name.length >= 4 && low.includes(name.toLowerCase()))) throw new UsageError('Password must not contain the account id or name.');
}

// Same bytes as the Worker: TextEncoder(UTF-8) password, 16 random salt bytes, PBKDF2-HMAC-SHA256, 32 bytes out.
export function buildRecord({ id, name, role, iterations }, password, salt = randomBytes(16)) {
  const hash = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, iterations, 32, 'sha256');
  return { id, name, role, status: 'active', accountVersion: 1, salt: salt.toString('hex'), iterations, hash: hash.toString('hex') };
}

// Hidden prompt. On a real terminal: raw mode, nothing is echoed. When stdin is piped (tests/automation): read lines silently.
function askHidden(question, input, errOut) {
  return new Promise((resolve, reject) => {
    if (input.isTTY) {
      const chars = []; let done = false, esc = 0; const dec = new TextDecoder('utf-8');
      const sigs = ['SIGINT', 'SIGTERM', 'SIGHUP'];
      const onSig = () => finish(reject, new UsageError('Interrupted.'));
      const restore = () => { try { input.setRawMode(false); } catch (e) {} input.pause(); input.removeListener('data', onData); for (const g of sigs) process.removeListener(g, onSig); };
      const finish = (fn, v) => { if (done) return; done = true; restore(); errOut.write('\n'); fn(v); };
      const onData = (buf) => {
        for (const ch of dec.decode(buf, { stream: true })) {
          if (esc === 1) { esc = ch === '[' ? 2 : ch === 'O' ? 3 : 0; continue; }          // ESC [ ... final / ESC O x: arrow keys etc. are ignored, never typed into the password
          if (esc === 2) { if (ch >= '@' && ch <= '~') esc = 0; continue; }
          if (esc === 3) { esc = 0; continue; }
          if (ch === '\u001b') { esc = 1; continue; }
          if (ch === '\r' || ch === '\n') return finish(resolve, chars.join(''));
          if (ch === '\u0003' || ch === '\u0004') return finish(reject, new UsageError('Cancelled.'));
          if (ch === '\u007f' || ch === '\b') chars.pop(); else if (ch >= ' ') chars.push(ch);
        }
      };
      for (const g of sigs) process.once(g, onSig);        // an external signal also restores the terminal before the process ends
      try { input.setRawMode(true); } catch (e) { for (const g of sigs) process.removeListener(g, onSig); return reject(new UsageError('Cannot switch the terminal to hidden input.')); }
      input.resume(); input.on('data', onData);
      errOut.write(question);              // prompt is shown only AFTER echo is off: anything typed or pasted at once can never be echoed
    } else {
      errOut.write(question);
      const rl = createInterface({ input, terminal: false }); let got = false;
      rl.once('line', (l) => { got = true; rl.close(); resolve(l); });
      rl.once('close', () => { if (!got) reject(new UsageError('No password received.')); });
    }
  });
}

export async function main(argv, io = { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr }) {
  try {
    const a = validateArgs(parseArgs(argv));
    io.stderr.write(`Creating a "${a.role}" record for "${a.id}" (${a.iterations} iterations). The password will not be shown.\n`);
    // piped stdin carries both lines, so one reader is shared
    let pw, again;
    if (io.stdin.isTTY) {
      pw = await askHidden('Password: ', io.stdin, io.stderr);
      checkPassword(pw, a.id, a.name);
      again = await askHidden('Repeat password: ', io.stdin, io.stderr);
    } else {
      const lines = await new Promise((res) => { const rl = createInterface({ input: io.stdin, terminal: false }); const L = []; rl.on('line', (l) => L.push(l)); rl.on('close', () => res(L)); });
      pw = lines[0]; again = lines[1];
    }
    checkPassword(pw, a.id, a.name);
    if (pw !== again) throw new UsageError('The two passwords do not match.');
    io.stdout.write(JSON.stringify(buildRecord(a, pw), null, 2) + '\n');
    pw = again = null;
    return 0;
  } catch (e) {
    io.stderr.write('Error: ' + (e instanceof UsageError ? e.message : 'unexpected failure (no details shown to protect secrets).') + '\n');
    return 1;
  }
}

if (process.argv[1] && process.argv[1].endsWith('make_verifier_record.mjs') && import.meta.url.endsWith('/make_verifier_record.mjs')) {
  process.exitCode = await main(process.argv.slice(2));
}
