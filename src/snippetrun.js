'use strict';

/** THE SNIPPET RUN — a small model guesses wrong when it follows code in its head, so LAIN runs the code the person pasted
 *  and gives the model the real output. Only a complete JavaScript or Python block in the message itself, only when it prints.
 *  Pasted code is not trusted: it runs with no network, no home folder, no environment and nothing writable (bubblewrap).
 *  Where that sandbox is missing nothing is run. On for local models; LAIN_SNIPPET=on|off overrides. */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const LANG = { js: 'js', javascript: 'js', node: 'js', mjs: 'js', py: 'py', python: 'py', python3: 'py' };
const MAX_CODE = 8000;
const MAX_BLOCKS = 3;
const MAX_SHOWN = 1500;
const RUN_MS = 3000;
/** It failed because of the sandbox or because it is only a part of a program: that says nothing about the person's code. */
const NOT_OURS = /ModuleNotFoundError|ImportError|Cannot find (?:module|package)|(?:document|window|navigator|fetch|localStorage) is not defined|EOFError|FileNotFoundError|PermissionError|Read-only file system|ENOENT|EROFS|EACCES|ENETUNREACH|EAI_AGAIN|ENOTFOUND|URLError|gaierror|Network is unreachable|bwrap:|MemoryError|out of memory/i;

function on(pc) {
  const v = String(process.env.LAIN_SNIPPET || '').toLowerCase();
  if (v === 'on' || v === 'off') return v === 'on';
  return Boolean(pc) && pc.locality === 'local';
}

/** The runnable blocks of a message: { lang, code }. */
function blocks(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/^[ \t]*```[ \t]*([\w+-]*)[^\n]*\n([\s\S]*?)\n[ \t]*```[ \t]*$/gm)) {
    const lang = LANG[m[1].toLowerCase()];
    if (!lang || m[2].length > MAX_CODE || !/\bprint\s*\(|\bconsole\.\w+\s*\(|\bstdout\b/.test(m[2])) continue;
    out.push({ lang, code: m[2] });
  }
  return out.slice(0, MAX_BLOCKS);
}

function which(names) {
  for (const dir of ['/usr/bin', '/bin', '/usr/local/bin']) for (const n of names) { const p = path.join(dir, n); try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* the next one */ } }
  return null;
}

/** The command that runs one block inside the sandbox, or null when it cannot be done safely here. */
function sandbox(lang, code) {
  if (process.platform !== 'linux') return null;
  const bwrap = which(['bwrap']); if (!bwrap) return null;
  const exe = lang === 'js' ? process.execPath : which(['python3']); if (!exe) return null;
  const args = ['--unshare-all', '--die-with-parent', '--new-session', '--clearenv', '--setenv', 'PATH', '/usr/bin:/bin', '--ro-bind', '/usr', '/usr'];
  for (const d of ['/bin', '/sbin', '/lib', '/lib64']) {
    let st; try { st = fs.lstatSync(d); } catch { continue; }
    if (st.isSymbolicLink()) args.push('--symlink', fs.readlinkSync(d), d); else args.push('--ro-bind', d, d);
  }
  if (fs.existsSync('/etc/ld.so.cache')) args.push('--ro-bind', '/etc/ld.so.cache', '/etc/ld.so.cache');
  if (!exe.startsWith('/usr/')) args.push('--ro-bind', exe, '/lain-run');
  args.push('--proc', '/proc', '--dev', '/dev', '--dir', '/work', '--remount-ro', '/', '--chdir', '/work', '--');
  const bin = exe.startsWith('/usr/') ? exe : '/lain-run';
  // The limits hold for everything the code starts. Node reserves far more address space than it uses, so its limit is its heap.
  const limits = `ulimit -t 3 -f 0 -c 0${lang === 'py' ? ' -v 524288' : ''}; exec "$@"`;
  const inner = lang === 'js' ? [bin, '--max-old-space-size=128', '-e', code] : [bin, '-I', '-B', '-c', code];
  return { cmd: bwrap, args: [...args, '/usr/bin/bash', '-c', limits, 'run', ...inner] };
}

/** { output, code, slow } or null when it said nothing usable. */
function run({ lang, code }, { signal = null, ms = RUN_MS } = {}) {
  const box = sandbox(lang, code);
  if (!box) return Promise.resolve(null);
  return new Promise((resolve) => {
    const child = execFile(box.cmd, box.args, { timeout: ms, killSignal: 'SIGKILL', maxBuffer: 256 * 1024, env: {}, ...(signal ? { signal } : {}) }, (err, stdout, stderr) => {
      if (err && err.name === 'AbortError') return resolve(null);
      const slow = Boolean(err && err.killed && err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
      const flood = Boolean(err && err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
      if (NOT_OURS.test(stderr)) return resolve(null);
      const error = !slow && !flood && err ? String(stderr).split('\n').map((l) => l.trim()).filter((l) => /^(?:Uncaught )?\w*(?:Error|Exception|Exit)\b/.test(l)).pop() || '' : '';
      if (err && !slow && !flood && !error) return resolve(null);
      resolve({ output: String(stdout).replace(/\s+$/, ''), error, slow, flood });
    });
    if (child.stdin) child.stdin.end();
  });
}

/** What the model is told about the code in this message, or ''. */
async function note(text, { signal = null } = {}) {
  const list = blocks(text); const said = [];
  for (const [i, b] of list.entries()) {
    const r = await run(b, { signal });
    if (!r || (!r.output && !r.error && !r.slow)) continue;
    const shown = r.output.length > MAX_SHOWN ? `${r.output.slice(0, MAX_SHOWN)}\n(cut here)` : r.output;
    const end = r.error ? `\nthen it stopped with: ${r.error.slice(0, 200)}` : r.slow ? `\nthen it was still running after ${RUN_MS / 1000} seconds, so it may never end` : r.flood ? '\nand it kept printing' : '';
    said.push(`${list.length > 1 ? `Code block ${i + 1}` : 'The code'} in the message prints:\n${shown || '(nothing)'}${end}`);
  }
  if (!said.length) return '';
  return `# Real output\nLAIN ran the code from the person's message, unchanged. This is what it does now, not a guess:\n${said.join('\n\n')}\nCompare it with what the person asks for. The same: nothing is broken, say so. Different: find the line or the input that causes it. To know what a change does, run the changed code.`;
}

module.exports = { on, blocks, sandbox, run, note };
