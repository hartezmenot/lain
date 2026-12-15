'use strict';

/** NEWLINE-JSON OVER A LOCAL SOCKET — the ONE transport both supervision daemons speak.
 *
 *  The Rust supervisor (supervisor.js: TCP loopback port) and the worker host
 *  (workerhost.js: unix socket / Windows named pipe) used to each hand-roll the
 *  same request/reply framing — connect, write one JSON line, read one JSON line,
 *  timeout, error strings. This module is that framing once. A daemon differs only
 *  in its target and label; discovery, lifecycle and versions stay with each client.
 *
 *  target: { port, host? } for TCP, or { socket } for a unix socket / named pipe.
 *  Every failure resolves to { ok:false, error } — never a throw, never a hang.
 */

const net = require('net');

function connect(target) {
  return target.socket ? net.connect(target.socket) : net.connect({ port: target.port, host: target.host || '127.0.0.1' });
}

const errText = (e) => (e && (e.code || e.message)) || 'error';

/** One request, one reply line. `label` names the daemon in error strings. */
function send(target, msg, { timeoutMs = 5000, label = 'supervisor', onUnreachable = null } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    const sock = connect(target);
    let buf = '';
    const timer = setTimeout(() => { try { sock.destroy(); } catch { /* gone */ } done({ ok: false, error: `${label} timed out` }); }, timeoutMs);
    if (timer.unref) timer.unref();
    sock.on('connect', () => { try { sock.write(`${JSON.stringify(msg)}\n`); } catch { /* reported by error/close */ } });
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      let parsed;
      try { parsed = JSON.parse(buf.slice(0, nl)); } catch { parsed = { ok: false, error: 'unreadable reply' }; }
      try { sock.end(); } catch { /* already closing */ }
      done(parsed);
    });
    sock.on('error', (e) => { if (onUnreachable) { try { onUnreachable(e); } catch { /* a memo clear */ } } done({ ok: false, error: `${label} unreachable: ${errText(e)}` }); });
    sock.on('close', () => done({ ok: false, error: `${label} closed the connection` }));
  });
}

/** Several requests, one connection; replies in order, failures padded to length. */
function sendMany(target, msgs, { timeoutMs = 5000, label = 'supervisor', onUnreachable = null } = {}) {
  if (!msgs.length) return Promise.resolve([]);
  return new Promise((resolve) => {
    const replies = [];
    let settled = false;
    const done = (fail) => {
      if (settled) return; settled = true;
      clearTimeout(timer);
      while (replies.length < msgs.length) replies.push(fail || { ok: false, error: `${label} closed the connection` });
      resolve(replies);
    };
    const sock = connect(target);
    let buf = '';
    const timer = setTimeout(() => { try { sock.destroy(); } catch { /* gone */ } done({ ok: false, error: `${label} timed out` }); }, timeoutMs);
    if (timer.unref) timer.unref();
    sock.on('connect', () => { try { sock.write(msgs.map((m) => `${JSON.stringify(m)}\n`).join('')); } catch { /* reported by error/close */ } });
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        try { replies.push(JSON.parse(line)); } catch { replies.push({ ok: false, error: 'unreadable reply' }); }
      }
      if (replies.length >= msgs.length) { try { sock.end(); } catch { /* closing */ } done(); }
    });
    sock.on('error', (e) => { if (onUnreachable) { try { onUnreachable(e); } catch { /* a memo clear */ } } done({ ok: false, error: `${label} unreachable: ${errText(e)}` }); });
    sock.on('close', () => done());
  });
}

module.exports = { send, sendMany, connect };
