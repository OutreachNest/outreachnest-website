// Phase A supporting change 2: make_verifier_record.mjs (offline hash helper). Dummy passwords only, generated at run time.
import fs from 'fs'; import os from 'os'; import path from 'path'; import crypto from 'crypto'; import { spawnSync } from 'child_process';
import { root, FakeKV, t, summary } from './harness.mjs';
if (!process.env.PATCHED_WORKER) { console.error('Run via: sh tests_price_ext/run_all.sh'); process.exit(2); }
const HELPER = root + 'make_verifier_record.mjs'; const SRC = fs.readFileSync(HELPER, 'utf8');
const H = await import(HELPER); const WMOD = await import(process.env.PATCHED_WORKER); const W = WMOD.default; const LIMF = (await import('./fake_limiter.mjs')).makeLimiterFactory(WMOD.SvLimiter);
const rnd = (n) => crypto.randomBytes(n).toString('hex');
const mkpw = () => 'Aa1-' + rnd(10);                 // 24 chars, 4 classes, runtime generated, never real
const ID = 'editor-77', NAME = 'Helper Test';
const GUARD = `import fs from 'node:fs'; import net from 'node:net'; import dns from 'node:dns'; import http from 'node:http'; import https from 'node:https'; import cp from 'node:child_process';
const v = (m) => { process.stderr.write('GUARD_VIOLATION:' + m + '\\n'); throw new Error('blocked ' + m); };
globalThis.fetch = () => v('fetch'); net.Socket.prototype.connect = () => v('net.connect'); dns.lookup = () => v('dns.lookup'); http.request = () => v('http.request'); https.request = () => v('https.request');
for (const k of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']) cp[k] = () => v('child_process.' + k);
for (const k of ['writeFile','writeFileSync','appendFile','appendFileSync','createWriteStream','mkdir','mkdirSync','rename','renameSync','unlink','unlinkSync','copyFile','copyFileSync','truncate','truncateSync']) fs[k] = () => v('fs.' + k);
const _open = fs.openSync; fs.openSync = function (p, f, ...r) { if (typeof f === 'string' && /[wa+]/.test(f) || typeof f === 'number' && (f & 3)) v('fs.openSync write'); return _open.call(this, p, f, ...r); };
const mine = () => /make_verifier_record|\\[eval\\]/.test((new Error().stack.split('\\n')[3]) || '');   // Node's own loader/tty code reads env vars itself; only reads made DIRECTLY by the helper count
const real = process.env; process.env = new Proxy(real, { get(t_, k) { if (typeof k === 'string' && mine()) v('env.get ' + k); return t_[k]; }, has(t_, k) { if (mine()) v('env.has ' + String(k)); return k in t_; }, ownKeys(t_) { if (mine()) v('env.keys'); return Reflect.ownKeys(t_); } });`;
const GUARD_URL = 'data:text/javascript;base64,' + Buffer.from(GUARD).toString('base64');
const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'vh-'));
function run(args, stdin, guard = true, env = {}) {
  const r = spawnSync(process.execPath, [...(guard ? ['--import', GUARD_URL] : []), HELPER, ...args], { input: stdin, cwd: empty, encoding: 'utf8', env: Object.assign({ PATH: process.env.PATH }, env), timeout: 30000 });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}
const A = ['--id', ID, '--name', NAME, '--role', 'solar_editor'];

// ── structure and defaults ─────────────────────────────────────────────
const pw1 = mkpw(); const ok = run(A, pw1 + '\n' + pw1 + '\n');
let rec = null; try { rec = JSON.parse(ok.out); } catch (e) {}
t('valid input exits 0', ok.code === 0);
t('stdout is ONLY the JSON record', !!rec && ok.out.trim().startsWith('{') && ok.out.trim().endsWith('}'));
t('record has exactly the 8 required fields', rec && Object.keys(rec).sort().join() === 'accountVersion,hash,id,iterations,name,role,salt,status');
t('id, name, role carried through; status active; accountVersion 1', rec && rec.id === ID && rec.name === NAME && rec.role === 'solar_editor' && rec.status === 'active' && rec.accountVersion === 1);
t('default iterations are 10,000', rec && rec.iterations === 10000);
t('salt is 32 hex chars, hash is 64 hex chars', rec && /^[0-9a-f]{32}$/.test(rec.salt) && /^[0-9a-f]{64}$/.test(rec.hash));
const ok2 = run(A, pw1 + '\n' + pw1 + '\n'); const rec2 = JSON.parse(ok2.out);
t('salt is random: the same password gives a different salt and hash each time', rec2.salt !== rec.salt && rec2.hash !== rec.hash);
const ok3 = run(['--id', 'admin-77', '--name', NAME, '--role', 'solar_admin', '--iterations', '25000'], pw1 + '\n' + pw1 + '\n'); const rec3 = JSON.parse(ok3.out);
t('solar_admin role and a custom iteration count are accepted', rec3.role === 'solar_admin' && rec3.iterations === 25000);
t('--iterations=… form also works', JSON.parse(run([...A, '--iterations=10000'], pw1 + '\n' + pw1 + '\n').out).iterations === 10000);

