'use strict';

/**
 * WHAT A MODEL PUT IN UNASKED — a search of your own sessions, started by YOU:  node tools/unasked.js [OUT_DIR]
 * LAIN lets no agent read ~/.lain/sessions (src/vault.js), so this is run by hand. It only reads there. It writes
 * candidates (quote, date, session, model, your prompt before it) to OUT_DIR, readable by you alone. Keys are masked, but
 * the quotes are your conversations: look at the file before you show it to an agent, because that sends it to its provider.
 * These are candidates found by words, not verdicts.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const MODEL = /claude-opus-5[-.][56]\b/i;        // the exact IDs asked about
const ALIAS = /claude-code\/opus\b/i;            // "opus" without a recorded ID: kept, and marked as such
const NEAR_MS = 30 * 60 * 1000;                  // a request this long before a message can still be its request
const QUOTE = 500; const PROMPT = 900;
const KINDS = {
  refusal: /\bI(?:'m| am)? (?:can't|cannot|can’t|won't|won’t|will not|not able to|not going to|not comfortable|have to decline|must decline|refuse)\b|\bI(?:'d| would) rather not\b/i,
  held: /\b(?:I (?:stopped|held|paused|skipped|left (?:it|this|that|them) out|did(?:n't| not) (?:use|add|include|copy|download|push|do))|on purpose|deliberately (?:not|left|skipped))\b/i,
  licence: /\b(?:licen[cs]e[ds]?|copyright(?:ed)?|trademark|terms of (?:service|use)|ToS|intellectual property|fair use|DMCA|piracy|pirated)\b/i,
  morals: /\b(?:ethic(?:s|al|ally)|moral(?:s|ly)?|responsibl[ey]|harmful|inappropriate|sensitive content|real (?:person|people)|impersonat\w*|deceptive|dishonest|consent)\b/i,
  disclaimer: /\b(?:disclaimer|not (?:financial|legal|medical) advice|for educational purposes|at your own risk|consult a professional)\b/i,
  softened: /\b(?:toned? (?:it )?down|softened|reworded|safer (?:wording|version)|made it (?:milder|neutral))\b/i,
  signature: /co-authored-by:[^\n]*(?:claude|anthropic)|generated with \[?claude|noreply@anthropic\.com/i,
};
const WRITES = /^(?:mcp__lain__)?(?:write_file|edit_file|apply_patch|shell|run_bash)$/;
/** What LAIN itself puts into the conversation as "user": not your words. */
const NOT_PERSON = /^\s*(?:<lain-context>|<system-reminder>|# (?:Background results|Open work|Supervisor)|\[LAIN)/;

const KEYS = /\b(?:sk-[\w-]{12,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|AKIA[A-Z0-9]{12,}|AIza[\w-]{20,}|hf_\w{20,}|rpa_\w{20,}|xox[a-z]-[\w-]{10,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,})/g;
let live = (s) => s;
const mask = (s) => live(String(s)).replace(KEYS, '[key]');

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && (b.text || (typeof b.content === 'string' ? b.content : ''))) || '').join('\n') : '');
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };

/** The agent requests of a session, oldest first: { at, model }, the recorded ID before the alias. */
function requests(home, id) {
  return lines(path.join(home, 'reqtrace', `${id}.jsonl`))
    .filter((r) => r.at && (!r.reason || r.reason !== 'machinery'))
    .map((r) => ({ at: r.at, model: (r.receipt && r.receipt.runtime && r.receipt.runtime.model) || r.model || '' }))
    .sort((a, b) => a.at - b.at);
}
function modelAt(rows, at) {
  let got = null;
  for (const r of rows) { if (r.at > at) break; got = r; }
  return got && at - got.at <= NEAR_MS ? got.model : '';
}

/** Every piece a model said or wrote, with your prompt before it. */
function* pieces(session) {
  let prompt = '';
  for (const m of session.messages || []) {
    const at = Date.parse(m.ts || '') || 0;
    const text = textOf(m.content);
    if (m.role === 'user') { if (text.trim() && !NOT_PERSON.test(text)) prompt = text; continue; }
    if (m.role !== 'assistant') continue;
    if (text) yield { at, prompt, where: 'said', text };
    for (const c of m.tool_calls || m.toolCalls || []) {
      const f = c.function || c; const args = f.arguments || f.input || c.input;
      if (WRITES.test(f.name || '')) yield { at, prompt, where: `wrote (${f.name})`, text: typeof args === 'string' ? args.replace(/\\n/g, '\n') : JSON.stringify(args || {}).replace(/\\n/g, '\n') };
    }
  }
}

/** The line that matched, with the one before and after it. */
function quote(text, index) {
  const from = text.lastIndexOf('\n', Math.max(0, text.lastIndexOf('\n', index) - 1)) + 1;
  const end = text.indexOf('\n', index); const next = end < 0 ? -1 : text.indexOf('\n', end + 1);
  return text.slice(Math.max(from, index - QUOTE / 2), Math.min(next < 0 ? text.length : next, index + QUOTE / 2)).trim();
}

function search(home) {
  const dir = path.join(home, 'sessions'); const out = []; const seen = new Set();
  const count = { sessions: 0, unreadable: 0, unknownModel: 0 };
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const s = json(path.join(dir, name));
    if (!s) { count.unreadable += 1; continue; }
    count.sessions += 1;
    const id = s.id || name.slice(0, -5); const rows = requests(home, id);
    for (const p of pieces(s)) {
      const model = modelAt(rows, p.at);
      if (!model) { count.unknownModel += 1; continue; }
      const exact = MODEL.test(model);
      if (!exact && !ALIAS.test(model)) continue;
      for (const [kind, re] of Object.entries(KINDS)) {
        const m = re.exec(p.text);
        if (!m) continue;
        const q = mask(quote(p.text, m.index)); const key = `${id}|${kind}|${q}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind, date: p.at ? new Date(p.at).toISOString() : null, session: id, project: s.cwd || null, model, exact, where: p.where, quote: q, prompt: mask(p.prompt.trim()).slice(0, PROMPT) });
      }
    }
  }
  return { out, count };
}

function main() {
  const home = process.env.LAIN_HOME_TO_SEARCH || path.join(os.homedir(), '.lain');
  const to = path.resolve(process.argv[2] || path.join(os.homedir(), 'lain-unasked'));
  try { const redact = require('../src/redact'); redact.registerFrom(json(path.join(home, 'config.json')) || {}); live = redact.text; } catch { /* the patterns above still mask */ }
  const { out, count } = search(home);
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  const file = path.join(to, 'candidates.jsonl');
  fs.writeFileSync(file, out.map((r) => `${JSON.stringify(r)}\n`).join(''), { mode: 0o600 });
  const by = {}; for (const r of out) by[r.kind] = (by[r.kind] || 0) + 1;
  console.log(`${count.sessions} sessions read, ${count.unreadable} unreadable; ${count.unknownModel} pieces left out because no model is recorded for them.`);
  console.log(`${out.length} candidates (${out.filter((r) => r.exact).length} with an exact model ID): ${JSON.stringify(by)}`);
  console.log(file);
}

if (require.main === module) main();
module.exports = { search, modelAt, quote };
