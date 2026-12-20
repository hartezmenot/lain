'use strict';

/** ENTER DID NOTHING after a bare `lain --resume` in an untrusted folder: the picker replaced the trust question, whose answer the REPL loop awaited. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test } = require('../helpers');

module.exports = async function () {
  const { InteractionPanel: Panel } = require('../../src/ui/panel');
  const soon = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r('NEVER SETTLED'), 200))]);

  await test('PANEL: a question replaced by another panel is cancelled, never left waiting; the new one still answers', async () => {
    const panel = new Panel();
    const first = panel.open({ items: [{ label: 'trust?', value: 'YES' }] });
    const second = panel.open({ items: [{ label: 'session', value: 'S' }] });
    assert.strictEqual(await soon(first), null);
    assert.ok(panel.visible, 'cancelling the first does not close the second');
    panel.close('S');
    assert.strictEqual(await soon(second), 'S');
  });

  await test('START: the picker of a bare --resume opens after the trust question, and is not awaited', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/repl.js'), 'utf8');
    const trust = src.indexOf('ensureTrusted(app)'); const pick = src.indexOf('app.openAtStart');
    assert.ok(trust > 0 && pick > trust, 'trust first');
    assert.ok(!/await\s+(app\.openAtStart|open\()/.test(src), 'the loop never waits on the picker');
  });

  await test('RESUME PICKER: a session open in another LAIN is asked for, like `lain --resume <id>`', () => {
    const { Session } = require('../../src/session');
    const sh = require('../../src/surfacehandoff');
    const s = new Session({ cwd: process.cwd() });
    s.messages.push({ role: 'user', content: 'hi' }); s.save();
    const saved = sh.askOnResume; const said = [];
    sh.askOnResume = (a) => { assert.strictEqual(a.session.id, s.id); return { pid: 4242, writer: 'cli' }; };
    const app = { session: new Session({ cwd: process.cwd() }), interactive: false, pool: () => ({ handover: () => ({ ok: true }) }), adopt(x) { this.session = x; }, transient: (l, m) => said.push(m), render: { write() {}, notice() {} } };
    const C = { green: String, dim: String, yellow: String, bold: String, cyan: String, red: String };
    try { require('../../src/resume').adopt(app, s.id, { C }); } finally { sh.askOnResume = saved; }
    assert.ok(said.some((m) => /open in another LAIN \(pid 4242\)/.test(m)), said.join('|'));
  });
};
