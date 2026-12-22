# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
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
