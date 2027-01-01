'use strict';

/** THE VAULT (2026-12-21, person: "make anti bypass so no hacker or llm try to steal your data").
 *  What a model's tool call may never read, change or send, whatever the permission mode, a hook's "allow", the UI being
 *  absent or the wording used: LAIN's own keys, accounts, other sessions and request traces, and the machine's well-known
 *  credential stores. A refusal, never a question — a prompt injection must not get a "yes" by asking nicely.
 *  Three layers, because no single one is enough:
 *    1. every path a call names is checked, after following symlinks (a link in the project cannot point in);
 *    2. every string a call carries (a shell command too) is checked for those places, by their ~, $HOME and full forms;
 *    3. a live credential LAIN holds may never leave in a call (exfiltration) and is masked in every tool result.
 *  And the folder itself is closed to other users of this computer (lockHome).
 *  It is a guard on the model's tools, not a sandbox: what the person runs by hand is theirs. */

const fs = require('fs');
const os = require('os');
const path = require('path');

const WIN = process.platform === 'win32';

/** Inside LAIN's home: the stores that hold keys, other sessions' prompts or the phone's pairing secret.
 *  A name matches itself and anything starting with it (config.json.bak-…). Attachments, memory and projects stay readable. */
const LAIN_PRIVATE = ['credentials.json', 'accounts.json', 'accounts', 'fabric.json', 'config.json', 'secrets', 'sessions',
  'codex-chat', 'reqtrace', 'phone.key', 'phone.access', 'core.json', 'checkpoints'];
const LAIN_PRIVATE_EXT = /\.(sock|dpapi|key)$/i;

/** In the person's home: where other programs keep sign-ins, keys and browser data. */
const HOME_PRIVATE = ['.ssh', '.aws', '.gnupg', '.netrc', '.git-credentials', '.npmrc', '.pypirc', '.kube', '.docker/config.json',
  '.config/gh', '.config/gcloud', '.config/hub', '.codex/auth.json', '.claude/.credentials.json', '.gemini/oauth_creds.json',
  '.local/share/opencode/auth.json', '.local/share/keyrings', '.password-store', '.mozilla', '.config/google-chrome',
  '.config/chromium', '.config/BraveSoftware', '.config/microsoft-edge', '.thunderbird',
  'AppData/Roaming/Microsoft/Credentials', 'AppData/Roaming/Microsoft/Protect', 'AppData/Local/Microsoft/Credentials',
  'AppData/Local/Google/Chrome/User Data', 'AppData/Local/Microsoft/Edge/User Data', 'AppData/Roaming/Mozilla'];

function lainHome() { try { return require('./config').configDir(); } catch { return path.join(os.homedir(), '.lain'); } }

const slash = (s) => String(s).replace(/\\/g, '/');
const fold = (s) => (WIN ? slash(s).toLowerCase() : slash(s));

/** Every private place, as full paths (folded for comparison). */
function places({ home = os.homedir(), lain = lainHome(), session = null } = {}) {
  const id = session && /^[\w.-]+$/.test(String(session)) ? String(session) : '';
  return {
    lain: fold(path.resolve(lain)).replace(/\/+$/, ''),
    home: fold(path.resolve(home)).replace(/\/+$/, ''),
    // THIS SESSION'S OWN JOB LOGS stay readable: its background results point there. Other sessions never are.
    ownJobs: id ? `sessions/${fold(id)}/jobs` : '',
  };
}

function inLainPrivate(rel, where = null) {
  // `sessions/own/jobs/../../other` is another session: the dots are undone before anything is decided.
  rel = path.posix.normalize(rel);
  if (rel.startsWith('../')) return false;
  if (where && where.ownJobs && (rel === where.ownJobs || rel.startsWith(`${where.ownJobs}/`))) return false;
  const first = rel.split('/')[0];
  if (!first) return false;
  return LAIN_PRIVATE.some((n) => first === fold(n) || first.startsWith(fold(n))) || (!rel.includes('/') && LAIN_PRIVATE_EXT.test(first));
}

function inHomePrivate(rel) {
  return HOME_PRIVATE.some((n) => { const f = fold(n); return rel === f || rel.startsWith(`${f}/`); });
}

/** Is this one (already absolute, folded) path private? */
function privateAbs(abs, where) {
  const p = abs.replace(/\/+$/, '');
  if (p.startsWith(`${where.lain}/`) && inLainPrivate(p.slice(where.lain.length + 1), where)) return true;
  if (p.startsWith(`${where.home}/`) && inHomePrivate(p.slice(where.home.length + 1))) return true;
  return false;
}

