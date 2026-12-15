'use strict';

/**
 * LINUX AND macOS — the launcher and the shell profile.
 *
 * ------------------------------------------------------------------------
 * THERE IS NO PERSISTENT PATH ON UNIX. There is a shell that reads a file.
 *
 * Windows has a real place to put this — a user environment variable the OS
 * hands to every new process. Unix does not: PATH is assembled by whichever
 * shell starts, from whichever startup file that shell reads. So "persist a
 * PATH entry" means "append a line to the right file", and the whole difficulty
 * is which file.
 *
 * The choice below follows $SHELL, and falls back to `~/.profile` — which
 * bash, dash and sh all read for a login shell, and which is the least
 * surprising thing to have edited when somebody goes looking.
 *
 * ------------------------------------------------------------------------
 * A MARKED BLOCK, SO IT CAN BE FOUND AND REMOVED.
 *
 * The line is written between two markers. That is what makes the operation
 * idempotent (re-running the installer finds its own block instead of adding a
 * second one) and what makes uninstall possible without a text search that
 * could match something the user wrote themselves.
 *
 * NOTHING IS EVER REWRITTEN. The block is appended, or replaced in place; the
 * rest of the file is passed through byte for byte. A profile is a file people
 * have spent years on.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

/** Spelled out so no shell transport can eat the escape. */
const NEWLINE = String.fromCharCode(10);

const BEGIN = '# >>> LAIN Harness >>>';
const END = '# <<< LAIN Harness <<<';

/**
 * WHICH FILE THIS SHELL ACTUALLY READS.
 *
 * zsh reads `.zshrc`; bash reads `.bashrc` for an interactive non-login shell
 * and `.bash_profile`/`.profile` for a login one. `.profile` is the common
 * denominator and the fallback, because a PATH entry that only some of a
 * person's shells can see is worse than one they were told to add by hand.
 */
function profileFile(homeDir = os.homedir(), shell = process.env.SHELL || '') {
  const name = path.basename(String(shell));
  if (name === 'zsh') return path.join(homeDir, '.zshrc');
  if (name === 'bash') {
    const rc = path.join(homeDir, '.bashrc');
    if (fs.existsSync(rc)) return rc;
    const bp = path.join(homeDir, '.bash_profile');
    if (fs.existsSync(bp)) return bp;
  }
  if (name === 'fish') return path.join(homeDir, '.config', 'fish', 'config.fish');
  return path.join(homeDir, '.profile');
}

/**
 * EVERY FILE THE BLOCK MUST BE IN — one for most shells, TWO for bash.
 *
 * bash reads `.bashrc` for an interactive non-login shell, but a LOGIN shell
 * (`bash -lc`, an SSH session, a terminal opened at sign-in) reads
 * `.bash_profile`/`.profile` instead and never `.bashrc`. Writing only
 * `.bashrc` therefore left `lain` missing from exactly the shells a person
 * scripts from, and writing only `.profile` would miss their interactive
 * terminals. The marked block is idempotent, so keeping it in both is safe
 * and is what makes either kind of shell see the same PATH. zsh and fish
 * each read one rc file, so they keep the single-file behaviour.
 */
function profileFiles(homeDir = os.homedir(), shell = process.env.SHELL || '') {
  if (path.basename(String(shell)) === 'bash') {
    const files = [path.join(homeDir, '.bashrc'), path.join(homeDir, '.profile')];
    // A login shell reads .bash_profile INSTEAD of .profile when it exists (and typical
    // .bash_profile only sources .bashrc for interactive shells) — include it when present,
    // never create it: creating one would shadow the person's .profile.
    const bp = path.join(homeDir, '.bash_profile');
    if (fs.existsSync(bp)) files.push(bp);
    return files;
  }
  return [profileFile(homeDir, shell)];
}

function blockFor(dir, file) {
  const line = path.basename(String(file)) === 'config.fish'
    ? `fish_add_path "${dir}"`
    : `export PATH="${dir}:$PATH"`;
  return `${BEGIN}\n${line}\n${END}\n`;
}

/**
 * The PATH adapter pathenv.js drives.
 *
 * `get()` returns the PATH VALUE THIS BLOCK CONTRIBUTES, not the whole
 * environment — pathenv only ever asks "is my directory in there" and "append
 * mine". Reporting the live PATH here would make `set()` write the entire
 * merged environment into a profile, which is the Windows `setx` mistake in a
 * different costume.
 */
