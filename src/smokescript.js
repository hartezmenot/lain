'use strict';

/** THE SMOKE SCRIPT — a small model cannot write 60 correct lines of bash, but it can list what to check. So it writes a smoke
 *  script that holds ONLY the list, `name | command | expected text | show command or dummy`, and LAIN puts the tested script
 *  around it: every check runs, the real output is shown, and PASS, FAIL, NO OUTPUT, DUMMY and NOT RUN are decided by the script.
 *  The call is expanded BEFORE it runs, so the permission question, the diff and the checkpoint all see the complete file.
 *  On for local models where bash is the shell; LAIN_SMOKESCRIPT=on|off overrides. A real script is never touched. */

const path = require('path');

const MAX_CHECKS = 60;
const FILE = /smoke[^/\\]*\.(?:sh|bash)$/i;
const END = 'END_OF_CHECKS';

function on(pc) {
  const v = String(process.env.LAIN_SMOKESCRIPT || '').toLowerCase();
  if (v === 'on' || v === 'off') return v === 'on';
  return Boolean(pc) && pc.locality === 'local' && process.platform !== 'win32';
}

const NOTE = [
  '# Smoke script',
  'LAIN has a complete, tested smoke script. Do not write bash yourself. Call write_file with path smoke.sh and a content that is ONLY the list of checks, one per line:',
  'name | command | expected text | show',
  '- expected text: words the real output must contain. Leave it empty only when the command prints nothing.',
  '- show: empty, or a command that shows the result of a silent check, or the word dummy when the check tests nothing real.',
  'If the person already listed the checks, copy their lines exactly. LAIN adds the rest of the script. Then run: bash smoke.sh',
].join('\n');

/** The note for a request that asks for a smoke script, or ''. */
function note(text) {
  const s = String(text || '');
  if (!/\bsmoke(?:[- ]?tests?)?\b/i.test(s)) return '';
  return /\bsmoke[\w-]*\.sh\b|\b(?:write|make|create|build|give|add|need|want)\b[^.\n]{0,80}\bsmoke\b|\bsmoke\b[^.\n]{0,40}\b(?:script|shell|bash)\b/i.test(s) ? NOTE : '';
}

/** The checks in a file that is only a list of checks; null for anything else, a real script above all. */
function rows(content) {
  const out = [];
  for (const raw of String(content || '').replace(/\r/g, '').split('\n')) {
    const l = raw.trim();
    if (!l || /^```\w*$/.test(l) || l.startsWith('#') || /^name\s*\|\s*command\s*\|/i.test(l) || /^[|:\s-]+$/.test(l)) continue;
    const pipes = (l.match(/\|/g) || []).length;
    if (pipes < 2 || l === END) return null;
    const row = pipes === 2 ? `${l} |` : l;             // the last field was left out
    const m = /^([^|]*)\|(.*)\|([^|]*)\|([^|]*)$/.exec(row);
    if (!m || !m[1].trim() || !m[2].trim() || /^(?:if|for|while|case|function|echo|local|export|set|do|done|then)\b/.test(m[1].trim())) return null;
    out.push(row);
  }
  return out.length && out.length <= MAX_CHECKS ? out : null;
}

/** Turn a call that writes only the list into one that writes the script. The number of checks, or 0. */
function expand(session, call) {
  if (!session || !session._smokeScript || !call || call.malformed || call.name !== 'write_file') return 0;
  const input = call.input || {};
  if (!FILE.test(path.basename(String(input.path || '')))) return 0;
  const list = rows(input.content);
  if (!list) return 0;
  call.input = { ...input, content: script(list) };
  call.expanded = `LAIN put its tested smoke script around your ${list.length} check${list.length === 1 ? '' : 's'}. Run it with: bash ${input.path}`;
  return list.length;
}

const TEMPLATE = String.raw`#!/bin/bash
# Runs every check, shows the real output, and never hides a failure.
mapfile -t CHECKS <<'END_OF_CHECKS'
@ROWS@
END_OF_CHECKS

trim() { local t="$1"; t="@{t#"@{t%%[![:space:]]*}"}"; printf '%s' "@{t%"@{t##*[![:space:]]}"}"; }
show() { # the last 40 lines, indented
  local lines; lines=$(printf '%s\n' "$1" | wc -l)
  [ "$lines" -gt 40 ] && echo "    ($((lines - 40)) lines left out)"
  printf '%s\n' "$1" | tail -n 40 | sed 's/^/    /'
}

declare -A count
not_proven=()
for row in "@{CHECKS[@]}"; do
  # name | command | expected | show; the command itself may contain |
  [[ "$row" =~ ^([^|]*)\|(.*)\|([^|]*)\|([^|]*)$ ]] || { echo "Cannot read this check: $row"; not_proven+=("$row"); continue; }
  name=$(trim "@{BASH_REMATCH[1]}"); command=$(trim "@{BASH_REMATCH[2]}")
  expected=$(trim "@{BASH_REMATCH[3]}"); extra=$(trim "@{BASH_REMATCH[4]}")

  output=$(timeout 60 bash -c "$command" </dev/null 2>&1); code=$?

  if [ "$extra" = dummy ]; then status="DUMMY"; why="it tests nothing real, so it does not count as a pass"
  elif [ "$code" = 127 ]; then status="NOT RUN"; why="a needed tool is missing: @{command%% *}"
  elif [ "$code" = 124 ]; then status="FAIL"; why="timed out"
  elif [ "$code" != 0 ]; then status="FAIL"; why="the command failed; expected: $expected"
  elif [ -z "$output" ]; then status="NO OUTPUT"; why="succeeded but showed nothing, so this is not proven"
  elif [ -z "$expected" ]; then status="FAIL"; why="no expected text was given for this check, so its output proves nothing"
  elif [[ "$output" == *"$expected"* ]]; then status="PASS"; why="the output contains: $expected"
  else status="FAIL"; why="the expected text is missing: $expected"; fi

  echo "== $name"
  echo "Command: $command"
  echo "Status: $status"
  echo "Output:"
  [ -n "$output" ] && show "$output"
  if [ "$status" = "NO OUTPUT" ] && [ -n "$extra" ]; then
    echo "Evidence from: $extra"
    show "$(timeout 60 bash -c "$extra" </dev/null 2>&1)"
  fi
  echo "Why: $why"
  echo
  count[$status]=$((@{count[$status]:-0} + 1))
  [ "$status" = PASS ] || not_proven+=("$name")
done

echo "== Count"
for status in "PASS" "FAIL" "NO OUTPUT" "DUMMY" "NOT RUN"; do echo "$status: @{count[$status]:-0}"; done
if [ "@{#not_proven[@]}" -eq 0 ]; then echo "Everything is proven"; exit 0; fi
printf 'Not proven:'; printf ' [%s]' "@{not_proven[@]}"; echo
exit 1
`.replace(/@\{/g, '${');

function script(list) { return TEMPLATE.replace('@ROWS@', () => list.join('\n')); }

module.exports = { on, note, rows, expand, script, NOTE };
