# Protocol Notes (`WeChatLink` / `wechatlink`)

> **Important Notice**
> - All endpoints summarized below come from publicly documented bot-channel and Enterprise WeChat (WeCom) HTTP interfaces.
> - Upstream endpoint paths, headers, error codes, and rate limits are controlled by Tencent / WeCom and **may change over time**.
> - This project **never** implements or documents private personal-WeChat client protocols, password authentication, memory hooks, or anti-detection techniques.

---

## 1. Module A — Tencent iLink / ClawBot Bot Channel

Default base URL: `https://ilinkai.weixin.qq.com` (overridable via `WECHATLINK_BASE_URL`, `WECHAT_BRIDGE_BASE_URL`, or `--base-url` for local testing/proxies).

### 1.1 Fetch Bot QR Code
- **Endpoint**: `GET /ilink/bot/get_bot_qrcode?bot_type=3`
- **Authentication**: None (initiates a QR login ticket).
- **Expected JSON Response**:
  - `ret`: `0` on success
  - `qrcode`: QR session ticket string polled in step 1.2
  - `qrcode_img_content`: URL or QR payload string for the user to open/scan in WeChat

### 1.2 Poll QR Confirmation Status
- **Endpoint**: `GET /ilink/bot/get_qrcode_status?qrcode=<urlencoded_ticket>`
- **Headers**:
  - `iLink-App-ClientVersion: 1`
- **Expected JSON Response**:
  - `status`:
    - `"wait"` — waiting for user to scan
    - `"scaned"` / `"scanned"` — scanned on phone, awaiting tap confirmation
    - `"expired"` — ticket expired; request a new QR code
    - `"confirmed"` — user confirmed authorization
  - When `status === "confirmed"`:
    - `bot_token`: Bearer credential persisted locally to `state.json` (`0600`) and redacted everywhere else
    - `ilink_bot_id`: Bot identifier
    - `ilink_user_id`: Authorized owner user identifier
    - `baseurl`: Optional session-specific API base URL persisted to `state.json`

### 1.3 Authenticated Bot Headers
Subsequent bot-channel `POST` calls include:
- `Content-Type: application/json`
- `AuthorizationType: ilink_bot_token`
- `Authorization: Bearer <bot_token>`
- `X-WECHAT-UIN`: Base64-encoded decimal string of a random unsigned 32-bit integer

### 1.4 Poll Inbound Bot Messages
- **Endpoint**: `POST /ilink/bot/getupdates`
- **Request JSON**:
  ```json
  {
    "get_updates_buf": "<persisted_cursor_or_empty_string>",
    "base_info": {
      "channel_version": "0.1.1"
    }
  }
  ```
- **Response Handling**:
  - `get_updates_buf`: New opaque cursor persisted to `state.json`.
  - `msgs`: Array of message objects. `wechatlink` keeps only inbound user messages (`message_type === 1`), filters out bot-authored messages (`message_type === 2`), applies optional `WECHATLINK_ALLOWLIST` (or `WECHAT_BRIDGE_ALLOWLIST`), extracts text items (`item_list` entries with `type === 1`, setting `text: null` when no text item is present), preserves raw non-text `item_list` entries (`type !== 1`) in `non_text_items` alongside `item_types`, and preserves `context_token`.
  - `errcode === -14` (or `ret === -14`): Indicates bot session expiration; surfaces structured `BridgeError('SESSION_EXPIRED')`.

### 1.5 Send Bot Text Reply (Reply-Only)
- **Endpoint**: `POST /ilink/bot/sendmessage`
- **Safety Requirement**: Requires `to_user_id` and a non-empty `context_token` from an inbound user message.
- **Request JSON**:
  ```json
  {
    "msg": {
      "from_user_id": "",
      "to_user_id": "<inbound_from_user_id>",
      "client_id": "wab_<timestamp>_<random_hex>",
      "message_type": 2,
      "message_state": 2,
      "context_token": "<inbound_context_token>",
      "item_list": [
        {
          "type": 1,
          "text_item": {
            "text": "<reply_text>"
          }
        }
      ]
    },
    "base_info": {
      "channel_version": "0.1.1"
    }
  }
  ```

