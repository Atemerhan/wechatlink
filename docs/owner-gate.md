# Owner Gate — 主人门禁与防炸 Token 策略层

**在联系人中显式确认主人身份 → 陌生人来信先向主人汇报 → 等主人下达指令（回一次 / 有限次 / 永久畅聊 / 静音 / 拉黑 / 指定内容代回）后再执行下一步，全程受防炸 Token 预算保护。**

> **诚实测试状态（Honest Verification Status）**
> - **已完成离线验证（Mock-Tested Offline）**：Owner Gate 策略层（`src/owner-gate.js`）、`0600` 本地持久化（`policy.json`）、脱敏审计（`audit.log`）、中英文主人指令解析、防炸 Token 预算/限流、以及 ESM 库 / CLI / MCP stdio / HTTP Gateway / `--owner-gate` 适配器集成均已通过完整离线单元与集成测试套件验证。
> - **待实机验证（Live Pending）**：配合 Agent 独立备用微信号（spare WeChat account）的真实线上扫码登录与端到端实机交互尚待联调（**policy layer mock-tested, live spare-account login pending**）。
> - **通道无关与合规边界**：Owner Gate 是纯策略层（`contactId` 仅为字符串标识），可通用挂载在模块 A（iLink 机器人通道）、模块 B（`forward` 审批队列 / 官方企业微信 `wecom`）或任意外部入站消息通道之上；**绝不**涉及任何个人微信号密码登录、私有协议模拟、客户端 Hook 或 UI 自动化。

---

## 1. 核心工作流总览

```mermaid
flowchart TD
    In["入站消息 handleInbound({ contactId, text })"] --> IsOwner{"contactId 是否为已验证主人？"}
    IsOwner -->|"是（主人消息一律视为指令，非聊天）"| ParseCmd["解析中英文主人指令 parseOwnerCommand"]
    ParseCmd --> ApplyCmd["更新目标联系人策略 / 审批待办汇报与草稿"]

    IsOwner -->|"否（非主人文本绝不解析为指令）"| CheckPair{"是否提交有效一次性配对码？"}
    CheckPair -->|"验证通过（未过期、未使用）"| ConfirmOwner["确认为已验证主人并持久化至 policy.json (0600)"]
    CheckPair -->|"否 / 配对失败"| ModeSwitch{"查询联系人策略 mode"}

    ModeSwitch -->|"blocked / muted"| Drop["decision: drop（静默丢弃，零 Token 消耗）"]
    ModeSwitch -->|"report-first（陌生人默认）或 limited 已耗尽/到期"| Report["创建主人汇报 + 关联审批队列收件箱/建议草稿\ndecision: report"]
    ModeSwitch -->|"limited（剩余次数 > 0 且未到期）或 free-chat"| BudgetCheck{"防炸 Token 预算与最小间隔检查"}

    BudgetCheck -->|"低于最小回复间隔 min_reply_interval_ms"| CooldownDrop["decision: drop (reason: min-interval)"]
    BudgetCheck -->|"触发每日次数/字符预算上限"| CapHit["暂停该联系人 (paused=true) + 向主人创建汇报\ndecision: report (reason: cap-exceeded)"]
    BudgetCheck -->|"预算充足"| Allow["decision: reply-allowed\n实际回复经过 recordReply() 扣减次数与预算"]
```

---

## 2. 主人身份确认（Owner Identity & Pairing）

Owner Gate **仅允许显式确认主人身份**，支持配置**多个已验证主人**（至少 1 个）：

1. **方式一：一次性配对码流程（推荐）**
   - 在运行 WeChatLink 的本地终端生成短有效期（默认 5 分钟）、单次有效的一次性配对码（格式 `WXL-XXXXXXXXXXXX`）。
   - 主人使用自己的主账号向 Agent 发送 `配对 WXL-...`（或 `pair WXL-...`，也可直接通过本地 CLI 执行 `owner verify --contact <id> --code <CODE>`）。
   - 验证成功后该 `contact_id` 写入本地 `0600` 权限的 `policy.json`，配对码立即作废。
2. **方式二：本地 CLI 显式标记验证**
   - 当运维者已知主人的准确 `contact_id` 时，可通过 CLI 直接标记：
     ```bash
     node src/cli.js owner verify --contact wxid_main_owner_01 --label "主人大号"
     ```
