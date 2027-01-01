'use strict';

/**
 * NO AI SIGNS THE PERSON'S WORK (2027-01-01, person: "add to lain to prevent this especially watermark by claude").
 * Before an agent's shell command commits, tags or opens a pull request, its message is read: a credit line for an AI
 * ("Co-Authored-By: Claude …", "Generated with Claude Code", a session link) stops it, and the agent is told to leave it out.
 * `"aiCredit": true` in LAIN's config allows them again.
 *
 * It sees the command and a message file the command names. What a script writes inside itself is not visible here.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

/** The tools that run a command line. */
const TOOLS = /^(?:shell|run_bash|run_powershell|run_cmd|run_background|observe_start)$/;

const AI = '(?:claude(?:\\s+(?:code|opus|sonnet|haiku|fable)\\b|\\s*<)|anthropic|chatgpt|openai|codex|gemini|copilot|cursor\\s*(?:agent|<)|lain\\s*<)';
const MARKS = [
  new RegExp(`(?:co-authored|assisted|generated|signed-off)-by:[^\\n]*${AI}[^\\n]*`, 'i'),
  /(?:generated|created|written|made) (?:with|by|using) \[?(?:claude|anthropic|chatgpt|codex|gemini|copilot)\b[^\n]*/i,
  /claude-session:[^\n]*/i,
  /noreply@anthropic\.com/i,
];
/** The commands that write a message others will read. */
const GIT_WRITES = /\bgit\b(?:\s+-[cC]\s+(?:"[^"]*"|'[^']*'|\S+)|\s+--?[\w-]+(?:=\S+)?)*\s+(?:commit|commit-tree|merge|tag|notes)\b/;
const GH_WRITES = /\bgh\s+(?:pr|release|issue)\s+(?:create|edit|comment|merge|review)\b/;
const MESSAGE_FILE = /(?:^|\s)(?:-F|--file|--body-file|--notes-file)(?:\s+|=)("[^"]+"|'[^']+'|[^\s;|&]+)/g;
const MAX_FILE = 256 * 1024;

/** The first AI credit in a text, or ''. */
function find(text) {
  for (const re of MARKS) { const m = re.exec(String(text || '')); if (m) return m[0].trim().slice(0, 160); }
  return '';
}

/** The command without the here-documents that go to another program: text written into a file is not a commit message. */
function spoken(command) {
  const lines = String(command || '').split('\n'); const out = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const m = /(?:^|[^<])<<-?\s*(["']?)([A-Za-z_]\w*)\1/.exec(lines[i]);
    if (!m || GIT_WRITES.test(lines[i]) || GH_WRITES.test(lines[i])) continue;
    const end = lines.findIndex((l, k) => k > i && l.trim() === m[2]);
    if (end > i && !/\b(?:ba|z|da)?sh\b/.test(lines[i])) i = end;
  }
  return out.join('\n');
}

/** The credit this command would put into git or GitHub, or ''. */
function inCommand(command, cwd = process.cwd()) {
  const text = spoken(command);
  if (!GIT_WRITES.test(text) && !GH_WRITES.test(text)) return '';
  const said = find(text);
  if (said) return said;
  for (const m of text.matchAll(MESSAGE_FILE)) {
    const name = m[1].replace(/^["']|["']$/g, '').replace(/^~(?=\/)/, os.homedir());
    try {
      const file = path.resolve(cwd, name);
      const st = fs.statSync(file);
      const inFile = st.isFile() && st.size <= MAX_FILE ? find(fs.readFileSync(file, 'utf8')) : '';
      if (inFile) return inFile;
    } catch { /* not there yet, or `-F -`: the command's own text was read above */ }
  }
  return '';
}

/** Why this tool call is refused, or ''. */
function refuse(name, input, cwd, cfg = {}) {
  if (!TOOLS.test(name) || !input || !input.command || (cfg && cfg.aiCredit === true)) return '';
  const mark = inCommand(input.command, input.cwd ? path.resolve(cwd || process.cwd(), String(input.cwd)) : cwd);
  return mark ? `NOT RUN: the message credits an AI ("${mark}"). The person did not ask for that. Run it again without that line.` : '';
}

module.exports = { find, inCommand, refuse };
