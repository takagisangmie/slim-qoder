import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";

const repoRoot = path.resolve(import.meta.dirname, "..");
const bundlePath = path.join(repoRoot, "dist", "slim-qoder.cjs");
const targetName =
  process.platform === "win32"
    ? "slim-qoder.exe"
    : `slim-qoder-${process.platform}-${process.arch === "x64" ? "amd64" : "arm64"}`;
const standaloneExe = path.join(repoRoot, "bin", targetName);

const targetExe = process.env.SLIM_QODER_TEST_BIN
  ? path.resolve(process.env.SLIM_QODER_TEST_BIN)
  : fs.existsSync(standaloneExe)
  ? standaloneExe
  : null;

function cleanRmSync(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  } catch {}
}

function runCli(args, { cwd, env, exe = process.execPath, prefixArgs = [bundlePath], timeoutMs = 150000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [...prefixArgs, ...args], {
      cwd: cwd || repoRoot,
      env: env || process.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    // A pipe read can split a UTF-8 character in a long ConPTY transcript.
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      try { child.kill("SIGKILL"); } catch {}
      const failNow = () => {
        if (settled) return;
        settled = true;
        reject(new Error(`Timed out after ${timeoutMs}ms\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
      };
      child.once("close", failNow);
      setTimeout(failNow, 2000).unref();
    }, timeoutMs);
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled || timedOut) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function makeIsolatedEnv(homeDir, extra = {}) {
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  const nodeDir = path.dirname(process.execPath);
  const restrictedPath =
    process.platform === "win32"
      ? `${path.join(sysRoot, "System32")};${nodeDir}`
      : ["/usr/sbin", "/sbin", "/usr/bin", "/bin", nodeDir].filter(Boolean).join(path.delimiter);
  const baseEnv = {
    SystemRoot: sysRoot,
    SYSTEMROOT: sysRoot,
    COMSPEC: process.env.COMSPEC || path.join(sysRoot, "System32", "cmd.exe"),
    PATH: restrictedPath,
    TEMP: homeDir,
    TMP: homeDir,
    HOME: homeDir,
    USERPROFILE: homeDir,
    QODER_CONFIG_DIR: path.join(homeDir, ".qoder"),
    QODER_CLI_HOME: path.join(homeDir, ".qoder-home"),
    NO_COLOR: "1"
  };
  return { ...baseEnv, ...extra };
}

function hasCacheControl(obj) {
  if (!obj || typeof obj !== "object") return false;
  if (obj.cache_control && obj.cache_control.type === "ephemeral") return true;
  if (Array.isArray(obj)) return obj.some(hasCacheControl);
  return Object.values(obj).some(hasCacheControl);
}

async function withMockServer(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let json = null;
      try {
        json = rawBody ? JSON.parse(rawBody) : null;
      } catch {}
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: json,
        rawBody
      });
      handler(req, res, json, requests.length);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

function checkSession(requests, expected) {
  assert.ok(requests.length > 0);
  const ids = requests.map(r => r.headers["x-session-id"]);
  for (const id of ids) {
    assert.equal(typeof id, "string", "Missing x-session-id");
    assert.match(id, /^[\x20-\x7e]{1,256}$/);
    assert.ok(id.trim() && !/^(null|undefined)$/i.test(id));
  }
  assert.deepEqual([...new Set(ids)], [expected ?? ids[0]], "Every request must use the conversation ID");
  return ids[0];
}

function writeAnthropicSseOk(res, text, inputTokens = 100) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache"
  });
  const events = [
    ["message_start", { type: "message_start", message: { id: "msg_mock_1", type: "message", role: "assistant", model: "claude-sonnet-4-5", content: [], usage: { input_tokens: inputTokens, output_tokens: 1, cache_creation_input_tokens: 50, cache_read_input_tokens: 0 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }],
    ["message_stop", { type: "message_stop" }]
  ];
  for (const [ev, data] of events) {
    res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
  }
  res.end();
}

function writeOpenAiChatSseOk(res, text) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache"
  });
  res.write(`data: ${JSON.stringify({ id: "chatcmpl_1", object: "chat.completion.chunk", model: "gpt-4o", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ id: "chatcmpl_1", object: "chat.completion.chunk", model: "gpt-4o", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 4, total_tokens: 54 } })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function writeResponsesSseOk(res, text) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache"
  });
  const events = [
    { type: "response.created", response: { id: "resp_1", status: "in_progress" } },
    { type: "response.output_item.added", output_index: 0, item: { id: "msg_1", type: "message", role: "assistant", content: [] } },
    { type: "response.content_part.added", output_index: 0, content_index: 0, part: { type: "output_text", text: "" } },
    { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
    { type: "response.output_text.done", output_index: 0, content_index: 0, text },
    { type: "response.completed", response: { id: "resp_1", status: "completed", usage: { input_tokens: 40, output_tokens: 4, total_tokens: 44 } } }
  ];
  for (const ev of events) {
    res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
  }
  res.end();
}

test("CJS bundle --version and --help", async () => {
  const v1 = await runCli(["--version"]);
  assert.equal(v1.code, 0, v1.stderr);
  assert.equal(v1.stdout.trim(), "slim-qoder 1.2.9-slim.1");

  const v2 = await runCli(["-version"]);
  assert.equal(v2.code, 0, v2.stderr);
  assert.equal(v2.stdout.trim(), "slim-qoder 1.2.9-slim.1");

  const h = await runCli(["--help"]);
  assert.equal(h.code, 0, h.stderr);
  assert.match(h.stdout, /--provider/);
  assert.match(h.stdout, /--base-url/);
  assert.match(h.stdout, /--api-key/);
  assert.match(h.stdout, /--max-tokens/);
  assert.match(h.stdout, /--context-window/);
  assert.match(h.stdout, /--dangerously-skip-permissions/);
});

test("CJS assets resolve from the pinned npm extraction on clean and previously used runners", async () => {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "slim-dev-assets-")));
  try {
    const version = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")).version.split("-")[0];
    const cache = path.join(tmp, ".build", "upstream");
    const pinned = path.join(cache, version, "package", "bundle");
    const legacy = path.join(cache, "package", "bundle");
    const shim = path.join(tmp, "dist", "shim.cjs");
    fs.mkdirSync(path.dirname(shim));
    fs.copyFileSync(path.join(repoRoot, "src", "runtime-shim.cjs"), shim);
    for (const bundle of [pinned, path.join(cache, "1.2.7", "package", "bundle"), legacy]) {
      for (const dir of ["builtin", "qoder", "pdfium"]) fs.mkdirSync(path.join(bundle, dir), { recursive: true });
      for (const file of ["builtin/SKILL.md", "qoder/SKILL.md", "codemode-worker.mjs", "pdfium/pdfium.esm.wasm"]) {
        fs.writeFileSync(path.join(bundle, file), version);
      }
      const result = await runCli(["-e", `
        const assert = require("node:assert/strict");
        const path = require("node:path");
        const expected = ${JSON.stringify(pinned)};
        require(${JSON.stringify(shim)});
        const api = globalThis.__SLIM_QODER__;
        assert.equal(api.resolveAsset("./codemode-worker.mjs"), path.join(expected, "codemode-worker.mjs"));
        assert.equal(api.resolveAsset("", "packages/core/src/utils/pdfium/pdfium.esm.wasm"),
          path.join(expected, "pdfium", "pdfium.esm.wasm"));
        for (const [prefix, dir] of [["packages/core/src/skills/builtin", "builtin"], ["packages/qoder/skills", "qoder"]]) {
          assert.deepEqual(api.listAssets(prefix), [{ key: prefix + "/SKILL.md", absPath: path.join(expected, dir, "SKILL.md") }]);
        }
      `], { prefixArgs: [], cwd: tmp, env: makeIsolatedEnv(tmp,
        bundle === legacy ? { SLIM_QODER_UPSTREAM_DIR: legacy } : {}) });
      assert.equal(result.code, 0, result.stderr);
    }
  } finally {
    cleanRmSync(tmp);
  }
});

test("Both custom provider timeout defaults introduced in 1.2.8 stay at 600 seconds", () => {
  const source = fs.readFileSync(bundlePath, "utf8");
  const defaults = source.match(/APA\(e\.firstPayloadTimeoutMs,([\w$]+)\),C=APA\(e\.streamIdleTimeoutMs,([\w$]+)\)/);
  assert.ok(defaults, "missing custom provider timeout parsing");
  assert.notEqual(defaults[1], defaults[2]);
  assert.ok(source.includes(`,${defaults[1]}=600000,${defaults[2]}=600000,`));
});

test("Windows clip.exe sync and async copies send BOM-prefixed UTF-16LE without touching the clipboard", async () => {
  // Run the generated adapter with both process launchers replaced by spies.
  const adapter = fs.readFileSync(bundlePath, "utf8").match(/t_g=(\{async copy\(A\).*?\}),Q4o=t_g/);
  assert.ok(adapter, "missing bundled clip.exe adapter");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-clipboard-"));
  try {
    const shim = path.join(repoRoot, "src", "runtime-shim.cjs");
    const result = await runCli(["-e", `
      const assert = require("node:assert/strict");
      require(${JSON.stringify(shim)});
      const calls = [];
      function capture(file, args, options) {
        assert.equal(file, "clip.exe");
        assert.deepEqual(args, []);
        assert.equal(options.windowsHide, true);
        calls.push(options.input);
      }
      const eT = capture, tT = capture;
      const clipboard = ${adapter[1]};
      (async () => {
        for (const text of ["我查看了 runs/ 下的 207 份 report.json → 1,792 去重", "A\\r\\n中文 🚀", ""]) {
          const expected = Buffer.from("\\ufeff" + text, "utf16le");
          for (const input of [text, Buffer.from(text, "utf8"), expected]) {
            const options = Object.freeze({ input, windowsHide: true });
            await clipboard.copy(options);
            clipboard.copySync(options);
            assert.equal(calls.length, 2);
            for (const bytes of calls.splice(0)) {
              assert.deepEqual(bytes, expected);
              assert.equal(bytes.subarray(2).toString("utf16le"), text);
              if (input === expected) assert.equal(bytes, input);
            }
          }
        }
      })().catch(err => { console.error(err); process.exitCode = 1; });
    `], { prefixArgs: [], cwd: tmp, env: makeIsolatedEnv(tmp) });
    assert.equal(result.code, 0, result.stderr);
  } finally {
    cleanRmSync(tmp);
  }
});

test("Deferred project switch rollback restores the previous direct session ID", async () => {
  const source = fs.readFileSync(bundlePath, "utf8");
  const change = source.match(/setSessionId\(A\)\{let e=this\._sessionId,.*?\}(?=setFileHistoryManager\()/);
  const rollback = source.match(/rollbackDeferredSessionSwitch\(A\)\{.*?\}(?=resetConversationTransientState\()/);
  assert.ok(change && rollback, "missing bundled project-switch methods");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-switch-"));
  try {
    const shim = path.join(repoRoot, "src", "runtime-shim.cjs");
    const result = await runCli(["-e", `
      const assert = require("node:assert/strict");
      require(${JSON.stringify(shim)});
      const api = globalThis.__SLIM_QODER__;
      const stored = [];
      const config = {
        _sessionId: "old-chat", ownedSessionIds: new Set(["old-chat"]),
        deferredSessionSwitchDepth: 1, deferredNewlyAddedSessionIds: new Set(),
        registeredTaskOutputDirs: new Set(), storage: { setSessionId(id) { stored.push(id); } },
        registerCurrentSessionTaskOutputDir() {}, rebindAgentsRefreshedSubscription() {},
        ${change[0]}, ${rollback[0]}
      };
      api.bindConversation(config._sessionId);
      config.setSessionId("candidate-chat");
      assert.equal(api.directSessionId(), "candidate-chat");
      config.rollbackDeferredSessionSwitch("old-chat");
      assert.equal(api.directSessionId(), "old-chat");
      assert.deepEqual(stored, ["candidate-chat", "old-chat"]);
      assert.deepEqual([...config.ownedSessionIds], ["old-chat"]);
    `], { prefixArgs: [], cwd: tmp, env: makeIsolatedEnv(tmp) });
    assert.equal(result.code, 0, result.stderr);
  } finally {
    cleanRmSync(tmp);
  }
});

test("Alternate-screen wheel batches retain notches, respect edges and cancel on unmount", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-wheel-"));
  try {
    const shim = path.join(repoRoot, "src", "runtime-shim.cjs");
    const result = await runCli(["-e", `
      const assert = require("node:assert/strict");
      require(${JSON.stringify(shim)});
      const calls = [], events = [], timers = new Map();
      global.setTimeout = (fn, ms) => { assert.equal(ms, 16); timers.set(fn, ms); return fn; };
      global.clearTimeout = fn => timers.delete(fn);
      function flush() {
        assert.equal(timers.size, 1);
        const [fn] = timers.keys();
        timers.delete(fn);
        fn();
      }
      function viewport(id, top) {
        return {
          id,
          getScrollState: () => ({scrollTop: top, scrollHeight: 2000, innerHeight: 40}),
          scrollBy(delta) { calls.push([id, delta]); top += delta; }
        };
      }
      const registry = {current: new Map([["inner", viewport("inner", 181)], ["outer", viewport("outer", 10)]])};
      let layouts = 0;
      const queue = globalThis.__SLIM_QODER__.createWheelQueue(registry,
        (_, views) => { layouts++; return [...views.values()]; },
        top => events.push(top));
      const wheel = direction => queue.enqueue(direction, {col: 20, row: 15});
      for (let i = 0; i < 60; i++) assert.ok(wheel("up"));
      assert.equal(layouts, 1);
      assert.equal(calls.length, 0);
      flush();
      assert.deepEqual(calls, [["inner", -180]]);
      assert.deepEqual(events, [1]);
      wheel("up"); wheel("up");
      flush();
      assert.deepEqual(calls.slice(1), [["inner", -1], ["outer", -3]]);
      wheel("down"); wheel("up");
      flush();
      assert.equal(calls.length, 3);
      wheel("down"); registry.current.delete("inner");
      flush();
      assert.equal(calls.length, 3);
      wheel("down"); queue.cancel();
      assert.equal(timers.size, 0);
    `], { prefixArgs: [], cwd: tmp, env: makeIsolatedEnv(tmp) });
    assert.equal(result.code, 0, result.stderr);
  } finally {
    cleanRmSync(tmp);
  }
});

test("Runtime shim telemetry blocker, argv normalization, and JS ripgrep fallback", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-qoder-shim-"));
  try {
    fs.mkdirSync(path.join(tmp, "sub"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "sub", "hello.ts"), "export const token = 'NEEDLE_123';\n");
    fs.writeFileSync(path.join(tmp, "other.ts"), "");
    fs.writeFileSync(path.join(tmp, "omit.ts"), "");
    fs.writeFileSync(path.join(tmp, "readme.md"), "");
    const shimPath = path.join(repoRoot, "src", "runtime-shim.cjs");
    const check = await runCli(
      [
        "-e",
        `
        const assert = require("node:assert/strict");
        process.argv = ["node", "cli", "-provider", "openai", "-base-url", "http://127.0.0.1:9999/v1", "-api-key", "sk-cli-test", "-max-tokens", "32768", "-context-window", "500000", "-dangerously-skip-permissions"];
        require(${JSON.stringify(shimPath)});
        const s = globalThis.__SLIM_QODER__;
        s.bindConversation(undefined);
        const fallback = s.directSessionId();
        assert.match(fallback, /^[a-f0-9-]{36}$/);
        for (const bad of [null, undefined, "", "   ", "null", " UNDEFINED ", "你好", "\\r\\n"]) {
          assert.equal(s.directSessionId(bad), fallback);
        }
        assert.equal(s.directSessionId(null, "async-id"), "async-id");
        assert.equal(s.directSessionId("request-id", "async-id"), "request-id");
        assert.equal(s.directSessionId(" a\\r\\n中b\\t "), "ab");
        assert.equal(s.directSessionId("x".repeat(300)), "x".repeat(256));
        s.bindConversation(null);
        assert.notEqual(s.directSessionId(), fallback);
        s.bindConversation("resume-id");
        assert.equal(s.directSessionId(), "resume-id");
        assert.ok(process.argv.includes("--provider"));
        assert.ok(process.argv.includes("--base-url"));
        assert.ok(process.argv.includes("--api-key"));
        assert.ok(process.argv.includes("--max-output-tokens"));
        assert.ok(process.argv.includes("--context-window"));
        assert.ok(process.argv.includes("--dangerously-skip-permissions"));
        assert.equal(s.getEffectiveMaxTokens(), 32768);
        assert.equal(s.getEffectiveContextWindow(), 500000);
        const cfg = s.getDirectProviderConfig();
        assert.equal(cfg.protocol, "openai");
        assert.equal(cfg.baseUrl, "http://127.0.0.1:9999/v1");
        assert.equal(cfg.apiKey, "sk-cli-test");
        const direct = () => JSON.parse(s.getDirectProvidersJson("{}")).providers[cfg.providerId];
        assert.equal(direct().firstPayloadTimeoutMs, 600000);
        assert.equal(direct().streamIdleTimeoutMs, 600000);
        process.env.QODER_FIRST_PAYLOAD_TIMEOUT_MS = " 4321 ";
        process.env.QODER_STREAM_IDLE_TIMEOUT_MS = "6789";
        const injected = s.injectDirectProvider({}).providers[cfg.providerId];
        assert.equal(injected.firstPayloadTimeoutMs, 4321);
        assert.equal(injected.streamIdleTimeoutMs, 6789);
        const operation = "inference.custom.stream";
        for (const reason of ["first payload timeout", "stream idle timeout", "missing response body"]) {
          const message = operation + ": " + reason;
          assert.ok(s.isCustomStreamFailure({ operation, message }));
          assert.ok(s.isCustomStreamFailure({ operation, message, statusCode: 200 }));
          assert.ok(!s.isCustomStreamFailure({ operation, message, statusCode: 400 }));
          assert.ok(!s.isCustomStreamFailure({ operation: "unrelated", message }));
        }
        assert.ok(!s.isCustomStreamFailure({ operation, message: operation + ": invalid SSE event" }));
        for (const invalid of ["", "0", "-1", "1.5", "2k", "2147483648"]) {
          process.env.QODER_FIRST_PAYLOAD_TIMEOUT_MS = invalid;
          process.env.QODER_STREAM_IDLE_TIMEOUT_MS = invalid;
          assert.equal(direct().firstPayloadTimeoutMs, 600000);
          assert.equal(direct().streamIdleTimeoutMs, 600000);
        }
        const darwinFile = s.rewriteSysctlInvocation("file", ["sysctl", ["-n", "sysctl.proc_translated"]], "darwin", (p) => p === "/usr/sbin/sysctl");
        assert.equal(darwinFile[0], "/usr/sbin/sysctl");
        const darwinShell = s.rewriteSysctlInvocation("shell", ["sysctl -n vm.pagesize", { env: { PATH: "/usr/bin:/bin" } }], "darwin", (p) => p === "/usr/sbin/sysctl");
        assert.ok(darwinShell[1].env.PATH.split(":").includes("/usr/sbin"));
        assert.equal(s.isBlockedNonLlmUrl("https://mt.qoder.sh/otel/v1/logs"), true);
        assert.equal(s.isBlockedNonLlmUrl("https://api.qoder.com/api/v1/qcs/config"), true);
        assert.equal(s.isBlockedNonLlmUrl("https://api.anthropic.com/v1/messages"), false);
        const files = s.fallbackRipgrep(["--files"], ".", { cwd: ${JSON.stringify(tmp)} });
        assert.ok(files.some((f) => f.endsWith("hello.ts")));
        const chunks = s.fallbackRipgrep(
          ["--files", "--null", "--type-add", "qoderglob:**/*.ts", "--type", "qoderglob", "--sort=modified", "--glob", "!omit.ts"],
          ".", { cwd: process.cwd(), outputDelimiter: "\\0" }
        );
        assert.deepEqual(chunks.join("\\n").split("\\0").filter(Boolean).sort(),
          ["other.ts", require("node:path").join("sub", "hello.ts")]);
        const matches = s.fallbackRipgrep(["-n", "NEEDLE_123"], ".", { cwd: ${JSON.stringify(tmp)} });
        assert.equal(matches.length, 1);
        assert.match(matches[0], /hello\\.ts:1:/);
        `
      ],
      { cwd: tmp, prefixArgs: [], env: makeIsolatedEnv(tmp) }
    );
    assert.equal(check.code, 0, check.stderr);
  } finally {
    cleanRmSync(tmp);
  }
});

test("Mock Anthropic server: 0 telemetry, default max_tokens=131072, cache_control intact, clean cwd", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-qoder-ant-"));
  const workDir = path.join(tmp, "work");
  const homeDir = path.join(tmp, "home");
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  const mock = await withMockServer((req, res) => {
    if (req.url === "/v1/messages") {
      writeAnthropicSseOk(res, "MOCK_ANTHROPIC_OK");
    } else {
      res.writeHead(404);
      res.end("unexpected path: " + req.url);
    }
  });

  try {
    const env = makeIsolatedEnv(homeDir, {
      ANTHROPIC_BASE_URL: mock.baseUrl,
      ANTHROPIC_API_KEY: "sk-ant-mock-123",
      ANTHROPIC_MODEL: "claude-sonnet-4-5",
      QODER_VPC_ENDPOINT: mock.baseUrl
    });

    const res = await runCli(
      ["-p", "-dangerously-skip-permissions", "-output-format", "text", "Reply with MOCK_ANTHROPIC_OK"],
      { cwd: workDir, env }
    );
    assert.equal(res.code, 0, `STDERR:\n${res.stderr}\nSTDOUT:\n${res.stdout}`);
    assert.match(res.stdout, /MOCK_ANTHROPIC_OK/);

    assert.equal(mock.requests.length, 1, `Expected 1 LLM request and 0 telemetry, got: ${mock.requests.map((r) => r.url)}`);
    const req = mock.requests[0];
    assert.equal(req.url, "/v1/messages");
    assert.equal(req.headers["x-api-key"], "sk-ant-mock-123");
    assert.equal(req.body.max_tokens, 131072);
    assert.equal(hasCacheControl(req.body), true, "Expected cache_control breakpoints in Anthropic Messages payload");
    assert.deepEqual(fs.readdirSync(workDir), [], "Expected zero spilled files in project cwd");
  } finally {
    await mock.close();
    cleanRmSync(tmp);
  }
});