3. **严禁昵称猜测（Anti-Spoofing）**
   - 系统**绝不**根据微信昵称、备注名或 `displayName`（如有人把昵称改成“主人”或与主人相同的名字）猜测主人身份；权限校验仅精确匹配已验证的 `contact_id` 字符串。
   - **已验证主人的入站消息一律作为控制指令处理（Commands, not chat）**，不会触发普通对话回复或自我汇报。

---

## 3. 联系人策略模式（Per-Contact Policy Modes）

每个 `contact_id` 拥有独立策略，持久化于 `<dataDir>/policy.json`（权限 `0600`）：

| 模式 (`mode`) | 适用对象 | 入站行为 (`handleInbound`) | 出站行为 (`recordReply`) |
| --- | --- | --- | --- |
| `report-first` | **所有未知陌生人默认模式** | 不自动回复；生成待办 `report`（可附带写入 `queue.json` 的建议草稿）汇报主人 | 未经主人批准禁止出站，自动拦截并生成汇报 |
| `limited` | 一次性或有限次/限时放行联系人 | 剩余次数 `> 0` 且未超过 `until` 时间戳、且在防炸预算内时返回 `reply-allowed` | **每实际回复 1 次扣减 1 次**；耗尽或超时自动退回 `report-first` |
| `free-chat` | 主人信任的熟人/常客（永久畅聊） | 在每日防炸 Token 预算与最小间隔内返回 `reply-allowed` | 正常记录每日回复数与字符/Token 消耗，受最大长度与预算约束 |
| `muted` | 免打扰群友/推销号（静音） | 返回 `drop`（`reason: "muted"`），不打扰主人、不消耗 LLM Token | 默认拦截自动回复 |
| `blocked` | 恶意骚扰/黑名单（拉黑） | 返回 `drop`（`reason: "blocked"`），直接丢弃 | 强制拒绝任何出站发送 |

---

## 4. 主人指令语法（中英文自然指令 + 结构化接口）

已验证主人直接发送文本消息即可控制策略。若当前仅有 **1 位联系人**存在待处理汇报，指令自动作用于该汇报；若同时有多位不同联系人的待办汇报，系统会拒绝盲猜并提示显式带上 `<report_id>` 或 `<contact_id>`：

| 意图 | 中文指令示例 | 英文指令示例 | 效果说明 |
| --- | --- | --- | --- |
| **回一次（One-Shot）** | `批准` / `回一次` / `批准 rpt_xxx` | `approve` / `approve once` / `approve rpt_xxx` | 仅针对待处理汇报生效：批准关联草稿并授予 1 次实际回复额度，回完立即退回 `report-first` |
| **批准 N 次（Limited N）** | `批准5次` / `回3次` / `批准 5 次 wxid_alice` | `approve 5` / `approve 5 times` / `approve 5 wxid_alice` | 批准当前待办汇报并将该联系人设为 `limited`（`N` 次实际回复后自动退回 `report-first`） |
| **永久畅聊（Free-Chat）** | `畅聊` / `永久` / `可以放心和他畅聊` / `畅聊 wxid_alice` | `free-chat` / `permanent` / `free-chat wxid_alice` | 批准待办汇报并将该联系人设为永久 `free-chat`（仍受防炸 Token 上限保护） |
| **指定内容代回** | `回复：我现在在开会，稍后联系` / `回复 wxid_alice：好的收到` | `reply: In a meeting now` / `reply wxid_alice: Got it` | 在现有 `queue.json` 审批队列创建并自动批准该自定义草稿，联系人保持原策略不开启自动畅聊 |
| **静音（Mute）** | `静音` / `免打扰` / `静音 wxid_spam` | `mute` / `mute wxid_spam` | 关闭该联系人所有待办汇报并拒绝待审草稿，后续消息静默 `drop` |
| **拉黑（Block）** | `拉黑` / `屏蔽` / `拉黑 wxid_bad` | `block` / `block wxid_bad` | 关闭待办汇报并将该联系人彻底拉黑（入站与出站全部阻断） |
| **恢复汇报** | `恢复汇报` / `取消畅聊 wxid_alice` | `report-first` / `unmute wxid_alice` | 将联系人策略重置回 `report-first` |

---

## 5. 防炸 Token 保护（Token-Burn Protection）

即使主人对某位好友下达了永久 `畅聊`（`free-chat`），系统依然强制执行多层防刷保护（默认预算见 `DEFAULT_OWNER_GATE_BUDGETS`，可通过 `policy budgets` / `setBudgets` 动态调整）：

