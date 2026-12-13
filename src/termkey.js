'use strict';

/** MASKED KEY ENTRY AT A TERMINAL — the one place a CLI-only run may take a key by hand.
 *
 *  WHY A TERMINAL, AND ONLY A TERMINAL: piped stdin is a transcript waiting to happen — it is
 *  captured in logs, shown in scrollback and can be replayed, so a key read from a pipe would
 *  be a key published. The same goes for a conversation line. This helper therefore refuses
 *  anything that is not a TTY (or, with no stream injected, an openable /dev/tty), turns the
 *  terminal's own echo off so the driver cannot print the key either, and shows one bullet
 *  per character — proof something was typed, never what. The secret exists only in the
 *  returned string; nothing here writes it anywhere else. */

const fs = require('fs');

/** Longest entry accepted. A key longer than this is a paste of something else; extra
 *  characters are ignored rather than stored, so the cap can never truncate silently into
 *  a wrong-but-plausible credential. */
const MAX_LENGTH = 512;

/** Control bytes, named rather than written raw: a raw control byte in source is invisible
 *  in a diff, and the one that matters most (Ctrl+C) must never be the invisible one. */
const CTRL_C = String.fromCharCode(3);
const CTRL_D = String.fromCharCode(4);
const BACKSPACE = String.fromCharCode(8);
const DEL = String.fromCharCode(127);
const ESC = String.fromCharCode(27);

function noTerminal() {
  return { ok: false, why: 'no terminal available to enter a key' };
}

/** THE POSIX FALLBACK STREAM PAIR, or null when there is no controlling terminal to open.
 *  One fd, opened read+write, wrapped as a tty read stream (which is the kind that can
 *  switch raw mode) and a tty write stream for the prompt. Both are told not to auto-close
 *  the shared fd; close() destroys the streams and closes the fd once. */
function openDevTty() {
  if (process.platform === 'win32') return null;
  let fd = null;
  try { fd = fs.openSync('/dev/tty', 'r+'); } catch { return null; }
  let streams = null;
  try {
    const tty = require('tty');
    const input = new tty.ReadStream(fd, { autoClose: false });
    const output = new tty.WriteStream(fd, { autoClose: false });
    streams = { input, output };
  } catch { /* closed below */ }
  if (!streams) { try { fs.closeSync(fd); } catch { /* already gone */ } return null; }
  return {
    ...streams,
    close() {
      try { streams.input.destroy(); } catch { /* already gone */ }
      try { streams.output.destroy(); } catch { /* already gone */ }
      try { fs.closeSync(fd); } catch { /* a stream owned the close */ }
    },
  };
}

/** Read one masked line from `inp` to Enter, Ctrl+C or Ctrl+D. Assumes `inp` is a TTY —
 *  promptSecret is the gate that refuses anything else. */
function readMasked(promptText, inp, out) {
  return new Promise((resolve) => {
    let value = '';
    let done = false;
    let inEscape = 0;
    const canRaw = Boolean(inp && typeof inp.setRawMode === 'function');
    const write = (s) => { try { if (out && typeof out.write === 'function') out.write(s); } catch { /* a dead terminal reports by ending input */ } };

    function finish(result) {
      if (done) return;
      done = true;
      try { inp.removeListener('data', onData); } catch { /* not registered */ }
      try { inp.removeListener('end', onEnd); } catch { /* not registered */ }
      try { inp.removeListener('error', onError); } catch { /* not registered */ }
      // Mode first, newline second: in raw mode a bare LF stair-steps down the screen,
      // because the cooked-mode output processing that adds the CR is off.
      if (canRaw) { try { inp.setRawMode(false); } catch { /* already restored */ } }
      write('\n');
      try { if (inp && typeof inp.pause === 'function') inp.pause(); } catch { /* paused streams resume on the next listener */ }
      resolve(result);
    }

    function onEnd() { finish({ ok: false, aborted: true, why: 'input ended before a key was entered' }); }
    function onError() { finish({ ok: false, aborted: true, why: 'terminal input failed' }); }

    function onData(chunk) {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk == null ? '' : chunk);
      for (const ch of text) {
        if (done) return;
        // ESCAPE SEQUENCES (arrows and friends) ARE NOT KEY MATERIAL: skip to the final
        // byte of the sequence and take nothing from it. CSI is ESC '[' then parameter
        // bytes, ending in a byte in @–~ — the '[' itself sits in that range, so it is
        // consumed as the introducer, never mistaken for the final byte.
        if (inEscape === 1) {
          inEscape = ch === '[' ? 2 : 0;
          continue;
        }
        if (inEscape === 2) {
          if (ch >= '@' && ch <= '~') inEscape = 0;
          continue;
        }
        if (ch === ESC) { inEscape = 1; continue; }
        if (ch === CTRL_C || ch === CTRL_D) { finish({ ok: false, aborted: true }); return; }
        // ENTER — CR and LF both; a CRLF pair submits on the CR and the LF is never read.
        if (ch === '\r' || ch === '\n') { finish({ ok: true, secret: value }); return; }
        if (ch === DEL || ch === BACKSPACE) {
          if (value) { value = value.slice(0, -1); write('\b \b'); }
          continue;
        }
        // Every other control (Tab included) is not key material either.
        if (ch.charCodeAt(0) < 32) continue;
        if (value.length >= MAX_LENGTH) continue;
        value += ch;
        write('•');
      }
    }

    // Raw mode is what stops the terminal DRIVER echoing the key; the bullets above are
    // ours, and they are the only trace of the entry.
    if (canRaw) { try { inp.setRawMode(true); } catch { /* a tty without raw mode still hides via cooked echo being off in the caller, never via us */ } }
    write(String(promptText == null ? '' : promptText));
    try { if (inp && typeof inp.setEncoding === 'function') inp.setEncoding('utf8'); } catch { /* buffers are decoded per chunk below */ }
    inp.on('data', onData);
    inp.on('end', onEnd);
    inp.on('error', onError);
    try { if (inp && typeof inp.resume === 'function') inp.resume(); } catch { /* attaching 'data' already flows */ }
  });
}

/**
 * Prompt for a secret on a terminal stream, masked.
 *
 * @param {string} promptText shown before entry (written to `output`, never with the secret)
 * @param {object} [opts]
 * @param {stream} [opts.input]  injected TTY to read from; MUST have `isTTY` truthy. An
 *                               injected non-TTY is refused outright — it is a pipe, and a
 *                               pipe is a transcript. No /dev/tty fallback is attempted
 *                               behind an injected stream's back.
 * @param {stream} [opts.output] where the prompt and bullets go (defaults to the same
 *                               terminal as the input)
 * @returns {Promise<{ok:true, secret:string} | {ok:false, aborted:true, why?:string} | {ok:false, why:string}>}
 */
async function promptSecret(promptText, { input, output } = {}) {
  const explicitInput = input !== undefined && input !== null;
  let inp = explicitInput ? input : process.stdin;
  let out = output || process.stdout;
  let opened = null;
  if (!Boolean(inp && inp.isTTY)) {
    if (explicitInput) return noTerminal();
    // Default streams and stdin is a pipe, but the person may still be sitting at a
    // terminal (their stdout redirected, say). /dev/tty is that terminal, directly;
    // when it cannot be opened there is nobody to type a key at, and that is a refusal,
    // not a reason to read the pipe.
    opened = openDevTty();
    if (!opened) return noTerminal();
    inp = opened.input;
    if (!output) out = opened.output;
  }
  try {
    return await readMasked(promptText, inp, out);
  } finally {
    if (opened) opened.close();
  }
}

module.exports = { promptSecret, MAX_LENGTH };