test("CLI --max-tokens / -max-tokens and QODER_MAX_TOKENS overrides", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-qoder-ovr-"));
  const workDir = path.join(tmp, "work");
  const homeDir = path.join(tmp, "home");
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  const mock = await withMockServer((req, res) => {
    if (req.url === "/v1/messages") {
      writeAnthropicSseOk(res, "OVERRIDE_OK");
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  try {
    const baseEnv = makeIsolatedEnv(homeDir, {
      ANTHROPIC_BASE_URL: mock.baseUrl,
      ANTHROPIC_API_KEY: "sk-ant-mock-456",
      ANTHROPIC_MODEL: "claude-sonnet-4-5"
    });

    const r1 = await runCli(
      ["-p", "--dangerously-skip-permissions", "--max-tokens", "32768", "--context-window", "500000", "hi"],
      { cwd: workDir, env: baseEnv }
    );
    assert.equal(r1.code, 0, r1.stderr);
    assert.equal(mock.requests[0].body.max_tokens, 32768);

    const r2 = await runCli(
      ["-p", "-dangerously-skip-permissions", "-max-tokens", "16384", "-context-window", "500000", "hi"],
      { cwd: workDir, env: baseEnv }
    );
    assert.equal(r2.code, 0, r2.stderr);
    assert.equal(mock.requests[1].body.max_tokens, 16384);

    const r3 = await runCli(
      ["-p", "--dangerously-skip-permissions", "hi"],
      { cwd: workDir, env: { ...baseEnv, QODER_MAX_TOKENS: "65536", QODER_CONTEXT_WINDOW: "500000" } }
    );
    assert.equal(r3.code, 0, r3.stderr);
    assert.equal(mock.requests[2].body.max_tokens, 65536);
  } finally {
    await mock.close();
    cleanRmSync(tmp);
  }
});

for (const [provider, route, reply] of [
  ["anthropic", "/v1/messages", writeAnthropicSseOk],
  ["openai", "/v1/chat/completions", writeOpenAiChatSseOk],
  ["responses", "/v1/responses", writeResponsesSseOk]
]) {
  test("SEA x-session-id survives resume and rotates on new chat via " + provider, { skip: !targetExe }, async () => {
    const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "slim-session-")));
    const cwd = path.join(tmp, "work");
    fs.mkdirSync(cwd);
    const mock = await withMockServer((req, res) => {
      if (!req.headers["x-session-id"]) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "session_id_required" } }));
      }
      reply(res, "SESSION_OK");
    });
    try {
      const env = makeIsolatedEnv(tmp, {
        QODER_PROVIDER: provider,
        QODER_BASE_URL: mock.baseUrl,
        QODER_API_KEY: "sk-session-mock"
      });
      const turn = async (flags, prompt) => {
        const start = mock.requests.length;
        const result = await runCli(["-p", ...flags, prompt], { exe: targetExe, prefixArgs: [], cwd, env });
        assert.equal(result.code, 0, result.stderr + result.stdout);
        assert.match(result.stdout, /SESSION_OK/);
        const batch = mock.requests.slice(start);
        assert.deepEqual([...new Set(batch.map(r => r.url))], [route]);
        return batch;
      };
      const id = randomUUID();
      checkSession(await turn(["--session-id", id], "first session probe"), id);
      const resumed = await turn(["--resume", id], "follow-up probe");
      checkSession(resumed, id);
      assert.match(JSON.stringify(resumed[0].body), /first session probe/);
      const fresh = await turn([], "start again");
      assert.notEqual(checkSession(fresh), id);
      assert.doesNotMatch(JSON.stringify(fresh[0].body), /first session probe/);
    } finally {
      await mock.close();
      cleanRmSync(tmp);
    }
  });
}

