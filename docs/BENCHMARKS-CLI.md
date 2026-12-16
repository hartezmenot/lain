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

Our comparable run uses the same shape at local scale, reported the
[FrontierHarness](https://frontierharness.org) way: **one model for every CLI**
(PolyStrata serving Qwen4-35B-A3B Heretic v3 UD-Q2_K_XL on a Radeon RX 5500 XT 8 GB,
32K context), identical tasks, behavioural pass/fail, and the headline metrics below —
**pass rate** (quality), **average cost per task** and **cost per pass**, and
**average time per task / time per pass** (speed). Local inference costs $0, so cost
is reported in tokens (prompt + completion, failed attempts included), never dollars.
Absolute pass rates are *not* comparable to the cloud-model runs above (different
model, tiny local tasks) — the method and the harness differences are. One deviation
from FrontierHarness: **1 attempt per task** (they run 4), so with 6 tasks the pass
rates here are coarse — every CLI passes everything, and the separation is cost/time.

![Pass rate versus average cost per task (scatter)](media/bench-cli.png)

_SVG source: [`media/bench-cli.svg`](media/bench-cli.svg) — hover a point in the SVG for its numbers (CSS-only; renders where the viewer supports it). The PNG above is the static version._

**How to read the charts.** The scatter's axes are pass rate (vertical: verifier
passes ÷ scored tasks) and average cost per task (horizontal, logarithmic: mean
prompt + completion tokens over all six tasks, failed attempts included — local
inference is $0, so tokens are the cost unit). In plain words, one token is about
¾ of a word: pi's 6,303 tokens per task is about 16 pages of text re-read, Claude
Code's 70,069 is about 175 pages — a novel — re-read for every task, and the server
must read every token before it can answer (~200/s here), which is why cost and time
track each other. Each dot is one CLI, coloured as in
the legend and labelled with its pass rate and average tokens per task; top-left is
best. Hovering a dot in the SVG (CSS-only, no JavaScript) enlarges it and shows its
tokens per pass and time per pass. All five CLIs pass every task in this run, so every dot sits at 100% and the
separation is cost (horizontal) and time — that tie is the finding, not a plotting
error. The bars below break the time axis open:

![Wall time per task by CLI](media/bench-cli-bars.svg)

_Bars: wall seconds per task, grouped by CLI in the same colours as the scatter.
Bars left to right are chat, code, wc, bugfix, feature, refactor; the tick under
each bar is its pass mark. Hover a bar in the SVG for its exact seconds and tokens.
Static version: [`media/bench-cli-bars.png`](media/bench-cli-bars.png)._
Generator: `tools/dev/bench-cli/bars.js` (scatter: `tools/dev/bench-cli/report.js`).

## LAIN only — the comparable row

LAIN (`lain-cli`) on Strata Qwen4-35B-A3B Heretic v3 UD-Q2_K_XL (RX 5500 XT), measured
with the same method as the other CLIs below (runner: `tools/dev/bench-cli/run.js`):

