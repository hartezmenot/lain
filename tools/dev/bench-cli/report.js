'use strict';

/**
 * BENCH-CLI REPORT — FrontierHarness-style aggregates from results.json.
 *
 *   node tools/dev/bench-cli/report.js <results.json> [--svg out.svg]
 *
 * Per CLI: pass rate (passes / scored tasks), average tokens per task
 * (local "cost": prompt + completion, failed attempts included), tokens per
 * pass, average wall time per task, time per pass, cache hit rate.
 * Prints markdown tables (cost per pass, cost per task, quality, speed)
 * and optionally writes the pass-rate-vs-cost scatter as SVG.
 * Local inference is $0, so cost is reported in tokens, never dollars.
 */

const fs = require('fs');

const [, , resultsPath, svgArg] = process.argv;
const svgOut = svgArg === '--svg' ? process.argv[4] : null;
if (!resultsPath) { console.error('usage: node report.js <results.json> [--svg out.svg]'); process.exit(2); }

const data = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
const rows = data.results || [];
const clis = [...new Set(rows.map((r) => r.cli))];

function agg(cli) {
  const rs = rows.filter((r) => r.cli === cli);
  const scored = rs.length;
  const passes = rs.filter((r) => r.pass).length;
  const tokens = rs.reduce((a, r) => a + (r.promptTokens || 0) + (r.completionTokens || 0), 0);
  const prompt = rs.reduce((a, r) => a + (r.promptTokens || 0), 0);
  const cached = rs.reduce((a, r) => a + (r.cachedTokens || 0), 0);
  const seconds = rs.reduce((a, r) => a + (r.seconds || 0), 0);
  const measured = rs.every((r) => r.tokensMeasured);
  const rate = scored ? passes / scored : 0;
  return {
    cli, scored, passes, rate,
    avgTokens: scored ? tokens / scored : 0,
    tokensPerPass: passes ? tokens / passes : Infinity,
    avgSeconds: scored ? seconds / scored : 0,
    secondsPerPass: passes ? seconds / passes : Infinity,
    totalSeconds: seconds,
    cacheHit: prompt ? cached / prompt : 0,
    measured,
  };
}
const table = clis.map(agg);
const fmtT = (s) => (!Number.isFinite(s) ? '—' : `${Math.round(s)}s`);
const fmtTok = (n) => (!Number.isFinite(n) ? '—' : Math.round(n).toLocaleString('en-US'));
const byRate = [...table].sort((a, b) => b.rate - a.rate || a.avgTokens - b.avgTokens);
const byCostPass = [...table].sort((a, b) => a.tokensPerPass - b.tokensPerPass);
const byCostTask = [...table].sort((a, b) => a.avgTokens - b.avgTokens);
const bySpeed = [...table].sort((a, b) => a.secondsPerPass - b.secondsPerPass);

console.log(`Model: ${data.model} · tasks: ${[...new Set(rows.map((r) => r.task))].join(', ')} · attempts/task: 1 · generated ${data.generatedAt}\n`);

console.log('### Cost per pass (fewest tokens per solved task first)\n');
console.log('| # | CLI | Tokens per pass |');
console.log('|---|---|---:|');
byCostPass.forEach((r, i) => console.log(`| ${i + 1} | ${r.cli} | ${r.passes ? fmtTok(r.tokensPerPass) : '—'} |`));

console.log('\n### Average cost per task (tokens, failed attempts included)\n');
console.log('| # | CLI | Avg tokens/task | Cache hit |');
console.log('|---|---|---:|---:|');
byCostTask.forEach((r, i) => console.log(`| ${i + 1} | ${r.cli} | ${fmtTok(r.avgTokens)} | ${(r.cacheHit * 100).toFixed(1)}% |`));

console.log('\n### Quality (pass rate)\n');
console.log('| # | CLI | Pass rate | Passed |');
console.log('|---|---|---:|---:|');
byRate.forEach((r, i) => console.log(`| ${i + 1} | ${r.cli} | ${(r.rate * 100).toFixed(1)}% | ${r.passes}/${r.scored} |`));

