'use strict';

/** GHOST EDITS — an edit stays a ghost until the names it uses are known. Added to the edit result the model already
 *  gets, never a new tool. Written to disk at once (tests can run it); LAIN keeps the original of each file.
 *  1. After an edit: each NEW name its code uses (not in strings or comments, not defined by the edit, not a language or
 *     runtime name) is looked up in the project with peek's words (peek.js). Exactly one close name there: LAIN fixes it
 *     and says so. Several: the edit stays a ghost and the result lists them. None: a new name, left alone.
 *  2. A later edit that DEFINES a name LAIN had fixed takes the fix back: the model meant a new name.
 *  3. At the natural end of the turn: a ghost that still uses an unknown name, or does not parse, is sent back once;
 *     if the turn ends with it again, that file is put back as it was before the turn.
 *  LAIN_GHOST=on|off. Off by default until its A/B on a local model is measured. */

const fs = require('fs');
const path = require('path');

const MIN = 5;                  // shorter names are too easy to confuse with something real
const CODE = /\.(?:[cm]?[jt]sx?|py|vue|svelte)$/i;
const PY = /\.py$/i;
const INSERTS = ['new', 'replace', 'content', 'text', 'replacement'];
const EDITS = new Set(['write_file', 'edit_file', 'apply_patch', 'append_file', 'insert_at', 'replace_symbol', 'insert_near_symbol']);
const NOT_METHODS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'function', 'elif', 'else']);

function on() {
  return String(process.env.LAIN_GHOST || '').toLowerCase() === 'on';
}

function begin(session) {
  if (!session) return;
  session._ghost = on() ? { files: new Map(), fixes: [], vocab: null, sent: false, at: Date.now() } : null;
  // The project's names are read in a worker while the model thinks, ready by its first edit (nameindex.js).
  if (session._ghost && session.cwd) { try { require('./nameindex').start(session.cwd, session._ghost.at); } catch { /* read at the first edit */ } }
}

// ---- NAMES IN CODE ----------------------------------------------------------

const blank = (s) => s.replace(/[^\n]/g, ' ');

