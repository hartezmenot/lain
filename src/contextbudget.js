'use strict';

/** A BUDGET IS NOT A CEILING, AND CONFUSING THE TWO IS THE WHOLE DEFECT. */

const { CHARS_PER_TOKEN } = require('./session');

/** THE DEFAULT WORKING BUDGET, in tokens of conversation. */
const DEFAULT_BUDGET_TOKENS = 50_000;

/** Below this, compaction cannot help enough to be worth the history it costs. */
const MIN_BUDGET_TOKENS = 8_000;

/** The working budget in CHARACTERS, for this route and this config. */
function charsFor(pc, cfg = {}) {
  const env = Number(process.env.LAIN_CONTEXT_BUDGET_TOKENS);
  const set = Number(cfg && cfg.contextBudgetTokens);
  const want = Number.isFinite(env) && env > 0 ? env
    : (Number.isFinite(set) && set > 0 ? set : DEFAULT_BUDGET_TOKENS);
  // FAST spends more context, ECO less (profile.js) — within the same floor and ceiling.
  const scale = require('./profile').scale(cfg && cfg.executionProfile);
  // LAIN EXECUTION EFFORT (a model with no native effort — effortcaps.forRequest): Low keeps a small context packet,
  // Max allows a broader one. A model WITH native effort is untouched here: its effort goes to the provider.
  const lain = { low: 0.8, medium: 1, high: 1.2, xhigh: 1.4, max: 1.8 }[(pc && pc.lainEffort) || 'medium'] || 1;
  const budget = Math.max(MIN_BUDGET_TOKENS, Math.round(want * scale * lain)) * CHARS_PER_TOKEN;
  const ceiling = require('./session').budgetChars(pc);
  let chars = Math.min(budget, ceiling);
  // LOCAL ROUTES (strata: Janas, and other local runtimes) tokenize real prompts
  // denser than CHARS_PER_TOKEN assumes: measured ~3.1 chars per token, while
  // system prompt + 14 tool schemas take ~4,500 tokens. 3.6 undershot the window
  // and Janas refused with 413 context_length_exceeded. Keep a conservative share.
  const local = pc && (String(pc.provider || '') === 'strata' || String(pc.model || '').startsWith('strata/'));
  if (local) chars = Math.floor(chars * 0.65);
  return chars;
}

/** WHAT TO DO ABOUT A REQUEST OF THIS SIZE — named, so it can be reported. */
const ACTION = Object.freeze({ SEND: 'SEND', COMPACT: 'COMPACT', OVER: 'OVER' });

function decide(chars, budget) {
  if (!budget || chars <= budget) return { action: ACTION.SEND, chars, budget, over: 0 };
  return { action: ACTION.COMPACT, chars, budget, over: chars - budget };
}

module.exports = { charsFor, decide, ACTION, DEFAULT_BUDGET_TOKENS, MIN_BUDGET_TOKENS };
