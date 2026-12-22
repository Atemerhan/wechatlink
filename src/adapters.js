/**
 * WeChatLink (wechatlink) — Webhook & Shell-Command Agent Adapters
 *
 * Connects any external HTTP bot, cloud agent webhook, or local script/CLI tool
 * to the Module A iLink / ClawBot bot channel without external dependencies:
 *   1. createWebhookAdapter({ url, headers?, timeoutMs?, fetchImpl? })
 *   2. createCommandAdapter({ command, args?, timeoutMs?, cwd?, env? })
 *   3. runAdapterOnce({ bridge, adapter }) (also aliased as runWebhookOnce / runCommandOnce)
 */

import { spawn } from 'node:child_process';
import { BridgeError, redactSecrets } from './errors.js';

export const DEFAULT_ADAPTER_TIMEOUT_MS = 30000;

/**
 * Sleep helper used when pacing multi-message reply batches against bridge rate limits.
 *
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Deep-clone plain JSON-compatible metadata values.
 *
 * @template T
 * @param {T} value
 * @returns {T}
 */
function cloneAdapterMetadata(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return /** @type {any} */ (value.map((entry) => cloneAdapterMetadata(entry)));
  }
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined && typeof v !== 'function' && typeof v !== 'symbol') {
      out[k] = cloneAdapterMetadata(v);
    }
  }
  return /** @type {any} */ (out);
}

/**
 * Normalize an inbound message from pollMessages() or direct caller input into the
 * standard adapter payload: { id, from_user_id, text, context_token, received_at },
 * plus optional `item_types` and `non_text_items` when non-text items are present.
 *
 * @param {Record<string, any>} message
 */
export function buildAdapterMessagePayload(message) {
  if (!message || typeof message !== 'object') {
    throw new BridgeError('INVALID_ARGUMENT', 'Adapter handleMessage requires a message object.');
  }

  const id = message.id ?? message.message_id ?? null;
  const fromUserId =
    typeof message.from_user_id === 'string'
      ? message.from_user_id
      : String(message.from_user_id ?? '');
  const text = typeof message.text === 'string' ? message.text : null;
  const contextToken =
    typeof message.context_token === 'string' && message.context_token.length > 0
      ? message.context_token
      : null;

  let receivedAt;
  if (typeof message.received_at === 'string' && message.received_at.trim().length > 0) {
    receivedAt = message.received_at.trim();
  } else if (
    typeof message.create_time_ms === 'number' &&
    Number.isFinite(message.create_time_ms)
  ) {
    receivedAt = new Date(message.create_time_ms).toISOString();
  } else {
    receivedAt = new Date().toISOString();
  }

  /** @type {Record<string, any>} */
  const payload = {
    id,
    from_user_id: fromUserId,
    text,
    context_token: contextToken,
    received_at: receivedAt,
  };

  const nonTextItems = Array.isArray(message.non_text_items)
    ? message.non_text_items.filter((it) => it && typeof it === 'object' && !Array.isArray(it))
    : [];
  if (nonTextItems.length > 0) {
    const itemTypes = Array.isArray(message.item_types)
      ? message.item_types.filter((t) => typeof t === 'number' || typeof t === 'string')
      : nonTextItems
          .map((it) => it.type)
          .filter((t) => typeof t === 'number' || typeof t === 'string');
    payload.item_types = itemTypes;
    payload.non_text_items = cloneAdapterMetadata(nonTextItems);
  }

  return payload;
}

/**
 * Collect secret hints from a webhook URL and custom headers for safe error redaction.
 *
 * @param {URL} parsedUrl
 * @param {Record<string, string>} headers
 * @returns {string[]}
 */