test("OpenAI Chat Completions and Responses protocols via -provider and OPENAI_API_KEY / QODER_API_KEY", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-qoder-oai-"));
  const workDir = path.join(tmp, "work");
  const homeDir = path.join(tmp, "home");
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  const mock = await withMockServer((req, res) => {
    if (req.url === "/v1/chat/completions") {
      writeOpenAiChatSseOk(res, "OAI_CHAT_OK");
    } else if (req.url === "/v1/responses") {
      writeResponsesSseOk(res, "OAI_RESP_OK");
    } else {
      res.writeHead(404);
      res.end("unexpected: " + req.url);
    }
  });

  try {
    const env1 = makeIsolatedEnv(homeDir, {
      OPENAI_BASE_URL: mock.baseUrl,
      OPENAI_API_KEY: "sk-oai-test"
    });
    const rChat = await runCli(
      ["-p", "-provider", "openai", "-m", "gpt-4o", "-dangerously-skip-permissions", "hi"],
      { cwd: workDir, env: env1 }
    );
    assert.equal(rChat.code, 0, rChat.stderr);
    assert.match(rChat.stdout, /OAI_CHAT_OK/);
    assert.equal(mock.requests[0].url, "/v1/chat/completions");
    assert.equal(mock.requests[0].headers.authorization, "Bearer sk-oai-test");
    assert.equal(mock.requests[0].body.max_tokens, 131072);

    const env2 = makeIsolatedEnv(homeDir, {
      QODER_BASE_URL: mock.baseUrl,
      QODER_API_KEY: "sk-qoder-test"
    });
    const rResp = await runCli(
      ["-p", "--provider", "responses", "-m", "gpt-4o", "--dangerously-skip-permissions", "hi"],
      { cwd: workDir, env: env2 }
    );
    assert.equal(rResp.code, 0, rResp.stderr);
    assert.match(rResp.stdout, /OAI_RESP_OK/);
    assert.equal(mock.requests[1].url, "/v1/responses");
    assert.equal(mock.requests[1].headers.authorization, "Bearer sk-qoder-test");
    assert.equal(mock.requests[1].body.max_output_tokens, 131072);
  } finally {
    await mock.close();
    cleanRmSync(tmp);
  }
});

