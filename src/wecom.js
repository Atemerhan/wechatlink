/**
 * WeChatLink (wechatlink) — Official Enterprise WeChat (WeCom / 企业微信) module
 *
 * Supports official WeCom outbound APIs only (never personal WeChat protocol automation):
 *   1. Group-bot webhook (`WECOM_WEBHOOK_URL`):
 *      POST { msgtype: "text", text: { content } }
 *   2. Enterprise application message (`WECOM_CORP_ID`, `WECOM_CORP_SECRET`,
 *      `WECOM_AGENT_ID`, `WECOM_TO_USER`):
 *      GET /cgi-bin/gettoken -> POST /cgi-bin/message/send
 *
 * Outbound sending in WeChatLink MUST go through the approval queue
 * (`sendApprovedDraft`). All secrets (`WECOM_CORP_SECRET`, webhook `key`,
 * `access_token`) are redacted from outputs and errors.
 */

import { BridgeError, redactSecrets } from './errors.js';

export const DEFAULT_WECOM_API_BASE_URL = 'https://qyapi.weixin.qq.com';

/**
 * @typedef {object} WecomConfigInput
 * @property {string} [webhookUrl] Group robot webhook URL (or WECOM_WEBHOOK_URL)
 * @property {string} [corpId] Enterprise Corp ID (or WECOM_CORP_ID)
 * @property {string} [corpSecret] Application secret (or WECOM_CORP_SECRET)
 * @property {string | number} [agentId] Numeric application Agent ID (or WECOM_AGENT_ID)
 * @property {string} [toUser] Target WeCom user IDs separated by '|' (or WECOM_TO_USER)
 * @property {string} [apiBaseUrl] Override WeCom API base URL for testing (or WECOM_API_BASE_URL)
 */

/**
 * @typedef {object} ValidatedWecomConfig
 * @property {'webhook' | 'app' | 'webhook+app'} mode
 * @property {boolean} webhookConfigured
 * @property {boolean} appConfigured
 * @property {string | null} webhookUrl
 * @property {string | null} webhookOrigin
 * @property {string | null} corpId
 * @property {string | null} corpSecret
 * @property {number | null} agentId
 * @property {string | null} toUser
 * @property {string} apiBaseUrl
 * @property {string[]} secrets
 */

/**
 * Resolve raw WeCom configuration from explicit options merged over environment variables.
 *
 * @param {WecomConfigInput} [options]
 */
export function resolveWecomConfigInput(options = {}) {
  const strOrEmpty = (val) => (typeof val === 'string' ? val.trim() : '');
  const agentRaw =
    options.agentId !== undefined && options.agentId !== null && String(options.agentId).trim() !== ''
      ? String(options.agentId).trim()
      : strOrEmpty(process.env.WECOM_AGENT_ID);

  return {
    webhookUrl: strOrEmpty(options.webhookUrl ?? process.env.WECOM_WEBHOOK_URL),
    corpId: strOrEmpty(options.corpId ?? process.env.WECOM_CORP_ID),
    corpSecret: strOrEmpty(options.corpSecret ?? process.env.WECOM_CORP_SECRET),
    agentIdRaw: agentRaw,
    toUser: strOrEmpty(options.toUser ?? process.env.WECOM_TO_USER),
    apiBaseUrl:
      strOrEmpty(options.apiBaseUrl ?? process.env.WECOM_API_BASE_URL) ||
      DEFAULT_WECOM_API_BASE_URL,
  };
}

/**
 * Validate WeCom configuration and throw structured BridgeError (CONFIG_MISSING / CONFIG_INVALID)
 * without ever echoing secret values.
 *
 * @param {WecomConfigInput} [options]
 * @returns {ValidatedWecomConfig}
 */
