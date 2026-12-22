/**
 * WeChatLink (wechatlink) — Unified Provider Interface, Approval Queue, and Audit Log
 *
 * Bridges Module A (Tencent iLink / ClawBot bot channel) and Module B
 * (safe personal-account assistant via manual forward + draft + approval + copy-ready,
 * plus official WeCom webhook / enterprise app messaging) behind a single
 * approval-gated workflow.
 *
 * NON-NEGOTIABLE SAFETY BOUNDARY:
 *   - Never performs personal WeChat password login, protocol simulation,
 *     Hook/DLL injection, UI/OCR automation, or detection evasion.
 *   - The `forward` provider NEVER auto-sends to personal WeChat; after user
 *     approval it produces copy-ready text for the user to paste/send manually.
 *   - All outbound sends (`wecom`, `ilink`) and copy-ready retrievals (`forward`)
 *     require an explicit `"approved"` draft record (`APPROVAL_REQUIRED`).
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BridgeError, redactSecrets } from './errors.js';
import { sendWecomText } from './wecom.js';

export const QUEUE_FILENAME = 'queue.json';
export const AUDIT_FILENAME = 'audit.log';
export const MANUAL_SEND_NOTE =
  '个人微信无官方发送 API，最后一步需由你本人手动复制并在微信中粘贴发送（Manual step required: paste and send this text yourself in WeChat; no official personal-account API exists）。';

/**
 * @typedef {'forward' | 'wecom' | 'ilink'} BuiltinProviderKind
 */

/**
 * @typedef {object} InboxSource
 * @property {'forward' | 'wecom' | 'ilink' | string} kind
 * @property {string} [from] Optional sender label or user ID
 * @property {string} [group] Optional group chat name or channel label
 * @property {string} [context_token] Optional iLink inbound context_token for bot-channel replies
 * @property {string | number} [message_id] Optional upstream message identifier
 * @property {'webhook' | 'app'} [wecom_mode] Optional preferred WeCom send mode
 */

/**
 * @typedef {'open' | 'drafted' | 'handled'} InboxStatus
 */

/**
 * @typedef {object} InboxItem
 * @property {string} id
 * @property {string} provider
 * @property {InboxSource} source
 * @property {string} text
 * @property {string} received_at ISO-8601 timestamp
 * @property {InboxStatus} status
 */

/**
 * @typedef {'pending' | 'approved' | 'rejected' | 'sent' | 'copy_ready'} DraftStatus
 */

/**
 * @typedef {object} DraftItem
 * @property {string} id
 * @property {string} inbox_id
 * @property {string} text
 * @property {DraftStatus} status
 * @property {string} created_at ISO-8601 timestamp
 * @property {string} [approved_at] ISO-8601 timestamp when approved
 * @property {string} [approved_by] Optional identifier of approver
 */

/**
 * @typedef {object} CopyReadyResult
 * @property {string} draft_id
 * @property {string} inbox_id
 * @property {string} provider
 * @property {string} text Exact approved reply text ready to copy
 * @property {'copy_ready'} status
 * @property {true} manual_send_required
 * @property {string} note Explanation that pasting/sending in personal WeChat is manual
 */

/**
 * @typedef {object} AuditLogEntry
 * @property {string} ts ISO-8601 timestamp
 * @property {string} action Redacted action identifier
 * @property {string} id Entity ID (inbox ID or draft ID)
 * @property {string} provider Provider name
 * @property {number} [text_length] Length of message/draft text (never full text)
 * @property {string} [text_sha256_prefix] First 12 hex chars of SHA-256 hash of text
 */

/**
 * @typedef {object} ProviderDispatchContext
 * @property {typeof globalThis.fetch} fetchImpl
 * @property {import('./wecom.js').WecomConfigInput} [wecomConfig]
 * @property {(params: { to_user_id: string, context_token: string, text: string }) => Promise<{ ok: boolean, client_id: string }>} [sendIlinkReply]
 */

/**
 * @typedef {object} ProviderDeliveryResult
 * @property {boolean} ok
 * @property {string} draft_id
 * @property {string} inbox_id
 * @property {string} provider
 * @property {'copy_ready' | 'sent'} status
 * @property {string} [text] Included for copy_ready manual delivery
 * @property {boolean} [manual_send_required]
 * @property {string} [note]
 * @property {'webhook' | 'app'} [mode]
 * @property {string | null} [msgid]
 * @property {string} [client_id]
 */

