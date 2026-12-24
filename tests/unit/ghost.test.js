'use strict';

/** GHOST EDITS (src/ghost.js): a new name the project does not have is fixed when exactly one close name exists, named when
 *  several do, left alone when none does; a later definition takes a fix back; an unverified ghost is sent back once, then
 *  put back as it was. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test, tmpdir } = require('../helpers');
const G = require('../../src/ghost');

function project(files) {
  const root = tmpdir('lain-ghost-');
  for (const [rel, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); }
  const { Session } = require('../../src/session'); const toolstep = require('../../src/toolstep');
  const session = new Session({ cwd: root }); G.begin(session);
  let n = 0;
  const run = (name, input) => toolstep.run({ id: `c${++n}`, name, input }, { session, toolCtx: { cwd: root } }).then((r) => r.result);
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  return { root, session, run, read };
}

async function withGhost(fn) {
  const had = process.env.LAIN_GHOST; process.env.LAIN_GHOST = 'on';
  try { await fn(); } finally { if (had === undefined) delete process.env.LAIN_GHOST; else process.env.LAIN_GHOST = had; }
}

const SETTINGS = { 'src/settings.js': 'const settingsGroup = { open() { return 1; } };\nmodule.exports = { settingsGroup };\n' };

module.exports = async function () {
  await test('GHOST: off unless LAIN_GHOST=on; off tracks nothing and changes no edit', async () => {
    const had = process.env.LAIN_GHOST; delete process.env.LAIN_GHOST;
    try {
      const { run, read, session } = project(SETTINGS);
      assert.strictEqual(session._ghost, null);
      const r = await run('write_file', { path: 'src/app.js', content: "const s = require('./settings');\ns.settingGroup.open();\n" });
      assert.ok(!/GHOST/.test(r.output));
      assert.match(read('src/app.js'), /settingGroup/);
    } finally { if (had !== undefined) process.env.LAIN_GHOST = had; }
  });

  await test('GHOST: names only in code; definitions, parameters and package imports are not uses', () => {
    const code = "const a = 'settingGroup'; // settingGroup\nfunction f(x, y = settingGroup) { return x; }\nconst { b } = require('pkg');\nconst { c } = require('./local');\n";
    const masked = G.mask(code, false);
    assert.strictEqual((masked.match(/settingGroup/g) || []).length, 1, 'only the default value is code');
    const d = G.defined(masked, code);
    for (const w of ['a', 'f', 'x', 'y', 'b']) assert.ok(d.has(w), `${w} is defined`);
    assert.ok(!d.has('settingGroup'), 'a default value is a use');
    assert.ok(!d.has('c'), "an import from the project ('./local') must exist there: a use");
    assert.ok(!G.defined(G.mask('if (ready) {\n}', false)).has('ready'), 'an if is not a method');
    assert.ok(G.runtime().has('readFileSync') && G.runtime().has('querySelector'));
  });

  await test('GHOST: exactly one close name is fixed in the file and said in the result', () => withGhost(async () => {
    const { run, read } = project(SETTINGS);
    const r = await run('write_file', { path: 'src/app.js', content: "const { settingGroup } = require('./settings');\n// settingGroup in a comment stays\nsettingGroup.open();\n" });
    assert.match(r.output, /GHOST: fixed settingGroup -> settingsGroup \(src\/settings\.js:1\)\./);
    assert.strictEqual(read('src/app.js'), "const { settingsGroup } = require('./settings');\n// settingGroup in a comment stays\nsettingsGroup.open();\n");
  }));

  await test('GHOST: peek\'s same-meaning words count as close; a property, Class vs instance and snake vs camel are never fixed', () => withGhost(async () => {
    const { run, read } = project({ 'src/ui.js': 'function openModal() {}\nconst settingsGroup = 1;\nclass PanelView {}\nmodule.exports = { openModal, settingsGroup, PanelView };\n' });
    const r = await run('edit_file', { path: 'src/ui.js', old: 'class PanelView {}', new: 'class PanelView {}\nfunction go(data) { openDialog(); panelView(); return data.settingGroup + data.settings_group; }' });
    assert.match(r.output, /GHOST: fixed openDialog -> openModal \(src\/ui\.js:1\)\.$/);
    assert.match(read('src/ui.js'), /openModal\(\); panelView\(\); return data\.settingGroup \+ data\.settings_group;/);
  }));

  await test('GHOST: several close names stay a ghost and are listed; a new name or a runtime name is left alone', () => withGhost(async () => {
    const { run, read } = project({ ...SETTINGS, 'src/more.js': 'const settingGroups = [];\nfunction readFileAsync() {}\nmodule.exports = { settingGroups, readFileAsync };\n' });
    const r = await run('write_file', { path: 'src/app.js', content: "const { readFileSync } = require('fs');\nsettingGroup.open();\nreadFileSync('x');\nbrandNewThing();\n" });
    assert.match(r.output, /GHOST: settingGroup is not in this project; it has (?=.*settingsGroup)(?=.*settingGroups)/);
    assert.ok(!/readFileSync|brandNewThing/.test(r.output), r.output);
    assert.match(read('src/app.js'), /^settingGroup\.open/m, 'not guessed');
  }));

  await test('GHOST: defining the name later takes the fix back', () => withGhost(async () => {
    const { run, read } = project({ 'src/table.js': 'function renderRows() {}\nmodule.exports = { renderRows };\n' });
    const a = await run('write_file', { path: 'src/view.js', content: "const { renderRow } = require('./table');\nrenderRow(1);\n" });
    assert.match(a.output, /fixed renderRow -> renderRows/);
    const b = await run('edit_file', { path: 'src/table.js', old: 'function renderRows() {}', new: 'function renderRows() {}\nfunction renderRow(r) { return r; }' });
    assert.match(b.output, /you defined renderRow, so the earlier fix renderRow -> renderRows in src\/view\.js is undone/);
    assert.match(read('src/view.js'), /^renderRow\(1\)/m);
  }));

  await test('GHOST AT THE END: verified ghosts become real; an unverified one is sent back once, then put back', () => withGhost(async () => {
    const files = { ...SETTINGS, 'src/more.js': 'const settingGroups = [];\nmodule.exports = { settingGroups };\n', 'src/app.js': 'module.exports = 1;\n' };
    {
      const { run, session, root } = project(files);
      await run('write_file', { path: 'src/app.js', content: 'settingGroup.open();\n' });
      await run('edit_file', { path: 'src/app.js', old: 'settingGroup.open();', new: "const { settingsGroup } = require('./settings');\nsettingsGroup.open();" });
      assert.strictEqual(await G.atEnd(session, { cwd: root }), null, 'fixed by the model: real');
    }
    const { run, read, session, root } = project(files);
    await run('write_file', { path: 'src/app.js', content: 'settingGroup.open();\n' });
    const first = await G.atEnd(session, { cwd: root });
    assert.match(first.wake, /^GHOST: not verified yet: src\/app\.js uses settingGroup, which nothing defines\. .*puts src\/app\.js back/);
    const second = await G.atEnd(session, { cwd: root });
    assert.match(second.notice, /^Put back as before this turn, because it was still unverified: src\/app\.js/);
    assert.strictEqual(read('src/app.js'), 'module.exports = 1;\n');
    assert.strictEqual(await G.atEnd(session, { cwd: root }), null, 'nothing left');
  }));

  await test('GHOST AT THE END: a ghost that does not parse is sent back too, and a new file is removed on put-back', () => withGhost(async () => {
    const { run, session, root } = project(SETTINGS);
    await run('write_file', { path: 'src/new.js', content: 'function broken( {\n' });
    assert.match((await G.atEnd(session, { cwd: root })).wake, /src\/new\.js does not parse/);
    await G.atEnd(session, { cwd: root });
    assert.ok(!fs.existsSync(path.join(root, 'src/new.js')), 'it did not exist before the turn');
  }));

  await test('NAME INDEX: read whole in a worker, kept in .lain/names.json; a later pass re-reads only changed files', async () => {
    const NI = require('../../src/nameindex');
    const root = tmpdir('lain-names-');
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src/a.js'), 'const settingsGroup = 1;\nfunction go(x) { return x; }\n');
    fs.writeFileSync(path.join(root, 'src/b.py'), 'def load_user_data():\n    pass\n');
    fs.writeFileSync(path.join(root, 'notes.md'), 'settingsGroupInProse\n');
    const a = await NI.get(root);
    assert.strictEqual(a.partial, false);
    assert.strictEqual(a.read, 2, 'code files only');
    const names = (rel) => a.files.get(path.join(root, rel)).names;
    assert.strictEqual(names('src/a.js').get('settingsGroup'), 1);
    assert.ok(!names('src/a.js').has('go'), 'a one-word name has nothing the check would fix: not kept');
    assert.strictEqual(names('src/b.py').get('load_user_data'), 1);
    assert.ok(fs.existsSync(NI.fileFor(root)));
    fs.writeFileSync(path.join(root, 'src/a.js'), 'const settingsGroups = 1;\n');
    const b = await NI.get(root, { since: Date.now() });
    assert.deepStrictEqual([b.read, b.reused], [1, 1]);
    assert.ok(b.files.get(path.join(root, 'src/a.js')).names.has('settingsGroups'));
  });

  await test('NAME INDEX: a name made in an earlier turn is known in the next one, so it is never "fixed" away', () => withGhost(async () => {
    const first = project({ 'src/table.js': 'function renderRows() {}\nmodule.exports = { renderRows };\n' });
    await require('../../src/nameindex').get(first.root, { since: first.session._ghost.at });
    fs.writeFileSync(path.join(first.root, 'src/row.js'), 'function renderRow(r) { return r; }\nmodule.exports = { renderRow };\n');   // the earlier turn
    G.begin(first.session);   // the next turn
    const r = await first.run('write_file', { path: 'src/view.js', content: "const { renderRow } = require('./row');\nrenderRow(1);\n" });
    assert.ok(!/GHOST/.test(r.output), r.output);
    assert.match(first.read('src/view.js'), /^renderRow\(1\)/m);
  }));
};
