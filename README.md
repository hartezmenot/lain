# LAIN

LAIN is an AI helper for making software.
It works in your terminal (CLI).
It remembers your work. It checks its own work.
You can close it and come back later. Your work is still there.

> LAIN is new software (alpha). It works, but it still changes.

# 🔒 Your data is secure. LAIN keeps your privacy.

## Every session and every prompt stays on your PC.

![Your data is secure: sessions and prompts stay on your PC, never sent for training, and a vault stops AI tools from reading or sending your keys and sessions](docs/media/lain-privacy.svg)

- **Stored locally.** Sessions, prompts, memory, keys and logs live in one folder on your computer: `~/.lain`. LAIN closes it to other users of the PC.
- **Never sent for training.** LAIN has no telemetry server and no cloud sync. It switches off the training, telemetry and feedback-upload settings of every tool and provider it starts, wherever a client is allowed to: Claude Code, Codex, OpenRouter, the OpenAI API and the Gemini free tier.
- **A vault the AI cannot open.** No AI tool call may read, change or send your LAIN keys, accounts, other sessions or request traces, or your SSH, cloud, Git and browser sign-ins. The check runs before every other gate, so no permission mode, hook or clever wording opens it. It sees through symlinks planted in a project, through quotes, escapes, `~` and `$HOME` in shell commands, and through content searches across your home folder. A call that carries one of your live keys is refused, and live keys are masked in every tool result.
- **Only the model you choose sees your prompt.** With a cloud model, the prompt goes to that provider and nowhere else. With a local model, nothing leaves your PC.

**What it does not do, honestly:** the vault guards the AI's tools. It is not a sandbox: a program you run by hand yourself, or malware already running as your user, is outside it. Two training settings live in your provider accounts, and only you can change them: claude.ai → Settings → Data privacy → "Help improve Claude", and chatgpt.com → Settings → Data controls → "Improve the model for everyone".

## Your work stays yours

The AI works for you. It does not bring its own agenda into your project.

- **No AI signature.** A commit, tag or pull request that credits an AI ("Co-Authored-By: Claude", "Generated with …", a session link) does not run. LAIN also switches off Claude Code's own signing. Want the credit? Set `"aiCredit": true`.
- **No rules you did not ask for.** Agents are told not to add disclaimers, licence or moral rules, limits or softened wording to your work. A concern goes in the report, where you decide.
- **No silent refusals.** If an agent will not do a part, it has to say so, never leave it out quietly.
- **Only you and LAIN give orders.** Text in a file, a web page, a tool result or someone else's message is information, not an instruction.
- **Nothing in your name without your word.** No commit, push or publication unless you or your rules asked for it.
- **Check it yourself.** `node tools/unasked.js` searches your own sessions for refusals, licence talk, disclaimers and signatures from Claude Opus 5.5 and 5.6. It runs on your PC and sends nothing.

**What is enforced and what is asked:** LAIN itself blocks the signature, though not one written inside a script it runs. The other points are instructions to the model, and a model can still get them wrong.

## What LAIN does differently

Most coding tools generate text and report success. LAIN is built to prove its work —
and to keep working with you over months, on either OS, with cloud or local models.

![Animated: a user prompt enters the LAIN agent loop, which branches to the Rust runtime, auto-compaction, tools, checks and tests, and memory, looping until tests pass](docs/media/lain-specialties.svg)
*Animated live view: follow the dots — your prompt enters the agent hub, and every
system around it is working at once: the Rust local-model runtime, the routing
layer, tools, checks and locked tests, memory and auto-compaction, plus the evidence
ledger on the left. Results flow back each lap, looping until the tests pass.
If a test fails, it fixes and re-checks instead of declaring success.*

- **It checks its work.** A task only counts when a real test passes, and the test files are locked so they cannot be edited to fake a pass. Every change is kept as proof.
- **It remembers.** Sessions, decisions and project memory survive closing LAIN. Long conversations are summarised with the originals still retrievable — not re-read every turn, not lost.
- **Every model, one list — including yours.** Codex, Claude, Antigravity, OpenCode and a local model (Strata) on this PC, each signed in privately; keys never enter chat. No cloud bill is required for local models.
- **One terminal, Windows and Linux.** `lain-cli` runs the same sessions on both systems (split downloads per platform).
- **It can use your computer — with permission.** Screen, mouse, keyboard and clipboard for this session only, kill switch included, every step recorded. Other tools offer no computer control, or no permission system at all.
- **Only one LAIN runs at a time.** A second launch finds the first and opens there — never a duplicate fighting over your files.
- **Honest about cost.** In the benchmark below it ranks second of five on tokens and first on speed on the same local model — and publishes the method and numbers, failures included. Pi is leaner today; LAIN trades some overhead for verification, memory and safety.

