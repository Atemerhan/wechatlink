# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - Unreleased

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
