'use strict';

/** THE FEATURE LEDGER — which of LAIN's own tools and commands real work uses. LAIN counts; the model does nothing.
 *  Names only, never arguments. Tests and benchmarks have their own LAIN home, so they never reach the person's counts.
 *  It sees what runs through LAIN: a tool another harness brought itself is counted apart ('outside'), and work done in a
 *  harness started without LAIN is not seen at all. So "no use" is a reason to look, never proof. */

const fs = require('fs');
const path = require('path');

const FILE = /^features-\d{4}-\d{2}\.jsonl$/;
/** Too little history to call anything unused. */
const ENOUGH_CALLS = 500;
const ENOUGH_DAYS = 7;
const DAY = 86_400_000;

function dir() { return path.join(require('./config').configDir(), 'usage'); }

/** kind: 'tool' | 'command' | 'outside'. via: how it was reached ('call_tool', 'runtime', a runtime's id). */
function note({ kind = 'tool', name, ok = true, via = null, cwd = null, at = Date.now() }) {
  if (!name) return;
  try {
    const row = { at, kind, name: String(name).slice(0, 80), ok: Boolean(ok) };
    if (via) row.via = via;
    if (cwd) row.project = path.basename(cwd);
    fs.mkdirSync(dir(), { recursive: true });
    fs.appendFileSync(path.join(dir(), `features-${new Date(at).toISOString().slice(0, 7)}.jsonl`), `${JSON.stringify(row)}\n`);
  } catch { /* counting never ends a turn */ }
}

/** Every row, added up: { since, calls, tools, commands, outside }, each a Map name → { uses, failed, last }. */
function read() {
  const out = { since: null, calls: 0, tools: new Map(), commands: new Map(), outside: new Map() };
  let files = [];
  try { files = fs.readdirSync(dir()).filter((f) => FILE.test(f)).sort(); } catch { return out; }
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(path.join(dir(), f), 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      let r; try { r = JSON.parse(line); } catch { continue; }
      if (!r || !r.name) continue;
      const into = r.kind === 'command' ? out.commands : r.kind === 'outside' ? out.outside : out.tools;
      const c = into.get(r.name) || { uses: 0, failed: 0, last: 0 };
      c.uses += 1; if (!r.ok) c.failed += 1; c.last = Math.max(c.last, r.at || 0);
      into.set(r.name, c);
      if (into === out.tools) out.calls += 1;
      if (r.at && (!out.since || r.at < out.since)) out.since = r.at;
    }
  }
  return out;
}

/** The ledger beside what LAIN has today. `enough`: whether "not used" means anything yet. */
function report(app = null, now = Date.now()) {
  const l = read();
  const core = require('./tools/core');
  const hidden = Object.keys(core.deferred(app));
  const shown = [...new Set([...core.CORE, ...require('./tools').names(app)])];
  const commands = [...require('./commands').REGISTRY.values()].filter((c) => !c.hidden).map((c) => c.name);
  const idle = (names, used) => names.filter((n) => !used.has(n)).sort();
  return {
    ...l, days: l.since ? (now - l.since) / DAY : 0,
    enough: l.calls >= ENOUGH_CALLS && l.since !== null && now - l.since >= ENOUGH_DAYS * DAY,
    idleShown: idle(shown, l.tools), idleHidden: idle(hidden.filter((n) => !shown.includes(n)), l.tools), idleCommands: idle(commands, l.commands),
  };
}

const sum = (m) => [...m.values()].reduce((k, c) => k + c.uses, 0);
const top = (m, max) => [...m.entries()].sort((a, b) => b[1].uses - a[1].uses).slice(0, max)
  .map(([n, c]) => `${n} ${c.uses}${c.failed ? ` (${c.failed} failed)` : ''}`).join(' · ');

/** The report as lines. Short for /lain; `full` (/lain usage) names everything. */
function say(r, { full = false } = {}) {
  if (!r.since) return ['Feature use: nothing counted yet. Counting starts with the next tool call.'];
  const out = [`Feature use since ${new Date(r.since).toISOString().slice(0, 10)}: ${r.calls} LAIN tool call(s), ${sum(r.commands)} command(s), ${sum(r.outside)} call(s) to another harness's own tools`];
  if (!full) {
    out.push(`Not used yet: ${r.idleShown.length} offered tool(s), ${r.idleHidden.length} behind tool_search, ${r.idleCommands.length} command(s). /lain usage names them.`);
    return out;
  }
  if (r.tools.size) out.push(`Tools: ${top(r.tools, Infinity)}`);
  if (r.commands.size) out.push(`Commands: ${top(r.commands, Infinity)}`);
  if (r.outside.size) out.push(`Another harness's own tools: ${top(r.outside, Infinity)}`);
  out.push(`Not used yet, offered: ${r.idleShown.join(', ') || 'none'}`);
  out.push(`Not used yet, behind tool_search: ${r.idleHidden.join(', ') || 'none'}`);
  out.push(`Not used yet, commands: ${r.idleCommands.join(', ') || 'none'}`);
  out.push(r.enough ? 'Unused is a reason to look, not proof: rare features such as recovery still matter.'
    : `Too early to call anything unused: that needs ${ENOUGH_DAYS} days and ${ENOUGH_CALLS} tool calls.`);
  out.push('Work in a harness started outside LAIN is not counted.');
  return out;
}

module.exports = { note, read, report, say, ENOUGH_CALLS, ENOUGH_DAYS };
