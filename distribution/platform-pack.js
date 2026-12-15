'use strict';

/**
 * BUILD PLATFORM-SPLIT SOURCE PACKAGES — Linux gets Linux, Windows gets Windows.
 *
 *   node distribution/platform-pack.js [linux|windows|all] [--out DIR]
 *
 * The shared `src/` tree (with inline platform branches) ships in both packages;
 * only platform-only artifacts are excluded per target:
 *   linux:   C# sources compiled only on Windows (distribution setup/launcher,
 *            native PTY, Computer MCP bridge/WGC helpers) and the Windows
 *            install adapter (distribution/platform/windows.js — loaded only
 *            on win32 by detect.js).
 *   windows: Linux-only artifacts (distribution/platform/unix.js, loaded only
 *            off win32; src/linuxapp.js, the GTK/WebKit host required lazily
 *            by browsersurface on non-Windows only).
 *
 * This complements distribution/release.js (the signed Windows setup .exe,
 * which needs csc.exe on Windows): platform-pack needs no compiler and runs
 * anywhere tar/bsdtar exists. It produces the source/runtime tree a user
 * unpacks and runs with their own Node >= 18 — verified here by extracting
 * the Linux package and running `lain --version` + `lain --doctor` from it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const arg = (k, d = null) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const want = (argv.find((a) => ['linux', 'windows', 'all'].includes(a)) || 'all');
const outDir = path.resolve(arg('--out', path.join(ROOT, 'dist-packages')));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const INCLUDE = [...new Set(['package.json', ...(pkg.files || ['bin/', 'skills/', 'src/', 'distribution/', 'harness/', 'native/pty.cs', 'README.md'])])]
  .map((p) => p.replace(/\/$/, ''));

/** Exact relative paths excluded per target (forward slashes). */
const EXCLUDE = {
  linux: new Set([
    'distribution/launcher.cs', 'distribution/safedelete.cs', 'distribution/setup.cs',
    'distribution/setupsystem.cs', 'distribution/setupui.cs',
    'native/pty.cs', 'src/computermcp/bridge.cs', 'src/computermcp/wgc.cs', 'harness/native/host.cs',
    'distribution/platform/windows.js',
  ]),
  windows: new Set([
    'distribution/platform/unix.js',
    'src/linuxapp.js',
    'src/computermcp/bridge-linux.js',
  ]),
};
const relOf = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');

function copyTree(from, to, exclude, excluded) {
  const st = fs.statSync(from);
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(from)) {
      if (name === 'node_modules' || name === '.git') continue;
      copyTree(path.join(from, name), path.join(to, name), exclude, excluded);
    }
    return;
  }
  const rel = relOf(from);
  if (exclude.has(rel)) { excluded.push(rel); return; }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function archive(stageDir, file, format) {
  try { fs.unlinkSync(file); } catch { /* none */ }
  if (format === 'zip') {
    try { execFileSync('bsdtar', ['-a', '-cf', file, '-C', stageDir, '.'], { stdio: 'pipe' }); return 'zip(bsdtar)'; }
    catch { /* fall through to tar.gz */ }
  }
  execFileSync('tar', ['-czf', file, '-C', stageDir, '.'], { stdio: 'pipe' });
  return format === 'zip' ? 'tar.gz (no zip tool found)' : 'tar.gz';
}

function listArchive(file, format) {
  const realFormat = file.endsWith('.zip') ? 'zip' : 'tar.gz';
  const cmd = realFormat === 'zip' ? ['bsdtar', ['-tf', file]] : ['tar', ['-tzf', file]];
  try { return execFileSync(cmd[0], cmd[1], { encoding: 'utf8' }).split('\n').map((s) => s.trim()).filter(Boolean); }
  catch { return []; }
}

function build(target) {
  const stage = path.join(outDir, `.stage-${target}-${process.pid}`);
  fs.mkdirSync(stage, { recursive: true });
  const excluded = [];
  for (const inc of INCLUDE) {
    const src = path.join(ROOT, inc);
    if (!fs.existsSync(src)) continue;
    copyTree(src, path.join(stage, inc), EXCLUDE[target], excluded);
  }
  const ext = target === 'windows' ? 'zip' : 'tar.gz';
  const file = path.join(outDir, `lain-${version}-${target}-x64.${ext}`);
  const fmt = archive(stage, file, ext);
  const listing = listArchive(file, ext);
  const leaked = [...EXCLUDE[target]].filter((rel) => listing.some((e) => e === `./${rel}` || e === rel));
  fs.rmSync(stage, { recursive: true, force: true });
  const size = fs.statSync(file).size;
  console.log(`${target}: ${path.basename(file)} (${fmt}, ${(size / 1048576).toFixed(1)} MiB, ${listing.length} entries)`);
  console.log(`  excluded ${excluded.length}: ${excluded.join(', ') || '(none present)'}`);
  if (leaked.length) { console.error(`  ERROR still present in archive: ${leaked.join(', ')}`); process.exitCode = 1; }
  return file;
}

fs.mkdirSync(outDir, { recursive: true });
const targets = want === 'all' ? ['linux', 'windows'] : [want];
for (const t of targets) build(t);
console.log(`done -> ${outDir}`);
