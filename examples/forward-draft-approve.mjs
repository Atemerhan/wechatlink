/**
 * WeChatLink — Offline runnable Module B end-to-end example:
 *   forward message -> create draft -> verify approval gate -> approve -> get copy-ready text.
 *
 * Uses a temporary local directory and makes ZERO network calls.
 *
 * Run:
 *   node examples/forward-draft-approve.mjs
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AUDIT_FILENAME, createBridge } from '../src/index.js';

async function main() {
  const tempDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wab-forward-demo-'));

  try {
    const bridge = createBridge({ dataDir: tempDataDir });

    console.log('=== WeChatLink Module B Demo: Forward -> Draft -> Approve -> Copy-Ready (Offline) ===\n');

    // 1. User forwards or pastes a friend/group message
    const inbox = await bridge.createForwardInbox({
      from: '陈敏（客户）',
      group: 'Q4 交付沟通群',
      text: '你好，请问下周二的线上演示环境能提前一天开放测试吗？',
    });
    console.log(`[1/4] Created forward inbox item: ${inbox.id} (status=${inbox.status})`);

    // 2. AI agent proposes a draft reply
    const draft = await bridge.createDraft({
      inbox_id: inbox.id,
      text: '陈总您好，可以的！我们会在下周一（提前一天）18:00 前完成部署并发您测试入口。',
    });
    console.log(`[2/4] Created pending draft:      ${draft.id} (status=${draft.status})`);

    // 3. Demonstrate strict approval gate before approval
    try {
      await bridge.getCopyReady(draft.id);
    } catch (err) {
      console.log(`[Gate] Copy before approval blocked as expected: [${err.code}]`);
    }

    // 4. User reviews and approves the draft
    const approved = await bridge.approveDraft(draft.id, {
      approved_by: 'local-demo-user',
    });
    console.log(
      `[3/4] Approved draft:             ${approved.id} (status=${approved.status}, by=${approved.approved_by})`
    );

    // 5. Retrieve copy-ready text for manual paste/send in WeChat
    const copyReady = await bridge.getCopyReady(draft.id);
    console.log(`[4/4] Copy-ready output (status=${copyReady.status}):\n`);
    console.log('------------------------------------------------------------');
    console.log(copyReady.text);
    console.log('------------------------------------------------------------');
    console.log(`Note: ${copyReady.note}\n`);

    const auditLines = (await fs.readFile(path.join(tempDataDir, AUDIT_FILENAME), 'utf8'))
      .trim()
      .split('\n');
    console.log(`Redacted audit log entries recorded: ${auditLines.length} (no message plaintext stored)`);
  } finally {
    await fs.rm(tempDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
