# slim-qoder

[English](README.md) · [Apache-2.0](LICENSE) · [Notice](NOTICE) · [补丁清单](PATCHES.md) · [第三方声明](THIRD-PARTY-NOTICES.md)

**`slim-qoder 1.2.9-slim.1`** 是直接基于上游 `@qoder-ai/qodercli` (`1.2.9`) npm 发布包（`qodercli.js`）裁剪并构建的独立 Node 24 Single Executable Application (SEA) CLI，保留上游 Apache-2.0 版权与机械工作区安全边界，彻底移除遥测、远程配置、自动更新和 Qoder Cloud / OAuth 登录门控。

## 上游 1.2.3 至 1.2.9 的变化

逐版对比 npm 发布包后，确认了以下变化。

- **1.2.3** 在权限提示中显示触发规则的来源，导出对话时增加覆盖确认。旧的 `model_max_output_tokens` 远程配置已移除。
- **1.2.4** 改进了文件编辑和 PDF 页码错误提示，增加了 `PreCompact` 钩子的指令提示。上游的 `auto_compact_threshold` 远程实验在此版本中保持关闭。
- **1.2.5** 在退出或跨项目恢复会话前提示仍在运行的后台任务。若项目切换回滚，slim-qoder 会同步恢复原会话的 `x-session-id`。
- **1.2.6** 为权限模式控制请求增加 `preservePlanMode` 和 `preserve_plan_mode` 参数。上游默认输出上限提高至 64,000 个令牌，slim-qoder 仍默认使用 131,072 个输出令牌和 500,000 个上下文令牌。
- **1.2.7** 恢复检查点前会核对文件目标与最近一次确认的写入，恢复期间也会检查文件是否变化。Git 历史处理区分本地提交与基线变动，WebSocket 压缩协商拒绝冲突的响应。纯 JS 搜索回退已支持新版 Glob 简单模式使用的命名过滤条件。
- **1.2.8** 拆分自定义提供商的首包和空闲超时，并新增企业 BYOK 超时设置。CodeMode 将 `isError: true` 的 MCP 结果作为 `mcp_business` 类型的 `ToolCallError` 抛出。Slim 仍将自定义提供商的两项默认超时设为 600 秒。
- **1.2.9** 新增按工作目录加载资源、列出技能和代理的守护进程接口。MCP 批量编辑限定在同一个文件，ACP 取消操作会同时取消排队中的请求。统计工作树变更前会检查 Git 过滤器配置。

新版流式传输单独设置响应头超时。本构建将响应头、首包和流空闲超时默认值统一为 600000 毫秒。可通过 `QODER_FIRST_PAYLOAD_TIMEOUT_MS` 和 `QODER_STREAM_IDLE_TIMEOUT_MS` 覆盖直连模型的首包和空闲计时器。输出前停流可重试，包括只收到 SSE 注释心跳的情况。HTTP 400 请求被拒绝时立即返回错误。

## 直连模型的会话标识

Anthropic Messages、OpenAI Chat Completions 和 OpenAI Responses 请求都会发送 `x-session-id`，可用于 Command Code 等要求会话标识的服务。交互模式和 `-p` 模式下，同一会话的多轮请求、工具调用、重试和 `/compact` 共用一个 ID。使用 `--resume <id>` 可沿用原 ID，新建会话或执行 `/clear` 会更换 ID。

客户端只保留可打印的 ASCII 字符，去掉首尾空白，并将 ID 限制在 256 个字符以内。没有可用 ID 时，客户端会为当前会话生成 UUID。此请求头仅在模型请求构建阶段加入。

## Windows 交互模式

通过 `clip.exe` 复制时（包括从 WSL 调用），CLI 会发送带字节顺序标记（BOM）的 UTF-16LE 文本。在 CP936 系统上复制中文无需切换代码页。

默认使用终端自身的滚动历史。要用 Windows Terminal 的滚动条查看先前的对话，请保持 `ui.useAlternateBuffer` 关闭。使用 `--alternate-buffer` 时，CLI 会先进入备用屏幕再清屏，保留点击和拖动事件，关闭无按键悬停跟踪。滚轮事件以 16 毫秒为一批合并处理，每格滚动三行，到达边界时停止。

在 cmd.exe 或 PowerShell 中设置 `ANTHROPIC_API_KEY` 或 `OPENAI_API_KEY`，直接运行 `slim-qoder` 即可进入交互模式。可选的 `*_BASE_URL` 和 `*_MODEL` 用于指定服务地址和模型。主页显示 `Direct`、提供商及模型。首次打开工作区时，请只对可信目录确认授权。未配置提供商时，程序会显示本地配置说明。

