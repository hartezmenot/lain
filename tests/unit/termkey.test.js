'use strict';

/**
 * MASKED TERMINAL KEY ENTRY (src/termkey.js) — CLI-only mode's one way to add an API key
 * without the dashboard. The guarantees under test are the safety ones: a key is read only
 * from a TTY with the terminal's echo off, it is never written anywhere (bullets only), a
 * pipe is refused rather than read, and Ctrl+C / Ctrl+D abort with the mode restored.
 */

const assert = require('assert');
const { PassThrough } = require('stream');
const { test } = require('../helpers');
const { promptSecret, MAX_LENGTH } = require('../../src/termkey');

function fakeTty({ tty = true } = {}) {
  const input = new PassThrough();
  if (tty) input.isTTY = true;
  input.rawModes = [];
  input.setRawMode = (v) => { input.rawModes.push(Boolean(v)); };
  const written = [];
  const output = { write(s) { written.push(String(s)); return true; } };
  return { input, output, text: () => written.join('') };
}

/** Start the prompt, then type `data` at it, exactly as a terminal would deliver keys. */
async function type(fx, data) {
  const p = promptSecret('Key: ', { input: fx.input, output: fx.output });
  fx.input.write(data);
  return p;
}

module.exports = async function () {
  await test('TERMKEY: Enter submits the entry, masked — the secret is in the result and nowhere else', async () => {
    const fx = fakeTty();
    const r = await type(fx, 'sk-abcd1234\r');
    assert.deepStrictEqual(r, { ok: true, secret: 'sk-abcd1234' });
    assert.ok(fx.text().startsWith('Key: '), 'the prompt is shown');
    assert.ok(!fx.text().includes('sk-abcd1234') && !fx.text().includes('abcd'), `entry is not echoed: ${fx.text()}`);
    assert.ok(fx.text().includes('•'), 'bullets give feedback without content');
    assert.deepStrictEqual(fx.input.rawModes, [true, false], 'raw mode on for entry, restored after');
  });

  await test('TERMKEY: backspace and delete remove the last character', async () => {
    const fx = fakeTty();
    // 'X' mistyped, DEL removes it; later BS (0x08) removes the 'd' before 'Z' is typed.
    const r = await type(fx, 'sk-abX\x7fYcd\bZ\r');
    assert.strictEqual(r.secret, 'sk-abYcZ');
  });

  await test('TERMKEY: Ctrl+C aborts, restores the mode, and leaks nothing typed', async () => {
    const fx = fakeTty();
    const r = await type(fx, 'sk-partial\x03');
    assert.deepStrictEqual(r, { ok: false, aborted: true });
    assert.deepStrictEqual(fx.input.rawModes, [true, false]);
    assert.ok(!fx.text().includes('sk-partial'));
  });

  await test('TERMKEY: Ctrl+D aborts the same way', async () => {
    const fx = fakeTty();
    const r = await type(fx, '\x04');
    assert.deepStrictEqual(r, { ok: false, aborted: true });
  });

  await test('TERMKEY: a piped (non-TTY) stream is refused, never read — a pipe is a transcript', async () => {
    const fx = fakeTty({ tty: false });
    const r = await promptSecret('Key: ', { input: fx.input, output: fx.output });
    assert.deepStrictEqual(r, { ok: false, why: 'no terminal available to enter a key' });
    assert.deepStrictEqual(fx.input.rawModes, [], 'echo was never touched');
    assert.strictEqual(fx.text(), '', 'no prompt was written to a non-terminal');
  });

  await test('TERMKEY: entry is capped, and a CRLF Enter submits once', async () => {
    const fx = fakeTty();
    const r = await type(fx, `${'a'.repeat(600)}\r\n`);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.secret.length, MAX_LENGTH);
    assert.ok(/^a+$/.test(r.secret));
  });

  await test('TERMKEY: escape sequences (arrow keys) contribute nothing', async () => {
    const fx = fakeTty();
    const r = await type(fx, 'ab\x1b[Acd\r');
    assert.strictEqual(r.secret, 'abcd');
  });

  await test('TERMKEY: Buffer chunks are decoded (a real TTY delivers Buffers)', async () => {
    const fx = fakeTty();
    const r = await type(fx, Buffer.from('tok-12345\r', 'utf8'));
    assert.strictEqual(r.secret, 'tok-12345');
  });

  await test('TERMKEY: EOF before Enter is an abort, not an empty secret', async () => {
    const fx = fakeTty();
    const p = promptSecret('Key: ', { input: fx.input, output: fx.output });
    fx.input.end();
    const r = await p;
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.aborted, true);
  });
};