- **单联系人每日回复上限**（`max_daily_replies_per_contact`，默认 `30` 条/天）
- **单联系人每日字符/Token 预算**（`max_daily_tokens_per_contact`，默认 `12000`，按 Unicode 字符数估算 `tokens ≈ chars`，入站放行文本与出站回复文本共同计入预算，防止超长 Prompt 炸弹）
- **全局每日总上限**（`max_global_daily_replies` 默认 `200` 条/天；`max_global_daily_tokens` 默认 `80000`/天）
- **单联系人最小回复间隔**（`min_reply_interval_ms`，默认 `2000` ms，冷却期内返回 `drop` + `reason: "min-interval"`，不暂停账号、不骚扰主人）
- **单条回复最大长度**（`max_reply_length`，默认 `1000` 字符；支持 `max_reply_length_action: "truncate"` 自动截断，或 `"reject"` 拒绝发送并向主人生成 `reply-too-long` 汇报）
- **超限自动熔断汇报与跨天重置**：一旦任一每日上限被触达，立即将该联系人标记为 `paused: true`（`reason: "cap-exceeded"`），生成主人汇报并返回 `decision.action = "report"`；UTC 自然日切换时自动清零当日计数并解除每日超限暂停（测试支持注入确定性时钟 `now`）。

---

## 6. CLI、库 API、MCP 与 HTTP Gateway 用法

### CLI 常用命令示例

```bash
# 1. 生成本地一次性短效配对码（默认 5 分钟过期，单次有效）
node src/cli.js owner pair

# 2A. 使用配对码验证确认主人（也可由主人在聊天中发送 "配对 <CODE>" 自动完成）
node src/cli.js owner verify --contact wxid_owner_main --code WXL-8F2B4D9A1C7E --label "主人大号"

# 2B. 或通过本地 CLI 显式标记主人已验证
node src/cli.js owner verify --contact wxid_owner_main --label "主人大号"
node src/cli.js owner list

# 3. 查看待处理汇报并下达批准指令（回一次 / 批准5次 / 永久畅聊 / 自定义回复）
node src/cli.js reports list --status pending
node src/cli.js reports approve rpt_1734861600000_a1b2c3d4 --action approve-once --by wxid_owner_main
node src/cli.js reports approve rpt_1734861600000_a1b2c3d4 --action approve-n --replies 5 --by wxid_owner_main
node src/cli.js reports approve rpt_1734861600000_a1b2c3d4 --action free-chat --by wxid_owner_main
node src/cli.js reports approve rpt_1734861600000_a1b2c3d4 --text "我现在在开会，下午三点回你" --by wxid_owner_main

# 4. 查看或直接设置联系人策略与防炸 Token 预算
node src/cli.js policy list
node src/cli.js policy set --contact wxid_friend_01 --mode free-chat
node src/cli.js policy set --contact wxid_temp_02 --mode limited --replies 3
node src/cli.js policy budgets --daily-replies 20 --daily-tokens 8000 --min-interval-ms 3000

# 5. 在 Webhook / Shell 命令适配器上开启主人门禁拦截
node src/cli.js exec --owner-gate -- python3 ./my_agent.py
```

### Node.js ESM 库调用示例

```js
import { createBridge } from './src/index.js';

const bridge = createBridge({
  budgets: {
    max_daily_replies_per_contact: 20,
    max_daily_tokens_per_contact: 8000,
    min_reply_interval_ms: 2000,
  },
});

// 1. 配对确认主人
const { code } = await bridge.startOwnerPairing({ ttlMs: 300_000 });
await bridge.verifyOwnerPairing({ contactId: 'wxid_owner_main', code });

// 2. 陌生人发来消息 -> 返回 report，等待主人指令
const decision = await bridge.handleInbound({
  contactId: 'wxid_stranger_01',
  text: '你好，想咨询一下项目合作',
  suggestedReply: '您好，请简要介绍合作方向，我已转告主人。',
});
// decision.action === 'report', decision.report.notification_text 可发送给主人

// 3. 主人回复指令 -> 自动更新策略/批准草稿
await bridge.handleInbound({
  contactId: 'wxid_owner_main',
  text: '批准3次',
});

// 4. 实际发出回复前调用 recordReply 校验长度/预算并扣减次数
const gateOut = await bridge.recordReply({
  contactId: 'wxid_stranger_01',
  text: '您好，请简要介绍合作方向。',
});
if (gateOut.allowed) {
  // 调用实际通道发送 gateOut.text
}
```

