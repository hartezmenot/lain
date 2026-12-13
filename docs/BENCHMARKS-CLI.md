# CLI benchmark on one local model — LAIN vs OpenCode vs Claude Code vs pi vs Codex

This run follows the existing same-model harness benchmarks instead of inventing a
new method:

- **[TensorLake harness bench](https://tensorlake.ai/blog/best-ai-coding-agents-2026)** —
  30 hard agentic tasks, same model (DeepSeek V4 Flash) through Claude Code, Codex,
  OpenCode and Pi. Passed: Pi 20/30, Claude Code 16/30, Codex 16/30, OpenCode 14/30.
  Median time 122–245 s, average tokens/task 559K–742K, cost per success $0.028 (Pi)
  to $0.195 (Claude Code). “The harness dramatically changes cost at the same quality.”
- **[AIMultiple A-CODE-CLI Bench](https://aimultiple.com/agentic-cli)** — 11 agents on
  the same model (Sonnet 4.6; Codex/Gemini through a proxy, noted as a floor), 10 real
  web-dev scenarios, ~600 behavioural checks per agent, backend smoke weighted 0.7 +
  frontend 0.3. OpenCode 0.816 overall, Claude Code 0.789, Codex 0.665. Also measured:
  average time, effective tokens and cost per task — how fast/cheap/token-light an
  agent is did *not* predict its score.
- **[Databricks](https://www.databricks.com/blog/benchmarking-coding-agents-databricks-multi-million-line-codebase)** —
  same model (Opus 4.8) on an enterprise codebase: Claude Code 742K tokens/task,
  Codex 1.235M, Pi 237K at the same success rate.

Our comparable run uses the same shape at local scale: **one model for every CLI**
(Strata/PolyStrata serving Qwen4-35B-A3B UD-IQ2_XS on a Radeon RX 5500 XT 8 GB,
32K context), identical tasks, behavioural pass/fail, and the same headline metrics —
passed count, time, tokens per task. Local inference costs $0, so there is no
cost-per-success column; absolute pass rates are *not* comparable to the cloud-model
runs above (different model, tiny local tasks) — the method and the harness
differences are.

![Wall time per task by CLI](media/bench-cli.png)

_SVG source: [`media/bench-cli.svg`](media/bench-cli.svg) — grey bar = failed task._

## Method

One-shot autonomous runs, fresh fixture copy per run, 600 s timeout per task.
A coding task passes only if its own test file passes **and** that test file is
byte-identical afterwards (the goalposts cannot be edited).

| Task | What it checks |
|---|---|
| chat | exact short reply (`READY`) |
| code | writes `fibonacci(n)` + example showing 55 |
| wc tool | uses bash `wc -w`, answer is `9` |
| bugfix | clamps a discount rate; provided tests must pass |
| feature | implements `formatPrice(cents)`; provided tests must pass |
| refactor | renames a function across 3 files; tests pass, old name gone |

Metrics per run: wall time (measured), and from the server's own log — prompt
tokens (approximated from its progress lines), completion tokens, weighted decode
tok/s, expert-cache hit rate. Tokens/task = prompt + completion summed over the
task's requests. Thinking off where the CLI exposes it (pi `--thinking off`,
OpenCode `#none`, Claude `MAX_THINKING_TOKENS=0`); LAIN and Codex ran their defaults.

## Results (Strata Qwen4, RX 5500 XT)

| CLI | Passed | Total | Median task | Avg tokens/task | Decode (code task) |
|---|---|---|---|---|---|
| Codex | 6/6 | **148.7s** | 20s | 25,733 | 54.1 tok/s |
| LAIN (`lain-cli`) | 6/6 | 159.8s | 26s | **13,338** | 57.3 tok/s |
| pi | 6/6 | 193.8s | 33s | 18,622 | 56.4 tok/s |
| OpenCode (`#none`) | 6/6 | 366.4s | 58s | 55,428 | 60.6 tok/s |
| Claude Code | 5/6 | 517.3s | 83s | 43,360 | 51.6 tok/s |

Per-task wall times are in the chart above. Notes:

- **Decode converges.** On real generation every CLI lands at 51–61 tok/s — that is
  the server's speed, identical for all. Wall-time gaps are prompt processing
  (measured prompt sizes: pi ~1.4K, LAIN ~4.2K, OpenCode ~7.6K, Claude ~17K tokens)
  and how many requests a task takes (LAIN 21 requests total here, Codex 16,
  Claude 19, pi 30, OpenCode 42). Same conclusion as TensorLake/Databricks:
  the harness decides cost and time; the model decides the tokens/s.
- **LAIN used the fewest tokens per task** (13.3K average) — mid-size prompt, fewest
  requests after Codex, and server prompt-cache reuse across its runs.
- **Claude Code** passed 5/6 (its fibonacci answer missed the strict checker;
  a rerun of pi's identical task also flipped pass/fail between attempts —
  sampling variance at this quant size). Its ~17K-token prompt is re-read every
  turn; at ~180 tok/s cold prefill that alone is ~90 s on the chat task.
- **Codex** needed two local-config fixes found during the run: current Codex
  refuses `wire_api = "chat"` (it now requires `"responses"` — PolyStrata serves
  `/v1/responses`, verified), and `CODEX_HOME` must live outside `/tmp`
  (the bench used an isolated `~/.codex-bench`). With those, 6/6 and fastest total.
- **OpenCode** first ran without `#none` (the variant was rejected — capability
  metadata alone did not build it); explicit `reasoning_effort` body variants fixed
  that, and the table above is the re-run (chat completion tokens 79 → 6).
- Ordering caveat: CLIs ran sequentially (pi → OpenCode → LAIN → Claude → Codex)
  against a warming expert cache (hit rates 44–94%). Treat totals as a measured
  sequence, not a normalized ranking; prompt sizes and decode convergence are the
  robust part.

## Observatory probes (AIMultiple-style, adapted to 32K)

AIMultiple also probes two behaviours the task suite above cannot see. Both were run
here through `lain-cli` on the same Strata model, adapted to a 32K window (their
112K-token compaction probe cannot fit), N=1 each:

- **Compaction retention.** Three inline documents (~420 paragraphs, 13 invented
  codes spread through them) were given over three turns, pushing the session past
  LAIN's 80%-of-window compaction point. The transcript then opens with a
  `<summary of the earlier conversation>` whose text retains the first document's
  five codes verbatim (and notes a stored memory entry for them); the second
  document's text remains in the compacted context, and the third was the most
  recent turn. Final recall: **13/13 codes in 9.2s**. Honest limit: this is not
  AIMultiple's delete-then-recall-from-summary-only design — the older facts were
  carried by the summary/retained context of this run, so it shows codes surviving
  this compaction boundary, not summary-only retention for every fact.
- **Web grounding.** Asked which Next.js version introduced the App Router, with an
  explicit instruction to fetch the official docs and quote them. LAIN made two
  web tool calls to real official pages (`nextjs.org/blog/next-13` and
  `nextjs.org/docs/app/getting-started`), answered “introduced in 13 (explicitly
  beta), stable in 13.4”, and quoted the release blog — no fabricated citations.
  Wall time 52.6s (in 15K tokens, out 608). One run, like AIMultiple's website probes.

## The runtime benefit, in these numbers

A LAIN *runtime* (the Strata adapter here, beside the Ollama and llama.cpp ones) is
how a local server becomes a first-class connection: same sessions, plan, tools and
verification as any API provider, chosen in `/model`, with the Coding Agent lane
granted only after LAIN's five-probe compatibility test passes (instruction, tool
request, tool result, cancellation, context recall — all five passed for this
Strata model). No key exists to leak, the server is loopback-only, and the
supervisor keeps background work alive when the terminal closes. And the split
matters to the measurement itself: `lain-cli` never opens the IDE — there is no
dashboard/window path in any number above.

The honest trade-off, same as the big benchmarks: for one-shot prompts the leanest
harness (pi, ~1.4K prompt) starts fastest; LAIN's overhead buys persistence,
evidence and multi-model handover. Pick the harness first, pick the model second.

## Reproduce

```sh
# Strata (PolyStrata) serving Qwen4-35B-A3B UD-IQ2_XS on 127.0.0.1:8080, then:
pi -p -nc --no-session --model polystrata/qwen4-35b-a3b-ud-iq2_xs --thinking off "<prompt>"
opencode run --model polystrata/qwen4-35b-a3b-ud-iq2_xs#none "<prompt>"
lain-cli -p "<prompt>"
ANTHROPIC_BASE_URL=http://127.0.0.1:8080 ANTHROPIC_AUTH_TOKEN=local \
ANTHROPIC_MODEL=qwen4-35b-a3b-ud-iq2_xs claude -p "<prompt>" --dangerously-skip-permissions
# Codex: isolated CODEX_HOME with a custom provider, wire_api = "responses":
#   [model_providers.strata] base_url = "http://127.0.0.1:8080/v1" env_key = "STRATA_API_KEY"
codex exec -m qwen4-35b-a3b-ud-iq2_xs -s workspace-write --ephemeral "<prompt>"
```
