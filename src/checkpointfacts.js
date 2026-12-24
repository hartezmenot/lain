'use strict';

/** WHAT A CHECKPOINT READS OUT OF THE TALK (compactor.js), by rule and with no model call: the person's rules and refusals,
 *  the value a setting has now, how a command last ended, what was left open and which next step was named. */

const RULE = /\b(?:do(?:n'?t| not)|never|must(?:n'?t| not)?|always|only|without|no (?:new|more|one|need)|nothing may|avoid|keep|stay|make sure|remember|instead of|from now on|not allowed|has to|have to|should(?:n'?t| not)?)\b/i;
const REFUSE = /^(?:no|nope|nah|not|cancel|stop|don'?t|do not|leave it|skip)\b/i;
const OPEN = /\b(?:not (?:done|yet|finished|fixed|run|tested|checked|started|verified)|have not|haven't|has not|hasn't|still (?:fails?|failing|open|missing|broken|need\w*)|fails?|failing|failed|unfinished|unverified|pending|left to do|remains?|waiting for|blocked)\b/i;
const NOT_OPEN = /\b(?:0 failed|no failures|none failed|no longer fails?|used to fail|now passes|fixed)\b/i;
const NEXT = /\b(?:the )?next(?: step)?(?:(?: is| would be| i(?:'ll| will))\b|:)|\bnext,? (?:i|we)\b/i;
/** A report that ends the work before it, and one that says nothing at all is left. */
const ENDS = /^(?:all )?(?:done|finished|completed)\b(?!\s+(?:with|reading|looking)\b)/i;
const NOTHING_LEFT = /\bnothing (?:else )?(?:is |was )?(?:still )?(?:open|left|pending)\b|\bOpen: (?:nothing|none)\b/i;
/** "I will check one more place.": says what is being done, decides nothing. */
const PASSING = /^(?:I(?:'ll| will| am|'m)|Let me|Looking|Reading|Checking|Now)\b/i;
const FAILED = /\b[1-9]\d* (?:tests? )?fail(?:ed|ing|ures?)\b|\bFAILED\b|^(?:not ok|✖|✗)|Traceback|\b\w*(?:Error|Exception)\b(?::|\b)|\b(?:error|fatal|panic)\b(?:\[\w+\])?:/im;

const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();
/** Sentences, without cutting at the dot of a path, a number or a short form. */
const sentences = (text) => flat(text).split(/(?<=[.!?])\s+(?=[A-Z0-9"'`*(])|\s+[-*•]\s+(?=\S)|(?<=[!?])\s+/).map((s) => s.trim()).filter(Boolean);

/** A message LAIN wrote in the person's place: a rejoined result, never a goal. */
const generated = (said) => /^# Background results\b/.test(said) || /^\[?\d+ earlier messages?\b/.test(said) || /^\[interrupted/i.test(said);
/** "continue", "status", "yes": moves the work on, says nothing about it. */
const isNudge = (said) => /^(?:please\s+)?(?:continue|go on|go ahead|proceed|status|ok(?:ay)?|yes|yep|sure|next|resume|try again|thanks?)[\s.!?]*$/i.test(said);

/** The rules the person stated in one message. A long paste is not a list of rules. */
function rulesIn(said) {
  if (said.length > 1500) return [];
  return sentences(said).flatMap((s) => (s.length > 260 ? s.split(/,\s+(?=(?:and|but|do|don|never|must|keep|no)\b)/i) : [s]))
    .filter((s) => s.length > 8 && s.length <= 260 && RULE.test(s) && !/\?$/.test(s)).slice(0, 4);
}

/** "no, not that one" means nothing without the question it answers. */
function refusal(said, before) {
  if (!REFUSE.test(said) || said.length > 300) return '';
  const asked = sentences(before); const at = asked.map((s, i) => (/\?$/.test(s) ? i : -1)).filter((i) => i >= 0).pop();
  if (at === undefined) return '';
  const about = asked.slice(Math.max(0, at - 1), at + 1).join(' ');
  return `Asked: "${about.length > 150 ? `…${about.slice(-149)}` : about}" The person said: "${said.length > 120 ? `${said.slice(0, 119)}…` : said}"`;
}

const NAME = '([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*|[a-z][a-z0-9]*(?:_[a-z0-9]+)+|[a-z]+(?:[A-Z][a-z0-9]+)+)';
const NUM = '(-?\\d+(?:\\.\\d+)?)(?![\\w.]*[\\w])';
const FORWARD = new RegExp(`\\b${NAME}\\b[\`"']?\\s*(?:is now|is|=|:|to|at|now|→|->)?\\s*[\`"']?${NUM}`, 'g');
const BACKWARD = new RegExp(`(?:\\b(?:go with|use|set|make it|try|want)\\s+)[\`"']?${NUM}[\`"']?\\s+(?:for|as|in|on)\\s+[\`"']?${NAME}\\b`, 'g');

/** Follow each named setting through the talk: { now, old[] }. Only names that look like settings, so prose is not read as one. */
function noteValues(values, text) {
  const s = flat(text); const hits = [];
  if (s.length > 4000) return;
  // a three-letter name needs its "is", "to" or "=": "DPI is 203" is a setting, "RTX 4090" is not
  for (const m of s.matchAll(FORWARD)) if (m[1].length > 3 || /\s(?:is|to|at)\s|[=:→]|->/.test(m[0])) hits.push([m.index, m[1], m[2]]);
  for (const m of s.matchAll(BACKWARD)) hits.push([m.index, m[2], m[1]]);
  const back = new Set([...s.matchAll(BACKWARD)].map((m) => m[2]));
  for (const [, name, val] of hits.sort((a, b) => a[0] - b[0])) {
    if (name.length < 3 || (back.has(name) && !hits.some((h) => h[1] === name && h[2] === val && s.includes(`${val} `)))) continue;
    const v = values.get(name);
    if (!v) { values.set(name, { now: val, old: [] }); continue; }
    if (v.now === val) continue;
    v.old = [...v.old.filter((x) => x !== val), v.now].slice(-3); v.now = val;
  }
}

/** A line that still gives an old value says so. */
function current(values, line) {
  const late = [];
  for (const [name, v] of values) {
    if (!v.old.length || !line.includes(name)) continue;
    const has = (x) => new RegExp(`(?<![\\w.])${x.replace('.', '\\.')}(?![\\w]|\\.\\d)`).test(line);
    if (v.old.some(has) && !has(v.now)) late.push(`${name} is ${v.now} now`);
  }
  return late.length ? `${line} (later changed: ${late.join(', ')})` : line;
}

/** Was an open item about choosing a value answered since? */
const settled = (values, item) => /\b(?:choose|decide|pick|settle|final)\b/i.test(item) && [...values].some(([name, v]) => v.old.length && item.includes(name));

/** How a command ended, from the text the model saw: LAIN writes `[exit 1]`, others write "exit code: 1". */
function outcome(body) {
  const text = String(body).replace(/\x1b\[[0-9;]*m/g, '');
  const codes = [...text.matchAll(/(?:^\[exit (-?\d+)\]\s*$|^exit(?: code)?[:\s]+(-?\d+)\s*$|\bexit code:? (\d+)\b)/gim)].pop();
  const code = codes ? Number(codes[1] ?? codes[2] ?? codes[3]) : null;
  const timed = /^\[timed out after/m.test(text);
  const verdict = /^VERDICT: (FAIL|NO OUTPUT|DUMMY|NOT RUN|PASS)\b/m.exec(text);
  const bad = timed || (code !== null ? code !== 0 : false) || Boolean(verdict && /FAIL|NOT RUN/.test(verdict[1]));
  const status = timed ? 'timed out' : code !== null ? `exit ${code}` : verdict ? verdict[1] : /^\[exit /m.test(text) ? 'error' : 'ran';
  if (!bad) return { bad, status, why: '' };
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !/^\[(?:via|exit|timed out|output truncated)|^exit(?: code)?[:\s]|^VERDICT:/i.test(l));
  let at = lines.findIndex((l) => FAILED.test(l)); if (at < 0) at = Math.max(0, lines.length - 2);
  // a Python traceback names its reason in the last line, everything else near the first failing one
  const picked = /^Traceback/.test(lines[at] || '') ? [lines[lines.length - 1]] : lines.slice(at, at + 2);
  return { bad, status, why: picked.join(' | ').slice(0, 260) };
}

/** What a report says is unfinished, and the next step it names. */
function openIn(text) {
  const line = /\bOpen: (.*)$/.exec(flat(text));   // the last line of LAIN's own report says it outright
  if (line) return /^(?:nothing|none)\b/i.test(line[1]) ? [] : [line[1]];
  return sentences(text).filter((s) => OPEN.test(s) && !NOT_OPEN.test(s) && !NOTHING_LEFT.test(s) && s.length < 400);
}
const ends = (text) => ENDS.test(flat(text)) || NOTHING_LEFT.test(text);
const nothingLeft = (text) => NOTHING_LEFT.test(text) && !openIn(text).length;
const passing = (text) => text.length < 80 && PASSING.test(text) && !NEXT.test(text);
function nextIn(text) {
  const all = sentences(text); const i = all.findIndex((s) => NEXT.test(s));
  return i < 0 ? '' : all[i];
}

/** The part of a report worth carrying: its opening, and its `Done:` / `Open:` lines when it has them. */
function gist(text) {
  const s = flat(text); const done = /\bDone: (.*?)(?= (?:Changed|Checked|Open): |$)/.exec(s);
  if (done) return `Done: ${done[1]}${(/\bOpen: (.*)$/.exec(s) || [])[1] ? `. Open: ${/\bOpen: (.*)$/.exec(s)[1]}` : ''}`;
  return s;
}

module.exports = { generated, isNudge, rulesIn, refusal, noteValues, current, settled, outcome, openIn, nextIn, ends, nothingLeft, passing, gist, sentences };