function collectWebhookSecretHints(parsedUrl, headers) {
  const hints = [];
  if (parsedUrl.password) {
    hints.push(parsedUrl.password);
  }
  for (const [k, v] of parsedUrl.searchParams.entries()) {
    if (/key|token|secret|auth|sig/i.test(k) && v.length >= 4) {
      hints.push(v);
    }
  }
  for (const [k, v] of Object.entries(headers)) {
    if (/authorization|key|token|secret/i.test(k) && typeof v === 'string' && v.trim().length >= 4) {
      hints.push(v.trim());
    }
  }
  return hints;
}

/**
 * Create an HTTP webhook adapter that forwards inbound bot messages to a user URL
 * and parses `{ text }` or `{ reply }` JSON responses.
 *
 * @param {object} options
 * @param {string} options.url Target HTTP(S) webhook URL
 * @param {Record<string, string>} [options.headers] Optional custom HTTP headers
 * @param {number} [options.timeoutMs] Request timeout in ms (default 30000)
 * @param {typeof globalThis.fetch} [options.fetchImpl] Custom fetch implementation for testing
 */
export function createWebhookAdapter(options = {}) {
  const rawUrl = typeof options?.url === 'string' ? options.url.trim() : '';
  if (!rawUrl) {
    throw new BridgeError(
      'CONFIG_MISSING',
      'createWebhookAdapter requires a non-empty HTTP(S) "url".'
    );
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new BridgeError(
      'CONFIG_INVALID',
      'Invalid webhook URL: must be a valid HTTP or HTTPS URL.'
    );
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new BridgeError(
      'CONFIG_INVALID',
      'Invalid webhook URL: protocol must be http: or https:.'
    );
  }

  const customHeaders = {};
  if (options.headers !== undefined) {
    if (!options.headers || typeof options.headers !== 'object' || Array.isArray(options.headers)) {
      throw new BridgeError('INVALID_ARGUMENT', 'Webhook "headers" must be a plain object.');
    }
    for (const [k, v] of Object.entries(options.headers)) {
      if (v !== undefined && v !== null) {
        customHeaders[k] = String(v);
      }
    }
  }

  const timeoutMs =
    options.timeoutMs !== undefined ? options.timeoutMs : DEFAULT_ADAPTER_TIMEOUT_MS;
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new BridgeError(
      'INVALID_ARGUMENT',
      'Webhook "timeoutMs" must be a positive number.'
    );
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new BridgeError(
      'ENVIRONMENT_ERROR',
      'Global fetch is unavailable. Node.js >= 20 is required.'
    );
  }

  const secrets = collectWebhookSecretHints(parsedUrl, customHeaders);

  /**
   * Forward a single inbound message to the webhook URL and parse its reply.
   *
   * @param {Record<string, any>} message
   * @returns {Promise<{ text: string } | null>}
   */
  async function handleMessage(message) {
    const payload = buildAdapterMessagePayload(message);

    let response;
    try {
      response = await fetchImpl(rawUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...customHeaders,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new BridgeError(
          'ADAPTER_TIMEOUT',
          redactSecrets(`Webhook request timed out after ${timeoutMs}ms.`, secrets)
        );
      }
      throw new BridgeError(
        'NETWORK_ERROR',
        redactSecrets(`Webhook request failed: ${err?.message || String(err)}`, secrets)
      );
    }

    if (!response.ok) {
      throw new BridgeError(
        'HTTP_ERROR',
        redactSecrets(`Webhook returned HTTP ${response.status} error.`, secrets),
        { status: response.status }
      );
    }

    if (response.status === 204) {
      return null;
    }

    let rawText = '';
    try {
      rawText = await response.text();
    } catch (err) {
      throw new BridgeError(
        'NETWORK_ERROR',
        redactSecrets(`Failed reading webhook response: ${err?.message || String(err)}`, secrets)
      );
    }

    if (rawText.trim().length === 0) {
      return null;
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new BridgeError(
        'INVALID_RESPONSE',
        'Webhook returned invalid JSON; expected {"text":"..."} or {"reply":"..."}.'
      );
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new BridgeError(
        'INVALID_RESPONSE',
        'Webhook JSON response must be an object containing "text" or "reply".'
      );
    }

    const candidate =
      typeof parsed.text === 'string'
        ? parsed.text
        : typeof parsed.reply === 'string'
          ? parsed.reply
          : null;

    if (candidate === null || candidate.trim().length === 0) {
      return null;
    }

    return { text: candidate };
  }

  return {
    handleMessage,
  };
}

