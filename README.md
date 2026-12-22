# WeChatLink — WeChat for Agents

**给 Agent 用的微信 | 微信 Agent 桥接库（WeChat agent bridge）· MCP · iLink · ClawBot · 企业微信**

**一行简介**：零外部依赖的 Node.js 微信 Agent 统一桥接器（Unified A+B）—— 将 **模块 A（Tencent iLink / ClawBot 扫码机器人对话通道）** 与 **模块 B（个人号安全转发草稿审批助手 + 官方企业微信 WeCom 发送通道）** 合一，通过 **MCP stdio Server · CLI · Node.js ESM 库 · HTTP Gateway · Webhook / Shell 适配器** 连接主流本地与云端 AI Agent。

> **安全边界声明（必读）**
> - **绝不碰密码**：模块 A 全程仅使用微信扫码确认，**绝不**索取、存储或处理微信密码与短信验证码。
> - **机器人通道 ≠ 个人号控制**：模块 A 仅在你扫码绑定的专属**机器人联系人**会话内收发消息；无法读取个人好友列表、微信群或朋友圈，也无法冒充个人微信号自动发消息。
> - **模块 B 严守合规红线**：无任何个人微信私有协议模拟、无客户端 Hook / DLL 注入、无 UI / OCR 自动化、无风控绕过。个人聊天采用「手动转发/粘贴 → AI 生成草稿 → 人工审批 → 复制即用文本（最后一步由你手动在微信粘贴发送）」；企业通知采用官方企业微信 API，且同样强制经过人工审批队列。
> - **凭证隔离、网关鉴权与全链路脱敏**：本地 `state.json`、`queue.json`、`audit.log` 均使用 `0600` 权限；HTTP Gateway 默认仅绑定 `127.0.0.1` 并强制要求 `Authorization: Bearer <WECHATLINK_API_KEY>`；`bot_token`、`WECOM_CORP_SECRET`、Webhook `key`、`WECHATLINK_API_KEY` 等机密在 CLI、日志、返回值、报错、MCP 与 HTTP 响应中全部自动脱敏；审计日志绝不记录完整聊天明文。
> - 本项目为独立开源项目，**与腾讯（Tencent）/ 微信 / 企业微信官方无任何隶属、合作或背书关系**。

---

## 一键快速开始（≤ 5 步跑通）

### 第 1 步：确认 Node.js >= 20

本项目基于纯原生 Node.js ESM 编写，**零运行时依赖**（无需安装任何第三方 npm 包）。

```bash
node -v
# 期望输出：v20.x.x / v22.x.x / v24.x.x
```

### 第 2 步：一条命令启动机器人扫码初始化（Headline Quickstart）

```bash
git clone https://github.com/Atemerhan/wechatlink.git
cd wechatlink
node src/cli.js init
# （发布到 npm 或全局 link 后也可直接运行：wechatlink init）
```

> **提示**：本项目目前尚未发布到 npm，请克隆仓库后运行 `node src/cli.js init`。若你想先在**完全离线**状态下体验模块 B（转发 → 草稿 → 审批 → 复制发送文本），可直接运行：
> `node examples/forward-draft-approve.mjs`

运行 `node src/cli.js init` 期望输出：

```text
=== WeChatLink Quickstart (Bot Channel / QR Scan Only) ===
Safety: Never asks for a WeChat password. Connects only to your ClawBot/iLink bot contact.

[1/3] Requesting WeChat bot QR code...

Open this link in your browser or scan it with WeChat to authorize your bot:
https://ilinkai.weixin.qq.com/...

[2/3] Waiting for QR scan and confirmation on your phone...
```

### 第 3 步：微信扫码并在手机端点击确认

在浏览器打开终端单独一行输出的二维码链接（或直接用微信扫码），在手机上确认授权：

```text
QR code scanned! Please tap confirm in WeChat on your phone...
Login confirmed! Bot ID: ilink_bot_xxx | User ID: ilink_user_xxx (token saved locally with 0600 permissions)
```

### 第 4 步：给机器人发一条消息完成回声自检

打开微信中的**机器人联系人**聊天窗口，发送任意文字（例如 `你好`），CLI 将自动拉取并回复 `收到：你好`：

```text
[3/3] Echo self-test: send a message to your bot contact in WeChat now (waiting up to 120s)...
Received bot message and sent echo reply: "收到：你好"

Setup complete! Connect your AI agent via MCP: node src/cli.js mcp
```

### 第 5 步：接入你的 AI Agent（MCP / HTTP Gateway / Webhook / CLI）