- **Passed: 6/6 tasks** (exact chat, fibonacci code, bash `wc` tool, bugfix, feature, refactor — all verified by real test runs, goalpost files untouched)
- **Time: 68s total, 11s median task; 11s average per task — fastest of the five** (pi 106s total / 18s average; previous LAIN runs: 63s / 10s lean-lane, 162s / 27s original)
- **Tokens: 17,053 average per task — second fewest of the five** (pi 6,303; Codex 33,293; OpenCode 34,173; Claude Code 70,069; previous LAIN runs: 15,384 lean-lane, 19,190 original)
- **Cache hit rate: 97.2%** of prompt tokens served from the server prompt cache (pi 74.0%, Codex 91.0%, OpenCode 88.5%, Claude 83.7%; the re-runs' server cache was already warm from earlier runs)
- **Long context:** multi-turn accumulation past the 32K window completed with no errors, 8/8 codes recalled (compaction summary + project memory files); dictionary injection proved by sentinel test — details under *Longest text* below (previous IQ2_XS run)

## Method

Runner: `tools/dev/bench-cli/run.js` (tasks, fixtures and verifiers are versioned
there; this exact run is `tools/dev/bench-cli/results-q2.json`). One-shot autonomous
runs, fresh fixture copy per run in an isolated directory, 600 s timeout per task —
a timeout is graded as a fail, as in FrontierHarness. One attempt per task (their
protocol uses four; with 6 tasks our pass rates are coarse by design and labelled so).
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

Metrics per run: wall time (measured by the runner), and from the server's own
engine log — prompt tokens (reused + read), completion tokens, cache hit rate.
Tokens/task = prompt + completion summed over the task's requests, failed attempts
included. Aggregates follow FrontierHarness: pass rate = passes ÷ scored tasks;
average cost per task = mean tokens per task; cost per pass = total tokens ÷ passes;
average time per task and time per pass likewise from wall time. Thinking off where
the CLI exposes it (pi `--thinking off`, OpenCode `#none`, Claude
`MAX_THINKING_TOKENS=0`); LAIN and Codex ran their defaults. Report generator:
`tools/dev/bench-cli/report.js` (tables + chart above).

## Results (Strata Qwen4 Heretic UD-Q2_K_XL, RX 5500 XT)

All five CLIs pass all six tasks. The separation is cost and time, not pass rate —
the same shape as the FrontierHarness boards, at local scale and n=6 tasks, 1 attempt each.

### Cost per pass

![Cost per pass ranking](media/bench-cost-pass.svg)

| # | CLI | Tokens per pass |
|---|---|---:|
| 1 | pi | 6,303 |
| 2 | lain | 17,053 |
| 3 | codex | 33,293 |
| 4 | opencode | 34,173 |
| 5 | claude | 70,069 |

### Average cost per task

![Average cost per task ranking](media/bench-cost-task.svg)

| # | CLI | Avg tokens/task | Cache hit |
|---|---|---:|---:|
| 1 | pi | 6,303 | 74.0% |
| 2 | lain | 17,053 | 97.2% |
| 3 | codex | 33,293 | 91.0% |
| 4 | opencode | 34,173 | 88.5% |
| 5 | claude | 70,069 | 83.7% |

### Quality (pass rate)

![Pass rate ranking](media/bench-passrate.svg)

| # | CLI | Pass rate | Passed |
|---|---|---:|---:|
| 1 | pi | 100.0% | 6/6 |
| 2 | lain | 100.0% | 6/6 |
| 3 | codex | 100.0% | 6/6 |
| 4 | opencode | 100.0% | 6/6 |
| 5 | claude | 100.0% | 6/6 |

### Speed

![Pass rate versus average time per task (efficiency)](media/bench-efficiency.svg)

![Time per pass ranking](media/bench-time.svg)

| # | CLI | Time/pass | Avg time/task | Total |
|---|---|---:|---:|---:|
| 1 | lain | 11s | 11s | 68s |
| 2 | pi | 18s | 18s | 106s |
| 3 | codex | 31s | 31s | 185s |
| 4 | opencode | 34s | 34s | 206s |
| 5 | claude | 94s | 94s | 565s |

Per-task detail (seconds · prompt+completion tokens):

- **pi**: chat 13.06s · 2,926 tok · code 16.28s · 4,903 tok · wc 12.02s · 2,913 tok · bugfix 22.68s · 7,494 tok · feature 21.37s · 9,155 tok · refactor 20.46s · 10,429 tok
- **opencode**: chat 58.92s · 8,660 tok · code 25.69s · 25,837 tok · wc 19s · 16,948 tok · bugfix 27.13s · 43,541 tok · feature 32.58s · 44,882 tok · refactor 42.3s · 65,171 tok
- **lain**: chat 2.39s · 4,292 tok · code 9.61s · 13,508 tok · wc 3.95s · 8,700 tok · bugfix 13.27s · 18,613 tok · feature 18.06s · 24,074 tok · refactor 20.81s · 33,132 tok
- **claude**: chat 102.75s · 15,106 tok · code 88.25s · 53,021 tok · wc 73.21s · 36,246 tok · bugfix 98.63s · 111,066 tok · feature 106.7s · 131,412 tok · refactor 95.28s · 73,564 tok
- **codex**: chat 64.23s · 9,370 tok · code 18.23s · 19,304 tok · wc 12.71s · 18,881 tok · bugfix 31.9s · 51,162 tok · feature 29.21s · 40,280 tok · refactor 28.32s · 60,762 tok

Notes:

- **Pass rates tie; cost and time separate.** Same conclusion as TensorLake/
  Databricks/FrontierHarness: the harness decides cost and time; the model (the
  same server for all five) decides tokens/s. pi is cheapest; after the lean-lane
  changes below LAIN is fastest and second-cheapest.
- **Prompt size is the mechanism.** Claude Code re-reads a ~15–17K-token prompt
  every request (131K tokens on the feature task alone; cache hit rate still
  83.7% because the head is stable); pi's lean prompt (~1.4K in the previous
  run) is why it leads on cost. LAIN's server-cache reuse plus its
  elision/compaction keeps its average at 17K despite mid-size prompts.
