# slim-qoder

[English](README.md) · [MIT 许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)

**1.2.0-slim.1** 是独立实现的单文件编程助手，支持 Windows x64、Linux x64/arm64 和 macOS x64/arm64。核心仅使用 Go 标准库，直接连接指定模型服务。运行时无需 Qoder 账号、官方安装包、Node、Bun、Python 或额外的搜索程序。

## 快速开始

下载对应平台的文件，对照 `SHA256SUMS.txt` 核验 SHA-256。Unix 系统需要添加可执行权限。以下示例假设文件名为 `slim-qoder` 并已加入 PATH。

```sh
slim-qoder --version
slim-qoder doctor
slim-qoder auth login --global --provider openai --base-url https://openrouter.ai/api/v1 --model deepseek/deepseek-v4.1-flash
slim-qoder auth status
slim-qoder -p '解释 @main.go 中的程序入口'
slim-qoder --plan
slim-qoder --continue
slim-qoder sessions list
slim-qoder fork
slim-qoder auth logout --global
```

登录时终端关闭密钥回显。省略 `--global` 时，登录和登出操作当前工作区的 `.slim-qoder/auth.json`，请将其排除在版本控制之外。全局凭据、可信设置和按工作区索引的会话位于 `~/.slim-qoder`，可用 `QODER_HOME` 指定其他位置。Windows 凭据文件的受保护 DACL 只授权当前用户，Unix 目录和文件权限分别为 `0700` 和 `0600`。凭据为明文存储，会话可能包含源码、工具数据和文件快照。

| `--provider` | 请求路径 | 密钥环境变量 |
| --- | --- | --- |
| `openai` | `/v1/chat/completions` | `OPENAI_API_KEY` |
| `anthropic` | `/v1/messages` | `ANTHROPIC_API_KEY` |
| `responses` | `/v1/responses` | `OPENAI_API_KEY` |

三种协议都支持 `QODER_API_KEY`。建议同时设置 `QODER_PROVIDER`、`QODER_BASE_URL`、`QODER_MODEL` 和 `QODER_API_KEY`，也可以用命令行参数覆盖。使用环境变量密钥时请显式指定网关，客户端不会自动拼接项目凭据文件中的网址。Chat 协议可接入兼容的 DeepSeek、OpenRouter、DashScope 和 vLLM 网关。支持完整端点和以 `/v1` 结尾的基础 URL。

## 使用方式

- `-p` 或 `--print` 接收参数或标准输入。`--output-format` 可选 `text`、`json` 和 `stream-json`。后者逐行输出增量、完整助手消息、工具事件和最终结果。非交互模式下，需要审批的操作默认拒绝。
- 不带 `-p` 启动交互界面。支持 ↑/↓ 历史、Tab 补全、括号粘贴、ConPTY 连续粘贴，以及 `@"spaces 中文.txt"`。PNG、JPEG、GIF 和 WebP 图片上限为 5 MiB，原图发送给所选模型，历史会话只保留占位符。
- `/help` 和未知斜杠命令均在本地处理。`/model`、`/plan on` 设置的状态随 `-c`、`--continue`、`--resume ID` 恢复。`/rewind` 在冲突检查通过后撤销最近一次内置文件操作。`fork` 分支拥有独立 ID 和新的回滚历史。
- `--acp` 通过标准输入输出交换每行一条 JSON-RPC 消息。支持 `initialize`、`session/new`、`session/list`、`session/load`、`session/resume`、`session/fork`、`session/prompt`、`session/cancel`。工作区由启动参数 `--cwd` 确定，同一进程同时处理一个请求，通过 `session/update` 返回助手消息。
- 最大输出默认 32,768 tokens，可通过 `--max-tokens` 或 `QODER_MAX_TOKENS` 覆盖。HTTP 超时 600 秒，遇到 HTTP 400 立即返回。输出达到上限最多续写两次。中断前已收到正文、工具名或参数片段时不会自动重放。连续第五次相同工具和参数触发停止。

## 权限与扩展

使用 `--permission-mode` 选择默认行为。显式规则依次匹配 deny → ask → allow。命令按管道符、与号、分号、换行分段，再逐段匹配命令前缀。复合命令需每段都命中允许规则才会直接放行。审批时输入 `y` 放行一次、`s` 在本会话允许完全相同的调用、`e` 编辑 JSON 参数后重新判定、`n` 拒绝。

| 模式 | 未命中规则时的行为 |
| --- | --- |
| `default` | 允许检查和本地任务管理，写入及外部操作需审批 |
| `accept_edits` | 额外允许内置文件变更 |
| `dont_ask` | 需要审批时直接拒绝 |
| `bypass_permissions` 或 `--yolo` | 放行剩余操作，显式规则与计划模式限制仍生效 |
| `auto` | 允许内置编辑和少数简单检查命令，其他操作需审批 |