/**
 * Create a shell-free command adapter that spawns a user executable per inbound message,
 * passes message JSON on stdin plus WECHATLINK_MESSAGE_TEXT / WECHATLINK_FROM_USER_ID env vars,
 * and uses trimmed stdout as the reply text (empty stdout = no reply).
 *
 * Uses `spawn(command, args, { shell: false })` by default to prevent shell injection.
 *
 * @param {object} options
 * @param {string} options.command Executable path or binary name
 * @param {string[]} [options.args] Argument list passed directly without a shell
 * @param {number} [options.timeoutMs] Execution timeout in ms (default 30000)
 * @param {string} [options.cwd] Optional working directory for the child process
 * @param {Record<string, string | undefined>} [options.env] Optional environment variable overrides
 */
export function createCommandAdapter(options = {}) {
  const command = typeof options?.command === 'string' ? options.command.trim() : '';
  if (!command) {
    throw new BridgeError(
      'INVALID_ARGUMENT',
      'createCommandAdapter requires a non-empty "command" string.'
    );
  }

  if (options.args !== undefined && !Array.isArray(options.args)) {
    throw new BridgeError('INVALID_ARGUMENT', 'Command "args" must be an array of strings.');
  }
  const args = Array.isArray(options.args) ? options.args.map((a) => String(a)) : [];

  const timeoutMs =
    options.timeoutMs !== undefined ? options.timeoutMs : DEFAULT_ADAPTER_TIMEOUT_MS;
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new BridgeError(
      'INVALID_ARGUMENT',
      'Command "timeoutMs" must be a positive number.'
    );
  }

  /**
   * Run the configured command for one inbound message.
   *
   * @param {Record<string, any>} message
   * @returns {Promise<{ text: string } | null>}
   */
  function handleMessage(message) {
    const payload = buildAdapterMessagePayload(message);

    const itemTypesList = Array.isArray(message.item_types)
      ? message.item_types
      : Array.isArray(payload.item_types)
        ? payload.item_types
        : [];
    const childEnv = {
      ...process.env,
      ...(options.env || {}),
      WECHATLINK_MESSAGE_TEXT: payload.text ?? '',
      WECHATLINK_FROM_USER_ID: payload.from_user_id ?? '',
      WECHATLINK_MESSAGE_ID: payload.id !== null && payload.id !== undefined ? String(payload.id) : '',
      WECHATLINK_ITEM_TYPES: itemTypesList.join(','),
    };

    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(command, args, {
          shell: false,
          cwd: options.cwd,
          env: childEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (err) {
        reject(
          new BridgeError(
            'COMMAND_ERROR',
            redactSecrets(`Failed to spawn command "${command}": ${err?.message || String(err)}`)
          )
        );
        return;
      }

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore kill errors if process already exited.
        }
        reject(
          new BridgeError('ADAPTER_TIMEOUT', `Command "${command}" timed out after ${timeoutMs}ms.`)
        );
      }, timeoutMs);

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });

      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });

      // Ignore EPIPE if the child exits immediately without reading stdin.
      child.stdin.on('error', () => {});
      child.stdin.end(`${JSON.stringify(payload)}\n`, 'utf8');

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(
          new BridgeError(
            'COMMAND_ERROR',
            redactSecrets(`Failed to execute command "${command}": ${err?.message || String(err)}`)
          )
        );
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        if (code !== 0) {
          const errDetail = stderr.trim();
          reject(
            new BridgeError(
              'COMMAND_ERROR',
              redactSecrets(
                `Command "${command}" exited with code ${code}${errDetail ? `: ${errDetail}` : ''}`
              ),
              { exitCode: code }
            )
          );
          return;
        }

        const trimmed = stdout.trim();
        if (trimmed.length === 0) {
          resolve(null);
          return;
        }
        resolve({ text: trimmed });
      });
    });
  }

  return {
    handleMessage,
  };
}