/**
 * @typedef {object} AssistantProvider
 * @property {string} name Unique provider identifier (e.g. "forward", "wecom", "ilink")
 * @property {string} description Short human-readable summary
 * @property {'manual_copy' | 'official_api' | 'bot_reply'} deliveryMode
 * @property {(args: { draft: DraftItem, inbox: InboxItem, context: ProviderDispatchContext }) => Promise<ProviderDeliveryResult>} deliverApprovedDraft
 */

/**
 * Built-in `forward` provider:
 * Never auto-sends over any network. Marks approved draft as `copy_ready`
 * and returns exact text for manual paste/send by the user in WeChat.
 *
 * @type {AssistantProvider}
 */
export const forwardProvider = {
  name: 'forward',
  description: 'Manual forward/paste inbox -> AI draft -> human approval -> copy-ready text (manual paste in WeChat).',
  deliveryMode: 'manual_copy',
  async deliverApprovedDraft({ draft, inbox }) {
    return {
      ok: true,
      draft_id: draft.id,
      inbox_id: inbox.id,
      provider: 'forward',
      status: 'copy_ready',
      text: draft.text,
      manual_send_required: true,
      note: MANUAL_SEND_NOTE,
    };
  },
};

/**
 * Built-in `wecom` provider:
 * Sends approved draft via official Enterprise WeChat (WeCom) group-bot webhook
 * or enterprise app message API.
 *
 * @type {AssistantProvider}
 */
export const wecomProvider = {
  name: 'wecom',
  description: 'Official Enterprise WeChat (WeCom / 企业微信) group-bot webhook and app messaging (approval-gated).',
  deliveryMode: 'official_api',
  async deliverApprovedDraft({ draft, inbox, context }) {
    const preferMode =
      inbox.source?.wecom_mode === 'app' || inbox.source?.wecom_mode === 'webhook'
        ? inbox.source.wecom_mode
        : undefined;

    const sendRes = await sendWecomText({
      text: draft.text,
      config: context.wecomConfig,
      preferMode,
      fetchImpl: context.fetchImpl,
    });

    return {
      ok: true,
      draft_id: draft.id,
      inbox_id: inbox.id,
      provider: 'wecom',
      status: 'sent',
      mode: sendRes.mode,
      ...(sendRes.msgid ? { msgid: sendRes.msgid } : {}),
    };
  },
};

/**
 * Built-in `ilink` provider:
 * Dispatches approved draft back into an active Tencent iLink / ClawBot bot conversation
 * when `source.from` and `source.context_token` are present.
 *
 * @type {AssistantProvider}
 */
export const ilinkProvider = {
  name: 'ilink',
  description: 'Tencent iLink / ClawBot bot-channel reply dispatch (requires inbound context_token).',
  deliveryMode: 'bot_reply',
  async deliverApprovedDraft({ draft, inbox, context }) {
    const toUserId = typeof inbox.source?.from === 'string' ? inbox.source.from.trim() : '';
    const contextToken =
      typeof inbox.source?.context_token === 'string' ? inbox.source.context_token.trim() : '';

    if (!toUserId || !contextToken) {
      throw new BridgeError(
        'MISSING_CONTEXT_TOKEN',
        'iLink draft delivery requires source.from and source.context_token from an inbound bot message.'
      );
    }
    if (typeof context.sendIlinkReply !== 'function') {
      throw new BridgeError(
        'ENVIRONMENT_ERROR',
        'iLink sendTextReply dispatcher is not configured in provider context.'
      );
    }

    const replyRes = await context.sendIlinkReply({
      to_user_id: toUserId,
      context_token: contextToken,
      text: draft.text,
    });

    return {
      ok: true,
      draft_id: draft.id,
      inbox_id: inbox.id,
      provider: 'ilink',
      status: 'sent',
      client_id: replyRes.client_id,
    };
  },
};

/**
 * Create a provider registry pre-populated with the built-in `forward`, `wecom`, and `ilink` providers.
 */