### 1.6 Media / Image Support Status & Layer Breakdown (2026-12-22 Audit)
- **Live Observation (2026-12-22)**: On the maintainer's personal spare-account Mode B daemon main line, images can be both received and sent. On the Module A **iLink / ClawBot bot channel (`bot_type=3`)**, only plain-text messages currently work live; inbound images cannot be viewed as readable media and outbound images cannot be sent.
- **Where Each Direction Breaks & Evidence Level**:
  1. **Inbound Images (`POST /ilink/bot/getupdates`)**:
     - *Client normalization layer (`src/index.js`, `src/adapters.js`) — **Fixed (Metadata Passthrough, Unit-Tested Offline)***: Previously, `normalizeInboundMessages()` recorded `item_types` (e.g. `[2]`) and set `text: null`, discarding the raw non-text item object. It now preserves defensive clones of all `type !== 1` items in `non_text_items` (and forwards `item_types` + `non_text_items` through webhook/command adapters when non-text items exist, without altering pure-text message payloads).
     - *Upstream media download / decryption protocol — **Unknown / No Live Protocol Evidence in Repo***: The synthetic `{ type: 2, image_item: { ... } }` payloads in `test/bridge.test.js` are **offline unit-test mocks only**, not live Tencent iLink captures. No verified specification exists in this repository for iLink's real `image_item` field schema, CDN download URL/token exchange, or media decryption parameters. Upper layers can inspect `non_text_items` for diagnostics/experimentation, but readable image download is **not** claimed.
  2. **Outbound Images (`POST /ilink/bot/sendmessage`)**:
     - *Client send constructor & upstream upload protocol — **Not Implemented (Insufficient Protocol Evidence)***: `sendTextReply()` only constructs `type: 1` (`text_item`). Neither an official/documented iLink bot media upload endpoint nor a verified outbound `image_item` request schema (or confirmation that `bot_type=3` permits image replies upstream) is available in this repository, so outbound image sending is intentionally not fabricated or claimed.

---

## 2. Module B — Official Enterprise WeChat (WeCom / 企业微信)

Default API base URL: `https://qyapi.weixin.qq.com` (overridable via `WECOM_API_BASE_URL` or `options.wecom.apiBaseUrl` for offline mock tests).

### 2.1 Group-Bot Webhook (`WECOM_WEBHOOK_URL`)
- **Endpoint**: `POST <user-supplied WECOM_WEBHOOK_URL>` (typically `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...`)
- **Headers**: `Content-Type: application/json`
- **Request JSON**:
  ```json
  {
    "msgtype": "text",
    "text": {
      "content": "<approved_draft_text>"
    }
  }
  ```
- **Redaction**: The `key=` query parameter is treated as a bearer secret and automatically scrubbed to `key=[REDACTED]`.

### 2.2 Enterprise Application Message (`WECOM_CORP_ID` + `WECOM_CORP_SECRET` + `WECOM_AGENT_ID` + `WECOM_TO_USER`)
1. **Fetch Access Token**:
   - `GET /cgi-bin/gettoken?corpid=<WECOM_CORP_ID>&corpsecret=<WECOM_CORP_SECRET>`
   - Returns `{ "errcode": 0, "access_token": "...", "expires_in": 7200 }`.
2. **Send Text Message**:
   - `POST /cgi-bin/message/send?access_token=<access_token>`
   - **Request JSON**:
     ```json
     {
       "touser": "<WECOM_TO_USER>",
       "msgtype": "text",
       "agentid": 1000002,
       "text": {
         "content": "<approved_draft_text>"
       },
       "safe": 0
     }
     ```
- **Approval Gate**: Neither webhook nor app requests can be invoked directly without an `"approved"` draft in `queue.json` (`sendApprovedDraft`).