/**
 * Poll new inbound bot messages once, run each message through `adapter.handleMessage`,
 * and send non-empty replies back via `bridge.sendTextReply` while respecting the bridge's
 * sender allowlist and outbound rate limit.
 *
 * @param {object} params
 * @param {import('./index.js').BridgeInstance} params.bridge
 * @param {{ handleMessage: (message: Record<string, any>) => Promise<{ text: string } | null> }} params.adapter
 * @returns {Promise<{
 *   polled: number,
 *   replied: number,
 *   skipped: number,
 *   replies: Array<{ message_id: string | number | null, to_user_id: string, client_id: string }>
 * }>}
 */
export async function runAdapterOnce(params = {}) {
  const { bridge, adapter, ownerGate = false } = params ?? {};
  if (!bridge || typeof bridge.pollMessages !== 'function' || typeof bridge.sendTextReply !== 'function') {
    throw new BridgeError('INVALID_ARGUMENT', 'runAdapterOnce requires a valid "bridge" instance.');
  }
  if (!adapter || typeof adapter.handleMessage !== 'function') {
    throw new BridgeError('INVALID_ARGUMENT', 'runAdapterOnce requires an "adapter" with handleMessage().');
  }

  const messages = await bridge.pollMessages();
  let replied = 0;
  let skipped = 0;
  const replies = [];
  const reports = [];

  for (const msg of messages) {
    if (!msg.context_token || !msg.from_user_id) {
      skipped += 1;
      continue;
    }

    if (ownerGate && typeof bridge.handleInbound === 'function') {
      const decision = await bridge.handleInbound({
        contactId: msg.from_user_id,
        text: msg.text,
        provider: 'ilink',
        contextToken: msg.context_token,
        messageId: msg.message_id,
      });

      if (decision.action !== 'reply-allowed') {
        if (decision.action === 'report' && decision.report) {
          reports.push(decision.report);
        }
        skipped += 1;
        continue;
      }
    }

    const adapterResult = await adapter.handleMessage(msg);
    let replyText =
      typeof adapterResult?.text === 'string' && adapterResult.text.trim().length > 0
        ? adapterResult.text
        : null;

    if (!replyText) {
      skipped += 1;
      continue;
    }

    if (ownerGate && typeof bridge.recordReply === 'function') {
      const rec = await bridge.recordReply({
        contactId: msg.from_user_id,
        text: replyText,
      });
      if (!rec.allowed) {
        if (rec.report) {
          reports.push(rec.report);
        }
        skipped += 1;
        continue;
      }
      replyText = rec.text;
    }

    let sendRes;
    try {
      sendRes = await bridge.sendTextReply({
        to_user_id: msg.from_user_id,
        context_token: msg.context_token,
        text: replyText,
      });
    } catch (err) {
      if (err?.code === 'RATE_LIMITED' && typeof err?.details?.retry_after_ms === 'number') {
        await sleep(Math.max(1, Math.ceil(err.details.retry_after_ms)) + 10);
        sendRes = await bridge.sendTextReply({
          to_user_id: msg.from_user_id,
          context_token: msg.context_token,
          text: replyText,
        });
      } else {
        throw err;
      }
    }

    replied += 1;
    replies.push({
      message_id: msg.message_id ?? null,
      to_user_id: msg.from_user_id,
      client_id: sendRes.client_id,
    });
  }

  return {
    polled: messages.length,
    replied,
    skipped,
    replies,
    ...(ownerGate ? { reports } : {}),
  };
}

export const runWebhookOnce = runAdapterOnce;
export const runCommandOnce = runAdapterOnce;