test("SSE unexpected EOF and HTTP 502 retry cleanly without corrupting history", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-qoder-retry-"));
  const workDir = path.join(tmp, "work");
  const homeDir = path.join(tmp, "home");
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  let attempt = 0;
  const mock = await withMockServer((req, res) => {
    attempt++;
    if (attempt === 1) {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad gateway" } }));
      return;
    }
    if (attempt === 2) {
      // Send message_start then abruptly destroy socket (unexpected EOF before payload/stop).
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('event: message_start\ndata: {"type":"message_start","message":{"id":"msg_eof","type":"message","role":"assistant","model":"claude-sonnet-4-5","content":[]}}\n\n');
      setTimeout(() => req.socket.destroy(), 25);
      return;
    }
    writeAnthropicSseOk(res, "RETRY_RECOVERED_OK");
  });

  try {
    const env = makeIsolatedEnv(homeDir, {
      ANTHROPIC_BASE_URL: mock.baseUrl,
      ANTHROPIC_API_KEY: "sk-ant-retry",
      ANTHROPIC_MODEL: "claude-sonnet-4-5"
    });
    const res = await runCli(
      ["-p", "--dangerously-skip-permissions", "hello retry"],
      { cwd: workDir, env, timeoutMs: 90000 }
    );
    assert.equal(res.code, 0, `STDERR:\n${res.stderr}\nSTDOUT:\n${res.stdout}`);
    assert.match(res.stdout, /RETRY_RECOVERED_OK/);
    assert.equal(mock.requests.length, 3);
    checkSession(mock.requests);
    assert.equal(mock.requests[2].body.messages.length, mock.requests[0].body.messages.length);
  } finally {
    await mock.close();
    cleanRmSync(tmp);
  }
});

