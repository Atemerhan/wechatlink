# Architecture (`WeChatLink` / `wechatlink`)

**WeChatLink (`wechatlink`) — WeChat for Agents** unifies two compliant, zero-dependency modules behind a single Node.js (`>=20`) ESM library, CLI, stdio MCP server, Bearer-authenticated HTTP gateway, and webhook/command adapters:

- **Module A — Tencent iLink / ClawBot Bot Channel**: QR-scan authorization only; the user chats with a dedicated WeChat bot contact, and the agent polls and replies strictly inside that bot conversation.
- **Module B — Safe Personal-Account Assistant & Official WeCom**: A unified provider interface (`forward`, `wecom`, `ilink`, plus custom providers) backed by a persistent local approval queue (`queue.json`) and redacted JSONL audit log (`audit.log`).

---

## System Overview

```mermaid
flowchart TD
    subgraph UserSide["WeChat & Enterprise Channels"]
        WXBot["WeChat Bot Contact (Tencent iLink / ClawBot)"]
        WXPersonal["Personal WeChat Chat (Manual Forward & Manual Paste Only)"]
        WeCom["Official Enterprise WeChat (WeCom Webhook / App API)"]
    end

    subgraph Bridge["WeChatLink / wechatlink (Node.js >= 20, Zero Dependencies)"]
        CLI["CLI (src/cli.js)"]
        MCP["MCP Server over stdio (src/mcp.js)"]
        Gateway["Bearer HTTP Gateway (src/gateway.js)"]
        Adapters["Webhook & Shell-Command Adapters (src/adapters.js)"]
        Core["Core Bridge & Redaction Layer (src/index.js, src/errors.js)"]
        Queue["Approval Queue & Provider Registry (src/providers.js)"]
        WeComMod["Official WeCom Client (src/wecom.js)"]
        Store["Local Data Dir (~/.wechatlink, 0700): state.json, queue.json, audit.log (all 0600)"]
    end

    subgraph Agents["AI Agent Hosts & Integrations"]
        McpHosts["Claude Code / Codex / Antigravity / Grok Build CLI / DeepSeek Harness (dsh)"]
        HttpAgents["Muse (Custom Connector) / Grok Bot (cloud) / Remote Agents"]
        CustomBots["Webhook Services & Local Scripts (Python / Go / Node / Shell)"]
    end

    McpHosts <-->|"JSON-RPC 2.0 stdio"| MCP
    McpHosts <-->|"Shell / ESM API"| CLI
    HttpAgents <-->|"HTTPS Reverse Proxy + Bearer API Key"| Gateway
    Adapters <-->|"HTTP POST / child_process spawn (shell: false)"| CustomBots
    CLI --> Core
    MCP --> Core
    Gateway --> Core
    Adapters --> Core
    Core --> Queue
    Queue --> WeComMod
    Core <-->|"HTTPS (QR & Bearer bot_token)"| WXBot
    WeComMod -->|"HTTPS (Approval-Gated POST)"| WeCom
    WXPersonal -->|"1. User forwards/pastes text"| Queue
    Queue -->|"2. Copy-ready text after approval"| WXPersonal
    Core --> Store
    Queue --> Store
```

---

## Local Persistence, Environment Aliases & File Permissions

All state lives inside `dataDir`, created with directory mode `0700`. Resolution order:
1. Explicit `options.dataDir` (or CLI `--data-dir`)
2. `WECHATLINK_DATA_DIR` environment variable
3. `WECHAT_BRIDGE_DATA_DIR` legacy environment variable alias
4. Default `~/.wechatlink` — **with automatic legacy fallback**: if `~/.wechat-agent-bridge` exists and `~/.wechatlink` does not, WeChatLink continues using `~/.wechat-agent-bridge` so existing installations keep working seamlessly.

Similarly, `WECHATLINK_ALLOWLIST` and `WECHATLINK_BASE_URL` take precedence over legacy `WECHAT_BRIDGE_ALLOWLIST` and `WECHAT_BRIDGE_BASE_URL` aliases.

