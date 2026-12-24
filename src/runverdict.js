'use strict';

/** THE RUN VERDICT — LAIN says what a finished command proved, so a small model only has to explain it.
 *  FAIL: it exited 0, but its own output reports a failure. NO OUTPUT: it ended well and showed nothing.
 *  DUMMY: it only prints a fixed text, or its test is a mock. NOT RUN: skipped, or the tool is missing. PASS: a counted test run.
 *  A command that only reads or searches gets no verdict: the word "failed" inside a file is not a failure.
 *  On for local models, like selfcheck.js. LAIN_VERDICT=on|off overrides. It adds a line and never changes the exit code. */

const TEST_RUN = /\b(?:test|tests|jest|pytest|vitest|mocha|rspec|phpunit|unittest|check|smoke|verify|selfcheck|self-check)\b/i;
const READS = /^(?:cat|bat|head|tail|less|sed\s+-n|awk|grep|egrep|rg|ag|find|fd|ls|tree|stat|file|wc|diff|git\s+(?:log|show|diff|blame|grep|status|branch)|journalctl|dmesg|jq|type|get-content|select-string|get-childitem|findstr|dir)\b/i;
const PRINTS = /^(?:echo|printf|true|:|write-output|write-host)\b/i;
const NOT_RUN = /\b(?:command not found|is not recognized as (?:an internal|the name)|executable file not found)\b|^\s*(?:skip(?:ped|ping)?|not started)\b\s*[:(,]|^\s*(?:#|ℹ)?\s*skipped[: ]+[1-9]|^\s*[1-9]\d* skipped\b(?!.*\b(?:passed|failed)\b)/im;
const MOCK = /^\s*\[(?:mock|stub|fake|dry[- ]?run)\]|\b(?:using|with) (?:a )?(?:fake|mock|stub)\w*\b|\((?:stubbed|mocked|simulated)\)|^\s*simulated\b/im;
const NONE_CHOSEN = /\b0 selected\b|\bno tests ran\b/i;
const MOCK_FLAG = /\s--?(?:mock(?:-all)?|simulate|stub|fake)\b/i;
const BROKEN = [
  /\b[1-9]\d* (?:tests? )?fail(?:ed|ing|ures?)\b/i, /^(?:#|ℹ)\s*fail [1-9]\d*/im, /\bfailures?[:=]\s*[1-9]/i,
  /Traceback \(most recent call last\)/, /\bSegmentation fault\b|\bcore dumped\b/i, /^(?:Uncaught |panic: |fatal: )/m,
  /^\s*(?:\w+: )*(?:ERROR|\w+Error|error(?:\[\w+\])?):/m, /\bPermission denied\b|\bRead-only file system\b|\bNo space left on device\b/i,
  /\bConnection (?:refused|timed out|reset)\b|\bCould not resolve host\b/i, /\b(?:404 Not Found|50[0-4] (?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Time-?out))\b|^Internal Server Error$|^Cannot (?:GET|POST) \//m,
];

function on(pc) {
  const v = String(process.env.LAIN_VERDICT || '').toLowerCase();
  if (v === 'on' || v === 'off') return v === 'on';
  return Boolean(pc) && pc.locality === 'local';
}

/** The command's own bytes: without colour, LAIN's header and LAIN's bracket notes. */
function body(output) {
  return String(output || '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '').split('\n')
    .filter((l) => !/^\[(?:via [^\]]*|exit -?\d+|no output|no match|output truncated)\]\s*$/.test(l)).join('\n').trim();
}

/** `python -c "print('ok')"`: a program that is one print of a fixed text. */
const FIXED = /^(?:node|python3?|ruby|php|perl)\s+-\w+\s+(["'])\s*(?:console\.log|print|puts|echo)\s*\(?\s*(?:'[^']*'|"[^"]*"|\\"[^"]*\\")\s*\)?\s*;?\s*\1\s*$/;
/** "got 2, expected 4": the output itself names two different numbers. */
function mismatch(seen) {
  const m = /(?<![\w.])(-?\d+(?:\.\d+)?)\b[^\n\d]{0,14}\b(?:expected|want(?:ed)?|should be)\b:?\s*(-?\d+(?:\.\d+)?)\b/i.exec(seen);
  return m && Number(m[1]) !== Number(m[2]) ? m[0] : '';
}

/** The parts that decide what a chain proves: setup such as `cd` and assignments is left out. */
function parts(command) {
  return String(command || '').replace(/(["'])(?:\\.|(?!\1)[^\\])*\1/g, '$1$1').split(/&&|\|\||[;\n]|(?<![&>])&(?![&>])/)
    .map((s) => s.trim().replace(/^(?:\w+=\S*\s+)+/, '')).filter((s) => s && !/^(?:cd|export|set|source|\.)\b/.test(s));
}

const quote = (s, re) => { const l = s.split('\n').find((x) => re.test(x)) || s.split('\n')[0]; return l.trim().slice(0, 160); };

/** { status, why } or null when nothing certain can be said. */
function judge({ command, output, exitCode, noMatch = false }) {
  if (typeof exitCode !== 'number' || noMatch) return null;
  const seen = body(output); const cmd = parts(command);
  if (!cmd.length) return null;
  if (NOT_RUN.test(seen) && !cmd.every((c) => READS.test(c)) && !require('./emptypass').ranNothing(seen)) return { status: 'NOT RUN', why: `it did not really run: "${quote(seen, NOT_RUN)}"` };
  if (exitCode === 127) return { status: 'NOT RUN', why: `the command does not exist here: "${quote(seen, /No such file|not found/i)}"` };
  if (TEST_RUN.test(String(command)) && NONE_CHOSEN.test(seen)) return { status: 'DUMMY', why: 'no test was selected, so nothing was tested' };
  if (exitCode !== 0) return null;                    // the exit code already says it
  if (cmd.every((c) => READS.test(c)) && seen) return null;
  if (cmd.every((c) => PRINTS.test(c) && !/\$\(|`|>|\|/.test(c)) && !/\$\(|`|\$[\w{?]/.test(String(command))) return { status: 'DUMMY', why: 'the command only prints a fixed text, so it proves nothing' };
  if (FIXED.test(String(command).trim())) return { status: 'DUMMY', why: 'the command only prints a fixed text, so it proves nothing' };
  if (!seen) return { status: 'NO OUTPUT', why: 'it exited 0 but showed nothing. Do not report it as proven; run a command that shows the result' };
  const first = cmd.filter((c) => !PRINTS.test(c));
  if (!first.every((c) => READS.test(c))) {
    const bad = BROKEN.find((re) => re.test(seen));
    const off = mismatch(seen);
    if (off) return { status: 'FAIL', why: `it exited 0, but the output is not what was expected: "${off}"` };
    if (bad) return { status: 'FAIL', why: `it exited 0, but its output reports a failure: "${quote(seen, bad)}"` };
  }
  if (!TEST_RUN.test(String(command))) return MOCK_FLAG.test(command) ? { status: 'DUMMY', why: 'it ran against a stand-in, not the real thing' } : null;
  if (MOCK.test(seen) || MOCK_FLAG.test(command)) return { status: 'DUMMY', why: 'it ran against a stand-in, not the real thing' };
  const n = /\b([1-9]\d*) (?:tests? )?pass(?:ed|ing)?\b/i.exec(seen) || /^(?:#|ℹ)\s*pass ([1-9]\d*)/m.exec(seen);
  return n ? { status: 'PASS', why: `${n[1]} passed and none failed` } : null;
}

/** The line for one finished command, or ''. */
function note(session, { command, result }) {
  if (!session || !session._verdict || !result || result.denied || result.detached || result.interrupted) return '';
  const v = judge({ command, output: result.output, exitCode: result.exitCode, noMatch: Boolean(result.noMatch || result.noneSearched) });
  if (!v) return '';
  result.verdict = v.status;
  return `VERDICT: ${v.status}: ${v.why}.`;
}

module.exports = { on, judge, note, body };
