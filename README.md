# LAIN

![LAIN](distribution/brand/lain.svg)

LAIN is an AI helper for making software.
It works in a window (IDE) and in a terminal (CLI).
It remembers your work. It checks its own work.
You can close it and come back later. Your work is still there.

> LAIN is new software (alpha). It works, but it still changes.

## Pictures

![LAIN IDE collage: Home, IDE, Chat, and Model screens](docs/media/ide-collage.png)
*The IDE in one view. Top row: Home, IDE. Bottom row: Chat, Model.
Home searches projects, files and models. The IDE keeps files on the left, code in the middle,
the agent on the right and a terminal at the bottom. Chat talks and plans; the Coding Agent
writes code in a project folder. The lists are empty in these pictures. No account is connected.*

## Why LAIN is better than the others

Most coding tools generate text and report success. LAIN is built to prove its work —
and to keep working with you over months, on either OS, with cloud or local models.

![Animated: a user prompt enters the LAIN agent loop, which branches to the Rust runtime, auto-compaction, tools, AST fingerprints, tests, and memory, looping until tests pass](docs/media/lain-specialties.svg)
*Animated live view: follow the dots — your prompt enters the agent hub, and every
system around it is working at once: the Rust local-model runtime, the routing
layer, tools, AST fingerprints, tests, memory and auto-compaction, plus the evidence
ledger on the left. Results flow back each lap, looping until the tests pass.
If a test fails, it fixes and re-checks instead of declaring success.*

- **It checks its work.** A task only counts when a real test passes, and the test files are locked so they cannot be edited to fake a pass. Every change is kept as proof.
- **It remembers.** Sessions, decisions and project memory survive closing LAIN. Long conversations are summarised with the originals still retrievable — not re-read every turn, not lost.
- **Every model, one list — including yours.** Codex, Claude, Antigravity, OpenCode and a local model (Strata) on this PC, each signed in privately; keys never enter chat. No cloud bill is required for local models.
- **An IDE and a terminal, one brain.** A native window on Windows and on Linux (split downloads per platform) plus `lain-cli`, sharing the same sessions.
- **It can use your computer — with permission.** Screen, mouse, keyboard and clipboard for this session only, kill switch included, every step recorded. Other tools offer no computer control, or no permission system at all.
- **Only one LAIN runs at a time.** A second launch finds the first and opens there — never a duplicate fighting over your files.
- **Honest about cost.** In the benchmark below it ranks second of five on cost and speed on the same local model — and publishes the method and numbers instead of marketing claims. Pi is leaner today; LAIN trades a little overhead for verification, memory and safety.

## Benchmark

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
lain-cli            # terminal only — never opens the IDE
lain                # terminal (can open the IDE)
lain-ide            # the IDE directly (same as `lain --desktop`)
lain --desktop      # the IDE (native window on Windows; native GTK/WebKit window on Linux)
lain --serve        # share LAIN's models with other apps on this PC
lain --doctor       # check your computer: what works, what is missing
```

- **Chat** — talk and plan. No project needed.
- **Coding Agent** — writes code in a project folder. It runs tests after changes.
  Every change is saved as proof. You can stop and continue later.
- **Close the terminal** — work does not die. Open LAIN again and press Continue.
- **Linux IDE** — `lain --desktop` serves the same Harness/IDE page on loopback and shows it in a
  native GTK/WebKit application window (no address bar, no tabs). If WebKitGTK is not installed it
  uses a Chromium `--app` window, then the default browser.

## Models

Codex, Claude, Antigravity and OpenCode can each be added as an account. Every one signs in
through its provider's own flow in its own private profile; OpenCode uses its own device sign-in
and its tokens stay in that profile, never in LAIN.

Pick a provider. Pick a model. Pick effort (how much the AI thinks).
`/login` signs in from the terminal — a subscription or an API key — and
`/model` picks. The IDE never opens from the terminal, on Windows or Linux.

A local model server works too — for example **Strata** on your own PC.
No account and no key are needed for local models.
In LAIN it shows as `strata/qwen4-35b-a3b-ud-iq2_xs`.
Your keys stay in the secret store. Keys never go in a chat.

## Your data

All data lives in one folder: `~/.lain`
(settings, accounts, sessions, logs). Delete LAIN and this folder can stay.

## More docs

- [CLI guide](docs/CLI-REFERENCE.md) — commands and keys
- [Install details](docs/INSTALL.md)
- [Models and providers](docs/MODEL-SOURCES.md)
- [Benchmarks](docs/BENCHMARKS-CLI.md) — LAIN vs OpenCode, Claude Code, pi and Codex on one local model
- [Status](docs/STATUS.md) — what works today

Licence: MIT. See [LICENSE](LICENSE).
