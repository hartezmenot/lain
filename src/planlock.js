'use strict';

/** THE PLAN LOCK — edits stay locked while the model is still reading. Its own "Plan:" block, naming where the change goes,
 *  unlocks them by itself, for every file. Without one the first edit is stopped ONCE, so the lock can never trap the work.
 *  Read from the conversation, so there is nothing to store. On with peek.js. */

const fs = require('fs');
const path = require('path');

const PLAN_RE = /^[\s#*>_▏-]*plan\b[\s*_]*(?::|$)/i;
const CHECK_RE = /^[\s#*>_▏-]*check\b[\s*_]*:[\s*_]*(.*)$/i;
const PATH_RE = /(?:[\w@.+-]+\/)*[\w@+-][\w@.+-]*\.[A-Za-z][A-Za-z0-9]{0,7}(?![\w/(])|(?:[\w@.+-]+\/)+(?![\w.*])/g;
const CITE_RE = /((?:[\w@.+-]+\/)*[\w@+-][\w@.+-]*\.[A-Za-z][A-Za-z0-9]{0,7}):(\d+)/g;

/** { files, check } from the last "Plan:" block of a text, or null. */
function parse(text) {
  const lines = String(text || '').split('\n');
  let at = -1;
  for (let i = 0; i < lines.length; i++) if (PLAN_RE.test(lines[i])) at = i;
  if (at < 0) return null;
  const files = new Set(); let check = '';
  for (let i = at; i < lines.length; i++) {
    const c = CHECK_RE.exec(lines[i]);
    if (c) { check = c[1].replace(/[`*]/g, '').trim(); break; }
    // The place comes before the description: "- src/a.js:10-20 - the change".
    const place = lines[i].replace(PLAN_RE, '').split(/\s[-–—]\s|:\s/)[0];
    for (const m of place.match(PATH_RE) || []) files.add(m.replace(/^\.\//, ''));
  }
  return files.size ? { files: [...files], check } : null;
}

const textOf = (m) => (typeof m.content === 'string' ? m.content : '');

/** The plan in force: the newest one written this turn or in the turn just before it ("ok, do it"). */
function current(session) {
  const messages = session && Array.isArray(session.messages) ? session.messages : [];
  let turns = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === 'user' && ++turns >= 2) return null;
    if (m.role === 'assistant') { const p = parse(textOf(m)); if (p) return { ...p, at: i }; }
  }
  return null;
}

const isEdit = (name) => require('./mutation').isSourceMutation(name) || /^(?:Edit|Write|str_replace)$/.test(name);

/** Has the work started without a plan? An edit landed, a command failed, or the lock already spoke in an EARLIER step
 *  (two edits sent together are both stopped, never only the first). Looks back as far as current(). */
function started(session) {
  const messages = session.messages || []; const names = new Map();
  let from = messages.length; let turns = 0;
  while (from > 0 && turns < 2) if (messages[--from].role === 'user') turns += 1;
  let last = messages.length - 1;
  while (last > from && messages[last].role !== 'assistant') last -= 1;
  for (let i = from; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'assistant') for (const c of m.tool_calls || []) names.set(c.id, c.name);
    if (m.role !== 'tool') continue;
    const name = names.get(m.tool_call_id) || '';
    if (m.isError ? SHELL.test(name) : isEdit(name)) return true;
    if (i < last && textOf(m).startsWith(LOCKED)) return true;
  }
  return false;
}

const LOCKED = 'NO PLAN YET:';

/** Why this edit is refused, or '' once the plan is written or the work has started. */
function refuse(session, name) {
  if (!session || !session._peek || !require('./mutation').isSourceMutation(name)) return '';
  if (current(session) || started(session)) return '';
  return `${LOCKED} nothing was written. First write where the change goes: "Plan:", one "- path:lines - the change" per place, then "Check: <command>". `
    + 'Then send the edit again; every file is open from then on.';
}

function citesReal(text, cwd) {
  for (const m of String(text).matchAll(CITE_RE)) {
    try { if (fs.readFileSync(path.resolve(cwd, m[1]), 'utf8').split('\n').length >= Number(m[2])) return true; } catch { /* not a real file */ }
  }
  return false;
}

/** Reads and searches this turn; below ENOUGH_LOOKS, "not found yet" means "did not look". */
const ENOUGH_LOOKS = 10;
const UNSURE = /\bnot (?:yet )?(?:been )?(?:found|confirmed|determined|traced|clear|known|identified)\b|\bhave(?:n.t| not) (?:yet )?(?:found|confirmed|traced|read|checked|identified|finished)|\bunclear\b|\bunknown\b/i;
function looks(session) {
  const messages = (session && session.messages) || []; let n = 0;
  for (let i = messages.length - 1; i >= 0 && messages[i].role !== 'user'; i--) if (messages[i].role === 'assistant') n += (messages[i].tool_calls || []).length;
  return n;
}

const NOT_DONE = /^[\s#*>_▏-]*done\b[\s*_]*:.*\b(?:not (?:yet )?(?:fixed|done|finished)|nothing (?:yet|fixed)|still (?:shows?|fails?|wrong|broken)|unfinished)\b/im;

const SHELL = /^(?:shell|bash|Bash|run_\w+)$/;

/** What is still missing when the model stops, or '': the planned check after an edit, or code behind a "Wrong:". */
function unfinished(session, text, cwd) {
  const plan = current(session);
  if (plan && plan.check && !/^(?:none|n\/a|-)$/i.test(plan.check)) {
    const messages = session.messages; let edited = false; let ran = false;
    const ok = new Map();
    let from = messages.length - 1;
    while (from >= 0 && messages[from].role !== 'user') from -= 1;
    for (const m of messages.slice(from + 1)) if (m.role === 'tool') ok.set(m.tool_call_id, !m.isError);
    for (const m of messages.slice(from + 1)) {
      for (const c of (m.role === 'assistant' && m.tool_calls) || []) {
        if (SHELL.test(c.name)) ran = true;
        else if (ok.get(c.id) && isEdit(c.name)) { edited = true; ran = false; }
      }
    }
    if (edited && !ran) return `# Runtime state\nThe planned check has not run since the last edit. Run it now: ${plan.check}\nThen report its real result.`;
  }
  if (NOT_DONE.test(String(text || '')) && looks(session) < 3 * ENOUGH_LOOKS) return '# Runtime state\nThe request is not done by your own report. Continue now: undo any change that did not help, peek the code that produces the wrong result, fix it there, run the check, then report.';
  const wrong = /^[\s#*>_▏\d.)-]*wrong\b[\s*_]*:([\s\S]*?)(?=^[\s#*>_▏\d.)-]*(?:fix|issue)\b[\s*_]*:|$(?![\s\S]))/gim;
  for (const m of String(text || '').matchAll(wrong)) {
    const unsure = UNSURE.test(m[1]);
    if (!unsure && citesReal(m[1], cwd)) continue;
    if (unsure) {
      if (looks(session) >= ENOUGH_LOOKS) continue;
      return '# Runtime state\nThe cause is not found yet, and it is too early to stop: keep looking now. Peek the code that draws or decides what the person sees, follow what it calls, and try other words. Then give the whole answer again, each "Wrong:" with its path:line.';
    }
    return '# Runtime state\n"Wrong:" names no real code (path:line). Find it with peek, trying other words for it if needed, then give the whole answer again with the path:line. If it really cannot be found, write "not found yet" and where you looked.';
  }
  return '';
}

module.exports = { parse, current, refuse, unfinished };
