# Owner Gate — 主人门禁与防炸 Token 策略层

**在联系人中显式确认主人身份 → 陌生人来信先向主人汇报 → 等主人下达指令（回一次 / 有限次 / 永久畅聊 / 静音 / 拉黑 / 指定内容代回）后再执行下一步，全程受防炸 Token 预算保护。**

> **诚实测试状态（Honest Verification Status）**
> - **已完成离线验证（39/39 Mock-Tested Offline）**：Owner Gate 策略层（`src/owner-gate.js`）、`0600` 本地持久化（`policy.json`）、脱敏审计（`audit.log`）、中英文主人指令解析、防炸 Token 预算/限流、事件链唤醒/防洪限流逻辑，以及 ESM 库 / CLI / MCP stdio / HTTP Gateway / `--owner-gate` 适配器集成均已通过完整离线单元与集成测试套件验证（`npm test`，39/39）。
> - **备用号默认推荐流程实机运行中（Live on Maintainer's Spare Account）**：维护者自用的独立备用微信号已按下方「**默认推荐流程**」实机运行（每分钟巡检轮询、主人自己的消息自动回复、陌生人来信在微信内向主人汇报请示审批）——**仍不宣称**面向陌生人的无人值守生产级全自动回复（unattended production full auto-reply to strangers is still **not** claimed）。
> - **通道无关与合规边界**：Owner Gate 是纯策略层（`contactId` 仅为字符串标识），可通用挂载在模块 A（iLink 机器人通道）、模块 B（`forward` 审批队列 / 官方企业微信 `wecom`）或运维者自选的入站消息通道之上；本库自身**绝不**涉及任何个人微信号密码登录、私有协议模拟、客户端 Hook 或 UI 自动化。

---

## 默认推荐流程（Default Recommended Flow）

> **默认推荐规则（Default Rule）**  
> **中文**：以后别人给 agent 的微信号发消息，agent **不直接回复对方**，而是先在微信里找主人汇报请示（**谁发的、原文、建议回复**），主人可在微信里直接下指令（**批准一次 / 批准 N 次 / 畅聊 / 静音 / 拉黑 / 指定回复**），agent 照做；**主人自己的消息可开启自动回复**。  
> **English**: When someone messages the agent's WeChat account, the agent does **NOT** reply to them directly. It first reports to the owner inside WeChat (who sent it, the original text, and a suggested reply) and asks for instructions. The owner replies in WeChat with a command — approve once / approve N times / free-chat / mute / block / a specified reply text — and the agent executes it. The owner's own messages can have auto-reply enabled.

### 分步流转与代码策略映射（Step-by-Step Flow & Policy Mapping）

1. **他人来信默认汇报（`mode: "report-first"` → `action: "report"`）**  
   任何未知联系人给 Agent 微信号发消息时，默认命中 `report-first`。`handleInbound()` **禁止直接放行回复**，而是在本地生成待处理汇报 `report`（含格式化 `notification_text`），并在现有 `queue.json` 审批队列中关联收件箱条目与 `suggestedReply` 建议草稿。
2. **微信内找主人汇报请示（谁发的 · 原文 · 建议回复）**  
   巡检/轮询进程将汇报发到已验证主人的微信聊天窗口，列明：**发送方标识**（备注/显示名仅作提示，不作鉴权依据）、**对方原文摘要**、**AI 拟定的建议回复**，以及可直接回复的口令提示。