console.log('\n### Speed (time per pass, then average time per task)\n');
console.log('| # | CLI | Time/pass | Avg time/task | Total |');
console.log('|---|---|---:|---:|---:|');
bySpeed.forEach((r, i) => console.log(`| ${i + 1} | ${r.cli} | ${fmtT(r.secondsPerPass)} | ${fmtT(r.avgSeconds)} | ${fmtT(r.totalSeconds)} |`));

console.log('\n### Per-task detail\n');
for (const cli of clis) {
  const rs = rows.filter((r) => r.cli === cli);
  console.log(`- **${cli}**: ${rs.map((r) => `${r.task}=${r.pass ? 'pass' : 'FAIL'} ${r.seconds}s ${fmtTok((r.promptTokens || 0) + (r.completionTokens || 0))}tok`).join(' · ')}`);
}
if (table.some((r) => !r.measured)) console.log('\nNote: at least one run has no server-log token lines (tokensMeasured=false) — its token figures are 0 and must not be compared.');

if (svgOut) {
  const W = 980, H = 560, L = 90, R = 40, T = 132, B = 90;
  const maxTok = Math.max(...table.map((r) => r.avgTokens), 1) * 1.15;
  const minTok = Math.min(...table.map((r) => r.avgTokens).filter((v) => v > 0), maxTok) * 0.8;
  const x = (v) => L + ((Math.log(Math.max(v, 1)) - Math.log(minTok)) / (Math.log(maxTok) - Math.log(minTok))) * (W - L - R);
  const xTicks = [5000, 10000, 20000, 40000, 80000].filter((v) => v >= minTok && v <= maxTok);
  const y = (v) => H - B - (v * (H - T - B));
  const colors = ['#6e5494', '#1f7a6d', '#b1651f', '#2b5aa6', '#8a3324'];
  const sorted = [...table].sort((a, b) => a.avgTokens - b.avgTokens);
  // Point labels carry the headline numbers (name · pass % · tok/task), placed by
  // sorted position so neighbours never collide: the two cheapest above-right, the
  // middle pair split below (left-anchored-end / right-anchored-start), the dearest
  // above-left. Hover (CSS-only in SVG: GitHub strips scripts, keeps declarative
  // style) enlarges the point and reveals the full per-pass numbers as a tooltip.
  const place = [
    { dx: 16, dy: -18, anchor: 'start' },
    { dx: 16, dy: -18, anchor: 'start' },
    { dx: -16, dy: 36, anchor: 'end' },
    { dx: 16, dy: 36, anchor: 'start' },
    { dx: -16, dy: -18, anchor: 'end' },
  ];
  const pts = sorted.map((r, i) => {
    const cx = x(r.avgTokens), cy = y(r.rate);
    const label = `${r.cli} ${Math.round(r.rate * 100)}% · ${fmtTok(r.avgTokens)}`;
    const pl = place[Math.min(i, place.length - 1)] || { dx: 16, dy: -18, anchor: 'start' };
    const tip = `${r.cli}: ${Math.round(r.rate * 100)}% pass · ${fmtTok(r.avgTokens)} tok/task · ${fmtTok(r.tokensPerPass)} tok/pass · ${fmtT(r.secondsPerPass)}/pass`;
    const tx = Math.max(200, Math.min(W - 200, cx));
    const ty = r.rate > 0.9 ? cy + 66 : cy - 30;
    const color = colors[table.indexOf(r) % colors.length];
    return `  <g class="pt">\n  <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10" fill="${color}" stroke="#ffffff" stroke-width="2"/>\n  <text class="lab" x="${(cx + pl.dx).toFixed(1)}" y="${(cy + pl.dy).toFixed(1)}" text-anchor="${pl.anchor}" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="15" fill="#1f2328">${label}</text>\n  <text class="tip" x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="15" font-weight="700" fill="${color}">${tip}</text>\n  </g>`;
  }).join('\n');
  const legend = table.map((r, i) => {
    const lx = L + i * 170;
    return `  <circle cx="${lx + 7}" cy="92" r="7" fill="${colors[i % colors.length]}" stroke="#ffffff" stroke-width="1.5"/>\n  <text x="${lx + 22}" y="97" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="15" fill="#1f2328">${r.cli}</text>`;
  }).join('\n');
  const xticks = xTicks.map((v) => {
    const tx = x(v);
    return `  <line x1="${tx.toFixed(1)}" y1="${T}" x2="${tx.toFixed(1)}" y2="${H - B}" stroke="#eef1f4" stroke-width="1"/>\n  <text x="${tx.toFixed(1)}" y="${H - B + 24}" text-anchor="middle" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="13" fill="#59636e">${v / 1000}k</text>`;
  }).join('\n');
  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const gy = y(f);
    return `  <line x1="${L}" y1="${gy.toFixed(1)}" x2="${W - R}" y2="${gy.toFixed(1)}" stroke="#d0d7de" stroke-width="1"/>\n  <text x="${L - 12}" y="${(gy + 5).toFixed(1)}" text-anchor="end" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="14" fill="#59636e">${Math.round(f * 100)}%</text>`;
  }).join('\n');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Pass rate versus average tokens per task">
  <rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>
  <text x="${L}" y="38" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="24" font-weight="700" fill="#1f2328">Pass rate vs average cost per task</text>
  <text x="${L}" y="62" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="14" fill="#59636e">Local model: cost is tokens (prompt + completion), failed attempts included. Cost axis logarithmic. Top-left is best. Hover a point for its numbers.</text>
  <style>
    .pt circle { transition: transform .15s ease; transform-box: fill-box; transform-origin: center; }
    .pt:hover circle { transform: scale(1.45); }
    .pt .lab { opacity: .78; transition: opacity .15s ease; }
    .pt:hover .lab { opacity: 1; font-weight: 700; }
    .pt .tip { opacity: 0; transition: opacity .15s ease; pointer-events: none; }
    .pt:hover .tip { opacity: 1; }
  </style>
