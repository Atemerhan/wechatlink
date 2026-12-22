/**
 * Offline local mock of Tencent iLink / ClawBot HTTP endpoints (127.0.0.1 ephemeral port).
 * Never makes external network calls.
 */

import http from 'node:http';

export const MOCK_SECRET_TOKEN = 'test-bot-token-SECRET';

/**
 * Validate X-WECHAT-UIN header: base64(String(randomUint32)).
 *
 * @param {string | undefined} headerVal
 * @returns {boolean}
 */
export function isValidWechatUinHeader(headerVal) {
  if (typeof headerVal !== 'string' || headerVal.length === 0) {
    return false;
  }
  const decoded = Buffer.from(headerVal, 'base64').toString('utf8');
  if (!/^\d+$/.test(decoded)) {
    return false;
  }
  const num = Number(decoded);
  return Number.isInteger(num) && num >= 0 && num <= 0xffffffff;
}

/**
 * Start an offline mock iLink server bound to 127.0.0.1 on an ephemeral port.
 *
 * @param {object} [initialConfig]
 */
export async function startMockIlinkServer(initialConfig = {}) {
  const state = {
    expectedToken: initialConfig.expectedToken ?? MOCK_SECRET_TOKEN,
    qrcode: initialConfig.qrcode ?? 'mock-qr-ticket-12345',
    qrcodeImgContent:
      initialConfig.qrcodeImgContent ?? 'https://ilink-mock.local/qr/mock-qr-ticket-12345',
    botId: initialConfig.botId ?? 'ilink_bot_mock_01',
    userId: initialConfig.userId ?? 'ilink_user_owner_01',
    /** @type {Array<Record<string, any>>} */
    qrStatusQueue: [...(initialConfig.qrStatusQueue ?? [])],
    /** @type {Array<Record<string, any>>} */
    updatesQueue: [...(initialConfig.updatesQueue ?? [])],
    /** @type {Record<string, any> | null} */
    nextSendResponse: null,
    cursorCounter: 0,
    lastIssuedCursor: '',
    /** @type {Array<{ method: string, path: string, headers: http.IncomingHttpHeaders, body: any }>} */
    requests: [],
    /** @type {Array<string>} */
    receivedCursors: [],
    /** @type {Array<Record<string, any>>} */
    sentMessages: [],
  };

  function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
  }

  function checkBotAuth(req, res) {
    const authType = req.headers['authorizationtype'];
    const auth = req.headers['authorization'];
    const uin = req.headers['x-wechat-uin'];

    if (authType !== 'ilink_bot_token') {
      sendJson(res, 401, { ret: -1, errmsg: 'invalid AuthorizationType header' });
      return false;
    }
    if (auth !== `Bearer ${state.expectedToken}`) {
      sendJson(res, 401, { ret: -1, errmsg: 'invalid Bearer token' });
      return false;
    }
    if (!isValidWechatUinHeader(typeof uin === 'string' ? uin : undefined)) {
      sendJson(res, 400, { ret: -1, errmsg: 'invalid X-WECHAT-UIN header' });
      return false;
    }
    return true;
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

      // 1. GET /ilink/bot/get_bot_qrcode?bot_type=3
      if (req.method === 'GET' && reqUrl.pathname === '/ilink/bot/get_bot_qrcode') {
        if (reqUrl.searchParams.get('bot_type') !== '3') {
          sendJson(res, 400, { ret: -1, errmsg: 'expected bot_type=3' });
          return;
        }
        sendJson(res, 200, {
          ret: 0,
          qrcode: state.qrcode,
          qrcode_img_content: state.qrcodeImgContent,
        });
        return;
      }

      // 2. GET /ilink/bot/get_qrcode_status?qrcode=...
      if (req.method === 'GET' && reqUrl.pathname === '/ilink/bot/get_qrcode_status') {
        if (req.headers['ilink-app-clientversion'] !== '1') {
          sendJson(res, 400, { ret: -1, errmsg: 'missing iLink-App-ClientVersion: 1' });
          return;
        }
        const qrParam = reqUrl.searchParams.get('qrcode');
        if (qrParam !== state.qrcode) {
          sendJson(res, 400, { ret: -1, errmsg: 'unknown qrcode' });
          return;
        }

        if (state.qrStatusQueue.length > 0) {
          const next = state.qrStatusQueue.shift();
          sendJson(res, 200, next);
          return;
        }

        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        sendJson(res, 200, {
          ret: 0,
          status: 'confirmed',
          bot_token: state.expectedToken,
          ilink_bot_id: state.botId,
          ilink_user_id: state.userId,
          baseurl: `http://127.0.0.1:${port}`,
        });
        return;
      }

      // 3. POST /ilink/bot/getupdates
      if (req.method === 'POST' && reqUrl.pathname === '/ilink/bot/getupdates') {
        if (!checkBotAuth(req, res)) {
          return;
        }
        const incomingBuf = parsedBody?.get_updates_buf ?? '';
        state.receivedCursors.push(incomingBuf);

        if (state.updatesQueue.length > 0) {
          const next = state.updatesQueue.shift();
          if (typeof next.get_updates_buf === 'string') {
            state.lastIssuedCursor = next.get_updates_buf;
          }
          sendJson(res, 200, next);
          return;
        }

        state.cursorCounter += 1;
        state.lastIssuedCursor = state.lastIssuedCursor || `cursor_${state.cursorCounter}`;
        sendJson(res, 200, {
          ret: 0,
          msgs: [],
          get_updates_buf: state.lastIssuedCursor,
        });
        return;
      }

      // 4. POST /ilink/bot/sendmessage
      if (req.method === 'POST' && reqUrl.pathname === '/ilink/bot/sendmessage') {
        if (!checkBotAuth(req, res)) {
          return;
        }
        if (state.nextSendResponse) {
          const custom = state.nextSendResponse;
          state.nextSendResponse = null;
          sendJson(res, 200, custom);
          return;
        }

        const msg = parsedBody?.msg;
        if (
          !msg ||
          msg.from_user_id !== '' ||
          !msg.to_user_id ||
          !msg.client_id ||
          msg.message_type !== 2 ||
          msg.message_state !== 2 ||
          !msg.context_token ||
          !Array.isArray(msg.item_list) ||
          msg.item_list[0]?.type !== 1 ||
          typeof msg.item_list[0]?.text_item?.text !== 'string'
        ) {
          sendJson(res, 400, { ret: -1, errmsg: 'invalid sendmessage payload structure' });
          return;
        }

        state.sentMessages.push(parsedBody);
        sendJson(res, 200, { ret: 0 });
        return;
      }

      sendJson(res, 404, { ret: -1, errmsg: 'not found' });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    state,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
