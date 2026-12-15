'use strict';

/**
 * BENCH-CLI BAR CHART — wall time per task, grouped by CLI (the companion to
 * report.js's pass-vs-cost scatter, same colours per CLI).
 *
 *   node tools/dev/bench-cli/bars.js <results.json> [out.svg]
 *
 * Bars are per-task wall seconds in runner task order; the mark under each
 * bar is ✓ for pass; the group caption gives passed count, total time and
 * average tokens per task. Failed tasks render grey (none in the Q2 run).
 */

const fs = require('fs');
const path = require('path');

const resultsPath = process.argv[2];
const out = process.argv[3] || path.join(__dirname, '..', '..', '..', 'docs/media/bench-cli-bars.svg');
if (!resultsPath) { console.error('usage: node bars.js <results.json> [out.svg]'); process.exit(2); }

const data = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
const rows = data.results || [];
const ORDER = ['pi', 'opencode', 'lain', 'claude', 'codex'];
const TASKS = ['chat', 'code', 'wc', 'bugfix', 'feature', 'refactor'];
const COLORS = { pi: '#6e5494', opencode: '#1f7a6d', lain: '#b1651f', claude: '#2b5aa6', codex: '#8a3324' };

const W = 980, H = 560, AXIS_Y = 440, X0 = 70, X1 = 950;
const maxSec = Math.max(...rows.map((r) => r.seconds || 0), 1);
const yMax = Math.ceil(maxSec / 30) * 30;
const yOf = (s) => AXIS_Y - (s / yMax) * (AXIS_Y - 90);

const grid = [];
for (let v = 0; v <= yMax; v += 30) {
  const y = yOf(v);
  grid.push(`<line x1="${X0}" y1="${y.toFixed(1)}" x2="${X1}" y2="${y.toFixed(1)}" stroke="#e3e3ee" stroke-width="1"/>`);
  grid.push(`<text x="${X0 - 8}" y="${(y + 4).toFixed(1)}" font-size="11" text-anchor="end" fill="#888">${v}s</text>`);
}

const pitch = (X1 - X0) / ORDER.length;
const bars = [];
ORDER.forEach((cli, gi) => {
  const gx = X0 + gi * pitch;
  const rs = TASKS.map((t) => rows.find((r) => r.cli === cli && r.task === t) || null);
  rs.forEach((r, ti) => {
    if (!r) return;
    const x = gx + 18 + ti * 24;
    const h = Math.max(2, AXIS_Y - yOf(r.seconds || 0));
    const fill = r.pass ? COLORS[cli] : '#999999';
    const tok = (r.promptTokens || 0) + (r.completionTokens || 0);
    bars.push(`<rect class="bar" x="${x.toFixed(1)}" y="${(AXIS_Y - h).toFixed(1)}" width="21" height="${h.toFixed(1)}" fill="${fill}" rx="3"><title>${cli} · ${r.task} — ${r.pass ? 'pass' : 'FAIL'} · ${r.seconds}s · ${tok.toLocaleString('en-US')} tok</title></rect>`);
    bars.push(`<text x="${(x + 10.5).toFixed(1)}" y="${(AXIS_Y - h - 5).toFixed(1)}" font-size="11" text-anchor="middle" fill="#333">${Math.round(r.seconds)}s</text>`);
    bars.push(`<text x="${(x + 10.5).toFixed(1)}" y="456" font-size="13" text-anchor="middle" fill="${r.pass ? '#1e8449' : '#b3261e'}">${r.pass ? '✓' : '✗'}</text>`);
  });
  const passed = rs.filter((r) => r && r.pass).length;
  const scored = rs.filter(Boolean).length;
  const total = rs.reduce((a, r) => a + (r ? r.seconds || 0 : 0), 0);
  const tog = rs.reduce((a, r) => a + (r ? (r.promptTokens || 0) + (r.completionTokens || 0) : 0), 0);
  const avgTok = scored ? Math.round(tog / scored) : 0;
  const cx = gx + pitch / 2;
  bars.push(`<text x="${cx.toFixed(1)}" y="478" font-size="14" font-weight="bold" text-anchor="middle" fill="#1a1a2e">${cli}</text>`);
  bars.push(`<text x="${cx.toFixed(1)}" y="496" font-size="10.5" text-anchor="middle" fill="#666">${passed}/${scored} · ${Math.round(total)}s · ${avgTok.toLocaleString('en-US')} tok/task</text>`);
});

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="DejaVu Sans, sans-serif">
<rect width="100%" height="100%" fill="#ffffff"/>
<text x="490" y="34" font-size="21" font-weight="bold" text-anchor="middle" fill="#1a1a2e">Same Strata Qwen4-35B-A3B, five CLIs — wall time per task</text>
<text x="490" y="58" font-size="13" text-anchor="middle" fill="#555">PolyStrata server on RX 5500 XT 8 GB (gfx1012) · Heretic UD-Q2_K_XL · 32K context · lower is better</text>
<style>
  .bar { transition: opacity .15s ease; transform-box: fill-box; transform-origin: bottom center; transition: transform .15s ease, opacity .15s ease; }
  .bar:hover { transform: scaleY(1.04); opacity: .82; }
</style>
${grid.join('\n')}
<line x1="${X0}" y1="${AXIS_Y}" x2="${X1}" y2="${AXIS_Y}" stroke="#999" stroke-width="1.5"/>
${bars.join('\n')}
<text x="490" y="528" font-size="12" text-anchor="middle" fill="#59636e">Each group, left to right: chat · code · wc · bugfix · feature · refactor. Hover a bar for its exact numbers.</text>
</svg>
`;
fs.writeFileSync(out, svg);
console.log(`bars -> ${out}`);
