# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Docs
- **README 首屏优化（2026-12-23 更新并入）**：npm / License / Node / GitHub stars 徽章、核心卖点（微信里直接用、模型在云端跑）、实测指标表（事件链唤醒约 1 秒、正式回复约 1 分钟、群聊 `@` 回复与图片识别、陌生人 `report-first`、39/39 离线测试）、A/B 双模式对照表、介绍视频链接（[X](https://x.com/AtemErhanBater/status/2135952244826882408) · [YouTube](https://youtu.be/xFsnpdL_7-M)）、FAQ 新增群聊/图片、persona、媒体生成三问。
- **新增文档**：[docs/media-generation.md](docs/media-generation.md)（异步媒体生成队列最佳实践：接单入队→后台生成→独立投递、每人配额+全局熔断、有上限缓存池 LRU 不盲删、失败只重试该段、诚实降级）与 [docs/persona.md](docs/persona.md)（行为风格文件方法：长度分级、禁用语、群聊分寸、诚实与隐私红线；安全规则不因风格降级）。
- 诚实状态表更新至 2026-12-23：群聊与图片实测（模式 B）、npm `wechatlink@0.2.0` 上线与介绍视频发布；模式 A iLink 线仍仅文字。

## [0.2.0] - 2026-12-22

### Added
- **Mode B VPS Event-Chain Wake, Anti-Flood & Disk Guard Kit (`examples/alarm-watcher.py`, `examples/disk-guard.py`, `examples/state-poller.mjs`, `examples/systemd/*`, `docs/alarm-watcher.md`, `test/alarm-watcher.test.js`)**:
  - Replaced the deprecated auto-ack watcher (automatic `"收到"` acks removed after live testing) with a zero-dependency event-chain state watcher (`wx events watch --json` → atomic `state.json` containing strictly timestamps & sequence counts, zero message content or `wxid`s).
  - Multi-layer anti-flood & rate limiting: marks any single non-owner thread exceeding `>30` messages/minute (`FLOOD_LIMIT_PER_MIN`) as `flooded` and stops updating state for it (with optional rate-limited owner flood alert); throttles `state.json` writes to `<=1` global write/second and `<=1` aggregated stranger write/60 seconds while keeping the owner channel prioritized with deferred `<1s` flush protection.
  - Added agent-side 5-second lightweight poller (`examples/state-poller.mjs`, supporting HTTPS/`sslip.io`, Bearer auth, and `ETag` `304` conditional GET) enforcing immediate wake on owner activity and `<=1` aggregated wake per 10 minutes (`600s`) for strangers (`report-first`, never auto-replying to strangers).
  - Added 10-minute attachment/storage guard (`examples/disk-guard.py` + systemd `.service`/`.timer` units with explicit `Environment=HOME=/root` guidance) alerting the owner in WeChat when `WX_DATA_DIR > 2GB` or disk usage `> 85%` (with `0600` cooldown state to prevent alert spam) plus optional safe cleanup scoped strictly to dedicated media cache subdirectories.
- **Module A (iLink / ClawBot) Non-Text Inbound Item Metadata Passthrough & Honest Media Audit (`src/index.js`, `src/index.d.ts`, `src/adapters.js`, `src/adapters.d.ts`, `docs/protocol-notes.md`)**:
  - Preserved defensive clones of non-text `item_list` entries (`type !== 1`) in `non_text_items` on `NormalizedInboundMessage` (and forwarded `item_types` + `non_text_items` + `WECHATLINK_ITEM_TYPES` across webhook/command adapters when present) without changing pure-text message shapes.
  - Documented the 2026-12-22 live verification boundary: Mode B spare-account daemon supports receiving and sending images, whereas the Module A iLink / ClawBot bot channel currently supports plain text only (upstream CDN media download/decryption and outbound image upload/item schemas lack verified protocol evidence).
- **Owner Gate Policy & Token-Burn Protection Layer (`src/owner-gate.js`, `src/owner-gate.d.ts`, `docs/owner-gate.md`)**:
  - Explicit owner identity setup supporting one or multiple verified owner contact IDs via single-use, short-expiry one-time pairing codes (`startOwnerPairing`, `verifyOwnerPairing`, SHA-256 hashed at rest with constant-time comparison and 5-attempt lockout) or explicit CLI/API verification (`addVerifiedOwner`). Never guesses owner identity from display names; owner messages are treated strictly as commands rather than chat.
  - Per-contact policy modes (`report-first` default for strangers, `free-chat`, `limited` by `N` actual replies and/or `until` timestamp auto-expiring back to `report-first`, `muted`, and `blocked`) persisted atomically in `0600` `policy.json` and logged to `0600` `audit.log` with zero message plaintext or pairing code exposure.
  - Inbound & outbound gating (`handleInbound`, `recordReply`, `listReports`, `approveReport`, `dismissReport`) integrated directly with the existing Module B `queue.json` inbox/draft approval queue without duplicating queues.
  - Bilingual (Chinese + English) owner command parser (`parseOwnerCommand`) supporting one-shot approval (`批准` / `回一次` / `approve once`), N-reply limited approval (`批准5次` / `approve 5 times`), permanent free-chat (`畅聊` / `永久` / `free-chat`), custom reply text (`回复：xxx` / `reply: xxx`), `静音` / `mute`, and `拉黑` / `block`, strictly gated behind verified owner IDs so non-owner text can never become an owner instruction.
  - Token-burn protection enforcing per-contact daily reply caps, per-contact daily char/token budgets (`estimateTokens`), global daily reply/token caps, per-contact minimum reply intervals, and maximum reply length (`truncate` or `reject` with owner report), automatically pausing over-cap contacts (`reason: "cap-exceeded"`) and resetting counters by day (with injectable clock `now` for deterministic offline tests).
  - Full surface exposure across ESM exports & TypeScript declarations, CLI commands (`owner`, `policy`, `reports`, plus `--owner-gate` on `webhook` and `exec`), 12 new MCP stdio tools, and Bearer-authenticated HTTP Gateway routes (`/owners*`, `/policies*`, `/budgets`, `/gate/*`, `/reports*`).
  - Honest verification status: Owner Gate policy layer and all surfaces are offline mock-tested (`npm test`); live spare-account WeChat login verification remains pending.

## [0.1.1] - 2026-12-22

### Verified
- **Real WeChat / Tencent iLink Live Verification (2026-12-22)**:
  - Live-verified Module A end-to-end against real Tencent iLink (`https://ilinkai.weixin.qq.com`) and real WeChat: QR scan login (`loginStart` / `loginPoll`), inbound text message polling (`pollMessages`), and outbound text reply (`sendTextReply`) via the `wechatlink exec` command adapter all succeeded.
  - Honest scope note: media attachments, typing indicators, live Enterprise WeChat (WeCom) endpoints, and third-party AI agent hosts (Claude Code, Codex, Antigravity, Grok, DeepSeek Harness, Muse) remain offline mock-tested only (not yet live-verified).

### Fixed
- **Resilient Retry with Duplicate-Send Protection & Redaction (`src/index.js`, `src/errors.js`)**:
  - Added capped exponential-backoff retries in `requestJson` (`maxRetries`, default `3`; `retryDelayMs`, default `1000` ms) for transient `fetch` failures, mid-stream response body drops, and upstream gateway (`408`/`429`/`502`/`503`/`504`) errors on idempotent iLink calls (`loginStart`, `loginPoll`, `pollMessages`), discovered after a transient network error aborted `node src/cli.js init` during live testing.
  - Defaulted outbound `sendTextReply` (`POST /ilink/bot/sendmessage`) to `maxSendRetries = 0` to eliminate duplicate WeChat message sends when a connection drops after transmitting the POST body (explicit opt-in `maxSendRetries > 0` reuses `msg.client_id` verbatim across attempts).
  - Hardened secret redaction across retried network/cause error details, `Authorization` headers, URL basic-auth/query secrets, and newly issued `bot_token` responses.
- **Resilient `wechatlink init` Quickstart Polling (`src/cli.js`)**:
  - Made the `init` QR-confirmation and echo self-test polling loops tolerate transient network/gateway errors within `--timeout-ms` / `--echo-timeout-ms` (logging redacted warnings and continuing) while still failing immediately on fatal `SESSION_EXPIRED` or `NOT_LOGGED_IN` errors.

### Changed
- Bumped package version, `DEFAULT_CHANNEL_VERSION`, and `MCP_SERVER_INFO.version` to `0.1.1`.

## [0.1.0] - 2026-12-22

### Added
- **Brand & Packaging (`wechatlink` — WeChatLink: WeChat for Agents)**:
  - Renamed package and CLI binary to `wechatlink` (`MCP_SERVER_INFO.name = "wechatlink"`).
  - Added `WECHATLINK_*` environment variable aliases (`WECHATLINK_DATA_DIR`, `WECHATLINK_ALLOWLIST`, `WECHATLINK_BASE_URL`, `WECHATLINK_API_KEY`) taking precedence over backward-compatible `WECHAT_BRIDGE_*` variables.
  - Default data directory set to `~/.wechatlink` with automatic fallback to `~/.wechat-agent-bridge` when an existing legacy directory is present.
- **Agent Adapters & HTTP Gateway**:
  - Localhost-default, Bearer-authenticated HTTP gateway (`src/gateway.js`, `wechatlink gateway`) exposing `/health`, `/status`, `/poll`, `/send-reply`, `/inbox`, `/drafts`, `/drafts/:id/approve`, `/drafts/:id/reject`, and `/drafts/:id/copy-ready` with constant-time token verification and full secret redaction.
  - HTTP webhook adapter (`createWebhookAdapter`, `wechatlink webhook --url <url>`) and shell-free command adapter (`createCommandAdapter`, `wechatlink exec -- <command> [args...]`) plus `runAdapterOnce` in `src/adapters.js`.
  - Agent integration guide (`docs/adapters.md`) and configuration snippets for Claude Code, Codex, Antigravity, Grok Build CLI, Grok Bot (cloud via HTTP), DeepSeek Harness (`dsh`), Muse, and generic bots/scripts.
- **Module A — Tencent iLink / ClawBot Bot Channel**:
  - QR-code login (`loginStart`, `loginPoll`) with `0600` local `state.json` persistence and full `bot_token` redaction.
  - One-command quickstart (`wechatlink init` / `node src/cli.js init`) featuring automatic `"收到：<text>"` echo self-test.
  - Inbound polling (`pollMessages`) with `get_updates_buf` cursor persistence, bot-message filtering, and sender allowlist.
  - Reply-only outbound messaging (`sendTextReply`) requiring `context_token` plus `RATE_LIMITED` burst protection.
  - Redacted diagnostics (`doctor --skip-network`).
- **Module B — Safe Personal-Account Assistant & Official WeCom**:
  - Unified Provider Interface and registry (`src/providers.js`) supporting `forward`, `wecom`, `ilink`, and custom official providers.
  - Persistent `0600` local approval queue (`queue.json`) and redacted JSONL audit log (`audit.log`, storing length/hash metadata without secrets or raw message plaintext).
  - `forward` workflow (`createForwardInbox`, `createDraft`, `approveDraft`, `rejectDraft`, `getCopyReady`, `listInbox`, `listDrafts`) producing copy-ready text for manual paste/send in WeChat.
  - Official Enterprise WeChat (`wecom`) integration (`src/wecom.js`) supporting group-bot webhooks (`WECOM_WEBHOOK_URL`) and enterprise app messages (`gettoken` + `message/send`), strictly gated behind `sendApprovedDraft` (`APPROVAL_REQUIRED`).
  - CLI commands for `inbox`, `draft`, and `wecom` (`check` / `send`).
- **Developer Tooling**:
  - Zero-dependency stdio MCP server (`src/mcp.js`) exposing 15 Module A + Module B tools.
  - Hand-written TypeScript declarations (`src/index.d.ts`, `src/providers.d.ts`, `src/wecom.d.ts`, `src/mcp.d.ts`, `src/gateway.d.ts`, `src/adapters.d.ts`).
  - Runnable examples (`examples/echo-bot.mjs`, `examples/agent-loop.mjs`, `examples/forward-draft-approve.mjs`) and offline mock test suite (`test/bridge.test.js`).