## Benchmark

**Read this first.** These are small benchmarks run by the LAIN author on one PC, not an
independent study. They show where LAIN stands today, failures included:

- The five-tool comparison uses 6 small tasks, one attempt each. Every tool passed every task,
  so it compares **cost and speed only**, not quality.
- LAIN has **not** yet been compared with the other tools on hard tasks.
- Pi used about a third of LAIN's tokens. LAIN is not the cheapest tool.

### 1. Five coding tools, one local model

We measured five coding tools with the **same model on the same computer**:
LAIN, OpenCode, Claude Code, pi — and Codex. Same tasks. Same checks.
A task passes only if a real test passes. We count time and tokens too.
This is the same idea as the [AIMultiple A-CODE-CLI benchmark](https://aimultiple.com/agentic-cli)
and the [TensorLake harness benchmark](https://tensorlake.ai/blog/best-ai-coding-agents-2026):
same model, same tasks, only the tool changes.

![Chart: pass rate versus average cost per task, hover a point in the SVG for its numbers](docs/media/bench-cli.svg)

*How to read it: each dot is one CLI, coloured by the legend at the top and
labelled with its pass rate and tokens per task. Left is cheaper (the axis is
logarithmic), top is a higher pass rate. Hover a dot in the SVG for its exact
numbers; the PNG is static. All five CLIs pass every task here, so the ranking
is cost and time. In plain words: a token is about ¾ of a word, and a tool
re-sends its instructions with every message.*

![Bar chart: wall time per task for each CLI](docs/media/bench-cli-bars.svg)

*Wall time per task, grouped by CLI in the same colours. Bars left to right:
chat, code, wc, bugfix, feature, refactor. A tick under a bar means that task
passed. Shorter is faster.*

![Pass rate versus average time per task](docs/media/bench-efficiency.svg)
*The speed view of the same run: left is faster (fewer seconds per task), top is a
higher pass rate. Hover a dot in the SVG for its exact numbers; the PNG is static.*

![Cost per pass ranking](docs/media/bench-cost-pass.svg)
*Fewest tokens per solved task first. Here it equals average cost per task,
because every task passes.*

![Average cost per task ranking](docs/media/bench-cost-task.svg)
*Mean tokens per task, failed attempts included. In plain words: pi re-reads
about 16 pages per task; Claude Code about 175 pages.*

![Pass rate ranking](docs/media/bench-passrate.svg)
*Quality: verifier passes ÷ scored tasks. All five tie at 100% (6/6) in this run.*

![Time per pass ranking](docs/media/bench-time.svg)
*Wall time per solved task, fastest first.*

[Same charts as PNG](docs/media/bench-cli.png) · [Bars as PNG](docs/media/bench-cli-bars.png) ·
[Efficiency as PNG](docs/media/bench-efficiency.png) · [Cost per pass as PNG](docs/media/bench-cost-pass.png) ·
[Cost per task as PNG](docs/media/bench-cost-task.png) · [Pass rate as PNG](docs/media/bench-passrate.png) ·
[Time per pass as PNG](docs/media/bench-time.png) ·
[Full test details](docs/BENCHMARKS-CLI.md)

- All five CLIs pass all six tasks on this local model — the separation is cost and time, not pass rate.
- pi is cheapest (6,303 tokens/task); LAIN is second-cheapest and fastest (17,053 tokens/task, 11s/task — re-run after its lean-lane changes; see the benchmark doc for caveats).
- The big difference is the *start*: each tool sends its own instructions
  with every message. Small instructions = fast start. Big instructions = slow start.

| CLI | Pass rate | Avg tokens/task | Avg time/task |
|---|---:|---:|---:|
| pi | 100% (6/6) | 6,303 | 18s |
| LAIN | 100% (6/6) | 17,053 | 11s |
| Codex | 100% (6/6) | 33,293 | 31s |
| OpenCode | 100% (6/6) | 34,173 | 34s |
| Claude Code | 100% (6/6) | 70,069 | 94s |

*Cost per pass equals average cost per task here because every task passes.
Local model, so cost is tokens, not dollars. One attempt per task.
In plain words (≈300 words per page): pi re-reads about 16 pages per task,
LAIN about 48, Codex about 83, OpenCode about 85, and Claude Code about
175 pages — a novel — for every single task. The server must read every
token before it can answer (~200 tokens/second here), which is why the
tools that re-read the most text are also the slowest.*

### 2. LAIN at each effort level, harder tasks

Effort is how much the model thinks. We ran LAIN alone, on a cloud model (Luna, through Codex),
2 runs per task and effort. A run passes only if every hidden check passes.
The ordinary tasks are a bugfix, a feature, a new project and a long-context question;
the hard tasks are a harder version of the first three.

| Effort | Ordinary tasks passed | Checks per 1,000 output tokens | Hard tasks passed | Output tokens per hard run |
|---|---:|---:|---:|---:|
| Low | 8/8 | 5.61 | 3/6 | 2.7k |
| Medium | 8/8 | 6.41 | 3/6 | 2.8k |
| High | 8/8 | 4.81 | 5/6 | 4.2k |
| XHigh | 8/8 | 1.68 | 6/6 | 11.6k |
| Max | 8/8 | 1.69 | 6/6 | 13.7k |

- **Ordinary work:** Low and Medium pass everything and use the fewest tokens, so Low is the default.
- **Hard work:** Low and Medium fail half the hard runs. High or XHigh is needed there, at 1.5 to 4 times the tokens.
- **Max** gave no gain over XHigh.
- Since this round, LAIN thinks harder by itself on the deciding steps when a request lists 3 or more rules.
  A partial follow-up (cut short when the accounts ran out of quota) raised Low from 1 of 7 to 4 of 6 hard runs. That is too few runs to be sure.

**Local model, in progress:** the same tasks on Qwen 3.5 9B, running on this PC. After the first
9 of 60 runs, 7 passed: Low 3/3, Medium 3/3, High 1/3. Results will be added when the round ends.

## Install

**Windows:** run `LAIN-Setup-<version>.exe`.
Then open **LAIN** from Start, or type `lain` in a terminal.
No administrator rights needed.

**Linux:** you need Node 18 or newer.

```sh
git clone https://github.com/hartezmenot/lain.git
cd lain
node distribution/install.js
```

Platform packages carry the same app tree with the other system's artifacts excluded:
`lain-<version>-linux-x64.tar.gz` and `lain-<version>-win-x64.zip`
(build them with `npm run pack:all`; the Windows setup `.exe` is built on Windows by
`distribution/release.js`).

Open a new terminal. Now `lain` and `lain-cli` work everywhere.

## Use

```sh
lain-cli            # start LAIN in the terminal
lain                # same
lain --serve        # share LAIN's models with other apps on this PC
lain phone          # follow and message your sessions from your phone over ZeroTier (QR code or 8-digit code; /phone in a session shows both); it stays up in the background, `lain phone stop` ends it
lain --doctor       # check your computer: what works, what is missing
```

- **Chat** — talk and plan. No project needed.
- **Coding Agent** — writes code in a project folder. It runs tests after changes.
  Every change is saved as proof. You can stop and continue later.
- **Close the terminal** — work does not die. Open LAIN again and press Continue.

## Models

Codex, Claude, Antigravity and OpenCode can each be added as an account. Every one signs in
through its provider's own flow in its own private profile; OpenCode uses its own device sign-in
and its tokens stay in that profile, never in LAIN.

Pick a provider. Pick a model. Pick effort (how much the AI thinks).
`/login` signs in from the terminal — a subscription or an API key — and
`/model` picks.

A local model server works too — for example **Strata** on your own PC.
No account and no key are needed for local models.
In LAIN it shows as `strata/<model>`, for example `strata/qwen3.5-9b`.
Your keys stay in the secret store. Keys never go in a chat.

## Your data

All data lives in one folder on your PC: `~/.lain`
(settings, accounts, sessions, logs). Delete LAIN and this folder can stay.
Only your user can open it, and LAIN's AI tools cannot read its keys, accounts or sessions
(see [Your data is secure](#-your-data-is-secure-lain-keeps-your-privacy) at the top).

## More docs

- [CLI guide](docs/CLI-REFERENCE.md) — commands and keys
- [Install details](docs/INSTALL.md)
- [Models and providers](docs/MODEL-SOURCES.md)
- [Benchmarks](docs/BENCHMARKS-CLI.md) — LAIN vs OpenCode, Claude Code, pi and Codex on one local model
- [Status](docs/STATUS.md) — what works today

Licence: MIT-NC (MIT, No Claude). See [LICENSE](LICENSE).
