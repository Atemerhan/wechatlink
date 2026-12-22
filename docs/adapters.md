# Agent Adapters & HTTP Gateway Guide (`docs/adapters.md`)

WeChatLink (**WeChat for Agents**) exposes the same unified Module A (Tencent iLink / ClawBot QR bot channel) and Module B (approval-gated `forward` assistant & official WeCom) core across **five standard integration surfaces** so both local CLI agents and cloud/hosted agents can connect cleanly:

1. **MCP stdio Server** (`wechatlink mcp` / `src/mcp.js`)
2. **Bearer-Authenticated HTTP Gateway** (`wechatlink gateway` / `src/gateway.js`)
3. **HTTP Webhook Adapter** (`wechatlink webhook` / `createWebhookAdapter` in `src/adapters.js`)
4. **Shell-Command Adapter** (`wechatlink exec` / `createCommandAdapter` in `src/adapters.js`)
5. **Node.js ESM Library API** (`src/index.js` + TypeScript declarations `src/index.d.ts`)

> **Honest Verification Policy**: Real Tencent iLink QR login, inbound text polling, and outbound text reply via `wechatlink exec` were live-verified against real WeChat on 2026-12-22. Media items, typing indicators, live WeCom endpoints, HTTP gateway/webhook live deployments, and all third-party AI agent hosts below are tested offline against local `127.0.0.1` mock servers (`npm test`) and are **not yet live-verified**.

---

## 1. Per-Agent Integration Details

### 1.1 Claude Code / Codex / Antigravity (Local MCP Hosts)
- **Interface**: MCP stdio (`JSON-RPC 2.0`)
- **Status**: Config provided · MCP stdio mock-tested · Not live-verified
- **Setup**:
  - Before npm publish: run `node /ABS/PATH/TO/wechatlink/src/cli.js mcp`
  - After npm publish: run `npx -y wechatlink mcp`
  - Recommended host safety setting: keep human-in-the-loop tool confirmation enabled on `draft_approve`.

### 1.2 Grok Build CLI vs. Grok Bot (Cloud)
- **Grok Build CLI (local developer CLI)**:
  - **Interface**: MCP stdio
  - **Status**: Config provided · Not live-verified
  - **Command**:
    ```bash
    # Before npm publish (local repository clone):
    grok mcp add wechatlink -- node /ABS/PATH/TO/wechatlink/src/cli.js mcp

    # After npm publish:
    grok mcp add wechatlink -- npx -y wechatlink mcp
    ```
- **Grok Bot (cloud product)**:
  - **Important distinction**: Cloud Grok Bot is separate from the local Grok Build CLI and cannot spawn a local `stdio` MCP subprocess on your machine.
  - **Interface**: Connect via a self-hosted **WeChatLink HTTP Gateway** (behind HTTPS + reverse proxy with Bearer auth) or bridge inbound messages to your cloud bot backend via the **Webhook Adapter** (`wechatlink webhook --url <https://your-bot-endpoint>`).
  - **Status**: `via-HTTP` (HTTP gateway & webhook adapter mock-tested offline; not native/live-verified).

### 1.3 DeepSeek Harness (`dsh`)
- **Interface**: MCP client (`stdio` / `http` / `sse` via `@deepseek-ai/dsh-mcp-client` or community MCP managers)
- **Status**: Config provided · Not live-verified (native `dsh` plugin route is on the Roadmap)
- **Setup** (`Settings → MCP → Add stdio server`):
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
  *(After npm publish, you may use `"command": "npx", "args": ["-y", "wechatlink", "mcp"]`.)*

### 1.4 Muse
- **Path 1 — Local / Sandboxed Shell-Access Agent**:
  - When Muse runs in an environment with shell or Node.js access alongside your local session, invoke the `wechatlink` CLI (`poll`, `inbox`, `draft`, `status`) or import `createBridge()` directly.
- **Path 2 — Custom Connector / API-Access Flow**:
  - Run `wechatlink gateway` on a self-hosted machine behind an HTTPS reverse proxy with a strong `WECHATLINK_API_KEY`, and point Muse's custom HTTP connector / API tool definitions at the REST endpoints documented in Section 2 below.