export function validateWecomConfig(options = {}) {
  const raw = resolveWecomConfigInput(options);
  const secrets = [];
  if (raw.corpSecret) {
    secrets.push(raw.corpSecret);
  }
  if (raw.webhookUrl) {
    secrets.push(raw.webhookUrl);
  }

  const hasWebhook = raw.webhookUrl.length > 0;
  const anyAppField =
    raw.corpId.length > 0 ||
    raw.corpSecret.length > 0 ||
    raw.agentIdRaw.length > 0 ||
    raw.toUser.length > 0;

  if (!hasWebhook && !anyAppField) {
    throw new BridgeError(
      'CONFIG_MISSING',
      'WeCom configuration is missing. Provide WECOM_WEBHOOK_URL (group-bot webhook) or WECOM_CORP_ID, WECOM_CORP_SECRET, WECOM_AGENT_ID, and WECOM_TO_USER (enterprise app message).',
      {
        missing: ['WECOM_WEBHOOK_URL'],
      }
    );
  }

  let webhookOrigin = null;
  if (hasWebhook) {
    let parsedWebhook;
    try {
      parsedWebhook = new URL(raw.webhookUrl);
    } catch {
      throw new BridgeError(
        'CONFIG_INVALID',
        'Invalid WECOM_WEBHOOK_URL: must be a valid HTTP or HTTPS URL.',
        { field: 'WECOM_WEBHOOK_URL' }
      );
    }
    if (parsedWebhook.protocol !== 'https:' && parsedWebhook.protocol !== 'http:') {
      throw new BridgeError(
        'CONFIG_INVALID',
        'Invalid WECOM_WEBHOOK_URL: protocol must be https: (or http: for local mock testing).',
        { field: 'WECOM_WEBHOOK_URL' }
      );
    }
    const keyParam = parsedWebhook.searchParams.get('key');
    if (keyParam) {
      secrets.push(keyParam);
    }
    webhookOrigin = parsedWebhook.origin;
  }

  let agentIdNum = null;
  if (anyAppField) {
    const missingApp = [];
    if (!raw.corpId) missingApp.push('WECOM_CORP_ID');
    if (!raw.corpSecret) missingApp.push('WECOM_CORP_SECRET');
    if (!raw.agentIdRaw) missingApp.push('WECOM_AGENT_ID');
    if (!raw.toUser) missingApp.push('WECOM_TO_USER');

    if (missingApp.length > 0) {
      throw new BridgeError(
        'CONFIG_MISSING',
        `Incomplete WeCom enterprise app configuration: missing ${missingApp.join(', ')}.`,
        { missing: missingApp }
      );
    }

    if (!/^\d+$/.test(raw.agentIdRaw)) {
      throw new BridgeError(
        'CONFIG_INVALID',
        'Invalid WECOM_AGENT_ID: must be a positive integer.',
        { field: 'WECOM_AGENT_ID' }
      );
    }
    agentIdNum = Number.parseInt(raw.agentIdRaw, 10);
    if (!Number.isSafeInteger(agentIdNum) || agentIdNum <= 0) {
      throw new BridgeError(
        'CONFIG_INVALID',
        'Invalid WECOM_AGENT_ID: must be a positive integer.',
        { field: 'WECOM_AGENT_ID' }
      );
    }
  }

  let parsedApiBase;
  try {
    parsedApiBase = new URL(raw.apiBaseUrl);
  } catch {
    throw new BridgeError(
      'CONFIG_INVALID',
      'Invalid WECOM_API_BASE_URL: must be a valid HTTP or HTTPS URL.',
      { field: 'WECOM_API_BASE_URL' }
    );
  }
  if (parsedApiBase.protocol !== 'https:' && parsedApiBase.protocol !== 'http:') {
    throw new BridgeError(
      'CONFIG_INVALID',
      'Invalid WECOM_API_BASE_URL: protocol must be https: or http:.',
      { field: 'WECOM_API_BASE_URL' }
    );
  }

  const normalizedApiBase = raw.apiBaseUrl.replace(/\/+$/, '');
  const mode =
    hasWebhook && anyAppField
      ? 'webhook+app'
      : hasWebhook
        ? 'webhook'
        : 'app';

  return {
    mode,
    webhookConfigured: hasWebhook,
    appConfigured: anyAppField,
    webhookUrl: hasWebhook ? raw.webhookUrl : null,
    webhookOrigin,
    corpId: anyAppField ? raw.corpId : null,
    corpSecret: anyAppField ? raw.corpSecret : null,
    agentId: agentIdNum,
    toUser: anyAppField ? raw.toUser : null,
    apiBaseUrl: normalizedApiBase,
    secrets,
  };
}

