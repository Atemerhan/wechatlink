# Security Policy & Safety Scope (`WeChatLink` / `wechatlink`)

`WeChatLink` (`wechatlink` — **WeChat for Agents**) is built with strict, non-negotiable safety, compliance, and privacy boundaries across **Module A** (Tencent iLink / ClawBot bot channel), **Module B** (safe personal-account assistant & official WeCom), and its **MCP / HTTP Gateway / Adapter** interfaces. Please review this document before deploying or extending WeChatLink.

## Non-Negotiable Safety Scope

1. **QR Scan Login Only for Bot Channel — Never Passwords**
   - Module A authentication uses only the Tencent iLink / ClawBot QR-code confirmation flow (`get_bot_qrcode` / `get_qrcode_status`).
   - This project **never** asks for, accepts, transmits, or stores a personal WeChat password or SMS login code.

2. **No Unofficial Personal-Account Automation — Ever**
   - Module A operates strictly inside a dedicated **bot contact** conversation in WeChat.
   - Module B (`forward` provider) assists with personal chats solely via **manual forward/paste → AI draft → explicit approval → copy-ready text for manual paste/send**.
   - `wechatlink` **does not and will not** implement:
     - Personal-account password login or private protocol simulation
     - Client memory hooking or DLL/dylib injection
     - UI/accessibility/OCR automation of the personal WeChat desktop/mobile app
     - Detection evasion or personal-account impersonation

3. **Approval-Gated Outbound Actions (`APPROVAL_REQUIRED`)**
   - Every Module B draft starts as `"pending"` in `queue.json`.
   - `getCopyReady(id)` and `sendApprovedDraft(id)` (including official WeCom outbound sends and HTTP Gateway `GET /drafts/:id/copy-ready`) verify an explicit `"approved"` status and return `APPROVAL_REQUIRED` otherwise.
   - **MCP & Gateway Host Guidance**: The `draft_approve` MCP tool and `POST /drafts/:id/approve` gateway endpoint record human approval. Agent hosts **should gate approval behind explicit user confirmation** (human-in-the-loop prompt) rather than auto-approving drafts.

4. **No Affiliation**
   - `WeChatLink` (`wechatlink`) is an independent open-source project and is **not** affiliated with, endorsed by, or sponsored by Tencent, WeChat, or WeCom.

## Secret Handling (`bot_token`, `WECOM_*` & `WECHATLINK_API_KEY`)

- **Protected secrets**:
  - `bot_token` (Module A iLink bearer credential stored in `state.json`)
  - `WECOM_CORP_SECRET` (Module B Enterprise WeCom app secret)
  - `WECOM_WEBHOOK_URL` `key=` query parameter (Module B WeCom group-bot webhook secret)
  - Ephemeral WeCom `access_token` values returned by `gettoken`
  - `WECHATLINK_API_KEY` (HTTP Gateway Bearer API key)
- **Strict `0600` local file permissions**:
  - `state.json`, `queue.json`, `policy.json`, and `audit.log` inside `~/.wechatlink/` (configurable via `WECHATLINK_DATA_DIR` or legacy `WECHAT_BRIDGE_DATA_DIR`; automatically falls back to existing `~/.wechat-agent-bridge/`) are written with POSIX mode `0600` inside a `0700` directory.
  - One-time Owner Gate pairing codes are single-use, short-lived (default 5 minutes), locked out after 5 failed attempts, and stored only as SHA-256 digests in `policy.json` (never logged to `audit.log`).
  - Note: WeCom secrets and `WECHATLINK_API_KEY` are read from environment variables or runtime options and are **never** persisted to `queue.json`, `policy.json`, or `audit.log`.
- **Redacted everywhere**:
  - `loginPoll()`, `status()`, `doctor()`, `wecomCheck()`, and HTTP `/health` / `/status` never expose secret values.
  - All CLI output, MCP tool responses, HTTP gateway responses, `BridgeError` messages, and `validateWecomConfig()` errors scrub secret values and never echo invalid secret inputs.
- **Redacted Audit Log (`audit.log`)**:
  - Appends `{ ts, action, id, provider, text_length, text_sha256_prefix }`.
  - Never logs tokens, WeCom secrets, gateway keys, or raw message/draft plaintext.
- **Never commit local state files**:
  - `state.json`, `queue.json`, `audit.log`, `.wechatlink/`, `.wechat-agent-bridge/`, and `.env*` are excluded via `.gitignore`.
  - If you suspect `bot_token` exposure, run `node src/cli.js logout` and re-authorize via `node src/cli.js init`. If you suspect WeCom or gateway key exposure, rotate the key immediately.

## HTTP Gateway & Adapter Hardening

1. **Authenticated Localhost Default (`src/gateway.js`)**:
   - Binds to `127.0.0.1:8787` by default and refuses to start without `WECHATLINK_API_KEY` (or `--api-key`), unless `--allow-no-auth-localhost` is explicitly specified on a loopback interface for local development.
   - Uses constant-time HMAC-SHA256 Bearer comparison (`crypto.timingSafeEqual`).
   - `GET /health` is the sole unauthenticated route and returns strictly `{"ok":true,"name":"wechatlink"}`.
   - **Never expose the plain-HTTP gateway directly to the public internet**: always terminate TLS (`https://`) behind a reverse proxy (Nginx, Caddy, Cloudflare Tunnel, etc.) when connecting remote/cloud agents.
2. **Shell-Free Command Execution (`src/adapters.js`)**:
   - `createCommandAdapter` (`wechatlink exec`) runs `child_process.spawn` with `shell: false` by default, passing untrusted message data via `stdin` JSON and environment variables rather than shell command interpolation.

## Defense-in-Depth Controls

1. **Reply-Only Bot Channel (`context_token` Required)**: `sendTextReply` requires both `to_user_id` and an inbound `context_token` (`MISSING_CONTEXT_TOKEN` otherwise).
2. **Sender Allowlist (`WECHATLINK_ALLOWLIST` / `WECHAT_BRIDGE_ALLOWLIST`)**: Restricts which `from_user_id` values can reach your agent during `pollMessages()`.
3. **Outbound Rate Limiting (`RATE_LIMITED`)**: Enforces `minSendIntervalMs` (default `1000` ms) between bot replies to prevent runaway agent loops.
4. **Human Approval Queue (`APPROVAL_REQUIRED`)**: Blocks unapproved copy-ready retrieval and unapproved WeCom/iLink draft dispatches.

## Reporting Security Issues

If you discover a security vulnerability (for example, a redaction bypass, auth bypass, approval-gate bypass, or file-permission flaw):

- **Do not** include any real `bot_token`, `WECOM_CORP_SECRET`, `WECOM_WEBHOOK_URL`, `WECHATLINK_API_KEY`, `state.json`, or personal WeChat data in your report.
- Open a private GitHub Security Advisory on the repository with minimal offline reproduction steps using `test/mock-ilink-server.js` and `test/mock-wecom-server.js`.