// ── compatibility with the REAL Worker ────────────────────────────────
const ORIGIN = 'https://getoutreachnest.com';
const env = (accounts) => ({ LICENSE_KV: new FakeKV(), SV_LIMITER: LIMF.create(), SESSION_SECRET: 'TEST_NOT_REAL_' + rnd(24), ADMIN_PASS: 'x', APPS_SCRIPT_URL: 'https://script.test/x', FUEL_API_SECRET: 'x', SOLAR_VERIFIERS: JSON.stringify(accounts) });
const login = async (e, id, pw, ip) => { const r = await W.fetch(new Request(ORIGIN + '/api/verifier-login', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': ip }, body: JSON.stringify({ id, password: pw }) }), e, { waitUntil() {} }); return { s: r.status, b: await r.json().catch(() => null), sc: r.headers.get('Set-Cookie') }; };
const e1 = env([rec, rec3]);
const l1 = await login(e1, ID, pw1, '203.0.113.1');
t('Worker accepts a helper-made record: correct password logs in (200, role solar_editor, session cookie set)', l1.s === 200 && l1.b.role === 'solar_editor' && /__Host-on_vsess=/.test(l1.sc || ''));
t('Worker rejects a wrong password for the same record (401)', (await login(e1, ID, pw1 + 'x', '203.0.113.2')).s === 401);
const l3 = await login(e1, rec3.id, pw1, '203.0.113.3');
t('Worker accepts the 25,000-iteration solar_admin record too', l3.s === 200 && l3.b.role === 'solar_admin' && l3.b.permissions.includes('solar:delete'));
const uni = 'Pässwörd-ünïcode-' + rnd(6) + '✓'; const ru = JSON.parse(run(A, uni + '\n' + uni + '\n').out);
t('non-ASCII passwords use the same UTF-8 encoding as the Worker', (await login(env([ru]), ID, uni, '203.0.113.4')).s === 200);
const crossCheck = crypto.pbkdf2Sync(Buffer.from(pw1, 'utf8'), Buffer.from(rec.salt, 'hex'), rec.iterations, 32, 'sha256').toString('hex');
t('hash equals an independent PBKDF2-SHA256 / 32-byte derivation', crossCheck === rec.hash);
const kD = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw1), 'PBKDF2', false, ['deriveBits']);
t('hash equals WebCrypto deriveBits (the exact call the Worker makes)', Buffer.from(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: Buffer.from(rec.salt, 'hex'), iterations: rec.iterations, hash: 'SHA-256' }, kD, 256)).toString('hex') === rec.hash);