3. **主人在微信里直接下指令（`parseOwnerCommand` → `action: "owner-command", executed: true`）**  
   以下口令均经 `src/owner-gate.js` 的 `parseOwnerCommand()` 严格解析（当前仅 1 位联系人有待办汇报时可省略目标 ID；多位联系人同时待办时需带上 `<report_id>` 或 `<contact_id>`）：
   - **批准一次（`kind: "approve-once"` → 设为 `mode: "limited", remaining_replies: 1`）**：发送 `批准一次` / `批准` / `回一次`（英文：`approve once` / `approve` / `reply once`）。自动批准关联建议草稿并授予 **1 次**实际回复额度；发送扣减后立即自动退回 `report-first`。
   - **批准 N 次（`kind: "approve-n"` → 设为 `mode: "limited", remaining_replies: N`）**：发送如 `批准3次` / `批准5次` / `回3次`（英文：`approve 3 times` / `approve 5` / `allow 3 replies`）。批准当前汇报并允许后续 `N` 次实际回复（经 `recordReply()` 逐条扣减，耗尽或过 `until` 时间自动退回 `report-first`）。
   - **畅聊（`kind: "free-chat"` → 设为 `mode: "free-chat"`）**：发送 `畅聊` / `永久畅聊` / `可以放心和他畅聊`（英文：`free-chat` / `permanent` / `chat freely`）。批准当前汇报并对该联系人开启后续自动回复（仍受每日回复条数、字符/Token 预算、最小间隔与最大长度保护；随时可发 `恢复汇报` / `取消畅聊` / `report-first` 收回）。
   - **静音（`kind: "mute"` → 设为 `mode: "muted"`）**：发送 `静音` / `免打扰` / `忽略`（英文：`mute` / `silence` / `ignore`）。关闭该联系人待办汇报并拒绝待审草稿；后续来信静默 `drop`（零 Token 消耗、不再打扰主人）。
   - **拉黑（`kind: "block"` → 设为 `mode: "blocked"`）**：发送 `拉黑` / `屏蔽`（英文：`block` / `ban`）。关闭待办汇报并将该联系人加入黑名单，入站与出站全部强制阻断。
   - **指定回复（`kind: "custom-reply"`，原联系人 `mode` 保持不变）**：发送 `回复：<指定内容>` / `代回：<指定内容>`（英文：`reply: <text>`；指定目标写 `回复 <contact_id>：<内容>` 或 `reply <contact_id>: <text>`）。在 `queue.json` 中创建并自动批准该自定义草稿，由 Agent 原样发给对方，且**不会**将陌生人升级为畅聊（依旧保持 `report-first`）。
4. **Agent 照做并执行出站记账（`recordReply`）**  
   Agent 实际向该联系人发出批准草稿或指定回复前，调用 `recordReply()` 完成长度检查、预算记账与 `limited` 次数扣减。
5. **主人自己的消息可开启自动回复（Owner Auto-Reply 分层机制）**  
   - 在 `src/owner-gate.js` 内部，已验证主人的消息**永远不会**落入陌生人 `report-first` 分支（绝不会“自己向自己汇报”）。
   - 当主人在微信发出的内容命中上述门禁指令时，`handleInbound()` 返回 `{ action: "owner-command", executed: true, ... }`；当主人发出的是日常提问、查资料或工作交办（非门禁口令）时，`handleInbound()` 返回 `{ action: "owner-command", executed: false, error: "UNKNOWN_COMMAND" }`。
   - 外层巡检/轮询守护进程据此即可为**主人自己的非指令消息开启 AI 自动回复**：命中门禁口令就执行审批/代回，未命中口令就作为主人本人的私人 AI 助手直接作答（注：内置 `--owner-gate` 通用适配器默认仅自动转发 `reply-allowed` 消息，主人普通消息自动回复由外层 Agent 巡检循环在识别已验证主人 + `UNKNOWN_COMMAND` 时直接路由给 Agent 回复）。

### 示例对话（完整多分支演示 / Full Example Dialogue）

以下示例中的所有主人口令均与 `src/owner-gate.js` 中的 `parseOwnerCommand()` 实际支持语法完全一致（使用占位标识，不含真实账号）：

