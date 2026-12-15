'use strict';

/**
 * BENCH-GATE — the per-release regression check over a recorded bench run.
 *
 *   node tools/dev/bench-cli/gate.js [results.json] [--strict]
 *
 * The recorded run IS the baseline: every CLI must still pass every task, and
 * no CLI's average tokens/task may exceed its recorded baseline by more than
 * the tolerance (default +20%; wall-time is reported but not gated — it is too
 * noisy across warmed caches to police, token counts are the robust part).
 * Exit 0 = gate holds, 1 = regression, 2 = usage/IO error.
 *
 * `--strict` tightens the token tolerance to +5% — for a release cut, where a
 * drift that small is worth a human look. Change the baseline by re-running
 * run.js + report.js and committing the new results-q2.json; the gate then
 * guards the new line.
 */

const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const strict = argv.includes('--strict');
const file = argv.find((a) => !a.startsWith('--')) || path.join(__dirname, 'results-q2.json');
const TOKEN_TOLERANCE = strict ? 1.05 : 1.2;

function aggregates(rows, cli) {
  const rs = rows.filter((r) => r.cli === cli);
  if (!rs.length) return null;
  const passed = rs.filter((r) => r.pass).length;
  return {
    tasks: rs.length,
    passed,
    tokPerTask: rs.reduce((a, r) => a + (r.promptTokens || 0) + (r.completionTokens || 0), 0) / rs.length,
    secPerTask: rs.reduce((a, r) => a + (r.seconds || 0), 0) / rs.length,
  };
}

function main() {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')); }
  catch (e) { console.error(`gate: cannot read ${file}: ${e.message}`); return 2; }
  const rows = doc.results || [];
  if (!rows.length) { console.error('gate: no results in file'); return 2; }

  // The baseline is each CLI's own recorded average in THIS file — but a gate
  // over a file compared to itself can only catch pass-rate loss, so the
  // token budget is anchored to the committed budgets below (the numbers the
  // README/BENCHMARKS-CLI.md tables publish). Update them only by re-running
  // the bench and saying so in the commit.
  const BUDGETS = {
    pi: { tokPerTask: 6303 },
    lain: { tokPerTask: 17053 },
    codex: { tokPerTask: 33293 },
    opencode: { tokPerTask: 34173 },
    claude: { tokPerTask: 70069 },
  };

  let failures = 0;
  console.log(`BENCH-GATE ${strict ? '(strict)' : ''} — ${path.basename(file)} (token tolerance +${Math.round((TOKEN_TOLERANCE - 1) * 100)}% over budget)`);
  for (const cli of Object.keys(BUDGETS)) {
    const a = aggregates(rows, cli);
    if (!a) { console.log(`  ${cli.padEnd(9)} no rows — skipped`); continue; }
    const budget = BUDGETS[cli].tokPerTask * TOKEN_TOLERANCE;
    const passOk = a.passed === a.tasks;
    const tokOk = a.tokPerTask <= budget;
    if (!passOk) failures += 1;
    if (!tokOk) failures += 1;
    console.log(`  ${cli.padEnd(9)} pass ${a.passed}/${a.tasks} ${passOk ? 'ok' : 'FAIL'} · `
      + `${Math.round(a.tokPerTask).toLocaleString('en-US')} tok/task (budget ${Math.round(budget).toLocaleString('en-US')}) ${tokOk ? 'ok' : 'FAIL'} · `
      + `${a.secPerTask.toFixed(1)}s/task`);
  }
  console.log(failures ? `gate: ${failures} failure(s)` : 'gate: holds');
  return failures ? 1 : 0;
}

process.exit(main());