- **LAIN lean-lane re-run (2026-12-16, `results-q2-lean.json`):** the LAIN row
  above was re-run alone after two changes — dictionary entries are now
  freshness-gated at injection time (a term whose file changed injects as a
  pointer, not aged purpose text), and the retrieval tail on local routes is
  capped at 3,000 chars instead of 12,000. Both cuts protect token budget on
  small local windows without touching verification. Honest caveats: the bench
  fixtures are bare temp dirs (no dictionary/memory), so the retrieval cap
  itself barely fires here — the refactor task's halving (49K → 23K prompt
  tokens) is mostly the model taking a straighter path this run (408 vs 844
  completion tokens), and the chat baseline (30.4s) included first-request
  model load while the re-run hit an already-warm server. The other four rows
  are unchanged from the original run; per-task prompt tokens remain the
  robust comparison (LAIN 18,893 → 15,139 average).
- **Since that re-run (same lean-lane pass):** compaction now summarises in the
  background and applies at the next turn boundary (`src/compactor.js`) — a turn
  never waits on a summary, and on a single-request local server the summarise
  call never preempts coding work; forced/critical compaction stays synchronous.
  The status row names the prefill while a long local prompt is being read
  (`Reading prompt · ~12k tok`, `src/ui/liverow.js`). And `lain calibrate`
  (`src/local/calibrate.js`) runs the RustingStrata engine's own one-time
  tuner for the loaded model; `lain --doctor` reports whether the model is
  calibrated on this machine. Summarise-compaction now also syncs the evidence
  ledger (dropped originals preserved, claims retracted, re-reads narrowed),
  and the project index proves reuse by content fingerprint instead of
  size+mtime — a confirmation re-run of the LAIN row on that code
  (`results-q2-r3.json`, the numbers in the tables above) reads 17,053 tok/task
  and 11.3s/task: the refactor task took a longer path this run (574 vs 408
  completion tokens), which is run-to-run model variance, not a prompt change.
  `tools/dev/bench-cli/gate.js` guards the recorded budgets per release
  (pass every task; tokens/task within tolerance of the published numbers).