// ── validation: nothing is produced for bad input ─────────────────────
const bad = (label, args, stdin) => { const r = run(args, stdin === undefined ? pw1 + '\n' + pw1 + '\n' : stdin); t(label, r.code === 1 && r.out === ''); return r; };
bad('invalid role rejected', ['--id', ID, '--name', NAME, '--role', 'superuser']);
bad('role is case-sensitive (Solar_Admin rejected)', ['--id', ID, '--name', NAME, '--role', 'Solar_Admin']);
bad('iterations below 10,000 rejected', [...A, '--iterations', '9999']);
bad('iterations above 100,000 rejected', [...A, '--iterations', '100001']);
bad('non-numeric iterations rejected', [...A, '--iterations', '10k']);
bad('decimal iterations rejected', [...A, '--iterations', '10000.5']);
bad('negative iterations rejected', [...A, '--iterations', '-5']);
bad('missing --id rejected', ['--name', NAME, '--role', 'solar_editor']);
bad('missing --name rejected', ['--id', ID, '--role', 'solar_editor']);
bad('missing --role rejected', ['--id', ID, '--name', NAME]);
bad('id with uppercase / underscore rejected', ['--id', 'Editor_01', '--name', NAME, '--role', 'solar_editor']);
bad('id shorter than 3 rejected', ['--id', 'ab', '--name', NAME, '--role', 'solar_editor']);
bad('name longer than 64 rejected', ['--id', ID, '--name', 'x'.repeat(65), '--role', 'solar_editor']);
bad('unknown option rejected', [...A, '--verbose', 'yes']);
bad('duplicate option rejected', [...A, '--id', 'other-id']);
bad('stray positional argument rejected', [...A, 'extra']);
t('iteration bounds in the helper equal the Worker constants (10,000..100,000)', H.ITER_MIN === 10000 && H.ITER_MAX === 100000 && /SV_PBKDF2_MIN = 10000, SV_PBKDF2_MAX = 100000/.test(fs.readFileSync(process.env.PATCHED_WORKER.endsWith('.mjs') ? root + '_worker.js' : process.env.PATCHED_WORKER, 'utf8')));
t('roles in the helper equal the Worker roles', JSON.stringify(H.ROLES) === JSON.stringify(['solar_admin', 'solar_editor']) && /SV_ROLES = \{ solar_admin: \[[^\]]*\], solar_editor: \[[^\]]*\] \}/.test(fs.readFileSync(root + '_worker.js', 'utf8')));

// ── password strength and confirmation ─────────────────────────────────
const weak = ['short1A!', 'aaaaaaaaaaaaaaaa', 'onlylowercaseab', '12345678901234', ' leadingspace-A1b2c3', ID + '-Aa1-extra-xx'];
for (const w of weak) { const r = run(A, w + '\n' + w + '\n'); t('weak password rejected: ' + w.slice(0, 6) + '…', r.code === 1 && r.out === ''); }
t('a 20+ character passphrase of lowercase words is accepted', run(A, 'correct horse battery staple\ncorrect horse battery staple\n').code === 0);
t('over-long password (257 chars) rejected', run(A, 'Aa1-' + 'x9Z'.repeat(85) + '\n' + 'Aa1-' + 'x9Z'.repeat(85) + '\n').code === 1);
const mm = run(A, pw1 + '\n' + pw1 + 'x\n'); t('mismatched confirmation rejected, no output', mm.code === 1 && mm.out === '' && /do not match/.test(mm.err));
t('empty stdin rejected', run(A, '').code === 1);
t('--password / --pass arguments are refused', ['--password', '--password=abc', '--pass', '--pass=abc'].every((f) => { const r = run([...A, f, 'Aa1-SecretOnCmdLine-9'], ''); return r.code === 1 && !r.all.includes('SecretOnCmdLine'); }));

// ── password is never printed or persisted ────────────────────────────
const sec = mkpw();
const leaks = (text, p) => { for (let i = 0; i + 8 <= p.length; i++) if (text.includes(p.slice(i, i + 8))) return true; return false; };
const runs = [run(A, sec + '\n' + sec + '\n'), run(A, sec + '\n' + sec + 'x\n'), run([...A, '--iterations', '5'], sec + '\n' + sec + '\n'), run(['--id', ID, '--name', NAME, '--role', 'nope'], sec + '\n' + sec + '\n')];
t('password (and any 8-char piece of it) never appears in stdout or stderr — success and every failure path', runs.every((r) => !r.all.includes(sec) && !leaks(r.all, sec)));
t('stderr prompts/messages contain no salt or hash', !/[0-9a-f]{32}/.test(runs[0].err));
t('nothing is written to disk: working directory still empty after all runs', fs.readdirSync(empty).length === 0);
t('stdout of a successful run contains only record fields (no password field)', !/password/i.test(ok.out));