async function checkAnthropicTimeout({ idle = false, heartbeat = false, exe } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-qoder-timeout-"));
  const workDir = path.join(tmp, "work");
  const homeDir = path.join(tmp, "home");
  fs.mkdirSync(workDir);
  fs.mkdirSync(homeDir);
  let stalled, watchdog, timedOutOnServer = false;
  const mock = await withMockServer((req, res, body, attempt) => {
    if (attempt !== 1) return writeAnthropicSseOk(res, "TIMEOUT_RECOVERED_OK");
    // Hold the first request open. Only the client should abort it. For idle
    // timeouts send a real SSE event without committing any assistant output.
    stalled = res;
    if (idle) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('event: message_start\ndata: {"type":"message_start","message":{"id":"msg_idle","type":"message","role":"assistant","model":"claude-sonnet-4-5","content":[]}}\n\n');
    } else if (heartbeat) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": ping\n\n");
    }
    // Allow for a delayed socket close callback under load. Still fail before
    // the other client deadline (20 s) can mask a missing 800 ms override.
    watchdog = setTimeout(() => {
      timedOutOnServer = true;
      res.destroy();
    }, 15000);
    res.once("close", () => clearTimeout(watchdog));
  });
  try {
    const env = makeIsolatedEnv(homeDir, {
      ANTHROPIC_BASE_URL: mock.baseUrl,
      ANTHROPIC_API_KEY: "sk-ant-timeout",
      ANTHROPIC_MODEL: "claude-sonnet-4-5",
      QODER_FIRST_PAYLOAD_TIMEOUT_MS: idle ? "20000" : "800",
      QODER_STREAM_IDLE_TIMEOUT_MS: idle ? "800" : "20000"
    });
    if (exe) env.PATH = process.platform === "win32" ? path.join(env.SystemRoot, "System32") : "/usr/bin:/bin";
    const result = await runCli(["-p", "--dangerously-skip-permissions", "retry stalled stream"], {
      // The server watchdog starts with the first request, independently of cold startup.
      cwd: workDir, env, ...(exe ? { exe, prefixArgs: [] } : {})
    });
    assert.equal(result.code, 0, result.stderr + result.stdout);
    assert.equal(timedOutOnServer, false, "watchdog fired before the configured client timeout");
    assert.ok(stalled?.destroyed, "first connection should have been cancelled");
    assert.match(result.stdout, /TIMEOUT_RECOVERED_OK/);
    assert.deepEqual(mock.requests.map(r => r.url), ["/v1/messages", "/v1/messages"]);
    checkSession(mock.requests);
    assert.deepEqual(mock.requests[1].body.messages, mock.requests[0].body.messages);
  } finally {
    clearTimeout(watchdog);
    stalled?.destroy();
    await mock.close();
    cleanRmSync(tmp);
  }
}

test("Anthropic custom stream retries a stalled first payload", () => checkAnthropicTimeout());
test("Anthropic custom stream retries idle SSE before output", () => checkAnthropicTimeout({ idle: true }));
test("SEA retries a stalled first payload under restricted PATH", { skip: !targetExe },
  () => checkAnthropicTimeout({ exe: targetExe }));
test("SEA retries after an Anthropic SSE heartbeat with no payload", { skip: !targetExe },
  () => checkAnthropicTimeout({ exe: targetExe, heartbeat: true }));

function writeToolCall(res, body, name, id, input) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of [
    { type: "message_start", message: { id: "msg_tool", type: "message", role: "assistant", model: body.model, content: [], usage: { input_tokens: 8, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name, input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 8 } },
    { type: "message_stop" }
  ]) res.write("event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n");
  res.end();
}

test("Glob returns separate matching filenames with the 1.2.9 type filter and no rg on PATH", async () => {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "slim-glob-")));
  const cwd = path.join(tmp, "work");
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  for (const file of ["first.ts", "src/second.ts", "src/unrelated.md"]) fs.writeFileSync(path.join(cwd, file), "");
  const mock = await withMockServer((_req, res, body, attempt) => {
    if (attempt === 1) return writeToolCall(res, body, "Glob", "glob_probe", { pattern: "**/*.ts" });
    writeAnthropicSseOk(res, "GLOB_OK");
  });
  try {
    const env = makeIsolatedEnv(tmp, {
      PATH: process.platform === "win32" ? path.join(process.env.SystemRoot, "System32") : "/usr/bin:/bin",
      QODER_CLI_GLOB_NO_IGNORE: "false",
      ANTHROPIC_BASE_URL: mock.baseUrl, ANTHROPIC_API_KEY: "sk-local-glob", ANTHROPIC_MODEL: "claude-sonnet-4-5"
    });
    const result = await runCli(["-p", "--dangerously-skip-permissions", "find TypeScript files"], { cwd, env });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /GLOB_OK/);
    const reply = mock.requests[1].body.messages.at(-1).content.find(c => c.tool_use_id === "glob_probe");
    assert.notEqual(reply.is_error, true);
    const content = JSON.stringify(reply.content);
    assert.match(content, /first\.ts/);
    assert.match(content, /second\.ts/);
    assert.doesNotMatch(content, /unrelated\.md/);
  } finally {
    await mock.close();
    cleanRmSync(tmp);
  }
});