/** The text with strings and comments blanked, same length, so a name is found only where it is code. */
function mask(text, py) {
  const t = String(text); const n = t.length; let out = ''; let i = 0;
  const skipTo = (end) => { out += blank(t.slice(i, end)); i = end; };
  while (i < n) {
    const c = t[i]; const d = t[i + 1];
    if ((!py && c === '/' && d === '/') || (py && c === '#')) { const e = t.indexOf('\n', i); skipTo(e < 0 ? n : e); continue; }
    if (!py && c === '/' && d === '*') { const e = t.indexOf('*/', i + 2); skipTo(e < 0 ? n : e + 2); continue; }
    if (py && (t.startsWith('"""', i) || t.startsWith("'''", i))) { const e = t.indexOf(t.slice(i, i + 3), i + 3); skipTo(e < 0 ? n : e + 3); continue; }
    // A regex literal: a slash where a value starts (after an operator, a bracket, a comma or `return`).
    if (!py && c === '/' && d !== '/' && d !== '*' && /(?:^|[=(,:[!&|?{};+\-*%<>~^]|\breturn|\btypeof|\bcase)\s*$/.test(out.slice(-40))) {
      let j = i + 1; let cls = false;
      while (j < n && t[j] !== '\n' && (cls || t[j] !== '/')) { if (t[j] === '\\') j += 1; else if (t[j] === '[') cls = true; else if (t[j] === ']') cls = false; j += 1; }
      if (t[j] === '/') { j += 1; while (j < n && /[a-z]/.test(t[j])) j += 1; skipTo(j); continue; }
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < n && t[j] !== c && (c === '`' || t[j] !== '\n')) j += t[j] === '\\' ? 2 : 1;
      skipTo(Math.min(n, j + 1)); continue;
    }
    out += c; i += 1;
  }
  return out;
}

const ID = /(?<![\w$])[A-Za-z_$][\w$]*/g;
const ids = (s) => [...String(s).matchAll(ID)].map((m) => m[0]);
/** Parameter names: `a = def, { b, c: d }` -> a, b, c, d (a default value is a use; both sides of a `:` count, which
 *  covers a renamed destructure and, harmlessly, a type name). */
const params = (s) => String(s).split(',').flatMap((p) => ids(p.split(/=(?!>)/)[0]));
const RELATIVE = /(?:require\s*\(\s*|from\s*)['"]\.\.?\//;

/** Names this code DEFINES: declarations, assignments, keys, parameters, and imports from packages.
 *  An import from the project itself ('./x') is a use: that name has to exist there. */
function defined(code, original = code) {
  const out = new Set();
  const add = (list) => { for (const w of list) out.add(w); };
  const src = (m) => { const end = original.indexOf('\n', m.index + m[0].length); return original.slice(m.index, end < 0 ? undefined : end); };   // its own line only
  for (const m of code.matchAll(/\b(?:const|let|var|function\*?|class|def|as|for|lambda|global|nonlocal)\s+([A-Za-z_$][\w$]*)/g)) out.add(m[1]);
  for (const m of code.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?:=(?![=>])|:(?!:)|\+=|-=|=>)/g)) out.add(m[1]);
  for (const m of code.matchAll(/\.([A-Za-z_$][\w$]*)\s*(?:=(?![=>])|\+=|-=|\|\|=|\?\?=)/g)) out.add(m[1]);   // obj.name = … defines the property
  for (const m of code.matchAll(/^\s*(?:static\s+|#)?([A-Za-z_$][\w$]*)\s*(?:=(?!=)|;)/gm)) out.add(m[1]);   // a class field
  for (const m of code.matchAll(/\b(?:const|let|var)\s*[{[]([^}\]]*)[}\]]\s*=/g)) if (!RELATIVE.test(src(m))) add(params(m[1]));
  for (const m of code.matchAll(/\bimport\s*\{([^}]*)\}/g)) if (!RELATIVE.test(src(m))) add(params(m[1].replace(/\bas\b/g, ',')));
  for (const m of code.matchAll(/\bimport\s+([\w$]+)/g)) out.add(m[1]);
  for (const m of code.matchAll(/(^|\n)\s*from\s+([\w.]+)\s+import\s+([^\n]+)/g)) if (!m[2].startsWith('.')) add(params(m[3]));
  for (const m of code.matchAll(/\bfunction\b[^(]*\(([^()]*)\)|\(([^()]*)\)\s*=>|\bdef\s+\w+\s*\(([^()]*)\)|\bcatch\s*\(([^()]*)\)|\blambda\s+([^:]*):/g)) add(params(m[1] || m[2] || m[3] || m[4] || m[5] || ''));
  for (const m of code.matchAll(/^\s*(?:async\s+|static\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*\(([^()]*)\)\s*\{/gm)) if (!NOT_METHODS.has(m[1])) { out.add(m[1]); add(params(m[2])); }
  return out;
}

const KEYWORDS = ('break case catch class const continue debugger default delete do else export extends finally for function if import in '
  + 'instanceof new return super switch this throw try typeof var void while with yield let static async await of get set null true false '
  + 'undefined NaN Infinity arguments require module exports __dirname __filename '
  + 'and as assert def del elif except from global is lambda nonlocal not or pass raise None True False self cls print len range dict list '
  + 'str int float bool tuple set frozenset bytes object type isinstance issubclass enumerate zip map filter sorted reversed sum min max abs '
  + 'open input iter next any all hasattr getattr setattr super property staticmethod classmethod Exception ValueError TypeError KeyError '
  + 'IndexError RuntimeError append extend insert remove pop keys values items update strip split join replace startswith endswith format '
  + 'lower upper encode decode __init__ __name__ __main__ '
  + 'document window localStorage sessionStorage navigator location fetch addEventListener removeEventListener querySelector '
  + 'querySelectorAll getElementById getElementsByClassName createElement appendChild removeChild innerHTML innerText textContent '
  + 'classList dataset style value checked disabled preventDefault stopPropagation target currentTarget dispatchEvent setAttribute '
  + 'getAttribute closest parentElement children firstChild nextSibling requestAnimationFrame MouseEvent KeyboardEvent PointerEvent '
  + 'InputEvent FocusEvent CustomEvent HTMLElement Element Node ResizeObserver MutationObserver IntersectionObserver WebSocket '
  + 'readyState pushState replaceState selectionStart selectionEnd getComputedStyle').split(/\s+/);

let RUNTIME = null;
/** Every name the language and runtime already have: a call to one of them is never a project name to fix. */
function runtime() {
  if (RUNTIME) return RUNTIME;
  const s = new Set(KEYWORDS);
  const add = (o) => {
    try { for (let p = o, i = 0; p && i < 3; p = Object.getPrototypeOf(p), i += 1) for (const k of Object.getOwnPropertyNames(p)) s.add(k); } catch { /* sealed */ }
  };
  add(globalThis);
  for (const v of [Object, Array, String, Number, Math, JSON, Promise, Map, Set, Date, RegExp, Error, Symbol, Reflect, console, process, Buffer, Intl, BigInt]) {
    add(v); if (v && v.prototype) add(v.prototype);
  }
  for (const v of [[], '', 0, new Map(), new Set(), Promise.resolve(), new Date(0), /x/, Buffer.alloc(0), new Error('x')]) add(v);
  for (const m of ['fs', 'path', 'child_process', 'os', 'util', 'events', 'http', 'https', 'crypto', 'url', 'stream', 'readline', 'net', 'assert', 'zlib', 'timers', 'worker_threads']) {
    try { const x = require(m); add(x); if (x && x.promises) add(x.promises); } catch { /* not in this node */ }
  }
  try { add(new (require('events'))()); } catch { /* none */ }
  return (RUNTIME = s);
}

/** name -> first line it appears on, for one file's code. */
function namesOf(text, py) {
  const out = new Map(); const lines = mask(text, py).split('\n');
  for (let i = 0; i < lines.length; i++) for (const w of ids(lines[i])) if (!out.has(w)) out.set(w, i + 1);
  return out;
}

// ---- THE PROJECT'S NAMES (the name index; peek's walk if it cannot be built) -------

async function vocab(g, cwd) {
  if (g.vocab) return g.vocab;
  // As fresh as this turn: names the model made in an earlier turn are in it (nameindex.js).
  try { const ix = await require('./nameindex').get(cwd, { since: g.at || 0 }); if (ix) return (g.vocab = ix); } catch { /* peek's walk below */ }
  const peek = require('./peek');
  const cut = { stopped: false }; const files = new Map();
  try {
    for (const f of peek.sources(cwd, null, null, cut)) {
      if (!CODE.test(f.rel) && !peek.CODE.test(f.rel)) continue;
      files.set(path.resolve(f.abs), { rel: f.rel, names: namesOf(f.lines.join('\n'), PY.test(f.rel)) });
    }
  } catch { cut.stopped = true; }
  // A project too big to read whole may hold the name in a file not read: then nothing is fixed.
  g.vocab = { files, partial: cut.stopped };
  return g.vocab;
}

/** Where a name is, outside `except` (or its text before this edit): 'src/a.js:4', or ''. */
function whereIs(v, name, except = null) {
  for (const [abs, f] of v.files) if (abs !== except && f.names.has(name)) return `${f.rel}:${f.names.get(name)}`;
  return '';
}

const CONSTANT = /^[A-Z0-9_$]+$/;
/** Names of one word (`flash`, `looping`) are ordinary words a new local may well be; only compound names are checked. */
const compound = (name) => require('./peek').wordsOf(name).length >= 2;
/** A name the check can act on: the name index keeps only these. */
const worth = (name) => name.length >= MIN && compound(name);
const style = (name) => `${/^_/.test(name)}${/^[A-Z]/.test(name)}${/[a-z0-9]_[a-z0-9]/i.test(name)}`;

/** The project's names close to `name` -> { where, kind }: the same words spelled another way ('same'), a word swapped
 *  for one of peek's same-meaning rows ('meaning'), or a typo of a long name ('typo'). Constants match only constants. */
function closeNames(v, name) {
  const peek = require('./peek');
  if (!compound(name)) return new Map();
  const words = peek.wordsOf(name); const key = words.join(' ');
  const meaning = new Set();
  words.forEach((w, i) => { for (const g of peek.SAME) if (g.includes(w)) for (const o of g) if (o !== w) meaning.add([...words.slice(0, i), o, ...words.slice(i + 1)].join(' ')); });
  const lower = name.toLowerCase(); const max = name.length >= 12 ? 2 : name.length >= 8 ? 1 : 0;
  const out = new Map();
  for (const [, f] of v.files) {
    for (const [y, line] of f.names) {
      if (y === name || out.has(y) || CONSTANT.test(y) !== CONSTANT.test(name) || !compound(y)) continue;
      if (style(y) !== style(name)) continue;   // Class vs instance, snake (data) vs camel, _private: meant to differ
      const ky = peek.wordsOf(y).join(' ');
      const kind = ky === key ? 'same' : meaning.has(ky) ? 'meaning'
        : max && y[0].toLowerCase() === lower[0] && peek.distance(lower, y.toLowerCase(), max) <= max ? 'typo' : '';
      if (kind) out.set(y, { where: `${f.rel}:${line}`, kind });
    }
  }
  return out;
}

/** Names used bare somewhere in this code (not only as `.name`): defined nowhere, such a name throws. */
function bare(code) {
  const out = new Set();
  for (const m of code.matchAll(ID)) if (!/\.\s*$/.test(code.slice(Math.max(0, m.index - 8), m.index))) out.add(m[0]);
  return out;
}

// ---- ONE EDIT -----------------------------------------------------------------

const rel = (cwd, abs) => path.relative(cwd, abs).replace(/\\/g, '/');
const target = (call, cwd) => (call && EDITS.has(call.name) && call.input && call.input.path && CODE.test(String(call.input.path)) ? path.resolve(cwd, String(call.input.path)) : null);
const inserted = (input) => { for (const k of INSERTS) if (input && typeof input[k] === 'string' && input[k]) return input[k]; return ''; };
const read = (abs) => { try { return fs.readFileSync(abs, 'utf8'); } catch { return null; } };

/** Before an edit runs: the file as it is now, and as it was before the turn (kept for the put-back). */
function before(session, call, ctx) {
  const g = session && session._ghost;
  const cwd = (ctx && ctx.cwd) || (session && session.cwd);
  const abs = g && cwd ? target(call, cwd) : null;
  if (!abs) return;
  const text = read(abs);
  if (!g.files.has(abs)) g.files.set(abs, { rel: rel(cwd, abs), original: text, pending: new Map() });
  g.files.get(abs).pre = text;
}

/** Write a fix or a put-back through the one mutation lifecycle, as LAIN's own change. */
function write(session, ctx, abs, text, why) {
  return require('./mutation').transact({
    name: 'ghost', ctx: { cwd: ctx.cwd || session.cwd, session, app: ctx.app || null, actor: 'CORE', origin: `ghost:${why}` }, targets: [abs],
    apply: async () => { if (text == null) fs.rmSync(abs, { force: true }); else fs.writeFileSync(abs, text); return { output: 'ok', mutated: [abs] }; },
  });
}

/** Swap whole-name uses of `from` for `to` in the CODE of a snippet. */
function rename(snippet, py, swaps) {
  const code = mask(snippet, py); let out = ''; let last = 0;
  for (const m of code.matchAll(ID)) {
    if (!swaps.has(m[0])) continue;
    out += snippet.slice(last, m.index) + swaps.get(m[0]); last = m.index + m[0].length;
  }
  return out + snippet.slice(last);
}

/** After an edit: the GHOST line for its result, or ''. */
async function after(session, call, result, ctx) {
  const g = session && session._ghost;
  const cwd = (ctx && ctx.cwd) || (session && session.cwd);
  const abs = g && cwd && result && !result.isError && !result.denied ? target(call, cwd) : null;
  const file = abs && g.files.get(abs);
  const text = file ? inserted(call.input) : '';
  if (!text) return '';
  const py = PY.test(abs);
  const v = await vocab(g, cwd);
  const said = [];
  const code = mask(text, py);
  const own = defined(code, text);

  // A name LAIN fixed earlier that this edit now defines: the model meant a new name.
  for (const fx of g.fixes.slice()) {
    if (!own.has(fx.from)) continue;
    g.fixes.splice(g.fixes.indexOf(fx), 1);
    const now = read(fx.abs); const at = now == null ? -1 : now.indexOf(fx.fixed);
    if (at >= 0 && now.indexOf(fx.fixed, at + 1) < 0) {
      await write(session, ctx, fx.abs, now.slice(0, at) + fx.was + now.slice(at + fx.fixed.length), 'undo');
      said.push(`you defined ${fx.from}, so the earlier fix ${fx.from} -> ${fx.to} in ${fx.rel} is undone`);
    } else said.push(`you defined ${fx.from}; ${fx.rel} still uses ${fx.to} from an earlier fix, change it back if you meant yours`);
  }

  // Names this edit brings in that the project, before this edit, does not have.
  const preNames = file.pre == null ? new Map() : namesOf(file.pre, py);
  const rt = runtime(); const fixes = new Map(); const pending = new Map(); const used = bare(code);
  // Only BARE names: one defined nowhere throws. A property (`x.name`) may come from data or a library LAIN cannot see;
  // measured on LAIN's own working code, property "fixes" were nearly all wrong.
  for (const name of used) {
    if (name.length < MIN || own.has(name) || rt.has(name) || preNames.has(name) || whereIs(v, name, abs)) continue;
    if ([...g.files.values()].some((f) => f !== file && f.defs && f.defs.has(name))) continue;   // another ghost of this turn defines it
    const near = closeNames(v, name);
    if (!near.size) continue;                     // a new name: nothing to check against
    const [y, hit] = [...near][0];
    if (near.size === 1 && !v.partial) fixes.set(name, [y, hit.where]);
    else pending.set(name, near);
  }

  // Fixed in the inserted code, only where that code is found once in the file.
  if (fixes.size) {
    const now = read(abs); const at = now == null ? -1 : now.indexOf(text);
    if (at >= 0 && now.indexOf(text, at + 1) < 0) {
      const swaps = new Map([...fixes].map(([n, [y]]) => [n, y]));
      const fixed = rename(text, py, swaps);
      await write(session, ctx, abs, now.slice(0, at) + fixed + now.slice(at + text.length), 'fix');
      for (const [n, [y, where]] of fixes) {
        g.fixes.push({ abs, rel: file.rel, from: n, to: y, fixed, was: text });
        said.push(`fixed ${n} -> ${y} (${where})`);
      }
      require('./featureledger').note({ name: 'ghost_fix', via: 'auto', cwd });
    } else for (const [n, [y, where]] of fixes) pending.set(n, new Map([[y, { where }]]));
  }
  for (const [n, near] of pending) {
    file.pending.set(n, near);
    said.push(`${n} is not in this project; it has ${[...near].slice(0, 4).map(([y, h]) => `${y} (${h.where})`).join(', ')}. Use one, or define ${n}`);
  }
  // This file's names now, for the edits after it.
  const current = read(abs);
  if (current != null) {
    v.files.set(abs, { rel: file.rel, names: namesOf(current, py) });
    file.defs = defined(mask(current, py), current);
  }
  return said.length ? `GHOST: ${said.join('; ')}.` : '';
}

// ---- THE END OF THE TURN ----------------------------------------------------------

/** Ghosts still wrong now: an unknown name still used and defined nowhere, or code that does not parse. */
async function wrong(session, cwd) {
  const g = session._ghost; const out = [];
  const v = await vocab(g, cwd);
  for (const [abs, f] of g.files) {
    const now = read(abs);
    if (now == null) continue;
    const py = PY.test(abs);
    const masked = mask(now, py); const names = namesOf(now, py); const defs = defined(masked, now); const used = bare(masked);
    v.files.set(abs, { rel: f.rel, names });
    const why = [];
    for (const n of f.pending.keys()) {
      if (!used.has(n) || defs.has(n) || whereIs(v, n, abs)) { f.pending.delete(n); continue; }
      why.push(`uses ${n}, which nothing defines`);
    }
    const bad = await require('./selfcheck').syntax(abs, cwd);
    if (bad) why.push(`does not parse: ${bad}`);
    if (why.length) out.push({ abs, f, why });
  }
  return out;
}

/** At a natural end: { wake } to send it back once, { notice } after a put-back, or null when every ghost is real. */
async function atEnd(session, ctx = {}) {
  const g = session && session._ghost;
  const cwd = ctx.cwd || (session && session.cwd);
  if (!g || !g.files.size || !cwd) return null;
  const bad = await wrong(session, cwd);
  if (!bad.length) { g.files.clear(); g.fixes = []; return null; }
  const list = bad.map((b) => `${b.f.rel} ${b.why.join('; ')}`).join('; ');
  if (!g.sent) {
    g.sent = true;
    return { wake: `GHOST: not verified yet: ${list}. Fix it now; ending the turn like this puts ${bad.map((b) => b.f.rel).join(', ')} back as it was before this turn.` };
  }
  const back = [];
  for (const b of bad) {
    try { await write(session, ctx, b.abs, b.f.original, 'putback'); back.push(b.f.rel); g.files.delete(b.abs); } catch { /* left as is; said below */ }
  }
  require('./featureledger').note({ name: 'ghost_putback', via: 'auto', cwd });
  return { notice: `Put back as before this turn, because it was still unverified: ${back.join(', ') || 'nothing (the put-back failed)'} (${list}).` };
}

module.exports = { on, begin, before, after, atEnd, mask, defined, closeNames, namesOf, runtime, worth, CODE, PY, MIN };
