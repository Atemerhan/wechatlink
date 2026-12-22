# Publish Checklist (`wechatlink` — WeChatLink)

> **Current Status: PUBLISHED on GitHub (2026-12-22, v0.1.1 ready)** — https://github.com/Atemerhan/wechatlink (public, topics set, CI enabled). Real Tencent iLink QR login, inbound text polling, and outbound text reply via `wechatlink exec` live-verified on real WeChat on 2026-12-22 (media, typing indicators, live WeCom, and third-party agent hosts remain offline mock-tested / not yet live-verified). npm package not yet published.

---

## 1. Package & Repository Naming Metadata

- **Brand & Package Name**: `wechatlink` (**WeChatLink — WeChat for Agents**)
- **CLI Binary Name**: `wechatlink` (`"bin": { "wechatlink": "src/cli.js" }`)
- **npm Package Name Availability Note (IMPORTANT)**:
  - Availability of unscoped `"wechatlink"` on npm has **NOT** been verified offline (do **not** claim availability before checking online at publish time).
  - Check availability right before publishing:
    ```bash
    npm view wechatlink
    ```
  - **Fallback if unscoped `"wechatlink"` is already taken**: set `"name": "@atemerhan/wechatlink"` in `package.json` and publish with `npm publish --access public`. Keep `"bin": { "wechatlink": "src/cli.js" }` unchanged so the CLI command remains `wechatlink` either way.
- **Honest Collision Note**:
  - Similar names exist in open source: PyPI has an unrelated Python iLink SDK named `wechat-link`, and GitHub has several `wechat-agent-bridge` repositories. This project is **WeChatLink (`wechatlink`)** for Node.js (`>= 20`, zero dependencies, unified Module A iLink bot + Module B forward/draft/approve & official WeCom + MCP + HTTP gateway + adapters).
- **Suggested One-Line GitHub Description**:
  `WeChatLink — WeChat for Agents | 零依赖微信 Agent 桥接库（MCP · HTTP Gateway · iLink/ClawBot 机器人 · 安全草稿审批 · 企业微信）for Claude Code, Codex, Antigravity, Grok, DeepSeek & Muse`
- **Suggested GitHub Topics**:
  `wechatlink`, `wechat`, `wecom`, `mcp`, `mcp-server`, `ai-agent`, `ilink`, `clawbot`, `claude-code`, `codex`, `antigravity`, `grok`, `deepseek`, `nodejs`, `zero-dependencies`, `human-in-the-loop`

---

## 2. Pre-Publish Verification Checklist

Run every check locally before creating or pushing the repository:

1. **Run the full offline test suite**:
   ```bash
   npm test
   ```
2. **Verify CLI help and offline Module B example**:
   ```bash
   node src/cli.js --help
   node examples/forward-draft-approve.mjs
   ```
3. **Scan working tree for accidental local state or secrets**:
   ```bash
   git status --ignored
   grep -RInE "state\.json|queue\.json|audit\.log|WECOM_CORP_SECRET=[^$]|WECHATLINK_API_KEY=[^$]" . || true
   ```
   Ensure no real `state.json`, `queue.json`, `audit.log`, `.env`, `bot_token`, `WECHATLINK_API_KEY`, or WeCom webhook keys exist in the directory.
4. **Repository URLs already point at `Atemerhan/wechatlink`** (done 2026-12-22):
   `package.json` (`repository`, `homepage`, `bugs`) and the `README.md` clone instructions already use the Atemerhan account; nothing to replace.
5. **Real Manual Smoke Tests & Live Verification Status (Updated 2026-12-22)**:
   - **Live-verified on real WeChat (2026-12-22)**: QR code login against real Tencent iLink (`https://ilinkai.weixin.qq.com`), inbound text message reception (`pollMessages`), and outbound text reply (`sendTextReply`) via `wechatlink exec` succeeded end-to-end; transient network retry & `init` echo self-test resilience added in `v0.1.1`.
   - **Still not live-verified (honest scope)**: media attachments, typing indicators, live WeCom endpoints, and third-party AI agent hosts (Claude Code, Codex, Antigravity, Grok, DeepSeek Harness, Muse) are tested offline via mocks only.
   - When re-running live smoke tests locally: run `node src/cli.js init`, verify the `"收到：<text>"` echo reply in your bot contact chat, and always keep `~/.wechatlink/` (and legacy `~/.wechat-agent-bridge/`) outside the repository or run `node src/cli.js logout` when finished.
   - If you use WeCom, test `WECOM_WEBHOOK_URL=... node src/cli.js wecom check` against a test group webhook.

---

## 3. GitHub Publish Steps (Executed by User)

```bash
# 1. Authenticate GitHub CLI (if not already logged in)
gh auth login

# 2. Initialize git repository if needed and review staged files
git init -b main
git status
git add .
git commit -m "feat: initial release of wechatlink (WeChat for Agents — Module A iLink + Module B approval queue, WeCom, MCP & HTTP gateway)"

# 3. Create public GitHub repository and push
gh repo create wechatlink \
  --public \
  --source=. \
  --remote=origin \
  --description "WeChatLink — WeChat for Agents | 零依赖微信 Agent 桥接库（MCP · HTTP Gateway · iLink/ClawBot · 安全草稿审批 · 企业微信）" \
  --push

# 4. (Optional) Add GitHub repository topics
gh repo edit \
  --add-topic wechatlink,wechat,wecom,mcp,mcp-server,ai-agent,ilink,clawbot,claude-code,codex,antigravity,grok,deepseek,nodejs,zero-dependencies,human-in-the-loop
```

---

## 4. Optional Later: npm Publish

Only if you decide to publish to npm later:

```bash
# 1. Check whether unscoped "wechatlink" is available on npm:
npm view wechatlink
# If 404 (not taken), keep "name": "wechatlink".
# If already taken, change "name" in package.json to "@atemerhan/wechatlink" (keep "bin": { "wechatlink": "src/cli.js" }).

# 2. Preview exact files included by package.json "files" whitelist:
npm pack --dry-run

# 3. Authenticate and publish:
npm login
npm publish --access public
```