- **Verifier correction (this run):** the `code` task initially reported 4/5
  FAIL — a verifier bug, not model failures. Four CLIs exported the function
  directly (`module.exports = fibonacci`); the checker only accepted the named
  shape (`{ fibonacci }`, pi's choice). All four files implement fibonacci
  correctly and print 55; the verifier now accepts both shapes and the fixtures
  were re-scored from disk (seconds/tokens unchanged).
- **Codex** needs `wire_api = "responses"` (PolyStrata serves `/v1/responses`)
  and a `CODEX_HOME` outside `/tmp`; the runner writes both.
- **OpenCode** runs with the `#none` reasoning variant (no thinking tokens).
- Ordering caveat: CLIs ran sequentially (pi → OpenCode → LAIN → Claude → Codex)
  against a warming expert cache. Treat totals as a measured sequence, not a
  normalized ranking; token counts and cache hit rates are the robust part.

## Observatory probes (AIMultiple-style, adapted to 32K)

From the previous IQ2_XS run (December 2026), not re-run for the Q2 tables above.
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

## Longest text on Strata Qwen (32K window) — what actually happens

Stress runs through the real `lain-cli` on the same server (32,768-token window):

| Case | Input | Outcome |
|---|---|---|
| Single `-p` argument | 150 KB of chars in one argv string | **Refused by the OS before LAIN starts:** `OSError: [Errno 7] Argument list too long` (~128 KB per-arg exec limit). Giant texts must arrive over turns or files, not one argument. |
| Single huge prompt | ~100 KB chars (~19K tokens) + question | OK in 130.9s, 3/3 codes recalled; no compaction (below the 80% point) |
| Over-window single prompt (API) | ~59K tokens vs the 32,768 window | **HTTP 400 from the server** — full-in-window simply ceases to exist past the limit (see the retrieve proof: same corpus, 20/20 by retrieval) |
| Multi-turn accumulation | 4 documents × ~48 KB chars (~9K tokens each), one resumed session | No errors or refusals; turns took 86.6s → 186.8s as context grew. The transcript then opens with a `<summary …>` retaining documents 1–3's six codes, document 4 stayed verbatim, and the recall turn read the model's own per-document memory files (`multi-part-*-codes.md`) via tool — **8/8 codes in 121.7s** |
| Dictionary sentinel | a marker phrase that exists *only* in a dictionary entry, in no file | Treated project: answer reproduced the marker + location (42.5s, via automatic injection). Control without the dictionary: marker absent, answered from code alone (24.3s) |

Two honest notes: `-p` plain output does not render the transient `Compacted ·` notice,
so compaction above is verified from the session transcript, not stdout. And the
multi-turn recall used *both* survivors — the compaction summary in context and the
memory files the model wrote during the document turns — which is the pointer stack
working as designed, not a single mechanism carrying the whole load.

## Context mechanisms — one group, checked for clashes

LAIN already had several pointer systems before the retrieval group existed. They were
never injected into the same request, so they could not clash — and now that two of
them are (`src/contextretrieve.js`, called from `contextfit`), the boundaries are
explicit and tested:

| Mechanism | Pointer shape | Reaches a request when |
|---|---|---|
| Dictionary (`src/dictionary.js`) | term → location/purpose/invariant, freshness-proved | retrieval group on word match (cap 4); concept tool on demand |
| Addressable evidence (`src/evidencerefs.js`) | key/id → content ≤12K, deps + words, generation-stamped | retrieval group on word/key match (cap 3, stale excluded); tool-result reuse within a turn |
| Project memory (`src/memory.js`) | open concerns by kind | first 5 ride the system digest; retrieval group beyond that (cap 3) |
| Compactor (`src/compactor.js`) | summary prepended to first kept exchange; last 2 exchanges verbatim | auto at 80% of window (ECO 92% — cache-keeper: late compaction keeps the prefix cache hot, effort ±10%) |
| Context fit + provenance (`src/contextfit.js`, `src/contextprovenance.js`) | bulk elided to shape; generated context framed `<lain-context>` | every request |
| Focus packet (`src/focuspacket.js`) | edit neighbourhood, ≤12 files / ≤36 lines | edit-time flows |
| Surface handoff (`src/surfacehandoff.js`) | session lease; same session file reloaded | surface switch (CLI/Harness/Telegram) |

Boundaries that keep them from fighting each other:

- **Dedupe against recent history, summary included.** Retrieval skips a term or
  content already present in the last messages — a compaction summary that retained
  a fact verbatim wins over re-injecting it.
- **Stale never injected.** Evidence entries whose dependencies moved are excluded;
  dictionary hits carry their `location` pointer so the model re-reads the exact slice
  instead of trusting an aged purpose line.
- **Framing.** Retrieval rides the live tail, which `buildWire` wraps in
  `<lain-context>` — injected pointers are structurally never the user's voice.
- **Cache safety.** Injection happens after history (system + tools + history are the
  cached prefix and never move); `cachebudget` can still reduce the live tail.
- **Order.** Compaction runs before fit in the turn loop, so retrieval dedupes
  against the summary instead of duplicating it. Focus packet (edit locality) and
  retrieval (question relevance) are different jobs with separate caps.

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
# 1. PolyStrata serving Qwen4-35B-A3B Heretic UD-Q2_K_XL on 127.0.0.1:8080
#    (config like PolyStrata's strata-qwen4-ud-iq2_xs.json pointed at the Q2 file,
#     tokenizer from the qwen4-ud-iq2_xs pack, engine log enabled):
/home/rein/PolyStrata/terminal/.venv/bin/python \
  /home/rein/PolyStrata/terminal/serve/server.py --engine strata \
  --config strata-qwen4-heretic-q2.json --port 8080

# 2. The versioned runner (tasks, fixtures, verifiers, per-CLI wiring):
node tools/dev/bench-cli/run.js            # all five CLIs, six tasks, sequential
node tools/dev/bench-cli/run.js --smoke pi # one CLI, chat task only

# 3. FrontierHarness-style report + chart from the recorded results:
node tools/dev/bench-cli/report.js tools/dev/bench-cli/results-q2.json \
  --svg docs/media/bench-cli.svg
```