- **Status**: HTTP gateway & CLI mock-tested offline · Muse live connection not verified.

### 1.5 Any Other Bot, Framework, or Language (Python, Go, FastAPI, LangChain, Dify, etc.)
- Use **Webhook Adapter** (`wechatlink webhook --url ...`) if your agent already exposes an HTTP endpoint.
- Use **Shell-Command Adapter** (`wechatlink exec -- ...`) if your agent is a CLI script or binary in any language.
- Use **HTTP Gateway** (`wechatlink gateway`) if your agent prefers polling and calling REST endpoints directly.
- **Status**: `wechatlink exec` live-verified with real WeChat iLink text messaging (2026-12-22); `webhook` and `gateway` mock-tested offline.

---

## 2. HTTP Gateway Reference (`src/gateway.js`)

### Starting the Gateway

```bash
export WECHATLINK_API_KEY="replace-with-32-byte-random-hex-secret"
node src/cli.js gateway --host 127.0.0.1 --port 8787
```

- **Authentication**:
  - Required by default (`WECHATLINK_API_KEY` env var or `--api-key <key>`).
  - Every request except `GET /health` must send header:
    `Authorization: Bearer <WECHATLINK_API_KEY>`
  - Validated with constant-time HMAC-SHA256 comparison (`crypto.timingSafeEqual`). Missing or wrong keys receive HTTP `401` with `{ "ok": false, "error": "UNAUTHORIZED", "code": "UNAUTHORIZED", "message": "..." }`.
  - **Local dev override**: Passing `--allow-no-auth-localhost` permits starting without a key **only** when `--host` is loopback (`127.0.0.1`, `::1`, `localhost`), and prints a loud warning to `stderr`. Non-loopback binds without an API key are always rejected.

### Endpoints (JSON)

| Method & Path | Auth | Request Query / JSON Body | Success Response (`200`) |
| --- | --- | --- | --- |
| `GET /health` | **None** | — | `{ "ok": true, "name": "wechatlink" }` (no secrets or session details) |
| `GET /status` | Bearer | — | Redacted `BridgeStatus` (`logged_in`, `has_token`, `cursor_present`, `allowlist`, ...) |
| `POST /poll` | Bearer | `{}` (optional) | `NormalizedInboundMessage[]` |
| `POST /send-reply` | Bearer | `{ "to_user_id": "...", "context_token": "...", "text": "..." }` | `{ "ok": true, "client_id": "..." }` |
| `GET /inbox` | Bearer | `?provider=forward&status=open` (optional) | `InboxItem[]` |
| `POST /inbox` | Bearer | `{ "text": "...", "from"?: "...", "group"?: "...", "provider"?: "forward" \| "wecom" }` | Created `InboxItem` |
| `GET /drafts` | Bearer | `?inbox_id=...&status=pending` (optional) | `DraftItem[]` |
| `POST /drafts` | Bearer | `{ "inbox_id": "...", "text": "..." }` | Created `DraftItem` (`status: "pending"`) |
| `POST /drafts/:id/approve` | Bearer | `{ "approved_by"?: "..." }` (optional) | Approved `DraftItem` (`status: "approved"`) |
| `POST /drafts/:id/reject` | Bearer | `{}` (optional) | Rejected `DraftItem` (`status: "rejected"`) |
| `GET /drafts/:id/copy-ready` | Bearer | — | `CopyReadyResult` (`status: "copy_ready"`, `text`, `note`); returns HTTP `403` `APPROVAL_REQUIRED` if unapproved |

### Gateway Security Notes

1. **Keep bound to `127.0.0.1` whenever possible**: Local processes and local reverse proxies can reach `127.0.0.1:8787` without exposing raw HTTP on LAN/WAN interfaces.
2. **Never expose publicly without TLS + Reverse Proxy**: `src/gateway.js` is a lightweight plain-HTTP localhost server. Before connecting a cloud service (such as Muse custom connectors or remote webhooks), terminate TLS (`https://`) in Nginx, Caddy, Traefik, or Cloudflare Tunnel, enforce rate limits / IP allowlists, and forward to `http://127.0.0.1:8787`.
3. **Rotate keys & keep human approval**: Treat `WECHATLINK_API_KEY` like any bearer credential (generate at least 32 random bytes). Keep Module B `POST /drafts/:id/approve` gated by a human action in your agent workflow.

