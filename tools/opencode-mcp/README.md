# LAIN × OpenCode MCP — free OpenCode models inside LAIN, no API key

A small stdio MCP server (`server.js`, protocol 2025-03-26) that exposes the
**free models of the `opencode` binary you are already signed into** as tools
LAIN can call. No API key is read or needed: the entitlement is your OpenCode
sign-in, and the `*-free` models (plus `big-pickle`) are free inside OpenCode.
Quota limits surface as honest tool errors, verbatim.

## Tools

| Tool | What it does |
|---|---|
| `opencode_models` | Lists the free models `opencode models` offers (read-only). |
| `opencode_ask` | One prompt through a read-only **plan** agent in a scratch folder. Cannot edit. |
| `opencode_code` | One prompt through the **build** agent in a folder you choose, under **batch discipline**: the prompt is prefixed with the supervisor-held-plan rule (read only what the change needs → write ALL of it → stop, do not test), and **this server smoke-runs the whole suite itself** afterwards (`npm test` from `package.json`, or `smokeCommand`). Smoke pass/fail is appended to the result; failure returns as an error for small-step fixing. Edits files (`--auto` inside OpenCode) — destructive; LAIN asks before running unless this server is TRUSTED. |

Each run is `opencode run -m <model> --format json --archived …`, answers parsed
from the JSON event stream. A call is capped at 110 s (LAIN's MCP client allows
120 s) and output at 60k chars. Default model: `opencode-go/muse-ember-1.1-free`
(override with the `model` argument or `OPENCODE_FREE_MODEL` env).
Set `OPENCODE_BIN` if `opencode` is not on PATH for the spawned server.

**Which free family?** Measured on a Go-active workspace (2026-12-16): the Zen
free models (`opencode/*-free`, `big-pickle`) refuse with
`FreeLimitGoActiveError` ("switch to an OpenCode Go model"), while the Go free
models (`opencode-go/muse-ember-1.1-free`, `opencode-go/subq-savant-1.4-free`)
answer on their own allowance — even with the paid Go monthly allowance
exhausted. Hence the Go-free default. On a workspace without Go, set
`OPENCODE_FREE_MODEL=opencode/big-pickle` (or pass `model` per call).

## Register it in LAIN

In LAIN: `/mcp` (integrations) → add a stdio server with command:

```
node <lain-checkout>/tools/opencode-mcp/server.js
```

Trust `ASK` (default) means LAIN asks before `opencode_code` runs and lets
`opencode_ask`/`opencode_models` through (they are marked read-only).
`READ_ONLY` trust blocks `opencode_code` entirely. Either way the tools appear
in the model picker/search as `mcp__<server-id>__opencode_ask` etc.

Config-file equivalent (`~/.lain/config.json`):

```json
{
  "integrations": {
    "mcp": {
      "opencode-free": {
        "name": "OpenCode free models",
        "transport": "stdio",
        "enabled": true,
        "command": ["node", "/path/to/lain/tools/opencode-mcp/server.js"],
        "trust": "ASK"
      }
    }
  }
}
```

## Notes

- This does not replace LAIN's native OpenCode runtime driver
  (`src/drivers/opencoderun.js`) — that one makes OpenCode models full
  conversational models in the picker. This MCP server is for using a free
  OpenCode model as a *tool* from whatever model LAIN is already running
  (e.g. your local Qwen): "ask big-pickle to review this" without switching models.
- The Zen HTTP API (`https://opencode.ai/zen/go/v1`) always requires a key;
  this bridge deliberately never touches it.
