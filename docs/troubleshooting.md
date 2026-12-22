# Troubleshooting (`docs/troubleshooting.md`)

Start diagnostics at any time with:

```bash
node src/cli.js doctor
# Offline / local-only check:
node src/cli.js doctor --skip-network

# Validate Enterprise WeChat (WeCom) env configuration without network calls:
node src/cli.js wecom check --skip-network
```

---

## 1. Module A — Tencent iLink / ClawBot Bot Channel

### `QR code expired before confirmation`
- **Cause**: The QR login ticket timed out before confirmation on your phone.
- **Fix**: Re-run `node src/cli.js init` and scan/confirm promptly.

### `[SESSION_EXPIRED]` (`errcode -14`)
- **Cause**: The locally saved `bot_token` session expired upstream.
- **Fix**: Re-run `node src/cli.js init` to scan a fresh QR code and rotate `state.json`.

### Sent a message in WeChat, but `poll` returns `[]`
- **Cause 1**: You messaged a personal friend or regular WeChat group instead of your **dedicated iLink / ClawBot bot contact**. Module A only receives messages sent directly to your bot contact.
- **Cause 2**: `WECHATLINK_ALLOWLIST` (or `WECHAT_BRIDGE_ALLOWLIST`) is set and filters out your `from_user_id`.
- **Fix**: Check `node src/cli.js doctor` to inspect `Allowlist`, and verify you are chatting inside the bot contact window. (For personal friend/group messages, use Module B's `inbox add` / `forward` workflow instead.)

### `[MISSING_CONTEXT_TOKEN]`
- **Cause**: `sendTextReply` was called without an inbound `context_token`. Module A is strictly reply-only and cannot send unsolicited messages.
- **Fix**: Pass both `to_user_id: msg.from_user_id` and `context_token: msg.context_token` from an item returned by `pollMessages()`.

### `[RATE_LIMITED]`
- **Cause**: Two `sendTextReply` calls occurred within `minSendIntervalMs` (default `1000` ms).
- **Fix**: Wait `err.details.retry_after_ms` (or `>= 1100` ms) between replies, or adjust `minSendIntervalMs` in `createBridge()`.

### `state.json permissions are broader than 0600`
- **Cause**: File permissions on `~/.wechatlink/state.json` (or legacy `~/.wechat-agent-bridge/state.json`) were widened manually.
- **Fix**: Run `chmod 600 ~/.wechatlink/state.json` and `chmod 700 ~/.wechatlink` (or on `~/.wechat-agent-bridge` if using the legacy path).

---

## 2. Module B — Approval Queue & Copy-Ready Workflow

### `[APPROVAL_REQUIRED]` when running `draft copy <id>` or `wecom send --draft <id>`
- **Cause**: Draft status is still `"pending"`, `"rejected"`, or (for `sendApprovedDraft`) already `"sent"`.
- **Fix**:
  1. Inspect drafts: `node src/cli.js draft list`
  2. Approve a pending draft: `node src/cli.js draft approve <draft_id>`
  3. Then run `node src/cli.js draft copy <draft_id>` (for personal manual paste) or `node src/cli.js wecom send --draft <draft_id>` (for WeCom).

### `[INVALID_STATE]` when approving a rejected draft
- **Cause**: Once a draft is rejected via `draft reject <id>`, it cannot be re-approved.
- **Fix**: Create a revised draft for the same inbox item: `node src/cli.js draft create --inbox <inbox_id> --text "..."`.

### Why didn't `draft copy` automatically send to my personal WeChat friend/group?
- **By design**: Tencent provides no official personal-account messaging API. Unofficial personal-account automation risks permanent WeChat account bans and ToS violations. Always copy the output text and paste/send it manually in WeChat.

---

## 3. Enterprise WeChat (WeCom / 企业微信)

### `[CONFIG_MISSING]` in `wecom check` or `wecom send`
- **Cause**: Neither `WECOM_WEBHOOK_URL` nor a complete set of Enterprise App variables (`WECOM_CORP_ID`, `WECOM_CORP_SECRET`, `WECOM_AGENT_ID`, `WECOM_TO_USER`) was set.
- **Fix**:
  - For a WeCom group robot webhook:
    ```bash
    export WECOM_WEBHOOK_URL="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=YOUR_KEY"
    ```
  - Or for an Enterprise WeCom application:
    ```bash
    export WECOM_CORP_ID="ww_..."
    export WECOM_CORP_SECRET="..."
    export WECOM_AGENT_ID="1000002"
    export WECOM_TO_USER="userid1|userid2"
    ```
  - Verify locally with `node src/cli.js wecom check --skip-network`.

### `[CONFIG_INVALID]`
- **Cause**: `WECOM_WEBHOOK_URL` is not a valid `http(s)://` URL, or `WECOM_AGENT_ID` is not a positive integer.
- **Fix**: Double-check environment variable formatting (note: error outputs deliberately omit raw values so accidentally pasted secrets are never echoed).

---

## 4. MCP Integration Issues

### MCP host fails to start server
- Verify `node -v` is `v20.0.0` or newer in the environment used by your MCP host (`which node && node -v`).
- Use an **absolute path** to `src/cli.js` in `args`: `["/ABS/PATH/TO/wechatlink/src/cli.js", "mcp"]` (or `npx -y wechatlink mcp` after npm publish).

### Gating `draft_approve` in MCP Hosts
- In MCP hosts (Claude Code, Codex, Antigravity, Grok Build CLI, DeepSeek Harness `dsh`), keep tool confirmation enabled for `draft_approve` so the AI agent cannot mark its own draft approved without your explicit click/confirmation.

---

## 5. HTTP Gateway & Adapters

### `[AUTH_CONFIG_REQUIRED]` when starting `wechatlink gateway`
- **Cause**: `wechatlink gateway` requires a Bearer API key by default and refuses to start unauthenticated.
- **Fix**: Set `WECHATLINK_API_KEY` (or pass `--api-key <key>`). For strictly local-only development without auth, pass `--allow-no-auth-localhost` while bound to `127.0.0.1`. Never expose the gateway publicly without HTTPS + a reverse proxy and a strong `WECHATLINK_API_KEY`.
