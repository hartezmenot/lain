# LAIN

![LAIN](distribution/brand/lain.svg)

LAIN is an AI helper for making software.
It works in a window (IDE) and in a terminal (CLI).
It remembers your work. It checks its own work.
You can close it and come back later. Your work is still there.

> LAIN is new software (alpha). It works, but it still changes.

## Pictures

The lists are empty in these pictures. No account is connected.

![Home: search, recent projects, recent chats, tips](docs/media/ide-home.png)
*Home. Start here. Search projects, files and models.*

![IDE: file list on the left, code in the middle, agent on the right, terminal at the bottom](docs/media/ide-editor.png)
*IDE. Files on the left. Code in the middle. Agent on the right. Terminal at the bottom. (Drawing of the layout.)*

![Chat: talk to the AI, or let the Coding Agent work in a project](docs/media/ide-chat.png)
*Chat. Talk and plan. The Coding Agent writes code in a project folder.*

![Model: accounts, models, API keys, local models, defaults](docs/media/ide-model.png)
*Model. Connect accounts and models. One list for every app.*

![Usage: how many tokens each model used](docs/media/ide-usage.png)
*Usage. See how many tokens you used.*

![MCP and Skills: add tools for other apps](docs/media/ide-mcp.png)
*MCP & Skills. Add tools and skills.*

![Settings: colors, keys, agent rules, accounts](docs/media/ide-settings.png)
*Settings. Colors, text size, keys and agent rules.*

## Benchmark

We measured five coding tools with the **same model on the same computer**:
LAIN, OpenCode, Claude Code, pi — and Codex. Same tasks. Same checks.
A task passes only if a real test passes. We count time and tokens too.
This is the same idea as the [AIMultiple A-CODE-CLI benchmark](https://aimultiple.com/agentic-cli)
and the [TensorLake harness benchmark](https://tensorlake.ai/blog/best-ai-coding-agents-2026):
same model, same tasks, only the tool changes.

![Chart: time for each task, for each tool](docs/media/bench-cli.png)

[Same chart as SVG (vector)](docs/media/bench-cli.svg) ·
[Full test details](docs/BENCHMARKS-CLI.md)

- Fastest here: Codex (149s total). LAIN used the fewest tokens (13K per task).
- All tools write code at about the same speed (50–60 tokens/sec). The model is the same.
- The big difference is the *start*: each tool sends its own instructions
  with every message. Small instructions = fast start. Big instructions = slow start.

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
In `lain-cli` (and with `/model`, `/api`, `/account`) these are managed
in the terminal. The IDE never opens from the CLI — on Windows or Linux.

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