Windows ConPTY 测试使用 Python 3.12 和 `pwsh.exe`，连接本地模拟 SSE 服务，保持原始控制台代码页（包括 CP936）。测试覆盖中英文输入输出、工具结果、斜杠命令、退出和 Ctrl+C，并核对退出后的控制台模式和代码页。

## 核心特性

- **零遥测与零云端锁定**：空操作化 OTLP 日志上报、CloudEvents 指标、埋点、QCS 远程开关、自动更新检查、UMID 设备指纹以及 Qoder Cloud 登录 / BYOK 门槛，并在 `fetch` / `http` / `https` / `undici` 层拦截所有非 LLM 外发域名与路径。
- **直连 API Key 与多协议支持**：直接支持 `--base-url` / `--api-key` / `--provider`、`ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL`、`OPENAI_BASE_URL` / `OPENAI_API_KEY` / `OPENAI_MODEL` 以及 `QODER_BASE_URL` / `QODER_API_KEY` / `QODER_MODEL` / `QODER_PROVIDER`（`anthropic` / `openai` / `responses`），完整保留 Anthropic `cache_control` 断点及 SSE `unexpected EOF` / HTTP `502` 无损重试。
- **500K 上下文与 128 KiB 输出默认值**：默认 `context_window = 500000`、`max_tokens = 131072`，支持 `--context-window` / `-context-window`、`--max-tokens` / `-max-tokens` / `--max-output-tokens` 及环境变量 `QODER_CONTEXT_WINDOW`、`QODER_MAX_TOKENS` 覆盖。
- **单横杠与双横杠 CLI 兼容**：同时兼容 `-flag` 与 `--flag`（`-p`/`--print`、`-provider`/`--provider`、`-base-url`/`--base-url`、`-api-key`/`--api-key`、`-dangerously-skip-permissions`/`--dangerously-skip-permissions`、`-max-tokens`/`--max-tokens`、`-max-turns`/`--max-turns`、`-context-window`/`--context-window`、`-m`/`--model`、`-output-format`/`--output-format`）。
- **独立 SEA 运行稳定性**：将内置技能、`codemode-worker.mjs` 与 PDFium WASM（`pdfium.esm.wasm`）打包进 SEA 资源，运行时按需安全解压到 `os.tmpdir()`，为直连 API Key 模型恢复 `TaskCreate`/`TaskGet`/`TaskUpdate`/`TaskList`/`TodoWrite`、`CodeMode` 与内置 WASM PDF 读取，修复 SEA 模式下的 PDF/进程/MCP-stdio 守护进程分派，并在 macOS 极简 `PATH` 下自动解析 `/usr/sbin/sysctl`，同时提供纯 Node ripgrep 回退实现及可选内嵌 `rg.exe`。

## 快速使用

```sh
slim-qoder --version
slim-qoder --help

# Anthropic Messages 直连
ANTHROPIC_BASE_URL=https://api.anthropic.com ANTHROPIC_API_KEY=sk-ant-... \
  slim-qoder -p -dangerously-skip-permissions -output-format text "总结这个仓库"

# OpenAI Chat Completions / Responses 直连
OPENAI_BASE_URL=https://api.openai.com/v1 OPENAI_API_KEY=sk-... \
  slim-qoder -p -provider openai -m gpt-4o --max-tokens 32768 --context-window 500000 "解释入口文件"

slim-qoder -p -provider responses -m gpt-4o "列出项目入口"
```

## 构建与离线验证

需要 **Node.js 24.18+**（已在 `v24.18.0` 与 CI `24.23.0` 验证）以及 **Python 3.12+**（用于 Windows SEA PE 资源注入）。

以下命令只下载 npm 发布包。构建脚本首次解压时会核验归档的 SHA-256，并将文件放入 `.build/upstream/1.2.9/`。每次构建都会核对包版本、入口文件 SHA-256、补丁锚点唯一性和 AST 转换数量。

```sh
mkdir -p .build/upstream
npm pack @qoder-ai/qodercli@1.2.9 --ignore-scripts --pack-destination .build/upstream
```

```sh
# 1. 修补上游 qodercli.js 生成 dist/slim-qoder.cjs
npm run build:bundle

# 2. 构建独立 SEA 可执行文件 -> bin/slim-qoder.exe（及平台产物与 SHA256SUMS.txt）
npm run build

# 3. 运行离线 Mock Server 与受限 PATH 测试套件
npm test
```

在 Windows 上，可在 `npm run build` 前运行 `./scripts/fetch-rg.ps1` 将固定 SHA-256 校验的 ripgrep `16.0.0`（`rg.exe`）放入 `.build/assets/`。详细锚点改造参见 [PATCHES.md](PATCHES.md)，CI/Release 流程参见 [.github/workflows/ci-release.yml](.github/workflows/ci-release.yml)。
