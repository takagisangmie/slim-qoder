# Patch Manifest (`slim-qoder` 1.2.0-slim.5)

Built directly from upstream `@qoder-ai/qodercli@1.2.0` (`bundle/qodercli.js`, `35,159,108` bytes, SHA-256 `225f508b8c256f81c4ca1099cdd4220d7d0af71799c675718d8a4a6c1b739b88`) via AST-verified ESM-to-CJS conversion (`scripts/patch-bundle.mjs`) + Node 24 Single Executable Application packaging (`scripts/build-sea.mjs`).

## 1. Runtime Shim (`src/runtime-shim.cjs`)

Executed before `qodercli.js` on every invocation:
- Sets `process.env.IS_BINARY = "true"` when running inside Node 24 SEA (`node:sea`).
- Normalizes single-dash long flags (`-provider`, `-dangerously-skip-permissions`, `-max-tokens`, `-max-turns`, `-context-window`, `-output-format`, `-print`, `-version`, `-help`, etc.) to `--` flags before Commander parses `process.argv`.
- Resolves direct API key configuration from CLI (`--provider`, `--base-url`, `--api-key`, `-m`/`--model`, `--max-tokens`, `--context-window`) and environment (`ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `QODER_API_KEY`, `QODER_BASE_URL`, `QODER_MODEL`, `QODER_PROVIDER`, `QODER_CONTEXT_WINDOW`, `QODER_MAX_TOKENS`).
- Hardens `node:child_process` on macOS (`darwin`) so bare `sysctl` resolves `/usr/sbin/sysctl` (and appends `/usr/sbin` to `PATH` for shell invocations) even when `PATH` is minimal.
- Enforces defaults `context_window = 500000` and `max_tokens = 131072` (128 KiB).
- Installs a defense-in-depth outbound network guard on `globalThis.fetch`, `node:http`, and `node:https` blocking non-LLM Qoder/Aliyun/OTLP/metrics/tracking/QCS/update/httpdns endpoints while allowing configured LLM API origins.
- Materializes embedded `node:sea` assets lazily into an isolated OS temp directory (never touching project `cwd`), and provides a pure-Node fallback if `rg` is absent from minimal `PATH`.

## 2. Surgical Patches in `scripts/patch-bundle.mjs`

Every patch requires an exact unique (`count === 1`) match in upstream `qodercli.js`:

| Patch ID | Target | Effect |
| --- | --- | --- |
| `esm-banner` | Top banner | Replaces `createRequire(import.meta.url)` banner with CJS `__filename`/`__dirname`, preserving `_$d` XOR decoder |
| `version-helper`, `cli-options-provider-max-tokens`, `cli-npu-value-flags` | `$b`, `itr`, `npu` | Reports `slim-qoder 1.2.0-slim.5`, registers `--provider`, `--base-url`, `--api-key`, and `--max-tokens` |
| `gxl-max-output-tokens-parser`, `loadCliConfig-context-window` | `gxl`, `loadCliConfig` | Parses any positive integer or `Nk` token count for `--max-tokens`/`--max-output-tokens` and `QODER_MAX_TOKENS` / `QODER_CONTEXT_WINDOW` |
| `WqA-defaults-500k-128k`, `GDe-UZ-Nee-128k`, `hgi-default-output-limit`, `Vaa-default-tokens`, `l4A-allow-explicit-context-window`, `u4A-allow-explicit-context-window`, `nfn-implicit-model-maxOutputTokens`, `outputTokenDefaults-fallback` | `WqA`, `xaA`, `GDe`, `Nee`, `hgi`, `Vaa`, `l4A`, `u4A`, `nfn`, `E8e` | Sets default `contextWindow = 500000`, `maxOutputTokens = 131072`, and honors explicit overrides |
| `sU-resolve-inject-direct-provider`, `ML-direct-provider-and-no-qoder-oauth` | `sU.resolve`, `ML` | Injects direct API-key provider into resolved settings/providers in memory and disables Qoder OAuth provider registration |
| `LTr-unlock-custom-providers`, `auth-type-_W-local-first`, `MHt-no-qoder-login-gate` | `LTr`, `_W`, `MHt` | Removes Qoder Cloud `allow_byok >= 2` and OAuth login lock-in gates |
| `OR-network-guard`, `vKu-noop-otlp-telemetry`, `n4t-noop-metrics-client`, `hH-noop-qcs-config-service`, `h2t-noop-qoder-client-background`, `h2t-noop-election`, `Gv-i18n-no-remote-sync`, `XM-managed-plugins-noop`, `$M-c4repo-noop`, `Ygr-umid-noop`, `G1d-no-portable-git-download`, `mLt-no-update-check`, `lkd-no-koffi-mdm`, `V1t-enable-tasks-for-direct-provider` | Telemetry, metrics, QCS, UMID, update, MDM, tasks | Disables OTLP `/otel/v1/logs`, CloudEvents `/sash/api/v1/metrics/events`, QCS remote config polling (delegating offline gates including `pdf_wasm` and `QODER_ENABLE_CODE_MODE` to local `wS` while masking background LLM/telemetry gates), HttpDNS/endpoint election, remote i18n sync, managed plugins, C4Repo polling, UMID, PortableGit download, npm/CDN update checks, `koffi` Windows registry MDM checks, and stops `V1t` from stripping `TaskCreate`/`TaskGet`/`TaskUpdate`/`TaskList`/`TodoWrite` on direct API-key models |
| `Fie-sea-asset-resolver`, `xie-sea-asset-lister`, `QDn-sea-ripgrep`, `ZhA-ripgrep-js-fallback`, `g7c-sea-pdf-process`, `R6e-sea-process-guard`, `aHc-sea-mcp-stdio-guard`, `nvt-sea-internal-guards`, `h$i-sea-codemode-worker`, `Cot-pdf-wasm-text-fallback` | Asset/rg/PDF/CodeMode/guard loaders | Resolves embedded SEA assets (`builtin/`, `qoder/`, `pdfium.esm.wasm`, `codemode-worker.mjs`, optional `rg.exe`), routes SEA PDF/process/MCP-stdio guards to `--internal-pdf-process` / `--internal-process-guard` / `--internal-mcp-stdio-guard` with explicit `require` binding, falls back `readWasmPDF` `"images"` -> `"text"` when optional `photon-node`/`sharp` are absent in SEA, routes `CodeMode` QuickJS worker via SEA asset `file://` URL, and falls back cleanly on missing native tools |
| `YCa-premature-close`, `s7a-unexpected-eof-retry` | `YCa`, `s7a` | Retries SSE `unexpected EOF` / `ERR_STREAM_PREMATURE_CLOSE` / socket drop and HTTP `502` cleanly without corrupting history |
| Acorn AST ESM->CJS pass | `ImportDeclaration`, `import.meta.url` | Converts all 1,834 top-level ESM imports to `require(...)` and `import.meta.url` to `pathToFileURL(__filename).href` |