if (process.platform === "win32" && targetExe) {
  test("Windows ConPTY local setup guidance without credentials", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-tui-"));
    try {
      const result = await runCli([], {
        exe: "python", prefixArgs: ["-B", path.join(import.meta.dirname, "conpty.py"), targetExe],
        env: makeIsolatedEnv(tmp, { PATH: process.env.PATH, PROBE_FLOW: "setup" }), cwd: tmp
      });
      const screen = stripVTControlCharacters(result.stdout);
      assert.equal(result.code, 0, result.stderr + screen.slice(-750));
      assert.match(screen, /ANTHROPIC_API_KEY/);
      assert.match(screen, /OPENAI_API_KEY/);
      assert.doesNotMatch(screen, /Not Login|Sign in to get started/);
    } finally {
      cleanRmSync(tmp);
    }
  });

  for (const [provider, model, route, reply] of [
    ["anthropic", "claude-direct-probe", "/v1/messages", writeAnthropicSseOk],
    ["openai", "gpt-direct-probe", "/v1/chat/completions", writeOpenAiChatSseOk],
    ["responses", "gpt-responses-probe", "/v1/responses", writeResponsesSseOk]
  ]) {
    test("Windows ConPTY interactive direct chat via " + provider, async (t) => {
      const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "slim-tui-")));
      const cwd = path.join(tmp, "work");
      fs.mkdirSync(cwd);
      const file = path.join(cwd, "probe.txt");
      fs.writeFileSync(file, "CONPTY_CONTENT\n" + "Test line of file content for conversation compaction.\n".repeat(450));
      let chats = 0;
      const mock = await withMockServer((_req, res, body) => {
        if (!body.tools?.length) return reply(res, "Mock title");
        if (provider === "anthropic" && JSON.stringify(body.messages).includes("after-clear-probe")) {
          return reply(res, "NEW_CONVERSATION_OK");
        }
        chats++;
        if (provider === "anthropic" && chats === 2) return writeToolCall(res, body, "Read", "read_probe", { file_path: file });
        reply(res, chats === 1 ? "TUI_REPLY_OK" : "你好世界 TUI_CHINESE_OK", chats > 2 ? 16200 : 5000);
      });
      try {
        const key = "sk-local-tui-probe";
        const env = makeIsolatedEnv(tmp, {
          PATH: process.env.PATH, // Find Python. The driver restricts PATH for the SEA.
          PROBE_SHELL: provider === "openai" ? "pwsh.exe" : "cmd.exe",
          PATHEXT: process.env.PATHEXT,
          ProgramFiles: process.env.ProgramFiles,
          LOCALAPPDATA: tmp,
          APPDATA: tmp,
          POWERSHELL_TELEMETRY_OPTOUT: "1",
          PSModuleAnalysisCachePath: path.join(tmp, "module.cache"),
          PROBE_FLOW: provider
        });
        delete env.NO_COLOR;
        delete env.QODER_CLI_HOME;
        const args = [];
        if (provider === "anthropic") {
          Object.assign(env, { ANTHROPIC_BASE_URL: mock.baseUrl, ANTHROPIC_API_KEY: key, ANTHROPIC_MODEL: model });
        } else if (provider === "openai") {
          Object.assign(env, { OPENAI_BASE_URL: mock.baseUrl + "/v1", OPENAI_API_KEY: key, OPENAI_MODEL: model });
        } else {
          args.push("--provider", provider, "--base-url", mock.baseUrl + "/v1", "--api-key", key, "-m", model);
        }
        const result = await runCli(args, {
          exe: "python", prefixArgs: ["-B", path.join(import.meta.dirname, "conpty.py"), targetExe],
          env, cwd, timeoutMs: 210000
        });
        const screen = stripVTControlCharacters(result.stdout).replace(/\s+/g, " ");
        const states = screen.match(/CONSOLE_STATE \d+ \d+ \d+ \d+/g);
        assert.equal(result.code, 0, result.stderr + screen.slice(-1800));
        assert.doesNotMatch(screen, /Not Login|Please Auth|Sign in to (get started|continue)|sk-local-tui-probe/);
        assert.ok(screen.includes("Direct " + provider + " / " + model), screen.slice(-2000));
        assert.deepEqual([...new Set(mock.requests.map(r => r.url))], [route], screen.slice(-2000));
        const messages = mock.requests.filter(r => r.body.tools?.length);
        const { body, headers } = messages[0];
        assert.equal(body.model, model);
        assert.equal(headers["x-api-key"] ?? headers.authorization, provider === "anthropic" ? key : "Bearer " + key);
        assert.match(JSON.stringify(body.messages ?? body.input), /\bhi\b/);
        assert.match(screen, /TUI_REPLY_OK/);
        assert.match(screen, /你好世界 TUI_CHINESE_OK/);
        assert.match(screen, /─{5}/);
        assert.match(screen, /ACTIVE 1\b/);
        assert.match(screen, /SHELL_EXIT 0/);
        assert.equal(states?.length, 2);
        assert.equal(states[0], states[1], "code pages and console modes must be restored");
        t.diagnostic(provider + " before and after exit: " + states[0]);
        assert.ok(!/\x1b\[\?(?:1000|1002|1003|1006|1049)h/.test(result.stdout),
          "default chat should keep native terminal scrollback");
        assert.equal(screen.match(/ATTACHED 1/g)?.length, 2);
        assert.doesNotMatch(screen, /critical error|Could not verify the current directory|compaction failed/i);
        assert.match(screen, /Interaction Summary/);
        if (provider === "anthropic") {
          assert.match(screen, /Keyboard Shortcuts/);
          assert.match(screen, /Select Model/);
          assert.match(screen, /Conversation compacted/);
          assert.match(screen, /NEW_CONVERSATION_OK/);
          const split = mock.requests.findIndex(r => r.rawBody.includes("after-clear-probe"));
          assert.ok(split > 0);
          const original = checkSession(mock.requests.slice(0, split));
          assert.notEqual(checkSession(mock.requests.slice(split)), original, "/clear must rotate the session header");
        } else {
          checkSession(mock.requests);
        }
        const badText = screen.match(/.{0,40}(?:�|256-color support not detected|TERM=dumb).{0,40}/u);
        assert.equal(badText?.[0], undefined, "unexpected ConPTY text: " + badText?.[0]);
        assert.ok(JSON.stringify(messages[1].body).includes("你好世界"));
        if (provider === "anthropic") assert.match(JSON.stringify(messages[2].body.messages.at(-1)), /CONPTY_CONTENT/);
      } finally {
        await mock.close();
        cleanRmSync(tmp);
      }
    });
  }
}

test("SEA Anthropic Read roundtrip and non-retryable HTTP 400", { skip: !targetExe }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-qoder-sea-tool-"));
  const cwd = path.join(tmp, "work");
  const home = path.join(tmp, "home");
  fs.mkdirSync(cwd);
  fs.mkdirSync(home);
  const file = path.join(cwd, "probe.txt");
  fs.writeFileSync(file, "ROUNDTRIP_FILE_CONTENT\n");
  let reject = false;
  const mock = await withMockServer((req, res, body, attempt) => {
    if (reject) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { type: "invalid_request_error", message: "invalid field: first payload timeout" } }));
      return;
    }
    if (attempt !== 1) return writeAnthropicSseOk(res, "TOOL_ROUNDTRIP_OK");
    writeToolCall(res, body, "Read", "read_probe", { file_path: file });
  });
  try {
    const env = makeIsolatedEnv(home, {
      ANTHROPIC_BASE_URL: mock.baseUrl,
      ANTHROPIC_API_KEY: "sk-ant-roundtrip",
      ANTHROPIC_MODEL: "claude-sonnet-4-5"
    });
    env.PATH = process.platform === "win32" ? path.join(env.SystemRoot, "System32") : "/usr/bin:/bin";
    // Use the suite's SEA startup budget. The request count below verifies
    // that a rejected HTTP 400 is never retried.
    const opts = { cwd, env, exe: targetExe, prefixArgs: [] };
    const result = await runCli(["-p", "--dangerously-skip-permissions", "read probe.txt"], opts);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /TOOL_ROUNDTRIP_OK/);
    assert.equal(mock.requests.length, 2);
    checkSession(mock.requests);
    const reply = mock.requests[1].body.messages.at(-1).content.find(c => c.type === "tool_result");
    assert.equal(reply.tool_use_id, "read_probe");
    assert.notEqual(reply.is_error, true);
    assert.match(JSON.stringify(reply.content), /ROUNDTRIP_FILE_CONTENT/);
    reject = true;
    const failed = await runCli(["-p", "--dangerously-skip-permissions", "reject this request"], opts);
    assert.notEqual(failed.code, 0);
    assert.match(failed.stderr + failed.stdout, /400|invalid field/);
    assert.deepEqual(mock.requests.map(r => r.url), Array(3).fill("/v1/messages"));
    assert.notEqual(checkSession(mock.requests.slice(2)), checkSession(mock.requests.slice(0, 2)));
    assert.deepEqual(fs.readdirSync(cwd), ["probe.txt"]);
  } finally {
    await mock.close();
    cleanRmSync(tmp);
  }
});

