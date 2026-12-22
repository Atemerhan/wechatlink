/**
 * WeChatLink (wechatlink) — WeChat for Agents — Core library
 *
 * Unified connector combining:
 *   - Module A: Tencent iLink / ClawBot BOT channel (QR scan login only, never password;
 *     dedicated bot conversation scope only; 0600 local token persistence).
 *   - Module B: Safe personal-account assistant & enterprise messaging via a unified
 *     provider interface (`forward` manual copy-ready workflow + official `wecom`
 *     webhook/app messaging), gated behind a persistent approval queue and redacted
 *     audit log.
 */

import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { BridgeError, getEnvSecretHints, redactSecrets } from './errors.js';
import {
  AUDIT_FILENAME,
  MANUAL_SEND_NOTE,
  QUEUE_FILENAME,
  appendAuditLog,
  createAssistantQueue,
  createProviderRegistry,
  forwardProvider,
  ilinkProvider,
  wecomProvider,
} from './providers.js';
import {
  DEFAULT_WECOM_API_BASE_URL,
  buildWecomAppSendRequest,
  buildWecomGetTokenRequest,
  buildWecomWebhookRequest,
  checkWecomConfig,
  resolveWecomConfigInput,
  validateWecomConfig,
} from './wecom.js';
import {
  DEFAULT_GATEWAY_HOST,
  DEFAULT_GATEWAY_PORT,
  DEFAULT_MAX_BODY_BYTES,
  createGatewayHandler,
  isLoopbackHost,
  resolveGatewayApiKey,
  startGatewayServer,
} from './gateway.js';
import {
  DEFAULT_ADAPTER_TIMEOUT_MS,
  buildAdapterMessagePayload,
  createCommandAdapter,
  createWebhookAdapter,
  runAdapterOnce,
  runCommandOnce,
  runWebhookOnce,
} from './adapters.js';

export {
  AUDIT_FILENAME,
  BridgeError,
  DEFAULT_ADAPTER_TIMEOUT_MS,
  DEFAULT_GATEWAY_HOST,
  DEFAULT_GATEWAY_PORT,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_WECOM_API_BASE_URL,
  MANUAL_SEND_NOTE,
  QUEUE_FILENAME,
  appendAuditLog,
  buildAdapterMessagePayload,
  buildWecomAppSendRequest,
  buildWecomGetTokenRequest,
  buildWecomWebhookRequest,
  checkWecomConfig,
  createAssistantQueue,
  createCommandAdapter,
  createGatewayHandler,
  createProviderRegistry,
  createWebhookAdapter,
  forwardProvider,
  getEnvSecretHints,
  ilinkProvider,
  isLoopbackHost,
  redactSecrets,
  resolveGatewayApiKey,
  resolveWecomConfigInput,
  runAdapterOnce,
  runCommandOnce,
  runWebhookOnce,
  startGatewayServer,
  validateWecomConfig,
  wecomProvider,
};

export const DEFAULT_BASE_URL = 'https://ilinkai.weixin.qq.com';
export const DEFAULT_CHANNEL_VERSION = '0.1.0';
export const DEFAULT_MIN_SEND_INTERVAL_MS = 1000;
export const STATE_FILENAME = 'state.json';
export const DEFAULT_DATA_DIR_NAME = '.wechatlink';
export const LEGACY_DATA_DIR_NAME = '.wechat-agent-bridge';

/**
 * Resolve data directory from explicit option, WECHATLINK_DATA_DIR, WECHAT_BRIDGE_DATA_DIR,
 * or ~/.wechatlink (falling back to legacy ~/.wechat-agent-bridge if it exists and ~/.wechatlink does not).
 *
 * @param {string} [dataDir]
 * @param {{ homedir?: string }} [options]
 * @returns {string}
 */
