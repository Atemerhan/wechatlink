# Provider Interface & Extension Guide (`docs/providers.md`)

Module B introduces a unified **Personal-Account Assistant & Official Channel Provider Interface** (`src/providers.js`) so AI agents use one consistent workflow—**Inbox → Draft → Human Approval → Dispatch / Copy-Ready**—across personal forwarding, Enterprise WeChat (WeCom), Tencent iLink bot replies, and future official channels.

---

## Built-In Providers

| Provider | Delivery Mode | Outbound Network Call? | Behavior on `sendApprovedDraft(id)` |
| --- | --- | --- | --- |
| `forward` | `manual_copy` | **Never** | Marks draft `"copy_ready"` and returns exact text + manual-paste note |
| `wecom` | `official_api` | Yes (Official WeCom) | Posts approved text via `WECOM_WEBHOOK_URL` or Enterprise App API, marks `"sent"` |
| `ilink` | `bot_reply` | Yes (iLink Bot Channel) | Calls `sendTextReply` using `source.from` + `source.context_token`, marks `"sent"` |

---

## Data Shapes

### `InboxItem`

```ts
interface InboxItem {
  id: string; // e.g. "inb_1735000000000_a1b2c3d4"
  provider: string; // "forward" | "wecom" | "ilink" | custom
  source: {
    kind: 'forward' | 'wecom' | 'ilink' | string;
    from?: string;
    group?: string;
    context_token?: string; // used by "ilink"
    message_id?: string | number;
    wecom_mode?: 'webhook' | 'app';
  };
  text: string;
  received_at: string; // ISO-8601
  status: 'open' | 'drafted' | 'handled';
}
```

### `DraftItem`

```ts
interface DraftItem {
  id: string; // e.g. "drf_1735000001000_e5f6a7b8"
  inbox_id: string;
  text: string;
  status: 'pending' | 'approved' | 'rejected' | 'sent' | 'copy_ready';
  created_at: string; // ISO-8601
  approved_at?: string; // ISO-8601
  approved_by?: string;
}
```

### Draft State Lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending: createDraft()
    pending --> approved: approveDraft()
    pending --> rejected: rejectDraft()
    approved --> rejected: rejectDraft()
    approved --> copy_ready: getCopyReady() or sendApprovedDraft() [forward]
    approved --> sent: sendApprovedDraft() [wecom / ilink / official_api]
```

---

## Provider Contract (`AssistantProvider`)

To add a new official channel (for example, an internal ticket webhook, Slack/Feishu official bot, or a future official Tencent personal API if one is ever released), implement an `AssistantProvider` object:

```js
/**
 * @type {import('../src/index.js').AssistantProvider}
 */
const myWebhookProvider = {
  name: 'helpdesk_webhook',
  description: 'Official internal helpdesk reply webhook (approval-gated).',
  deliveryMode: 'official_api',
  async deliverApprovedDraft({ draft, inbox, context }) {
    const res = await context.fetchImpl('https://helpdesk.example.internal/api/replies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ticket_from: inbox.source.from ?? null,
        reply: draft.text,
      }),
    });

    if (!res.ok) {
      throw new Error(`Helpdesk HTTP ${res.status}`);
    }

    return {
      ok: true,
      draft_id: draft.id,
      inbox_id: inbox.id,
      provider: 'helpdesk_webhook',
      status: 'sent',
    };
  },
};
```

### Registering Your Provider

You can register custom providers either on a `ProviderRegistry` passed to `createBridge`, or directly on a `bridge` instance:

```js
import { createBridge, createProviderRegistry } from '../src/index.js';

const registry = createProviderRegistry();
registry.register(myWebhookProvider);

const bridge = createBridge({
  providerRegistry: registry,
});

// Or on an existing bridge instance:
// bridge.registerProvider(myWebhookProvider);

const inbox = await bridge.createInboxItem({
  provider: 'helpdesk_webhook',
  from: 'ticket-402',
  text: 'Can we reschedule onboarding?',
});

const draft = await bridge.createDraft({
  inbox_id: inbox.id,
  text: 'Yes, Thursday 10:00 AM works great.',
});

await bridge.approveDraft(draft.id, { approved_by: 'support-lead' });
await bridge.sendApprovedDraft(draft.id);
```

---

## Non-Negotiable Provider Policy

Custom providers contributed to or used with `wechatlink` **must** adhere to the project safety scope:
- Only integrate **official documented APIs** or **human-in-the-loop manual copy/paste** workflows.
- Never implement personal WeChat password login, client protocol simulation, DLL/Hook memory injection, UI/OCR automation, or ban-evasion techniques.
- Never log raw credentials or full private message contents in `audit.log`.
