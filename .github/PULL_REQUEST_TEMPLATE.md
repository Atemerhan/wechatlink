## Summary

- What does this PR change and why?

## Safety & Quality Checklist

- [ ] Adheres strictly to `SECURITY.md` (no password login, no private personal-WeChat protocol simulation, no Hook/DLL injection, no UI/OCR automation).
- [ ] Keeps **zero runtime dependencies** in `package.json` (Node.js `>= 20` built-ins only).
- [ ] Preserves `APPROVAL_REQUIRED` enforcement on Module B copy-ready and outbound WeCom/provider dispatches.
- [ ] Redacts all secrets/tokens from CLI output, MCP responses, errors, and `audit.log` (never logs raw message plaintext in `audit.log`).
- [ ] Updates `src/index.d.ts` (and docs/README if public behavior changed).
- [ ] Passes offline tests (`npm test`, `node src/cli.js --help`, `node examples/forward-draft-approve.mjs`) with zero external network calls.
