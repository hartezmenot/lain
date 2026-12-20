'use strict';

/** A COMMAND COPIED FROM THE FEED RUNS: no gutter, no language label, no frame, no fold. The clipboard is stubbed. */

const assert = require('assert');
const { test } = require('../helpers');

const feed = require('../../src/ui/feed');
const T = require('../../src/ui/text');
const copy = require('../../src/copy');
const { handleMouse } = require('../../src/ui/mouse');
const { Screen } = require('../../src/ui/layout');

const CMD = ['cd /mnt/win/knowledge/backend', 'export UV_PROJECT_ENVIRONMENT=$HOME/.venvs/knowledge', 'uv run python -m app.cli serve'];
const FENCED = ['Run this:', '', '```bash', ...CMD, '```', '', 'Then open it.'].join('\n');

function drawn(text, width = 80) {
  const out = [];
  feed.pushModel(out, text);
  const lines = feed.renderFeed(out, width);
  const sc = new Screen({ out: { write() {}, columns: width, rows: 40 } });
  sc.lastFeedLines = lines;
  sc.rowMap = { feedStart: 1, feedRows: lines.length, feedPad: 0, feedScroll: 0, feedCol: 1, inputRow: 90, panelRows: 0, panelStart: 99 };
  sc.workspaceScroll = 0;
  const ui = { enabled: true, screen: sc, panel: { visible: false }, refresh() {}, app: { input: null } };
  const plain = lines.map((l) => T.strip(l));
  return { ui, lines, plain, row: (s) => { const i = plain.findIndex((r) => r.includes(s)); assert.ok(i >= 0, `${s} not drawn:\n${plain.join('\n')}`); return i + 1; } };
}

function act(ui, events, answer = { ok: true }) {
  const real = copy.toClipboard;
  const got = [];
  copy.toClipboard = (t) => { got.push(t); return answer; };
  try { for (const e of events) handleMouse(ui, e); } finally { copy.toClipboard = real; }
  return got;
}
const drag = (x1, y1, x2, y2) => [{ kind: 'press', button: 0, x: x1, y: y1 }, { kind: 'drag', button: 0, x: x2, y: y2 }, { kind: 'release', button: 0, x: x2, y: y2 }];

module.exports = async function () {
  await test('CODE COPY: a right click on any row of a block copies the whole command', () => {
    const d = drawn(FENCED);
    for (const s of ['bash', 'cd /mnt', 'uv run']) {
      assert.deepStrictEqual(act(d.ui, [{ kind: 'press', button: 2, x: 8, y: d.row(s) }, { kind: 'release', button: 2, x: 8, y: d.row(s) }]), [CMD.join('\n')]);
    }
    assert.match(d.ui.op.text, /Copied the whole block · 3 lines/);
    assert.deepStrictEqual(act(d.ui, [{ kind: 'press', button: 2, x: 2, y: d.row('Then open') }]), [], 'prose is not a block');
  });

  await test('CODE COPY: the block says how to copy it, with or without a language', () => {
    assert.ok(drawn(FENCED).plain.some((r) => /bash · right click to copy all · drag to copy part/.test(r)));
    assert.ok(drawn('```\nls\n```').plain.some((r) => /right click to copy all/.test(r)));
    assert.ok(!drawn(FENCED, 30).plain.some((r) => /right click/.test(r)), 'never cut off on a narrow screen');
  });

  await test('CODE COPY: a drag from the label down copies only the commands', () => {
    const d = drawn(FENCED);
    assert.deepStrictEqual(act(d.ui, drag(1, d.row('bash'), 79, d.row('uv run'))), [CMD.join('\n')]);
  });

  await test('CODE COPY: a drag inside one line copies just that part', () => {
    const d = drawn(FENCED);
    assert.deepStrictEqual(act(d.ui, drag(5, d.row('uv run'), 11, d.row('uv run'))), ['uv run']);
  });

  await test('CODE COPY: a command folded over rows is copied as ONE line, indentation kept', () => {
    const long = '  docker run --rm -v /some/long/path:/work -e NAME=value ubuntu echo finished-now';
    const d = drawn(`\`\`\`sh\nif true; then\n${long}\nfi\n\`\`\``, 40);
    const want = `if true; then\n${long}\nfi`;
    assert.ok(d.plain.filter((r) => r.includes('▏')).length > 4, 'it must have folded');
    assert.deepStrictEqual(act(d.ui, drag(1, d.row('if true'), 39, d.row('▏ fi'))), [want]);
    assert.deepStrictEqual(act(d.ui, [{ kind: 'press', button: 2, x: 8, y: d.row('docker') }]), [want]);
  });

  await test('CODE COPY: the HOW TO RUN frame is not copied either', () => {
    const cmd = 'node bin/lain.js --resume --model something-long --effort low';
    const d = drawn(`Done.\n\nHow to run: ${cmd}`, 40);
    const top = d.row('HOW TO RUN');
    assert.deepStrictEqual(act(d.ui, [{ kind: 'press', button: 2, x: 5, y: top + 1 }]), [cmd]);
    assert.deepStrictEqual(act(d.ui, drag(1, top, 39, d.row('└'))), [cmd]);
  });

  await test('CODE COPY: the highlight leaves the gutter out', () => {
    const d = drawn(FENCED);
    const y = d.row('uv run');
    d.ui.screen.selectFrom(1, y); d.ui.screen.selectTo(79, y);
    const [row] = require('../../src/ui/textselect').paintRows([d.lines[y - 1]], { lines: d.lines, sel: d.ui.screen.textSelection.range(), scroll: y - 1, cols: 80 });
    assert.ok(T.strip(row.slice(0, row.indexOf('\x1b[7m'))).includes('▏'));
  });

  await test('CODE COPY: a copy that failed is not reported as copied', () => {
    const d = drawn(FENCED);
    const y = d.row('uv run');
    act(d.ui, drag(5, y, 11, y), { ok: false, error: 'none' });
    assert.match(d.ui.op.text, /Could not reach the clipboard/);
    act(d.ui, [{ kind: 'press', button: 2, x: 8, y }], { ok: false, error: 'none' });
    assert.match(d.ui.op.text, /Could not reach the clipboard/);
  });

  await test('CODE COPY: the conversation and its cache carry the blocks to the screen', () => {
    const views = require('../../src/ui/views');
    const session = { turns: [{ userInput: 'go', text: FENCED, actions: [] }] };
    for (let n = 0; n < 2; n++) {
      const lines = views.activity({ session, width: 80 });
      const at = lines.findIndex((l) => T.strip(l).includes('uv run'));
      assert.strictEqual(lines.codeAt[at].block.lines.length, 3);
    }
  });

  await test('CODE COPY: a clipboard tool that stays running does not freeze LAIN', () => {
    if (process.platform === 'win32' || process.platform === 'darwin') return;
    const fs = require('fs'); const path = require('path');
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'lain-clip-'));
    fs.writeFileSync(path.join(dir, 'wl-copy'), '#!/bin/sh\n/bin/cat > /dev/null\n/bin/sleep 3 &\nexit 0\n', { mode: 0o755 });
    const old = process.env.PATH;
    process.env.PATH = dir;
    const t = Date.now();
    let r;
    try { r = copy.toClipboard('x'); } finally { process.env.PATH = old; fs.rmSync(dir, { recursive: true, force: true }); }
    assert.strictEqual(r.ok, true);
    assert.ok(Date.now() - t < 2000, `it waited ${Date.now() - t} ms`);
  });
};