export function resolveDataDir(dataDir, options = {}) {
  const home =
    typeof options?.homedir === 'string' && options.homedir.trim()
      ? path.resolve(options.homedir.trim())
      : os.homedir();

  const explicit =
    (typeof dataDir === 'string' && dataDir.trim()) ||
    (typeof process.env.WECHATLINK_DATA_DIR === 'string' && process.env.WECHATLINK_DATA_DIR.trim()) ||
    (typeof process.env.WECHAT_BRIDGE_DATA_DIR === 'string' && process.env.WECHAT_BRIDGE_DATA_DIR.trim()) ||
    '';

  if (explicit) {
    if (explicit === '~') {
      return home;
    }
    if (explicit.startsWith('~/') || explicit.startsWith('~\\')) {
      return path.join(home, explicit.slice(2));
    }
    return path.resolve(explicit);
  }

  const preferredDir = path.join(home, DEFAULT_DATA_DIR_NAME);
  const legacyDir = path.join(home, LEGACY_DATA_DIR_NAME);
  if (!fsSync.existsSync(preferredDir) && fsSync.existsSync(legacyDir)) {
    return legacyDir;
  }
  return preferredDir;
}

/**
 * Parse allowlist from array, comma-separated string, WECHATLINK_ALLOWLIST, or WECHAT_BRIDGE_ALLOWLIST.
 * WECHATLINK_ALLOWLIST takes precedence over WECHAT_BRIDGE_ALLOWLIST.
 *
 * @param {string[] | string | undefined} allowlistOption
 * @returns {string[]}
 */
export function parseAllowlist(allowlistOption) {
  if (Array.isArray(allowlistOption)) {
    return allowlistOption.map((v) => String(v).trim()).filter(Boolean);
  }
  const raw =
    typeof allowlistOption === 'string'
      ? allowlistOption
      : (typeof process.env.WECHATLINK_ALLOWLIST === 'string' &&
          process.env.WECHATLINK_ALLOWLIST.trim()) ||
        (typeof process.env.WECHAT_BRIDGE_ALLOWLIST === 'string' &&
          process.env.WECHAT_BRIDGE_ALLOWLIST.trim()) ||
        '';
  return raw
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

/**
 * Normalize base URL by removing trailing slashes.
 *
 * @param {string} url
 * @returns {string}
 */
function normalizeBaseUrl(url) {
  return String(url).trim().replace(/\/+$/, '');
}

/**
 * Generate X-WECHAT-UIN header value: base64(String(randomUint32)).
 *
 * @returns {string}
 */
export function generateWechatUin() {
  const uint32 = crypto.randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), 'utf8').toString('base64');
}

/**
 * Build standard authenticated headers for iLink bot POST requests.
 *
 * @param {string} botToken
 * @returns {Record<string, string>}
 */
function buildBotAuthHeaders(botToken) {
  return {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    Authorization: `Bearer ${botToken}`,
    'X-WECHAT-UIN': generateWechatUin(),
  };
}

/**
 * Atomically write state.json with strict 0600 permissions.
 *
 * @param {string} dirPath
 * @param {Record<string, unknown>} data
 */
