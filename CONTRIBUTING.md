# Contributing to `WeChatLink` (`wechatlink`)

Thank you for your interest in contributing to `WeChatLink`!

## Non-Negotiable Safety Boundaries

Before opening an issue or pull request, please review [SECURITY.md](SECURITY.md). We **will immediately close/reject** any proposal or code that introduces:

- WeChat password login or SMS credential handling
- Private personal-WeChat client protocol simulation or reverse engineering
- Client memory hooking, DLL/dylib injection, or UI/accessibility/OCR automation of personal WeChat
- Account-ban or detection evasion mechanisms
- Bypasses around the Module B `APPROVAL_REQUIRED` human approval gate

Extensions must stick strictly to **official documented APIs** (such as Tencent iLink / ClawBot bot channel or official Enterprise WeChat / WeCom endpoints) or **human-in-the-loop manual copy/paste** workflows via the [Provider Interface](docs/providers.md).

## Engineering Standards

1. **Zero Runtime Dependencies**:
   - Use built-in Node.js (`>= 20`) ESM APIs only (`fetch`, `node:fs`, `node:http`, `node:crypto`, `node:readline`, `node:test`). Do not add runtime packages to `package.json`.
2. **Offline Mock Tests Only**:
   - Tests must **never** make real network requests to Tencent, WeChat, or WeCom servers, and must **never** require real credentials.
   - Use `test/mock-ilink-server.js` and `test/mock-wecom-server.js` bound to `127.0.0.1` ephemeral ports and temporary directories (`os.tmpdir()`).
3. **Secret Redaction & `0600` Storage**:
   - Never log or return raw `bot_token`, `WECOM_CORP_SECRET`, webhook `key` query strings, or WeCom `access_token` values.
   - Assert in tests that fake secrets (e.g. `test-bot-token-SECRET`, `wecom-secret-SECRET`) never appear in outputs, errors, or `audit.log`.
4. **Keep TypeScript Declarations Updated**:
   - When adding or modifying public exports in `src/`, update `src/index.d.ts` (and `src/providers.d.ts`, `src/wecom.d.ts`, `src/mcp.d.ts`, `src/gateway.d.ts`, `src/adapters.d.ts` if applicable).

## Local Verification Before Submitting a PR

```bash
npm test
node src/cli.js --help
node examples/forward-draft-approve.mjs
```
