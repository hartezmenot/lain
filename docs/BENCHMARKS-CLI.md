# CLI benchmark on one local model — LAIN vs OpenCode vs Claude Code vs pi

Every CLI below drives **the same server and the same model** — Strata (PolyStrata)
serving Qwen4-35B-A3B UD-IQ2_XS on an AMD Radeon RX 5500 XT 8 GB (Navi 14, `gfx1012`),
32K context — so the differences measured here are the CLIs themselves (their system
prompts, tool schemas, request patterns), not the model. Decode speed is the server's,
read from its own log line for every request; wall time is measured around each CLI run.

![Wall time per task by CLI](media/bench-cli.png)

_SVG source: [`media/bench-cli.svg`](media/bench-cli.svg) — grey bars are failed/timed-out tasks._

## Method

Same working directory, same three tasks, thinking off/effort-none where the CLI
exposes it, 600 s timeout per run:

| Task | Prompt | Passes when |
|---|---|---|
| chat | "Reply with exactly the single word READY…" | output contains `READY` |
| code | Write `fibonacci(n)` + a `fibonacci(10)` example | output has `def fibonacci` and `55` |
| tool | "Use the bash tool to count the words in notes.txt (`wc -w`)" | answer is `9` |

| CLI | How it reaches Strata | Settings used |
|---|---|---|
| pi 1.7.0 | `polystrata` OpenAI-compatible provider in `models.json` | `--thinking off` |
| OpenCode 2.5.0 | `polystrata` custom provider (`@opencode/ai/providers/openai-compatible`) | model `#none` variant |
| LAIN 0.2.7 | local runtime adapter (`src/local/strata.js`, `local:strata` connection) | `lain-cli -p` (model verified for the Coding Agent) |
| Claude Code 2.1.346 | Anthropic-compatible endpoint (`ANTHROPIC_BASE_URL`, dummy token) | `MAX_THINKING_TOKENS=0`, permissions bypassed for the sandbox task |

Machine: Ryzen 7 5700G, 32 GB RAM, Arch Linux. The PolyStrata server fills the card's
VRAM with its expert cache at load; expert cache hit rates during the runs ranged
44–94% as the cache kept warming.

## Results

| CLI | chat | code | bash tool | Total | Prompt tokens (max) | Decode tok/s (code task) |
|---|---|---|---|---|---|---|
| pi | 11.0s ✓ | 18.6s ✗¹ | 12.1s ✓ | 41.7s | ~1,400 | 45.5 |
| OpenCode (`#none`) | 56.3s ✓ | 18.2s ✓ | 16.2s ✓ | 90.7s | ~7,600 | 54.5 |
| LAIN (`lain-cli`) | 28.5s ✓ | 5.0s ✓ | 4.2s ✓ | **37.7s** | ~4,200 | 48.1 |
| Claude Code | 120.0s ✓ | 49.5s ✓ | 66.3s ✓ | 235.8s | ~17,200 | 50.6 |

Decode tok/s is the server log's own figure, weighted over the code task's requests —
the only long generation. Read it as engine speed: 45–55 tok/s whichever CLI asked.

¹ pi's code run failed the strict checker as-run (no literal `def fibonacci` in the
captured output, though the answer discussed `fibonacci(10)` → 55); an immediate rerun
with identical settings produced the function and passed. Model sampling variance,
shown as-run rather than re-rolled.
² OpenCode's first pass ran without `#none` (the variant was rejected — `capabilities.reasoning`
alone did not build it with the openai-compatible package). The provider config now declares
explicit effort variants (`body: {reasoning_effort: …}`); the figures above are the re-run
with `#none` (chat completion tokens 79 → 6).

Ordering caveat: CLIs ran sequentially (pi → OpenCode → LAIN → Claude) against a warming
expert cache (hit rates 44–94% across runs). LAIN's chat task bore its cold prompt read
(28.5s); its code/tool tasks then reused the server's prompt cache (98% hit receipts)
and took 5.0s/4.2s. Treat totals as a measured sequence, not a normalized ranking —
the per-task prompt sizes and the convergent decode speeds are the robust part.

## What the numbers mean (the runtime benefit)

Decode tok/s is the *server's* number and is the same whichever CLI asks — the engine
doesn't know or care who sent the request. What differs per CLI is everything around it:

- **Prompt overhead.** Each CLI re-sends its system prompt and tool schemas with every
  turn. Measured prompt sizes on this server: pi ~1.4K tokens, LAIN ~4.2K, OpenCode
  ~7.6K, Claude Code ~17K (14.3K on the code task). On this card a prompt token costs
  ~5 ms to read cold, so wall time tracks prompt size almost linearly — Claude Code
  spent ~2 minutes of its 120s chat run reading its own harness prompt, and a prompt
  that size is most of a 32K local window before the conversation starts. Wall time
  per task is mostly this tax, not generation.
- **Request count.** Tool tasks cost one extra round-trip everywhere (call → result →
  answer); LAIN additionally records the evidence, verification and receipts for each.

Where a *runtime adapter* (LAIN's term for pi/OpenCode-style providers and local
servers alike) earns its keep is not raw speed — it is that the local server becomes a
first-class LAIN connection: the same sessions, plan, tools, permissions and
verification as an API provider, selected in `/model` beside cloud models, with the
model's Agent lane granted only after LAIN's five-probe compatibility test passes
(instruction, tool request, tool result, cancellation, context recall — all five
passed for this Strata model). No API key exists to leak, the server is loopback-only,
and because LAIN's supervisor owns background work, closing the terminal mid-task
leaves the task paused-and-resumable instead of dead. The IDE is never involved:
`lain-cli` (and `cliOnly` in config) refuses every dashboard/window path on every
platform, so an agent run through Strata cannot pop the Harness open.

The honest trade-off: for one-shot chat/code prompts a lean CLI (pi) reaches the
(same) tokens sooner. LAIN's overhead buys persistence, evidence and multi-model
handover — measured here as the wall-time column, not hidden.

## Reproduce

```sh
# Strata (PolyStrata) serving Qwen4-35B-A3B UD-IQ2_XS on 127.0.0.1:8080, then:
pi -p -nc --no-session --model polystrata/qwen4-35b-a3b-ud-iq2_xs --thinking off "<prompt>"
opencode run --model polystrata/qwen4-35b-a3b-ud-iq2_xs#none "<prompt>"
lain-cli -p "<prompt>"
ANTHROPIC_BASE_URL=http://127.0.0.1:8080 ANTHROPIC_AUTH_TOKEN=local \
ANTHROPIC_MODEL=qwen4-35b-a3b-ud-iq2_xs claude -p "<prompt>" --dangerously-skip-permissions
```
