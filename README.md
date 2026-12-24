![WeChatLink — 我把 Muse 塞进了微信](docs/assets/banner.png)

# WeChatLink — WeChat for Agents

[![npm version](https://img.shields.io/npm/v/wechatlink.svg)](https://www.npmjs.com/package/wechatlink)
[![npm downloads](https://img.shields.io/npm/dm/wechatlink.svg)](https://www.npmjs.com/package/wechatlink)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-brightgreen.svg)](https://nodejs.org/)
[![GitHub stars](https://img.shields.io/github/stars/Atemerhan/wechatlink?style=social)](https://github.com/Atemerhan/wechatlink)

**把 AI Agent 装进微信：在微信里直接用，模型在云端跑，用户不用额外折腾。**

**给 Agent 用的微信 | 零运行时依赖（Zero Runtime Deps）· Node.js >= 20 · 27 MCP Tools · 39/39 Offline Tests**

将微信机器人对话与主人门禁安全助手合二为一的纯原生 Node.js 桥接层（Unified A + B）：
- **A — 微信内直接与 Agent 对话（Bot Channel）**：通过腾讯 **iLink / ClawBot** 微信扫码绑定专属**机器人联系人**（无密码），在微信聊天窗口内随时与你的 AI Agent 收发消息。
- **B — 主人门禁个人号助手层（Owner Gate）+ 草稿审批 & 官方企微**：短效单次配对码确认主人身份、陌生人来信先汇报主人（`report-first`）、主人指令控制（回一次 `approve-once` / 有限 `N` 次 `limited` / 永久畅聊 `free-chat`）、防炸 Token 预算熔断；并内建 `forward` 转发拟稿人工审批队列（手动复制粘贴发送）与官方企业微信 **WeCom** 通道。

| 实测指标（维护者自用环境，2026-12-22/23） | 结果 |
| --- | --- |
| 事件链唤醒延迟 | 消息到达约 **1 秒**唤醒 Agent |
| 正式回复延迟 | 约 **1 分钟**（含模型生成） |
| 群聊 | 可拉进微信群，`@` Agent 触发回复；图片可收可看（模式 B 小号线） |
| 陌生人来信 | 默认先汇报主人请示（`report-first`），不直接回复 |
| 离线测试 | **39/39**（`npm test`，不连真实服务器） |

|  | A — 机器人通道 | B — 主人门禁助手 |
| --- | --- | --- |
| 你怎么用 | 在微信里跟专属机器人联系人聊天 | Agent 用一个独立备用号值守，你是主人 |
| 接入 | 腾讯 iLink / ClawBot 扫码，零密码 | 常驻宿主 + Owner Gate 策略层 |
| 需要 VPS | **不需要**，纯 HTTPS | 需要常驻宿主（家里电脑 / NAS / VPS 均可） |
| 图片 | 暂不支持（仅文字，见诚实状态表） | 能收图、看图、发图（实测） |
| 群聊 | 不适用 | 可进群，`@` 回复 |

> 🎬 **介绍视频**：[X](https://x.com/AtemErhanBater/status/2135952244826882408) · [YouTube](https://youtu.be/xFsnpdL_7-M) —— 一条命令扫码、双模式、主人门禁全讲透。
> 📦 **npm 已上线**：[`wechatlink@0.2.0`](https://www.npmjs.com/package/wechatlink)，一条命令 `npx wechatlink init` 扫码开聊。

### 一条命令快速开始（One-Command Quickstart）

```bash
npx wechatlink init
# 要求 Node.js >= 20。也可以克隆仓库运行：git clone https://github.com/Atemerhan/wechatlink.git && cd wechatlink && node src/cli.js init（零第三方 npm 依赖）
# 想先在完全离线环境下体验「转发 → AI 拟稿 → 人工审批 → 复制即用文本」？运行：node examples/forward-draft-approve.mjs
```

`npx wechatlink init` 三步走完闭环：**`[1/3]`** 终端输出官方扫码授权链接 → **`[2/3]`** 手机微信扫码确认（令牌以 `0600` 权限保存在本地 `~/.wechatlink`） → **`[3/3]`** 向微信里的**机器人联系人**发任意消息，自动收到 `"收到：<消息>"` 回声自检回复。

> **没有 VPS？** **模式 A（iLink / ClawBot）纯 HTTPS 通信，无需 VPS**（笔记本一条命令即可跑）；模式 B 常驻宿主方案见 → [**别人没有 VPS 怎么办？ (What if I don't have a VPS?)**](#别人没有-vps-怎么办-what-if-i-dont-have-a-vps)。

### 连接方式速览（Ways to Connect）

| 接入方式 | 支持宿主 / 适用场景 | 快速跳转 | 当前验证状态 |
| --- | --- | --- | --- |
| **MCP stdio**（27 个工具） | **Claude Code** · **Codex** · **Antigravity** · **Grok Build** · **DeepSeek Harness (`dsh`)** | [MCP 配置](#1-claude-code) | MCP 协议离线已测（39/39）· 第三方宿主未实机联调 |
| **HTTP Gateway / Webhook** | **Muse**（API Connector）· **Grok Bot (cloud)** · 任意远程/云端 Agent | [Gateway](#6-muse-与云端-grok-bot) · [Webhook](#9-webhook-适配器) | Gateway/Webhook 离线已测 · 云端托管平台未实机验证 |
| **CLI & Owner Gate 命令行** | 终端扫码、收件箱/草稿审批、官方企微发送、主人配对与门禁汇报审批 | [CLI](#7-cli-基础用法) · [Owner Gate](#11-owner-gate-主人门禁流程) | `init` 扫码收发已实机验证 · Owner Gate 离线 39/39 + 备用号默认门禁流程实机运行中 |
| **Node.js ESM 库 API** | 在 Node.js `>= 20` / TypeScript（含 `.d.ts`）中直接 `import { createBridge }` | [库 API 示例](#8-nodejs-库-api) | 全接口离线测试 39/39 通过 |
| **Webhook / Shell 适配器** | **Webhook**（POST 任意 HTTP 服务）· **Shell `exec`**（对接 Python/任意脚本） | [Webhook](#9-webhook-适配器) · [Shell](#10-shell-命令适配器) | `exec` 已配合真实微信 iLink 实机验证 · `webhook` 离线已测 |
| **VPS 事件链秒级唤醒套件** | Mode B 常驻宿主（`wx events watch` → 脱敏 `state.json` → 5 秒零 Token 轮询唤醒 + 磁盘告警） | [VPS 事件链唤醒](#12-vps-事件链秒级唤醒与防洪磁盘守护) | 实测唤醒约 1 秒、正式回复约 1 分钟；纯逻辑与轮询离线已测（39/39） |

> **实机与测试状态（Honest Verification Status — 2026-12-23）**
> - **iLink 真实扫码文本收发已验证（图片暂不支持）**：模块 A 真实腾讯 iLink 微信扫码登录（`loginStart` / `loginPoll`）、入站文本拉取（`pollMessages`）与出站文本回复（`sendTextReply`，经 `exec` 适配器）已于 **2026-12-22** 实机验证通过。2026-12-22 实测确认：**小号主线（Mode B daemon）文字与图片均能收能发**；**iLink / ClawBot 机器人备用线目前只能收发文字，图片看不了也发不了**（本库已在入站归一化中透传非文本项原始元数据 `non_text_items`，但上游 iLink 图片下载/解密规范与出站媒体上传/构造协议在仓库内无实机协议证据，出站仅构造纯文本，详见 [docs/protocol-notes.md](docs/protocol-notes.md#16-media--image-support-status--layer-breakdown-2026-12-22-audit)）。
> - **全仓离线测试 39/39**：模块 A/B 核心、Owner Gate 门禁策略层、iLink 非文本元数据透传，以及事件链 watcher 防洪/限流/磁盘守卫/5 秒轮询纯逻辑共 **39/39** 离线通过（`npm test`）。
> - **备用号默认门禁流程 + 事件链唤醒实机运行中（Spare-Account Default Flow & Event-Chain Wake Running Live）**：维护者自用的独立备用号现已按「[**默认推荐流程**](#默认推荐流程--default-recommended-flow)」配合「[**事件链唤醒**](#12-vps-事件链秒级唤醒与防洪磁盘守护)」实机运行（实测唤醒约 1 秒、Agent 正式回复约 1 分钟；主人自己的消息优先立即唤醒并自动回复，陌生人来信限流聚合后在微信内向主人汇报请示审批，**不发自动确认 ack**）——**仍不宣称**面向陌生人的无人值守生产级全自动回复（unattended production full auto-reply to strangers is still **not** claimed）。
> - **群聊与图片实测（2026-12-22/23）**：模式 B 备用号已实机拉进微信群，`@` Agent 可触发回复；群里发的图片 Agent 能取回并看图回答（先看图、再用图上文字线索查证）。模式 A iLink 机器人备用线仍仅文字——两条线能力不同，勿混淆。
> - **npm 与介绍视频（2026-12-22/23）**：`wechatlink@0.2.0` 已发布到 [npm](https://www.npmjs.com/package/wechatlink)，`npx wechatlink init` 实测可跑；介绍视频已发布到 [X](https://x.com/AtemErhanBater/status/2135952244826882408) 与 [YouTube](https://youtu.be/xFsnpdL_7-M)。
> - **尚未实机验证项**：模块 A（iLink 机器人通道）富媒体收发与正在输入状态（typing indicators）、企业微信（WeCom）真实线上接口，以及第三方 AI Agent 宿主的原生实机联调目前仅通过离线 Mock 验证。

> **安全边界声明（必读 / Safety Boundaries）**
> - **绝不碰微信密码**：模块 A 全程仅使用微信扫码确认，**绝不**索取、存储或传输微信密码与短信验证码；机器人通道仅限你扫码绑定的专属**机器人联系人**会话（机器人通道 ≠ 个人微信号控制）。
> - **无私有协议伪装 / 无 Hook / 无 UI 自动化**：本库自身**绝不包含也不宣称**任何个人微信私有协议模拟、客户端内存 Hook / DLL 注入、桌面 UI / OCR 自动化或风控绕过。
> - **Owner Gate 是前置纯策略层**：Owner Gate（`src/owner-gate.js`）是前置在运维者所选任意传输通道之前的通用策略与防炸 Token 门禁层；模块 B `forward` 个人聊天辅助在人工审批后输出复制即用文本（最后一步由你本人在微信手动粘贴发送），企业通知走官方企业微信 API 且同样强制人工审批。
> - **本地 `0600` 隔离与全链路脱敏**：本地 `state.json`、`queue.json`、`policy.json`、`audit.log` 均采用 `0600` 权限；HTTP Gateway 默认仅绑定 `127.0.0.1` 并强制要求 `Authorization: Bearer <WECHATLINK_API_KEY>`；所有令牌与密钥全链路自动脱敏，`audit.log` 绝不记录聊天明文或配对码明文。本项目为独立开源软件，**与腾讯 / 微信 / 企业微信官方无任何隶属、合作或背书关系**。

---

## 各种使用办法 / Ways to Use

### 别人没有 VPS 怎么办？ (What if I don't have a VPS?)

| 模式 | 需要 VPS 吗 | 跑在哪 |
| --- | --- | --- |
| **模式 A（iLink / ClawBot 机器人通道）** | **不需要（No VPS needed）** | 纯 HTTPS——任意笔记本/台式机（一条命令快速开始）或任意云端 Agent 宿主（经 HTTP Gateway / Webhook 连接） |
| **模式 B（Owner Gate 个人号门禁助手）** | **需常驻宿主（未必是 VPS）** | ① WeChatLink Cloud 托管（规划中/内测筹备，**未上线/未收费**） · ② 家中常驻电脑 / NAS / 树莓派 · ③ 自选低价 VPS（Docker 部署路线图中） |

- **模式 A（iLink / ClawBot）——纯 HTTPS，无需 VPS**：可直接运行在任意电脑或云端 Agent 宿主上。在笔记本上跑一条命令快速开始（`node src/cli.js init`）就足够；云端 Agent 通过 [HTTP Gateway](#6-muse-与云端-grok-bot) 或 [Webhook 适配器](#9-webhook-适配器) 连接即可。
- **模式 B（Owner Gate 主人门禁个人号助手）——守护进程/策略层需要常驻在线宿主（Always-on Host）**，可选方案：
  1. **WeChatLink Cloud 托管服务（规划中 / 内测筹备 · PLANNED / In Preparation）**：扫码即绑、按月订阅——**目前明确尚未上线、尚未收费**（explicitly **NOT** launched and **NOT** charging yet）。
  2. **你自己的家中常驻设备**：家里的常驻电脑、**NAS** 或 **树莓派（Raspberry Pi）**。
  3. **任意低价 VPS 的一键 Docker 部署（仅在你想要 VPS 时选配；模式 A 不需要）**：当前仓库**尚无 `Dockerfile`**（现可直接在 VPS 上以零依赖 Node.js `>= 20` 运行；一键 Docker 部署配置已列入路线图 Roadmap）。

> **路径提示**：已发布到 npm，MCP 配置直接用 `"command": "npx", "args": ["-y", "wechatlink", "mcp"]`；克隆仓库本地运行时把路径换成你本地的 `src/cli.js` 绝对路径。更多协议细节见 [docs/adapters.md](docs/adapters.md)。

### 1. Claude Code

一行命令添加 MCP stdio 服务，或写入 `~/.claude.json` / 项目根目录 `.mcp.json`：

```bash
claude mcp add wechatlink -- node /ABS/PATH/TO/wechatlink/src/cli.js mcp
```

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

### 2. Codex

在 `~/.codex/config.json`（或项目 MCP JSON 配置）中添加 MCP stdio 服务：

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

### 3. Antigravity

在 `mcp_config.json` 中添加（可按需通过 `env` 传入发送者白名单或企业微信 Webhook）：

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

### 4. Grok Build

本地 **Grok Build CLI** 直接通过 MCP stdio 接入（云端版 Grok Bot 无本地 stdio 环境，请见下方 [6. Muse 与云端 Grok Bot](#6-muse-与云端-grok-bot)）：

```bash
# 本地克隆目录（当前推荐）：
grok mcp add wechatlink -- node /ABS/PATH/TO/wechatlink/src/cli.js mcp

# npm 已上线（wechatlink@0.2.0），也可直接用：
grok mcp add wechatlink -- npx -y wechatlink mcp
```

### 5. DeepSeek Harness

DeepSeek Harness（`dsh`）可通过 `@deepseek-ai/dsh-mcp-client` 或社区 MCP 管理器接入 stdio MCP 服务。在 **Settings → MCP → Add stdio server** 中填入：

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

### 6. Muse 与云端 Grok Bot

针对 **Muse**（自定义连接器 / API Access 模式；若 Muse 运行在带本地 Shell 权限环境也可直接调 CLI/ESM 库）与 **Grok Bot (cloud)** 等无本地 stdio MCP 环境的云端 Agent，可通过自托管 Bearer 鉴权 **HTTP Gateway**（或下方 [9. Webhook 适配器](#9-webhook-适配器)）对接：

```bash
# 1. 生成 32 字节强随机密钥并启动网关（默认仅监听 127.0.0.1:8787）
export WECHATLINK_API_KEY="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
node src/cli.js gateway --port 8787 --host 127.0.0.1

# 2. 健康探针（免鉴权，仅返回 {"ok":true,"name":"wechatlink"}）与 Bearer 鉴权接口调用
curl http://127.0.0.1:8787/health
curl -H "Authorization: Bearer $WECHATLINK_API_KEY" http://127.0.0.1:8787/status
curl -X POST -H "Authorization: Bearer $WECHATLINK_API_KEY" http://127.0.0.1:8787/poll
```

> **公网反代安全警告**：`gateway` 默认仅绑定 `127.0.0.1` 且强制校验 `WECHATLINK_API_KEY`（仅本机调试显式传 `--allow-no-auth-localhost` 才允许无密钥启动）。若需让云端 Agent 访问自托管网关，**必须前置 HTTPS（TLS）反向代理**（如 Caddy / Nginx / Cloudflare Tunnel）并妥善保管高强度 Bearer Key，切勿裸奔暴露公网端口。

### 7. CLI 基础用法

```bash
# 模块 A：扫码初始化、健康检查、查看脱敏状态与单次拉取机器人消息
node src/cli.js init
node src/cli.js doctor
node src/cli.js status
node src/cli.js poll

# 模块 B-1：录入个人好友/群转发消息 → 创建草稿 → 人工审批 → 输出复制即用文本（手动粘贴到微信发送）
node src/cli.js inbox add --from "张经理" --group "项目交付群" --text "周五下午能发一版测试包吗？"
node src/cli.js draft create --inbox <inbox_id> --text "没问题，周五 16:00 前发到群里并附更新说明。"
node src/cli.js draft approve <draft_id> --by owner
node src/cli.js draft copy <draft_id>

# 模块 B-2：检查官方企业微信配置并发送已审批草稿（未审批会被强制拦截）
node src/cli.js wecom check --skip-network
node src/cli.js wecom send --draft <approved_draft_id>
```

### 8. Node.js 库 API

纯原生 ESM 接口（附完整 TypeScript 类型声明 `src/index.d.ts`；可直接运行示例 [examples/echo-bot.mjs](examples/echo-bot.mjs)、[examples/agent-loop.mjs](examples/agent-loop.mjs)、[examples/forward-draft-approve.mjs](examples/forward-draft-approve.mjs)）：

```js
import { createBridge } from './src/index.js'; // npm 安装后：import { createBridge } from 'wechatlink';

const bridge = createBridge({ minSendIntervalMs: 1000 });

// 1) 模块 A：轮询机器人新消息并在原会话内被动回复（需携带 context_token）
for (const msg of await bridge.pollMessages()) {
  if (msg.text && msg.context_token) {
    await bridge.sendTextReply({
      to_user_id: msg.from_user_id,
      context_token: msg.context_token,
      text: `收到：${msg.text}`,
    });
  }
}

// 2) 模块 B：转发消息入队 → AI 生成草稿 → 人工审批（未审批调用 getCopyReady 会抛 APPROVAL_REQUIRED）
const inbox = await bridge.createForwardInbox({ from: '张经理', text: '周五能发测试包吗？' });
const draft = await bridge.createDraft({ inbox_id: inbox.id, text: '可以，周五 16:00 前发出。' });
await bridge.approveDraft(draft.id, { approved_by: 'me' });
const copyReady = await bridge.getCopyReady(draft.id);
console.log(copyReady.text, copyReady.note);

// 3) Owner Gate：入站联系人门禁判定（陌生人默认 action === 'report'）与出站预算扣减
const gateIn = await bridge.handleInbound({ contactId: 'contact_alice', text: '你好，咨询合作' });
if (gateIn.action === 'reply-allowed') {
  const gateOut = await bridge.recordReply({ contactId: 'contact_alice', text: '您好，请讲。' });
}
```

### 9. Webhook 适配器

轮询机器人消息并 `POST`（JSON：`{ id, from_user_id, text, context_token, received_at }`）到任意语言的 HTTP 服务；你的服务返回 `{"text":"..."}` 或 `{"reply":"..."}` 即自动回发微信（返回 `204` 或空字符串则跳过回复）：

```bash
# 持续轮询转发（可加 --owner-gate 开启主人门禁拦截，加 --once 仅跑单轮）
node src/cli.js webhook \
  --url http://127.0.0.1:9000/wechat-inbound \
  --header "X-Webhook-Secret: <your_secret>" \
  --owner-gate
```

### 10. Shell 命令适配器

默认以 `spawn(..., { shell: false })` 安全拉起任意本地脚本/二进制程序（防命令注入）：每条入站消息通过 `stdin` 传入 JSON（同时注入 `WECHATLINK_MESSAGE_TEXT`、`WECHATLINK_FROM_USER_ID`、`WECHATLINK_MESSAGE_ID` 环境变量），子进程 `stdout` 去首尾空白后作为微信回复内容（已在真实微信 iLink 环境实机验证）：

```bash
# 对接 Python / Node / Shell / 任意 CLI Agent（可加 --owner-gate 开启主人门禁，--once 执行单轮）
node src/cli.js exec -- python3 ./my_agent.py
node src/cli.js exec --owner-gate -- node ./my_gated_bot.mjs
```

### 11. Owner Gate 主人门禁流程

#### 默认推荐流程 / Default Recommended Flow

> **默认推荐规则**：以后别人给 Agent 的微信号发消息，Agent **不直接回复对方**，而是先在微信里找主人汇报请示（**谁发的、原文、建议回复**），主人可在微信里直接下指令（**批准一次 / 批准 N 次 / 畅聊 / 静音 / 拉黑 / 指定回复**），Agent 照做；**主人自己的消息可开启自动回复**。  
> *(Default flow: When someone messages the agent's WeChat account, the agent does not reply directly. It first reports to the owner in WeChat — who sent it, original text, suggested reply — and waits for an in-WeChat owner command: approve once / approve N times / free-chat / mute / block / custom reply. The owner's own messages can have auto-reply enabled.)*

1. **他人来信默认拦截（`report-first`）**：非主人发来消息时，Agent 不直接回复对方，自动生成待办汇报与建议回复草稿。
2. **微信内找主人汇报请示**：Agent 在微信里向已验证主人发送汇报（包含：**谁发的 · 原文 · 建议回复**）。
3. **主人微信内直接下指令**：主人在微信直接回复口令——`批准一次`（`approve once`）、`批准3次`（`approve 3 times`，进入 `limited`）、`畅聊`（`free-chat`）、`静音`（`mute`）、`拉黑`（`block`）或 `回复：xxx`（`reply: xxx`）。
4. **Agent 照做并执行预算保护**：Agent 按主人指令代发回复或更新联系人策略，全程受每日次数与字符/Token 预算熔断保护。
5. **主人自己的消息开启自动回复（Owner Auto-Reply）**：主人在微信发门禁口令时执行审批；发日常提问或交办任务（非门禁口令，`Owner Gate` 返回 `UNKNOWN_COMMAND`）时，外层巡检进程可直接由 AI 自动回复主人，绝不触发自我汇报。

#### 示例对话 / Example Dialogue

```text
1) 外部访客 → Agent 微信：
   「你好，请问下周方便约个 30 分钟的产品接入交流吗？」

2) Agent → 主人微信（不直接回访客，先汇报请示）：
   【主人门禁汇报】
   - 谁发的：guest_01（昵称仅供参考：外部访客）
   - 原文：「你好，请问下周方便约个 30 分钟的产品接入交流吗？」
   - 建议回复：「您好，已为您转达，请问倾向周二还是周四下午？」
   （可直接回复：批准一次 | 批准3次 | 畅聊 | 静音 | 拉黑 | 回复：<指定内容>）

3) 主人 → Agent 微信（直接下指令，任选其一）：
   • 发「批准一次」（或「approve once」）
     → Agent 向访客发出上述建议回复（1 次后自动退回 report-first）
   • 发「回复：周四下午三点可以，请发会议邀请」（或「reply: Thu 3pm works, send invite」）
     → Agent 原样代发该指定内容，访客仍保持每次先汇报
   • 发「畅聊」（或「free-chat」）
     → Agent 发出本次回复，并将该访客设为后续自动畅聊（仍受每日防炸预算上限保护）

4) 主人自用对话（已开启主人消息自动回复）：
   主人 → Agent 微信：「帮我列出今天下午的三项待办」
   Agent → 主人微信：「好的，今天下午的三项待办如下：……」
```

完整策略名与中英文指令解析规则详见 [docs/owner-gate.md](docs/owner-gate.md)。

#### CLI 配对与管理命令 / CLI Pairing & Management

命令行同样可完成全套闭环：**生成配对码 → 确认主人身份 → 查看陌生人待办汇报 → 下达回一次 / 有限 N 次 / 永久畅聊指令**：

```bash
# 1. 生成单次短效配对码（默认 5 分钟过期，本地仅存 SHA-256 哈希，防爆破锁定）
node src/cli.js owner pair --ttl-ms 300000

# 2. 验证主人身份（主人在会话发送 "配对 <CODE>"，或通过本地 CLI 配对验证 / 显式绑定）
node src/cli.js owner verify --contact <owner_contact_id> --code <PAIRING_CODE> --label "Owner"
node src/cli.js owner list

# 3. 查看待处理汇报（陌生人默认 report-first：先汇报主人，不自动回复）
node src/cli.js reports list --status pending

# 4. 审批汇报：回一次（approve-once） / 有限 N 次（approve-n） / 永久畅聊（free-chat）
node src/cli.js reports approve <report_id> --action approve-once --by <owner_contact_id>
node src/cli.js reports approve <report_id> --action approve-n --replies 5 --by <owner_contact_id>
node src/cli.js reports approve <report_id> --action free-chat --by <owner_contact_id>

# （可选）指定自定义内容代回、静音/拉黑联系人，或设置每日防炸 Token 预算
node src/cli.js reports approve <report_id> --action custom-reply --text "正在开会，稍后联系" --by <owner_contact_id>
node src/cli.js policy set --contact <contact_id> --mode muted
node src/cli.js policy budgets --daily-replies 20 --daily-tokens 8000 --min-interval-ms 3000
```

### 12. VPS 事件链秒级唤醒与防洪磁盘守护

当模式 B 常驻 daemon 跑在 VPS / NAS、而 AI Agent 在另一处按需执行时，无需每分钟盲轮询（更**不要**发「收到」自动确认 ack——已实测否决）。复制即用的实测事件链方案（实测唤醒约 **1 秒**、正式回复约 **1 分钟**，空闲 **0 Token 消耗**）：

```bash
# 1) VPS 端（与 daemon 同机）：流式监听 wx events watch，原子写只含时间戳/计数的脱敏 state.json
#    内置防洪（单会话 >30 条/分钟标记 flooded 停更状态；全局写 <=1 次/秒、陌生人写 <=1 次/60 秒）
OWNER_WXID="<YOUR_OWNER_WXID>" \
WX_BIN="/root/agent-wechat/bin/wx" \
WX_DATA_DIR="/root/agent-wechat/data" \
WX_ACCOUNT="default" \
STATE_FILE="/var/lib/wechat-alarm/public/<RANDOM_SECRET_PATH>/state.json" \
python3 examples/alarm-watcher.py --init-state

# 2) VPS 端（建议配 systemd timer 每 10 分钟跑一次）：数据 >2GB 或磁盘 >85% 时限频微信告警主人
OWNER_WXID="<YOUR_OWNER_WXID>" \
WX_DATA_DIR="/root/agent-wechat/data" \
python3 examples/disk-guard.py

# 3) Agent 端：每 5 秒轻量读 state.json（支持 HTTPS + sslip.io 无域名主机名 + ETag 304）
#    主人消息立即唤醒；陌生人聚合唤醒 <=1 次/10 分钟（全程走 report-first，绝不自动回复陌生人）
STATE_URL="https://203-0-113-10.sslip.io/state/<RANDOM_SECRET_PATH>/state.json" \
STATE_POLL_INTERVAL_SEC=5 \
STRANGER_WAKE_INTERVAL_SEC=600 \
node examples/state-poller.mjs -- python3 ./my_agent_patrol.py
```

完整 systemd 单元（含 `Environment=HOME=/root` 避坑说明，见 [examples/systemd/](examples/systemd/)）、7 段延迟预算拆解、防洪水限流表与 HTTPS 安全边界详见 [docs/alarm-watcher.md](docs/alarm-watcher.md)。

### MCP 暴露的工具清单（共 27 个）

- **模块 A（iLink 机器人通道，7 个）**：`login_start`、`login_poll`、`poll_messages`、`send_text_reply`、`status`、`logout`、`doctor`
- **模块 B（转发审批助手 & 企业微信，8 个）**：`inbox_add_forward`、`inbox_list`、`draft_create`、`draft_list`、`draft_approve`、`draft_reject`、`draft_copy_ready`、`wecom_check`
- **Owner Gate（主人门禁与防炸 Token 策略层，12 个）**：`owner_pair_start`、`owner_pair_verify`、`owner_list`、`policy_get`、`policy_list`、`policy_set`、`policy_budgets`、`inbound_gate`、`reply_gate_record`、`report_list`、`report_approve`、`report_dismiss`

> **MCP 宿主确认建议**：`draft_approve`、`policy_set` 与 `report_approve` 会批准草稿或变更联系人放行策略，建议在 MCP 宿主中保持**人工点击确认（Human-in-the-loop confirmation）**。

---

## 架构总览

```mermaid
flowchart LR
    subgraph Channels["微信与企业渠道"]
        A_Bot["模块 A：微信机器人联系人 (Tencent iLink / ClawBot)"]
        B_Personal["模块 B-1：个人微信好友/群聊 (人工转发录入 · 人工粘贴发送)"]
        B_WeCom["模块 B-2：官方企业微信 (群机器人 Webhook / 自建应用 API)"]
    end

    subgraph Bridge["WeChatLink / wechatlink (零依赖 Node.js >= 20)"]
        Core["核心桥接与全链路脱敏 (src/index.js · src/errors.js)"]
        Gate["Owner Gate 主人门禁与预算层 (src/owner-gate.js)"]
        Queue["统一 Provider 与审批队列 (src/providers.js · src/wecom.js)"]
        Storage["本地 0600 存储 (~/.wechatlink: state · queue · policy · audit.log)"]
        Surfaces["MCP stdio · CLI · ESM API · Bearer HTTP Gateway · Adapters"]
    end

    subgraph AgentHost["本地与云端 AI Agents"]
        LocalAgents["Claude Code / Codex / Antigravity / Grok Build / DeepSeek Harness"]
        CloudAgents["Muse / Grok Bot (cloud) / 自建 Webhook & Python·Shell 脚本"]
    end

    LocalAgents <-->|"MCP JSON-RPC 2.0 stdio / CLI"| Surfaces
    CloudAgents <-->|"HTTPS 反代 + Bearer Key / Webhook / stdin+stdout"| Surfaces
    Surfaces --> Core
    Core --> Gate
    Gate --> Queue
    Core <-->|"扫码绑定 & context_token 回复"| A_Bot
    B_Personal -->|"1. 转发/粘贴 → 2. 审批后复制粘贴发送"| Queue
    Queue -->|"审批通过后 HTTPS 发送"| B_WeCom
    Core --> Storage
    Gate --> Storage
    Queue --> Storage
```

详细架构与状态流转请参阅 [docs/architecture.md](docs/architecture.md)。

---

## 功能矩阵（A + B 双模合一）

| 模块 | 适用场景 | 认证 / 接入方式 | 消息入站 | 消息出站 | 人工门禁与保护 |
| --- | --- | --- | --- | --- | --- |
| **A：iLink / ClawBot 机器人通道** | 在微信内直接与自己的 AI Agent 私聊 | 微信扫码确认（零密码） | 轮询发给**机器人联系人**的消息 | 携带 `context_token` 在机器人会话内被动回复 | 扫码确认 + 发送限流 + `allowlist` |
| **B-0：`owner-gate` 主人门禁层** | 备用号/多联系人通道的主人确认、汇报与防刷 | 短效单次配对码或本地 CLI 显式绑定主人 | 陌生人默认 `report-first` 先汇报主人；主人消息匹配门禁指令（外层可对主人普通消息开启自动回复） | 依主人指令放行 1 次 / `N` 次 / `free-chat` / 指定回复；`muted`/`blocked` 阻断 | **防提示词注入 + 每日回复/Token 预算熔断** |
| **B-1：`forward` 个人号拟稿助手** | 辅助起草回复个人好友、客户或微信群消息 | 本地持久化队列（无需任何账号登录） | 转发或通过 CLI / MCP / Gateway 粘贴录入 | 输出**复制即用（Copy-Ready）**纯文本，**由用户手动粘贴发送** | **强制要求审批**（未审批抛 `APPROVAL_REQUIRED`） |
| **B-2：`wecom` 官方企业微信** | 向企业微信内部群或企业成员推送通知/回复 | 官方 Webhook URL 或企业自建应用凭证 | CLI / API / MCP / Gateway 创建待办项 | 调用企业微信官方 Webhook 或 `gettoken` + `message/send` | **强制要求审批**（未审批拒绝发出任何请求） |

---

## Owner Gate — 主人门禁与防炸 Token 策略层

**Owner Gate**（`src/owner-gate.js`，详见 [docs/owner-gate.md](docs/owner-gate.md)）是完全通道无关的策略门禁层（`contactId` 为通用字符串，前置挂载于运维者选择的任意传输通道之前）：

- **显式确认主人身份（防冒充）**：仅通过单次短效配对码（`owner pair` → 主人发送 `配对 <CODE>` 或 `owner verify --code`）或 CLI 显式绑定确认一位或多位主人；**绝不**按微信昵称/备注猜测主人。策略层对已验证主人消息优先解析门禁指令且绝不触发自我汇报；未命中指令的主人日常消息返回 `UNKNOWN_COMMAND`，可由外层巡检进程直接开启主人自动回复（见上方 [默认推荐流程](#默认推荐流程--default-recommended-flow)）。
- **陌生人默认先汇报、中英文指令精细放行**：未知联系人默认 `report-first`（关联现有 `queue.json` 建议草稿，不重复建队列）。已验证主人可在微信内发送中英文自然指令或通过 CLI / MCP / HTTP Gateway 审批：
  - **一次性**：`批准一次` / `批准` / `回一次` / `approve once`（放行 1 次实际回复后立即退回 `report-first`），或 `回复：xxx` / `reply: xxx`（指定文本代回，保持原策略）；
  - **有限次 / 限时**：`批准5次` / `approve 5 times`（设为 `limited`，按 `recordReply` 实际回复扣减，耗尽或过 `until` 时间自动退回 `report-first`）；
  - **永久畅聊与免打扰**：`畅聊` / `可以放心和他畅聊` / `free-chat`、`静音` / `mute`、`拉黑` / `block`。
- **防提示词注入与防炸 Token 熔断**：非主人消息文本在代码控制流上**绝不进入指令解析器**（陌生人发 `畅聊` 无法提权）；即使是 `free-chat` 联系人也强制受**单人每日回复上限、单人每日字符/Token 预算（`tokens ≈ chars`）、全局每日上限、最小回复间隔与最大回复长度**保护，超限立即暂停（`reason: "cap-exceeded"`）并汇报主人，跨自然日自动重置。
- **当前状态**：Owner Gate 策略层与 CLI / MCP / HTTP Gateway / `--owner-gate` 适配器均已正式交付并通过 **39/39** 离线测试；维护者自用的独立备用号已按上述默认推荐流程配合事件链唤醒实机运行（主人消息优先立即唤醒并自动回复、陌生人来信限流聚合后在微信内向主人汇报请示审批；**仍不宣称**面向陌生人的无人值守生产级全自动回复）。

---

## 为什么 B 不能无门禁全自动？

1. **腾讯未开放个人微信号官方消息 API**：微信生态仅对公众号、小程序、企业微信（WeCom）及 iLink / ClawBot 专用机器人通道提供公开接口，**不存在**面向个人微信号读写好友/群聊的官方 API。
2. **非官方外挂路线封号与合规风险极高**：账密逆向私有协议、客户端内存 Hook / DLL 注入或桌面 UI / OCR 自动化直接违反微信服务协议，极易导致**个人微信号永久封禁**、开源仓库遭 **DMCA / ToS 下架**以及全量聊天隐私泄露。
3. **WeChatLink 的诚实边界**：本库自身**不做密码登录、不做协议逆向伪装、不做客户端注入或 UI 自动化**。`forward` 模式将最后一步粘贴发送权留给人；企业场景走**官方企业微信 API** 并强制审批；`owner-gate` 则作为纯策略门禁层前置保护运维者所选的传输通道，并通过标准化 Provider 接口（[docs/providers.md](docs/providers.md)）面向未来官方接口无缝扩展。

| 维度 | `WeChatLink`（A 扫码机器人 + B Owner Gate / 审批复制 / 官方企微） | 非官方个人号外挂（逆向协议 / DLL Hook / UI 自动化） |
| --- | --- | --- |
| **登录与凭证** | 仅官方扫码绑定机器人 / 官方企微密钥；**零微信密码** | 常需账密、抓取客户端内存密钥或挂载桌面微信进程 |
| **个人号封禁与合规风险** | **极低**（本库不触碰任何协议伪装、注入或 UI 自动化红线） | **高**（易触发风控永久封号，仓库易遭 ToS / DMCA 下架） |
| **隐私与防刷边界** | 仅处理机器人会话或受控入队消息，内建 Owner Gate 预算熔断与脱敏审计 | 常读取全量好友/群聊历史，无防炸 Token 门禁时暴露面极大 |
| **个人聊天最后一步** | `forward` 模式**需手动复制粘贴发送**（诚实透明） | 全自动代发（伴随上述高风险） |

---

## 与同类项目的区别（How This Differs）

- **名称与生态区分**：GitHub 上存在若干不同技术路线的 `wechat-agent-bridge` 仓库；PyPI 上的 `wechat-link` 是另一个独立的 **Python** iLink SDK（与本项目无隶属关系）。本项目 **WeChatLink（`wechatlink`）** 为纯 **Node.js（`>= 20`）零运行时依赖**实现，定位为 **WeChat for Agents** 全栈桥接器。
- **核心工程特点**：
  - **A + B + Owner Gate 统一架构**：单库同时覆盖 **iLink 扫码机器人对话（A）**、**主人门禁与防炸 Token 策略层（Owner Gate）**、**个人消息转发拟稿审批（B-1）** 与 **官方企业微信通道（B-2）**。
  - **一键初始化与自检诊断**：`node src/cli.js init` 内置扫码引导、瞬时网络抖动重试（出站默认防重发）与 `"收到：<text>"` 自动回声验证，配合 `doctor` 与 `wecom check` 脱敏排障。
  - **全接口覆盖 & 零运行时依赖**：同时提供 **27 工具 MCP stdio Server**、**CLI**、**ESM 库（含 `.d.ts`）**、**Bearer HTTP Gateway** 与 **Webhook / Shell 适配器**，仅使用 Node.js 内置模块，极易安全审计。

---

## CLI 命令与环境变量参考

```text
# 模块 A：Tencent iLink / ClawBot 机器人通道
wechatlink init [--no-echo] [--timeout-ms MS]               # 别名 start：扫码授权 + 回声自检（本地 node src/cli.js init）
wechatlink doctor [--skip-network]                          # 检查 Node 版本、本地 0600 状态权限与网络连通性
wechatlink status                                           # 输出脱敏登录与游标状态 JSON
wechatlink poll                                             # 拉取一次机器人新消息并输出归一化 JSON
wechatlink logout                                           # 删除本地 bot_token 与会话状态

# 模块 B：收件箱、草稿审批队列与官方企业微信（WeCom）
wechatlink inbox add --text "..." [--from X] [--group Y] [--provider forward|wecom]
wechatlink inbox list [--provider X] [--status Y]
wechatlink draft create --inbox <inbox_id> --text "..."
wechatlink draft list [--inbox <inbox_id>] [--status Y]
wechatlink draft approve <draft_id> [--by <actor>]
wechatlink draft reject <draft_id>
wechatlink draft copy <draft_id>                            # 打印已审批文本 + 手动粘贴发送提示
wechatlink wecom check [--skip-network]                     # 校验 WECOM_* 配置（全脱敏输出）
wechatlink wecom send --draft <approved_draft_id>           # 发送已审批草稿至企业微信

# Owner Gate：主人配对、联系人策略、防炸预算与汇报审批
wechatlink owner pair [start] [--contact <id>] [--ttl-ms 300000] [--label <name>]
wechatlink owner verify [<id>] [--contact <id>] [--code <CODE>] [--label <name>]
wechatlink owner remove <id>
wechatlink owner list
wechatlink policy list [--mode <mode>]
wechatlink policy get <contact_id>
wechatlink policy set --contact <id> --mode <report-first|free-chat|limited|muted|blocked> [--replies N] [--until <iso>]
wechatlink policy budgets [--daily-replies N] [--daily-tokens N] [--global-daily-replies N] [--global-daily-tokens N] [--min-interval-ms MS] [--max-reply-length N] [--max-reply-action truncate|reject]
wechatlink reports list [--status pending|approved|dismissed] [--contact <id>]
wechatlink reports approve <report_id> [--action approve-once|approve-n|free-chat|mute|block|custom-reply] [--replies N] [--text "..."] [--by <owner>]
wechatlink reports dismiss <report_id> [--by <owner>]

# Agent 接口与适配器
wechatlink mcp                                              # 启动 MCP stdio 服务 (JSON-RPC 2.0，27 个工具)
wechatlink gateway [--port 8787] [--host 127.0.0.1] [--api-key <key>] [--allow-no-auth-localhost]
wechatlink webhook --url <url> [--header "Name: Value"] [--owner-gate] [--once]
wechatlink exec [--owner-gate] [--once] -- <command> [args...]
wechatlink --help                                           # 查看完整命令行帮助
```

### 环境变量（`WECHATLINK_*` 优先，自动兼容旧版 `WECHAT_BRIDGE_*`）

| 变量名（推荐） | 兼容别名 | 所属模块 | 说明 |
| --- | --- | --- | --- |
| `WECHATLINK_DATA_DIR` | `WECHAT_BRIDGE_DATA_DIR` | 全局 | 本地数据目录（默认 `~/.wechatlink`；若旧版 `~/.wechat-agent-bridge` 已存在则自动沿用） |
| `WECHATLINK_ALLOWLIST` | `WECHAT_BRIDGE_ALLOWLIST` | A | 逗号分隔的允许触发 Agent 的 `from_user_id` 白名单 |
| `WECHATLINK_BASE_URL` | `WECHAT_BRIDGE_BASE_URL` | A | 覆盖默认 iLink 服务地址（默认 `https://ilinkai.weixin.qq.com`） |
| `WECHATLINK_API_KEY` | `WECHAT_BRIDGE_API_KEY` | Gateway | HTTP Gateway 强制要求的 Bearer 鉴权密钥 |
| `WECOM_WEBHOOK_URL` | — | B (WeCom) | 企业微信群机器人官方 Webhook 地址（含 `?key=...`，自动脱敏） |
| `WECOM_CORP_ID` / `WECOM_CORP_SECRET` | — | B (WeCom) | 企业微信自建应用 `corpid` 与 `corpsecret`（全程脱敏） |
| `WECOM_AGENT_ID` / `WECOM_TO_USER` | — | B (WeCom) | 企业微信自建应用数字 `agentid` 与接收成员（如 `alice\|bob`） |

深入文档：[主人门禁 Owner Gate](docs/owner-gate.md) · [秒回警报 Alarm Watcher（VPS 体验优化）](docs/alarm-watcher.md) · [Agent 适配器与 HTTP 网关](docs/adapters.md) · [架构设计](docs/architecture.md) · [协议说明](docs/protocol-notes.md) · [Provider 扩展](docs/providers.md) · [故障排查](docs/troubleshooting.md) · [异步媒体生成队列](docs/media-generation.md) · [行为风格 / Persona](docs/persona.md) · [安全策略](SECURITY.md) · [发布清单](PUBLISH.md)

---

## 常见问题（FAQ）

**Q1：扫码绑定后，我给普通微信好友发消息，为什么 `poll` 收不到？**
模块 A 连接的是专属 **iLink / ClawBot 机器人联系人**，不是接管你的个人微信号。只有在微信中向该**机器人联系人**发消息，Agent 才能收到；如需辅助回复普通好友或微信群消息，请使用模块 B 的 `inbox add` → `draft create` → `draft approve` → `draft copy` 流程。

**Q2：陌生人如果在聊天里发送“畅聊”或把微信昵称改成和主人一样，能绕过 Owner Gate 吗？**
不能。Owner Gate 仅精确匹配本地 `0600` `policy.json` 中已通过单次配对码或本地 CLI 显式验证的主人 `contact_id`，**绝不参考微信昵称**；且非主人联系人的消息文本在控制流上完全隔离于指令解析器之外，任何提示词注入都只会按陌生人策略进入 `report-first` 或被丢弃。

**Q3：未审批的草稿能否通过企业微信 `wecom send` 或 HTTP Gateway `copy-ready` 直接获取/发出？**
不能。`getCopyReady` 与 `sendApprovedDraft` 均强制校验审批状态，未审批草稿立即返回 `APPROVAL_REQUIRED`（HTTP Gateway 返回 `403`），不会发出任何外部请求。

**Q4：运行 `npm test` 会连接真实的腾讯、企业微信或第三方 Agent 服务器吗？**
绝不。`npm test`（当前 **39/39** 用例）100% 基于本地 `127.0.0.1` 临时端口 Mock 服务与临时目录离线运行。

**Q5：能拉进微信群吗？群里发图片它看得懂吗？**
模式 B 可以：备用号进群后 `@` Agent 触发回复（没被 `@` 时不刷屏，事件链只对 `@` 唤醒）。群图片实测能取回并看图回答。模式 A iLink 机器人线目前仅文字，图片看不了也发不了——这是上游协议证据缺口，不是配置问题。

**Q6：Agent 在微信里说话的风格能改吗？**
能。把行为风格写成一份 persona 文件（长度、语气、禁用语、群聊分寸、诚实与隐私红线），让 Agent 每轮先读再回复；安全规则（隐私、主人确认、陌生人先汇报）不因风格文件降级。见 [docs/persona.md](docs/persona.md)。

**Q7：让 Agent 在群里生成图片/视频，怎么不把额度刷爆、把磁盘塞满？**
走异步队列：秒级接单入队 → 后台生成 → 独立投递；每人每日配额 + 全局熔断，生成文件进有上限的缓存池 LRU 清理（绝不盲删），失败只重试失败的那一段、不重新生成。见 [docs/media-generation.md](docs/media-generation.md)。

---

## 路线图（Roadmap）

- [x] 模块 A：Tencent iLink / ClawBot 扫码登录、游标持久化、防重发重试、限流与白名单、`init` 回声自检、`doctor` 诊断（2026-12-22 已实机验证文本收发；非文本入站项支持 `non_text_items` 原始元数据透传）
- [x] 模块 B：统一 Provider 接口、`forward` 收件箱/草稿/人工审批/复制即用队列、官方企业微信（WeCom）审批后发送、`0600` 脱敏审计日志
- [x] Owner Gate 主人门禁与防炸 Token 策略层 + Mode B 事件链唤醒/防洪磁盘守护套件：短效单次配对码、陌生人 `report-first` 汇报、中英文主人指令、每日预算熔断、事件链 `state.json` 秒级唤醒与 `>2GB`/`>85%` 磁盘告警（39/39 离线测试通过；维护者自用备用号已实机运行）
- [x] 全栈接口：27 工具 MCP stdio Server、Bearer HTTP Gateway、Webhook Adapter、Shell-Command Adapter 与完整 TypeScript 类型声明
- [x] npm 发布（`wechatlink@0.2.0`，`npx wechatlink init`）与介绍视频（X / YouTube，2026-12-22/23）
- [ ] 一键 Docker 部署封装（`Dockerfile` / Compose，面向自选低价 VPS 或 NAS 的模式 B 常驻守护进程；模式 A 无需 VPS）
- [ ] DeepSeek Harness (`dsh`) 原生插件形态适配探索
- [ ] 支持企业微信官方回调入站事件验签与自动入队（官方回调模式）
- [ ] 可选富文本 / Markdown 草稿模板（针对企业微信官方支持的 Markdown 消息类型）
- [ ] 若未来腾讯开放合规的个人微信号官方 API，第一时间提供官方 Provider 实现

---

## 已知限制（Limitations）

- **模块 A（iLink / ClawBot 备用线）仅支持纯文本对话，不支持收看可读图片与发图**：模块 A 真实微信扫码登录与纯文本收发已于 2026-12-22 实机验证；2026-12-22 实测确认小号主线（Mode B daemon）图片能收能发，但 **iLink / ClawBot 机器人备用线目前只能文字、图片看不了也发不了**。本库现已在入站归一化中将非文本项置为 `text: null` 并保留 `item_types` 与原始元数据 `non_text_items` 供上层排障，但仓库内无上游 iLink 图片 CDN 下载/解密规范与媒体上传/出站 `image_item` 协议证据，因此不支持发图或解析可读图片（详见 [docs/protocol-notes.md](docs/protocol-notes.md#16-media--image-support-status--layer-breakdown-2026-12-22-audit)）；正在输入状态（typing indicators）亦未支持。
- **个人微信最后一步需手动发送**：`forward` 模式下生成的回复不会自动发往个人好友或普通微信群，需手动复制粘贴发送；维护者自用的备用号目前已按默认推荐流程实机运行（每分钟巡检轮询、主人自己的消息自动回复、陌生人来信在微信内向主人汇报请示审批），仍**不宣称**面向陌生人的无人值守生产级全自动回复。
- **上游协议与单机存储约束**：iLink / ClawBot 接口由上游服务决定，未来可能调整（见 [docs/protocol-notes.md](docs/protocol-notes.md)）；`state.json`、`queue.json` 与 `policy.json` 面向单机进程设计，不适用于共享网络文件系统高并发写入。

---

## 免责声明（Disclaimer）

1. 本项目（`WeChatLink` / `wechatlink`）为独立开源软件，**与腾讯科技（Tencent）、微信（WeChat）、企业微信（WeCom）及文中提及的各 AI Agent 厂商无任何官方关联、合作或背书关系**。
2. 本项目**绝不**索取、存储或传输用户的微信密码，本库自身不提供也不宣称任何针对个人微信客户端的协议逆向伪装、内存注入、Hook 或 UI 自动化控制功能。
3. 模块 A 仅限机器人会话通道（Bot Channel ≠ 个人号控制）；Owner Gate 为前置在运维者所选传输通道之前的纯策略层；模块 B `forward` 模式在人工审批后输出复制即用文本，**最后一步由用户本人在微信内手动粘贴发送**。
4. 使用企业微信（WeCom）模块或自托管 HTTP Gateway 时，请遵守官方开发者规范、启用 HTTPS 反向代理与强密钥保护，并遵守所在组织的数据合规制度。

---

## English Summary

**WeChatLink (`wechatlink`) — WeChat for Agents** is a zero-dependency Node.js (`>=20`) ESM library, CLI, 27-tool MCP stdio server, Bearer-authenticated HTTP gateway, and webhook/shell adapter suite combining two compliant WeChat integration layers for AI agents:

1. **Module A — Tencent iLink / ClawBot Bot Channel**:
   - **QR scan login only** (never asks for or handles a WeChat password); talks strictly inside your dedicated WeChat **bot contact** chat (`context_token` reply-only, rate-limited, optional sender allowlist).
   - One-command quickstart with built-in echo self-test: `npx wechatlink init` (published on [npm](https://www.npmjs.com/package/wechatlink)); intro video on [X](https://x.com/AtemErhanBater/status/2135952244826882408) and [YouTube](https://youtu.be/xFsnpdL_7-M).
2. **Module B — Owner Gate Personal-Account Assistant Layer, Draft Approval & Official WeCom**:
   - **Owner Gate (`src/owner-gate.js`, shipped — Default Recommended Flow)**: A transport-agnostic policy and anti-token-burn layer sitting in front of whatever transport the operator chooses. In the **default recommended flow**, when someone else messages the agent's WeChat account, the agent never replies directly — it first reports to the owner inside WeChat (sender, original text, suggested reply) and executes the owner's in-WeChat command (`approve once`, `approve N times` / `limited`, `free-chat`, `mute`, `block`, or `reply: <text>`), while the owner's own messages can have auto-reply enabled. Features single-use short-expiry pairing codes (`owner pair` / `owner verify`, never guessing owner from display names), prompt-injection isolation for non-owner text, and per-contact/global daily reply & char/token caps persisted in `0600` `policy.json` + redacted `audit.log`.
   - **Safe `forward` Draft Queue & Official `wecom`**: Zero password login, zero protocol impersonation, zero DLL/Hook injection, and zero UI/OCR automation claims in this library. `forward` produces human-approved **copy-ready text** for manual paste-and-send in WeChat; `wecom` sends via official Enterprise WeChat webhook/app APIs strictly gated behind `APPROVAL_REQUIRED`.
3. **Ways to Connect & Honest Verification Status (`39/39` Offline Tests Passing)**:
   - **iLink Live QR Text Verified; Bot-Channel Images Unsupported (2026-12-22)**: Real Tencent iLink QR login (`loginStart` / `loginPoll`), inbound text polling (`pollMessages`), and outbound text reply (`sendTextReply` via `wechatlink exec`) are live-verified on real WeChat. Live testing on 2026-12-22 confirmed that while the Mode B spare-account daemon main line can both receive and send images, the **iLink / ClawBot bot channel currently supports text only** (cannot view readable inbound images or send outbound images; `normalizeInboundMessages` passes raw non-text item metadata in `non_text_items`, while upstream iLink media download/decryption and upload protocols lack verified specifications).
   - **Owner Gate, Event-Chain Watcher & Full Offline Suite (`39/39`)**: Owner Gate policy layer, iLink non-text metadata passthrough, event-chain watcher anti-flood/rate-limit/disk-guard logic, and all CLI, 27 MCP tools, HTTP Gateway, and `--owner-gate` adapter surfaces pass **39/39** offline tests (`npm test`).
   - **Spare-Account Default Flow + Event-Chain Wake (Running Live)**: The maintainer's own spare account runs the **Default Recommended Flow** paired with the Mode B event-chain wake kit (`examples/alarm-watcher.py` + `examples/state-poller.mjs` + `examples/disk-guard.py`, ~1s wake / ~1min full reply, zero auto-ack; see [docs/alarm-watcher.md](docs/alarm-watcher.md)) — unattended production full auto-reply to strangers is still **not** claimed.
   - **Host & Surface Coverage**: Copy-paste setups included above for **Claude Code**, **Codex**, **Antigravity**, **Grok Build**, and **DeepSeek Harness (`dsh`)** via MCP stdio; **Muse** and **cloud Grok Bot** via Bearer HTTP Gateway / Webhook; plus CLI, Node.js ESM API (`.d.ts`), Webhook adapter, and Shell (`exec`) adapter. Media attachments, typing indicators, live WeCom endpoints, and third-party agent-host native E2E remain offline mock-tested only.
4. **What If I Don't Have a VPS?**:
   - **Mode A (iLink / ClawBot)** is **HTTPS only** — runs on any computer or cloud agent host with **no VPS needed** (one-command quickstart `node src/cli.js init` on a laptop is enough; cloud agents connect via HTTP Gateway / Webhook).
   - **Mode B (Owner Gate personal-account assistant)** needs an **always-on host** for the daemon/policy layer: **(1)** **WeChatLink Cloud** hosted service (scan-to-bind, monthly subscription — **planned / in preparation**, explicitly *not* launched and *not* charging yet); **(2)** your own always-on home computer, **NAS**, or **Raspberry Pi**; or **(3)** one-click **Docker** deployment to any cheap VPS if you want one (not required for Mode A; no `Dockerfile` is in the repo yet — runs directly on zero-dep Node.js `>=20` today, with Docker packaging on the roadmap).

*Distinct from Python's `wechat-link` on PyPI and other community `wechat-agent-bridge` repos. Independent open-source project; **not affiliated with Tencent, WeChat, or WeCom**.*

---

## License

[MIT](LICENSE) © WeChatLink contributors
