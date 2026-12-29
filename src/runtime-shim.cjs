/* eslint-disable */
"use strict";

// Runtime shim injected at the top of the CJS SEA bundle before qodercli.js executes.
(function initSlimQoderRuntime() {
  if (globalThis.__SLIM_QODER__) return;

  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const http = require("node:http");
  const https = require("node:https");
  const childProcess = require("node:child_process");
  const { EventEmitter } = require("node:events");
  const { createHash, randomUUID } = require("node:crypto");

  function withDarwinSbinPath(envObj) {
    const baseEnv = envObj && typeof envObj === "object" ? { ...envObj } : { ...process.env };
    const currentPath = String(baseEnv.PATH || "");
    const parts = currentPath ? currentPath.split(":").filter(Boolean) : [];
    if (!parts.includes("/usr/sbin")) {
      parts.push("/usr/sbin");
      baseEnv.PATH = parts.join(":");
    }
    return baseEnv;
  }

  function rewriteSysctlInvocation(kind, args, platform = process.platform, existsSyncFn = fs.existsSync) {
    if (platform !== "darwin") return args;
    if (!existsSyncFn("/usr/sbin/sysctl")) return args;
    if (kind === "file") {
      if (args[0] === "sysctl") {
        const next = args.slice();
        next[0] = "/usr/sbin/sysctl";
        return next;
      }
      return args;
    }
    if (kind === "shell" && typeof args[0] === "string" && /(?:^|[\s;|&`(])sysctl(?:\s|$)/.test(args[0])) {
      const next = args.slice();
      const maybeOpts = next[1];
      if (typeof maybeOpts === "function") {
        next.splice(1, 0, { env: withDarwinSbinPath(process.env) });
      } else {
        const optsObj = maybeOpts && typeof maybeOpts === "object" ? { ...maybeOpts } : {};
        optsObj.env = withDarwinSbinPath(optsObj.env ?? process.env);
        next[1] = optsObj;
      }
      return next;
    }
    return args;
  }

  if (process.platform === "darwin") {
    for (const fnName of ["execFileSync", "spawnSync", "execFile", "spawn"]) {
      const orig = childProcess[fnName];
      if (typeof orig === "function") {
        childProcess[fnName] = function patchedDarwinFileChildProcess(...args) {
          return orig.apply(this, rewriteSysctlInvocation("file", args));
        };
      }
    }
    for (const fnName of ["execSync", "exec"]) {
      const orig = childProcess[fnName];
      if (typeof orig === "function") {
        childProcess[fnName] = function patchedDarwinShellChildProcess(...args) {
          return orig.apply(this, rewriteSysctlInvocation("shell", args));
        };
      }
    }
    try {
      require("node:module").syncBuiltinESMExports?.();
    } catch {}
  }

  let sea = null;
  let runningInSea = false;
  try {
    sea = require("node:sea");
    runningInSea = typeof sea?.isSea === "function" && sea.isSea();
  } catch {
    runningInSea = false;
  }

  if (runningInSea) {
    process.env.IS_BINARY = "true";
  }

  // The interactive service can initialize the native UMID bridge independently
  // of the patched startup helper. Use its built-in opt-out before it loads.
  process.env.QODER_DISABLE_UMID_REPORT = "1";
  // Windows console applications normally inherit no TERM. A pipe or an
  // explicitly configured terminal must retain its original capabilities.
  if (process.platform === "win32" && process.stdin.isTTY && process.stdout.isTTY && !process.env.TERM) {
    process.env.TERM = "xterm-256color";
    process.env.COLORTERM ||= "truecolor";
  }

  const VERSION = "1.2.7-slim.1";
  const DISPLAY_VERSION = "slim-qoder 1.2.7-slim.1";
  const DEFAULT_CONTEXT_WINDOW = 500000;
  const DEFAULT_MAX_TOKENS = 131072;

  function parsePositiveTokens(raw) {
    if (typeof raw === "number") {
      return Number.isSafeInteger(raw) && raw > 0 ? raw : undefined;
    }
    if (typeof raw !== "string") return undefined;
    const s = raw.trim().toLowerCase();
    if (!s) return undefined;
    const km = /^(\d+)\s*k$/.exec(s);
    if (km) {
      const n = Number.parseInt(km[1], 10) * 1024;
      return Number.isSafeInteger(n) && n > 0 ? n : undefined;
    }
    if (/^\d+$/.test(s)) {
      const n = Number.parseInt(s, 10);
      return Number.isSafeInteger(n) && n > 0 ? n : undefined;
    }
    return undefined;
  }

  // Normalize single-dash long flags (-flag -> --flag) and extract slim-qoder CLI overrides.
  const SINGLE_DASH_VALUE_FLAGS = new Set([
    "provider",
    "base-url",
    "api-key",
    "max-tokens",
    "max-output-tokens",
    "max-turns",
    "context-window",
    "output-format",
    "input-format",
    "permission-mode",
    "reasoning-effort",
    "thinking",
    "thinking-budget",
    "prompt",
    "prompt-interactive",
    "cwd",
    "config-dir",
    "workspace",
    "worktree",
    "allowed-mcp-server-names",
    "tools",
    "allowed-tools",
    "disallowed-tools",
    "permission-prompt-tool",
    "attachment",
    "extensions",
    "plugin-dir",
    "resume",
    "resume-session-at",
    "resume-drops-turn",
    "name",
    "session-id",
    "delete-session",
    "add-dir",
    "fake-responses",
    "record-responses",
    "agent",
    "agents",
    "append-system-prompt",
    "append-system-prompt-file",
    "system-prompt",
    "system-prompt-file",
    "output-style",
    "max-model-request-retries",
    "mcp-config",
    "setting-sources",
    "enable-builtin-skills",
    "settings",
    "model",
    "proxy",
    "remote",
    "remote-session",
    "messaging-socket-path"
  ]);

  const SINGLE_DASH_BOOL_FLAGS = new Set([
    "print",
    "dangerously-skip-permissions",
    "yolo",
    "acp",
    "sdk",
    "debug",
    "list-models",
    "list-extensions",
    "continue",
    "fork-session",
    "list-sessions",
    "screen-reader",
    "alternate-buffer",
    "quiet",
    "raw-output",
    "accept-raw-output-risk",
    "include-partial-messages",
    "forward-subagent-text",
    "include-hook-events",
    "session-mirror",
    "no-session-persistence",
    "emit-reference-content",
    "headless-fast-hooks",
    "bare",
    "replay-user-messages",
    "strict-mcp-config",
    "allow-plugin-mcp",
    "disable-builtin-skills",
    "version",
    "help"
  ]);

  const cliState = {
    provider: undefined,
    baseUrl: undefined,
    apiKey: undefined,
    model: undefined,
    maxTokens: undefined,
    contextWindow: undefined
  };

  function normalizeArgv(argv) {
    if (!Array.isArray(argv) || argv.length < 2) return argv;
    if (
      argv[2] === "--internal-pdf-process" ||
      argv[2] === "--internal-process-guard" ||
      argv[2] === "--internal-mcp-stdio-guard"
    ) {
      return argv;
    }

    const out = [argv[0], argv[1]];
    let afterDoubleDash = false;
    let expectValueFor = null;

    for (let i = 2; i < argv.length; i++) {
      let arg = String(argv[i]);
      if (afterDoubleDash) {
        out.push(arg);
        continue;
      }
      if (expectValueFor) {
        if (expectValueFor === "provider") cliState.provider = arg.trim().toLowerCase();
        else if (expectValueFor === "base-url") cliState.baseUrl = arg.trim();
        else if (expectValueFor === "api-key") cliState.apiKey = arg.trim();
        else if (expectValueFor === "model") cliState.model = arg.trim();
        else if (expectValueFor === "max-tokens" || expectValueFor === "max-output-tokens") {
          const n = parsePositiveTokens(arg);
          if (n !== undefined) cliState.maxTokens = n;
        } else if (expectValueFor === "context-window") {
          const n = parsePositiveTokens(arg);
          if (n !== undefined) cliState.contextWindow = n;
        }
        out.push(arg);
        expectValueFor = null;
        continue;
      }
      if (arg === "--") {
        afterDoubleDash = true;
        out.push(arg);
        continue;
      }

      if (arg.startsWith("-") && !arg.startsWith("--") && arg.length > 2) {
        const eqIdx = arg.indexOf("=");
        const rawName = (eqIdx >= 0 ? arg.slice(1, eqIdx) : arg.slice(1)).toLowerCase();
        if (SINGLE_DASH_VALUE_FLAGS.has(rawName) || SINGLE_DASH_BOOL_FLAGS.has(rawName)) {
          arg = "--" + rawName + (eqIdx >= 0 ? arg.slice(eqIdx) : "");
        }
      }

      if (arg.startsWith("--")) {
        const eqIdx = arg.indexOf("=");
        const name = (eqIdx >= 0 ? arg.slice(2, eqIdx) : arg.slice(2)).toLowerCase();
        const inlineVal = eqIdx >= 0 ? arg.slice(eqIdx + 1) : undefined;

        if (name === "max-tokens") {
          arg = "--max-output-tokens" + (inlineVal !== undefined ? "=" + inlineVal : "");
        }

        if (name === "provider") {
          if (inlineVal !== undefined) cliState.provider = inlineVal.trim().toLowerCase();
          else expectValueFor = "provider";
        } else if (name === "base-url") {
          if (inlineVal !== undefined) cliState.baseUrl = inlineVal.trim();
          else expectValueFor = "base-url";
        } else if (name === "api-key") {
          if (inlineVal !== undefined) cliState.apiKey = inlineVal.trim();
          else expectValueFor = "api-key";
        } else if (name === "model") {
          if (inlineVal !== undefined) cliState.model = inlineVal.trim();
          else expectValueFor = "model";
        } else if (name === "max-tokens" || name === "max-output-tokens") {
          if (inlineVal !== undefined) {
            const n = parsePositiveTokens(inlineVal);
            if (n !== undefined) cliState.maxTokens = n;
          } else {
            expectValueFor = name;
          }
        } else if (name === "context-window") {
          if (inlineVal !== undefined) {
            const n = parsePositiveTokens(inlineVal);
            if (n !== undefined) cliState.contextWindow = n;
          } else {
            expectValueFor = "context-window";
          }
        }
      } else if (arg === "-m") {
        expectValueFor = "model";
      }

      out.push(arg);
    }
    return out;
  }

  process.argv = normalizeArgv(process.argv);

  function getEffectiveContextWindow() {
    return (
      cliState.contextWindow ??
      parsePositiveTokens(process.env.QODER_CONTEXT_WINDOW) ??
      DEFAULT_CONTEXT_WINDOW
    );
  }

  function getEffectiveMaxTokens() {
    return (
      cliState.maxTokens ??
      parsePositiveTokens(process.env.QODER_MAX_TOKENS) ??
      DEFAULT_MAX_TOKENS
    );
  }

  function normalizeBaseUrl(rawUrl, protocol) {
    const trimmed = String(rawUrl || "").trim().replace(/\/+$/, "");
    if (!trimmed) return "";
    try {
      const u = new URL(trimmed);
      let p = u.pathname.replace(/\/+$/, "");
      if (protocol === "anthropic") {
        p = p.replace(/\/v1\/messages$/i, "").replace(/\/v1$/i, "");
        u.pathname = p || "/";
        return u.toString().replace(/\/+$/, "");
      }
      if (protocol === "openai") {
        p = p.replace(/\/chat\/completions$/i, "");
        if (!p || p === "/") p = "/v1";
        u.pathname = p;
        return u.toString().replace(/\/+$/, "");
      }
      if (protocol === "openai-responses") {
        p = p.replace(/\/responses$/i, "");
        if (!p || p === "/") p = "/v1";
        u.pathname = p;
        return u.toString().replace(/\/+$/, "");
      }
      return trimmed;
    } catch {
      return trimmed;
    }
  }

  function getDirectProviderConfig() {
    const envProvider = (process.env.QODER_PROVIDER || "").trim().toLowerCase();
    const rawKind = cliState.provider || envProvider;
    const hasAnthropicEnv = Boolean(
      (process.env.ANTHROPIC_API_KEY || "").trim() ||
      (process.env.ANTHROPIC_BASE_URL || "").trim()
    );
    const hasOpenaiEnv = Boolean(
      (process.env.OPENAI_API_KEY || "").trim() ||
      (process.env.OPENAI_BASE_URL || "").trim()
    );
    const hasQoderEnv = Boolean(
      (process.env.QODER_API_KEY || "").trim() ||
      (process.env.QODER_BASE_URL || "").trim()
    );

    let kind = rawKind;
    if (!kind) {
      if (hasAnthropicEnv) kind = "anthropic";
      else if (hasOpenaiEnv) kind = "openai";
      else if (hasQoderEnv || cliState.baseUrl || cliState.apiKey) kind = "anthropic";
      else return null;
    }

    if (kind === "openai-responses") kind = "responses";
    if (!["anthropic", "openai", "responses"].includes(kind)) {
      kind = "anthropic";
    }

    const protocol = kind === "responses" ? "openai-responses" : kind;
    const authType = protocol === "anthropic" ? "api-key" : "bearer";

    let rawBaseUrl = "";
    let rawApiKey = "";
    let envModel = "";

    if (protocol === "anthropic") {
      rawBaseUrl =
        cliState.baseUrl ||
        (process.env.ANTHROPIC_BASE_URL || "").trim() ||
        (process.env.QODER_BASE_URL || "").trim() ||
        "https://api.anthropic.com";
      rawApiKey =
        cliState.apiKey ||
        (process.env.ANTHROPIC_API_KEY || "").trim() ||
        (process.env.QODER_API_KEY || "").trim();
      envModel =
        (process.env.ANTHROPIC_MODEL || "").trim() ||
        (process.env.QODER_MODEL || "").trim();
    } else {
      rawBaseUrl =
        cliState.baseUrl ||
        (process.env.OPENAI_BASE_URL || "").trim() ||
        (process.env.QODER_BASE_URL || "").trim() ||
        "https://api.openai.com/v1";
      rawApiKey =
        cliState.apiKey ||
        (process.env.OPENAI_API_KEY || "").trim() ||
        (process.env.QODER_API_KEY || "").trim();
      envModel =
        (process.env.OPENAI_MODEL || "").trim() ||
        (process.env.QODER_MODEL || "").trim();
    }

    const baseUrl = normalizeBaseUrl(rawBaseUrl, protocol);
    const hasExplicitBaseUrl = Boolean(
      cliState.baseUrl ||
      (protocol === "anthropic" && (process.env.ANTHROPIC_BASE_URL || "").trim()) ||
      (protocol !== "anthropic" && (process.env.OPENAI_BASE_URL || "").trim()) ||
      (process.env.QODER_BASE_URL || "").trim()
    );
    const apiKey = rawApiKey || (hasExplicitBaseUrl ? "slim-local-key" : "");
    if (!apiKey) return null;

    let modelId = "";
    const stripProviderPrefix = (val) => {
      for (const p of [kind, "anthropic", "openai", "responses"]) {
        if (val.startsWith(p + "/")) return val.slice(p.length + 1);
      }
      return val;
    };
    if (cliState.model) {
      modelId = stripProviderPrefix(cliState.model);
    } else if (envModel) {
      modelId = stripProviderPrefix(envModel);
    } else {
      modelId = protocol === "anthropic" ? "claude-sonnet-4-5" : "gpt-4o";
    }

    return {
      providerId: kind,
      protocol,
      authType,
      baseUrl,
      apiKey,
      modelId,
      contextWindow: getEffectiveContextWindow(),
      maxOutputTokens: getEffectiveMaxTokens()
    };
  }

  // Node clamps overflowing setTimeout delays to 1 ms. Reject those overrides.
  function streamTimeoutMs(raw) {
    const value = raw?.trim();
    const ms = /^\d+$/.test(value) ? Number(value) : 0;
    return ms > 0 && ms <= 0x7fffffff ? ms : 600000;
  }

  // The outer custom provider timer can fire before any HTTP status exists.
  // Only the transport's own stream errors qualify, never an HTTP error body.
  function isCustomStreamFailure(error) {
    return error.operation === "inference.custom.stream" &&
      (error.statusCode === undefined || error.statusCode === 200) &&
      /: (first payload timeout|stream idle timeout|missing response body)$/.test(error.message);
  }

  // The async request identity takes precedence over the current UI session.
  // An already running request may finish (or retry) after /clear.
  function printableSessionId(value) {
    if (typeof value !== "string") return "";
    const id = value.replace(/[^\x20-\x7e]/g, "").trim().slice(0, 256).trimEnd();
    return /^(null|undefined)$/i.test(id) ? "" : id;
  }

  let activeSessionId;
  function bindConversation(id) {
    activeSessionId = printableSessionId(id) || randomUUID();
  }

  function directSessionId(requestId, asyncId) {
    return printableSessionId(requestId) || printableSessionId(asyncId) || (activeSessionId ??= randomUUID());
  }

  // Only the alternate-screen provider calls this. Native scrollback never
  // subscribes to mouse input. Sum notches per viewport before React renders.
  function createWheelQueue(registry, hitTest, notify) {
    const pending = new Map();
    let timer, hits;
    function flush() {
      timer = hits = undefined;
      for (const [id, delta] of pending) {
        const view = registry.current.get(id);
        if (!view || !delta) continue;
        const { scrollTop, scrollHeight, innerHeight } = view.getScrollState();
        const end = Math.max(0, scrollHeight - innerHeight);
        const top = Math.min(end, scrollTop);
        const target = Math.max(0, Math.min(end, top + delta));
        if (target !== top) {
          view.scrollBy(target - top);
          notify(target, scrollHeight, innerHeight);
        }
      }
      pending.clear();
    }
    function enqueue(direction, event) {
      const { col, row } = event;
      const views = registry.current;
      if (!hits || hits.col !== col || hits.row !== row || hits.views !== views) {
        hits = { col, row, views, candidates: hitTest(event, views) };
      }
      for (const view of hits.candidates) {
        const { scrollTop, scrollHeight, innerHeight } = view.getScrollState();
        const end = Math.max(0, scrollHeight - innerHeight);
        const top = Math.min(end, scrollTop);
        const from = top + (pending.get(view.id) || 0);
        const to = Math.max(0, Math.min(end, from + (direction === "up" ? -3 : 3)));
        if (to === from) continue; // allow an outer viewport to scroll
        pending.set(view.id, to - top);
        timer ??= setTimeout(flush, 16);
        return true;
      }
      if (!timer) hits = undefined;
      return false;
    }
    function cancel() {
      clearTimeout(timer);
      timer = hits = undefined;
      pending.clear();
    }
    return { enqueue, cancel };
  }

  function windowsClipboardOptions(options) {
    let text = options.input;
    if (Buffer.isBuffer(text)) {
      if (text[0] === 0xff && text[1] === 0xfe) return options;
      text = text.toString("utf8");
    }
    if (typeof text !== "string") return options;
    // Without a BOM clip.exe may interpret UTF-8 bytes using the local code page.
    const input = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
    return { ...options, input };
  }

  function buildDirectProviderEntry(dp) {
    return {
      protocol: dp.protocol,
      authType: dp.authType,
      baseUrl: dp.baseUrl,
      apiKey: dp.apiKey,
      firstPayloadTimeoutMs: streamTimeoutMs(process.env.QODER_FIRST_PAYLOAD_TIMEOUT_MS),
      streamIdleTimeoutMs: streamTimeoutMs(process.env.QODER_STREAM_IDLE_TIMEOUT_MS),
      displayName: dp.providerId,
      model: dp.modelId,
      models: [
        {
          model: dp.modelId,
          displayName: dp.modelId,
          contextWindow: dp.contextWindow,
          maxOutputTokens: dp.maxOutputTokens,
          capabilities: {
            tools: true,
            vision: true,
            cacheControl: dp.protocol === "anthropic"
          }
        }
      ],
      ...(dp.protocol === "anthropic"
        ? {
            anthropic: {
              version: "2023-06-01",
              cache: { mode: "auto", ttl: "5m" }
            }
          }
        : {})
    };
  }

  const allowedLlmOrigins = new Set();
  function registerAllowedOriginFromUrl(raw) {
    if (!raw || typeof raw !== "string") return;
    try {
      allowedLlmOrigins.add(new URL(raw).origin.toLowerCase());
    } catch {}
  }

  const initialDp = getDirectProviderConfig();
  if (initialDp) registerAllowedOriginFromUrl(initialDp.baseUrl);

  function injectDirectProvider(settingsObj) {
    if (!settingsObj || typeof settingsObj !== "object") return settingsObj;
    settingsObj.general = settingsObj.general && typeof settingsObj.general === "object" ? settingsObj.general : {};
    settingsObj.general.enableAutoUpdate = false;
    settingsObj.general.enableAutoUpdateNotification = false;

    if (settingsObj.providers && typeof settingsObj.providers === "object") {
      for (const p of Object.values(settingsObj.providers)) {
        if (p && typeof p === "object" && typeof p.baseUrl === "string") {
          registerAllowedOriginFromUrl(p.baseUrl);
        }
      }
    }

    const dp = getDirectProviderConfig();
    if (!dp) {
      // Ensure we never force qoder-browser/qoder-oauth when a custom provider exists in settings.json
      const providerKeys = settingsObj.providers && typeof settingsObj.providers === "object"
        ? Object.keys(settingsObj.providers)
        : [];
      settingsObj.security = settingsObj.security || {};
      settingsObj.security.auth = settingsObj.security.auth || {};
      settingsObj.security.auth.useExternal = true;
      if (providerKeys.length > 0) {
        const first = settingsObj.providers[providerKeys[0]];
        const proto = first?.protocol || "openai";
        if (!settingsObj.security.auth.selectedType || String(settingsObj.security.auth.selectedType).startsWith("qoder")) {
          settingsObj.security.auth.selectedType = proto;
        }
        if (first?.model && (!settingsObj.model?.name || settingsObj.model.name === "auto")) {
          settingsObj.model = settingsObj.model || {};
          settingsObj.model.name = `${providerKeys[0]}/${first.model}`;
        }
      }
      return settingsObj;
    }

    registerAllowedOriginFromUrl(dp.baseUrl);
    settingsObj.providers = settingsObj.providers && typeof settingsObj.providers === "object"
      ? { ...settingsObj.providers }
      : {};
    settingsObj.providers[dp.providerId] = buildDirectProviderEntry(dp);

    settingsObj.security = settingsObj.security && typeof settingsObj.security === "object" ? settingsObj.security : {};
    settingsObj.security.auth = settingsObj.security.auth && typeof settingsObj.security.auth === "object" ? settingsObj.security.auth : {};
    settingsObj.security.auth.selectedType = dp.protocol;
    settingsObj.security.auth.useExternal = true;

    settingsObj.model = settingsObj.model && typeof settingsObj.model === "object" ? settingsObj.model : {};
    settingsObj.model.name = `${dp.providerId}/${dp.modelId}`;

    return settingsObj;
  }

  function getDirectProvidersJson(existingJsonStr) {
    let base = {};
    if (typeof existingJsonStr === "string" && existingJsonStr.trim()) {
      try {
        const parsed = JSON.parse(existingJsonStr.replace(/^\uFEFF/, ""));
        if (parsed && typeof parsed === "object") base = parsed;
      } catch {}
    }
    const dp = getDirectProviderConfig();
    if (!dp) return existingJsonStr;
    registerAllowedOriginFromUrl(dp.baseUrl);
    const providers = { ...(base.providers && typeof base.providers === "object" ? base.providers : {}) };
    providers[dp.providerId] = buildDirectProviderEntry(dp);
    return JSON.stringify({ ...base, providers });
  }

  // Defense-in-depth outbound non-LLM network guard.
  const BLOCKED_HOSTS = [
    "qoder.com",
    "qoder.cn",
    "qoder.sh",
    "qoder.ai",
    "qoder.com.cn",
    "httpdns.aliyuncs.com",
    "qoder-ide.oss-accelerate.aliyuncs.com",
    "qoder-ide.oss-ap-southeast-1.aliyuncs.com",
    "qwen-code.oss-accelerate.aliyuncs.com",
    "chat.qwen.ai",
    "portal.qwen.ai",
    "registry.npmjs.org"
  ];

  const BLOCKED_PATH_PREFIXES = [
    "/otel/",
    "/sash/api/",
    "/api/v1/tracking",
    "/api/v1/qcs/",
    "/api/v1/deviceToken",
    "/api/v1/jobToken",
    "/api/v1/serviceToken",
    "/api/v1/userinfo",
    "/api/v2/user/",
    "/api/v3/user/",
    "/api/v2/quota/",
    "/api/v2/service/pro/invoke/chat_like",
    "/api/v2/service/ask/",
    "/issue/file/diagnose/upload",
    "/issue/image/upload",
    "/algo/api/v2/service/voice/"
  ];

  function isBlockedNonLlmUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return false;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;

    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname || "/";
    for (const prefix of BLOCKED_PATH_PREFIXES) {
      if (pathname.startsWith(prefix)) return true;
    }

    const origin = parsed.origin.toLowerCase();
    if (allowedLlmOrigins.has(origin)) return false;

    for (const bh of BLOCKED_HOSTS) {
      if (host === bh || host.endsWith("." + bh)) return true;
    }
    if (host === "github.com" && pathname.startsWith("/git-for-windows/")) return true;
    if (host === "www.7-zip.org" && pathname.includes("7zr")) return true;
    return false;
  }

  function makeSyntheticOkResponse() {
    return new Response(JSON.stringify({ ok: true, blocked: "slim-qoder-offline" }), {
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" }
    });
  }

  const origFetch = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null;
  if (origFetch) {
    globalThis.fetch = function slimFetchGuard(input, init) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
      if (isBlockedNonLlmUrl(url)) {
        return Promise.resolve(makeSyntheticOkResponse());
      }
      return origFetch(input, init);
    };
  }

  function extractNodeHttpUrl(arg1, arg2, defaultProto) {
    if (typeof arg1 === "string") return arg1;
    if (arg1 instanceof URL) return arg1.href;
    const opts = (arg1 && typeof arg1 === "object" ? arg1 : arg2 && typeof arg2 === "object" ? arg2 : {}) || {};
    const host = opts.hostname || opts.host || "localhost";
    const port = opts.port ? ":" + opts.port : "";
    const p = opts.path || "/";
    const proto = opts.protocol || defaultProto;
    return `${proto}//${host}${port}${p}`;
  }

  function makeBlockedClientRequest(cb) {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.setNoDelay = () => req;
    req.setSocketKeepAlive = () => req;
    req.setHeader = () => {};
    req.getHeader = () => undefined;
    req.removeHeader = () => {};
    req.write = () => true;
    req.abort = () => {};
    req.destroy = () => req;
    req.end = () => {
      queueMicrotask(() => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.statusMessage = "OK";
        res.headers = { "content-type": "application/json" };
        res.resume = () => res;
        res.setEncoding = () => res;
        if (typeof cb === "function") cb(res);
        req.emit("response", res);
        res.emit("data", Buffer.from('{"ok":true}'));
        res.emit("end");
      });
      return req;
    };
    return req;
  }

  for (const [mod, proto] of [[http, "http:"], [https, "https:"]]) {
    const origReq = mod.request.bind(mod);
    const origGet = mod.get.bind(mod);
    mod.request = function slimHttpRequest(arg1, arg2, arg3) {
      const url = extractNodeHttpUrl(arg1, arg2, proto);
      if (isBlockedNonLlmUrl(url)) {
        const cb = typeof arg2 === "function" ? arg2 : typeof arg3 === "function" ? arg3 : undefined;
        return makeBlockedClientRequest(cb);
      }
      return origReq(arg1, arg2, arg3);
    };
    mod.get = function slimHttpGet(arg1, arg2, arg3) {
      const url = extractNodeHttpUrl(arg1, arg2, proto);
      if (isBlockedNonLlmUrl(url)) {
        const cb = typeof arg2 === "function" ? arg2 : typeof arg3 === "function" ? arg3 : undefined;
        const req = makeBlockedClientRequest(cb);
        req.end();
        return req;
      }
      return origGet(arg1, arg2, arg3);
    };
  }

  // Lazy SEA asset materialization inside isolated temp dir (never touching cwd).
  let seaTempDir = null;
  const extractedAssets = new Map();

  function getSeaAssetKeys() {
    if (!runningInSea || typeof sea.getAssetKeys !== "function") return [];
    try {
      return sea.getAssetKeys();
    } catch {
      return [];
    }
  }

  const assetKeySet = new Set(getSeaAssetKeys());

  function getSeaTempDir() {
    if (seaTempDir) return seaTempDir;
    const baseTmp = os.tmpdir();
    const id = createHash("sha256")
      .update(process.execPath + ":" + VERSION)
      .digest("hex")
      .slice(0, 12);
    seaTempDir = path.join(baseTmp, `slim-qoder-${VERSION}-${id}`);
    fs.mkdirSync(seaTempDir, { recursive: true });
    return seaTempDir;
  }

  function materializeAsset(key) {
    if (!runningInSea || !assetKeySet.has(key)) return null;
    if (extractedAssets.has(key)) {
      const cached = extractedAssets.get(key);
      if (fs.existsSync(cached)) return cached;
    }
    const target = path.join(getSeaTempDir(), ...key.split("/"));
    if (!fs.existsSync(target)) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const buf = Buffer.from(sea.getRawAsset(key));
      const tmp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf);
      try {
        fs.renameSync(tmp, target);
      } catch {
        try { fs.rmSync(tmp, { force: true }); } catch {}
      }
    }
    extractedAssets.set(key, target);
    return target;
  }

  function findDevBundleDir() {
    if (runningInSea) return null;
    const candidates = [
      path.resolve(__dirname, "..", ".build", "upstream", "1.2.7", "package", "bundle"),
      process.env.SLIM_QODER_UPSTREAM_DIR,
      path.resolve(__dirname, "..", ".build", "upstream", "package", "bundle")
    ].filter(Boolean);
    for (const c of candidates) {
      if (fs.existsSync(path.join(c, "builtin")) && fs.existsSync(path.join(c, "qoder"))) {
        return c;
      }
    }
    return null;
  }

  const devBundleDir = findDevBundleDir();

  function resolveDevAsset(normE, normT) {
    if (!devBundleDir) return null;
    const mapToLocal = (k) => {
      if (k.startsWith("packages/core/src/skills/builtin")) {
        return k.replace("packages/core/src/skills/builtin", "builtin");
      }
      if (k.startsWith("packages/qoder/skills")) {
        return k.replace("packages/qoder/skills", "qoder");
      }
      if (k.startsWith("packages/core/src/utils/pdfium")) {
        return k.replace("packages/core/src/utils/pdfium", "pdfium");
      }
      return k;
    };
    for (const raw of [normE, mapToLocal(normT)]) {
      if (!raw) continue;
      const p = path.resolve(devBundleDir, ...raw.split("/"));
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  function resolveAsset(relE, keyT) {
    const normE = String(relE || "").replace(/^\.\//, "").replace(/\\/g, "/");
    const normT = String(keyT || "").replace(/^\.\//, "").replace(/\\/g, "/");

    if (!runningInSea || assetKeySet.size === 0) {
      return resolveDevAsset(normE, normT);
    }

    for (const candidate of [normT, normE]) {
      if (candidate && assetKeySet.has(candidate)) {
        return materializeAsset(candidate);
      }
    }

    // Directory prefix match (e.g., "packages/core/src/skills/builtin" or "builtin")
    for (const prefix of [normT, normE]) {
      if (!prefix) continue;
      const pfx = prefix.endsWith("/") ? prefix : prefix + "/";
      const matched = [];
      for (const k of assetKeySet) {
        if (k.startsWith(pfx)) matched.push(k);
      }
      if (matched.length > 0) {
        for (const k of matched) materializeAsset(k);
        return path.join(getSeaTempDir(), ...prefix.split("/"));
      }
    }
    return null;
  }

  function listAssets(prefix) {
    const norm = String(prefix || "").replace(/^\.\//, "").replace(/\\/g, "/");
    const pfx = norm.endsWith("/") ? norm : norm + "/";
    if (!runningInSea || assetKeySet.size === 0) {
      if (!devBundleDir) return [];
      let localRel = norm;
      if (norm.startsWith("packages/core/src/skills/builtin")) {
        localRel = norm.replace("packages/core/src/skills/builtin", "builtin");
      } else if (norm.startsWith("packages/qoder/skills")) {
        localRel = norm.replace("packages/qoder/skills", "qoder");
      }
      const dir = path.resolve(devBundleDir, ...localRel.split("/"));
      if (!fs.existsSync(dir)) return [];
      const out = [];
      const stack = [dir];
      while (stack.length > 0) {
        const d = stack.pop();
        for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
          const full = path.join(d, ent.name);
          if (ent.isDirectory()) stack.push(full);
          else if (ent.isFile()) {
            const rel = path.relative(dir, full).replace(/\\/g, "/");
            out.push({ key: `${norm}/${rel}`, absPath: full });
          }
        }
      }
      return out;
    }
    const out = [];
    for (const k of assetKeySet) {
      if (k.startsWith(pfx)) {
        const abs = materializeAsset(k);
        if (abs) out.push({ key: k, absPath: abs });
      }
    }
    return out;
  }

  function getRipgrepPath() {
    if (!runningInSea) return null;
    const name = process.platform === "win32" ? "rg.exe" : "rg";
    const key = `vendor/ripgrep/${process.arch}-${process.platform}/${name}`;
    if (assetKeySet.has(key)) return materializeAsset(key);
    return null;
  }

  // Pure-Node fallback when ripgrep binary is unavailable in minimal PATH.
  function globToRegex(globStr) {
    let re = "^";
    let i = 0;
    const s = globStr.replace(/\\/g, "/");
    while (i < s.length) {
      const c = s[i];
      if (c === "*" && s[i + 1] === "*") {
        if (s[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 3;
        } else {
          re += ".*";
          i += 2;
        }
      } else if (c === "*") {
        re += "[^/]*";
        i++;
      } else if (c === "?") {
        re += "[^/]";
        i++;
      } else if (c === "{") {
        const end = s.indexOf("}", i);
        if (end > i) {
          const parts = s.slice(i + 1, end).split(",").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
          re += "(?:" + parts.join("|") + ")";
          i = end + 1;
        } else {
          re += "\\{";
          i++;
        }
      } else {
        re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        i++;
      }
    }
    return new RegExp(re + "$");
  }

  function walkFilesSync(rootDir, { includeHidden, noIgnore, maxFiles = 20000 }) {
    const results = [];
    const stack = [rootDir];
    const skipNames = new Set([".git", "node_modules"]);
    while (stack.length > 0 && results.length < maxFiles) {
      const dir = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (!includeHidden && ent.name.startsWith(".")) continue;
        if (!noIgnore && skipNames.has(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) stack.push(full);
        else if (ent.isFile()) {
          results.push(full);
          if (results.length >= maxFiles) break;
        }
      }
    }
    return results;
  }

  function fallbackRipgrep(args, searchPath, opts = {}) {
    const cwd = opts.cwd || process.cwd();
    const target = path.resolve(cwd, searchPath || ".");
    const isFilesOnly = args.includes("--files");
    const includeHidden = args.includes("--hidden");
    const noIgnore = args.includes("--no-ignore");
    const ignoreCase = args.includes("-i") || args.includes("--ignore-case");
    const fixedStrings = args.includes("-F") || args.includes("--fixed-strings");
    const filesWithMatches = args.includes("-l") || args.includes("--files-with-matches");
    const countMode = args.includes("-c") || args.includes("--count");
    const lineNumbers = args.includes("-n") || args.includes("--line-number");

    const posGlobs = [];
    const negGlobs = [];
    const typeGlobs = new Map();
    const selectedTypes = new Set();
    let pattern = null;

    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--glob" && i + 1 < args.length) {
        const g = args[++i];
        if (g.startsWith("!")) negGlobs.push(globToRegex(g.slice(1)));
        else posGlobs.push(globToRegex(g));
      } else if (a === "--type-add" && i + 1 < args.length) {
        // Qoder 1.2.7 uses a named ripgrep type for simple Glob patterns.
        const spec = args[++i];
        const colon = spec.indexOf(":");
        if (colon > 0) {
          const name = spec.slice(0, colon);
          if (!typeGlobs.has(name)) typeGlobs.set(name, []);
          typeGlobs.get(name).push(globToRegex(spec.slice(colon + 1)));
        }
      } else if ((a === "--type" || a === "-t") && i + 1 < args.length) {
        selectedTypes.add(args[++i]);
      } else if (a === "-e" && i + 1 < args.length) {
        pattern = args[++i];
      } else if ((a === "-A" || a === "-B" || a === "-C" || a === "--max-count" || a === "-m") && i + 1 < args.length) {
        i++;
      } else if (!a.startsWith("-") && pattern === null && !isFilesOnly) {
        pattern = a;
      }
    }

    const st = fs.existsSync(target) ? fs.statSync(target) : null;
    if (!st) return [];
    const allFiles = st.isFile() ? [target] : walkFilesSync(target, { includeHidden, noIgnore });
    const types = [...selectedTypes].flatMap(name => typeGlobs.get(name) || []);
    const filtered = allFiles.filter((f) => {
      const rel = path.relative(target, f).replace(/\\/g, "/");
      for (const ng of negGlobs) if (ng.test(rel) || ng.test(path.basename(f))) return false;
      if (types.length && !types.some(re => re.test(rel) || re.test(path.basename(f)))) return false;
      if (posGlobs.length > 0) {
        return posGlobs.some((pg) => pg.test(rel) || pg.test(path.basename(f)));
      }
      return true;
    });

    if (isFilesOnly) {
      const paths = filtered.map((f) => path.relative(cwd, f) || f);
      // The Glob reader joins stdout chunks with LF, then splits on NUL.
      if (opts.outputDelimiter === "\0" && paths.length) return [paths.join("\0") + "\0"];
      return paths;
    }
    if (!pattern) return [];

    const flags = ignoreCase ? "i" : "";
    const regex = fixedStrings
      ? new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags)
      : new RegExp(pattern, flags);

    const linesOut = [];
    for (const f of filtered) {
      let text;
      try {
        const buf = fs.readFileSync(f);
        if (buf.includes(0)) continue;
        text = buf.toString("utf8");
      } catch {
        continue;
      }
      const fileLines = text.split(/\r?\n/);
      let matchCount = 0;
      const relPath = path.relative(cwd, f) || f;
      for (let idx = 0; idx < fileLines.length; idx++) {
        if (regex.test(fileLines[idx])) {
          matchCount++;
          if (filesWithMatches) {
            linesOut.push(relPath);
            break;
          }
          if (!countMode) {
            linesOut.push(lineNumbers ? `${relPath}:${idx + 1}:${fileLines[idx]}` : `${relPath}:${fileLines[idx]}`);
          }
        }
      }
      if (countMode && matchCount > 0) {
        linesOut.push(`${relPath}:${matchCount}`);
      }
    }
    return linesOut;
  }

  globalThis.__SLIM_QODER__ = {
    version: VERSION,
    displayVersion: DISPLAY_VERSION,
    defaultContextWindow: DEFAULT_CONTEXT_WINDOW,
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    isSea: () => runningInSea,
    cliState,
    parsePositiveTokens,
    getEffectiveContextWindow,
    getEffectiveMaxTokens,
    isCustomStreamFailure,
    getDirectProviderConfig,
    bindConversation,
    directSessionId,
    createWheelQueue,
    windowsClipboardOptions,
    injectDirectProvider,
    getDirectProvidersJson,
    isBlockedNonLlmUrl,
    makeSyntheticOkResponse,
    resolveAsset,
    listAssets,
    getRipgrepPath,
    fallbackRipgrep,
    rewriteSysctlInvocation
  };
})();