| File | Mode | Purpose | Contains Secrets? |
| --- | --- | --- | --- |
| `state.json` | `0600` | Module A iLink `bot_token`, `ilink_bot_id`, `ilink_user_id`, and `get_updates_buf` cursor | Yes (`bot_token`, never printed) |
| `queue.json` | `0600` | Module B inbox items and reply drafts (`pending` / `approved` / `rejected` / `sent` / `copy_ready`) | No credentials |
| `audit.log` | `0600` | Append-only JSONL audit records `{ ts, action, id, provider, text_length, text_sha256_prefix }` | Never (no tokens, no secrets, no full message text) |

Writes to `state.json` and `queue.json` use write-to-temp + `chmod 0600` + atomic `rename` to prevent partial writes on crash, serialized within each bridge instance via an in-memory promise mutex.

---

## Approval Gate Design

No Module B output or outbound delivery bypasses human approval:

1. **Ingest**: An item enters `queue.json` via `createForwardInbox`, `createWecomInbox`, `createIlinkInbox`, or `createInboxItem` (`status: "open"`).
2. **Draft**: The AI agent calls `createDraft({ inbox_id, text })` (`status: "pending"`).
3. **Human Decision**:
   - `approveDraft(id, { approved_by })` transitions the draft to `"approved"` and stamps `approved_at`.
   - `rejectDraft(id)` transitions the draft to `"rejected"`, permanently blocking copy/send for that draft.
4. **Delivery / Copy-Ready**:
   - `getCopyReady(id)` throws `BridgeError('APPROVAL_REQUIRED')` (mapped to HTTP `403` in `src/gateway.js`) unless `status` is `"approved"` (or already `"copy_ready"`). For personal WeChat (`forward`), it returns exact copy-ready text plus a manual-send reminder—**never** attempting client automation.
   - `sendApprovedDraft(id)` checks `status === "approved"` (throwing `APPROVAL_REQUIRED` otherwise) and dispatches by provider:
     - `forward` → transitions to `"copy_ready"` only; zero network calls.
     - `wecom` → validates `WECOM_*` config and sends via official WeCom group-bot webhook or enterprise app API, then marks `"sent"`.
     - `ilink` → verifies `source.from` + `source.context_token` and calls Module A `sendTextReply`, then marks `"sent"`.

---

## HTTP Gateway & Adapter Isolation

- **HTTP Gateway (`src/gateway.js`)**: Binds `127.0.0.1:8787` by default and refuses to start without `WECHATLINK_API_KEY` (or `--api-key`) unless `--allow-no-auth-localhost` is explicitly supplied on a loopback host. Uses constant-time HMAC-SHA256 Bearer comparison (`crypto.timingSafeEqual`). Only `GET /health` is unauthenticated and returns strictly `{ "ok": true, "name": "wechatlink" }`.
- **Webhook & Command Adapters (`src/adapters.js`)**: `createWebhookAdapter` forwards normalized inbound bot messages over HTTP(S) with configurable timeouts; `createCommandAdapter` executes local binaries with `child_process.spawn(..., { shell: false })` to eliminate shell injection risks.

---

## Defense-in-Depth Redaction

`src/errors.js` centralizes `BridgeError` and `redactSecrets()`. Redaction strips:
- Explicit runtime tokens (`bot_token`, WeCom `access_token`, `WECOM_CORP_SECRET`, webhook `key` query parameters, `WECHATLINK_API_KEY`).
- Token-bearing JSON fields (`bot_token`, `access_token`, `corpsecret`, `corp_secret`, `corpSecret`, `api_key`, `apiKey`).
- Authorization headers (`Bearer ...`) and URL query secrets (`?key=...`, `?corpsecret=...`, `?access_token=...`).
- Every CLI write (`stdout` / `stderr`), MCP response line, HTTP gateway response, `BridgeError` message, and `audit.log` entry passes through `redactSecrets()`.
