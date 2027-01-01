# slim-qoder

[简体中文](README.zh-CN.md) · [Apache-2.0](LICENSE) · [Notice](NOTICE) · [Patch Manifest](PATCHES.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

**`slim-qoder 1.2.9-slim.1`** is a trimmed, standalone Node 24 Single Executable Application (SEA) CLI built directly from the upstream `@qoder-ai/qodercli` (`1.2.9`) npm bundle (`qodercli.js`), preserving upstream Apache-2.0 notices and mechanical workspace safety while removing all telemetry, update checks, and Qoder Cloud / OAuth lock-in walls.

## Changes in upstream 1.2.3 through 1.2.9

A comparison of the seven npm releases with their predecessors showed these changes.

- **1.2.3** explains which rules triggered permission prompts and asks before overwriting an exported conversation. The old `model_max_output_tokens` remote setting was removed.
- **1.2.4** improves edit and PDF page errors and shows instructions from `PreCompact` hooks. The upstream `auto_compact_threshold` remote experiment stays off in this build.
- **1.2.5** warns about running background tasks before exiting or resuming in another project. If the switch rolls back, slim-qoder restores the previous conversation’s `x-session-id`.
- **1.2.6** accepts `preservePlanMode` and `preserve_plan_mode` in permission mode control requests. Upstream raised the output default to 64,000 tokens. This build keeps the 131,072-token output and 500,000-token context defaults.
- **1.2.7** checks the file target and last confirmed write before restoring a checkpoint and checks again for changes during restore. Git history processing now distinguishes local commits from baseline changes. WebSocket compression negotiation rejects conflicting responses. The JavaScript fallback handles the new named ripgrep filter for simple Glob patterns.
- **1.2.8** adds separate first-payload and idle deadlines for custom providers and settings for enterprise BYOK timeouts. CodeMode now reports MCP results with `isError: true` as `ToolCallError` with kind `mcp_business`. Slim keeps both custom-provider defaults at 600 seconds.
- **1.2.9** adds daemon APIs for loading resources by working directory and listing skills and agents. MCP edit batches must target one file. ACP cancellation includes queued turns. Git worktree checks now inspect filter configuration before counting changes.

The streaming transport now has a separate response header timeout. This build gives headers, the first payload and idle streams a 600000 ms default. Set `QODER_FIRST_PAYLOAD_TIMEOUT_MS` and `QODER_STREAM_IDLE_TIMEOUT_MS` to override the provider timers in milliseconds. A stalled stream before output can retry, including when only SSE comments arrived. A rejected HTTP 400 request fails immediately.

## Direct provider session IDs

Anthropic Messages, OpenAI Chat Completions and OpenAI Responses requests include `x-session-id`. The header carries the same conversation ID for interactive and `-p` turns, tool calls, retries and `/compact`. Use `--resume <id>` to continue that conversation. A new conversation or `/clear` gets a new ID. This works with providers that require a session header, including Command Code.

The client removes non-printable and non-ASCII characters, trims whitespace and limits the ID to 256 characters. If no usable ID is available, it creates a UUID for that conversation. The header goes through the model request builder only.

## Interactive use on Windows

When copying through `clip.exe` (including from WSL), the CLI sends UTF-16LE with a byte order mark so Chinese text survives on CP936 systems. No code page change is needed.

The default chat uses the terminal's own scrollback. Leave `ui.useAlternateBuffer` off to use the Windows Terminal scrollbar and history. With `--alternate-buffer`, the CLI enters the alternate screen before clearing it, requests button and drag events without tracking pointer hover, and groups wheel events in 16 ms batches. Each delivered notch moves three lines, subject to the viewport boundaries.

In cmd.exe or PowerShell, set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` and launch `slim-qoder` without `-p`. Optional `*_BASE_URL` and `*_MODEL` select the endpoint and model. The home card shows `Direct` with the active provider and model. Confirm workspace trust only for a folder you trust. With no provider configured, startup prints local setup instructions.

The Windows ConPTY tests use Python 3.12 and `pwsh.exe`. They run against local SSE mocks with the console's existing code page, including CP936. They check English and Chinese prompts, tool results, slash commands, exit and Ctrl+C, and verify that the code pages and console modes are restored.

## Key Features

- **Zero Telemetry & Zero SaaS Lock-In**: No-ops OTLP log export, CloudEvents metrics, tracking, QCS remote config/feature gates, auto-update checks, UMID device fingerprinting, and Qoder Cloud login/BYOK gates, plus defense-in-depth `fetch` / `http` / `https` / `undici` domain & path blocking for all non-LLM endpoints.
- **Direct API Keys & Protocols**: Supports `--base-url` / `--api-key` / `--provider`, `ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL`, `OPENAI_BASE_URL` / `OPENAI_API_KEY` / `OPENAI_MODEL`, and `QODER_BASE_URL` / `QODER_API_KEY` / `QODER_MODEL` / `QODER_PROVIDER` (`anthropic`, `openai`, `responses`), while preserving Anthropic `cache_control` breakpoints and clean SSE `unexpected EOF` / HTTP `502` retries.
- **500K Context Window & 128 KiB Output Defaults**: Defaults to `context_window = 500000` and `max_tokens = 131072`, overridable via `--context-window` / `-context-window`, `--max-tokens` / `-max-tokens` / `--max-output-tokens`, `QODER_CONTEXT_WINDOW`, and `QODER_MAX_TOKENS`.
- **Single-Dash & Double-Dash CLI Compatibility**: Accepts both `-flag` and `--flag` forms (`-p`/`--print`, `-provider`/`--provider`, `-base-url`/`--base-url`, `-api-key`/`--api-key`, `-dangerously-skip-permissions`/`--dangerously-skip-permissions`, `-max-tokens`/`--max-tokens`, `-max-turns`/`--max-turns`, `-context-window`/`--context-window`, `-m`/`--model`, `-output-format`/`--output-format`).
- **Standalone SEA Resilience**: Embeds upstream builtin skills, `codemode-worker.mjs`, and PDFium WASM (`pdfium.esm.wasm`) in the SEA blob, safely extracts assets on demand into `os.tmpdir()`, enables `TaskCreate`/`TaskGet`/`TaskUpdate`/`TaskList`/`TodoWrite`, `CodeMode`, and WASM PDF `Read` for direct API-key models, routes internal PDF/process/MCP-stdio guards cleanly in SEA mode, resolves `/usr/sbin/sysctl` on macOS minimal `PATH`, and includes a pure-Node ripgrep fallback plus optional bundled `rg.exe` for minimal `PATH` environments.

## Quick Usage

```sh
slim-qoder --version
slim-qoder --help

# Anthropic Messages
ANTHROPIC_BASE_URL=https://api.anthropic.com ANTHROPIC_API_KEY=sk-ant-... \
  slim-qoder -p -dangerously-skip-permissions -output-format text "Summarize this repository"

# OpenAI Chat Completions or Responses
OPENAI_BASE_URL=https://api.openai.com/v1 OPENAI_API_KEY=sk-... \
  slim-qoder -p -provider openai -m gpt-4o --max-tokens 32768 --context-window 500000 "Explain main.ts"

slim-qoder -p -provider responses -m gpt-4o "List project entry points"
```

## Build & Offline Verification

Requires **Node.js 24.18+** (tested on `v24.18.0` / CI `24.23.0`) and **Python 3.12+** (Windows PE resource injection for SEA).

Fetch the npm archive with these commands. The build verifies the archive SHA-256 before extracting it into `.build/upstream/1.2.9/`. Each build checks the package version, bundle SHA-256, unique patch matches and AST conversion counts.

```sh
mkdir -p .build/upstream
npm pack @qoder-ai/qodercli@1.2.9 --ignore-scripts --pack-destination .build/upstream
```

```sh
# 1. Patch upstream qodercli.js into dist/slim-qoder.cjs
npm run build:bundle

# 2. Build standalone SEA binary -> bin/slim-qoder.exe (+ platform target & SHA256SUMS.txt)
npm run build

# 3. Run offline mock-server & restricted-PATH verification suite
npm test
```

On Windows, `./scripts/fetch-rg.ps1` optionally downloads pinned ripgrep `16.0.0` (`rg.exe`) into `.build/assets/` prior to `npm run build`. See [PATCHES.md](PATCHES.md) for exact anchor-level transformations and [.github/workflows/ci-release.yml](.github/workflows/ci-release.yml) for the multi-platform CI/release pipeline.
