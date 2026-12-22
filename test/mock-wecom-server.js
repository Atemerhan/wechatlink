/**
 * Offline local mock of official Enterprise WeChat (WeCom / 企业微信) HTTP endpoints
 * bound to 127.0.0.1 on an ephemeral port. Never makes external network calls.
 */

import http from 'node:http';

export const MOCK_WECOM_WEBHOOK_KEY = 'wecom-webhook-key-SECRET';
export const MOCK_WECOM_CORP_SECRET = 'wecom-secret-SECRET';
export const MOCK_WECOM_ACCESS_TOKEN = 'wecom-access-token-SECRET';

/**
 * Start a local mock WeCom server supporting:
 *   - POST /cgi-bin/webhook/send?key=...
 *   - GET  /cgi-bin/gettoken?corpid=...&corpsecret=...
 *   - POST /cgi-bin/message/send?access_token=...
 *   - HEAD / (reachability probe)
 *
 * @param {object} [initialConfig]
 */
export async function startMockWecomServer(initialConfig = {}) {
  const state = {
    expectedWebhookKey: initialConfig.expectedWebhookKey ?? MOCK_WECOM_WEBHOOK_KEY,
    expectedCorpId: initialConfig.expectedCorpId ?? 'ww_mock_corp_01',
    expectedCorpSecret: initialConfig.expectedCorpSecret ?? MOCK_WECOM_CORP_SECRET,
    issuedAccessToken: initialConfig.issuedAccessToken ?? MOCK_WECOM_ACCESS_TOKEN,
    /** @type {Record<string, any> | null} */
    nextWebhookResponse: null,
    /** @type {Record<string, any> | null} */
    nextAppSendResponse: null,
    /** @type {Array<{ method: string, path: string, headers: http.IncomingHttpHeaders, body: any }>} */
    requests: [],
    /** @type {Array<Record<string, any>>} */
    webhookPayloads: [],
    /** @type {Array<Record<string, any>>} */
    appPayloads: [],
  };

  function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let parsedBody = null;
      if (rawBody.length > 0) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = rawBody;
        }
      }

      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      state.requests.push({
        method: req.method || 'GET',
        path: `${reqUrl.pathname}${reqUrl.search}`,
        headers: req.headers,
        body: parsedBody,
      });

      if (req.method === 'HEAD' && reqUrl.pathname === '/') {
        res.writeHead(200);
        res.end();
        return;
      }

      // 1. Group-bot webhook: POST /cgi-bin/webhook/send?key=...
      if (req.method === 'POST' && reqUrl.pathname === '/cgi-bin/webhook/send') {
        const key = reqUrl.searchParams.get('key');
        if (key !== state.expectedWebhookKey) {
          sendJson(res, 200, {
            errcode: 93000,
            errmsg: `invalid webhook url key: ${String(key)}`,
          });
          return;
        }

        if (state.nextWebhookResponse) {
          const custom = state.nextWebhookResponse;
          state.nextWebhookResponse = null;
          sendJson(res, 200, custom);
          return;
        }

        if (
          !parsedBody ||
          parsedBody.msgtype !== 'text' ||
          typeof parsedBody?.text?.content !== 'string'
        ) {
          sendJson(res, 200, {
            errcode: 40008,
            errmsg: 'invalid message type or missing text.content',
          });
          return;
        }

        state.webhookPayloads.push(parsedBody);
        sendJson(res, 200, { errcode: 0, errmsg: 'ok' });
        return;
      }

      // 2. Enterprise app token: GET /cgi-bin/gettoken?corpid=...&corpsecret=...
      if (req.method === 'GET' && reqUrl.pathname === '/cgi-bin/gettoken') {
        const corpId = reqUrl.searchParams.get('corpid');
        const corpSecret = reqUrl.searchParams.get('corpsecret');
        if (corpId !== state.expectedCorpId || corpSecret !== state.expectedCorpSecret) {
          sendJson(res, 200, {
            errcode: 40001,
            errmsg: `invalid credential for secret ${String(corpSecret)}`,
          });
          return;
        }

        sendJson(res, 200, {
          errcode: 0,
          errmsg: 'ok',
          access_token: state.issuedAccessToken,
          expires_in: 7200,
        });
        return;
      }

      // 3. Enterprise app send: POST /cgi-bin/message/send?access_token=...
      if (req.method === 'POST' && reqUrl.pathname === '/cgi-bin/message/send') {
        const token = reqUrl.searchParams.get('access_token');
        if (token !== state.issuedAccessToken) {
          sendJson(res, 200, {
            errcode: 40014,
            errmsg: `invalid access_token ${String(token)}`,
          });
          return;
        }

        if (state.nextAppSendResponse) {
          const custom = state.nextAppSendResponse;
          state.nextAppSendResponse = null;
          sendJson(res, 200, custom);
          return;
        }

        if (
          !parsedBody ||
          parsedBody.msgtype !== 'text' ||
          typeof parsedBody.touser !== 'string' ||
          typeof parsedBody.agentid !== 'number' ||
          typeof parsedBody?.text?.content !== 'string'
        ) {
          sendJson(res, 200, {
            errcode: 40008,
            errmsg: 'invalid app message payload',
          });
          return;
        }

        state.appPayloads.push(parsedBody);
        sendJson(res, 200, {
          errcode: 0,
          errmsg: 'ok',
          msgid: 'wecom_mock_msgid_01',
        });
        return;
      }

      sendJson(res, 404, { errcode: 404, errmsg: 'not found' });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  const webhookUrl = `${baseUrl}/cgi-bin/webhook/send?key=${encodeURIComponent(state.expectedWebhookKey)}`;

  return {
    baseUrl,
    webhookUrl,
    state,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
