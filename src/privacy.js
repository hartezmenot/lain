'use strict';
/**
 * NOTHING LAIN SENDS IS OFFERED FOR TRAINING, AND NO TOOL IT RUNS PHONES HOME (person, 2026-12-21:
 * "no prompt and session send out for training or data leaked").
 *
 * A prompt has to reach the model to be answered; everything past that is switched off here, at the
 * point where LAIN hands a request or a process to someone else:
 * - Claude Code: usage metrics, error reports, /feedback uploads and the transcript-share survey
 *   (code.claude.com/docs/en/data-usage).
 * - Codex: the Statsig analytics exporter and /feedback (Codex config reference: analytics.enabled,
 *   feedback.enabled).
 * - OpenRouter: only providers that neither store nor train on the request (provider.data_collection).
 * - OpenAI API: store=false, so a chat is not kept for evals or distillation.
 * - Gemini Code Assist free tier: freeTierDataCollectionOptin=false on the account (gemini-cli /privacy).
 *
 * What no client can switch off stays the account owner's: "Help improve Claude"
 * (claude.ai/settings/data-privacy-controls) and ChatGPT's "Improve the model for everyone" decide
 * training for subscription sign-ins. diagnose() names them so they are never forgotten.
 */

const CLAUDE_ENV = Object.freeze({
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  DISABLE_FEEDBACK_COMMAND: '1',
  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
  DO_NOT_TRACK: '1',
});

// Global flags: they go before the subcommand (`codex -c … app-server`, `codex -c … exec`).
const CODEX_ARGS = Object.freeze(['-c', 'analytics.enabled=false', '-c', 'feedback.enabled=false']);

function hostOf(url) { try { return new URL(String(url)).hostname.toLowerCase(); } catch { return ''; } }

/** The chat-completions body, with the provider's own "do not keep or train on this" switch when it has one. */
function chatPayload(baseUrl, payload) {
  const host = hostOf(baseUrl);
  if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) {
    payload.provider = { ...(payload.provider || {}), data_collection: 'deny' };
  } else if (host === 'api.openai.com') {
    payload.store = false;
  }
  return payload;
}

/** OpenRouter's refusal when no provider for a model meets the policy, in words that say why. */
function explainRefusal(baseUrl, status, text) {
  const host = hostOf(baseUrl);
  if (!(host === 'openrouter.ai' || host.endsWith('.openrouter.ai'))) return null;
  if (status !== 404 || !/data policy|no endpoints/i.test(String(text || ''))) return null;
  return 'every OpenRouter provider for this model may store or train on prompts, and LAIN only sends to providers that do not — pick another model';
}

/** What LAIN cannot switch off from here: the account owner's own training settings. */
function diagnose() {
  return [
    'Claude subscriptions: claude.ai/settings/data-privacy-controls → "Help improve Claude" off',
    'ChatGPT / Codex sign-ins: chatgpt.com → Settings → Data controls → "Improve the model for everyone" off',
    'Antigravity / Gemini: LAIN turns free-tier data collection off on each account it reads; paid tiers are not used for training',
  ];
}

module.exports = { CLAUDE_ENV, CODEX_ARGS, chatPayload, explainRefusal, diagnose, hostOf };
