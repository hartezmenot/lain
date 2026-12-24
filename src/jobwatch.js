'use strict';

/**
 * A RUNNING SHELL SPEAKS BEFORE IT ENDS. The model starts a job with `watch: [{ when, say }]`; the moment a printed line
 * matches `when`, LAIN tells the person `say` itself (no model in between) and hands the same news to the model.
 * Each entry speaks once, and the job is left running.
 */

const MAX_WATCH = 8;
const MAX_LINE = 2000;
const QUIET_MS = 500;   // a line with no newline yet ("Waiting for BROM... ") is read once it stops growing

// eslint-disable-next-line no-control-regex -- terminal colours are what is being removed
const plain = (s) => String(s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').trim().slice(0, MAX_LINE);

/** How the model is offered it, in every tool dialect. */
const WATCH_SCHEMA = {
  type: 'array',
  description: 'moments in a background job to announce while it runs (implies background). Each speaks once: when a printed line matches `when`, the person sees `say` at once and you are told too. '
    + 'Set it whenever the person must act, wait or not touch something, or pays by the hour: device connected, download started, first training step, error, finished on a rented GPU. Remote python needs -u.',
  items: { type: 'object', properties: {
    when: { type: 'string', description: 'case-insensitive regex for one output line, e.g. "BROM.*connected"' },
    say: { type: 'string', description: 'plain words for the person, e.g. "The phone is in BROM and downloading. Let it run, do not unplug."' },
  }, required: ['when', 'say'] },
};

/** What the model sent, checked before anything starts: { list } or { why }. */
function parse(input) {
  if (input === undefined || input === null) return { list: [] };
  if (!Array.isArray(input)) return { why: 'watch is a list of { when, say }' };
  if (input.length > MAX_WATCH) return { why: `watch takes at most ${MAX_WATCH} entries` };
  const list = [];
  for (const w of input) {
    const when = String((w && w.when) || '').trim().replace(/^\/((?:[^/\\]|\\.)+)\/[gimsuy]*$/, '$1');   // a small model writes /BROM/i
    const say = String((w && w.say) || '').replace(/\s+/g, ' ').trim();
    if (!when || !say) return { why: 'every watch entry needs both `when` and `say`' };
    try { if (new RegExp(when, 'i').test('')) return { why: `watch pattern "${when}" matches an empty line, so it would speak at once` }; } catch (e) { return { why: `watch pattern "${when}": ${e.message}` }; }
    list.push({ when, say: say.slice(0, 300), said: false });
  }
  return { list };
}

/** Follow a job's output. `list` is also what the session record keeps, so what was said is not said again after a restart. */
function arm(app, session, job, list) {
  if (!Array.isArray(list) || !list.some((w) => !w.said)) return;
  const waiting = list.filter((w) => !w.said).map((w) => ({ w, re: new RegExp(w.when, 'i') }));
  let rest = ''; let timer = null; let off = () => {};
  const read = (raw) => {
    const line = plain(raw);
    if (!line) return;
    for (const x of waiting) if (!x.w.said && x.re.test(line)) { x.w.said = true; (job._told = job._told || []).push(line); tell(app, session, job, x.w.say, line); }
    if (waiting.every((x) => x.w.said)) off();
  };
  const flush = () => { if (timer) { clearTimeout(timer); timer = null; } read(rest); };
  off = job.on('output', (chunk) => {
    const lines = (rest + String(chunk)).split(/[\r\n]+/);   // a progress bar redraws its line with \r
    rest = lines.pop().slice(-MAX_LINE);
    for (const l of lines) read(l);
    if (timer) clearTimeout(timer);
    timer = rest ? setTimeout(flush, QUIET_MS) : null;
    if (timer && timer.unref) timer.unref();
  });
  Promise.resolve(job.wait()).then(() => { flush(); off(); }).catch(() => {});
}

/** Lines worth showing while a command runs. They are QUOTED, never interpreted: LAIN does not claim a wipe worked, it shows what was printed. */
const NOTABLE = /\b(?:waiting (?:for|on)|done|complete[d]?|finished|success(?:ful|fully)?|succeeded|(?:dis)?connected|detected|verified|confirmed|saved|started|ready|listening|press|unplug|plug in|reboot(?:ing|ed)?)\b/i;
const TROUBLE = /\b(?:error|fail(?:ed|ure)?|fatal|panic|timed out|timeout|denied|refused|out of memory|no space left)\b/i;
const NO_TROUBLE = /\b(?:0|no) (?:errors?|fail(?:ed|ures?)?)\b/ig;
const BEATS = [60, 180, 600, 1800].map((s) => s * 1000);
const GAP_MS = 5000;   // a command shorter than this says nothing, and a chatty one speaks at most this often

/**
 * EVERY LONG COMMAND IS FOLLOWED, foreground or background: notable lines as they are printed, and "still running" when
 * none came for a while. LAIN does this itself, so it works while the model waits; the model is not woken.
 */
function monitor(app, session, job, { beats = BEATS, gap = GAP_MS } = {}) {
  if (!app || !app.ui || !app.ui.enabled) return;
  const label = String(job.label || job.command).split('\n')[0].slice(0, 80);
  let said = Date.now(); let printed = null; let last = ''; let rest = '';
  let n = 0; let fresh = false; let next = null; let quoted = '';
  let beat = null; let soon = null; let over = false;
  const note = (text, level) => { try { if (app.session === session) app.ui.noteSystem(`${label}: ${text}`, level); } catch { /* no renderer */ } };
  const later = (fn, ms) => { const t = setTimeout(fn, Math.max(0, ms)); if (t.unref) t.unref(); return t; };
  const arrange = () => {
    clearTimeout(beat);
    beat = later(() => {
      const { span } = require('./usbwatch');
      const quiet = printed === null || !fresh;
      // Past the last mark only a job that still prints is news.
      if (n < beats.length || fresh) {
        note(`still running, ${quiet ? `nothing new for ${span(Date.now() - (printed || said))}` : 'printing output'}.${last ? ` Last line: ${last.slice(0, 160)}` : ' It has printed nothing yet.'}`, 'info');
      }
      if (n >= beats.length) said = Date.now();
      n += 1; fresh = false;
      arrange();
    }, said + beats[Math.min(n, beats.length - 1)] - Date.now());
  };
  const speak = () => {
    soon = null;
    const x = next; next = null;
    if (over || !x || x.line === quoted || (job._told || []).includes(x.line)) return;   // its `watch` already said it
    quoted = x.line; said = Date.now(); n = 0; fresh = false;
    note(x.line.slice(0, 200), x.bad ? 'warn' : 'info');
    arrange();
  };
  const read = (raw) => {
    const line = plain(raw);
    if (!line) return;
    last = line; printed = Date.now(); fresh = true;
    const bad = TROUBLE.test(line.replace(NO_TROUBLE, ''));
    if (!bad && !NOTABLE.test(line)) return;
    if (!next || bad || !next.bad) next = { line, bad };   // the newest line, but trouble is not pushed out by good news
    if (!soon) soon = later(speak, said + gap - Date.now());
  };
  let hold = null;
  const off = job.on('output', (chunk) => {
    const lines = (rest + String(chunk)).split(/[\r\n]+/);
    rest = lines.pop().slice(-MAX_LINE);
    for (const l of lines) read(l);
    clearTimeout(hold);
    if (rest) hold = later(() => { read(rest); }, QUIET_MS);
  });
  const end = () => { over = true; for (const t of [beat, soon, hold]) clearTimeout(t); off(); };
  Promise.resolve(job.wait()).then(end, end);
  arrange();
}

/** How a background command ended, kept on screen: its last line, or that it printed nothing. */
function ended(app, session, { label, ok, cancelled, summary, tail }) {
  if (!app.ui || !app.ui.enabled || app.session !== session) return;
  const last = String(tail || '').split(/[\r\n]+/).map(plain).filter(Boolean).pop();
  app.ui.noteSystem(`${String(label).split('\n')[0].slice(0, 80)}: ${cancelled ? 'stopped' : ok ? 'finished' : 'failed'} · ${summary}. ${last ? `Last line: ${last.slice(0, 160)}` : 'It printed nothing, so the result is not confirmed.'}`, ok || cancelled ? 'info' : 'warn');
}

function tell(app, session, job, say, line) {
  const label = job.label || String(job.command).slice(0, 80);
  try {
    if (app.ui && app.ui.enabled && app.session === session) app.ui.noteSystem(`${label}: ${say}`, 'info');   // stays in the conversation
  } catch { /* the live row below still says it */ }
  try { require('./notify').attention(app, 'BACKGROUND_UPDATE', `${label}: ${say}`, { jobId: job.id }); } catch { /* best effort */ }
  require('./bgdetach').progress(app, session, { jobId: job.id, label, say, line });
}

module.exports = { WATCH_SCHEMA, parse, arm, monitor, ended, MAX_WATCH, QUIET_MS };
