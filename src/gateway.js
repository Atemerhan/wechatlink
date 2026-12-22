/**
 * WeChatLink (wechatlink) — Local/Self-Hosted HTTP Gateway
 *
 * Exposes Module A (Tencent iLink / ClawBot bot channel) and Module B
 * (safe forward-draft-approve personal-account assistant) over a localhost-default,
 * Bearer-authenticated JSON HTTP API with zero external dependencies.
 *
 * Security defaults:
 *   - Binds to 127.0.0.1:8787 by default.
 *   - Requires an explicit Bearer API key (WECHATLINK_API_KEY or options.apiKey) unless
 *     allowNoAuthLocalhost is explicitly enabled on a loopback address for local dev.
 *   - Constant-time HMAC-SHA256 Bearer comparison.
 *   - All responses and errors are scrubbed with redactSecrets().
 */

import crypto from 'node:crypto';
import http from 'node:http';
import { BridgeError, redactSecrets } from './errors.js';
import { createBridge } from './index.js';

export const DEFAULT_GATEWAY_HOST = '127.0.0.1';
export const DEFAULT_GATEWAY_PORT = 8787;
export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

/**
 * Check whether a bind host string refers strictly to a loopback interface.
 *
 * @param {string} host
 * @returns {boolean}
 */
export function isLoopbackHost(host) {
  if (typeof host !== 'string') {
    return false;
  }
  const normalized = host.trim().toLowerCase();
  return LOOPBACK_HOSTS.has(normalized) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized);
}

/**
 * Resolve gateway API key from explicit option, WECHATLINK_API_KEY, or WECHAT_BRIDGE_API_KEY.
 *
 * @param {string} [explicitKey]
 * @returns {string}
 */
export function resolveGatewayApiKey(explicitKey) {
  if (typeof explicitKey === 'string' && explicitKey.trim().length > 0) {
    return explicitKey.trim();
  }
  if (
    typeof process.env.WECHATLINK_API_KEY === 'string' &&
    process.env.WECHATLINK_API_KEY.trim().length > 0
  ) {
    return process.env.WECHATLINK_API_KEY.trim();
  }
  if (
    typeof process.env.WECHAT_BRIDGE_API_KEY === 'string' &&
    process.env.WECHAT_BRIDGE_API_KEY.trim().length > 0
  ) {
    return process.env.WECHAT_BRIDGE_API_KEY.trim();
  }
  return '';
}

/**
 * Map a BridgeError code to an appropriate HTTP status code.
 *
 * @param {string | undefined} code
 * @returns {number}
 */
function mapErrorCodeToHttpStatus(code) {
  switch (code) {
    case 'UNAUTHORIZED':
      return 401;
    case 'APPROVAL_REQUIRED':
    case 'PAIRING_INVALID':
      return 403;
    case 'NOT_FOUND':
    case 'ROUTE_NOT_FOUND':
      return 404;
    case 'INVALID_JSON':
    case 'INVALID_ARGUMENT':
    case 'MISSING_CONTEXT_TOKEN':
    case 'UNKNOWN_PROVIDER':
    case 'CONFIG_MISSING':
    case 'CONFIG_INVALID':
      return 400;
    case 'INVALID_STATE':
    case 'NOT_LOGGED_IN':
    case 'SESSION_EXPIRED':
    case 'NO_PENDING_LOGIN':
    case 'PAIRING_EXPIRED':
      return 409;
    case 'PAYLOAD_TOO_LARGE':
      return 413;
    case 'RATE_LIMITED':
      return 429;
    case 'NETWORK_ERROR':
    case 'HTTP_ERROR':
    case 'API_ERROR':
    case 'INVALID_RESPONSE':
      return 502;
    default:
      return 500;
  }
}

/**
 * Read and parse an incoming JSON request body with a strict byte limit.
 * Empty bodies resolve to `{}`.
 *
 * @param {http.IncomingMessage} req
 * @param {number} maxBodyBytes
 * @returns {Promise<Record<string, any>>}
 */
function readJsonBody(req, maxBodyBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBodyBytes) {
        settled = true;
        req.resume();
        reject(
          new BridgeError(
            'PAYLOAD_TOO_LARGE',
            `Request body exceeds maximum size of ${maxBodyBytes} bytes.`
          )
        );
        return;
      }
      chunks.push(chunk);
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(new BridgeError('IO_ERROR', `Failed reading request stream: ${err?.message || err}`));
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new BridgeError('INVALID_JSON', 'Request body must be a JSON object.'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new BridgeError('INVALID_JSON', 'Request body contains invalid JSON.'));
      }
    });
  });
}

