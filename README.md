# slim-qoder

[简体中文](README.zh-CN.md) · [MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

**1.2.0-slim.1** is an independent, single-file coding assistant for Windows x64, Linux x64/arm64 and macOS x64/arm64. It uses the Go standard library and connects directly to the inference endpoint you select. No Qoder installation, account, Node, Bun, Python or external search program is required.

## First run

Download the binary for your platform and verify its SHA-256 against `SHA256SUMS.txt`. On Unix, make it executable. These examples assume the file is named `slim-qoder` and on your PATH.

```sh
slim-qoder --version
slim-qoder doctor
slim-qoder auth login --global --provider openai --base-url https://openrouter.ai/api/v1 --model deepseek/deepseek-v4.1-flash
slim-qoder auth status
slim-qoder -p 'Explain the entry point in @main.go'
slim-qoder --plan
slim-qoder --continue
slim-qoder sessions list
slim-qoder fork
slim-qoder auth logout --global
```

Login prompts for a key with terminal echo disabled. Without `--global`, login and logout target `.slim-qoder/auth.json` in this workspace. Global credentials, trusted settings and workspace-indexed sessions live in `~/.slim-qoder` or `QODER_HOME`. Keep project credentials out of version control. Credential files use a protected current-user DACL on Windows or mode `0600` inside `0700` on Unix. Storage is plaintext. Session history can include project text, tools and file snapshots.

| `--provider` | Endpoint | Key variable |
| --- | --- | --- |
| `openai` | `/v1/chat/completions` | `OPENAI_API_KEY` |
| `anthropic` | `/v1/messages` | `ANTHROPIC_API_KEY` |
| `responses` | `/v1/responses` | `OPENAI_API_KEY` |

`QODER_API_KEY` works across protocols. For an environment-only setup, set `QODER_PROVIDER`, `QODER_BASE_URL`, `QODER_MODEL` and `QODER_API_KEY` together. Explicit CLI options take precedence. When using an environment key, provide its gateway explicitly. A saved project URL is never paired automatically with that key. Chat supports compatible DeepSeek, OpenRouter, DashScope and vLLM gateways. A full endpoint or a base ending in `/v1` is accepted.

## Operating modes

- `-p` or `--print` accepts text or reads stdin. `--output-format` accepts `text`, `json` or `stream-json`. Stream JSON emits deltas, completed assistant messages, tool events and a final result, one object per line. Noninteractive calls requiring approval fail closed.
- Start the terminal UI without `-p`. Use ↑/↓, Tab, bracketed paste and quoted paths such as `@"spaces 中文.txt"`. PNG, JPEG, GIF and WebP attachments up to 5 MiB are sent to the selected model. Saved messages substitute a placeholder.
- `/help` and unknown slash commands are local. `/model` and `/plan on` persist across `-c`, `--continue` and `--resume ID`. `/rewind` reverts the latest built-in file operation after a conflict check. A fork gets a new ID and independent history.
- `--acp` accepts newline-delimited JSON-RPC. Use `initialize`, then `session/new`, `session/list`, `session/load`, `session/resume`, `session/fork`, `session/prompt` or `session/cancel`. The process uses its launch workspace (`--cwd`), handles one active prompt and emits `session/update`.
- Use `--max-tokens` or `QODER_MAX_TOKENS` to change 32,768. The HTTP deadline is 600 seconds. HTTP 400 stops immediately. A cut-off completion gets at most two continuations. An interrupted stream carrying text, tool names or arguments is never replayed. Five consecutive identical calls stop the loop.

## Permissions and extensions

`--permission-mode` selects the default behavior. Explicit rules run in deny → ask → allow order. Shell rules match prefixes on each segment split by pipes, ampersands, semicolons and newlines. Every segment must be allowed for a compound allow rule. The prompt accepts `y` once, `s` for the exact call in this session, `e` to edit JSON and re-evaluate, or `n` to deny.

| Mode | Unmatched actions |
| --- | --- |
| `default` | Allow inspection and local bookkeeping. Ask for writes and external actions. |
| `accept_edits` | Also allow built-in file changes. |
| `dont_ask` | Deny actions that would require a prompt. |
| `bypass_permissions` or `--yolo` | Allow remaining actions. Explicit rules and plan restrictions still apply. |
| `auto` | Allow built-in edits and a small set of simple inspection commands. Ask for the rest. |

Use `$QODER_HOME/settings.json` or pass a trusted file with `--settings PATH`. `--mcp-config PATH` takes the same JSON shape. A minimal example follows.

```json
{
  "permissions": {
    "deny": ["Bash(git push:*)"],
    "ask": ["Write(**/*.go)"],
    "allow": ["Bash(git status:*)"]
  },
  "mcpServers": {
    "local": {"command": "my-server", "args": ["--stdio"]},
    "remote": {"url": "https://example.org/mcp"}
  },
  "hooks": {"PreToolUse": [], "PostToolUse": [], "Stop": [], "StopFailure": []}
}
```

Hook arrays accept shell command strings or objects such as `{"matcher":"Edit|Write","command":"my-check"}`. Hooks receive JSON on stdin and have 30 seconds to exit. A nonzero pre-hook exit prevents execution. MCP supports stdio and HTTP JSON/SSE with session IDs and a single reconnect for interrupted queries. A lost tool-call response does not trigger a duplicate action.

**Trust boundary.** Built-in file operations check paths and links under the workspace. Approved shell commands, external tools, Git and hooks execute with your OS privileges. Prefix matching helps with approvals. It cannot isolate arbitrary processes. Child environments strip credential-shaped variables and output redacts registered keys. WebFetch validates public IPs, DNS and redirects unless `--allow-private-web` or `QODER_ALLOW_PRIVATE_WEB=1` is set. There are no telemetry exporters, attribution uploads, update checks, remote feature gates or local content-moderation prompts. Your chosen provider and any configured external commands or servers can receive data.

## Context and tools

The stable system segment and ordered 37-tool catalog stay fixed. Runtime state and project instructions enter user turns. Anthropic requests mark the stable system, last tool and moving user tail with ephemeral cache controls. Actual cache hits depend on the provider. At `W - max(13000, floor(W * 0.05))`, the local compactor keeps the current turn and summarizes earlier turns with excerpts. It preserves tool pairs and pauses after three failures or three rapid refills. `--context-window` sets W (180,000 by default). Use `/compact` or `/clear` for manual recovery.

- Project instructions load `AGENTS.md`, `AGENTS.local.md` and `AGENTS.override.md` from root to referenced directories, sharing 32 KiB. Files under `.qoder/rules/*.md` or `*.mdc` share 24 KiB. Supported front matter includes `type: always_on`, `alwaysApply: true`, `type: glob` with `paths: ["src/**/*.go"]`, and `type: manual` selected by `@rule:filename` without extension. Skills load from `.qoder/skills/NAME/SKILL.md`.
- **Files and network** · Read, Edit, Write, Delete, Grep, Glob, WebFetch. Edit requires one match or `replace_all` and handles CRLF. Delete requires a Git root or linked worktree. Snapshots are limited to 4 MiB per file. Shell and external changes have no automatic rewind.
- **Execution** · Bash, PowerShell, BashOutput, BashInput, TaskStop. Native shell preference is pwsh → Windows PowerShell → cmd, or Bash without startup files → sh. Shell timeouts use milliseconds (120,000 default, 600,000 maximum). After 10 seconds, a running command normally returns a pollable session. Process lifetime is scoped to the CLI, using a Windows Job Object or Unix process group.
- **Planning and work** · EnterPlanMode, ExitPlanMode, EnterWorktree, ExitWorktree, TaskCreate, TaskGet, TaskUpdate, TaskList, TodoWrite, AskUserQuestion, CreateGoal, GetGoal, UpdateGoal, CronCreate, CronList, CronDelete. Worktrees require Git and are kept on exit. Five-field local cron is checked on each new turn, coalescing missed runs within 24 hours. No daemon runs after exit.
- **Delegation and integrations** · Agent, SendMessage, ListAgents, Skill, mcp_list, mcp_get, mcp_call, list_resources, read_resource. Explore and Plan are read-only. Independent read-only batches can run concurrently without hooks. General-purpose agents and forks run serially. The shared quota is four active calls and two levels of delegation.

## Build and test

Use Go 1.24+ with `CGO_ENABLED=0`. Source-only builds use the Go search fallback or an available system ripgrep. `QODER_DISABLE_EMBEDDED_RG=1` forces pure Go.

```sh
go vet ./...
go test -count=1 ./...
go build -trimpath -ldflags="-s -w" -o slim-qoder ./cmd/slim-qoder
```

```powershell
./scripts/fetch-rg.ps1
./scripts/build-standalone.ps1
./scripts/verify.ps1
```

Windows packaging checks both the archive and executable SHA-256, appends the verified payload in a `QDROVL01` PE overlay and verifies extracted cache entries. The Windows verification script vets five targets, cross-builds Unix binaries and tests, then runs Windows tests twice with normal and restricted PATH. CI runs native tests on Linux, macOS and Windows. Tags matching `v*` publish five binaries and checksums. See [the release workflow](.github/workflows/ci-release.yml).