---

## 3. Webhook Adapter Reference (`src/adapters.js`)

Polls Module A inbound bot messages, `POST`s each message as JSON to your HTTP endpoint, and sends any returned reply back into the WeChat bot chat via `sendTextReply` (respecting `allowlist` and `minSendIntervalMs` rate limits).

### CLI Usage

```bash
node src/cli.js webhook \
  --url http://127.0.0.1:9000/inbound \
  --header "X-Webhook-Secret: my-local-token" \
  --poll-interval-ms 2000
```

*(Add `--once` to execute a single poll-forward-reply pass and exit with a JSON summary.)*

### Webhook Payload & Response Contract

- **Outbound `POST` JSON sent to `--url`**:
  ```json
  {
    "id": "msg_101",
    "from_user_id": "wxid_sender_01",
    "text": "你好，帮我查一下今日待办",
    "context_token": "ctx_tok_101",
    "received_at": "2026-12-22T09:50:00.000Z"
  }
  ```
  *(When an inbound iLink message contains non-text entries, `item_types` and raw `non_text_items` metadata are also included; pure-text messages keep the exact 5-key shape above.)*
- **Expected Webhook Response**:
  - Return `{ "text": "这是你的待办列表..." }` **or** `{ "reply": "这是你的待办列表..." }` (both keys are accepted).
  - Return HTTP `204`, an empty body, `{}` or `{ "text": "" }` when no reply should be sent (`handleMessage` resolves to `null`).

### Programmatic Usage

```js
import { createBridge, createWebhookAdapter, runAdapterOnce } from '../src/index.js';

const bridge = createBridge();
const adapter = createWebhookAdapter({
  url: 'http://127.0.0.1:9000/inbound',
  timeoutMs: 15000,
});

const summary = await runAdapterOnce({ bridge, adapter });
console.log(summary); // { polled, replied, skipped, replies }
```

---

## 4. Shell-Command Adapter Reference (`src/adapters.js`)

Spawns a local executable for each inbound bot message without a shell (`spawn(command, args, { shell: false })`), passes the normalized message JSON on `stdin` plus convenience environment variables, and uses **trimmed `stdout`** as the reply text (empty `stdout` = no reply).

### CLI Usage & Quoting Notes

Use `--` before the target executable so any flags belonging to your command (such as `node -e` or `python3 -u`) are passed directly to the child process rather than parsed by `wechatlink`:

```bash
# Node one-liner reading environment variables:
node src/cli.js exec -- node -e 'console.log("Echo: " + process.env.WECHATLINK_MESSAGE_TEXT)'

# Python script reading full JSON from stdin:
node src/cli.js exec -- python3 /path/to/handler.py --model local
```

- **Why `shell: false` by default?** Passing `command` and `args` directly to `child_process.spawn` without `/bin/sh -c` prevents shell metacharacter injection from untrusted message text. Do not interpolate message text into shell command strings—always read from `stdin` JSON or `WECHATLINK_MESSAGE_TEXT` inside your script.

### Child Process Inputs & Outputs

- **`stdin`**: Single-line JSON `{ id, from_user_id, text, context_token, received_at }\n` (plus `item_types` and `non_text_items` when non-text items are present).
- **Environment variables**:
  - `WECHATLINK_MESSAGE_TEXT`: Inbound plain text (or `""` for non-text items).
  - `WECHATLINK_FROM_USER_ID`: Sender ID (`from_user_id`).
  - `WECHATLINK_MESSAGE_ID`: Message ID string (if present).
  - `WECHATLINK_ITEM_TYPES`: Comma-separated `item_list` type IDs (e.g. `"1"` or `"1,2"`).
- **`stdout`**: Trimmed UTF-8 text is sent back as the WeChat bot reply. Empty/whitespace-only `stdout` sends nothing (`null`).
- **Exit code**: Exit `0` on success; non-zero exit codes raise structured `BridgeError('COMMAND_ERROR')`.