function envFor(homeDir = os.homedir(), shell = process.env.SHELL || '') {
  // `file` stays the ONE primary profile (as before, for anyone reading it);
  // `files` is every file the block is kept in — both, for bash (see
  // `profileFiles`). `pathenv.js` needs no change for this: its contract is
  // still one PATH string out of `get()` and one back into `set()`.
  const file = profileFile(homeDir, shell);
  const files = profileFiles(homeDir, shell);
  /** The directory OUR block contributes in ONE file, or '' — see `get()`. */
  function dirIn(f) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { return ''; }
    const from = text.indexOf(BEGIN);
    if (from < 0) return '';
    const to = text.indexOf(END, from);
    const block = text.slice(from, to < 0 ? undefined : to);
    const m = /(?:export PATH="|fish_add_path ")([^":]+)/.exec(block);
    return m ? m[1] : '';
  }
  /** Write (or, for an empty dir, remove) the block in ONE file. */
  function writeTo(f, dir) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { text = ''; }
    const from = text.indexOf(BEGIN);
    const endAt = from >= 0 ? text.indexOf(END, from) : -1;
    const stop = from < 0 ? -1 : (endAt < 0 ? text.length : endAt + END.length + 1);
    // ---- AN EMPTY VALUE MEANS UNSET, AND ON UNIX THAT MEANS REMOVE THE BLOCK
    //
    // `pathenv.remove` filters the entry out and hands back what is left —
    // which, since this adapter only ever holds ONE entry, is the empty
    // string. Writing that literally produced `export PATH=":$PATH"` and left
    // the block in the file, so the uninstaller reported success over a
    // profile that still had LAIN in it. Caught by the removal test on its
    // first run. The adapter owns how this platform STORES the entry, so it
    // owns how the entry is taken away.
    if (!dir && from < 0) return; // nothing to remove: do not create the file
    let next;
    if (!dir) {
      next = text.slice(0, from) + text.slice(stop);
    } else if (from >= 0) {
      next = text.slice(0, from) + blockFor(dir, f) + text.slice(stop);
    } else {
      next = text + (text && !text.endsWith(NEWLINE) ? NEWLINE : '') + blockFor(dir, f);
    }
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, next, 'utf8');
  }
  return {
    sep: ':',
    file,
    files,
    get() {
      // ANY of the files answers for all of them: a block in `.profile` alone
      // (say `.bashrc` was since deleted) still means LAIN is on PATH.
      for (const f of files) { const dir = dirIn(f); if (dir) return dir; }
      return '';
    },
    set(value) {
      // pathenv hands back "<existing>:<new>"; only the LAST entry is ours to
      // write, and writing the whole string would drag the caller's other
      // entries into a file that has no business holding them.
      const dir = String(value).split(':').filter(Boolean).pop() || '';
      for (const f of files) writeTo(f, dir);
    },
    /** Write the block ONLY into files missing it — the installer's heal for partial coverage, writing nothing when complete. */
    heal(dir) {
      if (!dir) return;
      for (const f of files) if (!dirIn(f)) writeTo(f, dir);
    },
    manual(dir) { return files.map((f) => `echo 'export PATH="${dir}:$PATH"' >> ${f}`).join(' && '); },
  };
}

/** How Unix asks "where is this command?" */
function whichCommand(name) { return ['/bin/sh', ['-c', `command -v ${name}`]]; }

/**
 * ONE LAUNCHER, and `exec` rather than a plain call.
 *
 * `exec` replaces the shell process instead of leaving it waiting, so signals
 * reach node directly and the exit code is node's own. A wrapper that forks
 * swallows Ctrl+C, which for an interactive REPL is not a subtlety.
 */
function shims(target, nodeExe = 'node') {
  const cliTarget = /lain\.js$/.test(String(target)) ? String(target).replace(/lain\.js$/, 'lain-cli.js') : target;
  const ideTarget = /lain\.js$/.test(String(target)) ? String(target).replace(/lain\.js$/, 'lain-ide.js') : target;
  // Through bin/lain-launch.js: a staged update exits 75 and the loop relaunches it (restart.json), on Linux too.
  const launch = String(target).replace(/[^\\/]+$/, 'lain-launch.js');
  const launcher = (t, note) => [
    '#!/bin/sh',
    `# ${note} Generated by distribution/install.js — edits are lost on reinstall.`,
    `LAIN_INSTALL_ROOT="${path.join(os.homedir(), '.lain', 'install-root')}" exec ${nodeExe === 'node' ? 'node' : `"${nodeExe}"`} "${launch}" "${t}" "$@"`,
    '',
  ].join('\n');
  return {
    lain: launcher(target, 'LAIN launcher.'),
    'lain-cli': launcher(cliTarget, 'LAIN CLI-only launcher (never opens the IDE).'),
    'lain-ide': launcher(ideTarget, 'LAIN IDE launcher (opens the IDE directly).'),
  };
}

const executable = ['lain', 'lain-cli', 'lain-ide'];

function defaultBin(home) { return path.join(home, 'bin'); }

module.exports = { env: envFor(), envFor, shims, executable, defaultBin, whichCommand, profileFile, profileFiles, BEGIN, END, blockFor };