${legend}
${grid}
  <line x1="${L}" y1="${T}" x2="${L}" y2="${H - B}" stroke="#57606a" stroke-width="1.5"/>
  <line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" stroke="#57606a" stroke-width="1.5"/>
${xticks}
${pts}
  <text x="${(L + W - R) / 2}" y="${H - 28}" text-anchor="middle" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="15" fill="#1f2328">Average tokens per task</text>
  <text x="26" y="${(T + H - B) / 2}" text-anchor="middle" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="15" fill="#1f2328" transform="rotate(-90 26 ${(T + H - B) / 2})">Pass rate</text>
  <text x="${L + 10}" y="${H - B - 36}" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="14" fill="#59636e">In plain words: 1 token ≈ ¾ of a word. 6,303 tokens ≈ 16 pages re-read per task;</text>
  <text x="${L + 10}" y="${H - B - 14}" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="14" fill="#59636e">70,069 tokens ≈ 175 pages (a novel) re-read per task. The server must read every token first.</text>
</svg>
`;
  fs.writeFileSync(svgOut, svg);
  console.log(`\nchart -> ${svgOut}`);

  // ---- Companion charts (FrontierHarness set): ranked bars + pass-vs-time scatter ----
  const outPath = (name) => (svgOut.includes('bench-cli.svg') ? svgOut.replace('bench-cli.svg', name) : svgOut.replace(/\.svg$/, `-${name}`));
  const colorOf = (r) => colors[table.indexOf(r) % colors.length];
  function rankedBars(file, title, subtitle, sortedRows, valueOf, displayOf, note) {
    const BW = 980, rowH = 58, top = 118, BH = top + sortedRows.length * rowH + 64;
    const maxV = Math.max(...sortedRows.map(valueOf), 1);
    const bx = 210, bw = 620;
    const rowsSvg = sortedRows.map((r, i) => {
      const y = top + i * rowH;
      const w = Math.max(3, (valueOf(r) / maxV) * bw);
      return `  <text x="${bx - 14}" y="${y + 30}" text-anchor="end" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="16" fill="#1f2328">${String(i + 1).padStart(2, '0')} ${r.cli}</text>\n  <rect class="bar" x="${bx}" y="${y}" width="${w.toFixed(1)}" height="34" rx="6" fill="${colorOf(r)}"><title>${r.cli}: ${displayOf(r)}</title></rect>\n  <text x="${(bx + w + 12).toFixed(1)}" y="${y + 24}" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="16" font-weight="700" fill="#1f2328">${displayOf(r)}</text>`;
    }).join('\n');
    const svg2 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${BW} ${BH}" width="${BW}" height="${BH}" role="img" aria-label="${title}">
  <rect x="0" y="0" width="${BW}" height="${BH}" fill="#ffffff"/>
  <text x="36" y="40" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="26" font-weight="700" fill="#1f2328">${title}</text>
  <text x="36" y="66" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="14" fill="#59636e">${subtitle}</text>
  <style>
    .bar { transition: opacity .15s ease; }
    .bar:hover { opacity: .75; }
  </style>
${rowsSvg}
  <text x="36" y="${BH - 18}" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="14" fill="#59636e">${note}</text>
</svg>
`;
    fs.writeFileSync(outPath(file), svg2);
    console.log(`chart -> ${outPath(file)}`);
  }
  rankedBars('bench-cost-pass.svg', 'Cost per pass',
    'Fewest tokens per solved task first. Local model: cost is tokens, not dollars.',
    byCostPass, (r) => r.tokensPerPass, (r) => (r.passes ? `${fmtTok(r.tokensPerPass)} tok` : '—'),
    'In plain words: 1 token ≈ ¾ of a word; 70,069 tokens ≈ 175 pages (a novel) per pass.');
  rankedBars('bench-cost-task.svg', 'Average cost per task',
    'Mean tokens per task, failed attempts included. Same order as cost per pass here — every task passes.',
    byCostTask, (r) => r.avgTokens, (r) => `${fmtTok(r.avgTokens)} tok`,
    'In plain words: pi re-reads ≈16 pages per task; Claude Code ≈175 pages (a novel).');
  rankedBars('bench-passrate.svg', 'Pass rate (quality)',
    'Verifier passes ÷ scored tasks. Every CLI passes every task in this run, so the bars tie.',
    byRate, (r) => r.rate * 100, (r) => `${Math.round(r.rate * 100)}% · ${r.passes}/${r.scored}`,
    '6 tasks, 1 attempt each — coarse by design (FrontierHarness runs 4 attempts/task).');
  rankedBars('bench-time.svg', 'Time per pass',
    'Wall time per solved task, fastest first. Failed attempts would count in the total.',
    bySpeed, (r) => r.secondsPerPass, (r) => fmtT(r.secondsPerPass),
    'In plain words: pi finishes a task in ~18 seconds; Claude Code in ~94 seconds on this machine.');

  // Efficiency scatter: pass rate vs average time per task (FrontierHarness /efficiency).
  {
    const EW = 980, EH = 560, EL = 90, ER = 40, ET = 132, EB = 90;
    const maxS = Math.max(...table.map((r) => r.avgSeconds), 1) * 1.15;
    const ex = (v) => EL + (v / maxS) * (EW - EL - ER);
    const ey = (v) => EH - EB - v * (EH - ET - EB);
    const esorted = [...table].sort((a, b) => a.avgSeconds - b.avgSeconds);
    // Name-only labels here: four points cluster within ~130px on a linear time axis,
    // so full-number labels collide at any placement. Hover carries the numbers.
    const ePlace = {
      pi: { dx: -16, dy: -18, anchor: 'end' },
      lain: { dx: 16, dy: -18, anchor: 'start' },
      codex: { dx: -16, dy: 36, anchor: 'end' },
      opencode: { dx: 16, dy: 36, anchor: 'start' },
      claude: { dx: -16, dy: -18, anchor: 'end' },
    };
    const epts = esorted.map((r, i) => {
      const cx = ex(r.avgSeconds), cy = ey(r.rate);
      const label = `${r.cli}`;
      const pl = ePlace[r.cli] || place[Math.min(i, place.length - 1)];
      const tip = `${r.cli}: ${Math.round(r.rate * 100)}% pass · ${fmtT(r.avgSeconds)}/task · ${fmtTok(r.avgTokens)} tok/task`;
      const tx = Math.max(200, Math.min(EW - 200, cx));
      const ty = r.rate > 0.9 ? cy + 66 : cy - 30;
      return `  <g class="pt">\n  <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10" fill="${colorOf(r)}" stroke="#ffffff" stroke-width="2"/>\n  <text class="lab" x="${(cx + pl.dx).toFixed(1)}" y="${(cy + pl.dy).toFixed(1)}" text-anchor="${pl.anchor}" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="15" fill="#1f2328">${label}</text>\n  <text class="tip" x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="15" font-weight="700" fill="${colorOf(r)}">${tip}</text>\n  </g>`;
    }).join('\n');
    const elegend = table.map((r, i) => `  <circle cx="${EL + i * 170 + 7}" cy="92" r="7" fill="${colorOf(r)}" stroke="#ffffff" stroke-width="1.5"/>\n  <text x="${EL + i * 170 + 22}" y="97" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="15" fill="#1f2328">${r.cli}</text>`).join('\n');
    const egrid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const gy = ey(f);
      return `  <line x1="${EL}" y1="${gy.toFixed(1)}" x2="${EW - ER}" y2="${gy.toFixed(1)}" stroke="#d0d7de" stroke-width="1"/>\n  <text x="${EL - 12}" y="${(gy + 5).toFixed(1)}" text-anchor="end" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="14" fill="#59636e">${Math.round(f * 100)}%</text>`;
    }).join('\n');
    const eticks = [0, 25, 50, 75, 100].filter((v) => v <= maxS).map((v) => {
      const txp = ex(v);
      return `  <line x1="${txp.toFixed(1)}" y1="${ET}" x2="${txp.toFixed(1)}" y2="${EH - EB}" stroke="#eef1f4" stroke-width="1"/>\n  <text x="${txp.toFixed(1)}" y="${EH - EB + 24}" text-anchor="middle" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="13" fill="#59636e">${v}s</text>`;
    }).join('\n');
    const esvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${EW} ${EH}" width="${EW}" height="${EH}" role="img" aria-label="Pass rate versus average time per task">
  <rect x="0" y="0" width="${EW}" height="${EH}" fill="#ffffff"/>
  <text x="${EL}" y="38" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="24" font-weight="700" fill="#1f2328">Pass rate vs average time per task</text>
  <text x="${EL}" y="62" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="14" fill="#59636e">Time is total wall time of scored attempts. Top-left is best. Hover a point for its numbers.</text>
  <style>
    .pt circle { transition: transform .15s ease; transform-box: fill-box; transform-origin: center; }
    .pt:hover circle { transform: scale(1.45); }
    .pt .lab { opacity: .78; transition: opacity .15s ease; }
    .pt:hover .lab { opacity: 1; font-weight: 700; }
    .pt .tip { opacity: 0; transition: opacity .15s ease; pointer-events: none; }
    .pt:hover .tip { opacity: 1; }
  </style>
${elegend}
${egrid}
  <line x1="${EL}" y1="${ET}" x2="${EL}" y2="${EH - EB}" stroke="#57606a" stroke-width="1.5"/>
  <line x1="${EL}" y1="${EH - EB}" x2="${EW - ER}" y2="${EH - EB}" stroke="#57606a" stroke-width="1.5"/>
${eticks}
${epts}
  <text x="${(EL + EW - ER) / 2}" y="${EH - 28}" text-anchor="middle" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="15" fill="#1f2328">Average seconds per task</text>
  <text x="26" y="${(ET + EH - EB) / 2}" text-anchor="middle" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="15" fill="#1f2328" transform="rotate(-90 26 ${(ET + EH - EB) / 2})">Pass rate</text>
  <text x="${EL + 10}" y="${EH - EB - 14}" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="14" fill="#59636e">In plain words: pi finishes a task in ~18 seconds; Claude Code needs ~94 seconds.</text>
</svg>
`;
    fs.writeFileSync(outPath('bench-efficiency.svg'), esvg);
    console.log(`chart -> ${outPath('bench-efficiency.svg')}`);
  }
}