/**
 * Build the official WeCom group-bot webhook HTTP request specification.
 *
 * @param {string} webhookUrl
 * @param {string} text
 */
export function buildWecomWebhookRequest(webhookUrl, text) {
  return {
    url: webhookUrl,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        msgtype: 'text',
        text: {
          content: text,
        },
      }),
    },
  };
}

/**
 * Build the official WeCom gettoken HTTP request specification.
 *
 * @param {{ apiBaseUrl: string, corpId: string, corpSecret: string }} params
 */
export function buildWecomGetTokenRequest({ apiBaseUrl, corpId, corpSecret }) {
  const base = apiBaseUrl.replace(/\/+$/, '');
  const url = `${base}/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(corpSecret)}`;
  return {
    url,
    init: {
      method: 'GET',
    },
  };
}

/**
 * Build the official WeCom app message/send HTTP request specification.
 *
 * @param {{ apiBaseUrl: string, accessToken: string, toUser: string, agentId: number, text: string }} params
 */
export function buildWecomAppSendRequest({ apiBaseUrl, accessToken, toUser, agentId, text }) {
  const base = apiBaseUrl.replace(/\/+$/, '');
  const url = `${base}/cgi-bin/message/send?access_token=${encodeURIComponent(accessToken)}`;
  return {
    url,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        touser: toUser,
        msgtype: 'text',
        agentid: agentId,
        text: {
          content: text,
        },
        safe: 0,
      }),
    },
  };
}

/**
 * Execute a WeCom JSON HTTP call with complete secret redaction.
 *
 * @param {typeof globalThis.fetch} fetchImpl
 * @param {string} url
 * @param {RequestInit} init
 * @param {string[]} secrets
 * @returns {Promise<Record<string, any>>}
 */
