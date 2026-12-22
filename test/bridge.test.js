import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  AUDIT_FILENAME,
  BridgeError,
  QUEUE_FILENAME,
  buildAdapterMessagePayload,
  createBridge,
  createCommandAdapter,
  createProviderRegistry,
  createWebhookAdapter,
  login_start,
  normalizeInboundMessages,
  parseAllowlist,
  resolveDataDir,
  runCommandOnce,
  runWebhookOnce,
  startGatewayServer,
  validateWecomConfig,
} from '../src/index.js';
import { createMcpHandler } from '../src/mcp.js';
import { runCli } from '../src/cli.js';
import { PassThrough } from 'node:stream';
import { MOCK_SECRET_TOKEN, startMockIlinkServer } from './mock-ilink-server.js';
import {
  MOCK_WECOM_ACCESS_TOKEN,
  MOCK_WECOM_CORP_SECRET,
  MOCK_WECOM_WEBHOOK_KEY,
  startMockWecomServer,
} from './mock-wecom-server.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(PROJECT_ROOT, 'src', 'cli.js');

/**
 * Helper to spawn CLI subprocess offline against mock server / temp dataDir.
 *
 * @param {string[]} args
 * @param {Record<string, string | undefined>} envOverrides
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

describe('WeChatLink / wechatlink (offline mock suite — Module A + Module B + Gateway & Adapters)', () => {
  /** @type {Awaited<ReturnType<typeof startMockIlinkServer>>} */
  let mock;
  /** @type {Awaited<ReturnType<typeof startMockWecomServer>>} */
  let wecomMock;
  /** @type {string} */
  let tempDataDir;

  beforeEach(async () => {
    tempDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wab-test-'));
    mock = await startMockIlinkServer();
    wecomMock = await startMockWecomServer();
  });

  afterEach(async () => {
    if (mock) {
      await mock.close();
    }
    if (wecomMock) {
      await wecomMock.close();
    }
    if (tempDataDir) {
      await fs.rm(tempDataDir, { recursive: true, force: true });
    }
  });

  // -------------------------------------------------------------------------
  // Module A tests (1 - 9)
  // -------------------------------------------------------------------------

  it('1. QR login flow (wait -> scaned -> confirmed & expired), 0600 permissions, and full token redaction', async () => {
    const bridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
    });

    // Expired flow first
    mock.state.qrStatusQueue.push({ ret: 0, status: 'expired' });
    const qr1 = await bridge.loginStart();
    assert.equal(qr1.qrcode, mock.state.qrcode);
    assert.equal(qr1.qrcode_img_content, mock.state.qrcodeImgContent);

    const stateFile = path.join(tempDataDir, 'state.json');
    if (process.platform !== 'win32') {
      const pendingStat = await fs.stat(stateFile);
      assert.equal(pendingStat.mode & 0o777, 0o600, 'pending state.json must be 0600');
    }

    const expiredRes = await bridge.loginPoll();
    assert.deepEqual(expiredRes, { status: 'expired' });

    // Confirmed flow: wait -> scaned -> confirmed
    mock.state.qrStatusQueue.push(
      { ret: 0, status: 'wait' },
      { ret: 0, status: 'scaned' },
      {
        ret: 0,
        status: 'confirmed',
        bot_token: MOCK_SECRET_TOKEN,
        ilink_bot_id: 'ilink_bot_mock_01',
        ilink_user_id: 'ilink_user_owner_01',
        baseurl: mock.baseUrl,
      }
    );

    await bridge.loginStart();

    const waitRes = await bridge.loginPoll();
    assert.equal(waitRes.status, 'wait');
    assert.equal(waitRes.has_token, false);

    const scannedRes = await bridge.loginPoll();
    assert.equal(scannedRes.status, 'scaned');
    assert.equal(scannedRes.has_token, false);

    const confirmedRes = await bridge.loginPoll();
    assert.equal(confirmedRes.status, 'confirmed');
    assert.equal(confirmedRes.ilink_bot_id, 'ilink_bot_mock_01');
    assert.equal(confirmedRes.ilink_user_id, 'ilink_user_owner_01');
    assert.equal(confirmedRes.has_token, true);
    assert.equal('bot_token' in confirmedRes, false);
    assert.equal(JSON.stringify(confirmedRes).includes(MOCK_SECRET_TOKEN), false);

    // Check persisted file content & 0600 mode
    const rawSaved = JSON.parse(await fs.readFile(stateFile, 'utf8'));
    assert.equal(rawSaved.bot_token, MOCK_SECRET_TOKEN);
    if (process.platform !== 'win32') {
      const confirmedStat = await fs.stat(stateFile);
      assert.equal(confirmedStat.mode & 0o777, 0o600, 'persisted state.json must be 0600');
    }

    // Check status() and doctor() never leak token
    const statusRes = await bridge.status();
    assert.equal(statusRes.logged_in, true);
    assert.equal(statusRes.has_token, true);
    assert.equal(JSON.stringify(statusRes).includes(MOCK_SECRET_TOKEN), false);

    const doctorRes = await bridge.doctor({ skipNetwork: true });
    assert.equal(doctorRes.logged_in, true);
    assert.equal(doctorRes.has_token, true);
    assert.equal(JSON.stringify(doctorRes).includes(MOCK_SECRET_TOKEN), false);
  });

  it('2. pollMessages normalization, cursor persistence, allowlist filtering, and bot message filtering', async () => {
    const bridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
      allowlist: ['wxid_allowed_1'],
    });

    await bridge.loginStart();
    await bridge.loginPoll();

    mock.state.updatesQueue.push({
      ret: 0,
      get_updates_buf: 'cursor_batch_1',
      msgs: [
        {
          message_id: 'msg_101',
          from_user_id: 'wxid_allowed_1',
          to_user_id: 'ilink_bot_mock_01',
          create_time_ms: 1710000001000,
          message_type: 1,
          context_token: 'ctx_tok_101',
          item_list: [{ type: 1, text_item: { text: 'Hello ClawBot!' } }],
        },
        {
          message_id: 'msg_102',
          from_user_id: 'wxid_allowed_1',
          to_user_id: 'ilink_bot_mock_01',
          create_time_ms: 1710000002000,
          message_type: 1,
          context_token: 'ctx_tok_102',
          item_list: [{ type: 2, image_item: { url: 'mock' } }],
        },
        {
          message_id: 'msg_103',
          from_user_id: 'wxid_allowed_1',
          to_user_id: 'wxid_allowed_1',
          create_time_ms: 1710000003000,
          message_type: 2,
          context_token: 'ctx_tok_103',
          item_list: [{ type: 1, text_item: { text: 'Bot echo' } }],
        },
        {
          message_id: 'msg_104',
          from_user_id: 'wxid_stranger_99',
          to_user_id: 'ilink_bot_mock_01',
          create_time_ms: 1710000004000,
          message_type: 1,
          context_token: 'ctx_tok_104',
          item_list: [{ type: 1, text_item: { text: 'Should be ignored' } }],
        },
      ],
    });

    mock.state.updatesQueue.push({
      ret: 0,
      get_updates_buf: 'cursor_batch_2',
      msgs: [],
    });

    const firstBatch = await bridge.pollMessages();
    assert.equal(firstBatch.length, 2);
    assert.deepEqual(firstBatch[0], {
      message_id: 'msg_101',
      from_user_id: 'wxid_allowed_1',
      to_user_id: 'ilink_bot_mock_01',
      create_time_ms: 1710000001000,
      message_type: 1,
      context_token: 'ctx_tok_101',
      text: 'Hello ClawBot!',
      item_types: [1],
    });
    assert.deepEqual(firstBatch[1], {
      message_id: 'msg_102',
      from_user_id: 'wxid_allowed_1',
      to_user_id: 'ilink_bot_mock_01',
      create_time_ms: 1710000002000,
      message_type: 1,
      context_token: 'ctx_tok_102',
      text: null,
      item_types: [2],
      non_text_items: [{ type: 2, image_item: { url: 'mock' } }],
    });

    const secondBatch = await bridge.pollMessages();
    assert.deepEqual(secondBatch, []);

    assert.deepEqual(mock.state.receivedCursors, ['', 'cursor_batch_1']);
    const st = await bridge.status();
    assert.equal(st.cursor_present, true);
    assert.deepEqual(st.allowlist, ['wxid_allowed_1']);
  });

  it('3. sendTextReply echoes context_token, rejects missing context_token, and enforces RATE_LIMITED', async () => {
    const bridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
      minSendIntervalMs: 1000,
    });

    await bridge.loginStart();
    await bridge.loginPoll();

    await assert.rejects(
      () =>
        bridge.sendTextReply({
          to_user_id: 'wxid_user_1',
          context_token: '',
          text: 'Unprompted push',
        }),
      (err) => err instanceof BridgeError && err.code === 'MISSING_CONTEXT_TOKEN'
    );

    await assert.rejects(
      () =>
        bridge.sendTextReply({
          to_user_id: '',
          context_token: 'ctx_valid_1',
          text: 'Missing recipient',
        }),
      (err) => err instanceof BridgeError && err.code === 'INVALID_ARGUMENT'
    );

    const sendRes = await bridge.sendTextReply({
      to_user_id: 'wxid_user_1',
      context_token: 'ctx_valid_1',
      text: 'Hello from AI agent!',
    });
    assert.equal(sendRes.ok, true);
    assert.equal(typeof sendRes.client_id, 'string');
    assert.equal(mock.state.sentMessages.length, 1);

    const posted = mock.state.sentMessages[0];
    assert.equal(posted.msg.to_user_id, 'wxid_user_1');
    assert.equal(posted.msg.context_token, 'ctx_valid_1');
    assert.equal(posted.msg.message_type, 2);
    assert.equal(posted.msg.message_state, 2);
    assert.deepEqual(posted.msg.item_list, [
      { type: 1, text_item: { text: 'Hello from AI agent!' } },
    ]);

    await assert.rejects(
      () =>
        bridge.sendTextReply({
          to_user_id: 'wxid_user_1',
          context_token: 'ctx_valid_1',
          text: 'Immediate second reply',
        }),
      (err) => err instanceof BridgeError && err.code === 'RATE_LIMITED'
    );
    assert.equal(mock.state.sentMessages.length, 1);
  });

  it('4. session expired errcode -14 surfaces SESSION_EXPIRED and non-zero ret surfaces redacted API_ERROR', async () => {
    const bridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
    });

    await bridge.loginStart();
    await bridge.loginPoll();

    mock.state.updatesQueue.push({
      ret: -1,
      errcode: -14,
      errmsg: `session expired for ${MOCK_SECRET_TOKEN}`,
    });

    await assert.rejects(
      () => bridge.pollMessages(),
      (err) => {
        assert.equal(err instanceof BridgeError, true);
        assert.equal(err.code, 'SESSION_EXPIRED');
        assert.match(err.message, /init/i);
        assert.equal(err.message.includes(MOCK_SECRET_TOKEN), false);
        return true;
      }
    );

    mock.state.updatesQueue.push({
      ret: 1002,
      errmsg: `upstream error (${MOCK_SECRET_TOKEN})`,
    });

    await assert.rejects(
      () => bridge.pollMessages(),
      (err) => {
        assert.equal(err instanceof BridgeError, true);
        assert.equal(err.code, 'API_ERROR');
        assert.equal(err.message.includes(MOCK_SECRET_TOKEN), false);
        return true;
      }
    );
  });

  it('5. logout deletes local state file and resets logged_in to false', async () => {
    const bridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
    });

    await bridge.loginStart();
    await bridge.loginPoll();
    assert.equal((await bridge.status()).logged_in, true);

    const out = await bridge.logout();
    assert.deepEqual(out, { ok: true });

    const stAfter = await bridge.status();
    assert.equal(stAfter.logged_in, false);
    assert.equal(stAfter.has_token, false);

    await assert.rejects(
      () => fs.stat(path.join(tempDataDir, 'state.json')),
      (err) => err && err.code === 'ENOENT'
    );

    await assert.rejects(
      () => bridge.pollMessages(),
      (err) => err instanceof BridgeError && err.code === 'NOT_LOGGED_IN'
    );
  });

  it('6. QUICKSTART E2E: spawns CLI "init" subprocess against mock, performs QR login + echo reply, redacts token', async () => {
    mock.state.qrStatusQueue.push(
      { ret: 0, status: 'wait' },
      {
        ret: 0,
        status: 'confirmed',
        bot_token: MOCK_SECRET_TOKEN,
        ilink_bot_id: 'bot_quickstart_01',
        ilink_user_id: 'user_quickstart_01',
        baseurl: mock.baseUrl,
      }
    );

    mock.state.updatesQueue.push({
      ret: 0,
      get_updates_buf: 'cursor_e2e_1',
      msgs: [
        {
          message_id: 'msg_e2e_1',
          from_user_id: 'wxid_e2e_sender',
          to_user_id: 'bot_quickstart_01',
          create_time_ms: 1710000099000,
          message_type: 1,
          context_token: 'ctx_e2e_token_1',
          item_list: [{ type: 1, text_item: { text: '测试快速启动' } }],
        },
      ],
    });

    const result = await runCliSubprocess(
      [
        'init',
        '--poll-interval-ms',
        '25',
        '--timeout-ms',
        '5000',
        '--echo-timeout-ms',
        '5000',
      ],
      {
        WECHAT_BRIDGE_BASE_URL: mock.baseUrl,
        WECHAT_BRIDGE_DATA_DIR: tempDataDir,
      }
    );

    assert.equal(result.code, 0, `CLI exited with ${result.code}; stderr: ${result.stderr}`);
    const stdoutLines = result.stdout.split('\n').map((l) => l.trim());
    assert.equal(
      stdoutLines.includes(mock.state.qrcodeImgContent),
      true,
      'qrcode_img_content should be printed on its own line'
    );
    assert.match(result.stdout, /Login confirmed!/);
    assert.match(result.stdout, /收到：测试快速启动/);

    assert.equal(mock.state.sentMessages.length, 1);
    assert.equal(mock.state.sentMessages[0].msg.to_user_id, 'wxid_e2e_sender');
    assert.equal(mock.state.sentMessages[0].msg.context_token, 'ctx_e2e_token_1');
    assert.equal(
      mock.state.sentMessages[0].msg.item_list[0].text_item.text,
      '收到：测试快速启动'
    );

    assert.equal(result.stdout.includes(MOCK_SECRET_TOKEN), false);
    assert.equal(result.stderr.includes(MOCK_SECRET_TOKEN), false);
  });

  it('7. MCP stdio smoke test: initialize, tools/list (includes Module A + B tools), and tools/call over subprocess stdio', async () => {
    const child = spawn(process.execPath, [CLI_PATH, 'mcp'], {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        WECHAT_BRIDGE_BASE_URL: mock.baseUrl,
        WECHAT_BRIDGE_DATA_DIR: tempDataDir,
        WECOM_WEBHOOK_URL: wecomMock.webhookUrl,
        WECOM_CORP_ID: 'ww_mock_corp_01',
        WECOM_CORP_SECRET: MOCK_WECOM_CORP_SECRET,
        WECOM_AGENT_ID: '1000002',
        WECOM_TO_USER: 'zhangsan',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let rawStdout = '';
    let rawStderr = '';
    child.stdout.on('data', (chunk) => {
      rawStdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      rawStderr += chunk.toString('utf8');
    });

    const rl = readline.createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    });
    const responses = [];
    const pendingWaiters = [];

    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (pendingWaiters.length > 0) {
        const resolve = pendingWaiters.shift();
        resolve(msg);
      } else {
        responses.push(msg);
      }
    });

    function nextResponse() {
      if (responses.length > 0) {
        return Promise.resolve(responses.shift());
      }
      return new Promise((resolve) => {
        pendingWaiters.push(resolve);
      });
    }

    function sendRpc(obj) {
      child.stdin.write(`${JSON.stringify(obj)}\n`);
    }

    // 1. initialize
    sendRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      },
    });
    const initRes = await nextResponse();
    assert.equal(initRes.id, 1);
    assert.equal(initRes.result.protocolVersion, '2024-11-05');
    assert.deepEqual(initRes.result.capabilities, { tools: {} });
    assert.equal(initRes.result.serverInfo.name, 'wechatlink');

    // 2. notifications/initialized + ping
    sendRpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
    sendRpc({ jsonrpc: '2.0', id: 2, method: 'ping' });
    const pingRes = await nextResponse();
    assert.equal(pingRes.id, 2);
    assert.deepEqual(pingRes.result, {});

    // 3. tools/list includes all Module A, Module B, and Owner Gate tools
    sendRpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const listRes = await nextResponse();
    assert.equal(listRes.id, 3);
    const toolNames = listRes.result.tools.map((t) => t.name).sort();
    assert.deepEqual(
      toolNames,
      [
        'doctor',
        'draft_approve',
        'draft_copy_ready',
        'draft_create',
        'draft_list',
        'draft_reject',
        'inbound_gate',
        'inbox_add_forward',
        'inbox_list',
        'login_poll',
        'login_start',
        'logout',
        'owner_list',
        'owner_pair_start',
        'owner_pair_verify',
        'policy_budgets',
        'policy_get',
        'policy_list',
        'policy_set',
        'poll_messages',
        'reply_gate_record',
        'report_approve',
        'report_dismiss',
        'report_list',
        'send_text_reply',
        'status',
        'wecom_check',
      ].sort()
    );

    // 4. Module A tools/call
    sendRpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'login_start', arguments: {} },
    });
    const startToolRes = await nextResponse();
    assert.equal(startToolRes.id, 4);
    const startPayload = JSON.parse(startToolRes.result.content[0].text);
    assert.equal(startPayload.qrcode, mock.state.qrcode);

    sendRpc({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'login_poll', arguments: {} },
    });
    const pollToolRes = await nextResponse();
    assert.equal(pollToolRes.id, 5);
    const pollPayload = JSON.parse(pollToolRes.result.content[0].text);
    assert.equal(pollPayload.status, 'confirmed');
    assert.equal(pollPayload.has_token, true);
    assert.equal('bot_token' in pollPayload, false);

    // 5. Module B tools/call over MCP stdio: inbox_add_forward -> draft_create -> draft_copy_ready (unapproved fails) -> draft_approve -> draft_copy_ready -> wecom_check
    sendRpc({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'inbox_add_forward',
        arguments: { text: '明天下午三点开评审会吗？', from: '李雷', group: '产品研发群' },
      },
    });
    const inboxRes = await nextResponse();
    const inboxPayload = JSON.parse(inboxRes.result.content[0].text);
    assert.equal(inboxPayload.provider, 'forward');

    sendRpc({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'draft_create',
        arguments: {
          inbox_id: inboxPayload.id,
          text: '是的，明天下午 15:00 准时在三楼会议室开始。',
        },
      },
    });
    const draftRes = await nextResponse();
    const draftPayload = JSON.parse(draftRes.result.content[0].text);
    assert.equal(draftPayload.status, 'pending');

    sendRpc({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'draft_copy_ready',
        arguments: { id: draftPayload.id },
      },
    });
    const prematureCopyRes = await nextResponse();
    assert.equal(prematureCopyRes.result.isError, true);
    assert.match(prematureCopyRes.result.content[0].text, /APPROVAL_REQUIRED/);

    sendRpc({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: {
        name: 'draft_approve',
        arguments: { id: draftPayload.id, approved_by: 'mcp-host-user' },
      },
    });
    const approveRes = await nextResponse();
    const approvePayload = JSON.parse(approveRes.result.content[0].text);
    assert.equal(approvePayload.status, 'approved');

    sendRpc({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'draft_copy_ready',
        arguments: { id: draftPayload.id },
      },
    });
    const copyRes = await nextResponse();
    assert.equal(Boolean(copyRes.result.isError), false);
    const copyPayload = JSON.parse(copyRes.result.content[0].text);
    assert.equal(copyPayload.text, '是的，明天下午 15:00 准时在三楼会议室开始。');
    assert.equal(copyPayload.status, 'copy_ready');

    sendRpc({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'wecom_check',
        arguments: { skip_network: true },
      },
    });
    const wecomCheckRes = await nextResponse();
    assert.equal(Boolean(wecomCheckRes.result.isError), false);
    const wecomCheckPayload = JSON.parse(wecomCheckRes.result.content[0].text);
    assert.equal(wecomCheckPayload.ok, true);
    assert.equal(wecomCheckPayload.mode, 'webhook+app');

    child.stdin.end();
    const exitCode = await new Promise((resolve) => child.on('close', resolve));
    rl.close();

    assert.equal(exitCode, 0);
    for (const secret of [MOCK_SECRET_TOKEN, MOCK_WECOM_CORP_SECRET, MOCK_WECOM_WEBHOOK_KEY]) {
      assert.equal(rawStdout.includes(secret), false, `stdout must not leak ${secret}`);
      assert.equal(rawStderr.includes(secret), false, `stderr must not leak ${secret}`);
    }
  });

  it('8. doctor --skip-network works via library and CLI with zero network calls and redacted output', async () => {
    const bridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
    });
    await bridge.loginStart();
    await bridge.loginPoll();

    const countBefore = mock.state.requests.length;

    const libDoc = await bridge.doctor({ skipNetwork: true });
    assert.equal(libDoc.node_ok, true);
    assert.equal(libDoc.logged_in, true);
    assert.equal(libDoc.has_token, true);
    assert.equal(libDoc.network, 'skipped');
    assert.equal(mock.state.requests.length, countBefore, 'skipNetwork must not hit mock server');
    assert.equal(JSON.stringify(libDoc).includes(MOCK_SECRET_TOKEN), false);

    const cliDoc = await runCliSubprocess(['doctor', '--skip-network'], {
      WECHAT_BRIDGE_BASE_URL: mock.baseUrl,
      WECHAT_BRIDGE_DATA_DIR: tempDataDir,
    });
    assert.equal(cliDoc.code, 0);
    assert.match(cliDoc.stdout, /Node\.js:\s+v\d+\.\d+\.\d+ \(OK\)/);
    assert.match(cliDoc.stdout, /Network check:\s+skipped/);
    assert.equal(mock.state.requests.length, countBefore, 'CLI --skip-network must not hit network');
    assert.equal(cliDoc.stdout.includes(MOCK_SECRET_TOKEN), false);
    assert.equal(cliDoc.stderr.includes(MOCK_SECRET_TOKEN), false);

    const liveDoc = await bridge.doctor({ skipNetwork: false });
    assert.equal(liveDoc.network, 'reachable');
    assert.equal(JSON.stringify(liveDoc).includes(MOCK_SECRET_TOKEN), false);
  });

  it('9. env allowlist, standalone exports, and MCP handler error redaction', async () => {
    const prevAllow = process.env.WECHAT_BRIDGE_ALLOWLIST;
    process.env.WECHAT_BRIDGE_ALLOWLIST = ' wxid_env_1 , wxid_env_2 ';
    try {
      assert.deepEqual(parseAllowlist(undefined), ['wxid_env_1', 'wxid_env_2']);
      const envBridge = createBridge({
        baseUrl: mock.baseUrl,
        dataDir: tempDataDir,
      });
      const st = await envBridge.status();
      assert.deepEqual(st.allowlist, ['wxid_env_1', 'wxid_env_2']);
    } finally {
      if (prevAllow === undefined) {
        delete process.env.WECHAT_BRIDGE_ALLOWLIST;
      } else {
        process.env.WECHAT_BRIDGE_ALLOWLIST = prevAllow;
      }
    }

    const qr = await login_start({ baseUrl: mock.baseUrl, dataDir: tempDataDir });
    assert.equal(qr.qrcode, mock.state.qrcode);

    const bridge = createBridge({ baseUrl: mock.baseUrl, dataDir: tempDataDir });
    const handler = createMcpHandler(bridge);
    const errRes = await handler({
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: {
        name: 'send_text_reply',
        arguments: { to_user_id: 'wxid_1', context_token: '', text: 'hi' },
      },
    });
    assert.equal(errRes.result.isError, true);
    assert.match(errRes.result.content[0].text, /MISSING_CONTEXT_TOKEN/);
  });

  // -------------------------------------------------------------------------
  // Module B tests (10 - 15)
  // -------------------------------------------------------------------------

  it('10. Module B forward -> draft -> approve -> copy-ready flow, reject flow, and 0600 queue persistence', async () => {
    const bridge = createBridge({ dataDir: tempDataDir });

    // Create forward inbox item
    const inbox = await bridge.createForwardInbox({
      text: '周末一起去爬山吗？',
      from: '张伟',
      group: '户外徒步群',
    });
    assert.equal(inbox.provider, 'forward');
    assert.deepEqual(inbox.source, {
      kind: 'forward',
      from: '张伟',
      group: '户外徒步群',
    });
    assert.equal(inbox.text, '周末一起去爬山吗？');
    assert.equal(inbox.status, 'open');

    // Create draft
    const exactReplyText = '好呀！周六早上 8 点地铁口集合，我带水和零食。';
    const draft = await bridge.createDraft({
      inbox_id: inbox.id,
      text: exactReplyText,
    });
    assert.equal(draft.inbox_id, inbox.id);
    assert.equal(draft.text, exactReplyText);
    assert.equal(draft.status, 'pending');

    // Copy BEFORE approval MUST throw APPROVAL_REQUIRED
    await assert.rejects(
      () => bridge.getCopyReady(draft.id),
      (err) => err instanceof BridgeError && err.code === 'APPROVAL_REQUIRED'
    );

    // sendApprovedDraft BEFORE approval MUST throw APPROVAL_REQUIRED
    await assert.rejects(
      () => bridge.sendApprovedDraft(draft.id),
      (err) => err instanceof BridgeError && err.code === 'APPROVAL_REQUIRED'
    );

    // Approve draft
    const approved = await bridge.approveDraft(draft.id, { approved_by: 'owner' });
    assert.equal(approved.status, 'approved');
    assert.equal(approved.approved_by, 'owner');
    assert.equal(typeof approved.approved_at, 'string');

    // Copy AFTER approval returns exact text and transitions to copy_ready
    const copyReady = await bridge.getCopyReady(draft.id);
    assert.equal(copyReady.text, exactReplyText);
    assert.equal(copyReady.status, 'copy_ready');
    assert.equal(copyReady.manual_send_required, true);

    // Verify queue.json 0600 permissions & persistence across a second bridge instance
    const queuePath = path.join(tempDataDir, QUEUE_FILENAME);
    if (process.platform !== 'win32') {
      const qStat = await fs.stat(queuePath);
      assert.equal(qStat.mode & 0o777, 0o600, 'queue.json must have 0600 permissions');
    }

    const secondBridge = createBridge({ dataDir: tempDataDir });
    const persistedInbox = await secondBridge.listInbox();
    const persistedDrafts = await secondBridge.listDrafts();
    assert.equal(persistedInbox.length, 1);
    assert.equal(persistedInbox[0].status, 'handled');
    assert.equal(persistedDrafts.length, 1);
    assert.equal(persistedDrafts[0].status, 'copy_ready');

    // Also verify sendApprovedDraft on a fresh forward draft never makes network calls and marks copy_ready
    const draft2 = await secondBridge.createDraft({
      inbox_id: inbox.id,
      text: '备用回复版本',
    });
    await secondBridge.approveDraft(draft2.id);
    const ilinkReqsBefore = mock.state.requests.length;
    const wecomReqsBefore = wecomMock.state.requests.length;
    const dispatchRes = await secondBridge.sendApprovedDraft(draft2.id);
    assert.equal(dispatchRes.status, 'copy_ready');
    assert.equal(dispatchRes.text, '备用回复版本');
    assert.equal(mock.state.requests.length, ilinkReqsBefore);
    assert.equal(wecomMock.state.requests.length, wecomReqsBefore);

    // Reject flow
    const draftToReject = await secondBridge.createDraft({
      inbox_id: inbox.id,
      text: '不合适的草稿',
    });
    const rejected = await secondBridge.rejectDraft(draftToReject.id);
    assert.equal(rejected.status, 'rejected');

    await assert.rejects(
      () => secondBridge.getCopyReady(draftToReject.id),
      (err) => err instanceof BridgeError && err.code === 'APPROVAL_REQUIRED'
    );
    await assert.rejects(
      () => secondBridge.sendApprovedDraft(draftToReject.id),
      (err) => err instanceof BridgeError && err.code === 'APPROVAL_REQUIRED'
    );
    await assert.rejects(
      () => secondBridge.approveDraft(draftToReject.id),
      (err) => err instanceof BridgeError && err.code === 'INVALID_STATE'
    );
  });

  it('11. WeCom webhook & enterprise app mocks: strictly approval-gated outbound send and payload verification', async () => {
    // Part A: Webhook mode
    const webhookBridge = createBridge({
      dataDir: tempDataDir,
      wecom: {
        webhookUrl: wecomMock.webhookUrl,
      },
    });

    const wecomInbox = await webhookBridge.createWecomInbox({
      text: '请同步今晚发布窗口状态',
      group: 'SRE 值班群',
    });
    const webhookDraft = await webhookBridge.createDraft({
      inbox_id: wecomInbox.id,
      text: '发布窗口已就绪，预计 22:00 开始灰度。',
    });

    // Unapproved send MUST throw APPROVAL_REQUIRED and send ZERO requests to mock server
    await assert.rejects(
      () => webhookBridge.sendApprovedDraft(webhookDraft.id),
      (err) => err instanceof BridgeError && err.code === 'APPROVAL_REQUIRED'
    );
    assert.equal(wecomMock.state.requests.length, 0, 'unapproved draft must not hit WeCom mock');
    assert.equal(wecomMock.state.webhookPayloads.length, 0);

    // Approve then send -> mock captures exact WeCom text payload
    await webhookBridge.approveDraft(webhookDraft.id, { approved_by: 'oncall-lead' });
    const webhookSendRes = await webhookBridge.sendApprovedDraft(webhookDraft.id);
    assert.equal(webhookSendRes.ok, true);
    assert.equal(webhookSendRes.provider, 'wecom');
    assert.equal(webhookSendRes.status, 'sent');
    assert.equal(webhookSendRes.mode, 'webhook');
    assert.equal(wecomMock.state.webhookPayloads.length, 1);
    assert.deepEqual(wecomMock.state.webhookPayloads[0], {
      msgtype: 'text',
      text: {
        content: '发布窗口已就绪，预计 22:00 开始灰度。',
      },
    });

    // Re-sending an already sent draft throws APPROVAL_REQUIRED (no duplicate send)
    await assert.rejects(
      () => webhookBridge.sendApprovedDraft(webhookDraft.id),
      (err) => err instanceof BridgeError && err.code === 'APPROVAL_REQUIRED'
    );
    assert.equal(wecomMock.state.webhookPayloads.length, 1);

    // Part B: Enterprise App mode (gettoken -> message/send)
    const appBridge = createBridge({
      dataDir: tempDataDir,
      wecom: {
        corpId: 'ww_mock_corp_01',
        corpSecret: MOCK_WECOM_CORP_SECRET,
        agentId: '1000002',
        toUser: 'zhangsan|lisi',
        apiBaseUrl: wecomMock.baseUrl,
      },
    });

    const appInbox = await appBridge.createWecomInbox({
      text: '审批日报推送',
      wecom_mode: 'app',
    });
    const appDraft = await appBridge.createDraft({
      inbox_id: appInbox.id,
      text: '今日工单已全部闭环（共 12 单）。',
    });

    const reqCountBeforeApp = wecomMock.state.requests.length;
    await assert.rejects(
      () => appBridge.sendApprovedDraft(appDraft.id),
      (err) => err instanceof BridgeError && err.code === 'APPROVAL_REQUIRED'
    );
    assert.equal(wecomMock.state.requests.length, reqCountBeforeApp);

    await appBridge.approveDraft(appDraft.id);
    const appSendRes = await appBridge.sendApprovedDraft(appDraft.id);
    assert.equal(appSendRes.ok, true);
    assert.equal(appSendRes.status, 'sent');
    assert.equal(appSendRes.mode, 'app');
    assert.equal(appSendRes.msgid, 'wecom_mock_msgid_01');
    assert.equal(wecomMock.state.appPayloads.length, 1);
    assert.deepEqual(wecomMock.state.appPayloads[0], {
      touser: 'zhangsan|lisi',
      msgtype: 'text',
      agentid: 1000002,
      text: {
        content: '今日工单已全部闭环（共 12 单）。',
      },
      safe: 0,
    });
    assert.equal(JSON.stringify(appSendRes).includes(MOCK_WECOM_CORP_SECRET), false);
    assert.equal(JSON.stringify(appSendRes).includes(MOCK_WECOM_ACCESS_TOKEN), false);
  });

  it('12. WeCom config validation: structured CONFIG_MISSING / CONFIG_INVALID errors without echoing secrets', async () => {
    // 1. Completely missing config
    assert.throws(
      () =>
        validateWecomConfig({
          webhookUrl: '',
          corpId: '',
          corpSecret: '',
          agentId: '',
          toUser: '',
        }),
      (err) => err instanceof BridgeError && err.code === 'CONFIG_MISSING'
    );

    // 2. Partial app config containing secret -> CONFIG_MISSING, secret absent
    assert.throws(
      () =>
        validateWecomConfig({
          corpId: 'ww_corp_partial',
          corpSecret: MOCK_WECOM_CORP_SECRET,
          agentId: '',
          toUser: '',
        }),
      (err) => {
        assert.equal(err instanceof BridgeError, true);
        assert.equal(err.code, 'CONFIG_MISSING');
        assert.equal(err.message.includes(MOCK_WECOM_CORP_SECRET), false);
        assert.equal(JSON.stringify(err).includes(MOCK_WECOM_CORP_SECRET), false);
        return true;
      }
    );

    // 3. Invalid non-numeric agentId -> CONFIG_INVALID, secret absent
    assert.throws(
      () =>
        validateWecomConfig({
          corpId: 'ww_corp_01',
          corpSecret: MOCK_WECOM_CORP_SECRET,
          agentId: 'abc_invalid',
          toUser: 'zhangsan',
        }),
      (err) => {
        assert.equal(err instanceof BridgeError, true);
        assert.equal(err.code, 'CONFIG_INVALID');
        assert.equal(err.message.includes(MOCK_WECOM_CORP_SECRET), false);
        return true;
      }
    );

    // 4. Malformed webhook URL where user accidentally pasted secret -> CONFIG_INVALID, secret absent
    assert.throws(
      () =>
        validateWecomConfig({
          webhookUrl: `not-a-valid-url-${MOCK_WECOM_CORP_SECRET}`,
        }),
      (err) => {
        assert.equal(err instanceof BridgeError, true);
        assert.equal(err.code, 'CONFIG_INVALID');
        assert.equal(err.message.includes(MOCK_WECOM_CORP_SECRET), false);
        return true;
      }
    );

    // 5. Upstream WeCom API error echoing secret is redacted
    const badSecretBridge = createBridge({
      dataDir: tempDataDir,
      wecom: {
        corpId: 'ww_mock_corp_01',
        corpSecret: 'wrong-corp-secret-SECRET',
        agentId: 1000002,
        toUser: 'zhangsan',
        apiBaseUrl: wecomMock.baseUrl,
      },
    });
    const inb = await badSecretBridge.createWecomInbox({ text: 'test' });
    const drf = await badSecretBridge.createDraft({ inbox_id: inb.id, text: 'reply' });
    await badSecretBridge.approveDraft(drf.id);

    await assert.rejects(
      () => badSecretBridge.sendApprovedDraft(drf.id),
      (err) => {
        assert.equal(err instanceof BridgeError, true);
        assert.equal(err.code, 'API_ERROR');
        assert.equal(err.message.includes('wrong-corp-secret-SECRET'), false);
        return true;
      }
    );
  });

  it('13. Audit log (audit.log): 0600 permissions, required {ts, action, id, provider} entries, zero secrets or full message text', async () => {
    const bridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
      wecom: {
        webhookUrl: wecomMock.webhookUrl,
        corpId: 'ww_mock_corp_01',
        corpSecret: MOCK_WECOM_CORP_SECRET,
        agentId: '1000002',
        toUser: 'zhangsan',
        apiBaseUrl: wecomMock.baseUrl,
      },
    });

    await bridge.loginStart();
    await bridge.loginPoll();

    const sensitiveMessageBody = 'PRIVATE_PERSONAL_CHAT_CONTENT_DO_NOT_LOG_991122';
    const sensitiveDraftBody = 'PRIVATE_DRAFT_REPLY_CONTENT_DO_NOT_LOG_334455';

    const inbox = await bridge.createForwardInbox({
      text: sensitiveMessageBody,
      from: 'Alice',
    });
    const draft = await bridge.createDraft({
      inbox_id: inbox.id,
      text: sensitiveDraftBody,
    });
    await bridge.approveDraft(draft.id, { approved_by: 'Bob' });
    await bridge.getCopyReady(draft.id);

    const auditPath = path.join(tempDataDir, AUDIT_FILENAME);
    const stat = await fs.stat(auditPath);
    if (process.platform !== 'win32') {
      assert.equal(stat.mode & 0o777, 0o600, 'audit.log must have 0600 permissions');
    }

    const rawAudit = await fs.readFile(auditPath, 'utf8');
    const lines = rawAudit.trim().split('\n');
    assert.equal(lines.length >= 4, true, 'expected at least 4 audit records');

    for (const line of lines) {
      const parsed = JSON.parse(line);
      assert.equal(typeof parsed.ts, 'string');
      assert.equal(typeof parsed.action, 'string');
      assert.equal(typeof parsed.id, 'string');
      assert.equal(typeof parsed.provider, 'string');
    }

    // Secrets and full message texts must NEVER appear in audit.log
    for (const forbidden of [
      MOCK_SECRET_TOKEN,
      MOCK_WECOM_CORP_SECRET,
      MOCK_WECOM_WEBHOOK_KEY,
      MOCK_WECOM_ACCESS_TOKEN,
      sensitiveMessageBody,
      sensitiveDraftBody,
    ]) {
      assert.equal(rawAudit.includes(forbidden), false, `audit.log must not contain ${forbidden}`);
    }
  });

  it('14. CLI Module B E2E: inbox, draft, copy, wecom check, and approval-gated wecom send', async () => {
    const cliEnv = {
      WECHAT_BRIDGE_DATA_DIR: tempDataDir,
      WECOM_WEBHOOK_URL: wecomMock.webhookUrl,
      WECOM_CORP_ID: 'ww_mock_corp_01',
      WECOM_CORP_SECRET: MOCK_WECOM_CORP_SECRET,
      WECOM_AGENT_ID: '1000002',
      WECOM_TO_USER: 'zhangsan',
    };

    // 1. inbox add
    const addRes = await runCliSubprocess(
      ['inbox', 'add', '--text', '客户询问合同盖章进度', '--from', '王经理', '--group', '商务群'],
      cliEnv
    );
    assert.equal(addRes.code, 0, addRes.stderr);
    const createdInbox = JSON.parse(addRes.stdout);
    assert.equal(createdInbox.provider, 'forward');

    // 2. inbox list
    const listInboxRes = await runCliSubprocess(['inbox', 'list'], cliEnv);
    assert.equal(listInboxRes.code, 0);
    assert.equal(JSON.parse(listInboxRes.stdout).length, 1);

    // 3. draft create
    const replyText = '法务已完成审核，今天下午寄出盖章原件。';
    const createDraftRes = await runCliSubprocess(
      ['draft', 'create', '--inbox', createdInbox.id, '--text', replyText],
      cliEnv
    );
    assert.equal(createDraftRes.code, 0, createDraftRes.stderr);
    const createdDraft = JSON.parse(createDraftRes.stdout);
    assert.equal(createdDraft.status, 'pending');

    // 4. draft copy BEFORE approval fails with APPROVAL_REQUIRED
    const earlyCopyRes = await runCliSubprocess(['draft', 'copy', createdDraft.id], cliEnv);
    assert.equal(earlyCopyRes.code, 1);
    assert.match(earlyCopyRes.stderr, /\[APPROVAL_REQUIRED\]/);

    // 5. wecom send BEFORE approval fails with APPROVAL_REQUIRED and sends nothing
    const earlySendRes = await runCliSubprocess(
      ['wecom', 'send', '--draft', createdDraft.id],
      cliEnv
    );
    assert.equal(earlySendRes.code, 1);
    assert.match(earlySendRes.stderr, /\[APPROVAL_REQUIRED\]/);
    assert.equal(wecomMock.state.webhookPayloads.length, 0);

    // 6. draft approve & draft copy
    const approveRes = await runCliSubprocess(['draft', 'approve', createdDraft.id], cliEnv);
    assert.equal(approveRes.code, 0);
    assert.equal(JSON.parse(approveRes.stdout).status, 'approved');

    const copyRes = await runCliSubprocess(['draft', 'copy', createdDraft.id], cliEnv);
    assert.equal(copyRes.code, 0, copyRes.stderr);
    assert.equal(copyRes.stdout.includes(replyText), true);
    assert.match(copyRes.stdout, /Manual Send Note/);

    // 7. Create a WeCom draft, approve, and send via CLI `wecom send --draft <id>`
    const wecomInboxRes = await runCliSubprocess(
      ['inbox', 'add', '--provider', 'wecom', '--text', '企业微信群播报请求'],
      cliEnv
    );
    const wecomInbox = JSON.parse(wecomInboxRes.stdout);
    const wecomDraftRes = await runCliSubprocess(
      ['draft', 'create', '--inbox', wecomInbox.id, '--text', '【通知】本周版本已发布完成。'],
      cliEnv
    );
    const wecomDraft = JSON.parse(wecomDraftRes.stdout);
    await runCliSubprocess(['draft', 'approve', wecomDraft.id], cliEnv);

    const wecomSendRes = await runCliSubprocess(
      ['wecom', 'send', '--draft', wecomDraft.id],
      cliEnv
    );
    assert.equal(wecomSendRes.code, 0, wecomSendRes.stderr);
    assert.equal(wecomMock.state.webhookPayloads.length, 1);
    assert.equal(
      wecomMock.state.webhookPayloads[0].text.content,
      '【通知】本周版本已发布完成。'
    );

    // 8. wecom check --skip-network (redacted) & missing config check
    const checkOkRes = await runCliSubprocess(['wecom', 'check', '--skip-network'], cliEnv);
    assert.equal(checkOkRes.code, 0, checkOkRes.stderr);
    assert.match(checkOkRes.stdout, /Mode:\s+webhook\+app/);
    assert.match(checkOkRes.stdout, /Network check:\s+skipped/);
    assert.equal(checkOkRes.stdout.includes(MOCK_WECOM_CORP_SECRET), false);
    assert.equal(checkOkRes.stdout.includes(MOCK_WECOM_WEBHOOK_KEY), false);

    const checkMissingRes = await runCliSubprocess(['wecom', 'check', '--skip-network'], {
      WECHAT_BRIDGE_DATA_DIR: tempDataDir,
      WECOM_WEBHOOK_URL: undefined,
      WECOM_CORP_ID: undefined,
      WECOM_CORP_SECRET: undefined,
      WECOM_AGENT_ID: undefined,
      WECOM_TO_USER: undefined,
    });
    assert.equal(checkMissingRes.code, 1);
    assert.match(checkMissingRes.stderr, /\[CONFIG_MISSING\]/);
  });

  it('15. Unified provider dispatch for iLink bot replies and custom registered providers', async () => {
    const registry = createProviderRegistry();
    /** @type {string[]} */
    const customDelivered = [];

    registry.register({
      name: 'custom_notes',
      description: 'Test custom provider',
      deliveryMode: 'official_api',
      async deliverApprovedDraft({ draft, inbox }) {
        customDelivered.push(`${inbox.id}:${draft.text}`);
        return {
          ok: true,
          draft_id: draft.id,
          inbox_id: inbox.id,
          provider: 'custom_notes',
          status: 'sent',
        };
      },
    });

    const bridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
      providerRegistry: registry,
    });

    await bridge.loginStart();
    await bridge.loginPoll();

    // iLink draft dispatch via approval queue
    const ilinkInbox = await bridge.createIlinkInbox({
      text: '帮我写一段会议纪要',
      from: 'wxid_bot_user_1',
      context_token: 'ctx_ilink_queue_01',
    });
    const ilinkDraft = await bridge.createDraft({
      inbox_id: ilinkInbox.id,
      text: '这是为你整理的会议纪要草稿（已确认）。',
    });
    await bridge.approveDraft(ilinkDraft.id);
    const ilinkDelivery = await bridge.sendApprovedDraft(ilinkDraft.id);
    assert.equal(ilinkDelivery.status, 'sent');
    assert.equal(ilinkDelivery.provider, 'ilink');
    assert.equal(mock.state.sentMessages.length, 1);
    assert.equal(
      mock.state.sentMessages[0].msg.item_list[0].text_item.text,
      '这是为你整理的会议纪要草稿（已确认）。'
    );

    // Custom provider dispatch via approval queue
    const customInbox = await bridge.createInboxItem({
      provider: 'custom_notes',
      text: 'Save summary note',
    });
    const customDraft = await bridge.createDraft({
      inbox_id: customInbox.id,
      text: 'Approved summary note',
    });
    await bridge.approveDraft(customDraft.id);
    const customRes = await bridge.sendApprovedDraft(customDraft.id);
    assert.equal(customRes.status, 'sent');
    assert.deepEqual(customDelivered, [`${customInbox.id}:Approved summary note`]);
  });

  // -------------------------------------------------------------------------
  // Brand rename, HTTP Gateway, Webhook Adapter & Shell-Command Adapter tests (16 - 19)
  // -------------------------------------------------------------------------

  it('16. Brand rename checks (package.json, CLI --help), WECHATLINK_* env precedence, and dataDir legacy fallback', async () => {
    const pkgRaw = await fs.readFile(path.join(PROJECT_ROOT, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw);
    assert.equal(pkg.name, 'wechatlink');
    assert.deepEqual(pkg.bin, { wechatlink: 'src/cli.js' });
    assert.equal(pkg.repository?.url, 'https://github.com/Atemerhan/wechatlink');

    for (const term of [
      'WeChat agent bridge',
      'MCP',
      'iLink',
      'ClawBot',
      'WeCom',
      'Codex',
      'Claude Code',
      'Antigravity',
      'Grok',
      'DeepSeek',
    ]) {
      assert.equal(
        pkg.description.includes(term),
        true,
        `package.json description must contain "${term}"`
      );
    }

    for (const kw of [
      'wechatlink',
      'grok',
      'deepseek',
      'claude-code',
      'codex',
      'antigravity',
      'mcp-server',
    ]) {
      assert.equal(pkg.keywords.includes(kw), true, `package.json keywords must contain "${kw}"`);
    }

    // CLI --help contains wechatlink and WeChat for Agents, without accidental redaction
    const helpRes = await runCliSubprocess(['--help']);
    assert.equal(helpRes.code, 0);
    assert.match(helpRes.stdout, /wechatlink/);
    assert.match(helpRes.stdout, /WeChat for Agents/);
    assert.equal(helpRes.stdout.includes('[REDACTED]'), false);
    const forbiddenTagline = new RegExp(`wechat\\s+of\\s+agent`, 'i');
    assert.equal(forbiddenTagline.test(helpRes.stdout), false);

    // WECHATLINK_* takes precedence over WECHAT_BRIDGE_*, while WECHAT_BRIDGE_* remains supported
    const savedEnv = {
      WECHATLINK_ALLOWLIST: process.env.WECHATLINK_ALLOWLIST,
      WECHAT_BRIDGE_ALLOWLIST: process.env.WECHAT_BRIDGE_ALLOWLIST,
      WECHATLINK_DATA_DIR: process.env.WECHATLINK_DATA_DIR,
      WECHAT_BRIDGE_DATA_DIR: process.env.WECHAT_BRIDGE_DATA_DIR,
    };

    try {
      process.env.WECHAT_BRIDGE_ALLOWLIST = 'wxid_legacy_only';
      delete process.env.WECHATLINK_ALLOWLIST;
      assert.deepEqual(parseAllowlist(undefined), ['wxid_legacy_only']);

      process.env.WECHATLINK_ALLOWLIST = 'wxid_wechatlink_wins';
      assert.deepEqual(parseAllowlist(undefined), ['wxid_wechatlink_wins']);

      const dirLegacyEnv = path.join(tempDataDir, 'env-legacy');
      const dirNewEnv = path.join(tempDataDir, 'env-new');
      process.env.WECHAT_BRIDGE_DATA_DIR = dirLegacyEnv;
      delete process.env.WECHATLINK_DATA_DIR;
      assert.equal(resolveDataDir(), dirLegacyEnv);

      process.env.WECHATLINK_DATA_DIR = dirNewEnv;
      assert.equal(resolveDataDir(), dirNewEnv);

      // Default dataDir resolution & legacy ~/.wechat-agent-bridge migration fallback
      delete process.env.WECHAT_BRIDGE_DATA_DIR;
      delete process.env.WECHATLINK_DATA_DIR;

      const fakeHome = path.join(tempDataDir, 'fake-home');
      await fs.mkdir(fakeHome, { recursive: true });

      // 1) Clean home -> ~/.wechatlink
      assert.equal(
        resolveDataDir(undefined, { homedir: fakeHome }),
        path.join(fakeHome, '.wechatlink')
      );

      // 2) Legacy ~/.wechat-agent-bridge exists and ~/.wechatlink does not -> keeps legacy dir
      const legacyHomeDir = path.join(fakeHome, '.wechat-agent-bridge');
      await fs.mkdir(legacyHomeDir, { recursive: true });
      assert.equal(resolveDataDir(undefined, { homedir: fakeHome }), legacyHomeDir);

      // 3) Both exist -> ~/.wechatlink takes precedence
      const newHomeDir = path.join(fakeHome, '.wechatlink');
      await fs.mkdir(newHomeDir, { recursive: true });
      assert.equal(resolveDataDir(undefined, { homedir: fakeHome }), newHomeDir);
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
    }
  });

  it('17. HTTP Gateway (src/gateway.js): auth enforcement, unauthenticated /health, redacted /status, and inbox -> draft -> approve -> copy-ready HTTP flow', async () => {
    const MOCK_GATEWAY_KEY = 'gateway-api-key-SECRET-9988';

    const bridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
    });
    await bridge.loginStart();
    await bridge.loginPoll();

    // Must refuse to start without an API key by default
    await assert.rejects(
      () =>
        startGatewayServer({
          bridge,
          port: 0,
          host: '127.0.0.1',
          apiKey: '',
        }),
      (err) => err instanceof BridgeError && err.code === 'AUTH_CONFIG_REQUIRED'
    );

    // Must refuse --allow-no-auth-localhost on non-loopback host
    await assert.rejects(
      () =>
        startGatewayServer({
          bridge,
          port: 0,
          host: '0.0.0.0',
          apiKey: '',
          allowNoAuthLocalhost: true,
        }),
      (err) => err instanceof BridgeError && err.code === 'AUTH_CONFIG_REQUIRED'
    );

    const gw = await startGatewayServer({
      bridge,
      port: 0,
      host: '127.0.0.1',
      apiKey: MOCK_GATEWAY_KEY,
    });

    const allCapturedBodies = [];
    async function gwFetch(pathname, init = {}) {
      const res = await fetch(`${gw.baseUrl}${pathname}`, init);
      const raw = await res.text();
      allCapturedBodies.push(raw);
      return {
        status: res.status,
        ok: res.ok,
        raw,
        json: raw ? JSON.parse(raw) : null,
      };
    }

    const authHeaders = {
      Authorization: `Bearer ${MOCK_GATEWAY_KEY}`,
      'Content-Type': 'application/json',
    };

    try {
      // 1. GET /health works WITHOUT auth and returns strictly { ok: true, name: "wechatlink" }
      const healthRes = await gwFetch('/health');
      assert.equal(healthRes.status, 200);
      assert.deepEqual(healthRes.json, { ok: true, name: 'wechatlink' });

      // 2. GET /status returns 401 without key and 401 with wrong key
      const noAuthStatus = await gwFetch('/status');
      assert.equal(noAuthStatus.status, 401);
      assert.equal(noAuthStatus.json.ok, false);
      assert.equal(noAuthStatus.json.error, 'UNAUTHORIZED');

      const wrongAuthStatus = await gwFetch('/status', {
        headers: { Authorization: 'Bearer wrong-key-value' },
      });
      assert.equal(wrongAuthStatus.status, 401);
      assert.equal(wrongAuthStatus.json.error, 'UNAUTHORIZED');

      // 3. GET /status with valid Bearer key returns 200 and redacted payload (no bot_token)
      const okStatus = await gwFetch('/status', { headers: authHeaders });
      assert.equal(okStatus.status, 200);
      assert.equal(okStatus.json.logged_in, true);
      assert.equal(okStatus.json.has_token, true);
      assert.equal('bot_token' in okStatus.json, false);

      // 4. POST /poll & POST /send-reply over HTTP gateway
      mock.state.updatesQueue.push({
        ret: 0,
        get_updates_buf: 'cursor_gw_1',
        msgs: [
          {
            message_id: 'msg_gw_1',
            from_user_id: 'wxid_gw_user',
            to_user_id: 'ilink_bot_mock_01',
            create_time_ms: 1710000100000,
            message_type: 1,
            context_token: 'ctx_gw_tok_1',
            item_list: [{ type: 1, text_item: { text: 'Ping via HTTP gateway' } }],
          },
        ],
      });

      const pollRes = await gwFetch('/poll', { method: 'POST', headers: authHeaders });
      assert.equal(pollRes.status, 200);
      assert.equal(pollRes.json.length, 1);
      assert.equal(pollRes.json[0].text, 'Ping via HTTP gateway');

      const replyRes = await gwFetch('/send-reply', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          to_user_id: 'wxid_gw_user',
          context_token: 'ctx_gw_tok_1',
          text: 'Pong from gateway!',
        }),
      });
      assert.equal(replyRes.status, 200);
      assert.equal(replyRes.json.ok, true);
      assert.equal(mock.state.sentMessages.length, 1);

      // 5. POST /inbox -> POST /drafts -> copy-ready before approval error -> approve -> copy-ready
      const createInboxRes = await gwFetch('/inbox', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          text: '请问周四上午可以安排技术对接吗？',
          from: '赵工',
          group: '架构评审群',
        }),
      });
      assert.equal(createInboxRes.status, 200);
      assert.equal(createInboxRes.json.provider, 'forward');

      const listInboxRes = await gwFetch('/inbox', { headers: authHeaders });
      assert.equal(listInboxRes.status, 200);
      assert.equal(listInboxRes.json.length, 1);

      const draftText = '可以，周四上午 10:00 我们准时线上接入。';
      const createDraftRes = await gwFetch('/drafts', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          inbox_id: createInboxRes.json.id,
          text: draftText,
        }),
      });
      assert.equal(createDraftRes.status, 200);
      assert.equal(createDraftRes.json.status, 'pending');

      const listDraftsRes = await gwFetch('/drafts', { headers: authHeaders });
      assert.equal(listDraftsRes.status, 200);
      assert.equal(listDraftsRes.json.length, 1);

      // Copy-ready BEFORE approval MUST fail with APPROVAL_REQUIRED (403)
      const earlyCopyRes = await gwFetch(`/drafts/${createDraftRes.json.id}/copy-ready`, {
        headers: authHeaders,
      });
      assert.equal(earlyCopyRes.status, 403);
      assert.equal(earlyCopyRes.json.ok, false);
      assert.equal(earlyCopyRes.json.error, 'APPROVAL_REQUIRED');

      // Approve draft
      const approveRes = await gwFetch(`/drafts/${createDraftRes.json.id}/approve`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ approved_by: 'http-reviewer' }),
      });
      assert.equal(approveRes.status, 200);
      assert.equal(approveRes.json.status, 'approved');
      assert.equal(approveRes.json.approved_by, 'http-reviewer');

      // Copy-ready AFTER approval succeeds
      const copyReadyRes = await gwFetch(`/drafts/${createDraftRes.json.id}/copy-ready`, {
        headers: authHeaders,
      });
      assert.equal(copyReadyRes.status, 200);
      assert.equal(copyReadyRes.json.status, 'copy_ready');
      assert.equal(copyReadyRes.json.text, draftText);
      assert.equal(copyReadyRes.json.manual_send_required, true);

      // Reject flow on a second draft
      const draft2Res = await gwFetch('/drafts', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          inbox_id: createInboxRes.json.id,
          text: '待拒绝草稿',
        }),
      });
      const rejectRes = await gwFetch(`/drafts/${draft2Res.json.id}/reject`, {
        method: 'POST',
        headers: authHeaders,
      });
      assert.equal(rejectRes.status, 200);
      assert.equal(rejectRes.json.status, 'rejected');

      // Verify zero fake secrets leaked across all HTTP responses
      const combinedOutput = allCapturedBodies.join('\n');
      for (const secret of [
        MOCK_SECRET_TOKEN,
        MOCK_GATEWAY_KEY,
        MOCK_WECOM_CORP_SECRET,
        MOCK_WECOM_WEBHOOK_KEY,
      ]) {
        assert.equal(combinedOutput.includes(secret), false, `Gateway leaked secret: ${secret}`);
      }
    } finally {
      await gw.close();
    }
  });

  it('18. Webhook Adapter (src/adapters.js): POST body shape, {text} & {reply} responses, empty reply -> null, and poll-reply E2E', async () => {
    /** @type {Array<{ headers: http.IncomingHttpHeaders, body: any }>} */
    const receivedWebhookCalls = [];
    /** @type {Array<{ status?: number, body?: any }>} */
    const queuedWebhookReplies = [];

    const webhookServer = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        receivedWebhookCalls.push({
          headers: req.headers,
          body: raw ? JSON.parse(raw) : null,
        });
        const next = queuedWebhookReplies.shift() ?? { status: 200, body: {} };
        const status = next.status ?? 200;
        if (next.body === undefined || next.body === null) {
          res.writeHead(status);
          res.end();
          return;
        }
        const payload = typeof next.body === 'string' ? next.body : JSON.stringify(next.body);
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(payload);
      });
    });

    await new Promise((resolve, reject) => {
      webhookServer.once('error', reject);
      webhookServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = webhookServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const webhookUrl = `http://127.0.0.1:${port}/agent-hook`;

    try {
      const adapter = createWebhookAdapter({
        url: webhookUrl,
        headers: { 'X-Agent-Test': 'wechatlink-mock' },
        timeoutMs: 5000,
      });

      // 1. Expects { text } response and verifies exact POST body fields
      queuedWebhookReplies.push({ status: 200, body: { text: 'Reply via text field' } });
      const res1 = await adapter.handleMessage({
        id: 'msg_wh_01',
        from_user_id: 'wxid_alice',
        text: 'Hello webhook!',
        context_token: 'ctx_wh_01',
        received_at: '2026-12-22T09:51:00.000Z',
      });
      assert.deepEqual(res1, { text: 'Reply via text field' });
      assert.equal(receivedWebhookCalls.length, 1);
      assert.equal(receivedWebhookCalls[0].headers['x-agent-test'], 'wechatlink-mock');
      assert.deepEqual(receivedWebhookCalls[0].body, {
        id: 'msg_wh_01',
        from_user_id: 'wxid_alice',
        text: 'Hello webhook!',
        context_token: 'ctx_wh_01',
        received_at: '2026-12-22T09:51:00.000Z',
      });

      // 2. Accepts { reply } response synonym
      queuedWebhookReplies.push({ status: 200, body: { reply: 'Reply via reply field' } });
      const res2 = await adapter.handleMessage({
        message_id: 'msg_wh_02',
        from_user_id: 'wxid_bob',
        text: 'Testing reply field',
        context_token: 'ctx_wh_02',
        create_time_ms: 1710000200000,
      });
      assert.deepEqual(res2, { text: 'Reply via reply field' });
      assert.equal(receivedWebhookCalls[1].body.id, 'msg_wh_02');
      assert.equal(
        receivedWebhookCalls[1].body.received_at,
        new Date(1710000200000).toISOString()
      );

      // 3. Empty object, blank text, and 204 No Content -> null
      queuedWebhookReplies.push(
        { status: 200, body: {} },
        { status: 200, body: { text: '   ' } },
        { status: 204, body: null }
      );
      assert.equal(
        await adapter.handleMessage({ id: '3', from_user_id: 'u', text: 'a', context_token: 'c' }),
        null
      );
      assert.equal(
        await adapter.handleMessage({ id: '4', from_user_id: 'u', text: 'b', context_token: 'c' }),
        null
      );
      assert.equal(
        await adapter.handleMessage({ id: '5', from_user_id: 'u', text: 'c', context_token: 'c' }),
        null
      );

      // 4. Full bridge poll -> webhook -> sendTextReply cycle via runWebhookOnce
      const bridge = createBridge({
        baseUrl: mock.baseUrl,
        dataDir: tempDataDir,
        minSendIntervalMs: 10,
      });
      await bridge.loginStart();
      await bridge.loginPoll();

      mock.state.updatesQueue.push({
        ret: 0,
        get_updates_buf: 'cursor_wh_loop_1',
        msgs: [
          {
            message_id: 'msg_loop_1',
            from_user_id: 'wxid_loop_1',
            to_user_id: 'ilink_bot_mock_01',
            create_time_ms: 1710000300000,
            message_type: 1,
            context_token: 'ctx_loop_1',
            item_list: [{ type: 1, text_item: { text: 'First question' } }],
          },
          {
            message_id: 'msg_loop_2',
            from_user_id: 'wxid_loop_2',
            to_user_id: 'ilink_bot_mock_01',
            create_time_ms: 1710000301000,
            message_type: 1,
            context_token: 'ctx_loop_2',
            item_list: [{ type: 1, text_item: { text: 'Silent event' } }],
          },
        ],
      });

      queuedWebhookReplies.push(
        { status: 200, body: { reply: 'Answered first question' } },
        { status: 200, body: {} }
      );

      const summary = await runWebhookOnce({ bridge, adapter });
      assert.equal(summary.polled, 2);
      assert.equal(summary.replied, 1);
      assert.equal(summary.skipped, 1);
      assert.equal(mock.state.sentMessages.length, 1);
      assert.equal(mock.state.sentMessages[0].msg.to_user_id, 'wxid_loop_1');
      assert.equal(
        mock.state.sentMessages[0].msg.item_list[0].text_item.text,
        'Answered first question'
      );
      assert.equal(JSON.stringify(summary).includes(MOCK_SECRET_TOKEN), false);
    } finally {
      await new Promise((resolve) => webhookServer.close(() => resolve()));
    }
  });

  it('19. Shell-Command Adapter (src/adapters.js & CLI exec --once): stdin JSON + WECHATLINK_* env vars, trimmed stdout, empty -> null', async () => {
    const echoScript = [
      'let raw = "";',
      'process.stdin.setEncoding("utf8");',
      'process.stdin.on("data", (c) => { raw += c; });',
      'process.stdin.on("end", () => {',
      '  const msg = JSON.parse(raw);',
      '  const envText = process.env.WECHATLINK_MESSAGE_TEXT;',
      '  const envFrom = process.env.WECHATLINK_FROM_USER_ID;',
      '  console.log(`  [${envFrom}] ${envText} (id=${msg.id})  `);',
      '});',
    ].join(' ');

    const cmdAdapter = createCommandAdapter({
      command: process.execPath,
      args: ['-e', echoScript],
      timeoutMs: 5000,
    });

    const reply = await cmdAdapter.handleMessage({
      id: 'cmd_msg_1',
      from_user_id: 'wxid_cmd_user',
      text: 'run status check',
      context_token: 'ctx_cmd_1',
      received_at: '2026-12-22T09:52:00.000Z',
    });
    assert.deepEqual(reply, {
      text: '[wxid_cmd_user] run status check (id=cmd_msg_1)',
    });

    // Empty / whitespace-only stdout -> null (no reply)
    const silentAdapter = createCommandAdapter({
      command: process.execPath,
      args: ['-e', 'process.stdout.write("   \\n  ")'],
      timeoutMs: 5000,
    });
    const silentReply = await silentAdapter.handleMessage({
      id: 'cmd_msg_2',
      from_user_id: 'wxid_cmd_user',
      text: 'ignore me',
      context_token: 'ctx_cmd_2',
    });
    assert.equal(silentReply, null);

    // Non-zero exit surfaces structured COMMAND_ERROR
    const failingAdapter = createCommandAdapter({
      command: process.execPath,
      args: ['-e', 'console.error("boom"); process.exit(2);'],
      timeoutMs: 5000,
    });
    await assert.rejects(
      () =>
        failingAdapter.handleMessage({
          id: 'cmd_msg_3',
          from_user_id: 'wxid_cmd_user',
          text: 'fail',
          context_token: 'ctx_cmd_3',
        }),
      (err) => err instanceof BridgeError && err.code === 'COMMAND_ERROR'
    );

    // End-to-end CLI `wechatlink exec --once -- node -e ...` + runCommandOnce against mock iLink server
    const bridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
    });
    await bridge.loginStart();
    await bridge.loginPoll();

    mock.state.updatesQueue.push({
      ret: 0,
      get_updates_buf: 'cursor_cmd_e2e_1',
      msgs: [
        {
          message_id: 'msg_cmd_e2e_1',
          from_user_id: 'wxid_cli_exec',
          to_user_id: 'ilink_bot_mock_01',
          create_time_ms: 1710000400000,
          message_type: 1,
          context_token: 'ctx_cli_exec_1',
          item_list: [{ type: 1, text_item: { text: '你好命令适配器' } }],
        },
      ],
    });

    const cliExecRes = await runCliSubprocess(
      [
        'exec',
        '--once',
        '--',
        process.execPath,
        '-e',
        'console.log("CLI回复：" + process.env.WECHATLINK_MESSAGE_TEXT)',
      ],
      {
        WECHATLINK_BASE_URL: mock.baseUrl,
        WECHATLINK_DATA_DIR: tempDataDir,
      }
    );

    assert.equal(cliExecRes.code, 0, cliExecRes.stderr);
    const execSummary = JSON.parse(cliExecRes.stdout);
    assert.equal(execSummary.polled, 1);
    assert.equal(execSummary.replied, 1);
    assert.equal(mock.state.sentMessages.length, 1);
    assert.equal(
      mock.state.sentMessages[0].msg.item_list[0].text_item.text,
      'CLI回复：你好命令适配器'
    );
    assert.equal(cliExecRes.stdout.includes(MOCK_SECRET_TOKEN), false);
    assert.equal(cliExecRes.stderr.includes(MOCK_SECRET_TOKEN), false);

    // Also verify runCommandOnce directly when queue is empty
    const emptyOnce = await runCommandOnce({ bridge, adapter: cmdAdapter });
    assert.equal(emptyOnce.polled, 0);
    assert.equal(emptyOnce.replied, 0);
  });

  it('20. Transient network/body/5xx failures retry on idempotent calls, avoid duplicate sendTextReply by default, and redact secrets', async () => {
    // 1. Idempotent calls retry fetch throws, mid-stream body failures, and transient 503 responses.
    let calls = 0;
    const flakyFetch = async (url, init) => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError('fetch failed', {
          cause: new Error(`read ECONNRESET for Bearer ${MOCK_SECRET_TOKEN}`),
        });
      }
      if (calls === 2) {
        return {
          ok: true,
          status: 200,
          async text() {
            throw new TypeError('terminated');
          },
        };
      }
      if (calls === 3) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return fetch(url, init);
    };
    const bridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
      fetchImpl: flakyFetch,
      maxRetries: 3,
      retryDelayMs: 1,
    });
    const qr = await bridge.loginStart();
    assert.ok(qr.qrcode_img_content);
    assert.equal(calls, 4);
    await bridge.loginPoll();

    // 2. Persistent failure surfaces NETWORK_ERROR after retries with full secret redaction
    // (including bot_token in err.cause and basic-auth password in proxy/baseUrl).
    const proxyPass = 'ProxyPassSecret9988';
    let deadCalls = 0;
    const deadBridge = createBridge({
      baseUrl: `http://proxyuser:${proxyPass}@127.0.0.1:9`,
      dataDir: tempDataDir,
      fetchImpl: async (url) => {
        deadCalls += 1;
        throw new TypeError('fetch failed', {
          cause: new Error(`connect ECONNREFUSED ${url} token=${MOCK_SECRET_TOKEN}`),
        });
      },
      maxRetries: 1,
      retryDelayMs: 1,
    });
    await assert.rejects(
      () => deadBridge.pollMessages(),
      (err) => {
        assert.equal(err instanceof BridgeError, true);
        assert.equal(err.code, 'NETWORK_ERROR');
        assert.match(err.message, /after 2 attempts/);
        assert.equal(err.message.includes(MOCK_SECRET_TOKEN), false);
        assert.equal(err.message.includes(proxyPass), false);
        assert.equal(JSON.stringify(err).includes(MOCK_SECRET_TOKEN), false);
        assert.equal(JSON.stringify(err).includes(proxyPass), false);
        return true;
      }
    );
    assert.equal(deadCalls, 2);

    // 3. Duplicate-send safety: sendTextReply does NOT auto-retry by default (maxSendRetries = 0).
    let sendCalls = 0;
    const noDupSendBridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
      minSendIntervalMs: 0,
      maxRetries: 3,
      retryDelayMs: 1,
      fetchImpl: async () => {
        sendCalls += 1;
        throw new TypeError('fetch failed', {
          cause: new Error('SocketError: other side closed'),
        });
      },
    });
    await assert.rejects(
      () =>
        noDupSendBridge.sendTextReply({
          to_user_id: 'wxid_user_nodup',
          context_token: 'ctx_nodup_1',
          text: 'Only send once',
        }),
      (err) =>
        err instanceof BridgeError &&
        err.code === 'NETWORK_ERROR' &&
        !err.message.includes('attempts') &&
        !err.message.includes(MOCK_SECRET_TOKEN)
    );
    assert.equal(sendCalls, 1, 'sendTextReply must not auto-retry by default');

    // 4. Opt-in maxSendRetries reuses the exact same msg.client_id across attempts.
    const seenClientIds = [];
    const optInSendBridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
      minSendIntervalMs: 0,
      maxSendRetries: 1,
      retryDelayMs: 1,
      fetchImpl: async (url, init) => {
        const parsed = JSON.parse(String(init.body));
        seenClientIds.push(parsed.msg.client_id);
        if (seenClientIds.length === 1) {
          throw new TypeError('fetch failed');
        }
        return fetch(url, init);
      },
    });
    const optInRes = await optInSendBridge.sendTextReply({
      to_user_id: 'wxid_user_optin',
      context_token: 'ctx_optin_1',
      text: 'Opt-in retry',
    });
    assert.equal(optInRes.ok, true);
    assert.equal(seenClientIds.length, 2);
    assert.equal(seenClientIds[0], seenClientIds[1]);
    assert.equal(optInRes.client_id, seenClientIds[0]);
  });

  it('21. CLI "init" echo self-test survives transient poll errors within timeout and aborts on SESSION_EXPIRED', async () => {
    mock.state.qrStatusQueue.push({
      ret: 0,
      status: 'confirmed',
      bot_token: MOCK_SECRET_TOKEN,
      ilink_bot_id: 'bot_resilient_01',
      ilink_user_id: 'user_resilient_01',
      baseurl: mock.baseUrl,
    });
    mock.state.updatesQueue.push({
      ret: 0,
      get_updates_buf: 'cursor_resilient_1',
      msgs: [
        {
          message_id: 'msg_resilient_1',
          from_user_id: 'wxid_resilient_sender',
          to_user_id: 'bot_resilient_01',
          create_time_ms: 1710000500000,
          message_type: 1,
          context_token: 'ctx_resilient_1',
          item_list: [{ type: 1, text_item: { text: '断网恢复测试' } }],
        },
      ],
    });

    // Fail enough consecutive getupdates calls to exhaust requestJson's internal retries
    // so bridge.pollMessages() itself throws NETWORK_ERROR inside init's echo loop,
    // followed by a transient HTTP 502, then succeed on the next poll iteration.
    let getUpdatesCalls = 0;
    const flakyInitBridge = createBridge({
      baseUrl: mock.baseUrl,
      dataDir: tempDataDir,
      maxRetries: 1,
      retryDelayMs: 1,
      fetchImpl: async (url, init) => {
        if (String(url).includes('/ilink/bot/getupdates')) {
          getUpdatesCalls += 1;
          if (getUpdatesCalls <= 2) {
            throw new TypeError('fetch failed', {
              cause: new Error(`ECONNRESET ${MOCK_SECRET_TOKEN}`),
            });
          }
          if (getUpdatesCalls <= 4) {
            return new Response('Bad Gateway', { status: 502 });
          }
        }
        return fetch(url, init);
      },
    });

    let stdoutBuf = '';
    let stderrBuf = '';
    const outStream = new PassThrough();
    const errStream = new PassThrough();
    outStream.on('data', (c) => {
      stdoutBuf += c.toString('utf8');
    });
    errStream.on('data', (c) => {
      stderrBuf += c.toString('utf8');
    });

    const code = await runCli(
      [
        'init',
        '--poll-interval-ms',
        '10',
        '--timeout-ms',
        '2000',
        '--echo-timeout-ms',
        '2000',
      ],
      {
        stdout: outStream,
        stderr: errStream,
        bridge: flakyInitBridge,
      }
    );

    assert.equal(code, 0, `Expected exit code 0, got ${code}; stderr=${stderrBuf}`);
    assert.match(stderrBuf, /Warning \(echo self-test\): \[NETWORK_ERROR\]/);
    assert.match(stderrBuf, /Warning \(echo self-test\): \[HTTP_ERROR\]/);
    assert.match(stdoutBuf, /收到：断网恢复测试/);
    assert.equal(stdoutBuf.includes(MOCK_SECRET_TOKEN), false);
    assert.equal(stderrBuf.includes(MOCK_SECRET_TOKEN), false);

    // Fatal SESSION_EXPIRED during echo self-test must still abort immediately (exit 1).
    const tempDir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'wab-test-exp-'));
    try {
      mock.state.qrStatusQueue.push({
        ret: 0,
        status: 'confirmed',
        bot_token: MOCK_SECRET_TOKEN,
        ilink_bot_id: 'bot_exp_01',
        ilink_user_id: 'user_exp_01',
        baseurl: mock.baseUrl,
      });
      mock.state.updatesQueue.push({
        ret: -1,
        errcode: -14,
        errmsg: `expired ${MOCK_SECRET_TOKEN}`,
      });

      let expErr = '';
      const expOutStream = new PassThrough();
      const expErrStream = new PassThrough();
      expErrStream.on('data', (c) => {
        expErr += c.toString('utf8');
      });

      const expCode = await runCli(
        [
          'init',
          '--data-dir',
          tempDir2,
          '--base-url',
          mock.baseUrl,
          '--poll-interval-ms',
          '10',
          '--timeout-ms',
          '2000',
          '--echo-timeout-ms',
          '2000',
        ],
        {
          stdout: expOutStream,
          stderr: expErrStream,
        }
      );

      assert.equal(expCode, 1);
      assert.match(expErr, /\[SESSION_EXPIRED\]/);
      assert.equal(expErr.includes(MOCK_SECRET_TOKEN), false);
    } finally {
      await fs.rm(tempDir2, { recursive: true, force: true });
    }
  });

  it('22. iLink non-text inbound item metadata passthrough preserves raw items without breaking pure-text shape or adapters', async () => {
    const rawImageItem = {
      type: 2,
      image_item: {
        media_id: 'mock_media_01',
        encrypt_query_param: 'mock_enc_param',
        hd_size: 40960,
      },
    };
    const rawVoiceItem = {
      type: 3,
      voice_item: {
        duration_ms: 4200,
        format: 'silk',
      },
    };

    const normalized = normalizeInboundMessages([
      // 1) Pure text: must NOT carry `non_text_items` property so existing text callers stay identical
      {
        message_id: 'm_text_only',
        from_user_id: 'wxid_sender_a',
        to_user_id: 'ilink_bot_mock_01',
        create_time_ms: 1710000500000,
        message_type: 1,
        context_token: 'ctx_text_only',
        item_list: [{ type: 1, text_item: { text: '纯文本消息' } }],
      },
      // 2) Pure image: text is null, item_types is [2], non_text_items preserves raw fields
      {
        message_id: 'm_image_only',
        from_user_id: 'wxid_sender_a',
        to_user_id: 'ilink_bot_mock_01',
        create_time_ms: 1710000501000,
        message_type: 1,
        context_token: 'ctx_image_only',
        item_list: [rawImageItem],
      },
      // 3) Mixed text + non-text items: joins text parts AND keeps non_text_items
      {
        message_id: 'm_mixed',
        from_user_id: 'wxid_sender_a',
        to_user_id: 'ilink_bot_mock_01',
        create_time_ms: 1710000502000,
        message_type: 1,
        context_token: 'ctx_mixed',
        item_list: [
          { type: 1, text_item: { text: '附带说明' } },
          rawImageItem,
          rawVoiceItem,
        ],
      },
    ]);

    assert.equal(normalized.length, 3);
    assert.equal('non_text_items' in normalized[0], false);
    assert.equal(normalized[0].text, '纯文本消息');
    assert.deepEqual(normalized[0].item_types, [1]);

    assert.equal(normalized[1].text, null);
    assert.deepEqual(normalized[1].item_types, [2]);
    assert.deepEqual(normalized[1].non_text_items, [rawImageItem]);

    // Defensive clone verification: mutating returned metadata does not mutate original input
    normalized[1].non_text_items[0].image_item.media_id = 'mutated';
    assert.equal(rawImageItem.image_item.media_id, 'mock_media_01');

    assert.equal(normalized[2].text, '附带说明');
    assert.deepEqual(normalized[2].item_types, [1, 2, 3]);
    assert.deepEqual(normalized[2].non_text_items, [rawImageItem, rawVoiceItem]);

    // Adapter payload passthrough: pure-text keeps exact 5 keys; non-text includes item_types + non_text_items
    const pureTextAdapterPayload = buildAdapterMessagePayload(normalized[0]);
    assert.deepEqual(Object.keys(pureTextAdapterPayload).sort(), [
      'context_token',
      'from_user_id',
      'id',
      'received_at',
      'text',
    ]);

    const mixedAdapterPayload = buildAdapterMessagePayload(normalized[2]);
    assert.deepEqual(mixedAdapterPayload.item_types, [1, 2, 3]);
    assert.deepEqual(mixedAdapterPayload.non_text_items, [rawImageItem, rawVoiceItem]);

    // Command adapter exposes WECHATLINK_ITEM_TYPES and stdin non_text_items
    const inspectScript = [
      'let raw = "";',
      'process.stdin.setEncoding("utf8");',
      'process.stdin.on("data", (c) => { raw += c; });',
      'process.stdin.on("end", () => {',
      '  const body = JSON.parse(raw);',
      '  console.log(JSON.stringify({',
      '    itemTypesEnv: process.env.WECHATLINK_ITEM_TYPES,',
      '    nonTextCount: Array.isArray(body.non_text_items) ? body.non_text_items.length : 0,',
      '    firstType: body.non_text_items?.[0]?.type ?? null,',
      '  }));',
      '});',
    ].join(' ');
    const cmdAdapter = createCommandAdapter({
      command: process.execPath,
      args: ['-e', inspectScript],
      timeoutMs: 5000,
    });
    const cmdReply = await cmdAdapter.handleMessage(normalized[2]);
    assert.deepEqual(JSON.parse(cmdReply.text), {
      itemTypesEnv: '1,2,3',
      nonTextCount: 2,
      firstType: 2,
    });
  });
});