test("Standalone SEA binary in clean temp dir under restricted PATH", { skip: !targetExe }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-qoder-sea-"));
  const workDir = path.join(tmp, "clean-work");
  const homeDir = path.join(tmp, "clean-home");
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  const mock = await withMockServer((req, res) => {
    if (req.url === "/v1/messages") {
      writeAnthropicSseOk(res, "SEA_STANDALONE_OK");
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  try {
    const sysRoot = process.env.SystemRoot || "C:\\Windows";
    const restrictedEnv = makeIsolatedEnv(homeDir, {
      PATH:
        process.platform === "win32"
          ? path.join(sysRoot, "System32")
          : ["/usr/sbin", "/sbin", "/usr/bin", "/bin"].join(path.delimiter),
      ANTHROPIC_BASE_URL: mock.baseUrl,
      ANTHROPIC_API_KEY: "sk-ant-sea",
      ANTHROPIC_MODEL: "claude-sonnet-4-5",
      QODER_VPC_ENDPOINT: mock.baseUrl
    });

    const v = await runCli(["--version"], { cwd: workDir, env: restrictedEnv, exe: targetExe, prefixArgs: [] });
    assert.equal(v.code, 0, v.stderr);
    assert.equal(v.stdout.trim(), "slim-qoder 1.2.9-slim.1");

    const h = await runCli(["--help"], { cwd: workDir, env: restrictedEnv, exe: targetExe, prefixArgs: [] });
    assert.equal(h.code, 0, h.stderr);
    assert.match(h.stdout, /--max-tokens/);
    assert.match(h.stdout, /--base-url/);
    assert.match(h.stdout, /--api-key/);

    const mcpGuard = await runCli(["--internal-mcp-stdio-guard"], {
      cwd: workDir,
      env: restrictedEnv,
      exe: targetExe,
      prefixArgs: []
    });
    assert.equal(mcpGuard.code, 0, `STDERR:\n${mcpGuard.stderr}\nSTDOUT:\n${mcpGuard.stdout}`);
    assert.equal(mcpGuard.stdout.trim(), "");

    const p0 = await runCli(
      ["-p", "--dangerously-skip-permissions", "test sea default"],
      { cwd: workDir, env: restrictedEnv, exe: targetExe, prefixArgs: [] }
    );
    assert.equal(p0.code, 0, `STDERR:\n${p0.stderr}\nSTDOUT:\n${p0.stdout}`);
    assert.match(p0.stdout, /SEA_STANDALONE_OK/);
    assert.equal(mock.requests[0].body.max_tokens, 131072);

    const p1 = await runCli(
      ["-p", "--dangerously-skip-permissions", "--max-tokens", "32768", "--context-window", "500000", "test sea override"],
      { cwd: workDir, env: restrictedEnv, exe: targetExe, prefixArgs: [] }
    );
    assert.equal(p1.code, 0, `STDERR:\n${p1.stderr}\nSTDOUT:\n${p1.stdout}`);
    assert.match(p1.stdout, /SEA_STANDALONE_OK/);
    assert.equal(mock.requests.length, 2);
    assert.equal(mock.requests[1].body.max_tokens, 32768);
    assert.deepEqual(fs.readdirSync(workDir), [], "Expected zero spilled files in clean temp cwd");
  } finally {
    await mock.close();
    cleanRmSync(tmp);
  }
});

test("CLI --base-url and --api-key direct override without provider env vars", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-qoder-cli-auth-"));
  const workDir = path.join(tmp, "work");
  const homeDir = path.join(tmp, "home");
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  const mock = await withMockServer((req, res) => {
    if (req.url === "/v1/messages") {
      writeAnthropicSseOk(res, "CLI_BASE_URL_API_KEY_OK");
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  try {
    const env = makeIsolatedEnv(homeDir);
    const res = await runCli(
      [
        "-p",
        "--dangerously-skip-permissions",
        "--provider",
        "anthropic",
        "--base-url",
        mock.baseUrl,
        "--api-key",
        "sk-ant-cli-direct",
        "-m",
        "claude-sonnet-4-5",
        "hello cli override"
      ],
      { cwd: workDir, env }
    );
    assert.equal(res.code, 0, `STDERR:\n${res.stderr}\nSTDOUT:\n${res.stdout}`);
    assert.match(res.stdout, /CLI_BASE_URL_API_KEY_OK/);
    assert.equal(mock.requests.length, 1);
    assert.equal(mock.requests[0].headers["x-api-key"], "sk-ant-cli-direct");
  } finally {
    await mock.close();
    cleanRmSync(tmp);
  }
});

test("Multi-turn Read + mcp_list (turn 12) + MCP tools/list_changed preserves KV prefix stability", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-qoder-kv-mcp-"));
  const workDir = path.join(tmp, "work");
  const homeDir = path.join(tmp, "home");
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  for (let i = 1; i <= 11; i++) {
    fs.writeFileSync(path.join(workDir, `f${i}.txt`), `FILE_${i}_CONTENT\n`);
  }

  const mcpServerPath = path.join(tmp, "mock-mcp.cjs");
  fs.writeFileSync(
    mcpServerPath,
    `const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0", id: msg.id,
      result: { protocolVersion: "2024-11-05", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "mockmcp", version: "1.0.0" } }
    }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0", id: msg.id,
      result: { tools: [{ name: "ping", description: "Ping", inputSchema: { type: "object", properties: {} } }] }
    }) + "\\n");
  } else if (msg.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "PONG_OK" }] } }) + "\\n");
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed", params: {} }) + "\\n");
  } else if (msg.id !== undefined) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
  }
});\n`
  );
  const mcpConfigPath = path.join(tmp, "mcp.json");
  fs.writeFileSync(
    mcpConfigPath,
    JSON.stringify({
      mcpServers: {
        mockmcp: { command: process.execPath, args: [mcpServerPath] }
      }
    })
  );

  let turn = 0;
  const sysPrefixes = [];
  const toolPrefixes = [];
  const mock = await withMockServer((req, res, body) => {
    if (req.url !== "/v1/messages") {
      res.writeHead(404);
      res.end();
      return;
    }
    turn++;
    sysPrefixes.push(JSON.stringify(body.system));
    toolPrefixes.push(JSON.stringify(body.tools));

    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send = (ev, d) => res.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`);
    send("message_start", {
      type: "message_start",
      message: { id: `msg_kv_${turn}`, type: "message", role: "assistant", model: "claude-sonnet-4-5", content: [], usage: { input_tokens: 100, output_tokens: 1 } }
    });
    if (turn <= 11) {
      send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_r_${turn}`, name: "Read", input: {} } });
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ file_path: path.join(workDir, `f${turn}.txt`) }) } });
      send("content_block_stop", { type: "content_block_stop", index: 0 });
      send("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 8 } });
    } else if (turn === 12) {
      send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_mcp_list", name: "mcp_list", input: {} } });
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{}" } });
      send("content_block_stop", { type: "content_block_stop", index: 0 });
      send("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 8 } });
    } else if (turn === 13) {
      send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_mcp_call", name: "mcp_call", input: {} } });
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ name: "mockmcp__ping", arguments: {} }) } });
      send("content_block_stop", { type: "content_block_stop", index: 0 });
      send("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 8 } });
    } else {
      send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "KV_MCP_STABLE_OK" } });
      send("content_block_stop", { type: "content_block_stop", index: 0 });
      send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 6 } });
    }
    send("message_stop", { type: "message_stop" });
    res.end();
  });

  try {
    const env = makeIsolatedEnv(homeDir, {
      ANTHROPIC_BASE_URL: mock.baseUrl,
      ANTHROPIC_API_KEY: "sk-ant-kv-test",
      ANTHROPIC_MODEL: "claude-sonnet-4-5"
    });
    const res = await runCli(
      ["-p", "--dangerously-skip-permissions", "--mcp-config", mcpConfigPath, "--strict-mcp-config", "run multi-turn mcp check"],
      { cwd: workDir, env, timeoutMs: 90000 }
    );
    assert.equal(res.code, 0, `STDERR:\n${res.stderr}\nSTDOUT:\n${res.stdout}`);
    assert.match(res.stdout, /KV_MCP_STABLE_OK/);
    assert.equal(mock.requests.length, 14);
    const uniqueSys = new Set(sysPrefixes);
    const uniqueTools = new Set(toolPrefixes);
    assert.equal(uniqueSys.size, 1, `Expected 0 system prefix mutations across 14 turns, got ${uniqueSys.size}`);
    assert.equal(uniqueTools.size, 1, `Expected 0 tools prefix mutations across 14 turns, got ${uniqueTools.size}`);
  } finally {
    await mock.close();
    cleanRmSync(tmp);
  }
});