```text
─── 场景 1：外部联系人首次发消息（默认 mode = "report-first"） ───

[外部访客 guest_01 → Agent 微信]
你好，看到你们开源的桥接器，下周方便约个半小时技术交流吗？

[Agent → 主人微信（不直接回复 guest_01，先在微信内汇报请示）]
【WeChatLink 主人门禁汇报 / Owner Gate Report】
单号 / Report: rpt_01
联系人 ID / Contact: guest_01 (备注/昵称仅供参考: 外部访客)
原因 / Reason: report-first
摘要 / Summary: "你好，看到你们开源的桥接器，下周方便约个半小时技术交流吗？"
拟稿 / Draft: "您好，已帮您转告主人，请问您倾向周二还是周四下午交流？"
指令 / Commands: 批准 (回一次) | 批准N次 | 畅聊 | 静音 | 拉黑 | 回复：<内容>

─── 场景 2：主人在微信里直接回复指令（以下中英文口令均可直接解析执行） ───

• 分支 A — 批准一次（approve-once → mode 临时设为 limited(1)，发完即退回 report-first）：
  [主人 → Agent 微信]  批准一次          （或英文：approve once）
  [Agent → guest_01]   您好，已帮您转告主人，请问您倾向周二还是周四下午交流？

• 分支 B — 指定内容代回（custom-reply → 原样代发自定义文本，guest_01 仍保持 report-first）：
  [主人 → Agent 微信]  回复：周四下午三点可以，烦请发一下会议链接。
                      （或英文：reply: Thursday 3pm works, please share the meeting link.）
  [Agent → guest_01]   周四下午三点可以，烦请发一下会议链接。

• 分支 C — 批准 N 次（approve-n → mode 设为 limited，扣满 3 次实际回复后退回 report-first）：
  [主人 → Agent 微信]  批准3次           （或英文：approve 3 times）
  [Agent → guest_01]   （发出本次回复，并在接下来剩余 2 次回复额度内自动应答）

• 分支 D — 畅聊（free-chat → mode 设为 free-chat，后续自动回复，受每日防炸预算保护）：
  [主人 → Agent 微信]  畅聊              （或：可以放心和他畅聊 / 英文：free-chat）
  [Agent → guest_01]   （发出本次回复；后续消息在每日回复/Token 预算内自动回复）

• 分支 E — 静音或拉黑（mute → mode: "muted" / block → mode: "blocked"）：
  [主人 → Agent 微信]  静音              （或英文：mute；若彻底封禁发：拉黑 / block）
  [Agent 内部执行]     关闭待办汇报并拒绝草稿；后续该联系人消息直接静默丢弃（drop），零 Token 消耗。

─── 场景 3：多位陌生人同时待办时，显式带上单号或联系人 ID ───

  [主人 → Agent 微信]  批准一次 rpt_01
  [主人 → Agent 微信]  回复 guest_02：目前暂不考虑商务投放，谢谢。
                      （或英文：reply guest_02: Not looking for ad placements right now, thanks.）

─── 场景 4：主人自己的日常消息开启自动回复（不触发自我汇报） ───

  [主人 → Agent 微信]  帮我把今天收到的两条技术交流请求整理成待办清单
  [Agent → 主人微信]   好的，已为您整理今日 2 条待办清单：1. …… 2. ……
```

---

## 1. 核心工作流总览

