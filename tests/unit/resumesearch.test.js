'use strict';

/**
 * RESUME LIVE SEARCH — typing inside the picker filters sessions as you type
 * (the /model picker's pattern), instead of only `/resume <words>` up front.
 * The shelf's first-letter action shortcuts are off while searchable, or the
 * letters you'd search with would fire actions ('c' → Continue).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test } = require('../helpers');

module.exports = async function () {
  await test('RESUME SEARCH: a searchable shelf registers no letter shortcuts; a plain shelf still does', () => {
    const { shelf } = require('../../src/ui/shelf');
    const actions = [{ label: 'Continue', value: 'continue' }, { label: 'Details', value: 'details' }];
    const plain = shelf({ title: 't', choices: [{ label: 'one', value: '1' }, { label: 'two', value: '2' }], actions });
    assert.ok(plain.shortcuts.c && plain.shortcuts.d, 'unique first letters run their actions normally');
    assert.strictEqual(typeof plain.onClick, 'function', 'mouse handling is wired');
    const searching = shelf({ title: 't', choices: [{ label: 'one', value: '1' }], actions, searchable: true });
    assert.deepStrictEqual(Object.keys(searching.shortcuts), [], 'no letter is claimed while typing a search');
    assert.strictEqual(typeof searching.onClick, 'function', 'mouse handling survives searchable mode');
  });

  await test('RESUME SEARCH: the picker registers the live filter and searches the loaded rows', () => {
    const resume = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'resume.js'), 'utf8');
    assert.match(resume, /setModelFilter/, 'the picker hooks live input text');
    assert.match(resume, /sessionIndex\.search\(all, liveQuery\)/, 'the filter runs the same search as /resume <words>');
    assert.match(resume, /searchable: true/, 'the shelf is built searchable');
    assert.match(resume, /type to search/, 'the footer says so');
    assert.match(resume, /setLiveFilter\(null\)/, 'the hook is cleared when the picker closes');
  });

  await test('RESUME SEARCH: sessionIndex.search matches objective, project, last words, id and state', () => {
    const si = require('../../src/sessionindex');
    const rows = [
      { id: 'aaa', objective: 'fix the login bug', project: 'web', lastUser: 'hello', lastLain: '', lastExternal: 'imported from pi: setup polystrata', state: 'open' },
      { id: 'bbb', objective: 'write docs', project: 'api', lastUser: 'readme please', lastLain: '', lastExternal: '', state: 'done' },
    ];
    assert.strictEqual(si.search(rows, 'login').length, 1, 'objective word');
    assert.strictEqual(si.search(rows, 'polystrata').length, 1, 'imported/external words are searchable too');
    assert.strictEqual(si.search(rows, 'bbb').length, 1, 'by id');
    assert.strictEqual(si.search(rows, 'fix bug').length, 1, 'every word must match');
    assert.strictEqual(si.search(rows, 'fix docs').length, 0, 'words do not span rows');
    assert.strictEqual(si.search(rows, '').length, 2, 'empty query restores everything');
  });
};