export function createProviderRegistry() {
  /** @type {Map<string, AssistantProvider>} */
  const providers = new Map();

  /**
   * Register or replace a provider after validating its contract.
   *
   * @param {AssistantProvider} provider
   */
  function register(provider) {
    if (!provider || typeof provider !== 'object') {
      throw new BridgeError('INVALID_ARGUMENT', 'Provider must be an object.');
    }
    const name = typeof provider.name === 'string' ? provider.name.trim() : '';
    if (!name || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name)) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'Provider "name" must be a non-empty alphanumeric identifier.'
      );
    }
    if (typeof provider.deliverApprovedDraft !== 'function') {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        `Provider "${name}" must implement deliverApprovedDraft().`
      );
    }
    providers.set(name, {
      name,
      description: typeof provider.description === 'string' ? provider.description : '',
      deliveryMode: provider.deliveryMode || 'official_api',
      deliverApprovedDraft: provider.deliverApprovedDraft,
    });
  }

  /**
   * Retrieve a provider by name or throw UNKNOWN_PROVIDER.
   *
   * @param {string} name
   * @returns {AssistantProvider}
   */
  function get(name) {
    const key = typeof name === 'string' ? name.trim() : '';
    const found = providers.get(key);
    if (!found) {
      throw new BridgeError('UNKNOWN_PROVIDER', `Unknown provider: "${redactSecrets(key)}".`);
    }
    return found;
  }

  /**
   * Check whether a provider name is registered.
   *
   * @param {string} name
   * @returns {boolean}
   */
  function has(name) {
    return typeof name === 'string' && providers.has(name.trim());
  }

  /**
   * List metadata for all registered providers.
   */
  function list() {
    return Array.from(providers.values()).map((p) => ({
      name: p.name,
      description: p.description,
      deliveryMode: p.deliveryMode,
    }));
  }

  register(forwardProvider);
  register(wecomProvider);
  register(ilinkProvider);

  return {
    register,
    get,
    has,
    list,
  };
}

/**
 * Compute short non-reversible SHA-256 prefix for audit correlation without storing message content.
 *
 * @param {string} text
 * @returns {string}
 */
function hashPrefix(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}

/**
 * Atomically write queue.json with strict 0600 permissions inside a 0700 dataDir.
 *
 * @param {string} dataDir
 * @param {{ version: number, inbox: InboxItem[], drafts: DraftItem[] }} data
 */