/** The real place behind a path: the link followed, or for a file not there yet, its nearest real parent. */
function real(abs) {
  let head = abs; const rest = [];
  for (let i = 0; i < 64; i++) {
    try { return path.join(fs.realpathSync.native ? fs.realpathSync.native(head) : fs.realpathSync(head), ...rest.reverse()); } catch { /* go up */ }
    const up = path.dirname(head);
    if (up === head) break;
    rest.push(path.basename(head)); head = up;
  }
  return abs;
}

/** Is this path (relative to cwd) one a model may never touch? Follows symlinks. */
function isPrivate(p, cwd = process.cwd(), where = places()) {
  if (typeof p !== 'string' || !p.trim()) return false;
  const expanded = p.trim().replace(/^~(?=$|[\\/])/, os.homedir());
  const abs = path.resolve(cwd, expanded);
  return privateAbs(fold(abs), where) || privateAbs(fold(real(abs)), where);
}

/** A wildcard in the first name inside LAIN's folder (`~/.lain/s*`, `{sessions,x}`) may stand for a private one. */
const WILD = /[*?[{]/;
/** Commands that only show names or sizes of the folder itself. */
const LOOKS = /^\s*(?:ls|stat|du|test|\[)(?=\s)(?!.*\s(?:-[A-Za-z]*R|--recursive))/;

/** LAIN'S OWN FOLDER, HOWEVER A COMMAND GETS THERE (2027-01-01: `cd ~/.lain` got past). Every word is read from the folder the
 *  command runs in and from each folder it moves to; the folder as a whole may be listed, never entered, copied or searched. */
function reachesLain(t, cwd, where) {
  const bases = [path.resolve(cwd)];
  for (const part of t.split(/[;&|\n()]+/)) {
    const words = part.split(/[\s<>=,]+/).filter(Boolean);
    for (const w of words) {
      for (const base of bases) {
        const abs = fold(path.resolve(base, w)).replace(/\/+$/, '');
        if (abs === where.lain) { if (!LOOKS.test(part)) return abs; continue; }
        if (!abs.startsWith(`${where.lain}/`)) continue;
        const rel = abs.slice(where.lain.length + 1);
        if (WILD.test(rel.split('/')[0]) || inLainPrivate(rel, where)) return abs;
      }
    }
    const moves = /^(?:cd|pushd|chdir|set-location|sl)$/i.test(words[0] || '');
    if (moves && bases.length < 64) {
      const to = words.slice(1).find((w) => !w.startsWith('-')) || os.homedir();
      for (const b of bases.slice()) { const next = path.resolve(b, to); if (!bases.includes(next)) bases.push(next); }
    }
  }
  return '';
}

/** Does a piece of text (a shell command, a script, an argument) name a private place?
 *  Quotes, backslash escapes, ~, $HOME, ${HOME} and %USERPROFILE% are undone first, so `cat ~/.l"ai"n/acc\ounts.json` is seen. */
function namesPrivate(text, cwd = process.cwd(), where = places()) {
  let t = String(text || '');
  if (!t) return '';
  t = t.replace(/["'`]/g, '').replace(/\\(?=[^\\\s/])/g, '');
  const homeRaw = slash(path.resolve(os.homedir()));
  t = slash(t).replace(/\$\{HOME\}|\$HOME|%USERPROFILE%|\$env:USERPROFILE/gi, homeRaw).replace(/(^|[\s=:;|&(<>])~(?=\/|\s|$)/g, `$1${homeRaw}`);
  t = t.replace(/\/{2,}/g, '/');
  const ft = fold(t);
  const reached = reachesLain(t, cwd, where);
  if (reached) return reached;
  const hit = (base, rel, test) => {
    const at = `${base}/`;
    let i = ft.indexOf(at);
    while (i >= 0) {
      const tail = ft.slice(i + at.length).split(/[\s;|&<>()]/)[0];
      if (test(tail)) return `${base}/${tail}`;
      i = ft.indexOf(at, i + 1);
    }
    return '';
  };
  const found = hit(where.lain, '', (r) => inLainPrivate(r, where)) || hit(where.home, '', inHomePrivate);
  if (found) return found;
  // RELATIVE FORMS count only where they mean home: the command runs in home, or moves there first.
  const atHome = fold(path.resolve(cwd)) === where.home || new RegExp(`(^|[;&|(\\s])cd(?:\\s+${esc(where.home)}/?)?\\s*(?=$|[;&|)])`).test(ft);
  if (atHome) {
    for (const n of HOME_PRIVATE) {
      const re = new RegExp(`(^|[\\s=:;|&(<>])(\\./)?${esc(fold(n))}(?=$|[/\\s;|&<>)])`);
      if (re.test(ft)) return n;
    }
    const lainRel = path.relative(where.home, where.lain);
    if (lainRel && !lainRel.startsWith('..')) {
      const r = hit(fold(lainRel), '', (x) => inLainPrivate(x, where));
      if (r) return r;
    }
  }
  return '';
}

function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

const PATH_KEYS = ['path', 'file', 'file_path', 'filePath', 'dest', 'to', 'from', 'src', 'cwd', 'workdir', 'dir', 'directory', 'target', 'source'];
const COMMAND_KEYS = ['command', 'cmd', 'commands', 'script', 'code', 'args', 'argv', 'arguments', 'url', 'urls', 'program', 'exec'];
const SEARCHES = /^(grep|search|search_text|semantic|ripgrep|find_text|Grep)$/i;

/** Every string in a call's input, a few levels deep. */
function strings(v, out = [], depth = 0) {
  if (depth > 4 || out.length > 200) return out;
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out, depth + 1);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out, depth + 1);
  return out;
}

/** Why this tool call is refused, or ''. Checked for every tool, before every other gate. */
function refuse(name, input, cwd = process.cwd(), { session = null } = {}) {
  const where = places({ session });
  const args = input && typeof input === 'object' ? input : {};
  // A LIVE CREDENTIAL IN A CALL IS ON ITS WAY OUT — a URL, a curl header, a file written for later.
  try {
    if (require('./redact').leaks(JSON.stringify(args))) return deny('the call carries one of your credentials; nothing was sent');
  } catch { /* unserialisable input: the checks below still run */ }
  for (const key of PATH_KEYS) {
    const v = args[key];
    if (typeof v === 'string' && isPrivate(v, cwd, where)) return deny(`${v} holds private data (keys, accounts or sessions)`);
    // A SEARCH ACROSS A FOLDER THAT HOLDS THE VAULT reads it too.
    if (typeof v === 'string' && SEARCHES.test(name)) {
      const abs = fold(path.resolve(cwd, v.replace(/^~(?=$|[\\/])/, os.homedir()))).replace(/\/+$/, '');
      if (abs === where.home || abs === where.lain || where.lain.startsWith(`${abs}/`) || where.home.startsWith(`${abs}/`)) {
        return deny(`a content search of ${v} would read the private folders inside it; search a project folder instead`);
      }
    }
  }
  // WHAT RUNS OR FETCHES, not what is written: a file's text may mention ~/.lain/config.json in its docs.
  const runsIn = [args.cwd, args.workdir].find((v) => typeof v === 'string' && v.trim());
  const from = runsIn ? path.resolve(cwd, runsIn.trim().replace(/^~(?=$|[\\/])/, os.homedir())) : cwd;
  for (const s of strings(COMMAND_KEYS.map((k) => args[k]))) {
    if (fold(from) === where.lain) return deny(`it runs inside ${where.lain}, which holds private data (keys, accounts or sessions)`);
    const hit = namesPrivate(s, from, where);
    if (hit) return deny(`it names ${hit}, which holds private data (keys, accounts or sessions)`);
  }
  return '';
}

function deny(why) {
  return `DENIED PRIVATE_DATA: ${why}. This is LAIN's data protection: no tool call may read, change or send it, in any mode. `
    + 'If the task really needs it, ask the person to do that step themselves.';
}

/** A tool result with every live credential masked, before the model sees it. */
function scrub(result) {
  if (!result || typeof result.output !== 'string') return result;
  const redact = require('./redact');
  return redact.leaks(result.output) ? { ...result, output: redact.text(result.output), scrubbed: true } : result;
}

/** CLOSED TO OTHER USERS OF THIS COMPUTER: LAIN's home becomes owner-only (POSIX; Windows profiles are already per-user).
 *  The folder's own mode is enough — nobody else can enter it — so nothing inside is rewritten. */
function lockHome(dir = lainHome()) {
  if (WIN) return false;
  try {
    const st = fs.statSync(dir);
    if (!st.isDirectory() || (st.mode & 0o077) === 0) return false;
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false;
    fs.chmodSync(dir, 0o700);
    return true;
  } catch { return false; }
}

module.exports = { refuse, isPrivate, namesPrivate, scrub, lockHome, places, LAIN_PRIVATE, HOME_PRIVATE };
