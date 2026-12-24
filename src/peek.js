'use strict';

/** PEEK — the matching function and who else touches it, instead of the whole file. Any language: blocks are found by
 *  declaration and indentation, not by a parser. On for local models, whose window a few whole files fill. */

const fs = require('fs');
const path = require('path');

const MAX_FILE_BYTES = 2_000_000;
/** A block up to this long is shown whole; a longer one as its first line and the lines around each match. */
const WHOLE_BLOCK = 60;
const AROUND = 8;
const MAX_BLOCKS = 3;
const MAX_CHARS = 7000;
const MAX_ELSEWHERE = 25;
/** With this many places to choose from, fewer blocks and a longer list: which one it is matters more than any one body. */
const MANY = 6;
/** One search reads at most this much; a home folder is not a project. */
const MAX_TOTAL_BYTES = 80_000_000;
const MAX_MS = 2500;
/** A read_file longer than this is answered with an outline (whole) or cut (range). */
const READ_LINES = 250;
const READ_CHARS = 14_000;
const OUTLINE_MAX = 80;

/** Is it on for this model? LAIN_PEEK=on|off overrides (the benchmarks compare both). */
function on(pc) {
  const v = String(process.env.LAIN_PEEK || '').toLowerCase();
  if (v === 'on' || v === 'off') return v === 'on';
  return Boolean(pc) && pc.locality === 'local';
}

/** A PROJECT THAT FITS: at most SMALL_FILES files, none of them long. Reading them all at once is cheaper than peeking. */
const SMALL_FILES = 30;
function small(root) {
  let n = 0;
  try {
    for (const f of require('./tools/search').walk(root)) {
      if (/(?:^|\/)\./.test(f.rel)) continue;
      if (++n > SMALL_FILES || fs.statSync(f.abs).size > READ_CHARS) return false;
    }
  } catch { return false; }
  return true;
}

/** Decided once per session and model, so the tool list never flickers. */
function decide(session, pc) {
  if (!on(pc)) return false;
  if (session._peekFits === undefined) session._peekFits = small(session.cwd);
  return !session._peekFits;
}

/** What the model is told, in the live tail. */
const SECTION = '# Finding and changing code\n'
  + '- Find code with peek: it shows only the matching function and who else uses it. read_file a line range for anything more, never a whole large file.\n'
  + '- Edits are locked until you have written the plan. Read first, then write it in at most 6 lines: "Plan:", then one "- path:lines - the change" per place, then "Check: <command>". Plan only code you have seen do the wrong thing. That unlocks every file. Start with the planned ones, then run the check. If a test, a bug you find or the work itself needs another file, change that file too. If the code does not match the plan, write a new "Plan:" first.\n'
  + '- When the person reports a problem and wants no change yet, answer only: "Issue:" what they see; "Wrong:" the cause with its path:line, after you have read the code that does it ("not found yet" only after a long search); "Fix:" path:lines - the change. Number several problems. Short, plain words.';

// ---- BLOCKS ---------------------------------------------------------------