async function writeQueueFile(dataDir, data) {
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  const targetPath = path.join(dataDir, QUEUE_FILENAME);
  const tmpSuffix = `${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const tmpPath = path.join(dataDir, `.${QUEUE_FILENAME}.${tmpSuffix}`);
  const payload = `${JSON.stringify(data, null, 2)}\n`;

  await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
  await fs.chmod(tmpPath, 0o600);
  await fs.rename(tmpPath, targetPath);
  await fs.chmod(targetPath, 0o600);
}

/**
 * Read queue.json safely from dataDir.
 *
 * @param {string} dataDir
 * @returns {Promise<{ version: number, inbox: InboxItem[], drafts: DraftItem[] }>}
 */
async function readQueueFile(dataDir) {
  const targetPath = path.join(dataDir, QUEUE_FILENAME);
  let raw;
  try {
    raw = await fs.readFile(targetPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { version: 1, inbox: [], drafts: [] };
    }
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BridgeError(
      'CORRUPT_QUEUE',
      `Local queue file (${QUEUE_FILENAME}) contains invalid JSON.`
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BridgeError(
      'CORRUPT_QUEUE',
      `Local queue file (${QUEUE_FILENAME}) has invalid root object.`
    );
  }

  return {
    version: 1,
    inbox: Array.isArray(parsed.inbox) ? parsed.inbox : [],
    drafts: Array.isArray(parsed.drafts) ? parsed.drafts : [],
  };
}

/**
 * Append a redacted JSONL audit entry to dataDir/audit.log with 0600 permissions.
 * NEVER logs secrets, tokens, or raw message/draft text (logs length + SHA-256 prefix only).
 *
 * @param {string} dataDir
 * @param {AuditLogEntry} entry
 * @param {Array<string | null | undefined>} [extraSecrets]
 */
export async function appendAuditLog(dataDir, entry, extraSecrets = []) {
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  const auditPath = path.join(dataDir, AUDIT_FILENAME);

  const safeRecord = {
    ts: entry.ts || new Date().toISOString(),
    action: redactSecrets(entry.action, extraSecrets),
    id: redactSecrets(entry.id, extraSecrets),
    provider: redactSecrets(entry.provider, extraSecrets),
    ...(typeof entry.text_length === 'number' ? { text_length: entry.text_length } : {}),
    ...(typeof entry.text_sha256_prefix === 'string'
      ? { text_sha256_prefix: entry.text_sha256_prefix }
      : {}),
  };

  const line = `${redactSecrets(JSON.stringify(safeRecord), extraSecrets)}\n`;
  await fs.appendFile(auditPath, line, { encoding: 'utf8', mode: 0o600 });
  try {
    await fs.chmod(auditPath, 0o600);
  } catch {
    // Ignore chmod failures on filesystems without POSIX permissions.
  }
}

/**
 * Create an approval-gated inbox & draft queue controller bound to a dataDir and provider registry.
 *
 * @param {object} params
 * @param {string} params.dataDir
 * @param {ReturnType<typeof createProviderRegistry>} [params.registry]
 * @param {() => ProviderDispatchContext} params.getDispatchContext
 * @param {() => Promise<Array<string | null | undefined>>} [params.getExtraSecrets]
 */
export function createAssistantQueue(params) {
  const { dataDir, getDispatchContext } = params;
  const registry = params.registry ?? createProviderRegistry();
  const getExtraSecrets = params.getExtraSecrets ?? (async () => []);

  let mutex = Promise.resolve();

  /**
   * Serialize mutations on queue.json within this instance.
   *
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  function withLock(fn) {
    const next = mutex.then(fn, fn);
    mutex = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  /**
   * Create a normalized inbox item for any registered provider (`forward`, `wecom`, `ilink`, or custom).
   *
   * @param {object} input
   * @param {string} [input.provider] Defaults to "forward"
   * @param {string} input.text
   * @param {string} [input.from]
   * @param {string} [input.group]
   * @param {string} [input.context_token]
   * @param {string | number} [input.message_id]
   * @param {'webhook' | 'app'} [input.wecom_mode]
   * @param {InboxSource} [input.source]
   * @returns {Promise<InboxItem>}
   */
  async function createInboxItem(input = {}) {
    const providerName =
      typeof input?.provider === 'string' && input.provider.trim()
        ? input.provider.trim()
        : 'forward';

    if (!registry.has(providerName)) {
      throw new BridgeError(
        'UNKNOWN_PROVIDER',
        `Unknown provider "${redactSecrets(providerName)}". Registered providers: ${registry
          .list()
          .map((p) => p.name)
          .join(', ')}.`
      );
    }

    const text = input?.text;
    if (typeof text !== 'string' || text.trim().length === 0) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'Inbox item requires a non-empty string "text".'
      );
    }

    const rawSource = input.source && typeof input.source === 'object' ? input.source : {};
    const fromVal = input.from ?? rawSource.from;
    const groupVal = input.group ?? rawSource.group;
    const ctxTok = input.context_token ?? rawSource.context_token;
    const msgId = input.message_id ?? rawSource.message_id;
    const wecomMode = input.wecom_mode ?? rawSource.wecom_mode;

    if (fromVal !== undefined && typeof fromVal !== 'string') {
      throw new BridgeError('INVALID_ARGUMENT', '"from" must be a string when provided.');
    }
    if (groupVal !== undefined && typeof groupVal !== 'string') {
      throw new BridgeError('INVALID_ARGUMENT', '"group" must be a string when provided.');
    }

    /** @type {InboxSource} */
    const source = {
      kind: rawSource.kind || providerName,
      ...(typeof fromVal === 'string' && fromVal.trim() ? { from: fromVal.trim() } : {}),
      ...(typeof groupVal === 'string' && groupVal.trim() ? { group: groupVal.trim() } : {}),
      ...(typeof ctxTok === 'string' && ctxTok.trim() ? { context_token: ctxTok.trim() } : {}),
      ...(msgId !== undefined && msgId !== null ? { message_id: msgId } : {}),
      ...(wecomMode === 'webhook' || wecomMode === 'app' ? { wecom_mode: wecomMode } : {}),
    };

    const item = /** @type {InboxItem} */ ({
      id: `inb_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      provider: providerName,
      source,
      text,
      received_at: new Date().toISOString(),
      status: 'open',
    });

    return withLock(async () => {
      const queue = await readQueueFile(dataDir);
      queue.inbox.push(item);
      await writeQueueFile(dataDir, queue);

      const secrets = await getExtraSecrets();
      await appendAuditLog(
        dataDir,
        {
          ts: item.received_at,
          action: 'inbox.create',
          id: item.id,
          provider: item.provider,
          text_length: text.length,
          text_sha256_prefix: hashPrefix(text),
        },
        secrets
      );

      return structuredClone(item);
    });
  }

  /**
   * Create a `forward` inbox item from text manually forwarded/pasted by the user.
   *
   * @param {{ text: string, from?: string, group?: string }} input
   * @returns {Promise<InboxItem>}
   */
  async function createForwardInbox(input = {}) {
    return createInboxItem({
      provider: 'forward',
      text: input?.text,
      from: input?.from,
      group: input?.group,
    });
  }

  /**
   * Create a `wecom` inbox item representing an enterprise message/task to reply to via WeCom.
   *
   * @param {{ text: string, from?: string, group?: string, wecom_mode?: 'webhook' | 'app' }} input
   * @returns {Promise<InboxItem>}
   */
  async function createWecomInbox(input = {}) {
    return createInboxItem({
      provider: 'wecom',
      text: input?.text,
      from: input?.from,
      group: input?.group,
      wecom_mode: input?.wecom_mode,
    });
  }

  /**
   * Create an `ilink` inbox item from an inbound bot message so it can be drafted and approved.
   *
   * @param {{ text: string, from: string, context_token: string, message_id?: string | number }} input
   * @returns {Promise<InboxItem>}
   */
  async function createIlinkInbox(input = {}) {
    return createInboxItem({
      provider: 'ilink',
      text: input?.text,
      from: input?.from,
      context_token: input?.context_token,
      message_id: input?.message_id,
    });
  }

  /**
   * List persisted inbox items, optionally filtered by provider or status.
   *
   * @param {{ provider?: string, status?: string }} [filter]
   * @returns {Promise<InboxItem[]>}
   */
  async function listInbox(filter = {}) {
    const queue = await readQueueFile(dataDir);
    return queue.inbox
      .filter((item) => {
        if (filter?.provider && item.provider !== filter.provider) {
          return false;
        }
        if (filter?.status && item.status !== filter.status) {
          return false;
        }
        return true;
      })
      .map((item) => structuredClone(item));
  }

  /**
   * Create a pending reply draft linked to an existing inbox item.
   *
   * @param {{ inbox_id: string, text: string }} input
   * @returns {Promise<DraftItem>}
   */
  async function createDraft(input = {}) {
    const inboxId = typeof input?.inbox_id === 'string' ? input.inbox_id.trim() : '';
    const text = input?.text;

    if (!inboxId) {
      throw new BridgeError('INVALID_ARGUMENT', 'createDraft requires a non-empty "inbox_id".');
    }
    if (typeof text !== 'string' || text.trim().length === 0) {
      throw new BridgeError('INVALID_ARGUMENT', 'createDraft requires a non-empty string "text".');
    }

    return withLock(async () => {
      const queue = await readQueueFile(dataDir);
      const inbox = queue.inbox.find((item) => item.id === inboxId);
      if (!inbox) {
        throw new BridgeError('NOT_FOUND', `Inbox item not found: "${redactSecrets(inboxId)}".`);
      }

      const nowIso = new Date().toISOString();
      /** @type {DraftItem} */
      const draft = {
        id: `drf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        inbox_id: inbox.id,
        text,
        status: 'pending',
        created_at: nowIso,
      };

      queue.drafts.push(draft);
      if (inbox.status === 'open') {
        inbox.status = 'drafted';
      }
      await writeQueueFile(dataDir, queue);

      const secrets = await getExtraSecrets();
      await appendAuditLog(
        dataDir,
        {
          ts: nowIso,
          action: 'draft.create',
          id: draft.id,
          provider: inbox.provider,
          text_length: text.length,
          text_sha256_prefix: hashPrefix(text),
        },
        secrets
      );

      return structuredClone(draft);
    });
  }

  /**
   * List persisted drafts, optionally filtered by inbox_id or status.
   *
   * @param {{ inbox_id?: string, status?: string }} [filter]
   * @returns {Promise<DraftItem[]>}
   */
  async function listDrafts(filter = {}) {
    const queue = await readQueueFile(dataDir);
    return queue.drafts
      .filter((draft) => {
        if (filter?.inbox_id && draft.inbox_id !== filter.inbox_id) {
          return false;
        }
        if (filter?.status && draft.status !== filter.status) {
          return false;
        }
        return true;
      })
      .map((draft) => structuredClone(draft));
  }

  /**
   * Record explicit human approval on a pending draft.
   *
   * @param {string} id
   * @param {{ approved_by?: string }} [options]
   * @returns {Promise<DraftItem>}
   */
  async function approveDraft(id, options = {}) {
    const draftId = typeof id === 'string' ? id.trim() : '';
    if (!draftId) {
      throw new BridgeError('INVALID_ARGUMENT', 'approveDraft requires a non-empty draft "id".');
    }
    if (options?.approved_by !== undefined && typeof options.approved_by !== 'string') {
      throw new BridgeError('INVALID_ARGUMENT', '"approved_by" must be a string when provided.');
    }

    return withLock(async () => {
      const queue = await readQueueFile(dataDir);
      const draft = queue.drafts.find((d) => d.id === draftId);
      if (!draft) {
        throw new BridgeError('NOT_FOUND', `Draft not found: "${redactSecrets(draftId)}".`);
      }

      if (draft.status === 'rejected') {
        throw new BridgeError(
          'INVALID_STATE',
          `Draft "${redactSecrets(draftId)}" was rejected and cannot be approved; create a new draft instead.`
        );
      }
      if (draft.status === 'sent') {
        throw new BridgeError(
          'INVALID_STATE',
          `Draft "${redactSecrets(draftId)}" has already been sent.`
        );
      }

      const inbox = queue.inbox.find((item) => item.id === draft.inbox_id);
      const providerName = inbox?.provider ?? 'forward';

      if (draft.status === 'pending') {
        draft.status = 'approved';
        draft.approved_at = new Date().toISOString();
      } else if (!draft.approved_at) {
        draft.approved_at = new Date().toISOString();
      }

      const approvedBy =
        typeof options?.approved_by === 'string' && options.approved_by.trim()
          ? options.approved_by.trim()
          : undefined;
      if (approvedBy) {
        draft.approved_by = approvedBy;
      }

      await writeQueueFile(dataDir, queue);

      const secrets = await getExtraSecrets();
      await appendAuditLog(
        dataDir,
        {
          ts: draft.approved_at,
          action: 'draft.approve',
          id: draft.id,
          provider: providerName,
        },
        secrets
      );

      return structuredClone(draft);
    });
  }

  /**
   * Reject a draft so it cannot be copied as approved or dispatched.
   *
   * @param {string} id
   * @returns {Promise<DraftItem>}
   */
  async function rejectDraft(id) {
    const draftId = typeof id === 'string' ? id.trim() : '';
    if (!draftId) {
      throw new BridgeError('INVALID_ARGUMENT', 'rejectDraft requires a non-empty draft "id".');
    }

    return withLock(async () => {
      const queue = await readQueueFile(dataDir);
      const draft = queue.drafts.find((d) => d.id === draftId);
      if (!draft) {
        throw new BridgeError('NOT_FOUND', `Draft not found: "${redactSecrets(draftId)}".`);
      }

      if (draft.status === 'sent') {
        throw new BridgeError(
          'INVALID_STATE',
          `Draft "${redactSecrets(draftId)}" has already been sent and cannot be rejected.`
        );
      }

      const inbox = queue.inbox.find((item) => item.id === draft.inbox_id);
      const providerName = inbox?.provider ?? 'forward';

      draft.status = 'rejected';
      await writeQueueFile(dataDir, queue);

      const secrets = await getExtraSecrets();
      await appendAuditLog(
        dataDir,
        {
          ts: new Date().toISOString(),
          action: 'draft.reject',
          id: draft.id,
          provider: providerName,
        },
        secrets
      );

      return structuredClone(draft);
    });
  }

  /**
   * Return copy-ready text for an approved draft so the user can manually paste/send in WeChat.
   * Throws BridgeError with code APPROVAL_REQUIRED if the draft has not been approved.
   *
   * @param {string} id
   * @returns {Promise<CopyReadyResult>}
   */
  async function getCopyReady(id) {
    const draftId = typeof id === 'string' ? id.trim() : '';
    if (!draftId) {
      throw new BridgeError('INVALID_ARGUMENT', 'getCopyReady requires a non-empty draft "id".');
    }

    return withLock(async () => {
      const queue = await readQueueFile(dataDir);
      const draft = queue.drafts.find((d) => d.id === draftId);
      if (!draft) {
        throw new BridgeError('NOT_FOUND', `Draft not found: "${redactSecrets(draftId)}".`);
      }

      if (draft.status !== 'approved' && draft.status !== 'copy_ready') {
        throw new BridgeError(
          'APPROVAL_REQUIRED',
          `Draft "${redactSecrets(draftId)}" has status "${draft.status}"; human approval is required before retrieving copy-ready text.`
        );
      }

      const inbox = queue.inbox.find((item) => item.id === draft.inbox_id);
      const providerName = inbox?.provider ?? 'forward';

      if (draft.status === 'approved') {
        draft.status = 'copy_ready';
        if (inbox) {
          inbox.status = 'handled';
        }
        await writeQueueFile(dataDir, queue);
      }

      const secrets = await getExtraSecrets();
      await appendAuditLog(
        dataDir,
        {
          ts: new Date().toISOString(),
          action: 'draft.copy_ready',
          id: draft.id,
          provider: providerName,
          text_length: draft.text.length,
          text_sha256_prefix: hashPrefix(draft.text),
        },
        secrets
      );

      return {
        draft_id: draft.id,
        inbox_id: draft.inbox_id,
        provider: providerName,
        text: draft.text,
        status: 'copy_ready',
        manual_send_required: true,
        note: MANUAL_SEND_NOTE,
      };
    });
  }

  /**
   * Dispatch an explicitly approved draft through its provider:
   *   - `forward` -> transitions to `copy_ready` ONLY (never auto-sends over network)
   *   - `wecom`   -> sends via official WeCom webhook or app message API, marks `sent`
   *   - `ilink`   -> replies via `sendTextReply` if inbound context_token is present, marks `sent`
   *
   * Throws BridgeError('APPROVAL_REQUIRED') if draft.status !== 'approved'.
   *
   * @param {string} id
   * @param {{ targetProvider?: string }} [options]
   * @returns {Promise<ProviderDeliveryResult>}
   */
  async function sendApprovedDraft(id, options = {}) {
    const draftId = typeof id === 'string' ? id.trim() : '';
    if (!draftId) {
      throw new BridgeError('INVALID_ARGUMENT', 'sendApprovedDraft requires a non-empty draft "id".');
    }

    return withLock(async () => {
      const queue = await readQueueFile(dataDir);
      const draft = queue.drafts.find((d) => d.id === draftId);
      if (!draft) {
        throw new BridgeError('NOT_FOUND', `Draft not found: "${redactSecrets(draftId)}".`);
      }

      if (draft.status !== 'approved') {
        throw new BridgeError(
          'APPROVAL_REQUIRED',
          `Draft "${redactSecrets(draftId)}" must have status "approved" before dispatch (current status: "${draft.status}").`
        );
      }

      const inbox = queue.inbox.find((item) => item.id === draft.inbox_id);
      if (!inbox) {
        throw new BridgeError(
          'NOT_FOUND',
          `Associated inbox item "${redactSecrets(draft.inbox_id)}" not found for draft "${redactSecrets(draftId)}".`
        );
      }

      const effectiveProviderName =
        typeof options?.targetProvider === 'string' && options.targetProvider.trim()
          ? options.targetProvider.trim()
          : inbox.provider;

      const provider = registry.get(effectiveProviderName);
      const deliveryResult = await provider.deliverApprovedDraft({
        draft: structuredClone(draft),
        inbox: structuredClone(inbox),
        context: getDispatchContext(),
      });

      draft.status = deliveryResult.status;
      inbox.status = 'handled';
      await writeQueueFile(dataDir, queue);

      const secrets = await getExtraSecrets();
      await appendAuditLog(
        dataDir,
        {
          ts: new Date().toISOString(),
          action: deliveryResult.status === 'copy_ready' ? 'draft.copy_ready' : 'draft.send',
          id: draft.id,
          provider: effectiveProviderName,
          text_length: draft.text.length,
          text_sha256_prefix: hashPrefix(draft.text),
        },
        secrets
      );

      return deliveryResult;
    });
  }

  return {
    registry,
    createInboxItem,
    createForwardInbox,
    createWecomInbox,
    createIlinkInbox,
    listInbox,
    createDraft,
    listDrafts,
    approveDraft,
    rejectDraft,
    getCopyReady,
    sendApprovedDraft,
  };
}