```mermaid
flowchart TD
    In["入站消息 handleInbound({ contactId, text })"] --> IsOwner{"contactId 是否为已验证主人？"}
    IsOwner -->|"是（优先解析门禁指令，绝不自我汇报）"| ParseCmd["解析中英文主人指令 parseOwnerCommand"]
    ParseCmd -->|"命中口令 (executed: true)"| ApplyCmd["更新目标联系人策略 / 审批待办汇报与草稿"]
    ParseCmd -->|"非口令 (UNKNOWN_COMMAND)"| OwnerChat["策略层不生成汇报；外层巡检可对主人消息开启自动回复"]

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
   - **已验证主人的入站消息在策略层内仅匹配控制指令、绝不触发自我汇报**：`handleInbound()` 命中门禁口令时立即执行审批/策略变更（`executed: true`）；非口令日常消息返回 `executed: false, error: "UNKNOWN_COMMAND"`，外层巡检进程可据此对主人自己的消息直接开启 AI 自动回复。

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
| **批准一次（`approve-once`）** | `批准一次` / `批准` / `回一次` / `批准一次 rpt_01` | `approve once` / `approve` / `reply once` / `approve rpt_01` | 针对待处理汇报生效：批准关联草稿并设为 `limited`（1 次实际回复额度），回完立即退回 `report-first` |
| **批准 N 次（`approve-n` → `limited`）** | `批准3次` / `批准5次` / `回3次` / `批准 5 次 guest_01` | `approve 3 times` / `approve 5` / `approve 5 guest_01` | 批准当前待办汇报并将该联系人设为 `limited`（`N` 次实际回复后自动退回 `report-first`） |
| **永久畅聊（`free-chat`）** | `畅聊` / `永久畅聊` / `可以放心和他畅聊` / `畅聊 guest_01` | `free-chat` / `permanent` / `free-chat guest_01` | 批准待办汇报并将该联系人设为 `free-chat`（仍受防炸 Token 上限保护） |
| **指定回复（`custom-reply`）** | `回复：我现在在开会，稍后联系` / `代回：下午回你` / `回复 guest_01：好的收到` | `reply: In a meeting now` / `reply guest_01: Got it` | 在现有 `queue.json` 审批队列创建并自动批准该自定义草稿，联系人保持原 `mode` 不开启自动畅聊 |
| **静音（`mute` → `muted`）** | `静音` / `免打扰` / `忽略` / `静音 guest_spam` | `mute` / `ignore` / `mute guest_spam` | 关闭该联系人所有待办汇报并拒绝待审草稿，设为 `muted`，后续消息静默 `drop` |
| **拉黑（`block` → `blocked`）** | `拉黑` / `屏蔽` / `拉黑 guest_bad` | `block` / `ban` / `block guest_bad` | 关闭待办汇报并将该联系人设为 `blocked`（入站与出站全部阻断） |
| **恢复汇报（`report-first`）** | `恢复汇报` / `取消畅聊` / `取消畅聊 guest_01` | `report-first` / `unmute guest_01` | 将联系人策略重置回 `report-first` |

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

- **Default Recommended Flow**: When someone else messages the agent's WeChat account, the agent never replies directly (`report-first`). It first reports to the owner inside WeChat (who sent it, original text, suggested reply) and waits for an in-WeChat command (`批准一次` / `approve once`, `批准3次` / `approve 3 times` → `limited`, `畅聊` / `free-chat`, `静音` / `mute` → `muted`, `拉黑` / `block` → `blocked`, or `回复：xxx` / `reply: xxx` → `custom-reply`). The owner's own non-command messages return `UNKNOWN_COMMAND` from the policy gate (never self-reporting) so the outer patrol loop can enable auto-reply for the owner.
- **Explicit Owner Verification Only**: Confirm one or multiple owner contact IDs via a single-use, short-expiry one-time pairing code (`wechatlink owner pair` + `owner verify --code` or in-chat `pair <CODE>`) or explicit local CLI setup (`wechatlink owner verify <contact_id>`). Never guesses owner identity from display names.
- **Per-Contact Policy Modes (`0600` `policy.json` + redacted `audit.log`)**: `report-first` (stranger default), `free-chat` (permanent, bounded by budgets), `limited` (`N` actual replies and/or `until` timestamp, expiring back to `report-first`), `muted`, and `blocked`. Integrates directly with the existing Module B `queue.json` inbox/draft approval queue without duplicating queues.
- **Bilingual Owner Commands & Prompt-Injection Safety**: Parses Chinese & English owner instructions (`批准一次` / `approve once`, `批准5次` / `approve 5 times`, `畅聊` / `free-chat`, `静音` / `mute`, `拉黑` / `block`, `回复：xxx` / `reply: xxx`) **exclusively** for verified owner contact IDs—non-owner message text can never become an owner instruction.
- **Token-Burn Protection**: Enforces per-contact daily reply caps, per-contact daily char/token budgets (`tokens ~ chars`), global daily caps, per-contact minimum reply intervals, and maximum reply length (`truncate` or `reject` with owner report), automatically pausing over-budget contacts (`reason: "cap-exceeded"`) and resetting daily counters by day (with an injectable clock for offline tests).
- **Honest Verification Status**: Policy layer, CLI, MCP tools, HTTP gateway routes, and adapter gating pass **34/34** offline mock tests (`npm test`). Live: the maintainer's own spare account already runs the **Default Recommended Flow** live (per-minute patrol/polling, owner's own messages auto-replied, strangers escalated to the owner inside WeChat for approval); unattended production full auto-reply to strangers is still **not** claimed.
