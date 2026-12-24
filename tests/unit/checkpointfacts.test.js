'use strict';

/** WHAT A CHECKPOINT READS OUT OF THE TALK (src/checkpointfacts.js, compactor.js): rules, refusals, the value a setting has
 *  now, the check that last failed and the named next step all survive a compaction. */

const assert = require('assert');
const { test } = require('../helpers');
const N = require('../../src/checkpointfacts');
const { buildCheckpoint } = require('../../src/compactor');

const U = (content) => ({ role: 'user', content });
const A = (content) => ({ role: 'assistant', content });
let n = 0;
const call = (name, args, content) => { const id = `c${++n}`; return [{ role: 'assistant', content: '', tool_calls: [{ id, name, arguments: JSON.stringify(args) }] }, { role: 'tool', tool_call_id: id, content }]; };
const section = (text, name) => (new RegExp(`## ${name}\\n([\\s\\S]*?)(?=\\n## |$)`).exec(text) || [])[1] || '';

module.exports = async function () {
  await test('CHECKPOINT: a rule, a refusal, the value now and the failing check are kept', () => {
    const c = buildCheckpoint({}, [
      U('Make the upload survive a bad network. Never send the device name.'),
      A('RETRY_LIMIT is now 20.'), U('20 is too much, use 6 for RETRY_LIMIT'),
      A('We could write to a SQLite queue. Do you want that?'), U('no, keep it simple'),
      ...call('edit_file', { path: 'agent/upload.js' }, 'edited'), ...call('read_file', { path: 'agent/config.js' }, 'x'),
      ...call('shell', { command: 'npm test' }, '1 failed\nconnection reset by peer\n[exit 1]'),
      A('npm test still fails. The next step is to add jitter between retries.'),
    ]);
    assert.match(section(c, 'Decisions'), /RETRY_LIMIT is 6 \(was 20\)/);
    assert.match(section(c, 'Decisions'), /Never send the device name/);
    assert.match(section(c, 'Decisions'), /SQLite queue[\s\S]*keep it simple/);
    assert.match(section(c, 'Files changed'), /agent\/upload\.js/);
    assert.doesNotMatch(section(c, 'Files changed'), /agent\/config\.js/);
    assert.match(section(c, 'Open items'), /FAILING: npm test \(exit 1\).*connection reset by peer/);
    assert.match(section(c, 'Next step'), /add jitter/);
  });

  await test('CHECKPOINT: a check that passes later is no longer open', () => {
    const c = buildCheckpoint({}, [U('Fix the test'), ...call('shell', { command: 'npm test' }, '1 failed\n[exit 1]'), ...call('shell', { command: 'npm test' }, '9 passed\n[exit 0]'), A('Done: npm test passes.')]);
    assert.doesNotMatch(c, /FAILING/);
  });

  await test('CHECKPOINT: "Next step:" is read, and a closing report ends what was open before it', () => {
    const open = [U('Print labels. Change DPI to 600'), A('DPI is 600.'), U('use 203 for DPI'), ...call('shell', { command: 'npm test' }, '1 failed\n[exit 1]'), A('npm test still fails. Next step: scale the barcode to whole dots.')];
    const c = buildCheckpoint({}, open);
    assert.match(section(c, 'Decisions'), /DPI is 203 \(was 600\)/);
    assert.match(section(c, 'Next step'), /scale the barcode/);
    const d = buildCheckpoint({}, [...open, U('continue'), ...call('shell', { command: 'npm test' }, '9 passed\n[exit 0]'), A('Done: the barcode is scaled. Open: nothing')]);
    assert.strictEqual(section(d, 'Open items').trim(), '- none');
    assert.match(section(d, 'Next step'), /Nothing was open here/);
    const e = buildCheckpoint({}, [...open, A('Done: labels scaled Changed: a.js Checked: npm test Open: the return address is still cut')]);
    assert.match(section(e, 'Open items'), /return address is still cut/);
    assert.ok(!N.passing('Next I will add jitter.') && N.passing('I will check one more place.'));
  });

  await test('CHECKPOINT: a rejoined background result is not the goal, and "continue" is not one either', () => {
    const c = buildCheckpoint({}, [U('Clean the Docker image'), U('# Background results (rejoined)\n#j1 process · OK'), U('continue')]);
    assert.strictEqual(section(c, 'Goal').trim(), '- Clean the Docker image');
    assert.ok(N.isNudge('continue')); assert.ok(!N.isNudge('continue with the Docker image'));
  });
};