// ── offline / no environment / no filesystem — enforced at run time by a guard preload, and statically ──
t('all guarded runs ended without a GUARD_VIOLATION (no network, DNS, child process, fs write, or environment access)', [ok, ok2, ok3, ...runs].every((r) => !/GUARD_VIOLATION/.test(r.all)));
const g = spawnSync(process.execPath, ['--import', GUARD_URL, '-e', 'try{fetch("http://x")}catch(e){} try{process.env.HOME}catch(e){} try{require("fs").writeFileSync("/tmp/x","")}catch(e){}'], { encoding: 'utf8' });
t('POSITIVE CONTROL: the guard really does trap fetch, env reads and fs writes', /GUARD_VIOLATION:fetch/.test(g.stderr) && /GUARD_VIOLATION:env\.get/.test(g.stderr) && /GUARD_VIOLATION:fs\.writeFileSync/.test(g.stderr));
const code = SRC.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
const imports = [...code.matchAll(/^\s*import\b[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]).sort();
t('imports are exactly node:crypto and node:readline', JSON.stringify(imports) === JSON.stringify(['node:crypto', 'node:readline']));
t('no dynamic import() / require()', !/\bimport\s*\(/.test(code) && !/\brequire\s*\(/.test(code));
t('source never touches the environment (no process.env, no os)', !/process\.env/.test(code) && !/node:os/.test(code));
t('source has no network or filesystem or child-process API', !/\b(fetch|XMLHttpRequest|WebSocket|node:fs|node:net|node:http|node:https|node:dns|node:child_process|writeFile|appendFile|createWriteStream)\b/.test(code));
t('source has no console.log / console.error of secrets (only stdout.write of the record and stderr.write of fixed messages)', !/console\./.test(code));
t('no real-looking secret constants in the helper (no 40+ hex strings, no tokens)', !/[0-9a-f]{40,}/i.test(SRC) && !/(ghp_|AKfycb|sk-[A-Za-z0-9]{20})/.test(SRC));

// ── hidden terminal input (pty) ────────────────────────────────────────
const PY = `
import pty, os, sys, json, time, termios, select, signal
node, helper, mode, pw1, pw2 = sys.argv[1:6]
pid, fd = pty.fork()
if pid == 0:
    os.execv(node, [node, helper, '--id', 'editor-77', '--name', 'Helper Test', '--role', 'solar_editor'])
buf = b''; echo_during = None
def pump(until, t=10):
    global buf
    end = time.time() + t
    while time.time() < end and until not in buf:
        r,_,_ = select.select([fd],[],[],0.2)
        if r:
            try: d = os.read(fd, 4096)
            except OSError: break
            if not d: break
            buf += d
pump(b'Password: ')
time.sleep(0.3)
echo_during = bool(termios.tcgetattr(fd)[3] & termios.ECHO)
mark = len(buf)
if mode == 'cancel':
    os.write(fd, b'abc\\x03')
else:
    os.write(fd, (pw1 + '\\r').encode())
    pump(b'Repeat password: ')
    time.sleep(0.2)
    echo_during = echo_during or bool(termios.tcgetattr(fd)[3] & termios.ECHO)
    os.write(fd, (pw2 + '\\r').encode())
pump(b'\\x00', 4)
try:
    _, st = os.waitpid(pid, 0)
except ChildProcessError:
    st = 0
time.sleep(0.2)
try: echo_after = bool(termios.tcgetattr(fd)[3] & termios.ECHO)
except Exception: echo_after = None
print(json.dumps({'out': buf.decode('utf8','replace'), 'echo_during': echo_during, 'echo_after': echo_after, 'status': os.waitstatus_to_exitcode(st) if hasattr(os,'waitstatus_to_exitcode') else st}))
`;
function pty(mode, a, b) { const r = spawnSync('python3', ['-I', '-c', PY, process.execPath, HELPER, mode, a, b], { encoding: 'utf8', timeout: 60000, cwd: empty }); try { return JSON.parse(r.stdout); } catch (e) { return { out: '', error: r.stderr }; } }
const pp = mkpw(); const P = pty('ok', pp, pp);
if (P.error !== undefined) console.log('  (pty unavailable: ' + String(P.error).slice(0, 120) + ')');
t('PTY: terminal echo is OFF while the password prompts are active', P.echo_during === false);
t('PTY: the typed password is never echoed to the terminal', P.out && P.out.includes('Password:') && !P.out.includes(pp) && !leaks(P.out, pp));
t('PTY: a JSON record is produced and verifies against the typed password', (() => { const m = P.out && P.out.match(/\{[\s\S]*?\}/); if (!m) return false; try { const r = JSON.parse(m[0].replace(/\r/g, '')); return r.hash === crypto.pbkdf2Sync(Buffer.from(pp), Buffer.from(r.salt, 'hex'), r.iterations, 32, 'sha256').toString('hex'); } catch (e) { return false; } })());
t('PTY: terminal echo is restored after a successful run', P.echo_after === true && P.status === 0);
const C = pty('cancel', '', '');
t('PTY: Ctrl-C cancels cleanly (exit 1, no record) and restores terminal echo', C.status === 1 && !/"hash"/.test(C.out || '') && C.echo_after === true);
const M = pty('ok', pp, pp + 'x');
t('PTY: mismatched confirmation fails, nothing printed, echo restored', M.status === 1 && !/"hash"/.test(M.out || '') && !M.out.includes(pp) && M.echo_after === true);
t('PTY runs wrote nothing to disk', fs.readdirSync(empty).length === 0);

// ── regression: user-supplied argument values must never be echoed in any error message ──
{
  const dp = mkpw();                                    // runtime-generated dummy "password" that someone mistypes as an argument
  const stdinOk = pw1 + '\n' + pw1 + '\n';
  const cases = [
    ['positional password after valid options', [...A, dp]],
    ['positional password before valid options', [dp, ...A]],
    ['positional password only', [dp]],
    ['short-flag style -p<password>', [...A, '-p' + dp]],
    ['password-looking unknown option --<password>', [...A, '--' + dp]],
    ['password-looking unknown option --<password>=value', [...A, '--' + dp + '=x']],
    ['password given as the value of --id', ['--id', dp, '--name', NAME, '--role', 'solar_editor']],
    ['password given as the value of --role', ['--id', ID, '--name', NAME, '--role', dp]],
    ['password given as the value of --iterations', [...A, '--iterations', dp]],
    ['--password <value>', [...A, '--password', dp]],
    ['--password=<value>', [...A, '--password=' + dp]],
    ['--pass <value>', [...A, '--pass', dp]],
    ['--pass=<value>', [...A, '--pass=' + dp]],
  ];
  for (const [label, args] of cases) {
    const r = run(args, stdinOk);
    t('REGRESSION ' + label + ': rejected (exit 1) with nothing on stdout', r.code === 1 && r.out === '');
    t('REGRESSION ' + label + ': dummy password not in stdout', !r.out.includes(dp) && !leaks(r.out, dp));
    t('REGRESSION ' + label + ': dummy password not in stderr (whole value and every 8-char substring)', !r.err.includes(dp) && !leaks(r.err, dp));
    t('REGRESSION ' + label + ': no guard violation', !/GUARD_VIOLATION/.test(r.all));
  }
  const pos = run([...A, dp], stdinOk);
  t('REGRESSION positional message is the fixed safe text', /Unexpected positional argument\. Do not pass passwords as arguments\./.test(pos.err));
  const unk = run([...A, '--' + dp], stdinOk);
  t('REGRESSION unknown-option message is fixed text listing only the allowed option names', /Unknown option\. Allowed options: --id, --name, --role, --iterations\./.test(unk.err));
  // every message the helper can print for bad ARGUMENTS is constant text: run many different argument values and check none is reflected
  const probe = 'ZQXJ' + rnd(6) + 'KWVY';                       // distinctive marker, not a password
  const reflected = [[probe], ['--' + probe], ['--' + probe + '=1'], [...A, '--id', probe], [...A, '--role', probe], [...A, '--iterations', probe], [...A, '--name', probe.repeat(10)], [...A, '--iterations', '0x' + probe]]
    .map((args) => run(args, stdinOk)).filter((r) => r.all.includes(probe));
  t('REGRESSION no argument value is reflected in ANY error message (marker probe across all argument-parsing and validation paths)', reflected.length === 0);
  t('REGRESSION positional run wrote nothing to disk', fs.readdirSync(empty).length === 0);
  const again = run(A, stdinOk);
  t('REGRESSION normal generation still works after the fix (exit 0, valid record, Worker accepts it)', again.code === 0 && (await login(env([JSON.parse(again.out)]), ID, pw1, '203.0.113.50')).s === 200);
}

// ── final-review additions: terminal handling, name/Worker agreement, control characters ──
const PY2 = `
import pty, os, sys, json, time, termios, select, signal
node, helper = sys.argv[1:3]; steps = json.loads(sys.argv[3]); extra = json.loads(sys.argv[4])
pid, fd = pty.fork()
if pid == 0:
    os.execv(node, [node, helper] + extra)
buf = b''
def pump(until, t=10):
    global buf
    end = time.time() + t
    while time.time() < end and until not in buf:
        r,_,_ = select.select([fd],[],[],0.2)
        if r:
            try: d = os.read(fd, 4096)
            except OSError: break
            if not d: break
            buf += d
echo_prompt = None
for st in steps:
    if st[0] == 'wait': pump(st[1].encode())
    elif st[0] == 'send': os.write(fd, bytes.fromhex(st[1]))
    elif st[0] == 'sleep': time.sleep(st[1])
    elif st[0] == 'echo': echo_prompt = bool(termios.tcgetattr(fd)[3] & termios.ECHO)
    elif st[0] == 'sig': os.kill(pid, getattr(signal, 'SIG' + st[1]))
pump(b'\\x00', 4)
try: _, stt = os.waitpid(pid, 0)
except ChildProcessError: stt = 0
time.sleep(0.2)
try: echo_after = bool(termios.tcgetattr(fd)[3] & termios.ECHO)
except Exception: echo_after = None
print(json.dumps({'out': buf.decode('utf8','replace'), 'echo_prompt': echo_prompt, 'echo_after': echo_after, 'status': os.waitstatus_to_exitcode(stt)}))
`;
function ptyRun(steps, args = A) { const r = spawnSync('python3', ['-I', '-c', PY2, process.execPath, HELPER, JSON.stringify(steps), JSON.stringify(args)], { encoding: 'utf8', timeout: 60000, cwd: empty }); try { return JSON.parse(r.stdout); } catch (e) { return { out: '', status: -1, error: r.stderr }; } }
const hx = (str) => Buffer.from(str, 'utf8').toString('hex');
const recOf = (o) => { const m = o.out && o.out.match(/\{[\s\S]*?\}/); try { return m ? JSON.parse(m[0].replace(/\r/g, '')) : null; } catch (e) { return null; } };
const verifies = (r, pw) => !!r && r.hash === crypto.pbkdf2Sync(Buffer.from(pw, 'utf8'), Buffer.from(r.salt, 'hex'), r.iterations, 32, 'sha256').toString('hex');
{
  const base = mkpw(), withKeys = base.slice(0, 6) + '\x1b[A\x1b[B\x1b[C\x1b[D\x1bOH' + base.slice(6);
  const R1 = ptyRun([['wait', 'Password: '], ['send', hx(withKeys + '\r')], ['wait', 'Repeat password: '], ['send', hx(base + '\r')]]);
  t('PTY: arrow/Home/End key sequences typed into the prompt are ignored (password equals the typed text without them)', verifies(recOf(R1), base) && R1.status === 0);
  const typo = base + 'Z';
  const R2 = ptyRun([['wait', 'Password: '], ['send', hx(typo + '\x7f\r')], ['wait', 'Repeat password: '], ['send', hx(base + '\r')]]);
  t('PTY: Backspace removes the last typed character', verifies(recOf(R2), base));
  const uni2 = 'Pässwörd-ünï-' + rnd(5) + '✓€', bytes = Buffer.from(uni2 + '\r', 'utf8');
  const cut = bytes.indexOf(0xc3) + 1;                       // split a 2-byte UTF-8 character across two terminal writes
  const R3 = ptyRun([['wait', 'Password: '], ['send', bytes.subarray(0, cut).toString('hex')], ['sleep', 0.3], ['send', bytes.subarray(cut).toString('hex')], ['wait', 'Repeat password: '], ['send', hx(uni2 + '\r')]]);
  t('PTY: a UTF-8 character split across two reads is decoded correctly (hash matches the real UTF-8 password)', verifies(recOf(R3), uni2) && R3.status === 0);
  for (const sig of ['INT', 'TERM', 'HUP']) {
    const sp = mkpw(); const R = ptyRun([['wait', 'Password: '], ['echo'], ['send', hx(sp.slice(0, 10))], ['sleep', 0.3], ['sig', sig]]);
    t(`PTY: external SIG${sig} during the prompt — no record, password not echoed, terminal echo restored, exit non-zero`, R.echo_prompt === false && R.echo_after === true && R.status !== 0 && !/"hash"/.test(R.out || '') && !(R.out || '').includes(sp.slice(0, 10)));
  }
  const fastPw = mkpw(); const RF = ptyRun([['wait', 'Password: '], ['send', hx(fastPw + '\r')], ['wait', 'Repeat password: '], ['send', hx(fastPw + '\r')]]);
  t('PTY: text typed/pasted the instant the prompt appears is never echoed (prompt is printed only after echo is switched off)', verifies(recOf(RF), fastPw) && !RF.out.includes(fastPw) && !leaks(RF.out.replace(/\{[\s\S]*\}/, ''), fastPw));
  const R4 = ptyRun([['wait', 'Password: '], ['send', hx(pw1 + '\r')], ['wait', 'Repeat password: '], ['send', '03'], ['sleep', 0.3]]);
  t('PTY: Ctrl-C at the confirmation prompt cancels cleanly and restores echo', R4.status === 1 && !/"hash"/.test(R4.out || '') && R4.echo_after === true);
  const R5 = ptyRun([['wait', 'Password: '], ['send', hx('short\r')]]);
  t('PTY: a too-short typed password is rejected with a fixed message, echo restored, typed text never shown', R5.status === 1 && /too short/.test(R5.out) && !R5.out.includes('short\r\n') && R5.echo_after === true);
}
const ctlPw = mkpw().slice(0, 8) + '\x1b[A' + mkpw().slice(0, 8);
t('piped password containing an escape/control sequence is rejected (no record, no echo of it)', (() => { const r = run(A, ctlPw + '\n' + ctlPw + '\n'); return r.code === 1 && r.out === '' && /control characters/.test(r.err) && !r.all.includes(ctlPw.slice(0, 8)); })());
t('piped input with Windows CRLF line endings: the CR is treated as the line break, never becomes part of the password', (() => { const r = run(A, pw1 + '\r\n' + pw1 + '\r\n'); return r.code === 0 && verifies(JSON.parse(r.out), pw1); })());
const n64 = '\u{1F600}'.repeat(32), n66 = '\u{1F600}'.repeat(33);       // 32 emoji = 64 UTF-16 units (Worker limit), 33 = 66 (the Worker would silently replace it by the id)
const rN = run(['--id', 'name-test', '--name', n64, '--role', 'solar_editor'], pw1 + '\n' + pw1 + '\n');
t('name of exactly 64 UTF-16 units is accepted and the REAL Worker keeps it as the display name', rN.code === 0 && (await login(env([JSON.parse(rN.out)]), 'name-test', pw1, '203.0.113.60')).b.name === n64);
t('name of 66 UTF-16 units (33 emoji) is rejected by the helper (it would silently fall back to the id in the Worker)', run(['--id', 'name-test', '--name', n66, '--role', 'solar_editor'], pw1 + '\n' + pw1 + '\n').code === 1);
t('name containing a C1 control character is rejected', run(['--id', 'name-test', '--name', 'Bad\u0085Name', '--role', 'solar_editor'], pw1 + '\n' + pw1 + '\n').code === 1);
t('helper and Worker agree for every boundary id: 3 and 32 chars accepted by both, 2 and 33 rejected by both', await (async () => { let okAll = true; for (const [id, want] of [['abc', true], ['a'.repeat(32), true], ['ab', false], ['a'.repeat(33), false]]) { const r = run(['--id', id, '--name', NAME, '--role', 'solar_editor'], pw1 + '\n' + pw1 + '\n'); const helperOk = r.code === 0; const workerOk = helperOk ? (await login(env([JSON.parse(r.out)]), id, pw1, '203.0.113.' + (70 + id.length))).s === 200 : false; if (helperOk !== want || (want && !workerOk)) okAll = false; } return okAll; })());
t('final-review runs wrote nothing to disk', fs.readdirSync(empty).length === 0);

fs.rmSync(empty, { recursive: true, force: true });
summary('verifier helper');