### MCP 工具与 HTTP Gateway 端点

- **MCP 新增工具（12 个）**：`owner_pair_start`、`owner_pair_verify`、`owner_list`、`policy_get`、`policy_list`、`policy_set`、`policy_budgets`、`inbound_gate`、`reply_gate_record`、`report_list`、`report_approve`、`report_dismiss`。
- **HTTP Gateway 新增端点（均强制 Bearer API Key 鉴权）**：
  - `GET /owners` · `POST /owners/pair` · `POST /owners/verify`
  - `GET /policies` · `GET /policies/:contactId` · `POST /policies`
  - `GET /budgets` · `POST /budgets`
  - `POST /gate/inbound` · `POST /gate/reply`
  - `GET /reports` · `POST /reports/:id/approve` · `POST /reports/:id/dismiss`

---

## 7. 安全设计要点（Security Notes）

1. **配对码单次有效与防爆破**：配对码采用 `crypto.randomBytes` 生成，默认 5 分钟过期，验证一次后立即销毁；`policy.json` 中仅保存配对码的 SHA-256 哈希并使用 `crypto.timingSafeEqual` 常量时间比对；连续 5 次错误尝试立即作废当前配对会话。
2. **严格主人身份隔离**：仅当入站 `contactId` 精确命中 `policy.json` 中 `verified: true` 的主人列表时，消息才会被视为控制指令。**永远不会**通过显示昵称（`displayName`）匹配主人。
3. **防提示词注入（Prompt-Injection Immunity）**：非主人联系人的消息文本在代码控制流上**完全隔离于 `parseOwnerCommand` 之外**。即使陌生人在消息中发送 `畅聊`、`批准999次` 或构造提示词注入语句，也绝不可能修改自身或他人策略，只会按当前策略进入 `report-first` 汇报或被丢弃。
4. **`0600` 本地权限与脱敏审计**：`policy.json` 采用临时文件 `0600` + 原子 `rename` 写入；所有策略变更、配对事件与门禁判定均写入 `0600` 的 `audit.log`，且仅记录文本长度与 SHA-256 前 12 位哈希前缀，**绝不落盘任何聊天明文或配对码明文**。

---

## Brief English Summary

**Owner Gate (`src/owner-gate.js`)** is a channel-agnostic inbound/outbound policy and token-burn protection layer for an AI agent operating a spare WeChat (or any string-ID messaging) account:

- **Explicit Owner Verification Only**: Confirm one or multiple owner contact IDs via a single-use, short-expiry one-time pairing code (`wechatlink owner pair` + `owner verify --code` or in-chat `pair <CODE>`) or explicit local CLI setup (`wechatlink owner verify <contact_id>`). Never guesses owner identity from display names. Verified owner messages are treated strictly as commands, never chat.
- **Per-Contact Policy Modes (`0600` `policy.json` + redacted `audit.log`)**: `report-first` (stranger default), `free-chat` (permanent, bounded by budgets), `limited` (`N` actual replies and/or `until` timestamp, expiring back to `report-first`), `muted`, and `blocked`. Integrates directly with the existing Module B `queue.json` inbox/draft approval queue without duplicating queues.
- **Bilingual Owner Commands & Prompt-Injection Safety**: Parses Chinese & English owner instructions (`批准` / `approve once`, `批准5次` / `approve 5 times`, `畅聊` / `free-chat`, `静音` / `mute`, `拉黑` / `block`, `回复：xxx` / `reply: xxx`) **exclusively** for verified owner contact IDs—non-owner message text can never become an owner instruction.
- **Token-Burn Protection**: Enforces per-contact daily reply caps, per-contact daily char/token budgets (`tokens ~ chars`), global daily caps, per-contact minimum reply intervals, and maximum reply length (`truncate` or `reject` with owner report), automatically pausing over-budget contacts (`reason: "cap-exceeded"`) and resetting daily counters by day (with an injectable clock for offline tests).
- **Honest Verification Status**: Policy layer, CLI, MCP tools, HTTP gateway routes, and adapter gating are offline mock-tested (`npm test`); live spare-account WeChat login and end-to-end live verification remain pending.