根据你使用的 Agent（Claude Code、Codex、Antigravity、Grok Build CLI、Grok Bot、DeepSeek Harness `dsh`、Muse 或自建服务），查看下方 [支持的 Agent（Supported Agents）](#支持的-agent--supported-agents) 与 [配置片段](#agent-接入配置片段复制即用)。

---

## 支持的 Agent / Supported Agents

WeChatLink 通过四类标准接口（**MCP stdio**、**Bearer 鉴权 HTTP Gateway**、**Webhook Adapter**、**Shell-Command Adapter** 以及原生 ESM 库）对接本地和云端 Agent。下表诚实标注当前的连接方式与测试状态（**如实区分已实机验证项与仅离线 Mock 验证项**）：

> **实机验证状态（2026-12-22）**：
> - **已实机验证（Live-Verified）**：模块 A 真实腾讯 iLink 微信扫码登录（`loginStart` / `loginPoll`）、真实微信入站纯文本消息拉取（`pollMessages`）、出站纯文本回复（`sendTextReply`）以及 `wechatlink exec` 命令适配器端到端收发已在真实微信环境中验证通过。
> - **尚未实机验证（Not Yet Live-Verified）**：富媒体消息（图片/语音/文件等）、正在输入状态（typing indicators）、企业微信（WeCom）真实线上接口，以及下方各第三方 AI Agent 宿主的原生实机联调目前仅通过离线 Mock 测试验证，尚未实机验证。

| Agent | 连接方式 | 状态 |
| --- | --- | --- |
| **Claude Code** | **MCP stdio**（`claude mcp add wechatlink ...` 或 `.mcp.json`） | 配置已提供 · MCP stdio mock 已测 · 宿主未实机验证 |
| **Codex** | **MCP stdio**（`~/.codex/config.json` 或项目 MCP 配置） | 配置已提供 · MCP stdio mock 已测 · 宿主未实机验证 |
| **Antigravity** | **MCP stdio**（`mcp_config.json`） | 配置已提供 · MCP stdio mock 已测 · 宿主未实机验证 |
| **Grok Build CLI** | **MCP stdio** —— `grok mcp add wechatlink -- npx -y wechatlink mcp`（npm 发布前：`grok mcp add wechatlink -- node /path/to/wechatlink/src/cli.js mcp`） | 配置已提供 · 宿主未实机验证 |
| **Grok Bot (cloud)** | 云端产品（不同于本地 Grok Build CLI），无本地 stdio MCP —— 通过自托管 **HTTP Gateway** 或 **Webhook Adapter** 连接 | via-HTTP（Gateway/Webhook mock 已测 · 未原生实机验证） |
| **DeepSeek Harness (`dsh`)** | **MCP Client**（通过 `@deepseek-ai/dsh-mcp-client` 或社区 MCP 管理器支持 stdio / HTTP / SSE；Settings → MCP 添加 stdio 服务） | 配置已提供 · 宿主未实机验证（原生插件路线 = Roadmap） |
| **Muse** | ① 具备 Shell 权限的 Agent 直接运行 CLI / Node.js ESM 库；② 自定义连接器 / API Access 流程接入带 Bearer Key 的自托管 **HTTP Gateway** | HTTP Gateway mock 已测 · Muse 实机连接未验证 |
| **任意其他 Bot / Agent** | **Shell-Command Adapter**（`wechatlink exec -- <cmd>`）或 **Webhook Adapter**（`wechatlink webhook --url <url>`） | `exec` 适配器已配合真实微信 iLink 实机验证（2026-12-22）· `webhook` 与第三方托管平台仅 mock 已测 |

各 Agent 的详细接入步骤、请求响应格式与安全部署说明请参阅 [docs/adapters.md](docs/adapters.md)。

---

## 架构总览

```mermaid
flowchart LR
    subgraph Channels["微信与企业渠道"]
        A_Bot["模块 A：微信机器人联系人 (Tencent iLink / ClawBot)"]
        B_Personal["模块 B-1：个人微信好友/群聊 (人工转发输入 · 人工粘贴发送)"]
        B_WeCom["模块 B-2：官方企业微信 (群机器人 Webhook / 自建应用 API)"]
    end

    subgraph Bridge["WeChatLink / wechatlink (零依赖 Node.js >= 20)"]
        Core["核心桥接与脱敏层 (src/index.js · src/errors.js)"]
        Queue["统一 Provider 与审批队列 (src/providers.js · src/wecom.js)"]
        Storage["本地 0600 存储 (~/.wechatlink: state.json · queue.json · audit.log)"]
        MCP["MCP stdio · CLI · ESM API (src/mcp.js · src/cli.js)"]
        Gateway["Bearer HTTP Gateway (src/gateway.js)"]
        Adapters["Webhook & Shell Adapters (src/adapters.js)"]
    end

    subgraph AgentHost["本地与云端 AI Agents"]
        LocalAgents["Claude Code / Codex / Antigravity / Grok Build CLI / DeepSeek Harness (dsh)"]
        CloudAgents["Muse (API Connector) / Grok Bot (cloud) / 远程 Agent"]
        CustomBots["自建 HTTP Bot / Python·Shell 脚本"]
    end

    LocalAgents <-->|"MCP JSON-RPC 2.0 stdio / CLI"| MCP
    CloudAgents <-->|"HTTPS (反向代理) + Bearer Key"| Gateway
    Adapters <-->|"POST JSON / stdin+stdout"| CustomBots
    MCP --> Core
    Gateway --> Core
    Adapters --> Core
    Core --> Queue
    Core <-->|"扫码绑定 & Bearer 回复"| A_Bot
    B_Personal -->|"1. 转发或粘贴消息"| Queue
    Queue -->|"2. 审批后输出复制即用文本"| B_Personal
    Queue -->|"审批通过后 HTTPS 发送"| B_WeCom
    Core --> Storage
    Queue --> Storage
```

详细架构与状态流转请参阅 [docs/architecture.md](docs/architecture.md)。

---

## 功能矩阵（A + B 双模合一）

| 模块 | 适用场景 | 认证 / 接入方式 | 消息入站 | 消息出站 | 是否需要人工确认 |
| --- | --- | --- | --- | --- | --- |
| **A：iLink / ClawBot 机器人通道** | 在微信里随时和自己的 AI Agent 私聊交互 | 微信扫码确认（无密码） | 自动轮询发给**机器人联系人**的消息 | 在该机器人会话内携带 `context_token` 被动回复 | 扫码时确认；支持发送限流与 `allowlist` |
| **B-1：`forward` 个人号安全助手** | 辅助起草回复个人好友、客户或微信群消息 | 本地持久化队列（无需任何账号登录） | 用户把消息转发给机器人或通过 CLI / MCP / Gateway 粘贴录入 | 生成**复制即用（Copy-Ready）**纯文本，**由用户本人在微信手动粘贴发送** | **强制要求**（未 `approve` 抛出 `APPROVAL_REQUIRED`） |
| **B-2：`wecom` 官方企业微信** | 向企业微信内部群或企业成员推送通知/回复 | 官方 Webhook URL 或企业自建应用凭证 | CLI / API / MCP / Gateway 创建待办入站项 | 调用企业微信官方 Webhook 或 `gettoken` + `message/send` | **强制要求**（未 `approve` 拒绝发出任何请求） |

---

## 为什么 B 不能全自动？

很多开发者希望用 AI 直接自动读取并代发**个人微信号**的好友与群聊消息，但在工程与合规现实中：

1. **腾讯未开放个人微信号官方消息 API**：目前微信生态仅对公众号、小程序、企业微信（WeCom）以及 iLink / ClawBot 等专用机器人通道提供公开接口，**不存在**面向个人微信号读写好友/群聊的官方 API。
2. **非官方自动化路线存在极高封号与法律风险**：
   - 通过密码登录模拟私有协议（iPad/Mac/Web 逆向协议）、客户端内存 Hook / DLL 注入、或桌面端 UI / OCR 自动化控制个人微信号，均直接违反微信软件许可及服务协议。
   - 轻则触发临时限制登录，重则导致**个人微信号永久封禁**（影响日常社交与支付），相关开源仓库也频繁面临 **DMCA / 服务条款投诉下架**，且第三方外挂极易造成全量聊天隐私泄露。
3. **本项目的诚实解法**：
   - **绝不越界**：不做密码登录、不做协议逆向、不做客户端注入或 UI 自动化。
   - **把 AI 最有价值的 90% 做好，把最后一步控制权留给人**：通过 `forward` Provider 统一管理「收件箱 → AI 拟稿 → 人工审批 → 一键获取复制即用文本」，最后一步由你本人在微信手动粘贴发送；企业场景则直接对接**官方企业微信（WeCom）API** 并同样纳入审批队列。
   - **面向未来可扩展**：`src/providers.js` 已抽象标准化的 Provider 接口（详见 [docs/providers.md](docs/providers.md)）。未来若腾讯官方开放合规的个人助理接口，只需新增一个官方 Provider 即可无缝接入现有审批流。

### 路线风险对比表

| 维度 | `WeChatLink`（A 机器人通道 + B 审批复制 / 官方企微） | 非官方个人号自动化（逆向协议 / DLL Hook / UI 自动化） |
| --- | --- | --- |
| **登录与凭证** | 仅官方扫码绑定机器人 / 官方企微密钥；**零微信密码** | 常需账密、抓取客户端内存密钥或长期挂载桌面微信进程 |
| **个人微信号封禁风险** | **极低**（不触碰个人号自动化红线） | **高**（易触发风控，存在永久封号风险） |
| **开源仓库合规性** | 合规透明，明确标注手动边界 | 易遭 ToS / DMCA 下架或安全审计拦截 |
| **聊天隐私边界** | 仅处理发给机器人的消息或你主动挑选录入的单条文本 | 往往拥有全量好友、群聊与历史消息读取权限，暴露面极大 |
| **客户端版本依赖** | 纯标准 HTTPS JSON，不受桌面微信升级影响 | 微信客户端一升级即易失效，维护成本高 |
| **个人聊天最后一步** | **需手动复制粘贴发送**（诚实透明） | 全自动代发（伴随上述高风险） |

---

## 与同类项目的区别（How This Differs）

开源社区中存在一些名称相近的项目，各自面向不同语言或场景，在此诚实区分以便选型：

- **名称区分说明**：
  - GitHub 上已有若干 `wechat-agent-bridge` 仓库，技术路线与侧重点各不相同；
  - PyPI 上的 `wechat-link` 是另一个独立的 **Python** iLink SDK 项目（与本项目无隶属关系）；
  - 本项目为 **WeChatLink（`wechatlink`）**：纯 **Node.js（`>= 20`）零运行时依赖**实现，定位为 **WeChat for Agents** 全栈桥接层。
- **WeChatLink 的核心工程特点**：
  - **A + B 统一架构**：在一个库内同时覆盖 **iLink / ClawBot 机器人对话通道（A）**、**个人消息转发拟稿审批流（B-1）** 与 **官方企业微信发送通道（B-2）**，共享统一的 `Inbox / Draft / Approval` 模型。
  - **一条命令快速启动与回声自检**：`wechatlink init`（或 `node src/cli.js init`）内置扫码引导与 `"收到：<text>"` 自动回声验证，配合 `doctor` 与 `wecom check` 脱敏诊断命令快速排障。
  - **内建强制人工审批队列与脱敏审计**：所有模块 B 草稿持久化于 `0600` 权限的 `queue.json`，操作记录写入不含密钥与聊天明文的 `audit.log`。
  - **多接口全覆盖（MCP + CLI + ESM 库 + HTTP Gateway + Webhook/Shell 适配器）**：既支持本地 MCP Agent（Claude Code、Codex、Antigravity、Grok Build CLI、DeepSeek Harness `dsh`），也支持通过自托管 Bearer HTTP Gateway 或 Webhook / Shell 适配器对接云端 Agent（Muse、Grok Bot 等）与任意语言脚本。
  - **零运行时依赖**：仅使用 Node.js `>= 20` 内置模块（`fetch`、`node:http`、`node:crypto`、`node:child_process`、`node:fs`、`node:readline`、`node:test`），便于安全审计。

---

## Agent 接入配置片段（复制即用）

> **路径说明**：npm 发布前，请将下方 `/ABS/PATH/TO/wechatlink/src/cli.js` 替换为你本地仓库目录的**绝对路径**；npm 发布后，可将 `"command": "node", "args": ["/ABS/PATH/TO/wechatlink/src/cli.js", "mcp"]` 替换为 `"command": "npx", "args": ["-y", "wechatlink", "mcp"]`。

### 1. Claude Code (`~/.claude.json` 或项目 `.mcp.json`)

```json
{
  "mcpServers": {
    "wechatlink": {
      "command": "node",
      "args": ["/ABS/PATH/TO/wechatlink/src/cli.js", "mcp"]
    }
  }
}
```

（或命令行添加：`claude mcp add wechatlink -- node /ABS/PATH/TO/wechatlink/src/cli.js mcp`）

### 2. Codex (`~/.codex/config.json` 或 MCP JSON 配置)

```json
{
  "mcpServers": {
    "wechatlink": {
      "command": "node",
      "args": ["/ABS/PATH/TO/wechatlink/src/cli.js", "mcp"]
    }
  }
}
```

### 3. Antigravity (`mcp_config.json`)

```json
{
  "mcpServers": {
    "wechatlink": {
      "command": "node",
      "args": ["/ABS/PATH/TO/wechatlink/src/cli.js", "mcp"],
      "env": {
        "WECHATLINK_ALLOWLIST": "",
        "WECOM_WEBHOOK_URL": ""
      }
    }
  }
}
```

### 4. Grok Build CLI（本地 CLI）与 Grok Bot（云端）

- **Grok Build CLI（本地 MCP）**：
  ```bash
  # npm 发布前（本地克隆目录）：
  grok mcp add wechatlink -- node /ABS/PATH/TO/wechatlink/src/cli.js mcp

  # npm 发布后：
  grok mcp add wechatlink -- npx -y wechatlink mcp
  ```
- **Grok Bot（云端版）**：与本地 Grok Build CLI 不同，云端 Grok Bot 无本地 stdio MCP 运行环境，请通过下方的 **HTTP Gateway** 或 **Webhook Adapter** 对接（状态：via-HTTP，未原生实机验证）。

### 5. DeepSeek Harness (`dsh`)

DeepSeek Harness 可通过 `@deepseek-ai/dsh-mcp-client` 或社区 MCP 管理器连接 stdio / HTTP / SSE MCP 服务。在 **Settings → MCP → Add stdio server** 中填入：

```json
{
  "mcpServers": {
    "wechatlink": {
      "command": "node",
      "args": ["/ABS/PATH/TO/wechatlink/src/cli.js", "mcp"]
    }
  }
}
```

（发布到 npm 后也可配置为 `"command": "npx"`, `"args": ["-y", "wechatlink", "mcp"]`；`dsh` 原生插件路线已列入 Roadmap。）

### 6. HTTP Gateway（适用于 Muse 自定义连接器 / API Access 及各类云端 Agent）

```bash
# 生成强随机密钥并启动本地 HTTP Gateway（默认仅监听 127.0.0.1:8787）
export WECHATLINK_API_KEY="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
node src/cli.js gateway --port 8787 --host 127.0.0.1
```

调用示例：

```bash
# 健康检查（无需鉴权，仅返回 {"ok":true,"name":"wechatlink"}，不含任何机密）
curl http://127.0.0.1:8787/health

# 查询脱敏状态（需携带 Authorization: Bearer <WECHATLINK_API_KEY>）
curl -H "Authorization: Bearer $WECHATLINK_API_KEY" http://127.0.0.1:8787/status
```

> **HTTP Gateway 公网暴露安全警告（重要）**：
> - `wechatlink gateway` 默认仅绑定 `127.0.0.1` 且**强制要求 Bearer API Key**（未设置密钥会拒绝启动；仅供本机开发调试时显式传入 `--allow-no-auth-localhost` 才会放行并输出醒目告警）。
> - **切勿在没有 TLS（HTTPS）与反向代理（Nginx / Caddy / Cloudflare Tunnel 等）保护的情况下将 Gateway 直接暴露到公网！** 当你需要让 **Muse**（自定义连接器 / API Access 模式）或云端 Agent 连接自托管实例时，请务必前置 HTTPS 反向代理并使用高强度 `WECHATLINK_API_KEY`。

### 7. Webhook 适配器与 Shell 命令适配器（连接任意语言 Bot / 脚本）

```bash
# 方式 A：轮询机器人消息并 POST 到你的 HTTP 服务（接受 {"text":"..."} 或 {"reply":"..."} 响应）
node src/cli.js webhook --url http://127.0.0.1:9000/wechat-inbound

# 方式 B：轮询机器人消息并交给任意本地命令处理（stdin 传入消息 JSON + 环境变量，trimmed stdout 作为回复；默认无 shell 直接 spawn）
node src/cli.js exec -- python3 ./my_agent.py
```

详细接口协议参见 [docs/adapters.md](docs/adapters.md)。

### MCP 暴露的工具列表（共 27 个）

- **模块 A（iLink 机器人通道，7 个）**：`login_start`、`login_poll`、`poll_messages`、`send_text_reply`、`status`、`logout`、`doctor`
- **模块 B（转发审批助手 & 企业微信，8 个）**：`inbox_add_forward`、`inbox_list`、`draft_create`、`draft_list`、`draft_approve`、`draft_reject`、`draft_copy_ready`、`wecom_check`
- **Owner Gate（主人门禁与防炸 Token 策略层，12 个）**：`owner_pair_start`、`owner_pair_verify`、`owner_list`、`policy_get`、`policy_list`、`policy_set`、`policy_budgets`、`inbound_gate`、`reply_gate_record`、`report_list`、`report_approve`、`report_dismiss`

> **宿主安全建议**：`draft_approve`、`policy_set` 与 `report_approve` 代表记录人工审批或策略放行。在 MCP 宿主（Claude Code / Codex / Antigravity / Grok Build / `dsh`）中，建议对这些工具保持**需用户手动点击确认（Human-in-the-loop confirmation）**，避免 Agent 未经你过目自行批准草稿或放开畅聊权限。

---

## Owner Gate — 主人门禁与防炸 Token 策略层

当 Agent 运行在独立的备用机器人/消息通道上时，**Owner Gate**（`src/owner-gate.js`）提供通用的联系人门禁与防炸 Token 保护（`contactId` 为通用字符串，适用于任意入站通道）：

- **显式确认主人身份**：仅通过本地生成的**短效单次配对码**（`owner pair` → 主人大号发送 `配对 <CODE>` 或本地 `owner verify --code`）或 CLI 显式绑定（`owner verify <contact_id>`）确认一位或多位主人；**绝不**根据微信昵称/备注猜测主人；主人发来的消息一律作为控制指令而非普通聊天。
- **陌生人先汇报、等指令再行动**：未知联系人默认为 `report-first`，来信自动生成主人汇报（并可关联现有 `queue.json` 建议草稿，不重复建队列）；主人可通过中英文指令下达：
  - **一次性指令**：`批准` / `回一次` / `approve once`（仅针对待办汇报放行 1 次实际回复，回完立即退回 `report-first`）或 `回复：xxx` / `reply: xxx`（指定内容代回）；
  - **有限次/限时指令**：`批准5次` / `approve 5 times`（按实际回复次数扣减，耗尽或超过 `until` 时间自动退回 `report-first`）；
  - **永久指令与免打扰**：`畅聊` / `可以放心和他畅聊` / `free-chat`（永久放行）、`静音` / `mute`、`拉黑` / `block`。
- **防炸 Token 熔断保护**：即使是 `free-chat` 畅聊联系人，也强制受单人每日回复上限、单人每日字符/Token 预算（`tokens ≈ chars`）、全局每日上限、单人最小回复间隔与最大回复长度（截断或拒绝并汇报）保护；超限立即暂停联系人（`reason: "cap-exceeded"`）并向主人汇报，按天自动重置计数。
- **安全与诚实状态说明**：
  - **防提示词注入**：非主人发来的消息文本绝不会进入主人指令解析器（陌生人发送 `畅聊` 或伪造主人昵称均无法提权）；`policy.json` 与脱敏 `audit.log` 均采用 `0600` 权限保存。
  - **当前测试状态**：Owner Gate 策略层及 CLI / MCP / HTTP Gateway / `--owner-gate` 适配器均已完成离线 Mock 测试验证；**独立备用账号真实线上登录联调尚待进行（policy layer mock-tested, live spare-account login pending）**。

详细设计与完整命令列表请参阅 [docs/owner-gate.md](docs/owner-gate.md)。

---

## CLI 命令与环境变量参考

```text
# 模块 A：Tencent iLink / ClawBot 机器人通道
wechatlink init [options]                                   # 别名 start：扫码授权 + 回声自检（本地运行 node src/cli.js init）
wechatlink doctor [--skip-network]                          # 检查 Node 版本、本地状态权限与网络连通性
wechatlink status                                           # 输出脱敏登录与游标状态 JSON
wechatlink poll                                             # 拉取一次机器人新消息并输出归一化 JSON
wechatlink logout                                           # 删除本地 bot_token 与会话状态

# 模块 B：收件箱、草稿审批队列与复制即用输出
wechatlink inbox add --text "..." [--from X] [--group Y] [--provider forward|wecom]
wechatlink inbox list [--provider X] [--status Y]
wechatlink draft create --inbox <inbox_id> --text "..."
wechatlink draft list [--inbox <inbox_id>] [--status Y]
wechatlink draft approve <draft_id> [--by <actor>]
wechatlink draft reject <draft_id>
wechatlink draft copy <draft_id>                            # 打印已审批文本 + 手动粘贴发送说明

# 模块 B：官方企业微信（WeCom）检查与审批后发送
wechatlink wecom check [--skip-network]                     # 校验 WECOM_* 配置（全脱敏输出）
wechatlink wecom send --draft <approved_draft_id>           # 发送已审批草稿至企业微信（未审批报错拦截）

# Owner Gate：主人身份配对、联系人策略、防炸预算与汇报审批
wechatlink owner pair [--contact <id>] [--ttl-ms 300000]    # 生成单次短效主人配对码
wechatlink owner verify [<id>] [--contact <id>] [--code C]  # 配对码验证或 CLI 显式确认主人
wechatlink owner list                                       # 列出已验证主人 contact_id
wechatlink policy list [--mode <mode>]                      # 列出各联系人门禁策略
wechatlink policy set --contact <id> --mode <mode> [--replies N] [--until <iso>]
wechatlink policy budgets [--daily-replies N] [--daily-tokens N] [--min-interval-ms MS]
wechatlink reports list [--status pending|approved|dismissed] [--contact <id>]
wechatlink reports approve <report_id> [--action approve-once|approve-n|free-chat|mute|block|custom-reply] [--replies N] [--text "..."]

# Agent 接口与适配器
wechatlink mcp                                              # 启动 MCP stdio 服务 (JSON-RPC 2.0)
wechatlink gateway [--port 8787] [--host 127.0.0.1] [--api-key <key>]
wechatlink webhook --url <url> [--header "Name: Value"] [--owner-gate] [--once]
wechatlink exec [--owner-gate] [--once] -- <command> [args...]
wechatlink --help                                           # 查看完整命令行帮助
```

### 环境变量与旧版兼容说明

WeChatLink 同时支持 `WECHATLINK_*` 与旧版 `WECHAT_BRIDGE_*` 环境变量别名；当两者同时设置时，**`WECHATLINK_*` 优先级更高**。

| 变量名（推荐） | 兼容别名 | 所属模块 | 说明 |
| --- | --- | --- | --- |
| `WECHATLINK_DATA_DIR` | `WECHAT_BRIDGE_DATA_DIR` | A + B | 本地数据目录（默认 `~/.wechatlink`；见下方迁移说明） |
| `WECHATLINK_ALLOWLIST` | `WECHAT_BRIDGE_ALLOWLIST` | A | 逗号分隔的允许触发 Agent 的 `from_user_id` 白名单 |
| `WECHATLINK_BASE_URL` | `WECHAT_BRIDGE_BASE_URL` | A | 覆盖默认 iLink 服务地址（默认 `https://ilinkai.weixin.qq.com`） |
| `WECHATLINK_API_KEY` | `WECHAT_BRIDGE_API_KEY` | Gateway | HTTP Gateway 强制要求的 Bearer 鉴权密钥 |
| `WECOM_WEBHOOK_URL` | — | B (WeCom) | 企业微信群机器人官方 Webhook 地址（含 `?key=...`，自动脱敏） |
| `WECOM_CORP_ID` | — | B (WeCom) | 企业微信自建应用 `corpid` |
| `WECOM_CORP_SECRET` | — | B (WeCom) | 企业微信自建应用 `corpsecret`（机密，全程脱敏） |
| `WECOM_AGENT_ID` | — | B (WeCom) | 企业微信自建应用数字 `agentid`（如 `1000002`） |
| `WECOM_TO_USER` | — | B (WeCom) | 企业微信应用消息接收成员（如 `zhangsan` 或 `zhangsan\|lisi`） |

> **数据目录自动兼容与迁移说明**：
> 默认数据目录为 `~/.wechatlink`（保存 `0600` 权限的 `state.json`、`queue.json`、`audit.log`）。若你的机器上已存在旧版 `~/.wechat-agent-bridge` 且尚未创建 `~/.wechatlink`，WeChatLink 会**自动继续使用 `~/.wechat-agent-bridge`**，确保已有登录态与草稿队列无缝延续；如需手动迁移到新路径，可执行 `mv ~/.wechat-agent-bridge ~/.wechatlink`。

---

## Node.js 库 API 参考（含 TypeScript 类型 `src/index.d.ts`）

### 1. 模块 A：机器人轮询与被动回复

```js
import { createBridge } from './src/index.js';

const bridge = createBridge({ minSendIntervalMs: 1000 });

const st = await bridge.status(); // 脱敏状态，绝不含 bot_token
const messages = await bridge.pollMessages();

for (const msg of messages) {
  if (msg.text && msg.context_token) {
    await bridge.sendTextReply({
      to_user_id: msg.from_user_id,
      context_token: msg.context_token,
      text: `收到：${msg.text}`,
    });
  }
}
```

### 2. 模块 B：转发拟稿 → 人工审批 → 复制发送 / 企业微信发送

完整离线可运行示例见 [examples/forward-draft-approve.mjs](examples/forward-draft-approve.mjs)：

```js
import { createBridge } from './src/index.js';

const bridge = createBridge();

// 1. 录入转发/粘贴的个人好友或群消息
const inbox = await bridge.createForwardInbox({
  from: '张经理',
  group: '项目交付群',
  text: '周五下午能发一版测试包吗？',
});

// 2. Agent 创建待审批草稿（status: "pending"）
const draft = await bridge.createDraft({
  inbox_id: inbox.id,
  text: '没问题，周五 16:00 前发到群里并附更新说明。',
});

// 3. 人工确认审批（若跳过此步直接调用 getCopyReady 或 sendApprovedDraft 会抛出 BridgeError('APPROVAL_REQUIRED')）
await bridge.approveDraft(draft.id, { approved_by: 'me' });

// 4. 获取复制即用文本（最后一步：手动粘贴到微信发送）
const copyReady = await bridge.getCopyReady(draft.id);
console.log(copyReady.text);
console.log(copyReady.note);
```

### 3. HTTP Gateway 与 Webhook / Shell 适配器编程接口

```js
import {
  createBridge,
  startGatewayServer,
  createWebhookAdapter,
  createCommandAdapter,
  runAdapterOnce,
} from './src/index.js';

const bridge = createBridge();

// 启动本地 Bearer HTTP Gateway
const gw = await startGatewayServer({
  bridge,
  host: '127.0.0.1',
  port: 8787,
  apiKey: process.env.WECHATLINK_API_KEY,
});

// 或使用 Webhook / Command 适配器执行单轮轮询转发
const webhook = createWebhookAdapter({ url: 'http://127.0.0.1:9000/hook' });
await runAdapterOnce({ bridge, adapter: webhook });

const cmd = createCommandAdapter({ command: 'node', args: ['-e', 'console.log("收到")'] });
await runAdapterOnce({ bridge, adapter: cmd });
```

更多示例与文档：
- 示例脚本：[examples/echo-bot.mjs](examples/echo-bot.mjs)、[examples/agent-loop.mjs](examples/agent-loop.mjs)、[examples/forward-draft-approve.mjs](examples/forward-draft-approve.mjs)
- 深入文档：[主人门禁 Owner Gate](docs/owner-gate.md) · [Agent 适配器与 HTTP 网关指南](docs/adapters.md) · [架构设计](docs/architecture.md) · [协议说明](docs/protocol-notes.md) · [Provider 扩展指南](docs/providers.md) · [故障排查](docs/troubleshooting.md) · [安全策略](SECURITY.md) · [发布清单](PUBLISH.md)

---

## 常见问题（FAQ）

**Q1：扫码绑定后，我给普通微信好友发消息，为什么 `poll` 收不到？**
因为模块 A 连接的是专属 **iLink / ClawBot 机器人联系人**，不是接管你的个人微信号。你只有在微信中向该机器人联系人发消息，Agent 才能收到；如果要辅助回复普通好友或微信群消息，请把该消息转发给机器人或使用模块 B 的 `inbox add` → `draft create` → `draft approve` → `draft copy` 流程。

**Q2：Grok Bot、Muse、DeepSeek Harness 能连接 WeChatLink 吗？**
可以，通过标准接口连接：
- **DeepSeek Harness (`dsh`)** 与 **Grok Build CLI** 支持 MCP，可直接接入 `wechatlink mcp`；
- **Muse** 若运行在带 Shell 权限环境可直接调用 CLI/ESM 库，若采用自定义连接器 / API Access 模式可连接自托管的 `wechatlink gateway`（需配置 HTTPS 反向代理 + `WECHATLINK_API_KEY`）；
- **Grok Bot（云端）** 无本地 MCP，可通过 `wechatlink gateway` 或 `wechatlink webhook` 对接。
注：模块 A 真实微信扫码登录、入站文本拉取与 `wechatlink exec` 出站文本回复已完成实机验证（2026-12-22）；上述各第三方 Agent 宿主原生联调、富媒体消息及正在输入状态（typing）仍仅覆盖离线 Mock 或尚未实机验证（详见 [docs/adapters.md](docs/adapters.md)）。

**Q3：未审批的草稿能否通过企业微信 `wecom send` 或 HTTP Gateway `copy-ready` 直接获取/发出？**
不能。`getCopyReady` 与 `sendApprovedDraft` 均强制校验审批状态，未审批草稿立即返回 `APPROVAL_REQUIRED`（HTTP Gateway 返回 `403`），不会发出任何外部请求。

**Q4：测试套件会连接真实的腾讯、企业微信或第三方 Agent 服务器吗？**
绝不。`npm test` 100% 基于本地 `127.0.0.1` 临时端口 Mock 服务离线运行。

---

## 路线图（Roadmap）

- [x] 模块 A：Tencent iLink / ClawBot 扫码登录、游标持久化、限流与白名单、`init` 回声自检、`doctor` 诊断
- [x] 模块 B：统一 Provider 接口、`forward` 收件箱/草稿/人工审批/复制即用队列、`0600` 脱敏审计日志
- [x] 模块 B：官方企业微信（WeCom）群机器人 Webhook 与自建应用消息发送（审批门禁）
- [x] MCP stdio Server（A + B 全套工具）、Bearer HTTP Gateway、Webhook Adapter、Shell-Command Adapter 与完整 TypeScript 类型声明
- [ ] DeepSeek Harness (`dsh`) 原生插件形态适配探索
- [ ] 支持企业微信官方回调入站事件验签与自动入队（官方回调模式）
- [ ] 可选富文本 / Markdown 草稿模板（针对企业微信官方支持的 Markdown 消息类型）
- [ ] 若未来腾讯开放合规的个人微信号官方 API，第一时间提供官方 Provider 实现

---

## 已知限制（Limitations）

- **仅支持文本消息回复（富媒体与正在输入状态未支持/未实机验证）**：模块 A 的真实微信扫码登录与纯文本收发已于 2026-12-22 实机验证；对非文本入站消息（图片、语音等）归一化为 `text: null` 并保留 `item_types`，当前出站仅发送纯文本，富媒体收发与正在输入状态（typing indicators）尚未支持/未实机验证。
- **个人微信最后一步需手动发送**：`forward` 模式下生成的回复不会也不可能自动发往个人好友或普通微信群，需手动复制粘贴。
- **上游协议可能变更**：iLink / ClawBot 接口由上游服务决定，路径或错误码未来可能调整（见 [docs/protocol-notes.md](docs/protocol-notes.md)）。
- **单机文件队列**：`state.json` 与 `queue.json` 面向本地单机 Agent 进程设计，不适用于多机共享网络文件系统高并发写入。

---

## 免责声明（Disclaimer）

1. 本项目（`WeChatLink` / `wechatlink`）为独立开源软件，**与腾讯科技（Tencent）、微信（WeChat）、企业微信（WeCom）及文中提及的各 AI Agent 厂商无任何官方关联、合作或背书关系**。
2. 本项目**绝不**索取、存储或传输用户的微信密码，不提供任何针对个人微信客户端的逆向、注入、Hook 或自动化控制功能。
3. 模块 A 仅限机器人会话通道（Bot Channel ≠ 个人号控制）；模块 B 的个人聊天辅助在人工审批后输出复制即用文本，**最后一步必须由用户本人在微信客户端内手动粘贴发送**。
4. 使用企业微信（WeCom）模块或自托管 HTTP Gateway 时，请遵守企业微信官方开发者规范、启用 TLS 反向代理与强密钥保护，并遵守所在组织的数据合规制度。

---

## English Summary

**WeChatLink (`wechatlink`) — WeChat for Agents** is a zero-dependency Node.js (`>=20`) ESM library, CLI, MCP stdio server, Bearer-authenticated HTTP gateway, and webhook/command adapter suite unifying two compliant WeChat integration modules for AI agents:

1. **Module A — Tencent iLink / ClawBot Bot Channel** *(Live-verified on real WeChat / Tencent iLink on 2026-12-22 for QR login, inbound text polling, and outbound text reply via `exec` adapter; media attachments and typing indicators are not yet supported/live-verified)*:
   - **QR scan login only** (never asks for or handles a WeChat password).
   - **Bot conversation scope only** — users message a dedicated bot contact in WeChat, and the agent replies strictly inside that bot chat (`context_token` reply-only, rate-limited, optional sender allowlist).
   - One-command quickstart with built-in resilient echo self-test: `node src/cli.js init` (`wechatlink init`).
2. **Module B — Safe Personal-Account Assistant & Official WeCom**:
   - **No unofficial personal-account automation**: zero password login, zero protocol cracking, zero DLL/Hook injection, zero UI/OCR automation.
   - **`forward` provider**: forward or paste a friend/group message → AI creates a draft → human approves (`approveDraft`) → outputs **copy-ready text** (`getCopyReady`) for the user to **manually paste and send in WeChat**.
   - **`wecom` provider**: official Enterprise WeChat group-bot webhook and enterprise app messaging, strictly gated behind the human approval queue (`APPROVAL_REQUIRED`; offline mock-tested, not yet live-verified).
3. **Owner Gate Policy & Token-Burn Protection (`src/owner-gate.js`)** *(Policy layer offline mock-tested; live spare-account login pending)*:
   - Explicit owner confirmation via single-use, short-expiry local pairing codes (`wechatlink owner pair` / `owner verify`) or CLI verification—never guesses owner from display name, and non-owner message text can never be parsed as an owner instruction (prompt-injection safe).
   - Per-contact modes (`report-first` default, `free-chat`, `limited` by `N` replies and/or `until` timestamp, `muted`, `blocked`) persisted in `0600` `policy.json` with redacted `audit.log` entries, bilingual CN+EN owner command parsing, and daily reply/token caps + minimum interval + max reply length guards.
4. **Broad Agent Connectivity (Honest Verification Status)**:
   - **Live-Verified (2026-12-22)**: Real Tencent iLink QR login (`loginStart` / `loginPoll`), inbound text message polling (`pollMessages`), and outbound text reply (`sendTextReply`) end-to-end with real WeChat via `wechatlink exec`. Media items, typing indicators, and live WeCom endpoints remain not live-verified.
   - **MCP stdio** (`wechatlink mcp`): configurations provided for **Claude Code**, **Codex**, **Antigravity**, **Grok Build CLI**, and **DeepSeek Harness (`dsh`)** (MCP stdio mock-tested offline; live agent-host integrations not yet live-verified).
   - **HTTP Gateway** (`wechatlink gateway`) & **Webhook / Command Adapters** (`wechatlink webhook`, `wechatlink exec`): `wechatlink exec` live-verified with real WeChat iLink text replies; HTTP gateway and webhook adapter mock-tested offline; third-party hosted agent platforms (**Muse**, **Grok Bot (cloud)**) not yet live-verified.

*Note on naming*: Distinct from Python's `wechat-link` package on PyPI and other community `wechat-agent-bridge` repositories. Independent open-source project; **not affiliated with Tencent, WeChat, or WeCom**.

---

## License

[MIT](LICENSE) © WeChatLink contributors