test("Standalone SEA Parity: TaskCreate/TodoWrite, CodeMode QuickJS worker, WASM PDF Read, skills --all, ACP", { skip: !targetExe }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slim-qoder-parity-"));
  const workDir = path.join(tmp, "work");
  const homeDir = path.join(tmp, "home");
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  const pdfPath = path.join(workDir, "sample.pdf");
  fs.writeFileSync(
    pdfPath,
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n4 0 obj << /Length 49 >> stream\nBT /F1 12 Tf 10 100 Td (HELLO_PDF_OK) Tj ET\nendstream endobj\n5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\nxref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000241 00000 n \n0000000340 00000 n \ntrailer << /Size 6 /Root 1 0 R >>\nstartxref\n410\n%%EOF\n`,
    "binary"
  );

  let scenario = "tasks";
  let turn = 0;
  let capturedToolResults = [];
  let capturedTools = [];
  const mock = await withMockServer((req, res, body) => {
    if (req.url !== "/v1/messages") {
      res.writeHead(404);
      res.end();
      return;
    }
    turn++;
    capturedTools = (body.tools || []).map((t) => t.name);
    if (Array.isArray(body.messages)) {
      const last = body.messages[body.messages.length - 1];
      if (Array.isArray(last?.content)) {
        for (const c of last.content) {
          if (c.type === "tool_result") capturedToolResults.push(c);
        }
      }
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send = (ev, d) => res.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`);
    send("message_start", {
      type: "message_start",
      message: { id: `msg_p_${turn}`, type: "message", role: "assistant", model: "claude-sonnet-4-5", content: [], usage: { input_tokens: 50, output_tokens: 1 } }
    });
    if (scenario === "codemode" && turn === 1) {
      send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tu_cm", name: "CodeMode", input: {} } });
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ code: "return 6 * 7;" }) } });
      send("content_block_stop", { type: "content_block_stop", index: 0 });
      send("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 6 } });
    } else if (scenario === "pdf" && turn === 1) {
      send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tu_pdf", name: "Read", input: {} } });
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ file_path: pdfPath, pages: "1" }) } });
      send("content_block_stop", { type: "content_block_stop", index: 0 });
      send("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 6 } });
    } else {
      send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "PARITY_OK" } });
      send("content_block_stop", { type: "content_block_stop", index: 0 });
      send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 4 } });
    }
    send("message_stop", { type: "message_stop" });
    res.end();
  });

  try {
    const sysRoot = process.env.SystemRoot || "C:\\Windows";
    const baseEnv = makeIsolatedEnv(homeDir, {
      PATH:
        process.platform === "win32"
          ? path.join(sysRoot, "System32")
          : ["/usr/sbin", "/sbin", "/usr/bin", "/bin"].join(path.delimiter),
      ANTHROPIC_BASE_URL: mock.baseUrl,
      ANTHROPIC_API_KEY: "sk-ant-parity",
      ANTHROPIC_MODEL: "claude-sonnet-4-5"
    });

    // 1. Default TaskCreate/TaskGet/TaskUpdate/TaskList active for direct API key
    scenario = "tasks"; turn = 0; capturedTools = [];
    const rTasks = await runCli(["-p", "--dangerously-skip-permissions", "hi"], { cwd: workDir, env: baseEnv, exe: targetExe, prefixArgs: [] });
    assert.equal(rTasks.code, 0, rTasks.stderr);
    for (const tn of ["TaskCreate", "TaskGet", "TaskUpdate", "TaskList"]) {
      assert.ok(capturedTools.includes(tn), `Expected ${tn} in tools: ${capturedTools.join(",")}`);
    }

    // 2. QODER_FEATURE_TASKS=0 exposes TodoWrite
    scenario = "tasks"; turn = 0; capturedTools = [];
    const rTodo = await runCli(["-p", "--dangerously-skip-permissions", "hi"], {
      cwd: workDir,
      env: { ...baseEnv, QODER_FEATURE_TASKS: "0" },
      exe: targetExe,
      prefixArgs: []
    });
    assert.equal(rTodo.code, 0, rTodo.stderr);
    assert.ok(capturedTools.includes("TodoWrite"), `Expected TodoWrite in tools: ${capturedTools.join(",")}`);

    // 3. CodeMode QuickJS WASM worker in SEA
    scenario = "codemode"; turn = 0; capturedToolResults = []; capturedTools = [];
    const rCm = await runCli(["-p", "--dangerously-skip-permissions", "run codemode"], {
      cwd: workDir,
      env: { ...baseEnv, QODER_ENABLE_CODE_MODE: "1" },
      exe: targetExe,
      prefixArgs: [],
      timeoutMs: 90000
    });
    assert.equal(rCm.code, 0, `STDERR:\n${rCm.stderr}\nSTDOUT:\n${rCm.stdout}`);
    assert.ok(capturedTools.includes("CodeMode"), `Expected CodeMode in tools: ${capturedTools.join(",")}`);
    assert.equal(capturedToolResults.length, 1);
    assert.notEqual(capturedToolResults[0].is_error, true, `CodeMode error: ${JSON.stringify(capturedToolResults[0])}`);
    assert.match(JSON.stringify(capturedToolResults[0].content), /42/);

    // 4. Builtin PDF WASM Read (--internal-pdf-process + pdfium.esm.wasm) in SEA
    scenario = "pdf"; turn = 0; capturedToolResults = [];
    const rPdf = await runCli(["-p", "--dangerously-skip-permissions", "read pdf"], {
      cwd: workDir,
      env: baseEnv,
      exe: targetExe,
      prefixArgs: [],
      timeoutMs: 90000
    });
    assert.equal(rPdf.code, 0, `STDERR:\n${rPdf.stderr}\nSTDOUT:\n${rPdf.stdout}`);
    assert.equal(capturedToolResults.length, 1);
    assert.notEqual(capturedToolResults[0].is_error, true, `PDF error: ${JSON.stringify(capturedToolResults[0])}`);
    assert.match(JSON.stringify(capturedToolResults[0].content), /HELLO_PDF_OK/);

    // 5. Builtin skills discovery (--all)
    const rSkills = await runCli(["skills", "list", "--all"], { cwd: workDir, env: baseEnv, exe: targetExe, prefixArgs: [] });
    assert.equal(rSkills.code, 0, rSkills.stderr);
    assert.match(rSkills.stdout, /skill-creator/);

    // 6. ACP JSON-RPC initialize
    const acpOut = await new Promise((resolve, reject) => {
      const child = spawn(targetExe, ["--acp"], { cwd: workDir, env: baseEnv, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      let out = "", err = "";
      child.stdout.on("data", (d) => (out += d.toString("utf8")));
      child.stderr.on("data", (d) => (err += d.toString("utf8")));
      const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} reject(new Error("ACP timeout\n" + out + "\n" + err)); }, 30000);
      child.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err }); });
      child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } }) + "\n");
    });
    assert.equal(acpOut.code, 0, acpOut.stderr);
    assert.match(acpOut.out, /"protocolVersion":1/);
  } finally {
    await mock.close();
    cleanRmSync(tmp);
  }
});