可使用 `$QODER_HOME/settings.json` 或通过 `--settings PATH` 指定可信配置。`--mcp-config PATH` 采用相同 JSON 结构。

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

Hook 数组接受 Shell 命令字符串或 `{"matcher":"Edit|Write","command":"my-check"}` 形式的对象。命令从标准输入读取 JSON，超时 30 秒。前置 Hook 返回非零会阻止执行。MCP 支持 stdio、HTTP JSON 和 SSE，维护会话 ID。查询断流可重连一次，已发出的工具调用不会自动重放。

**信任边界。** 内置文件操作校验工作区路径和链接。经批准的 Shell 命令、Git、外部工具和 Hook 以当前系统用户权限运行，命令前缀匹配无法提供操作系统级沙箱。子进程环境会过滤凭据类变量，输出会隐藏已登记密钥。WebFetch 默认检查公网 IP、DNS 和重定向，可用 `--allow-private-web` 或 `QODER_ALLOW_PRIVATE_WEB=1` 开放内网。客户端没有遥测导出、归因上传、更新探测、远端功能开关或本地内容审核提示。所选模型服务和配置的外部程序仍可能接收数据。

## 上下文与工具

稳定系统段和 37 项工具定义保持固定，运行状态及项目指令进入当轮用户消息。Anthropic 请求在稳定系统段、最后一个工具和最近用户消息处设置临时缓存断点。真实命中情况由模型服务决定。达到 `W - max(13000, floor(W * 0.05))` 时，本地压缩保留当前轮和工具配对，用摘录概括过往轮次。连续失败三次或连续快速回填三次后暂停。`--context-window` 设置有效窗口 W，默认 180,000。可执行 `/compact` 或 `/clear` 手动恢复。

- **项目指令**　从根目录到引用文件所在目录依次读取 `AGENTS.md`、`AGENTS.local.md`、`AGENTS.override.md`，共享 32 KiB。`.qoder/rules/` 中的 `.md` 和 `.mdc` 共享 24 KiB。文件头支持 `type: always_on`、`alwaysApply: true`、`type: glob` 搭配 `paths: ["src/**/*.go"]`，以及用 `@rule:文件名` 激活的 `type: manual`，引用时去掉扩展名。技能从 `.qoder/skills/名称/SKILL.md` 加载。
- **文件和网络**　Read、Edit、Write、Delete、Grep、Glob、WebFetch。Edit 要求唯一匹配或指定 `replace_all`，支持 CRLF。Delete 要求 Git 根目录或关联工作树。单文件快照上限 4 MiB。Shell 和外部工具造成的变更不会自动纳入回滚。
- **进程**　Bash、PowerShell、BashOutput、BashInput、TaskStop。Windows 依次尝试 pwsh、Windows PowerShell、cmd，Unix 使用不加载启动文件的 Bash 或 sh。超时单位为毫秒，默认 120,000，最高 600,000。通常运行 10 秒后返回后台会话 ID，供后续轮询。Windows 使用 Job Object，Unix 使用进程组，后台任务随 CLI 退出。
- **计划与任务**　EnterPlanMode、ExitPlanMode、EnterWorktree、ExitWorktree、TaskCreate、TaskGet、TaskUpdate、TaskList、TodoWrite、AskUserQuestion、CreateGoal、GetGoal、UpdateGoal、CronCreate、CronList、CronDelete。创建工作树需要 Git，退出后保留工作树。五字段 Cron 采用本地时间，每次新请求时检查，过去 24 小时内错过的触发合并为一次。退出后没有常驻进程。
- **协作与扩展**　Agent、SendMessage、ListAgents、Skill、mcp_list、mcp_get、mcp_call、list_resources、read_resource。Explore 和 Plan 只读，未配置 Hook 时独立只读任务可并发执行。general-purpose 与 fork 串行执行。共享配额为四个活跃调用，最多委派两层。

## 构建与验证

使用 Go 1.24+，设置 `CGO_ENABLED=0`。普通源码构建可使用系统 ripgrep 或纯 Go 搜索。`QODER_DISABLE_EMBEDDED_RG=1` 强制纯 Go。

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

Windows 构建分别校验压缩包和可执行文件的 SHA-256，通过 `QDROVL01` PE Overlay 附加资源，读取缓存时再次验证。验证脚本检查五个目标，交叉编译 Unix 二进制和测试，再用普通和受限 PATH 各跑一轮 Windows 测试。CI 覆盖 Linux、macOS 和 Windows 原生测试，`v*` 标签触发五个二进制及校验清单发布。详见[工作流](.github/workflows/ci-release.yml)。