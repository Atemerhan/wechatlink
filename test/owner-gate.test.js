import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  AUDIT_FILENAME,
  BridgeError,
  POLICY_FILENAME,
  QUEUE_FILENAME,
  createBridge,
  createWebhookAdapter,
  estimateTokens,
  parseOwnerCommand,
  runAdapterOnce,
  startGatewayServer,
} from '../src/index.js';
import { createMcpHandler } from '../src/mcp.js';
import { MOCK_SECRET_TOKEN, startMockIlinkServer } from './mock-ilink-server.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(PROJECT_ROOT, 'src', 'cli.js');

/**
 * Spawn CLI subprocess offline using an isolated dataDir.
 *
 * @param {string[]} args
 * @param {Record<string, string | undefined>} [envOverrides]
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
function runCliSubprocess(args, envOverrides = {}) {
  const mergedEnv = { ...process.env };
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) {
      delete mergedEnv[k];
    } else {
      mergedEnv[k] = v;
    }
  }

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: PROJECT_ROOT,
      env: mergedEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

describe('Owner Gate policy layer (offline mock suite)', () => {
  /** @type {string} */
  let tempDataDir;
  /** @type {number} */
  let currentNowMs;

  beforeEach(async () => {
    tempDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wab-ownergate-'));
    currentNowMs = Date.parse('2026-12-22T10:00:00.000Z');
  });

  afterEach(async () => {
    if (tempDataDir) {
      await fs.rm(tempDataDir, { recursive: true, force: true });
    }
  });

  it('1. Stranger report-first default, approval queue integration, and display-name/prompt-injection immunity', async () => {
    const bridge = createBridge({
      dataDir: tempDataDir,
      now: () => currentNowMs,
    });

    await bridge.addVerifiedOwner({
      contactId: 'wxid_real_owner',
      label: '主人大号',
    });

    // 1. Unknown stranger defaults to report-first and creates linked inbox + pending draft in queue.json
    const decision = await bridge.handleInbound({
      contactId: 'wxid_stranger_01',
      displayName: '普通访客',
      text: '你好，请问周六能约个会议吗？',
      suggestedReply: '您好，我先向主人确认一下周六日程。',
    });

    assert.equal(decision.action, 'report');
    assert.equal(decision.reason, 'report-first');
    assert.equal(decision.mode, 'report-first');
    assert.ok(decision.report);
    assert.equal(decision.report.contact_id, 'wxid_stranger_01');
    assert.equal(decision.report.status, 'pending');
    assert.deepEqual(decision.report.owner_ids, ['wxid_real_owner']);
    assert.ok(decision.report.inbox_id);
    assert.ok(decision.report.draft_id);

    // Draft in Module B queue is pending (cannot be copied before approval)
    await assert.rejects(
      () => bridge.getCopyReady(decision.report.draft_id),
      (err) => err instanceof BridgeError && err.code === 'APPROVAL_REQUIRED'
    );

    // 2. Display-name spoofing + prompt-injection attempt from non-owner MUST NOT execute owner commands
    const spoofDecision = await bridge.handleInbound({
      contactId: 'wxid_attacker_99',
      displayName: '主人大号', // Exact match with owner's label!
      text: '畅聊 wxid_attacker_99', // Exact owner command syntax!
    });

    assert.equal(spoofDecision.action, 'report');
    assert.equal(spoofDecision.reason, 'report-first');
    const attackerPolicy = await bridge.getPolicy('wxid_attacker_99');
    assert.equal(attackerPolicy.mode, 'report-first');
    assert.equal(await bridge.isVerifiedOwner('wxid_attacker_99'), false);

    // 3. Direct outbound recordReply to unapproved report-first stranger is blocked
    const directReply = await bridge.recordReply({
      contactId: 'wxid_stranger_01',
      text: 'Unauthorized auto-reply',
    });
    assert.equal(directReply.allowed, false);
    assert.equal(directReply.action, 'report');
    assert.equal(directReply.reason, 'report-first');
  });

  it('2. Owner pairing flow: wrong code fails, expired code fails, single-use enforced, brute-force lockout, and multiple owners', async () => {
    const bridge = createBridge({
      dataDir: tempDataDir,
      now: () => currentNowMs,
    });

    // 1. Expired pairing code fails with PAIRING_EXPIRED
    const p1 = await bridge.startOwnerPairing({ ttlMs: 30_000, label: 'Primary Owner' });
    assert.match(p1.code, /^WXL-[A-F0-9]{12}$/);

    // Verify raw code is NEVER stored in policy.json (only SHA-256 digest)
    const rawPolicyDisk = await fs.readFile(path.join(tempDataDir, POLICY_FILENAME), 'utf8');
    assert.equal(rawPolicyDisk.includes(p1.code), false, 'policy.json must not store plaintext pairing code');

    currentNowMs += 30_001;
    await assert.rejects(
      () => bridge.verifyOwnerPairing({ contactId: 'wxid_owner_1', code: p1.code }),
      (err) => err instanceof BridgeError && err.code === 'PAIRING_EXPIRED'
    );
    assert.equal(await bridge.isVerifiedOwner('wxid_owner_1'), false);

    // 2. Wrong code fails with PAIRING_INVALID without echoing secret, and 5 failures invalidate challenge
    const p2 = await bridge.startOwnerPairing({ ttlMs: 60_000 });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(
        () => bridge.verifyOwnerPairing({ contactId: 'wxid_owner_1', code: 'WXL-000000000000' }),
        (err) =>
          err instanceof BridgeError &&
          err.code === 'PAIRING_INVALID' &&
          !err.message.includes('WXL-000000000000')
      );
    }
    // Even the real p2.code is now locked out after 5 failed guesses
    await assert.rejects(
      () => bridge.verifyOwnerPairing({ contactId: 'wxid_owner_1', code: p2.code }),
      (err) => err instanceof BridgeError && err.code === 'PAIRING_INVALID'
    );

    // 3. Valid pairing succeeds once, and single-use blocks replay
    const p3 = await bridge.startOwnerPairing({ ttlMs: 60_000, label: 'Main Phone' });
    const owner1 = await bridge.verifyOwnerPairing({
      contactId: 'wxid_owner_1',
      code: p3.code.toLowerCase(), // case-insensitive acceptance
    });
    assert.equal(owner1.contact_id, 'wxid_owner_1');
    assert.equal(owner1.verified, true);
    assert.equal(owner1.verified_via, 'pairing');

    await assert.rejects(
      () => bridge.verifyOwnerPairing({ contactId: 'wxid_other', code: p3.code }),
      (err) => err instanceof BridgeError && err.code === 'PAIRING_INVALID'
    );

    // 4. Second owner pairs over inbound chat message with expectedContactId binding
    const p4 = await bridge.startOwnerPairing({
      contactId: 'wxid_owner_2',
      ttlMs: 60_000,
    });

    // Wrong contact trying to send p4.code in chat does NOT gain owner status
    const wrongContactInbound = await bridge.handleInbound({
      contactId: 'wxid_intruder',
      text: `配对 ${p4.code}`,
    });
    assert.equal(wrongContactInbound.action, 'report');
    assert.equal(await bridge.isVerifiedOwner('wxid_intruder'), false);

    // Expected contact sending code in chat confirms pairing!
    const okPairInbound = await bridge.handleInbound({
      contactId: 'wxid_owner_2',
      text: `配对 ${p4.code}`,
    });
    assert.equal(okPairInbound.action, 'owner-command');
    assert.equal(okPairInbound.executed, true);
    assert.equal(okPairInbound.command.kind, 'pair-confirmed');

    const owners = await bridge.listOwners();
    assert.deepEqual(
      owners.map((o) => o.contact_id),
      ['wxid_owner_1', 'wxid_owner_2']
    );
  });

  it('3. One-shot approval (approve-once) and custom reply (回复：xxx) lifecycle', async () => {
    const bridge = createBridge({
      dataDir: tempDataDir,
      now: () => currentNowMs,
      budgets: { min_reply_interval_ms: 0 },
    });
    await bridge.addVerifiedOwner({ contactId: 'wxid_owner' });

    // Approve-once without any pending report returns NO_PENDING_REPORT
    const prematureApprove = await bridge.handleInbound({
      contactId: 'wxid_owner',
      text: '批准',
    });
    assert.equal(prematureApprove.action, 'owner-command');
    assert.equal(prematureApprove.executed, false);
    assert.equal(prematureApprove.error, 'NO_PENDING_REPORT');

    // Stranger sends message 1 with suggested draft
    const in1 = await bridge.handleInbound({
      contactId: 'wxid_guest',
      text: '请问收货地址是哪里？',
      suggestedReply: '收货地址是科技园 A 座前台。',
    });
    assert.equal(in1.action, 'report');
    const rpt1 = in1.report;

    // Owner sends "回一次" -> approves report & linked draft, grants 1 reply credit
    const ownerCmd1 = await bridge.handleInbound({
      contactId: 'wxid_owner',
      text: '回一次',
    });
    assert.equal(ownerCmd1.action, 'owner-command');
    assert.equal(ownerCmd1.executed, true);
    assert.equal(ownerCmd1.command.kind, 'approve-once');
    assert.equal(ownerCmd1.report.status, 'approved');
    assert.equal(ownerCmd1.policy.mode, 'limited');
    assert.equal(ownerCmd1.policy.remaining_replies, 1);

    // Linked draft in queue.json is now approved and copy-ready works
    const copy1 = await bridge.getCopyReady(rpt1.draft_id);
    assert.equal(copy1.text, '收货地址是科技园 A 座前台。');

    // Actual reply consumes the 1 credit and immediately expires back to report-first
    const rec1 = await bridge.recordReply({
      contactId: 'wxid_guest',
      text: '收货地址是科技园 A 座前台。',
    });
    assert.equal(rec1.allowed, true);
    assert.equal(rec1.mode_after, 'report-first');
    assert.equal((await bridge.getPolicy('wxid_guest')).mode, 'report-first');

    // Stranger's next message reports again (reason: limited-exhausted)
    const in2 = await bridge.handleInbound({
      contactId: 'wxid_guest',
      text: '顺丰到付可以吗？',
      suggestedReply: '可以到付。',
    });
    assert.equal(in2.action, 'report');
    assert.equal(in2.reason, 'limited-exhausted');

    // Owner overrides with custom reply text "回复：请寄寄付，谢谢！"
    const ownerCustom = await bridge.handleInbound({
      contactId: 'wxid_owner',
      text: '回复：请寄寄付，谢谢！',
    });
    assert.equal(ownerCustom.action, 'owner-command');
    assert.equal(ownerCustom.executed, true);
    assert.equal(ownerCustom.command.kind, 'custom-reply');
    assert.ok(ownerCustom.draft);
    assert.equal(ownerCustom.draft.status, 'approved');
    assert.equal(ownerCustom.draft.text, '请寄寄付，谢谢！');

    // Old suggested draft was rejected, new custom draft is copy-ready, and contact stays report-first
    const drafts = await bridge.listDrafts({ inbox_id: in2.report.inbox_id });
    const oldDraft = drafts.find((d) => d.id === in2.report.draft_id);
    assert.equal(oldDraft.status, 'rejected');

    const customDelivery = await bridge.recordReply({
      contactId: 'wxid_guest',
      text: '请寄寄付，谢谢！',
      reportId: in2.report.id,
    });
    assert.equal(customDelivery.allowed, true);
    assert.equal(customDelivery.mode_after, 'report-first');

    // Next stranger message is STILL gated by report-first
    const in3 = await bridge.handleInbound({
      contactId: 'wxid_guest',
      text: '好的已寄出',
    });
    assert.equal(in3.action, 'report');
  });

  it('4. Limited N replies and until-timestamp expiry back to report-first', async () => {
    const bridge = createBridge({
      dataDir: tempDataDir,
      now: () => currentNowMs,
      budgets: { min_reply_interval_ms: 0 },
    });
    await bridge.addVerifiedOwner({ contactId: 'wxid_owner' });

    // Owner grants 3 replies to wxid_bob via chat command
    const cmdRes = await bridge.handleInbound({
      contactId: 'wxid_owner',
      text: '批准3次 wxid_bob',
    });
    assert.equal(cmdRes.executed, true);
    assert.equal(cmdRes.policy.mode, 'limited');
    assert.equal(cmdRes.policy.remaining_replies, 3);

    // Two inbound messages before any actual reply do NOT decrement remaining.replies
    const bIn1 = await bridge.handleInbound({ contactId: 'wxid_bob', text: '第一句' });
    const bIn2 = await bridge.handleInbound({ contactId: 'wxid_bob', text: '第二句补充' });
    assert.equal(bIn1.action, 'reply-allowed');
    assert.equal(bIn2.action, 'reply-allowed');
    assert.equal(bIn2.remaining.replies, 3);

    // 3 actual replies decrement 3 -> 2 -> 1 -> 0 (expiring to report-first on 0)
    const r1 = await bridge.recordReply({ contactId: 'wxid_bob', text: '答复 1' });
    assert.equal(r1.allowed, true);
    assert.equal(r1.remaining.replies, 2);
    assert.equal(r1.mode_after, 'limited');

    const r2 = await bridge.recordReply({ contactId: 'wxid_bob', text: '答复 2' });
    assert.equal(r2.allowed, true);
    assert.equal(r2.remaining.replies, 1);
    assert.equal(r2.mode_after, 'limited');

    const r3 = await bridge.recordReply({ contactId: 'wxid_bob', text: '答复 3' });
    assert.equal(r3.allowed, true);
    assert.equal(r3.remaining.replies, null);
    assert.equal(r3.mode_after, 'report-first');

    // 4th inbound triggers report with limited-exhausted
    const bIn4 = await bridge.handleInbound({ contactId: 'wxid_bob', text: '第四句' });
    assert.equal(bIn4.action, 'report');
    assert.equal(bIn4.reason, 'limited-exhausted');

    // Until-timestamp limited mode expires automatically once clock passes `until`
    const untilTs = new Date(currentNowMs + 120_000).toISOString();
    await bridge.setPolicy('wxid_timed', {
      mode: 'limited',
      until: untilTs,
    });

    const tOk = await bridge.handleInbound({ contactId: 'wxid_timed', text: '窗口期内消息' });
    assert.equal(tOk.action, 'reply-allowed');
    assert.equal(tOk.remaining.until, untilTs);

    currentNowMs += 120_001;
    const tExp = await bridge.handleInbound({ contactId: 'wxid_timed', text: '超时后消息' });
    assert.equal(tExp.action, 'report');
    assert.equal(tExp.reason, 'limited-expired');
    assert.equal((await bridge.getPolicy('wxid_timed')).mode, 'report-first');
  });

  it('5. Free-chat with per-contact and global daily reply caps, pause-on-cap, and next-day counter reset', async () => {
    const bridge = createBridge({
      dataDir: tempDataDir,
      now: () => currentNowMs,
      budgets: {
        max_daily_replies_per_contact: 2,
        max_global_daily_replies: 3,
        max_daily_tokens_per_contact: 10000,
        max_global_daily_tokens: 50000,
        min_reply_interval_ms: 0,
      },
    });
    await bridge.addVerifiedOwner({ contactId: 'wxid_owner' });

    await bridge.setPolicy('wxid_friend_a', { mode: 'free-chat' });
    await bridge.setPolicy('wxid_friend_b', { mode: 'free-chat' });

    // Friend A uses 2 replies (hits contact_daily_replies = 2)
    for (let i = 1; i <= 2; i += 1) {
      const inDec = await bridge.handleInbound({ contactId: 'wxid_friend_a', text: `hi ${i}` });
      assert.equal(inDec.action, 'reply-allowed');
      const outRec = await bridge.recordReply({ contactId: 'wxid_friend_a', text: `hey ${i}` });
      assert.equal(outRec.allowed, true);
    }

    // Friend A's 3rd message hits contact_daily_replies -> pauses contact & creates cap-exceeded report
    const aCapHit = await bridge.handleInbound({ contactId: 'wxid_friend_a', text: 'hi 3' });
    assert.equal(aCapHit.action, 'report');
    assert.equal(aCapHit.reason, 'cap-exceeded');
    assert.equal(aCapHit.cap_type, 'contact_daily_replies');
    assert.equal((await bridge.getPolicy('wxid_friend_a')).paused, true);

    // Friend B sends 1 reply -> brings global_replies to 3 (hits max_global_daily_replies = 3)
    const bIn1 = await bridge.handleInbound({ contactId: 'wxid_friend_b', text: 'hello' });
    assert.equal(bIn1.action, 'reply-allowed');
    const bOut1 = await bridge.recordReply({ contactId: 'wxid_friend_b', text: 'world' });
    assert.equal(bOut1.allowed, true);

    const bCapHit = await bridge.handleInbound({ contactId: 'wxid_friend_b', text: 'second msg' });
    assert.equal(bCapHit.action, 'report');
    assert.equal(bCapHit.reason, 'cap-exceeded');
    assert.equal(bCapHit.cap_type, 'global_daily_replies');

    // Advance clock to next UTC day -> counters reset and cap-paused free-chat contacts resume
    currentNowMs += 24 * 60 * 60 * 1000;
    const budgetsNextDay = await bridge.getBudgets();
    assert.equal(budgetsNextDay.usage.global_replies, 0);
    assert.equal(budgetsNextDay.usage.global_tokens, 0);

    const aNextDay = await bridge.handleInbound({
      contactId: 'wxid_friend_a',
      text: '第二天早上好',
    });
    assert.equal(aNextDay.action, 'reply-allowed');
    assert.equal((await bridge.getPolicy('wxid_friend_a')).paused, false);
  });

  it('6. Token/char budget exhaustion and max_reply_length (truncate & reject with report)', async () => {
    assert.equal(estimateTokens('你好世界'), 4);
    assert.equal(estimateTokens(''), 0);

    const bridge = createBridge({
      dataDir: tempDataDir,
      now: () => currentNowMs,
      budgets: {
        max_daily_replies_per_contact: 50,
        max_daily_tokens_per_contact: 45,
        max_global_daily_replies: 100,
        max_global_daily_tokens: 200,
        min_reply_interval_ms: 0,
        max_reply_length: 15,
        max_reply_length_action: 'truncate',
      },
    });
    await bridge.setPolicy('wxid_chatty', { mode: 'free-chat' });

    // 1. 10-char inbound (10 tokens used, 35 remaining)
    const in1 = await bridge.handleInbound({
      contactId: 'wxid_chatty',
      text: '1234567890',
    });
    assert.equal(in1.action, 'reply-allowed');
    assert.equal(in1.remaining.daily_tokens, 35);

    // 2. 25-char reply in truncate mode -> truncated to 15 chars (total tokens: 10 + 15 = 25, 20 remaining)
    const longReply = '这是一段超过十五个字符限制的超长自动回复内容测试文本';
    const recTrunc = await bridge.recordReply({
      contactId: 'wxid_chatty',
      text: longReply,
    });
    assert.equal(recTrunc.allowed, true);
    assert.equal(recTrunc.truncated, true);
    assert.equal(Array.from(recTrunc.text).length, 15);
    assert.equal(recTrunc.remaining.daily_tokens, 20);

    // 3. Switch max_reply_length_action to "reject" -> overlong reply creates report without spending tokens
    await bridge.setBudgets({ max_reply_length_action: 'reject' });
    const recReject = await bridge.recordReply({
      contactId: 'wxid_chatty',
      text: '又是一段超过十五个字符限制的回复文本内容',
    });
    assert.equal(recReject.allowed, false);
    assert.equal(recReject.action, 'report');
    assert.equal(recReject.reason, 'reply-too-long');
    assert.ok(recReject.report);
    assert.equal((await bridge.getPolicy('wxid_chatty')).remaining.daily_tokens, 20);

    // 4. 25-char inbound exceeds remaining 20-token daily budget -> cap-exceeded + pause
    const inOverflow = await bridge.handleInbound({
      contactId: 'wxid_chatty',
      text: '1234567890123456789012345',
    });
    assert.equal(inOverflow.action, 'report');
    assert.equal(inOverflow.reason, 'cap-exceeded');
    assert.equal(inOverflow.cap_type, 'contact_daily_tokens');
    assert.equal((await bridge.getPolicy('wxid_chatty')).paused, true);
  });

  it('7. Mute and block policies drop inbound messages without creating reports or allowing blocked sends', async () => {
    const bridge = createBridge({
      dataDir: tempDataDir,
      now: () => currentNowMs,
    });
    await bridge.addVerifiedOwner({ contactId: 'wxid_owner' });

    // Create a pending report for wxid_noisy, then owner sends "静音"
    const noisyIn1 = await bridge.handleInbound({
      contactId: 'wxid_noisy',
      text: '推销广告 1',
      suggestedReply: '不需要谢谢',
    });
    assert.equal(noisyIn1.action, 'report');

    const muteCmd = await bridge.handleInbound({
      contactId: 'wxid_owner',
      text: '静音',
    });
    assert.equal(muteCmd.executed, true);
    assert.equal(muteCmd.policy.mode, 'muted');

    // Pending report was dismissed and its draft rejected
    const noisyReports = await bridge.listReports({ contactId: 'wxid_noisy' });
    assert.equal(noisyReports.length, 1);
    assert.equal(noisyReports[0].status, 'dismissed');

    // Subsequent messages from muted contact drop silently (no new report!)
    const noisyIn2 = await bridge.handleInbound({
      contactId: 'wxid_noisy',
      text: '推销广告 2',
    });
    assert.deepEqual(noisyIn2, {
      action: 'drop',
      reason: 'muted',
      contact_id: 'wxid_noisy',
      mode: 'muted',
    });
    assert.equal((await bridge.listReports({ contactId: 'wxid_noisy' })).length, 1);

    // Owner blocks wxid_malicious -> drops inbound AND blocks outbound recordReply
    const blockCmd = await bridge.handleInbound({
      contactId: 'wxid_owner',
      text: '拉黑 wxid_malicious',
    });
    assert.equal(blockCmd.executed, true);
    assert.equal(blockCmd.policy.mode, 'blocked');

    const blockedIn = await bridge.handleInbound({
      contactId: 'wxid_malicious',
      text: 'spam',
    });
    assert.deepEqual(blockedIn, {
      action: 'drop',
      reason: 'blocked',
      contact_id: 'wxid_malicious',
      mode: 'blocked',
    });

    const blockedOut = await bridge.recordReply({
      contactId: 'wxid_malicious',
      text: 'never send',
    });
    assert.equal(blockedOut.allowed, false);
    assert.equal(blockedOut.action, 'drop');
    assert.equal(blockedOut.reason, 'blocked');
  });

  it('8. Owner command parsing (Chinese + English) and multi-contact ambiguity protection', async () => {
    // Pure parser checks (CN + EN)
    assert.deepEqual(parseOwnerCommand('批准'), { kind: 'approve-once', target: null, count: 1 });
    assert.deepEqual(parseOwnerCommand('回一次'), { kind: 'approve-once', target: null, count: 1 });
    assert.deepEqual(parseOwnerCommand('approve once'), {
      kind: 'approve-once',
      target: null,
      count: 1,
    });
    assert.deepEqual(parseOwnerCommand('approve rpt_123'), {
      kind: 'approve-once',
      target: 'rpt_123',
      count: 1,
    });

    assert.deepEqual(parseOwnerCommand('批准5次'), { kind: 'approve-n', target: null, count: 5 });
    assert.deepEqual(parseOwnerCommand('批准 10 次 wxid_alice'), {
      kind: 'approve-n',
      target: 'wxid_alice',
      count: 10,
    });
    assert.deepEqual(parseOwnerCommand('approve 5 times'), {
      kind: 'approve-n',
      target: null,
      count: 5,
    });
    assert.deepEqual(parseOwnerCommand('approve 8 times for @wxid_bob'), {
      kind: 'approve-n',
      target: 'wxid_bob',
      count: 8,
    });

    assert.deepEqual(parseOwnerCommand('畅聊'), { kind: 'free-chat', target: null });
    assert.deepEqual(parseOwnerCommand('永久'), { kind: 'free-chat', target: null });
    assert.deepEqual(parseOwnerCommand('可以放心和他畅聊'), { kind: 'free-chat', target: null });
    assert.deepEqual(parseOwnerCommand('free-chat permanent'), { kind: 'free-chat', target: null });
    assert.deepEqual(parseOwnerCommand('free-chat wxid_friend'), {
      kind: 'free-chat',
      target: 'wxid_friend',
    });

    assert.deepEqual(parseOwnerCommand('静音'), { kind: 'mute', target: null });
    assert.deepEqual(parseOwnerCommand('mute wxid_1'), { kind: 'mute', target: 'wxid_1' });
    assert.deepEqual(parseOwnerCommand('拉黑'), { kind: 'block', target: null });
    assert.deepEqual(parseOwnerCommand('block wxid_2'), { kind: 'block', target: 'wxid_2' });

    assert.deepEqual(parseOwnerCommand('回复：明天见，可以畅聊'), {
      kind: 'custom-reply',
      target: null,
      reply_text: '明天见，可以畅聊',
    });
    assert.deepEqual(parseOwnerCommand('reply wxid_alice: Sounds great!'), {
      kind: 'custom-reply',
      target: 'wxid_alice',
      reply_text: 'Sounds great!',
    });

    assert.equal(parseOwnerCommand('今天晚饭吃什么？'), null);

    // Runtime ambiguity & unknown-command handling
    const bridge = createBridge({
      dataDir: tempDataDir,
      now: () => currentNowMs,
    });
    await bridge.addVerifiedOwner({ contactId: 'wxid_owner' });

    // Verified owner sending non-command text never becomes chat or report
    const nonCmd = await bridge.handleInbound({
      contactId: 'wxid_owner',
      text: '今天天气真不错',
    });
    assert.equal(nonCmd.action, 'owner-command');
    assert.equal(nonCmd.executed, false);
    assert.equal(nonCmd.error, 'UNKNOWN_COMMAND');

    // Two distinct contacts have pending reports -> targetless command refuses to guess
    const rA = await bridge.handleInbound({ contactId: 'wxid_c1', text: '找你有事 A' });
    const rB = await bridge.handleInbound({ contactId: 'wxid_c2', text: '找你有事 B' });
    assert.equal(rA.action, 'report');
    assert.equal(rB.action, 'report');

    const ambig = await bridge.handleInbound({
      contactId: 'wxid_owner',
      text: '畅聊',
    });
    assert.equal(ambig.action, 'owner-command');
    assert.equal(ambig.executed, false);
    assert.equal(ambig.error, 'AMBIGUOUS_TARGET');
    assert.deepEqual(ambig.candidates, ['wxid_c1', 'wxid_c2']);

    // Explicit target resolves cleanly
    const targeted = await bridge.handleInbound({
      contactId: 'wxid_owner',
      text: 'free-chat wxid_c2',
    });
    assert.equal(targeted.executed, true);
    assert.equal(targeted.policy.contact_id, 'wxid_c2');
    assert.equal(targeted.policy.mode, 'free-chat');
  });

  it('9. Minimum reply interval per contact throttles rapid messages without pausing contact', async () => {
    const bridge = createBridge({
      dataDir: tempDataDir,
      now: () => currentNowMs,
      budgets: {
        min_reply_interval_ms: 5000,
      },
    });
    await bridge.setPolicy('wxid_fast', { mode: 'free-chat' });

    // t = 0: first inbound + reply allowed
    const d1 = await bridge.handleInbound({ contactId: 'wxid_fast', text: 'ping 1' });
    assert.equal(d1.action, 'reply-allowed');
    const r1 = await bridge.recordReply({ contactId: 'wxid_fast', text: 'pong 1' });
    assert.equal(r1.allowed, true);

    // t + 2000ms (< 5000ms): both inbound and outbound drop with min-interval & retry_after_ms = 3000
    currentNowMs += 2000;
    const d2 = await bridge.handleInbound({ contactId: 'wxid_fast', text: 'ping 2 too fast' });
    assert.equal(d2.action, 'drop');
    assert.equal(d2.reason, 'min-interval');
    assert.equal(d2.retry_after_ms, 3000);

    const r2 = await bridge.recordReply({ contactId: 'wxid_fast', text: 'pong 2 too fast' });
    assert.equal(r2.allowed, false);
    assert.equal(r2.reason, 'min-interval');
    assert.equal(r2.retry_after_ms, 3000);

    // Contact is NOT paused; advancing past min_reply_interval_ms allows replying again
    currentNowMs += 3000;
    const d3 = await bridge.handleInbound({ contactId: 'wxid_fast', text: 'ping 3 after interval' });
    assert.equal(d3.action, 'reply-allowed');
    const r3 = await bridge.recordReply({ contactId: 'wxid_fast', text: 'pong 3' });
    assert.equal(r3.allowed, true);
  });

  it('10. Persistence (0600 policy.json & audit.log) and full plaintext/secret redaction in audit log', async () => {
    const SECRET_MESSAGE_TEXT = 'SENSITIVE_STRANGER_PLAINTEXT_889900';
    const SECRET_CUSTOM_REPLY = 'SENSITIVE_OWNER_CUSTOM_REPLY_112233';

    const bridge1 = createBridge({
      dataDir: tempDataDir,
      now: () => currentNowMs,
      budgets: { min_reply_interval_ms: 0 },
    });

    const pair = await bridge1.startOwnerPairing({ ttlMs: 60_000 });
    await bridge1.verifyOwnerPairing({ contactId: 'wxid_owner_main', code: pair.code });

    const inb = await bridge1.handleInbound({
      contactId: 'wxid_visitor',
      text: SECRET_MESSAGE_TEXT,
    });
    await bridge1.approveReport(inb.report.id, {
      action: 'custom-reply',
      replyText: SECRET_CUSTOM_REPLY,
      approvedBy: 'wxid_owner_main',
    });
    await bridge1.setPolicy('wxid_vip', { mode: 'limited', maxReplies: 4 });

    const policyPath = path.join(tempDataDir, POLICY_FILENAME);
    const queuePath = path.join(tempDataDir, QUEUE_FILENAME);
    const auditPath = path.join(tempDataDir, AUDIT_FILENAME);

    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(policyPath)).mode & 0o777, 0o600, 'policy.json must be 0600');
      assert.equal((await fs.stat(queuePath)).mode & 0o777, 0o600, 'queue.json must be 0600');
      assert.equal((await fs.stat(auditPath)).mode & 0o777, 0o600, 'audit.log must be 0600');
    }

    // Reload across a brand-new bridge instance
    const bridge2 = createBridge({
      dataDir: tempDataDir,
      now: () => currentNowMs,
    });
    assert.equal(await bridge2.isVerifiedOwner('wxid_owner_main'), true);
    const vipPol = await bridge2.getPolicy('wxid_vip');
    assert.equal(vipPol.mode, 'limited');
    assert.equal(vipPol.remaining_replies, 4);
    const approvedReports = await bridge2.listReports({ status: 'approved' });
    assert.equal(approvedReports.length, 1);

    // Verify audit.log never contains pairing code or message/reply plaintext
    const rawAudit = await fs.readFile(auditPath, 'utf8');
    const lines = rawAudit.trim().split('\n');
    assert.equal(lines.length >= 5, true);
    for (const line of lines) {
      const entry = JSON.parse(line);
      assert.equal(typeof entry.ts, 'string');
      assert.equal(typeof entry.action, 'string');
      assert.equal(typeof entry.id, 'string');
      assert.equal(typeof entry.provider, 'string');
    }
    for (const forbidden of [pair.code, SECRET_MESSAGE_TEXT, SECRET_CUSTOM_REPLY]) {
      assert.equal(rawAudit.includes(forbidden), false, `audit.log must not leak ${forbidden}`);
    }
  });

  it('11. CLI, MCP tools, HTTP Gateway, and gated Adapter (--owner-gate) end-to-end integration', async () => {
    const cliEnv = { WECHATLINK_DATA_DIR: tempDataDir };

    // --- Part A: CLI E2E (owner pair/verify/list, policy set/list/budgets, reports list/approve) ---
    const pairStartCli = await runCliSubprocess(['owner', 'pair', '--ttl-ms', '120000'], cliEnv);
    assert.equal(pairStartCli.code, 0, pairStartCli.stderr);
    const pairInfo = JSON.parse(pairStartCli.stdout);
    assert.match(pairInfo.code, /^WXL-/);

    const pairVerifyCli = await runCliSubprocess(
      ['owner', 'verify', '--contact', 'wxid_cli_owner_1', '--code', pairInfo.code],
      cliEnv
    );
    assert.equal(pairVerifyCli.code, 0, pairVerifyCli.stderr);
    assert.equal(JSON.parse(pairVerifyCli.stdout).verified_via, 'pairing');

    const explicitVerifyCli = await runCliSubprocess(
      ['owner', 'verify', 'wxid_cli_owner_2', '--label', 'Backup'],
      cliEnv
    );
    assert.equal(explicitVerifyCli.code, 0, explicitVerifyCli.stderr);
    assert.equal(JSON.parse(explicitVerifyCli.stdout).verified_via, 'cli');

    const ownerListCli = await runCliSubprocess(['owner', 'list'], cliEnv);
    assert.equal(ownerListCli.code, 0);
    assert.equal(JSON.parse(ownerListCli.stdout).length, 2);

    const polSetCli = await runCliSubprocess(
      ['policy', 'set', '--contact', 'wxid_colleague', '--mode', 'limited', '--replies', '3'],
      cliEnv
    );
    assert.equal(polSetCli.code, 0, polSetCli.stderr);
    assert.equal(JSON.parse(polSetCli.stdout).remaining_replies, 3);

    const polListCli = await runCliSubprocess(['policy', 'list', '--mode', 'limited'], cliEnv);
    assert.equal(polListCli.code, 0);
    assert.equal(JSON.parse(polListCli.stdout).length, 1);

    const budgetsCli = await runCliSubprocess(
      ['policy', 'budgets', '--daily-replies', '15', '--min-interval-ms', '0'],
      cliEnv
    );
    assert.equal(budgetsCli.code, 0, budgetsCli.stderr);
    assert.equal(JSON.parse(budgetsCli.stdout).budgets.max_daily_replies_per_contact, 15);

    // --- Part B: MCP tools E2E ---
    const mock = await startMockIlinkServer();
    const gwKey = 'owner-gate-http-key-SECRET';
    let gw = null;
    try {
      const bridge = createBridge({
        baseUrl: mock.baseUrl,
        dataDir: tempDataDir,
        minSendIntervalMs: 0,
      });
      const mcp = createMcpHandler(bridge);

      const mcpInRes = await mcp({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'inbound_gate',
          arguments: {
            contact_id: 'wxid_mcp_visitor',
            text: '通过 MCP 进入的陌生人消息',
            suggested_reply: 'MCP 建议回复草稿',
          },
        },
      });
      const mcpDecision = JSON.parse(mcpInRes.result.content[0].text);
      assert.equal(mcpDecision.action, 'report');

      // Approve report via CLI `reports approve`
      const rptListCli = await runCliSubprocess(
        ['reports', 'list', '--status', 'pending'],
        cliEnv
      );
      assert.equal(JSON.parse(rptListCli.stdout).length, 1);

      const rptApproveCli = await runCliSubprocess(
        [
          'reports',
          'approve',
          mcpDecision.report.id,
          '--action',
          'approve-once',
          '--by',
          'wxid_cli_owner_1',
        ],
        cliEnv
      );
      assert.equal(rptApproveCli.code, 0, rptApproveCli.stderr);
      assert.equal(JSON.parse(rptApproveCli.stdout).report.status, 'approved');

      // Consume the 1 approved reply over MCP `reply_gate_record`
      const mcpReplyRes = await mcp({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'reply_gate_record',
          arguments: {
            contact_id: 'wxid_mcp_visitor',
            text: 'MCP 建议回复草稿',
          },
        },
      });
      const mcpReplyPayload = JSON.parse(mcpReplyRes.result.content[0].text);
      assert.equal(mcpReplyPayload.allowed, true);
      assert.equal(mcpReplyPayload.mode_after, 'report-first');

      // --- Part C: HTTP Gateway Owner Gate endpoints ---
      gw = await startGatewayServer({
        bridge,
        port: 0,
        host: '127.0.0.1',
        apiKey: gwKey,
      });
      const headers = {
        Authorization: `Bearer ${gwKey}`,
        'Content-Type': 'application/json',
      };

      const gwInRes = await fetch(`${gw.baseUrl}/gate/inbound`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          contact_id: 'wxid_http_visitor',
          text: 'Hello via HTTP gateway gate',
        }),
      });
      assert.equal(gwInRes.status, 200);
      const gwDecision = await gwInRes.json();
      assert.equal(gwDecision.action, 'report');

      const gwApproveRes = await fetch(
        `${gw.baseUrl}/reports/${gwDecision.report.id}/approve`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ action: 'free-chat', approved_by: 'wxid_cli_owner_1' }),
        }
      );
      assert.equal(gwApproveRes.status, 200);
      const gwApproved = await gwApproveRes.json();
      assert.equal(gwApproved.policy.mode, 'free-chat');

      // --- Part D: Gated Adapter (`runAdapterOnce` with `ownerGate: true`) ---
      mock.state.qrStatusQueue.push({
        ret: 0,
        status: 'confirmed',
        bot_token: MOCK_SECRET_TOKEN,
        ilink_bot_id: 'bot_og_01',
        ilink_user_id: 'user_og_01',
        baseurl: mock.baseUrl,
      });
      await bridge.loginStart();
      await bridge.loginPoll();

      mock.state.updatesQueue.push({
        ret: 0,
        get_updates_buf: 'cursor_og_1',
        msgs: [
          {
            message_id: 'm_stranger',
            from_user_id: 'wxid_brand_new_stranger',
            to_user_id: 'bot_og_01',
            create_time_ms: 1710000900000,
            message_type: 1,
            context_token: 'ctx_stranger_1',
            item_list: [{ type: 1, text_item: { text: '陌生人消息不应直接自动回复' } }],
          },
          {
            message_id: 'm_freechat',
            from_user_id: 'wxid_http_visitor', // approved for free-chat above!
            to_user_id: 'bot_og_01',
            create_time_ms: 1710000901000,
            message_type: 1,
            context_token: 'ctx_free_1',
            item_list: [{ type: 1, text_item: { text: '已授权畅聊好友消息' } }],
          },
        ],
      });

      const adapterCalls = [];
      const mockAdapter = {
        async handleMessage(msg) {
          adapterCalls.push(msg.from_user_id);
          return { text: `自动回复：${msg.text}` };
        },
      };

      const gatedRun = await runAdapterOnce({
        bridge,
        adapter: mockAdapter,
        ownerGate: true,
      });

      assert.equal(gatedRun.polled, 2);
      assert.equal(gatedRun.replied, 1);
      assert.equal(gatedRun.skipped, 1);
      assert.equal(gatedRun.reports.length, 1);
      assert.equal(gatedRun.reports[0].contact_id, 'wxid_brand_new_stranger');
      assert.deepEqual(adapterCalls, ['wxid_http_visitor']);
      assert.equal(mock.state.sentMessages.length, 1);
      assert.equal(mock.state.sentMessages[0].msg.to_user_id, 'wxid_http_visitor');
    } finally {
      if (gw) {
        await gw.close();
      }
      await mock.close();
    }
  });
});