/**
 * Create an HTTP request listener bound to a bridge instance and auth configuration.
 *
 * @param {object} [options]
 * @param {ReturnType<typeof createBridge>} [options.bridge]
 * @param {string} [options.apiKey]
 * @param {boolean} [options.allowNoAuthLocalhost]
 * @param {string} [options.host]
 * @param {number} [options.maxBodyBytes]
 * @param {(warning: string) => void} [options.onWarn]
 */
export function createGatewayHandler(options = {}) {
  const host =
    typeof options.host === 'string' && options.host.trim()
      ? options.host.trim()
      : DEFAULT_GATEWAY_HOST;
  const apiKey = resolveGatewayApiKey(options.apiKey);
  const allowNoAuthLocalhost = Boolean(options.allowNoAuthLocalhost);
  const maxBodyBytes =
    typeof options.maxBodyBytes === 'number' && options.maxBodyBytes > 0
      ? options.maxBodyBytes
      : DEFAULT_MAX_BODY_BYTES;
  const onWarn =
    typeof options.onWarn === 'function'
      ? options.onWarn
      : (msg) => process.stderr.write(`${msg}\n`);

  if (!apiKey) {
    if (!allowNoAuthLocalhost) {
      throw new BridgeError(
        'AUTH_CONFIG_REQUIRED',
        'WeChatLink HTTP gateway requires a Bearer API key (set WECHATLINK_API_KEY or pass --api-key). For local-only development without auth, explicitly pass --allow-no-auth-localhost.'
      );
    }
    if (!isLoopbackHost(host)) {
      throw new BridgeError(
        'AUTH_CONFIG_REQUIRED',
        '--allow-no-auth-localhost is only permitted on localhost (127.0.0.1, ::1, or localhost). Provide WECHATLINK_API_KEY or --api-key to bind to non-loopback interfaces.'
      );
    }
    onWarn(
      'WARNING: WeChatLink HTTP gateway running WITHOUT authentication on localhost (--allow-no-auth-localhost). Do NOT expose this port externally!'
    );
  } else if (!isLoopbackHost(host)) {
    onWarn(
      'WARNING: WeChatLink HTTP gateway bound to non-localhost interface without built-in TLS. Do NOT expose publicly without HTTPS + a reverse proxy!'
    );
  }

  const bridge = options.bridge ?? createBridge();
  const extraSecrets = apiKey.length >= 4 ? [apiKey] : [];
  const hmacKey = crypto.randomBytes(32);
  const expectedKeyDigest = apiKey
    ? crypto.createHmac('sha256', hmacKey).update(apiKey, 'utf8').digest()
    : null;

  /**
   * Constant-time Bearer token check.
   *
   * @param {string | string[] | undefined} authHeader
   * @returns {boolean}
   */
  function isAuthorized(authHeader) {
    if (!expectedKeyDigest) {
      return true;
    }
    if (typeof authHeader !== 'string') {
      return false;
    }
    const match = authHeader.match(/^Bearer\s+(\S+)$/i);
    if (!match || !match[1]) {
      return false;
    }
    const candidateDigest = crypto
      .createHmac('sha256', hmacKey)
      .update(match[1], 'utf8')
      .digest();
    return crypto.timingSafeEqual(expectedKeyDigest, candidateDigest);
  }

  /**
   * Send a redacted JSON HTTP response.
   *
   * @param {http.ServerResponse} res
   * @param {number} statusCode
   * @param {unknown} payload
   * @param {Record<string, string>} [extraHeaders]
   */
  function sendJson(res, statusCode, payload, extraHeaders = {}) {
    const rawJson = JSON.stringify(payload);
    const safeJson = redactSecrets(rawJson, extraSecrets);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(safeJson, 'utf8'),
      ...extraHeaders,
    });
    res.end(safeJson);
  }

  /**
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   */
  return async function handleGatewayRequest(req, res) {
    const method = (req.method || 'GET').toUpperCase();
    let reqUrl;
    try {
      reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      sendJson(res, 400, {
        ok: false,
        error: 'INVALID_ARGUMENT',
        code: 'INVALID_ARGUMENT',
        message: 'Malformed request URL.',
      });
      return;
    }

    const pathname =
      reqUrl.pathname.length > 1 ? reqUrl.pathname.replace(/\/+$/, '') : reqUrl.pathname;

    // Public unauthenticated health probe (returns { ok: true, name: "wechatlink" } only)
    if (method === 'GET' && pathname === '/health') {
      const healthBody = JSON.stringify({ ok: true, name: 'wechatlink' });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(healthBody, 'utf8'),
      });
      res.end(healthBody);
      return;
    }

    // Enforce Bearer API key on all other endpoints
    if (!isAuthorized(req.headers.authorization)) {
      req.resume();
      sendJson(
        res,
        401,
        {
          ok: false,
          error: 'UNAUTHORIZED',
          code: 'UNAUTHORIZED',
          message: 'Unauthorized: valid Authorization: Bearer <key> header is required.',
        },
        { 'WWW-Authenticate': 'Bearer realm="wechatlink"' }
      );
      return;
    }

    try {
      // GET /status
      if (method === 'GET' && pathname === '/status') {
        const result = await bridge.status();
        sendJson(res, 200, result);
        return;
      }

      // POST /poll
      if (method === 'POST' && pathname === '/poll') {
        await readJsonBody(req, maxBodyBytes);
        const result = await bridge.pollMessages();
        sendJson(res, 200, result);
        return;
      }

      // POST /send-reply
      if (method === 'POST' && pathname === '/send-reply') {
        const body = await readJsonBody(req, maxBodyBytes);
        const result = await bridge.sendTextReply({
          to_user_id: body.to_user_id,
          context_token: body.context_token,
          text: body.text,
        });
        sendJson(res, 200, result);
        return;
      }

      // GET /inbox
      if (method === 'GET' && pathname === '/inbox') {
        const provider = reqUrl.searchParams.get('provider') || undefined;
        const status = reqUrl.searchParams.get('status') || undefined;
        const result = await bridge.listInbox({ provider, status });
        sendJson(res, 200, result);
        return;
      }

      // POST /inbox
      if (method === 'POST' && pathname === '/inbox') {
        const body = await readJsonBody(req, maxBodyBytes);
        const provider =
          typeof body.provider === 'string' && body.provider.trim()
            ? body.provider.trim()
            : 'forward';
        const result =
          provider === 'forward'
            ? await bridge.createForwardInbox({
                text: body.text,
                from: body.from,
                group: body.group,
              })
            : await bridge.createInboxItem({
                provider,
                text: body.text,
                from: body.from,
                group: body.group,
                context_token: body.context_token,
                message_id: body.message_id,
                wecom_mode: body.wecom_mode,
                source: body.source,
              });
        sendJson(res, 200, result);
        return;
      }

      // GET /drafts
      if (method === 'GET' && pathname === '/drafts') {
        const inboxId =
          reqUrl.searchParams.get('inbox_id') || reqUrl.searchParams.get('inbox') || undefined;
        const status = reqUrl.searchParams.get('status') || undefined;
        const result = await bridge.listDrafts({ inbox_id: inboxId, status });
        sendJson(res, 200, result);
        return;
      }

      // POST /drafts
      if (method === 'POST' && pathname === '/drafts') {
        const body = await readJsonBody(req, maxBodyBytes);
        const result = await bridge.createDraft({
          inbox_id: body.inbox_id,
          text: body.text,
        });
        sendJson(res, 200, result);
        return;
      }

      // /drafts/:id/approve | /drafts/:id/reject | /drafts/:id/copy-ready
      const draftActionMatch = pathname.match(/^\/drafts\/([^/]+)\/(approve|reject|copy-ready)$/);
      if (draftActionMatch) {
        let draftId;
        try {
          draftId = decodeURIComponent(draftActionMatch[1]);
        } catch {
          throw new BridgeError('INVALID_ARGUMENT', 'Malformed draft ID in URL path.');
        }
        const action = draftActionMatch[2];

        if (action === 'approve' && method === 'POST') {
          const body = await readJsonBody(req, maxBodyBytes);
          const result = await bridge.approveDraft(draftId, {
            approved_by: body.approved_by,
          });
          sendJson(res, 200, result);
          return;
        }

        if (action === 'reject' && method === 'POST') {
          await readJsonBody(req, maxBodyBytes);
          const result = await bridge.rejectDraft(draftId);
          sendJson(res, 200, result);
          return;
        }

        if (action === 'copy-ready' && method === 'GET') {
          const result = await bridge.getCopyReady(draftId);
          sendJson(res, 200, result);
          return;
        }
      }

      // ---------------------------------------------------------------------
      // Owner Gate HTTP routes
      // ---------------------------------------------------------------------
      if (method === 'GET' && pathname === '/owners') {
        const result = await bridge.listOwners();
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/owners/pair') {
        const body = await readJsonBody(req, maxBodyBytes);
        const result = await bridge.startOwnerPairing(body);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/owners/verify') {
        const body = await readJsonBody(req, maxBodyBytes);
        const result =
          typeof body.code === 'string' && body.code.trim().length > 0
            ? await bridge.verifyOwnerPairing(body)
            : await bridge.addVerifiedOwner(body);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/policies') {
        const mode = reqUrl.searchParams.get('mode') || undefined;
        const result = await bridge.listContactPolicies({ mode });
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/policies') {
        const body = await readJsonBody(req, maxBodyBytes);
        const cid = body.contact_id ?? body.contactId ?? '';
        const result = await bridge.setContactPolicy(cid, body);
        sendJson(res, 200, result);
        return;
      }

      const policyGetMatch = pathname.match(/^\/policies\/([^/]+)$/);
      if (policyGetMatch && method === 'GET') {
        let cid;
        try {
          cid = decodeURIComponent(policyGetMatch[1]);
        } catch {
          throw new BridgeError('INVALID_ARGUMENT', 'Malformed contact ID in URL path.');
        }
        const result = await bridge.getContactPolicy(cid);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/budgets') {
        const result = await bridge.getBudgets();
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/budgets') {
        const body = await readJsonBody(req, maxBodyBytes);
        const result = await bridge.setBudgets(body);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/gate/inbound') {
        const body = await readJsonBody(req, maxBodyBytes);
        const result = await bridge.handleInbound(body);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/gate/reply') {
        const body = await readJsonBody(req, maxBodyBytes);
        const result = await bridge.recordReply(body);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/reports') {
        const status = reqUrl.searchParams.get('status') || undefined;
        const contactId =
          reqUrl.searchParams.get('contact_id') ||
          reqUrl.searchParams.get('contact') ||
          undefined;
        const result = await bridge.listReports({ status, contactId });
        sendJson(res, 200, result);
        return;
      }

      const reportActionMatch = pathname.match(/^\/reports\/([^/]+)\/(approve|dismiss)$/);
      if (reportActionMatch && method === 'POST') {
        let reportId;
        try {
          reportId = decodeURIComponent(reportActionMatch[1]);
        } catch {
          throw new BridgeError('INVALID_ARGUMENT', 'Malformed report ID in URL path.');
        }
        const action = reportActionMatch[2];
        const body = await readJsonBody(req, maxBodyBytes);
        const result =
          action === 'approve'
            ? await bridge.approveReport(reportId, body)
            : await bridge.dismissReport(reportId, body);
        sendJson(res, 200, result);
        return;
      }

      req.resume();
      sendJson(res, 404, {
        ok: false,
        error: 'ROUTE_NOT_FOUND',
        code: 'ROUTE_NOT_FOUND',
        message: `Route not found: ${method} ${pathname}`,
      });
    } catch (err) {
      const code = typeof err?.code === 'string' ? err.code : 'BRIDGE_ERROR';
      const statusCode = mapErrorCodeToHttpStatus(code);
      sendJson(res, statusCode, {
        ok: false,
        error: code,
        code,
        message: redactSecrets(err?.message || 'Gateway request failed.', extraSecrets),
      });
    }
  };
}