async function writeStateFile(dirPath, data) {
  await fs.mkdir(dirPath, { recursive: true, mode: 0o700 });
  const targetPath = path.join(dirPath, STATE_FILENAME);
  const tmpSuffix = `${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const tmpPath = path.join(dirPath, `.${STATE_FILENAME}.${tmpSuffix}`);
  const payload = `${JSON.stringify(data, null, 2)}\n`;

  await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
  await fs.chmod(tmpPath, 0o600);
  await fs.rename(tmpPath, targetPath);
  await fs.chmod(targetPath, 0o600);
}

/**
 * Read state.json safely, capturing existence, POSIX mode bits, and parse health.
 *
 * @param {string} dirPath
 * @returns {Promise<{ exists: boolean, data: Record<string, any>, mode: number | null, corrupt: boolean }>}
 */
async function readStateFile(dirPath) {
  const targetPath = path.join(dirPath, STATE_FILENAME);
  let stat;
  try {
    stat = await fs.stat(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { exists: false, data: {}, mode: null, corrupt: false };
    }
    throw err;
  }

  const raw = await fs.readFile(targetPath, 'utf8');
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, data: {}, mode: stat.mode, corrupt: true };
    }
    return { exists: true, data: parsed, mode: stat.mode, corrupt: false };
  } catch {
    return { exists: true, data: {}, mode: stat.mode, corrupt: true };
  }
}

/**
 * Normalize raw iLink WeixinMessage entries:
 * - Keeps only inbound user messages (message_type === 1; filters out bot messages type 2).
 * - Applies optional allowlist on from_user_id.
 * - Extracts text from item_list type 1 items and sets text: null for non-text messages.
 *
 * @param {unknown} rawMsgs
 * @param {string[]} allowlist
 * @returns {Array<{
 *   message_id: string | number | null,
 *   from_user_id: string,
 *   to_user_id: string,
 *   create_time_ms: number | null,
 *   message_type: number,
 *   context_token: string | null,
 *   text: string | null,
 *   item_types: Array<number | string>
 * }>}
 */
export function normalizeInboundMessages(rawMsgs, allowlist = []) {
  if (!Array.isArray(rawMsgs)) {
    return [];
  }

  const allowSet = allowlist.length > 0 ? new Set(allowlist) : null;
  const normalized = [];

  for (const msg of rawMsgs) {
    if (!msg || typeof msg !== 'object') {
      continue;
    }
    if (msg.message_type !== 1) {
      continue;
    }

    const fromUserId =
      typeof msg.from_user_id === 'string'
        ? msg.from_user_id
        : String(msg.from_user_id ?? '');

    if (allowSet && !allowSet.has(fromUserId)) {
      continue;
    }

    const toUserId =
      typeof msg.to_user_id === 'string'
        ? msg.to_user_id
        : String(msg.to_user_id ?? '');

    const itemList = Array.isArray(msg.item_list) ? msg.item_list : [];
    const itemTypes = [];
    const textParts = [];

    for (const item of itemList) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      if (typeof item.type === 'number' || typeof item.type === 'string') {
        itemTypes.push(item.type);
      }
      if (item.type === 1 && typeof item.text_item?.text === 'string') {
        textParts.push(item.text_item.text);
      }
    }

    normalized.push({
      message_id: msg.message_id ?? null,
      from_user_id: fromUserId,
      to_user_id: toUserId,
      create_time_ms:
        typeof msg.create_time_ms === 'number' ? msg.create_time_ms : (msg.create_time_ms ?? null),
      message_type: 1,
      context_token:
        typeof msg.context_token === 'string' && msg.context_token.length > 0
          ? msg.context_token
          : null,
      text: textParts.length > 0 ? textParts.join('\n') : null,
      item_types: itemTypes,
    });
  }

  return normalized;
}

/**
 * Inspect iLink JSON response for session expiration (-14) or non-zero ret/errcode.
 *
 * @param {Record<string, any>} payload
 * @param {string[]} secrets
 */
function assertIlinkSuccess(payload, secrets = []) {
  const errcode = payload?.errcode;
  const ret = payload?.ret;

  if (errcode === -14 || ret === -14) {
    throw new BridgeError(
      'SESSION_EXPIRED',
      'WeChat bot session expired (errcode -14). Please re-run "wechatlink init" to scan a fresh QR code.'
    );
  }

  const hasRetError = ret !== undefined && ret !== 0;
  const hasErrcodeError = errcode !== undefined && errcode !== 0;
  if (hasRetError || hasErrcodeError) {
    const rawDetail =
      payload?.errmsg || payload?.message || `ret=${ret ?? 'n/a'} errcode=${errcode ?? 'n/a'}`;
    throw new BridgeError(
      'API_ERROR',
      redactSecrets(`iLink API error: ${rawDetail}`, secrets),
      {
        ret: ret ?? null,
        errcode: errcode ?? null,
      }
    );
  }
}

/**
 * Create a unified WeChat iLink / ClawBot + Module B assistant bridge instance.
 *
 * @param {object} [options]
 * @param {string} [options.baseUrl] Override iLink API base URL (or WECHATLINK_BASE_URL / WECHAT_BRIDGE_BASE_URL)
 * @param {string} [options.dataDir] Local state directory (or WECHATLINK_DATA_DIR / WECHAT_BRIDGE_DATA_DIR, default ~/.wechatlink)
 * @param {typeof globalThis.fetch} [options.fetchImpl] Custom fetch implementation for testing
 * @param {string[] | string} [options.allowlist] Allowed sender user IDs (or WECHATLINK_ALLOWLIST / WECHAT_BRIDGE_ALLOWLIST)
 * @param {number} [options.minSendIntervalMs] Minimum interval between replies in ms (default 1000)
 * @param {string} [options.channelVersion] Reported base_info.channel_version (default "0.1.0")
 * @param {import('./wecom.js').WecomConfigInput} [options.wecom] Optional WeCom config overrides (falls back to WECOM_* env vars)
 * @param {ReturnType<typeof createProviderRegistry>} [options.providerRegistry] Optional custom provider registry
 */
export function createBridge(options = {}) {
  const explicitBaseRaw =
    (typeof options.baseUrl === 'string' && options.baseUrl.trim()) ||
    (typeof process.env.WECHATLINK_BASE_URL === 'string' &&
      process.env.WECHATLINK_BASE_URL.trim()) ||
    (typeof process.env.WECHAT_BRIDGE_BASE_URL === 'string' &&
      process.env.WECHAT_BRIDGE_BASE_URL.trim()) ||
    null;
  const explicitBaseUrl = explicitBaseRaw ? normalizeBaseUrl(explicitBaseRaw) : null;

  const dataDir = resolveDataDir(options.dataDir);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new BridgeError(
      'ENVIRONMENT_ERROR',
      'Global fetch is unavailable. Node.js >= 20 is required.'
    );
  }

  const allowlist = parseAllowlist(options.allowlist);
  const minSendIntervalMs =
    typeof options.minSendIntervalMs === 'number' && options.minSendIntervalMs >= 0
      ? options.minSendIntervalMs
      : DEFAULT_MIN_SEND_INTERVAL_MS;
  const channelVersion =
    typeof options.channelVersion === 'string' && options.channelVersion.trim()
      ? options.channelVersion.trim()
      : DEFAULT_CHANNEL_VERSION;

  let lastSendAtMs = 0;

  /**
   * Determine effective base URL (explicit option/env > persisted session baseurl > default).
   *
   * @param {Record<string, any>} [stateData]
   * @returns {string}
   */
  function getEffectiveBaseUrl(stateData) {
    if (explicitBaseUrl) {
      return explicitBaseUrl;
    }
    if (typeof stateData?.baseurl === 'string' && stateData.baseurl.trim()) {
      return normalizeBaseUrl(stateData.baseurl);
    }
    return DEFAULT_BASE_URL;
  }

  /**
   * Execute HTTP request and parse JSON while guaranteeing secret redaction on any failure.
   *
   * @param {string} url
   * @param {RequestInit} init
   * @param {Array<string | null | undefined>} [secrets]
   * @returns {Promise<Record<string, any>>}
   */
  async function requestJson(url, init, secrets = []) {
    let response;
    try {
      response = await fetchImpl(url, init);
    } catch (err) {
      throw new BridgeError(
        'NETWORK_ERROR',
        redactSecrets(`Network request failed: ${err?.message || String(err)}`, secrets)
      );
    }

    let rawText = '';
    try {
      rawText = await response.text();
    } catch (err) {
      throw new BridgeError(
        'NETWORK_ERROR',
        redactSecrets(`Failed reading response body: ${err?.message || String(err)}`, secrets)
      );
    }

    let parsed = null;
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
    }

    if (parsed && typeof parsed === 'object') {
      // Surface errcode -14 even if returned with a non-200 HTTP status.
      if (parsed.errcode === -14 || parsed.ret === -14) {
        assertIlinkSuccess(parsed, secrets);
      }
    }

    if (!response.ok) {
      throw new BridgeError(
        'HTTP_ERROR',
        redactSecrets(`iLink HTTP ${response.status} error`, secrets),
        { status: response.status }
      );
    }

    if (!parsed || typeof parsed !== 'object') {
      throw new BridgeError('INVALID_RESPONSE', 'iLink endpoint returned invalid JSON.');
    }

    return parsed;
  }

  /**
   * Step 1 of QR login: fetch bot QR code and persist pending qrcode locally (0600).
   * Never requests or accepts a password.
   */
  async function loginStart() {
    const { data: prevState } = await readStateFile(dataDir);
    const baseUrl = explicitBaseUrl || DEFAULT_BASE_URL;
    const url = `${baseUrl}/ilink/bot/get_bot_qrcode?bot_type=3`;

    const payload = await requestJson(url, { method: 'GET' }, [prevState.bot_token]);
    assertIlinkSuccess(payload, [prevState.bot_token]);

    if (typeof payload.qrcode !== 'string' || !payload.qrcode) {
      throw new BridgeError('INVALID_RESPONSE', 'QR code response missing "qrcode" field.');
    }
    const qrContent =
      typeof payload.qrcode_img_content === 'string' && payload.qrcode_img_content
        ? payload.qrcode_img_content
        : payload.qrcode;

    const nextState = {
      ...prevState,
      pending_qrcode: payload.qrcode,
      pending_started_at: new Date().toISOString(),
    };
    await writeStateFile(dataDir, nextState);

    return {
      qrcode: payload.qrcode,
      qrcode_img_content: qrContent,
    };
  }

  /**
   * Step 2 of QR login: poll QR status. On "confirmed", persist bot_token with 0600 permissions
   * and return a redacted status summary (NEVER returns bot_token).
   *
   * @param {{ qrcode?: string }} [pollOpts]
   */
  async function loginPoll(pollOpts = {}) {
    const { data: state } = await readStateFile(dataDir);
    const qrcode =
      (typeof pollOpts.qrcode === 'string' && pollOpts.qrcode.trim()) || state.pending_qrcode;

    if (!qrcode) {
      throw new BridgeError(
        'NO_PENDING_LOGIN',
        'No pending QR code login found. Call loginStart() or run "wechatlink init" first.'
      );
    }

    const baseUrl = explicitBaseUrl || DEFAULT_BASE_URL;
    const url = `${baseUrl}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;

    const payload = await requestJson(
      url,
      {
        method: 'GET',
        headers: {
          'iLink-App-ClientVersion': '1',
        },
      },
      [state.bot_token, payloadSecretHint(state)]
    );

    const secrets = [state.bot_token, payload.bot_token];
    assertIlinkSuccess(payload, secrets);

    const qrStatus = payload.status;
    if (qrStatus === 'expired') {
      const cleaned = { ...state };
      delete cleaned.pending_qrcode;
      delete cleaned.pending_started_at;
      await writeStateFile(dataDir, cleaned);
      return { status: 'expired' };
    }

    if (qrStatus === 'confirmed') {
      if (typeof payload.bot_token !== 'string' || payload.bot_token.length === 0) {
        throw new BridgeError(
          'INVALID_RESPONSE',
          'Login confirmed response missing bot credential.'
        );
      }

      const persisted = {
        bot_token: payload.bot_token,
        ilink_bot_id: payload.ilink_bot_id ?? null,
        ilink_user_id: payload.ilink_user_id ?? null,
        baseurl: payload.baseurl ?? null,
        get_updates_buf: '',
        logged_in_at: new Date().toISOString(),
      };
      await writeStateFile(dataDir, persisted);

      return {
        status: 'confirmed',
        ilink_bot_id: persisted.ilink_bot_id,
        ilink_user_id: persisted.ilink_user_id,
        has_token: true,
      };
    }

    if (qrStatus === 'wait' || qrStatus === 'scaned' || qrStatus === 'scanned') {
      return {
        status: qrStatus,
        has_token: false,
      };
    }

    throw new BridgeError(
      'INVALID_RESPONSE',
      redactSecrets(`Unexpected QR status: ${String(qrStatus)}`, secrets)
    );
  }

  /**
   * Return current redacted login and cursor status. Never includes bot_token.
   */
  async function status() {
    const { data: state } = await readStateFile(dataDir);
    const hasToken = typeof state.bot_token === 'string' && state.bot_token.length > 0;
    return {
      logged_in: hasToken,
      ilink_bot_id: hasToken ? (state.ilink_bot_id ?? null) : null,
      ilink_user_id: hasToken ? (state.ilink_user_id ?? null) : null,
      has_token: hasToken,
      cursor_present: Boolean(state.get_updates_buf),
      allowlist: [...allowlist],
    };
  }

  /**
   * Poll inbound messages via POST /ilink/bot/getupdates, persist new cursor,
   * filter to user messages (message_type === 1) and optional allowlist.
   */
  async function pollMessages() {
    const { data: state } = await readStateFile(dataDir);
    const botToken = state.bot_token;
    if (typeof botToken !== 'string' || botToken.length === 0) {
      throw new BridgeError(
        'NOT_LOGGED_IN',
        'Not logged in. Run "wechatlink init" to scan QR code first.'
      );
    }

    const baseUrl = getEffectiveBaseUrl(state);
    const url = `${baseUrl}/ilink/bot/getupdates`;
    const currentCursor = typeof state.get_updates_buf === 'string' ? state.get_updates_buf : '';

    const payload = await requestJson(
      url,
      {
        method: 'POST',
        headers: buildBotAuthHeaders(botToken),
        body: JSON.stringify({
          get_updates_buf: currentCursor,
          base_info: {
            channel_version: channelVersion,
          },
        }),
      },
      [botToken]
    );

    assertIlinkSuccess(payload, [botToken]);

    if (typeof payload.get_updates_buf === 'string' && payload.get_updates_buf.length > 0) {
      if (payload.get_updates_buf !== state.get_updates_buf) {
        const updatedState = {
          ...state,
          get_updates_buf: payload.get_updates_buf,
        };
        await writeStateFile(dataDir, updatedState);
      }
    }

    return normalizeInboundMessages(payload.msgs, allowlist);
  }

  /**
   * Send a plain-text reply in an active bot conversation.
   * Requires both to_user_id and context_token (reply-only safety boundary) and enforces rate limiting.
   *
   * @param {object} params
   * @param {string} params.to_user_id
   * @param {string} params.context_token
   * @param {string} params.text
   */
  async function sendTextReply(params = {}) {
    const { to_user_id: toUserId, context_token: contextToken, text } = params ?? {};

    if (typeof toUserId !== 'string' || toUserId.trim().length === 0) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'sendTextReply requires a non-empty "to_user_id".'
      );
    }
    if (typeof contextToken !== 'string' || contextToken.trim().length === 0) {
      throw new BridgeError(
        'MISSING_CONTEXT_TOKEN',
        'sendTextReply requires "context_token" from an inbound message (reply-only bot channel).'
      );
    }
    if (typeof text !== 'string' || text.length === 0) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'sendTextReply requires a non-empty string "text".'
      );
    }

    const { data: state } = await readStateFile(dataDir);
    const botToken = state.bot_token;
    if (typeof botToken !== 'string' || botToken.length === 0) {
      throw new BridgeError(
        'NOT_LOGGED_IN',
        'Not logged in. Run "wechatlink init" to scan QR code first.'
      );
    }

    const now = Date.now();
    if (minSendIntervalMs > 0 && lastSendAtMs > 0) {
      const elapsed = now - lastSendAtMs;
      if (elapsed < minSendIntervalMs) {
        const retryAfterMs = minSendIntervalMs - elapsed;
        throw new BridgeError(
          'RATE_LIMITED',
          `Send rate limit exceeded (minimum interval ${minSendIntervalMs}ms; retry in ${retryAfterMs}ms).`,
          { retry_after_ms: retryAfterMs }
        );
      }
    }
    lastSendAtMs = now;

    const baseUrl = getEffectiveBaseUrl(state);
    const url = `${baseUrl}/ilink/bot/sendmessage`;
    const clientId = `wab_${now}_${crypto.randomBytes(4).toString('hex')}`;

    const body = {
      msg: {
        from_user_id: '',
        to_user_id: toUserId.trim(),
        client_id: clientId,
        message_type: 2,
        message_state: 2,
        context_token: contextToken,
        item_list: [
          {
            type: 1,
            text_item: {
              text,
            },
          },
        ],
      },
      base_info: {
        channel_version: channelVersion,
      },
    };

    const payload = await requestJson(
      url,
      {
        method: 'POST',
        headers: buildBotAuthHeaders(botToken),
        body: JSON.stringify(body),
      },
      [botToken]
    );

    assertIlinkSuccess(payload, [botToken]);

    return {
      ok: true,
      client_id: clientId,
    };
  }

  /**
   * Delete local token/state file.
   */
  async function logout() {
    const targetPath = path.join(dataDir, STATE_FILENAME);
    try {
      await fs.unlink(targetPath);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        throw new BridgeError(
          'IO_ERROR',
          `Failed to remove local state file: ${err?.code || 'unknown'}`
        );
      }
    }
    return { ok: true };
  }

  /**
   * Run redacted environment, state, permission, and optional network diagnostics.
   *
   * @param {{ skipNetwork?: boolean }} [doctorOpts]
   */
  async function doctor(doctorOpts = {}) {
    const skipNetwork = Boolean(doctorOpts.skipNetwork);
    const nodeVersion = process.versions.node;
    const major = Number.parseInt(nodeVersion.split('.')[0], 10);
    const nodeOk = Number.isFinite(major) && major >= 20;

    const stateInfo = await readStateFile(dataDir);
    const state = stateInfo.data;
    const hasToken = typeof state.bot_token === 'string' && state.bot_token.length > 0;
    const cursorPresent = Boolean(state.get_updates_buf);
    const baseUrl = getEffectiveBaseUrl(state);
    const hints = [];

    if (!nodeOk) {
      hints.push(
        `Node.js >= 20 is required (found v${nodeVersion}). Please upgrade Node.js.`
      );
    }
    if (stateInfo.corrupt) {
      hints.push('Local state.json is corrupted. Run "wechatlink logout" then "init".');
    }
    if (
      stateInfo.exists &&
      typeof stateInfo.mode === 'number' &&
      process.platform !== 'win32' &&
      (stateInfo.mode & 0o077) !== 0
    ) {
      hints.push('state.json permissions are broader than 0600. Run "chmod 600" on state.json.');
    }
    if (!hasToken) {
      hints.push('Not logged in. Run "wechatlink init" to scan the bot QR code.');
    } else if (!cursorPresent) {
      hints.push(
        'Logged in; no message cursor yet. Send a message to your bot contact in WeChat.'
      );
    }
    if (allowlist.length > 0) {
      hints.push(
        `Allowlist active (${allowlist.length} sender ID(s)); other senders will be filtered out.`
      );
    }

    /** @type {'skipped' | 'reachable' | 'unreachable'} */
    let network = 'skipped';
    if (!skipNetwork) {
      try {
        const probeUrl = `${baseUrl}/ilink/bot/get_bot_qrcode?bot_type=3`;
        const res = await fetchImpl(probeUrl, {
          method: 'GET',
          signal: AbortSignal.timeout(4000),
        });
        if (res && res.status < 500) {
          network = 'reachable';
        } else {
          network = 'unreachable';
          hints.push(`iLink endpoint returned HTTP ${res?.status ?? 'error'} (${baseUrl}).`);
        }
      } catch {
        network = 'unreachable';
        hints.push(
          `Cannot reach iLink endpoint (${baseUrl}). Check network or WECHATLINK_BASE_URL / WECHAT_BRIDGE_BASE_URL.`
        );
      }
    }

    return {
      node_version: nodeVersion,
      node_ok: nodeOk,
      logged_in: hasToken,
      has_token: hasToken,
      cursor_present: cursorPresent,
      allowlist: [...allowlist],
      base_url: baseUrl,
      network,
      hints,
    };
  }

  /**
   * Validate WeCom configuration (WECOM_WEBHOOK_URL or enterprise app credentials)
   * and optionally check endpoint reachability. Never returns secret values.
   *
   * @param {{ skipNetwork?: boolean }} [checkOpts]
   */
  async function wecomCheck(checkOpts = {}) {
    return checkWecomConfig({
      config: options.wecom,
      skipNetwork: Boolean(checkOpts?.skipNetwork),
      fetchImpl,
    });
  }

  const registry = options.providerRegistry ?? createProviderRegistry();
  const assistantQueue = createAssistantQueue({
    dataDir,
    registry,
    getDispatchContext: () => ({
      fetchImpl,
      wecomConfig: options.wecom,
      sendIlinkReply: sendTextReply,
    }),
    getExtraSecrets: async () => {
      const { data: state } = await readStateFile(dataDir);
      const rawWecom = resolveWecomConfigInput(options.wecom);
      return [state?.bot_token, rawWecom.corpSecret, rawWecom.webhookUrl];
    },
  });

  return {
    // Module A — Tencent iLink / ClawBot bot channel
    loginStart,
    loginPoll,
    loginStatus: status,
    status,
    pollMessages,
    sendTextReply,
    logout,
    doctor,

    // Module B — Safe personal-account assistant (forward + draft + approve + copy) & official WeCom
    createInboxItem: assistantQueue.createInboxItem,
    createForwardInbox: assistantQueue.createForwardInbox,
    createWecomInbox: assistantQueue.createWecomInbox,
    createIlinkInbox: assistantQueue.createIlinkInbox,
    listInbox: assistantQueue.listInbox,
    createDraft: assistantQueue.createDraft,
    listDrafts: assistantQueue.listDrafts,
    approveDraft: assistantQueue.approveDraft,
    rejectDraft: assistantQueue.rejectDraft,
    getCopyReady: assistantQueue.getCopyReady,
    sendApprovedDraft: assistantQueue.sendApprovedDraft,
    wecomCheck,
    registerProvider: registry.register,
    listProviders: registry.list,
  };
}