async function requestWecomJson(fetchImpl, url, init, secrets) {
  let response;
  try {
    response = await fetchImpl(url, init);
  } catch (err) {
    throw new BridgeError(
      'NETWORK_ERROR',
      redactSecrets(`WeCom network request failed: ${err?.message || String(err)}`, secrets)
    );
  }

  let rawText = '';
  try {
    rawText = await response.text();
  } catch (err) {
    throw new BridgeError(
      'NETWORK_ERROR',
      redactSecrets(`Failed reading WeCom response body: ${err?.message || String(err)}`, secrets)
    );
  }

  if (!response.ok) {
    throw new BridgeError(
      'HTTP_ERROR',
      redactSecrets(`WeCom HTTP ${response.status} error`, secrets),
      { status: response.status }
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

  if (!parsed || typeof parsed !== 'object') {
    throw new BridgeError('INVALID_RESPONSE', 'WeCom endpoint returned invalid JSON.');
  }

  if (parsed.errcode !== undefined && parsed.errcode !== 0) {
    const detail = parsed.errmsg || `errcode=${parsed.errcode}`;
    throw new BridgeError(
      'API_ERROR',
      redactSecrets(`WeCom API error: ${detail}`, secrets),
      { errcode: parsed.errcode }
    );
  }

  return parsed;
}

/**
 * Validate WeCom config and optionally probe official WeCom endpoint reachability.
 * Never logs or returns secret values.
 *
 * @param {object} [params]
 * @param {WecomConfigInput} [params.config]
 * @param {boolean} [params.skipNetwork]
 * @param {typeof globalThis.fetch} [params.fetchImpl]
 */
export async function checkWecomConfig(params = {}) {
  const validated = validateWecomConfig(params.config);
  const skipNetwork = Boolean(params.skipNetwork);
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;

  /** @type {'skipped' | 'reachable' | 'unreachable'} */
  let network = 'skipped';
  if (!skipNetwork) {
    if (typeof fetchImpl !== 'function') {
      throw new BridgeError('ENVIRONMENT_ERROR', 'Global fetch is unavailable. Node.js >= 20 is required.');
    }
    try {
      if (validated.appConfigured && validated.corpId && validated.corpSecret) {
        const tokenReq = buildWecomGetTokenRequest({
          apiBaseUrl: validated.apiBaseUrl,
          corpId: validated.corpId,
          corpSecret: validated.corpSecret,
        });
        const res = await fetchImpl(tokenReq.url, {
          ...tokenReq.init,
          signal: AbortSignal.timeout(4000),
        });
        network = res && res.status < 500 ? 'reachable' : 'unreachable';
      } else if (validated.webhookOrigin) {
        const res = await fetchImpl(validated.webhookOrigin, {
          method: 'HEAD',
          signal: AbortSignal.timeout(4000),
        });
        network = res && res.status < 500 ? 'reachable' : 'unreachable';
      }
    } catch {
      network = 'unreachable';
    }
  }

  return {
    ok: true,
    mode: validated.mode,
    webhook_configured: validated.webhookConfigured,
    has_webhook_url: validated.webhookConfigured,
    webhook_origin: validated.webhookOrigin,
    app_configured: validated.appConfigured,
    corp_id: validated.corpId,
    has_corp_secret: Boolean(validated.corpSecret),
    agent_id: validated.agentId,
    to_user: validated.toUser,
    api_base_url: validated.apiBaseUrl,
    network,
  };
}

/**
 * Deliver plain-text content through official WeCom APIs (webhook or enterprise app).
 * Internal helper called ONLY by the approval-gated WeCom provider.
 *
 * @param {object} params
 * @param {string} params.text
 * @param {WecomConfigInput} [params.config]
 * @param {'webhook' | 'app'} [params.preferMode]
 * @param {typeof globalThis.fetch} [params.fetchImpl]
 */
export async function sendWecomText(params) {
  const { text, config, preferMode } = params ?? {};
  if (typeof text !== 'string' || text.length === 0) {
    throw new BridgeError('INVALID_ARGUMENT', 'WeCom send requires non-empty string "text".');
  }

  const fetchImpl = params?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new BridgeError('ENVIRONMENT_ERROR', 'Global fetch is unavailable. Node.js >= 20 is required.');
  }

  const validated = validateWecomConfig(config);
  const secrets = [...validated.secrets];

  const useApp =
    preferMode === 'app'
      ? validated.appConfigured
      : !validated.webhookConfigured && validated.appConfigured;

  if (useApp) {
    const tokenReq = buildWecomGetTokenRequest({
      apiBaseUrl: validated.apiBaseUrl,
      corpId: /** @type {string} */ (validated.corpId),
      corpSecret: /** @type {string} */ (validated.corpSecret),
    });
    const tokenPayload = await requestWecomJson(fetchImpl, tokenReq.url, tokenReq.init, secrets);
    const accessToken = tokenPayload.access_token;
    if (typeof accessToken !== 'string' || accessToken.length === 0) {
      throw new BridgeError('INVALID_RESPONSE', 'WeCom gettoken response missing access_token.');
    }
    secrets.push(accessToken);

    const sendReq = buildWecomAppSendRequest({
      apiBaseUrl: validated.apiBaseUrl,
      accessToken,
      toUser: /** @type {string} */ (validated.toUser),
      agentId: /** @type {number} */ (validated.agentId),
      text,
    });
    const sendPayload = await requestWecomJson(fetchImpl, sendReq.url, sendReq.init, secrets);

    return {
      ok: true,
      mode: /** @type {'app'} */ ('app'),
      msgid: typeof sendPayload.msgid === 'string' ? sendPayload.msgid : null,
    };
  }

  if (!validated.webhookUrl) {
    throw new BridgeError(
      'CONFIG_MISSING',
      'WeCom webhook URL is not configured.'
    );
  }

  const webhookReq = buildWecomWebhookRequest(validated.webhookUrl, text);
  await requestWecomJson(fetchImpl, webhookReq.url, webhookReq.init, secrets);

  return {
    ok: true,
    mode: /** @type {'webhook'} */ ('webhook'),
  };
}