const MOD = '(?:(?:export|default|pub(?:\\([^)]*\\))?|public|private|protected|internal|static|async|abstract|final|override|virtual|unsafe|extern(?:\\s+"C")?|inline|local|const(?=\\s+(?:fn|unsafe|async))|declare)\\s+)*';
const FN_RE = new RegExp(`^\\s*${MOD}(?:function\\s*\\*?|fn|func|def|sub|proc|fun|macro_rules!)\\s+(?:\\([^)]*\\)\\s*)?([A-Za-z_$][\\w$]*)`);
const TYPE_RE = new RegExp(`^\\s*${MOD}(class|struct|enum|trait|interface|type|mod|module|namespace|record)\\s+([A-Za-z_$][\\w$]*)`);
const IMPL_RE = /^\s*(?:unsafe\s+)?impl\b\s*(?:<[^>]*>)?\s*([^{]+)/;
const VAR_RE = new RegExp(`^\\s*${MOD}(?:const|let|var|static|val)\\s+(?:mut\\s+)?([A-Za-z_$][\\w$]*)`);
const METHOD_RE = new RegExp(`^\\s+${MOD}(?:get\\s+|set\\s+|\\*\\s*)?([A-Za-z_$][\\w$]*)\\s*\\([^;]*\\)\\s*(?::\\s*[^{;]+)?\\{`);
const MEMBER_RE = /^\s*(?:[\w$]+\.)*([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/;
const C_RE = /^[A-Za-z_][\w:<>,*&\s]*[\s*&]([A-Za-z_~][\w:~]*)\s*\([^;]*$/;
const CSS_RE = /^\s*([^\s{}/][^{};]*)\{/;
const NOT_A_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'match', 'loop', 'do', 'with', 'function', 'await', 'new']);
const C_LIKE = /\.(?:c|cc|cpp|cxx|h|hpp|cs|java)$/i;
const INDENTED = /\.(?:py|pyi|rb|nim|ya?ml|lua|jl|ex|exs)$/i;
const CODE = /\.(?:[cm]?[jt]sx?|py|pyi|rs|go|rb|php|java|kt|swift|cs|c|cc|cpp|cxx|h|hpp|lua|sh|bash|ps1|vue|svelte|html?|s?css|sql|dart|zig|nim|jl|exs?|scala)$/i;

const indentOf = (l) => { let n = 0; for (const c of l) { if (c === ' ') n += 1; else if (c === '\t') n += 4; else break; } return n; };

/** { name, kind: fn | type | var } when this line declares something. */
function declared(line, file) {
  if (line.length > 600) return null;
  let m;
  if (/\.s?css$/i.test(file)) return (m = CSS_RE.exec(line)) ? { name: m[1].trim().slice(0, 60), kind: 'fn' } : null;
  if ((m = FN_RE.exec(line))) return { name: m[1], kind: 'fn' };
  if ((m = TYPE_RE.exec(line))) return { name: m[2], kind: 'type' };
  if ((m = VAR_RE.exec(line))) return { name: m[1], kind: /=>|=\s*(?:async\s+)?function\b/.test(line) ? 'fn' : 'var' };
  if ((m = MEMBER_RE.exec(line)) && !NOT_A_NAME.has(m[1])) return { name: m[1], kind: 'fn' };
  if (/\.rs$/i.test(file) && (m = IMPL_RE.exec(line))) return { name: `impl ${m[1].trim()}`, kind: 'type' };
  if (!INDENTED.test(file) && (m = METHOD_RE.exec(line)) && !NOT_A_NAME.has(m[1])) return { name: m[1], kind: 'fn' };
  if (C_LIKE.test(file) && (m = C_RE.exec(line)) && !NOT_A_NAME.has(m[1]) && !/^\s*(?:return|else|using|#)/.test(line)) return { name: m[1], kind: 'fn' };
  return null;
}

/** Last line (0-based) of the block that starts at `i`. */
function endOf(lines, i, file) {
  const d = indentOf(lines[i]);
  const braces = !INDENTED.test(file) && /[{([]\s*(?:\/\/.*)?$/.test(lines[i]);
  let last = i;
  for (let j = i + 1; j < lines.length; j++) {
    const t = lines[j].trim();
    if (!t) continue;
    if (indentOf(lines[j]) > d) { last = j; continue; }
    if (/^[)\]}]/.test(t)) { if (/[{([:]$/.test(t)) { last = j; continue; } return j; }
    if (/^(?:\{|where\b|->|=>)/.test(t)) { last = j; continue; }
    if (braces && !declared(lines[j], file)) { last = j; continue; }   // text at column 0 inside a template string
    return last;
  }
  return last;
}

/** Every declaration of a file with its line range (0-based, inclusive). */
function blocks(lines, file) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const d = declared(lines[i], file);
    if (d) out.push({ ...d, start: i, end: endOf(lines, i, file), depth: indentOf(lines[i]) });
  }
  return out;
}

/** The block worth showing for a line: the largest function that still fits, else the closest one around it. */
function around(all, line) {
  const has = all.filter((b) => b.start <= line && b.end >= line);
  const size = (b) => b.end - b.start + 1;
  const fns = has.filter((b) => b.kind === 'fn').sort((a, b) => size(a) - size(b));
  const fits = fns.filter((b) => size(b) <= WHOLE_BLOCK);
  return fits[fits.length - 1] || fns[0] || has.sort((a, b) => size(a) - size(b))[0] || null;
}

/** A comment above a declaration speaks for it. */
const COMMENT = /^\s*(?:\/\/|\/?\*|#(?!include|define)|--|@|"{3})/;
function below(all, lines, line) {
  let j = line;
  while (j < lines.length && j < line + 12 && (COMMENT.test(lines[j]) || (j > line && lines[j - 1].trim() && !/\*\/\s*$/.test(lines[j - 1]) && COMMENT.test(lines[line]) && /^\s*\/\*/.test(lines[line])))) j += 1;
  if (j === line) return null;
  const b = all.find((x) => x.start === j);
  return b ? { ...b, start: line, said: true } : null;
}

const row = (lines, i) => `${String(i + 1).padStart(5)}\t${lines[i].slice(0, 300)}`;

/** A block as text: whole when short, else its first line and the neighbourhood of each match. */
function show(lines, b, hits) {
  const n = b.end - b.start + 1;
  if (n <= WHOLE_BLOCK) return Array.from({ length: n }, (_, k) => row(lines, b.start + k)).join('\n');
  const keep = new Set([b.start, b.end]);
  for (const h of hits.slice(0, 4)) for (let i = Math.max(b.start, h - AROUND); i <= Math.min(b.end, h + AROUND); i++) keep.add(i);
  const out = []; let prev = b.start - 1;
  for (const i of [...keep].sort((x, y) => x - y)) {
    if (i > prev + 1) out.push(`      … lines ${prev + 2}-${i} hidden`);
    out.push(row(lines, i)); prev = i;
  }
  return out.join('\n');
}

// ---- WORDS ----------------------------------------------------------------

/** Words people use for the same thing in code. One row, one meaning. */
const SAME = [
  'soundwave waveform wave peaks', 'sound audio', 'button btn', 'color colour theme palette', 'delete remove clear', 'settings config preferences options prefs',
  'login auth signin session', 'picture image img photo thumbnail', 'volume gain level', 'microphone mic', 'crash panic abort', 'category categorization group kind',
  'lane track channel', 'dropdown select combobox menu', 'popup modal dialog overlay', 'error failure', 'folder directory dir', 'message msg', 'window pane panel',
  'scroll viewport', 'save persist store write', 'load fetch read', 'start launch spawn', 'stop kill cancel shutdown', 'update refresh sync', 'list table rows', 'user account profile',
  'money price cost total amount', 'coupon discount voucher', 'copy clipboard', 'shortcut keybinding hotkey keymap', 'hidden visible visibility hide', 'ghost placeholder dummy stub',
  'slow throttle debounce interval', 'scan poll search', 'character player actor', 'experience exp xp',
].map((s) => s.split(' '));
const STOP = new Set('the a an and or of to in on for is it that this with when after not no my i me be are was does do how where what why from even still should only code file function'.split(' '));

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** audioSettled, audio_settled and "audio settled" are the same three words apart. */
function wordsOf(text) {
  return String(text).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
}

function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** Words of the project close to `word`, best first: itself, the same meaning, half of a compound, a misspelling. */
function close(word, vocab) {
  const out = [];
  const add = (w) => { if (w && vocab.has(w) && !out.includes(w)) out.push(w); };
  const stem = word.replace(/(?:ing|es|s|ed)$/, '');
  for (const w of [word, stem, `${stem}s`]) add(w);
  for (const g of SAME) if (g.some((w) => w === word || w === stem || (stem.length > 5 && w.startsWith(stem.slice(0, 6))))) g.forEach(add);
  if (out.length) return out;
  const max = word.length >= 7 ? 2 : word.length >= 4 ? 1 : 0;
  const near = []; const part = [];
  for (const [w, n] of vocab) {
    if (w.length < 4) continue;
    if (max && distance(word, w, max) <= max) near.push([w, n]);
    else if (word.length >= 7 && (word.startsWith(w) || word.endsWith(w))) part.push([w, n]);
  }
  const top = (l) => l.sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0]);
  return [...top(near), ...top(part)];
}

// ---- THE SEARCH -----------------------------------------------------------

function* sources(root, at, includeRe, cut = null) {
  const search = require('./tools/search');
  const list = at && fs.statSync(at).isFile() ? [{ abs: at }] : search.walk(at || root);
  const began = Date.now(); let total = 0;
  for (const f of list) {
    if (total > MAX_TOTAL_BYTES || Date.now() - began > MAX_MS) { if (cut) cut.stopped = true; return; }
    const near = path.relative(root, f.abs).replace(/\\/g, '/');
    const rel = near.startsWith('../') ? f.abs : near;
    if (includeRe && !includeRe.test(rel)) continue;
    let buf;
    try { if (fs.statSync(f.abs).size > MAX_FILE_BYTES) continue; buf = fs.readFileSync(f.abs); } catch { continue; }
    if (search.looksBinary(buf)) continue;
    total += buf.length;
    yield { abs: f.abs, rel, lines: buf.toString('utf8').split('\n') };
  }
}

const weight = (rel) => (CODE.test(rel) ? 10 : 0) - (/(^|\/)(tests?|__tests__|fixtures|docs?|examples?)\/|\.(?:test|spec)\.|\.min\.|^\./.test(rel) ? 20 : 0);

/** Matching lines per file for one expression. */
function scan(files, re) {
  const found = [];
  for (const f of files) {
    const hits = [];
    for (let i = 0; i < f.lines.length; i++) if (re.test(f.lines[i])) hits.push(i);
    if (hits.length) found.push({ ...f, hits });
  }
  return found;
}

function vocabulary(files) {
  const v = new Map();
  for (const f of files) if (CODE.test(f.rel)) for (const l of f.lines) if (l.length < 400) for (const w of wordsOf(l)) v.set(w, (v.get(w) || 0) + 1);
  return v;
}

/** Nothing matches as written: the closest words this project does use, per word asked for. */
function nearest(files, find) {
  const vocab = vocabulary(files);
  return [...new Set(wordsOf(find))].filter((w) => !STOP.has(w)).slice(0, 8).map((w) => ({ asked: w, words: close(w, vocab).slice(0, 5) }));
}

/** One line for a search that found nothing. */
function suggest(root, pattern) {
  const words = nearest([...sources(root, null, null)], pattern).filter((x) => x.words.length);
  return words.length ? `Closest words in this project: ${words.map((x) => `${x.asked} -> ${x.words.join(', ')}`).join('; ')}.` : '';
}

/** Pick and print: the best blocks in full, every other place as one line. */
function render(found, { name = null, words = null, total = 0 } = {}) {
  const cands = [];
  // A RARE WORD SAYS MORE than one every file has.
  const worth = (words || []).map((re) => 4 * Math.log(1 + total / Math.max(1, found.filter((f) => f.hits.some((h) => re.test(f.lines[h]))).length)));
  for (const f of found) {
    const all = blocks(f.lines, f.rel);
    const inTests = all.filter((b) => b.kind === 'type' && /(?:^|_)tests?$/.test(b.name));   // Rust keeps its tests in the file
    const groups = new Map();
    for (const h of f.hits) {
      const b = around(all, h) || below(all, f.lines, h) || { start: Math.max(0, h - 3), end: Math.min(f.lines.length - 1, h + 3), name: '', kind: 'lines', loose: true };
      const key = `${b.start}`;
      if (!groups.has(key)) groups.set(key, { f, b, hits: [], score: weight(f.rel) });
      groups.get(key).hits.push(h);
    }
    for (const g of groups.values()) {
      if (name && all.some((b) => b.name === name && b.start >= g.b.start && b.start <= g.b.end)) g.score += 50;
      if (g.b.kind === 'fn') g.score += 4;
      if (g.b.said) g.score += 12;   // its own comment uses the word
      if (inTests.some((t) => t.start <= g.b.start && t.end >= g.b.end)) g.score -= 20;
      if (words) words.forEach((re, i) => { if (g.hits.some((h) => re.test(f.lines[h])) || re.test(g.b.name)) g.score += worth[i]; });
      g.score -= Math.max(0, 4 * Math.log2((g.b.end - g.b.start + 1) / WHOLE_BLOCK));   // a huge function mentions everything
      g.score += Math.min(4, g.hits.length);
      cands.push(g);
    }
  }
  cands.sort((a, b) => b.score - a.score);
  const out = []; let used = 0; const shown = new Set();
  for (const g of cands) {
    if (shown.size >= (cands.length > MANY ? MAX_BLOCKS - 1 : MAX_BLOCKS)) break;
    let body = show(g.f.lines, g.b, g.hits);
    if (used && used + body.length > MAX_CHARS) continue;
    if (body.length > MAX_CHARS) body = `${body.slice(0, MAX_CHARS)}\n      … cut`;
    used += body.length; shown.add(g);
    out.push(`${g.f.rel}:${g.b.start + 1}-${g.b.end + 1}${g.b.name ? `  ${g.b.name}` : ''}\n${body}`);
  }
  const rest = cands.filter((g) => !shown.has(g));
  if (rest.length) {
    out.push(`ALSO IN ${rest.length} more place(s)\n${rest.slice(0, MAX_ELSEWHERE).map((g) => `  ${g.f.rel}:${g.hits[0] + 1}${g.b.name ? `  in ${g.b.name}` : ''}  ${g.f.lines[g.hits[0]].trim().slice(0, 110)}`).join('\n')}`
      + `${rest.length > MAX_ELSEWHERE ? `\n  [${rest.length - MAX_ELSEWHERE} more: pass path to narrow]` : ''}`);
  }
  return { text: out.join('\n\n'), blocks: shown.size, places: cands.length };
}

/** The outline of one file: every declaration with its range, members indented under their owner. */
function outlineOf(lines, rel) {
  const all = blocks(lines, rel).filter((b) => b.kind !== 'var' || b.depth === 0);
  const top = all.length > OUTLINE_MAX ? all.filter((b) => b.depth <= 4 && (b.kind !== 'var' || b.end > b.start)) : all;
  const shown = top.slice(0, OUTLINE_MAX);
  return shown.map((b) => `  ${b.start + 1}-${b.end + 1}${' '.repeat(Math.min(3, Math.floor(b.depth / 2)) + 1)}${b.name}`).join('\n')
    + (top.length > shown.length ? `\n  [${top.length - shown.length} more after line ${shown[shown.length - 1].start + 1}]` : '');
}

/** @returns {{ok, text, meta}} */
function peek(root, find, { path: at = null, include = null } = {}) {
  const q = String(find == null ? '' : find).trim();
  const abs = at ? path.resolve(root, String(at)) : null;
  if (abs && !fs.existsSync(abs)) return { ok: false, text: require('./tools/fs').missing(root, String(at), 'path'), meta: {} };
  const asFile = path.resolve(root, q || String(at || ''));
  let isFile = false; try { isFile = (q || at) && fs.statSync(asFile).isFile(); } catch { isFile = false; }
  if (isFile) {
    const [f] = [...sources(root, asFile, null)];
    if (!f) return { ok: false, text: `${q || at} cannot be read as text`, meta: {} };
    const o = outlineOf(f.lines, f.rel);
    return { ok: true, text: `${f.rel} (${f.lines.length} lines)\n${o || '  no declarations found; read_file a range'}\nShow one: peek {"find":"<name>","path":"${f.rel}"}`, meta: { kind: 'file' } };
  }
  if (!q) return { ok: false, text: 'peek needs `find`: a name, some words, or a file path', meta: {} };

  const cut = { stopped: false };
  const files = [...sources(root, abs, include ? require('./tools/search').globToRegExp(String(include)) : null, cut)];
  const partly = cut.stopped ? `PARTIAL: this folder is too big, only ${files.length} files were searched. Pass path (the project folder).\n\n` : '';
  if (!files.length) return { ok: true, text: 'No files in scope: widen path or include. This says nothing about whether it exists.', meta: { places: 0 } };
  const alts = q.split('|').map((s) => s.replace(/\\[bsw][*+]?|[\\^$]/g, '').trim()).filter(Boolean);
  const name = alts.length === 1 && /^[\w$]+$/.test(alts[0]) ? alts[0] : null;
  const loose = alts.map((a) => wordsOf(a).map(esc).join('[\\s_-]*') || esc(a)).join('|');
  const tries = [name ? new RegExp(`(?<![\\w$])${esc(name)}(?![\\w$])`) : null, new RegExp(alts.map(esc).join('|'), 'i'), new RegExp(loose, 'i')].filter(Boolean);
  const named = files.filter((f) => new RegExp(loose, 'i').test(path.basename(f.rel))).slice(0, 5).map((f) => f.rel);
  const also = partly + (named.length ? `FILES NAMED LIKE IT: ${named.join(', ')}\n\n` : '');
  for (const re of tries) {
    const found = scan(files, re);
    if (found.length) { const r = render(found, { name }); return { ok: true, text: also + r.text, meta: { blocks: r.blocks, places: r.places } }; }
  }
  // NOT AS WRITTEN: the closest words the project uses, and the blocks that hold most of them.
  const near = nearest(files, q);
  const usable = near.filter((x) => x.words.length);
  const said = `"${q}" is not in ${files.length} file(s).`;
  if (!usable.length) return { ok: true, text: `${also}${said} Nothing close to it is either.`, meta: { places: 0 } };
  const part = (w) => `(?:(?<![a-zA-Z])${esc(w)}|${esc(w[0].toUpperCase() + w.slice(1))})`;
  const words = usable.map((x) => new RegExp(x.words.map(part).join('|')));
  const r = render(scan(files, new RegExp(words.map((x) => x.source).join('|'))), { words, total: files.length });
  return { ok: true, text: `${partly}${said} Closest words here: ${usable.map((x) => `${x.asked} -> ${x.words.join(', ')}`).join('; ')}.\n\n${r.text}`, meta: { blocks: r.blocks, places: r.places, near: usable } };
}

/** A LARGE read_file under peek: a whole read becomes the outline, a long range is cut. Null when the read is small enough. */
function narrow(session, call, ctx = {}) {
  if (!session || !session._peek || !call || call.name !== 'read_file') return null;
  const input = call.input || {};
  if (!input.path) return null;
  const root = ctx.cwd || session.cwd || process.cwd();
  const abs = require('./tools/pathmap').resolve(root, input.path);
  let text; try { const st = fs.statSync(abs); if (!st.isFile() || st.size > MAX_FILE_BYTES) return null; text = fs.readFileSync(abs, 'utf8'); } catch { return null; }
  const lines = text.split('\n');
  const near = path.relative(root, abs).replace(/\\/g, '/');
  const rel = near.startsWith('../') ? abs : near;
  const from = Math.max(1, Number(input.offset) || 1);
  const want = Math.min(lines.length - from + 1, Number(input.limit) || lines.length);
  if (want <= 0) return null;
  let n = 0; let chars = 0;
  while (n < Math.min(want, READ_LINES) && (n === 0 || chars + lines[from - 1 + n].length <= READ_CHARS)) { chars += lines[from - 1 + n].length; n += 1; }
  if (n >= want) return null;
  const o = from === 1 ? outlineOf(lines, rel) : '';
  if (o) {
    return { output: `${rel} has ${lines.length} lines, too many to read whole. What it holds:\n${o}\nShow one with peek {"find":"<name>","path":"${rel}"}, or read_file with offset and limit (up to ${READ_LINES} lines).`,
      narrowed: true, meta: { path: rel, lines: lines.length, coverage: { complete: false, returned: [0, 0] } } };
  }
  return { output: `${Array.from({ length: n }, (_, k) => row(lines, from - 1 + k)).join('\n')}\n[lines ${from}-${from + n - 1} of ${lines.length}; continue with offset ${from + n}]`,
    narrowed: true, meta: { path: rel, lines: lines.length, coverage: { complete: false, returned: [from, from + n - 1] } } };
}

module.exports = { on, decide, small, peek, narrow, suggest, blocks, outlineOf, SECTION, READ_LINES, sources, wordsOf, distance, SAME, CODE };   // the last five: ghost.js names
