'use strict';

/** GENERATED TEXT IS NOT THE USER, AND THE WIRE MUST SAY SO STRUCTURALLY. */

const TAG = 'lain-context';

/** Every source that can contribute to the generated context block. */
const SOURCE = Object.freeze({
  MODE_GUIDANCE: 'mode-guidance',
  HANDOVER: 'handover',
  WORKING_CONTEXT: 'working-context',
  PLAN: 'plan',
  GOAL: 'goal',
  PROJECT_INTELLIGENCE: 'project-intelligence',
  READ_RECEIPTS: 'read-receipts',
  GIT_STATE: 'git-state',
  PINNED_FILES: 'pinned-files',
  RECOVERY: 'recovery',
  CLARIFICATION_BUDGET: 'clarification-budget',
  TASK_STATE: 'task-state',
});

/** WHO MAY EVER SPEAK AS "user" ON THE WIRE. */
const AUTHORITY = Object.freeze({
  ACTUAL_USER: 'actual_user',
  DURABLE_TASK: 'durable_task',
  CONTEXT: 'context',
  EVIDENCE: 'evidence',
  RECOVERY: 'recovery',
});

/** One provenance-tagged section. `text` is what actually gets joined into prose. */
function section(source, authority, text) {
  const body = String(text || '').trim();
  if (!body) return null;
  return { source: String(source), authority: String(authority), generated: authority !== AUTHORITY.ACTUAL_USER, text: body };
}

/** WRAP GENERATED TEXT FOR THE WIRE. */
function frame(text) {
  const body = String(text || '').trim();
  if (!body) return '';
  return `<${TAG}>\n${body}\n</${TAG}>`;
}

module.exports = { TAG, SOURCE, AUTHORITY, section, frame };