/**
 * Internal helper to extract any existing secret from state object for defensive redaction.
 *
 * @param {Record<string, any>} state
 * @returns {string | null}
 */
function payloadSecretHint(state) {
  return typeof state?.bot_token === 'string' ? state.bot_token : null;
}

// Standalone convenience wrappers (camelCase and snake_case)
const standaloneBridges = new Map();

function getStandaloneBridge(options = {}) {
  if (
    typeof options.fetchImpl === 'function' ||
    options.wecom !== undefined ||
    options.providerRegistry !== undefined
  ) {
    return createBridge(options);
  }
  const key = JSON.stringify({
    baseUrl:
      options.baseUrl ??
      process.env.WECHATLINK_BASE_URL ??
      process.env.WECHAT_BRIDGE_BASE_URL ??
      '',
    dataDir: resolveDataDir(options.dataDir),
    allowlist: parseAllowlist(options.allowlist),
    minSendIntervalMs: options.minSendIntervalMs ?? DEFAULT_MIN_SEND_INTERVAL_MS,
    channelVersion: options.channelVersion ?? DEFAULT_CHANNEL_VERSION,
  });
  let bridge = standaloneBridges.get(key);
  if (!bridge) {
    bridge = createBridge(options);
    standaloneBridges.set(key, bridge);
  }
  return bridge;
}