/**
 * Start the WeChatLink HTTP gateway server.
 *
 * @param {object} [options]
 * @param {ReturnType<typeof createBridge>} [options.bridge]
 * @param {number} [options.port] Port to listen on (default 8787; 0 selects an ephemeral port)
 * @param {string} [options.host] Interface to bind (default "127.0.0.1")
 * @param {string} [options.apiKey] Bearer API key (or WECHATLINK_API_KEY)
 * @param {boolean} [options.allowNoAuthLocalhost] Explicit opt-in for unauthenticated localhost dev only
 * @param {number} [options.maxBodyBytes] Max JSON request body size in bytes (default 1 MiB)
 * @param {(warning: string) => void} [options.onWarn] Warning callback
 * @returns {Promise<{
 *   server: http.Server,
 *   host: string,
 *   port: number,
 *   baseUrl: string,
 *   authEnabled: boolean,
 *   close: () => Promise<void>
 * }>}
 */
export async function startGatewayServer(options = {}) {
  const host =
    typeof options.host === 'string' && options.host.trim()
      ? options.host.trim()
      : DEFAULT_GATEWAY_HOST;
  const port = options.port !== undefined ? options.port : DEFAULT_GATEWAY_PORT;

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new BridgeError(
      'INVALID_ARGUMENT',
      'Gateway "port" must be an integer between 0 and 65535.'
    );
  }

  const resolvedKey = resolveGatewayApiKey(options.apiKey);
  const handler = createGatewayHandler({
    ...options,
    host,
    apiKey: resolvedKey,
  });

  const server = http.createServer((req, res) => {
    handler(req, res).catch((err) => {
      if (!res.headersSent) {
        const body = redactSecrets(
          JSON.stringify({
            ok: false,
            error: 'INTERNAL_ERROR',
            code: 'INTERNAL_ERROR',
            message: err?.message || 'Internal server error',
          }),
          resolvedKey.length >= 4 ? [resolvedKey] : []
        );
        res.writeHead(500, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body, 'utf8'),
        });
        res.end(body);
      } else {
        res.end();
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;
  const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const baseUrl = `http://${formattedHost}:${boundPort}`;

  return {
    server,
    host,
    port: boundPort,
    baseUrl,
    authEnabled: Boolean(resolvedKey),
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