export async function loginStart(options = {}) {
  return getStandaloneBridge(options).loginStart();
}

export async function loginPoll(options = {}) {
  return getStandaloneBridge(options).loginPoll(options);
}

export async function status(options = {}) {
  return getStandaloneBridge(options).status();
}

export const loginStatus = status;

export async function pollMessages(options = {}) {
  return getStandaloneBridge(options).pollMessages();
}

export async function sendTextReply(replyParams, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).sendTextReply(replyParams);
}

export async function logout(options = {}) {
  return getStandaloneBridge(options).logout();
}

export async function doctor(options = {}) {
  return getStandaloneBridge(options).doctor(options);
}

export async function createInboxItem(input, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).createInboxItem(input);
}

export async function createForwardInbox(input, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).createForwardInbox(input);
}

export async function createWecomInbox(input, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).createWecomInbox(input);
}

export async function createIlinkInbox(input, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).createIlinkInbox(input);
}

export async function listInbox(filter = {}, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).listInbox(filter);
}

export async function createDraft(input, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).createDraft(input);
}

export async function listDrafts(filter = {}, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).listDrafts(filter);
}

export async function approveDraft(id, approveOptions = {}, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).approveDraft(id, approveOptions);
}

export async function rejectDraft(id, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).rejectDraft(id);
}

export async function getCopyReady(id, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).getCopyReady(id);
}

export async function sendApprovedDraft(id, sendOptions = {}, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).sendApprovedDraft(id, sendOptions);
}

export async function wecomCheck(checkOptions = {}, bridgeOptions = {}) {
  return getStandaloneBridge(bridgeOptions).wecomCheck(checkOptions);
}

export const login_start = loginStart;
export const login_poll = loginPoll;
export const login_status = status;
export const poll_messages = pollMessages;
export const send_text_reply = sendTextReply;
