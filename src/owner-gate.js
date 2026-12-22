/**
 * WeChatLink (wechatlink) — Owner Gate Policy Layer
 *
 * Generic inbound/outbound policy gate for an AI agent operating its own spare
 * WeChat (or any string-keyed contact channel) account:
 *   1. Explicit owner identity: verified ONLY via one-time local pairing code
 *      (short expiry, single-use, constant-time SHA-256 verification) or explicit
 *      CLI/API verification. NEVER guesses owner from display name.
 *   2. Per-contact policy modes: `report-first` (default for strangers),
 *      `free-chat` (permanent, bounded by budgets), `limited` (N replies and/or
 *      until timestamp, auto-expiring back to `report-first`), `muted`, `blocked`.
 *   3. Owner commands (Chinese + English): approve once, approve N times,
 *      free-chat permanent, mute, block, custom reply text, and report-first reset.
 *      Non-owner message text is NEVER parsed as an owner command (prompt-injection safe).
 *   4. Token-burn protection: per-contact daily reply cap, per-contact daily
 *      char/token budget, global daily reply/token caps, per-contact min reply
 *      interval, and max reply length (truncate or reject with report).
 *   5. Persistence & audit: `policy.json` written atomically with 0600 permissions;
 *      all mutations logged to `audit.log` (0600) with zero secrets or message plaintext.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BridgeError, redactSecrets } from './errors.js';
import { appendAuditLog } from './providers.js';

export const POLICY_FILENAME = 'policy.json';
export const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const MAX_PAIRING_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const MAX_PAIRING_FAILED_ATTEMPTS = 5;

export const VALID_POLICY_MODES = Object.freeze([
  'report-first',
  'free-chat',
  'limited',
  'muted',
  'blocked',
]);

export const DEFAULT_OWNER_GATE_BUDGETS = Object.freeze({
  max_daily_replies_per_contact: 30,
  max_daily_tokens_per_contact: 12000,
  max_global_daily_replies: 200,
  max_global_daily_tokens: 80000,
  min_reply_interval_ms: 2000,
  max_reply_length: 1000,
  max_reply_length_action: 'truncate',
});

const MODE_SET = new Set(VALID_POLICY_MODES);

/**
 * Estimate token usage from character length (`tokens ~ chars`, counting Unicode code points).
 *
 * @param {string | null | undefined} text
 * @returns {number}
 */
export function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return 0;
  }
  return Array.from(text).length;
}

/**
 * Compute short non-reversible SHA-256 prefix for audit correlation without storing plaintext.
 *
 * @param {string} text
 * @returns {string}
 */
function hashPrefix(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}

/**
 * Compute full SHA-256 hex digest (used for storing one-time pairing code hashes).
 *
 * @param {string} value
 * @returns {string}
 */
function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Constant-time equality check over two SHA-256 hex digests.
 *
 * @param {string} expectedHex
 * @param {string} candidateHex
 * @returns {boolean}
 */
function safeHexDigestEqual(expectedHex, candidateHex) {
  if (
    typeof expectedHex !== 'string' ||
    typeof candidateHex !== 'string' ||
    expectedHex.length !== 64 ||
    candidateHex.length !== 64
  ) {
    return false;
  }
  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(candidateHex, 'hex');
  if (a.length !== 32 || b.length !== 32) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

/**
 * Normalize pairing code input (case-insensitive, trimmed).
 *
 * @param {string} code
 * @returns {string}
 */
function normalizePairingCode(code) {
  return String(code ?? '')
    .trim()
    .toUpperCase();
}

/**
 * Strip leading `@` and surrounding whitespace from an extracted target token.
 *
 * @param {string | null | undefined} raw
 * @returns {string | null}
 */
function cleanTargetToken(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim().replace(/^@+/, '').replace(/[。！!.,，;；]+$/, '');
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Build a concise, bounded summary preview for an owner report (not used in audit.log).
 *
 * @param {string} text
 * @param {number} [maxChars]
 * @returns {string}
 */
function summarizeReportText(text, maxChars = 120) {
  const normalized = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) {
    return '[非文本或空消息 / non-text message]';
  }
  const chars = Array.from(normalized);
  if (chars.length <= maxChars) {
    return normalized;
  }
  return `${chars.slice(0, maxChars).join('')}… (${chars.length} chars)`;
}

/**
 * Format a human-readable bilingual notification summary for the owner.
 * Untrusted sender text is isolated inside quotes and truncated.
 *
 * @param {{
 *   reportId: string,
 *   contactId: string,
 *   displayName?: string | null,
 *   reason: string,
 *   capType?: string | null,
 *   summary: string,
 *   suggestedReply?: string | null
 * }} info
 * @returns {string}
 */
function formatOwnerNotification(info) {
  const who = info.displayName
    ? `${info.contactId} (备注/昵称仅供参考: ${summarizeReportText(info.displayName, 32)})`
    : info.contactId;
  const reasonLine = info.capType ? `${info.reason} (${info.capType})` : info.reason;
  const lines = [
    `【WeChatLink 主人门禁汇报 / Owner Gate Report】`,
    `单号 / Report: ${info.reportId}`,
    `联系人 ID / Contact: ${who}`,
    `原因 / Reason: ${reasonLine}`,
    `摘要 / Summary: "${info.summary}"`,
  ];
  if (info.suggestedReply) {
    lines.push(`拟稿 / Draft: "${summarizeReportText(info.suggestedReply, 100)}"`);
  }
  lines.push(
    `指令 / Commands: 批准 (回一次) | 批准N次 | 畅聊 | 静音 | 拉黑 | 回复：<内容>`
  );
  return lines.join('\n');
}

/**
 * Parse an owner instruction message in Chinese or English.
 *
 * IMPORTANT SECURITY INVARIANT:
 * Callers MUST verify `isVerifiedOwner(contactId)` BEFORE invoking this parser
 * on inbound messages so non-owner text can NEVER become an owner instruction.
 *
 * Supported instructions:
 *   - `approve-once`: 批准 / 回一次 / 批准一次 / approve / approve once
 *   - `approve-n`:    批准5次 / 回5次 / approve 5 / approve 5 times
 *   - `free-chat`:    畅聊 / 永久 / 可以放心和他畅聊 / free-chat / permanent
 *   - `mute`:         静音 / 免打扰 / mute
 *   - `block`:        拉黑 / 屏蔽 / block
 *   - `custom-reply`: 回复：xxx / 回复 <target>：xxx / reply: xxx / reply <target>: xxx
 *   - `report-first`: 恢复汇报 / 需汇报 / report-first / unmute / unblock
 *
 * @param {string | null | undefined} text
 * @returns {{
 *   kind: 'approve-once' | 'approve-n' | 'free-chat' | 'mute' | 'block' | 'custom-reply' | 'report-first',
 *   target: string | null,
 *   count?: number,
 *   reply_text?: string
 * } | null}
 */
export function parseOwnerCommand(text) {
  if (typeof text !== 'string') {
    return null;
  }
  const raw = text.trim();
  if (!raw) {
    return null;
  }

  // 1. Custom reply text (checked first so payload after colon can contain any keywords)
  const targetedReplyMatch = raw.match(
    /^(?:回复|代回|reply)(?:\s+to)?\s+@?([^\s:：]+)\s*[:：]\s*([\s\S]+)$/i
  );
  if (targetedReplyMatch) {
    const replyBody = targetedReplyMatch[2].trim();
    const target = cleanTargetToken(targetedReplyMatch[1]);
    if (target && replyBody.length > 0) {
      return {
        kind: 'custom-reply',
        target,
        reply_text: replyBody,
      };
    }
  }

  const directReplyMatch = raw.match(/^(?:回复|代回|reply)\s*[:：]\s*([\s\S]+)$/i);
  if (directReplyMatch) {
    const replyBody = directReplyMatch[1].trim();
    if (replyBody.length > 0) {
      return {
        kind: 'custom-reply',
        target: null,
        reply_text: replyBody,
      };
    }
  }

  // Single-line normalized string for control commands
  if (raw.includes('\n')) {
    return null;
  }

  // 2. Approve N times (checked before approve-once target patterns so "approve 5" hits approve-n)
  const cnApproveNPatterns = [
    { re: /^(?:批准|回|回复|允许|准许|聊)\s*(\d+)\s*(?:次|句|条)[!！。.]?$/u, numIdx: 1, tgtIdx: 0 },
    {
      re: /^(?:批准|回|回复|允许|准许|聊)\s*(\d+)\s*(?:次|句|条)\s+@?(\S+)$/u,
      numIdx: 1,
      tgtIdx: 2,
    },
    {
      re: /^(?:批准|回|回复|允许|准许|聊)\s+@?(\S+)\s+(\d+)\s*(?:次|句|条)$/u,
      numIdx: 2,
      tgtIdx: 1,
    },
    {
      re: /^@?(\S+)\s+(?:批准|回|回复|允许|准许|聊)\s*(\d+)\s*(?:次|句|条)$/u,
      numIdx: 2,
      tgtIdx: 1,
    },
  ];
  for (const pat of cnApproveNPatterns) {
    const m = raw.match(pat.re);
    if (m) {
      const count = Number.parseInt(m[pat.numIdx], 10);
      if (!Number.isFinite(count) || count <= 0 || count > 100000) {
        return null;
      }
      return {
        kind: 'approve-n',
        target: pat.tgtIdx ? cleanTargetToken(m[pat.tgtIdx]) : null,
        count,
      };
    }
  }

  const enApproveNPatterns = [
    {
      re: /^(?:approve|allow|limit|reply)\s+(\d+)(?:\s*(?:times?|replies|msgs?|messages?))?[!.]?$/i,
      numIdx: 1,
      tgtIdx: 0,
    },
    {
      re: /^(?:approve|allow|limit|reply)\s+(\d+)(?:\s*(?:times?|replies|msgs?|messages?))?\s+(?:for\s+|to\s+)?@?(\S+)$/i,
      numIdx: 1,
      tgtIdx: 2,
    },
    {
      re: /^(?:approve|allow|limit)\s+@?(?!for\b|to\b)(\S+)\s+(\d+)(?:\s*(?:times?|replies|msgs?|messages?))?$/i,
      numIdx: 2,
      tgtIdx: 1,
    },
    {
      re: /^@?(\S+)\s+(?:approve|allow|limit)\s+(\d+)(?:\s*(?:times?|replies|msgs?|messages?))?$/i,
      numIdx: 2,
      tgtIdx: 1,
    },
  ];
  for (const pat of enApproveNPatterns) {
    const m = raw.match(pat.re);
    if (m) {
      const count = Number.parseInt(m[pat.numIdx], 10);
      if (!Number.isFinite(count) || count <= 0 || count > 100000) {
        return null;
      }
      const target = pat.tgtIdx ? cleanTargetToken(m[pat.tgtIdx]) : null;
      if (target && /^(?:times?|replies|msgs?|messages?)$/i.test(target)) {
        continue;
      }
      return {
        kind: 'approve-n',
        target,
        count,
      };
    }
  }

  // 3. Approve once
  if (
    /^(?:批准|同意|通过|准许|回一次|批准一次|回复一次|允许一次|回一句|聊一句|一句一次)[!！。.]?$/u.test(
      raw
    ) ||
    /^(?:approve|approve\s+once|reply\s+once|allow\s+once|once)[!.]?$/i.test(raw)
  ) {
    return { kind: 'approve-once', target: null, count: 1 };
  }

  const approveOnceTargetPatterns = [
    /^(?:批准|同意|通过|回一次|批准一次|回复一次|允许一次|回一句)\s+@?(\S+)$/u,
    /^@?(\S+)\s+(?:批准|回一次|批准一次|回复一次|允许一次|回一句)$/u,
    /^(?:approve(?:\s+once)?|reply\s+once|allow\s+once)\s+(?:for\s+)?@?(\S+)$/i,
    /^@?(\S+)\s+(?:approve\s+once|reply\s+once|allow\s+once)$/i,
  ];
  for (const re of approveOnceTargetPatterns) {
    const m = raw.match(re);
    if (m) {
      const target = cleanTargetToken(m[1]);
      if (target && !/^(?:once|for)$/i.test(target) && !/^\d+$/.test(target)) {
        return { kind: 'approve-once', target, count: 1 };
      }
    }
  }

  // 4. Free-chat permanent
  if (
    /^(?:可以)?(?:放心)?(?:(?:和|跟|与)[他她它对方])?(?:永久)?(?:畅聊|自由聊|放心聊|一直聊)(?:吧|就行|即可)?[!！。.]?$/u.test(
      raw
    ) ||
    /^(?:永久|永久允许|永久放行)[!！。.]?$/u.test(raw) ||
    /^(?:free[-\s]?chat(?:\s+permanent)?|permanent(?:\s+free[-\s]?chat)?|allow\s+permanent(?:ly)?|always\s+allow|chat\s+freely)[!.]?$/i.test(
      raw
    )
  ) {
    return { kind: 'free-chat', target: null };
  }

  const freeChatTargetPatterns = [
    /^(?:永久畅聊|畅聊|永久|自由聊|放心聊|永久允许)\s+@?(\S+)$/u,
    /^(?:可以)?(?:放心)?(?:和|跟|与|对)\s+@?(\S+)\s+(?:永久)?(?:畅聊|自由聊|放心聊)$/u,
    /^@?(\S+)\s+(?:永久畅聊|畅聊|永久|自由聊|放心聊)$/u,
    /^(?:free[-\s]?chat(?:\s+permanent)?|permanent|chat\s+freely)\s+(?:with\s+|for\s+)?@?(\S+)$/i,
    /^@?(\S+)\s+(?:free[-\s]?chat(?:\s+permanent)?|permanent)$/i,
  ];
  for (const re of freeChatTargetPatterns) {
    const m = raw.match(re);
    if (m) {
      const target = cleanTargetToken(m[1]);
      if (target && !/^(?:permanent|chat|with|for)$/i.test(target)) {
        return { kind: 'free-chat', target };
      }
    }
  }

  // 5. Mute
  if (/^(?:静音|免打扰|忽略|静默|别汇报)[!！。.]?$/u.test(raw) || /^(?:mute|silence|ignore)[!.]?$/i.test(raw)) {
    return { kind: 'mute', target: null };
  }
  for (const re of [
    /^(?:静音|免打扰|忽略|静默)\s+@?(\S+)$/u,
    /^@?(\S+)\s+(?:静音|免打扰|忽略|静默)$/u,
    /^(?:mute|silence|ignore)\s+@?(\S+)$/i,
    /^@?(\S+)\s+(?:mute|silence)$/i,
  ]) {
    const m = raw.match(re);
    if (m) {
      const target = cleanTargetToken(m[1]);
      if (target) {
        return { kind: 'mute', target };
      }
    }
  }

  // 6. Block
  if (/^(?:拉黑|屏蔽|黑名单|封禁)[!！。.]?$/u.test(raw) || /^(?:block|ban|blacklist)[!.]?$/i.test(raw)) {
    return { kind: 'block', target: null };
  }
  for (const re of [
    /^(?:拉黑|屏蔽|封禁|加入黑名单)\s+@?(\S+)$/u,
    /^@?(\S+)\s+(?:拉黑|屏蔽|封禁)$/u,
    /^(?:block|ban|blacklist)\s+@?(\S+)$/i,
    /^@?(\S+)\s+(?:block|ban|blacklist)$/i,
  ]) {
    const m = raw.match(re);
    if (m) {
      const target = cleanTargetToken(m[1]);
      if (target) {
        return { kind: 'block', target };
      }
    }
  }

  // 7. Reset back to report-first
  if (
    /^(?:恢复汇报|需汇报|每次汇报|取消畅聊|取消静音|取消拉黑)[!！。.]?$/u.test(raw) ||
    /^(?:report[-\s]?first|unmute|unblock)[!.]?$/i.test(raw)
  ) {
    return { kind: 'report-first', target: null };
  }
  for (const re of [
    /^(?:恢复汇报|需汇报|每次汇报|取消畅聊|取消静音|取消拉黑)\s+@?(\S+)$/u,
    /^@?(\S+)\s+(?:恢复汇报|需汇报|每次汇报|取消畅聊|取消静音|取消拉黑)$/u,
    /^(?:report[-\s]?first|unmute|unblock)\s+@?(\S+)$/i,
    /^@?(\S+)\s+(?:report[-\s]?first|unmute|unblock)$/i,
  ]) {
    const m = raw.match(re);
    if (m) {
      const target = cleanTargetToken(m[1]);
      if (target) {
        return { kind: 'report-first', target };
      }
    }
  }

  return null;
}

/**
 * Validate and normalize budget configuration values.
 *
 * @param {Record<string, any>} [input]
 * @param {Record<string, any>} [base]
 */
function normalizeBudgets(input = {}, base = DEFAULT_OWNER_GATE_BUDGETS) {
  const merged = { ...base };
  if (!input || typeof input !== 'object') {
    return merged;
  }

  const intFields = [
    ['max_daily_replies_per_contact', ['maxDailyRepliesPerContact', 'max_daily_replies_per_contact'], 1],
    ['max_daily_tokens_per_contact', ['maxDailyTokensPerContact', 'max_daily_tokens_per_contact'], 1],
    ['max_global_daily_replies', ['maxGlobalDailyReplies', 'max_global_daily_replies'], 1],
    ['max_global_daily_tokens', ['maxGlobalDailyTokens', 'max_global_daily_tokens'], 1],
    ['min_reply_interval_ms', ['minReplyIntervalMs', 'min_reply_interval_ms'], 0],
    ['max_reply_length', ['maxReplyLength', 'max_reply_length'], 1],
  ];

  for (const [canonicalKey, aliases, minVal] of intFields) {
    for (const alias of aliases) {
      if (input[alias] !== undefined) {
        const val = Number(input[alias]);
        if (!Number.isFinite(val) || !Number.isInteger(val) || val < minVal) {
          throw new BridgeError(
            'INVALID_ARGUMENT',
            `Budget "${canonicalKey}" must be an integer >= ${minVal}.`
          );
        }
        merged[canonicalKey] = val;
      }
    }
  }

  const actionRaw =
    input.maxReplyLengthAction ?? input.max_reply_length_action ?? merged.max_reply_length_action;
  if (actionRaw !== 'truncate' && actionRaw !== 'reject') {
    throw new BridgeError(
      'INVALID_ARGUMENT',
      'Budget "max_reply_length_action" must be "truncate" or "reject".'
    );
  }
  merged.max_reply_length_action = actionRaw;

  return merged;
}

/**
 * Create default empty policy.json structure.
 *
 * @param {string} dayKey
 * @param {Record<string, any>} [initialBudgets]
 */
function createEmptyPolicyState(dayKey, initialBudgets = DEFAULT_OWNER_GATE_BUDGETS) {
  return {
    version: 1,
    owners: [],
    pairings: [],
    policies: {},
    budgets: { ...initialBudgets },
    usage: {
      day: dayKey,
      global_replies: 0,
      global_tokens: 0,
      contacts: {},
    },
    reports: [],
  };
}

/**
 * Atomically write policy.json with strict 0600 permissions inside a 0700 dataDir.
 *
 * @param {string} dataDir
 * @param {Record<string, any>} data
 */
async function writePolicyFile(dataDir, data) {
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  const targetPath = path.join(dataDir, POLICY_FILENAME);
  const tmpSuffix = `${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const tmpPath = path.join(dataDir, `.${POLICY_FILENAME}.${tmpSuffix}`);
  const payload = `${JSON.stringify(data, null, 2)}\n`;

  await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
  await fs.chmod(tmpPath, 0o600);
  await fs.rename(tmpPath, targetPath);
  await fs.chmod(targetPath, 0o600);
}

/**
 * Read policy.json safely from dataDir.
 *
 * @param {string} dataDir
 * @param {string} dayKey
 * @param {Record<string, any>} defaultBudgets
 */
async function readPolicyFile(dataDir, dayKey, defaultBudgets) {
  const targetPath = path.join(dataDir, POLICY_FILENAME);
  let raw;
  try {
    raw = await fs.readFile(targetPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return {
        exists: false,
        state: createEmptyPolicyState(dayKey, defaultBudgets),
      };
    }
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BridgeError(
      'CORRUPT_POLICY',
      `Local policy file (${POLICY_FILENAME}) contains invalid JSON.`
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BridgeError(
      'CORRUPT_POLICY',
      `Local policy file (${POLICY_FILENAME}) has invalid root object.`
    );
  }

  const state = {
    version: 1,
    owners: Array.isArray(parsed.owners) ? parsed.owners : [],
    pairings: Array.isArray(parsed.pairings) ? parsed.pairings : [],
    policies:
      parsed.policies && typeof parsed.policies === 'object' && !Array.isArray(parsed.policies)
        ? parsed.policies
        : {},
    budgets: normalizeBudgets(parsed.budgets, defaultBudgets),
    usage:
      parsed.usage && typeof parsed.usage === 'object' && !Array.isArray(parsed.usage)
        ? {
            day: typeof parsed.usage.day === 'string' ? parsed.usage.day : dayKey,
            global_replies:
              typeof parsed.usage.global_replies === 'number' ? parsed.usage.global_replies : 0,
            global_tokens:
              typeof parsed.usage.global_tokens === 'number' ? parsed.usage.global_tokens : 0,
            contacts:
              parsed.usage.contacts &&
              typeof parsed.usage.contacts === 'object' &&
              !Array.isArray(parsed.usage.contacts)
                ? parsed.usage.contacts
                : {},
          }
        : {
            day: dayKey,
            global_replies: 0,
            global_tokens: 0,
            contacts: {},
          },
    reports: Array.isArray(parsed.reports) ? parsed.reports : [],
  };

  return { exists: true, state };
}

/**
 * Create an Owner Gate policy controller bound to a local dataDir and optional assistantQueue.
 *
 * @param {object} params
 * @param {string} params.dataDir
 * @param {ReturnType<import('./providers.js').createAssistantQueue>} [params.assistantQueue]
 * @param {() => number | Date | string} [params.now] Injectable clock for deterministic tests
 * @param {Record<string, any>} [params.budgets] Initial default budget overrides
 * @param {string[]} [params.verifiedOwnerIds] Optional explicitly configured verified owner contact IDs
 * @param {() => Promise<Array<string | null | undefined>>} [params.getExtraSecrets]
 */
export function createOwnerGate(params) {
  if (!params || typeof params.dataDir !== 'string' || !params.dataDir.trim()) {
    throw new BridgeError('INVALID_ARGUMENT', 'createOwnerGate requires a non-empty "dataDir".');
  }

  const dataDir = params.dataDir;
  const assistantQueue = params.assistantQueue ?? null;
  const clockFn = typeof params.now === 'function' ? params.now : () => Date.now();
  const initialBudgets = normalizeBudgets(params.budgets, DEFAULT_OWNER_GATE_BUDGETS);
  const configuredOwnerIds = Array.isArray(params.verifiedOwnerIds)
    ? params.verifiedOwnerIds.map((id) => String(id).trim()).filter(Boolean)
    : [];
  const getExtraSecrets = params.getExtraSecrets ?? (async () => []);

  let mutex = Promise.resolve();

  /**
   * Serialize state reads/mutations within this controller instance.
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

  function getNowMs() {
    const val = clockFn();
    if (val instanceof Date) {
      return val.getTime();
    }
    if (typeof val === 'string') {
      return Date.parse(val);
    }
    return Number(val);
  }

  function getNowIso(ms = getNowMs()) {
    return new Date(ms).toISOString();
  }

  function getDayKey(ms = getNowMs()) {
    return new Date(ms).toISOString().slice(0, 10);
  }

  async function logAudit(action, id, textForHash = undefined, extraSecrets = []) {
    const secrets = [...(await getExtraSecrets()), ...extraSecrets];
    await appendAuditLog(
      dataDir,
      {
        ts: getNowIso(),
        action,
        id,
        provider: 'owner-gate',
        ...(typeof textForHash === 'string'
          ? {
              text_length: textForHash.length,
              text_sha256_prefix: hashPrefix(textForHash),
            }
          : {}),
      },
      secrets
    );
  }

  /**
   * Load policy state, seed any explicitly configured owner IDs if not yet persisted,
   * and apply daily counter reset if the UTC date rolled over.
   *
   * @param {number} nowMs
   */
  async function loadAndPrepareState(nowMs) {
    const dayKey = getDayKey(nowMs);
    const { exists, state } = await readPolicyFile(dataDir, dayKey, initialBudgets);
    let dirty = false;

    for (const cfgId of configuredOwnerIds) {
      if (!state.owners.some((o) => o.contact_id === cfgId)) {
        state.owners.push({
          contact_id: cfgId,
          verified: true,
          verified_via: 'config',
          verified_at: getNowIso(nowMs),
        });
        dirty = true;
      }
    }

    if (state.usage.day !== dayKey) {
      state.usage = {
        day: dayKey,
        global_replies: 0,
        global_tokens: 0,
        contacts: {},
      };
      for (const pol of Object.values(state.policies)) {
        if (pol && typeof pol === 'object' && pol.paused && pol.paused_reason === 'cap-exceeded') {
          pol.paused = false;
          delete pol.paused_reason;
          delete pol.paused_cap_type;
          delete pol.paused_at;
        }
      }
      dirty = true;
    }

    return { exists, state, dirty };
  }

  function getOrCreateContactUsage(state, contactId) {
    let entry = state.usage.contacts[contactId];
    if (!entry || typeof entry !== 'object') {
      entry = {
        replies: 0,
        tokens: 0,
        last_reply_at_ms: 0,
        last_inbound_at_ms: 0,
      };
      state.usage.contacts[contactId] = entry;
    }
    return entry;
  }

  function buildDefaultPolicyRecord(contactId) {
    return {
      contact_id: contactId,
      mode: 'report-first',
      max_replies: null,
      remaining_replies: null,
      until: null,
      paused: false,
      updated_at: null,
    };
  }

  function getEffectivePolicyRecord(state, contactId) {
    const existing = state.policies[contactId];
    if (!existing || typeof existing !== 'object') {
      return buildDefaultPolicyRecord(contactId);
    }
    return existing;
  }

  function resolveEffectiveCaps(state, policy) {
    const b = state.budgets;
    return {
      max_daily_replies:
        typeof policy.max_daily_replies === 'number'
          ? policy.max_daily_replies
          : b.max_daily_replies_per_contact,
      max_daily_tokens:
        typeof policy.max_daily_tokens === 'number'
          ? policy.max_daily_tokens
          : b.max_daily_tokens_per_contact,
      max_global_daily_replies: b.max_global_daily_replies,
      max_global_daily_tokens: b.max_global_daily_tokens,
      min_reply_interval_ms:
        typeof policy.min_reply_interval_ms === 'number'
          ? policy.min_reply_interval_ms
          : b.min_reply_interval_ms,
      max_reply_length:
        typeof policy.max_reply_length === 'number'
          ? policy.max_reply_length
          : b.max_reply_length,
      max_reply_length_action: b.max_reply_length_action,
    };
  }

  function buildRemainingSnapshot(state, policy, contactId) {
    const caps = resolveEffectiveCaps(state, policy);
    const cUsage = state.usage.contacts[contactId] || { replies: 0, tokens: 0 };
    return {
      replies:
        policy.mode === 'limited' && typeof policy.remaining_replies === 'number'
          ? Math.max(0, policy.remaining_replies)
          : null,
      until: policy.mode === 'limited' && typeof policy.until === 'string' ? policy.until : null,
      daily_replies: Math.max(0, caps.max_daily_replies - cUsage.replies),
      daily_tokens: Math.max(0, caps.max_daily_tokens - cUsage.tokens),
      global_daily_replies: Math.max(0, caps.max_global_daily_replies - state.usage.global_replies),
      global_daily_tokens: Math.max(0, caps.max_global_daily_tokens - state.usage.global_tokens),
    };
  }

  function sanitizePolicyPublic(state, policy) {
    const clean = { ...policy };
    delete clean.last_expired_reason;
    const cUsage = state.usage.contacts[policy.contact_id] || {
      replies: 0,
      tokens: 0,
      last_reply_at_ms: 0,
    };
    return {
      ...clean,
      usage_today: {
        day: state.usage.day,
        replies: cUsage.replies,
        tokens: cUsage.tokens,
        last_reply_at_ms: cUsage.last_reply_at_ms || null,
      },
      remaining: buildRemainingSnapshot(state, policy, policy.contact_id),
    };
  }

  /**
   * Create a report record for the owner and optionally create an inbox + draft in assistantQueue.
   */
  async function createOwnerReportInternal(state, paramsObj) {
    const {
      contactId,
      displayName,
      text,
      reason,
      capType,
      suggestedReply,
      provider,
      contextToken,
      messageId,
      group,
      nowMs,
      createQueueEntry = true,
    } = paramsObj;

    const nowIso = getNowIso(nowMs);
    let inboxId = null;
    let draftId = null;

    if (assistantQueue && createQueueEntry) {
      const effectiveProvider =
        typeof provider === 'string' && provider.trim()
          ? provider.trim()
          : typeof contextToken === 'string' && contextToken.trim()
            ? 'ilink'
            : 'forward';

      const safeQueueText =
        typeof text === 'string' && text.trim().length > 0 ? text : '[non-text message]';

      const inboxItem = await assistantQueue.createInboxItem({
        provider: effectiveProvider,
        text: safeQueueText,
        from: contactId,
        group,
        context_token: contextToken ?? undefined,
        message_id: messageId ?? undefined,
      });
      inboxId = inboxItem.id;

      if (typeof suggestedReply === 'string' && suggestedReply.trim().length > 0) {
        const draftItem = await assistantQueue.createDraft({
          inbox_id: inboxItem.id,
          text: suggestedReply,
        });
        draftId = draftItem.id;
      }
    }

    const reportId = `rpt_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
    const summary = summarizeReportText(text ?? '');
    const ownerIds = state.owners.filter((o) => o.verified).map((o) => o.contact_id);

    const report = {
      id: reportId,
      contact_id: contactId,
      ...(typeof displayName === 'string' && displayName.trim()
        ? { contact_display_name: displayName.trim() }
        : {}),
      reason,
      ...(capType ? { cap_type: capType } : {}),
      status: 'pending',
      summary,
      text_length: typeof text === 'string' ? text.length : 0,
      inbox_id: inboxId,
      draft_id: draftId,
      context_token:
        typeof contextToken === 'string' && contextToken.trim() ? contextToken.trim() : null,
      owner_ids: ownerIds,
      owner_configured: ownerIds.length > 0,
      notification_text: formatOwnerNotification({
        reportId,
        contactId,
        displayName,
        reason,
        capType,
        summary,
        suggestedReply,
      }),
      created_at: nowIso,
      resolved_at: null,
      resolved_by: null,
      resolution: null,
    };

    state.reports.push(report);
    return report;
  }

  /**
   * Generate a one-time, short-expiry owner pairing code and persist its SHA-256 hash in policy.json.
   *
   * @param {{ contactId?: string, contact_id?: string, ttlMs?: number, ttl_ms?: number, label?: string }} [options]
   */
  async function startOwnerPairing(options = {}) {
    const rawContact = options?.contactId ?? options?.contact_id;
    let expectedContactId = null;
    if (rawContact !== undefined && rawContact !== null) {
      if (typeof rawContact !== 'string' || !rawContact.trim()) {
        throw new BridgeError(
          'INVALID_ARGUMENT',
          '"contactId" must be a non-empty string when provided to startOwnerPairing.'
        );
      }
      expectedContactId = rawContact.trim();
    }

    const rawTtl = options?.ttlMs ?? options?.ttl_ms ?? DEFAULT_PAIRING_TTL_MS;
    if (
      typeof rawTtl !== 'number' ||
      !Number.isFinite(rawTtl) ||
      rawTtl <= 0 ||
      rawTtl > MAX_PAIRING_TTL_MS
    ) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        `Pairing "ttlMs" must be a positive number <= ${MAX_PAIRING_TTL_MS}.`
      );
    }
    const ttlMs = Math.floor(rawTtl);
    const label =
      typeof options?.label === 'string' && options.label.trim() ? options.label.trim() : null;

    return withLock(async () => {
      const nowMs = getNowMs();
      const nowIso = getNowIso(nowMs);
      const { state } = await loadAndPrepareState(nowMs);

      // Invalidate any older unused pairing challenges so only one fresh single-use code is active.
      for (const p of state.pairings) {
        if (!p.used && !p.invalidated) {
          p.invalidated = true;
        }
      }

      const code = `WXL-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      const pairingId = `pair_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
      const expiresAt = getNowIso(nowMs + ttlMs);

      state.pairings.push({
        id: pairingId,
        code_sha256: sha256Hex(normalizePairingCode(code)),
        expected_contact_id: expectedContactId,
        label,
        created_at: nowIso,
        expires_at: expiresAt,
        used: false,
        used_at: null,
        used_by: null,
        failed_attempts: 0,
        invalidated: false,
      });

      // Keep bounded history of last 25 pairing records
      if (state.pairings.length > 25) {
        state.pairings = state.pairings.slice(-25);
      }

      await writePolicyFile(dataDir, state);
      await logAudit('owner.pair.start', pairingId, undefined, [code]);

      return {
        pairing_id: pairingId,
        code,
        expires_at: expiresAt,
        ttl_ms: ttlMs,
        expected_contact_id: expectedContactId,
      };
    });
  }

  /**
   * Internal pairing verification logic (caller holds mutex lock).
   */
  async function verifyPairingInState(state, nowMs, { contactId, code, label }) {
    const normalizedCandidate = normalizePairingCode(code);
    if (!normalizedCandidate) {
      throw new BridgeError('PAIRING_INVALID', 'Invalid owner pairing code.');
    }
    const candidateHash = sha256Hex(normalizedCandidate);

    // Check if matches any record (including expired/used) to return precise error codes
    let matchedRecord = null;
    for (let i = state.pairings.length - 1; i >= 0; i -= 1) {
      const rec = state.pairings[i];
      if (safeHexDigestEqual(rec.code_sha256, candidateHash)) {
        matchedRecord = rec;
        break;
      }
    }

    if (!matchedRecord) {
      // Increment failed_attempts on any currently active challenge to prevent brute-forcing
      let mutated = false;
      for (const rec of state.pairings) {
        if (!rec.used && !rec.invalidated && nowMs < Date.parse(rec.expires_at)) {
          rec.failed_attempts = (rec.failed_attempts || 0) + 1;
          if (rec.failed_attempts >= MAX_PAIRING_FAILED_ATTEMPTS) {
            rec.invalidated = true;
          }
          mutated = true;
        }
      }
      if (mutated) {
        await writePolicyFile(dataDir, state);
      }
      await logAudit('owner.pair.failed', contactId, undefined, [code]);
      throw new BridgeError('PAIRING_INVALID', 'Invalid owner pairing code.');
    }

    if (matchedRecord.used || matchedRecord.invalidated) {
      await logAudit('owner.pair.failed', matchedRecord.id, undefined, [code]);
      throw new BridgeError(
        'PAIRING_INVALID',
        'Owner pairing code has already been used or invalidated.'
      );
    }

    if (nowMs >= Date.parse(matchedRecord.expires_at)) {
      matchedRecord.invalidated = true;
      await writePolicyFile(dataDir, state);
      await logAudit('owner.pair.expired', matchedRecord.id, undefined, [code]);
      throw new BridgeError(
        'PAIRING_EXPIRED',
        'Owner pairing code has expired. Start a new pairing session.'
      );
    }

    if (matchedRecord.expected_contact_id && matchedRecord.expected_contact_id !== contactId) {
      matchedRecord.failed_attempts = (matchedRecord.failed_attempts || 0) + 1;
      if (matchedRecord.failed_attempts >= MAX_PAIRING_FAILED_ATTEMPTS) {
        matchedRecord.invalidated = true;
      }
      await writePolicyFile(dataDir, state);
      await logAudit('owner.pair.failed', matchedRecord.id, undefined, [code]);
      throw new BridgeError(
        'PAIRING_INVALID',
        'Pairing code is bound to a different expected contact ID.'
      );
    }

    const nowIso = getNowIso(nowMs);
    matchedRecord.used = true;
    matchedRecord.used_at = nowIso;
    matchedRecord.used_by = contactId;

    const effectiveLabel =
      (typeof label === 'string' && label.trim()) || matchedRecord.label || undefined;

    let ownerRecord = state.owners.find((o) => o.contact_id === contactId);
    if (ownerRecord) {
      ownerRecord.verified = true;
      ownerRecord.verified_via = 'pairing';
      ownerRecord.verified_at = nowIso;
      if (effectiveLabel) {
        ownerRecord.label = effectiveLabel;
      }
    } else {
      ownerRecord = {
        contact_id: contactId,
        verified: true,
        verified_via: 'pairing',
        verified_at: nowIso,
        ...(effectiveLabel ? { label: effectiveLabel } : {}),
      };
      state.owners.push(ownerRecord);
    }

    await writePolicyFile(dataDir, state);
    await logAudit('owner.pair.confirmed', contactId, undefined, [code]);

    return structuredClone(ownerRecord);
  }

  /**
   * Confirm owner identity using a single-use, unexpired local pairing code.
   *
   * @param {{ contactId?: string, contact_id?: string, code: string, label?: string }} input
   */
  async function verifyOwnerPairing(input = {}) {
    const rawContact = input?.contactId ?? input?.contact_id;
    const contactId = typeof rawContact === 'string' ? rawContact.trim() : '';
    if (!contactId) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'verifyOwnerPairing requires a non-empty "contactId".'
      );
    }
    if (typeof input?.code !== 'string' || !input.code.trim()) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'verifyOwnerPairing requires a non-empty "code".'
      );
    }

    return withLock(async () => {
      const nowMs = getNowMs();
      const { state } = await loadAndPrepareState(nowMs);
      return verifyPairingInState(state, nowMs, {
        contactId,
        code: input.code,
        label: input.label,
      });
    });
  }

  /**
   * Explicitly mark a contact ID as a verified owner (used by local CLI / admin setup).
   * NEVER guesses from display name; requires exact contact ID string.
   *
   * @param {{ contactId?: string, contact_id?: string, label?: string, verifiedVia?: 'cli' | 'api' }} input
   */
  async function addVerifiedOwner(input = {}) {
    const rawContact = typeof input === 'string' ? input : (input?.contactId ?? input?.contact_id);
    const contactId = typeof rawContact === 'string' ? rawContact.trim() : '';
    if (!contactId) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'addVerifiedOwner requires a non-empty "contactId".'
      );
    }
    const label =
      typeof input === 'object' && typeof input?.label === 'string' && input.label.trim()
        ? input.label.trim()
        : undefined;
    const verifiedVia =
      typeof input === 'object' && input?.verifiedVia === 'cli' ? 'cli' : 'api';

    return withLock(async () => {
      const nowMs = getNowMs();
      const nowIso = getNowIso(nowMs);
      const { state } = await loadAndPrepareState(nowMs);

      let ownerRecord = state.owners.find((o) => o.contact_id === contactId);
      if (ownerRecord) {
        ownerRecord.verified = true;
        ownerRecord.verified_via = verifiedVia;
        ownerRecord.verified_at = nowIso;
        if (label) {
          ownerRecord.label = label;
        }
      } else {
        ownerRecord = {
          contact_id: contactId,
          verified: true,
          verified_via: verifiedVia,
          verified_at: nowIso,
          ...(label ? { label } : {}),
        };
        state.owners.push(ownerRecord);
      }

      await writePolicyFile(dataDir, state);
      await logAudit('owner.verify.explicit', contactId);
      return structuredClone(ownerRecord);
    });
  }

  /**
   * Remove a contact ID from the verified owners list.
   *
   * @param {string} contactIdInput
   */
  async function removeOwner(contactIdInput) {
    const contactId = typeof contactIdInput === 'string' ? contactIdInput.trim() : '';
    if (!contactId) {
      throw new BridgeError('INVALID_ARGUMENT', 'removeOwner requires a non-empty "contactId".');
    }

    return withLock(async () => {
      const nowMs = getNowMs();
      const { state } = await loadAndPrepareState(nowMs);
      const before = state.owners.length;
      state.owners = state.owners.filter((o) => o.contact_id !== contactId);
      const removed = state.owners.length < before;
      if (removed) {
        await writePolicyFile(dataDir, state);
        await logAudit('owner.remove', contactId);
      }
      return { ok: true, removed, contact_id: contactId };
    });
  }

  /**
   * List all verified owners.
   */
  async function listOwners() {
    return withLock(async () => {
      const nowMs = getNowMs();
      const { state, dirty } = await loadAndPrepareState(nowMs);
      if (dirty) {
        await writePolicyFile(dataDir, state);
      }
      return state.owners.filter((o) => o.verified).map((o) => structuredClone(o));
    });
  }

  /**
   * Check whether an exact contact ID is a verified owner.
   *
   * @param {string} contactIdInput
   * @returns {Promise<boolean>}
   */
  async function isVerifiedOwner(contactIdInput) {
    if (typeof contactIdInput !== 'string' || !contactIdInput.trim()) {
      return false;
    }
    const cid = contactIdInput.trim();
    const owners = await listOwners();
    return owners.some((o) => o.contact_id === cid);
  }

  /**
   * Validate and write a per-contact policy into state (caller holds mutex lock).
   */
  function applyPolicyToState(state, contactId, spec, nowMs) {
    const mode = typeof spec?.mode === 'string' ? spec.mode.trim() : '';
    if (!MODE_SET.has(mode)) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        `Invalid policy mode "${redactSecrets(mode)}". Expected one of: ${VALID_POLICY_MODES.join(', ')}.`
      );
    }

    let maxReplies = null;
    let remainingReplies = null;
    let untilIso = null;

    if (mode === 'limited') {
      const rawCount =
        spec.remainingReplies ??
        spec.remaining_replies ??
        spec.maxReplies ??
        spec.max_replies ??
        spec.replies ??
        spec.count;
      if (rawCount !== undefined && rawCount !== null) {
        const parsedCount = Number(rawCount);
        if (!Number.isInteger(parsedCount) || parsedCount <= 0) {
          throw new BridgeError(
            'INVALID_ARGUMENT',
            'Limited policy "maxReplies" / "remainingReplies" must be a positive integer.'
          );
        }
        remainingReplies = parsedCount;
        const rawMax = spec.maxReplies ?? spec.max_replies ?? parsedCount;
        maxReplies = Number.isInteger(Number(rawMax)) && Number(rawMax) > 0 ? Number(rawMax) : parsedCount;
      }

      if (spec.until !== undefined && spec.until !== null && spec.until !== '') {
        const untilMs =
          typeof spec.until === 'number' ? spec.until : Date.parse(String(spec.until));
        if (!Number.isFinite(untilMs)) {
          throw new BridgeError(
            'INVALID_ARGUMENT',
            'Limited policy "until" must be a valid ISO-8601 timestamp or epoch milliseconds.'
          );
        }
        if (untilMs <= nowMs) {
          throw new BridgeError(
            'INVALID_ARGUMENT',
            'Limited policy "until" timestamp must be in the future.'
          );
        }
        untilIso = getNowIso(untilMs);
      }

      if (remainingReplies === null && untilIso === null) {
        throw new BridgeError(
          'INVALID_ARGUMENT',
          'Limited policy requires positive "maxReplies" and/or a future "until" timestamp.'
        );
      }
    }

    const prev = state.policies[contactId] || {};
    const next = {
      contact_id: contactId,
      mode,
      max_replies: maxReplies,
      remaining_replies: remainingReplies,
      until: untilIso,
      paused: false,
      updated_at: getNowIso(nowMs),
      ...(typeof spec.updatedBy === 'string' && spec.updatedBy.trim()
        ? { updated_by: spec.updatedBy.trim() }
        : typeof spec.updated_by === 'string' && spec.updated_by.trim()
          ? { updated_by: spec.updated_by.trim() }
          : {}),
      ...(typeof spec.note === 'string' && spec.note.trim() ? { note: spec.note.trim() } : {}),
    };

    // Carry or update optional per-contact cap overrides
    const optionalCapFields = [
      ['max_daily_replies', ['maxDailyReplies', 'max_daily_replies'], 1],
      ['max_daily_tokens', ['maxDailyTokens', 'max_daily_tokens'], 1],
      ['min_reply_interval_ms', ['minReplyIntervalMs', 'min_reply_interval_ms'], 0],
      ['max_reply_length', ['maxReplyLength', 'max_reply_length'], 1],
    ];
    for (const [canonical, aliases, minVal] of optionalCapFields) {
      let supplied = undefined;
      for (const a of aliases) {
        if (Object.prototype.hasOwnProperty.call(spec, a)) {
          supplied = spec[a];
          break;
        }
      }
      if (supplied === null) {
        // Explicit null clears per-contact override
      } else if (supplied !== undefined) {
        const num = Number(supplied);
        if (!Number.isInteger(num) || num < minVal) {
          throw new BridgeError(
            'INVALID_ARGUMENT',
            `Per-contact "${canonical}" must be an integer >= ${minVal} (or null to clear).`
          );
        }
        next[canonical] = num;
      } else if (typeof prev[canonical] === 'number') {
        next[canonical] = prev[canonical];
      }
    }

    state.policies[contactId] = next;
    return next;
  }

  /**
   * Set or update per-contact policy (`report-first`, `free-chat`, `limited`, `muted`, `blocked`).
   *
   * @param {string} contactIdInput
   * @param {Record<string, any>} spec
   */
  async function setContactPolicy(contactIdInput, spec = {}) {
    const contactId = typeof contactIdInput === 'string' ? contactIdInput.trim() : '';
    if (!contactId) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'setContactPolicy requires a non-empty "contactId".'
      );
    }

    return withLock(async () => {
      const nowMs = getNowMs();
      const { state } = await loadAndPrepareState(nowMs);
      const updated = applyPolicyToState(state, contactId, spec, nowMs);
      await writePolicyFile(dataDir, state);
      await logAudit(`policy.set.${updated.mode}`, contactId);
      return sanitizePolicyPublic(state, updated);
    });
  }

  /**
   * Retrieve effective policy and current daily usage for a contact ID.
   * Unknown contacts return the default `report-first` policy without mutating disk.
   *
   * @param {string} contactIdInput
   */
  async function getContactPolicy(contactIdInput) {
    const contactId = typeof contactIdInput === 'string' ? contactIdInput.trim() : '';
    if (!contactId) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'getContactPolicy requires a non-empty "contactId".'
      );
    }

    return withLock(async () => {
      const nowMs = getNowMs();
      const { state, dirty } = await loadAndPrepareState(nowMs);
      const pol = getEffectivePolicyRecord(state, contactId);

      // Check time-based limited expiry dynamically
      if (pol.mode === 'limited' && pol.until && nowMs >= Date.parse(pol.until)) {
        pol.mode = 'report-first';
        pol.max_replies = null;
        pol.remaining_replies = null;
        pol.until = null;
        pol.updated_at = getNowIso(nowMs);
        pol.last_expired_reason = 'limited-expired';
        await writePolicyFile(dataDir, state);
        await logAudit('policy.expired', contactId);
      } else if (dirty) {
        await writePolicyFile(dataDir, state);
      }

      return sanitizePolicyPublic(state, pol);
    });
  }

  /**
   * List all persisted per-contact policies, optionally filtered by `mode` or `paused`.
   *
   * @param {{ mode?: string, paused?: boolean }} [filter]
   */
  async function listContactPolicies(filter = {}) {
    return withLock(async () => {
      const nowMs = getNowMs();
      let { state, dirty } = await loadAndPrepareState(nowMs);

      for (const pol of Object.values(state.policies)) {
        if (pol.mode === 'limited' && pol.until && nowMs >= Date.parse(pol.until)) {
          pol.mode = 'report-first';
          pol.max_replies = null;
          pol.remaining_replies = null;
          pol.until = null;
          pol.updated_at = getNowIso(nowMs);
          pol.last_expired_reason = 'limited-expired';
          dirty = true;
        }
      }

      if (dirty) {
        await writePolicyFile(dataDir, state);
      }

      return Object.values(state.policies)
        .filter((pol) => {
          if (filter?.mode && pol.mode !== filter.mode) {
            return false;
          }
          if (filter?.paused !== undefined && Boolean(pol.paused) !== Boolean(filter.paused)) {
            return false;
          }
          return true;
        })
        .map((pol) => sanitizePolicyPublic(state, pol));
    });
  }

  /**
   * Get current token-burn protection budgets and today's global usage summary.
   */
  async function getBudgets() {
    return withLock(async () => {
      const nowMs = getNowMs();
      const { state, dirty } = await loadAndPrepareState(nowMs);
      if (dirty) {
        await writePolicyFile(dataDir, state);
      }
      return {
        budgets: structuredClone(state.budgets),
        usage: {
          day: state.usage.day,
          global_replies: state.usage.global_replies,
          global_tokens: state.usage.global_tokens,
          active_contacts: Object.keys(state.usage.contacts).length,
        },
      };
    });
  }

  /**
   * Update token-burn protection budgets and persist to policy.json (0600).
   *
   * @param {Record<string, any>} patch
   */
  async function setBudgets(patch = {}) {
    return withLock(async () => {
      const nowMs = getNowMs();
      const { state } = await loadAndPrepareState(nowMs);
      state.budgets = normalizeBudgets(patch, state.budgets);
      await writePolicyFile(dataDir, state);
      await logAudit('policy.budgets.update', 'global');
      return {
        budgets: structuredClone(state.budgets),
        usage: {
          day: state.usage.day,
          global_replies: state.usage.global_replies,
          global_tokens: state.usage.global_tokens,
          active_contacts: Object.keys(state.usage.contacts).length,
        },
      };
    });
  }

  /**
   * Execute a normalized owner instruction against a target contact and/or pending report
   * (caller holds mutex lock). Shared between owner chat commands and `approveReport()`.
   */
  async function executeOwnerInstructionInState(state, nowMs, instruction) {
    const {
      kind,
      targetContactId,
      targetReport,
      count,
      until,
      replyText,
      actorId,
    } = instruction;
    const nowIso = getNowIso(nowMs);
    let resultingDraft = null;
    let updatedPolicy = null;

    if (kind === 'approve-once') {
      if (!targetReport || targetReport.status !== 'pending') {
        throw new BridgeError(
          'INVALID_STATE',
          'One-shot approval requires a pending owner report.'
        );
      }

      targetReport.status = 'approved';
      targetReport.resolved_at = nowIso;
      targetReport.resolved_by = actorId;
      targetReport.resolution = { action: 'approve-once', count: 1 };

      if (assistantQueue && targetReport.draft_id) {
        try {
          resultingDraft = await assistantQueue.approveDraft(targetReport.draft_id, {
            approved_by: actorId,
          });
        } catch {
          // Draft may already be approved/handled externally; keep going
        }
      }

      const prev = getEffectivePolicyRecord(state, targetContactId);
      if (prev.mode === 'free-chat') {
        prev.paused = false;
        delete prev.paused_reason;
        delete prev.paused_cap_type;
        delete prev.paused_at;
        prev.updated_at = nowIso;
        state.policies[targetContactId] = prev;
        updatedPolicy = prev;
      } else {
        const baseRemaining =
          prev.mode === 'limited' && typeof prev.remaining_replies === 'number' && prev.remaining_replies > 0
            ? prev.remaining_replies
            : 0;
        updatedPolicy = applyPolicyToState(
          state,
          targetContactId,
          {
            mode: 'limited',
            maxReplies: baseRemaining + 1,
            remainingReplies: baseRemaining + 1,
            until: prev.mode === 'limited' ? prev.until : null,
            updatedBy: actorId,
          },
          nowMs
        );
      }
    } else if (kind === 'approve-n') {
      const n = Number(count);
      if (!Number.isInteger(n) || n <= 0) {
        throw new BridgeError('INVALID_ARGUMENT', 'approve-n requires a positive integer "count".');
      }

      if (targetReport && targetReport.status === 'pending') {
        targetReport.status = 'approved';
        targetReport.resolved_at = nowIso;
        targetReport.resolved_by = actorId;
        targetReport.resolution = { action: 'approve-n', count: n };

        if (assistantQueue && targetReport.draft_id) {
          try {
            resultingDraft = await assistantQueue.approveDraft(targetReport.draft_id, {
              approved_by: actorId,
            });
          } catch {
            // ignore
          }
        }
      }

      updatedPolicy = applyPolicyToState(
        state,
        targetContactId,
        {
          mode: 'limited',
          maxReplies: n,
          remainingReplies: n,
          until: until ?? null,
          updatedBy: actorId,
        },
        nowMs
      );
    } else if (kind === 'free-chat') {
      if (targetReport && targetReport.status === 'pending') {
        targetReport.status = 'approved';
        targetReport.resolved_at = nowIso;
        targetReport.resolved_by = actorId;
        targetReport.resolution = { action: 'free-chat' };

        if (assistantQueue && targetReport.draft_id) {
          try {
            resultingDraft = await assistantQueue.approveDraft(targetReport.draft_id, {
              approved_by: actorId,
            });
          } catch {
            // ignore
          }
        }
      }

      updatedPolicy = applyPolicyToState(
        state,
        targetContactId,
        {
          mode: 'free-chat',
          updatedBy: actorId,
        },
        nowMs
      );
    } else if (kind === 'mute' || kind === 'block') {
      const targetMode = kind === 'mute' ? 'muted' : 'blocked';
      for (const rpt of state.reports) {
        if (rpt.contact_id === targetContactId && rpt.status === 'pending') {
          rpt.status = 'dismissed';
          rpt.resolved_at = nowIso;
          rpt.resolved_by = actorId;
          rpt.resolution = { action: kind };
          if (assistantQueue && rpt.draft_id) {
            try {
              await assistantQueue.rejectDraft(rpt.draft_id);
            } catch {
              // ignore if already handled
            }
          }
        }
      }

      updatedPolicy = applyPolicyToState(
        state,
        targetContactId,
        {
          mode: targetMode,
          updatedBy: actorId,
        },
        nowMs
      );
    } else if (kind === 'custom-reply') {
      if (typeof replyText !== 'string' || !replyText.trim()) {
        throw new BridgeError(
          'INVALID_ARGUMENT',
          'custom-reply instruction requires non-empty "replyText".'
        );
      }
      const trimmedReply = replyText.trim();

      if (assistantQueue) {
        let inboxId = targetReport?.inbox_id ?? null;
        if (!inboxId) {
          const providerName = targetReport?.context_token ? 'ilink' : 'forward';
          const createdInbox = await assistantQueue.createInboxItem({
            provider: providerName,
            text: `[owner custom reply to ${targetContactId}]`,
            from: targetContactId,
            context_token: targetReport?.context_token ?? undefined,
          });
          inboxId = createdInbox.id;
        }

        if (targetReport?.draft_id) {
          try {
            await assistantQueue.rejectDraft(targetReport.draft_id);
          } catch {
            // ignore
          }
        }

        const createdDraft = await assistantQueue.createDraft({
          inbox_id: inboxId,
          text: trimmedReply,
        });
        resultingDraft = await assistantQueue.approveDraft(createdDraft.id, {
          approved_by: actorId,
        });

        if (targetReport) {
          targetReport.inbox_id = inboxId;
          targetReport.draft_id = resultingDraft.id;
        }
      }

      if (targetReport && targetReport.status === 'pending') {
        targetReport.status = 'approved';
        targetReport.resolved_at = nowIso;
        targetReport.resolved_by = actorId;
        targetReport.custom_reply_pending_delivery = true;
        targetReport.resolution = {
          action: 'custom-reply',
          reply_text: trimmedReply,
          reply_length: trimmedReply.length,
          ...(resultingDraft ? { draft_id: resultingDraft.id } : {}),
        };
      }

      const currentPol = getEffectivePolicyRecord(state, targetContactId);
      if (!state.policies[targetContactId]) {
        currentPol.updated_at = nowIso;
        state.policies[targetContactId] = currentPol;
      }
      updatedPolicy = currentPol;
    } else if (kind === 'report-first') {
      updatedPolicy = applyPolicyToState(
        state,
        targetContactId,
        {
          mode: 'report-first',
          updatedBy: actorId,
        },
        nowMs
      );
    } else {
      throw new BridgeError('INVALID_ARGUMENT', `Unsupported owner instruction "${kind}".`);
    }

    await writePolicyFile(dataDir, state);
    await logAudit(
      `owner.command.${kind}`,
      targetReport ? targetReport.id : targetContactId,
      kind === 'custom-reply' ? replyText : undefined
    );

    return {
      report: targetReport ? structuredClone(targetReport) : null,
      policy: sanitizePolicyPublic(state, updatedPolicy),
      draft: resultingDraft ? structuredClone(resultingDraft) : null,
    };
  }

  /**
   * Evaluate an inbound message through the Owner Gate policy layer.
   *
   * @param {object} input
   * @param {string} [input.contactId]
   * @param {string} [input.contact_id]
   * @param {string} [input.from_user_id]
   * @param {string | null} [input.text]
   * @param {string} [input.displayName]
   * @param {string} [input.display_name]
   * @param {string} [input.suggestedReply]
   * @param {string} [input.suggested_reply]
   * @param {string} [input.provider]
   * @param {string | null} [input.contextToken]
   * @param {string | null} [input.context_token]
   * @param {string | number | null} [input.messageId]
   * @param {string | number | null} [input.message_id]
   * @param {string} [input.group]
   */
  async function handleInbound(input = {}) {
    const rawCid = input?.contactId ?? input?.contact_id ?? input?.from_user_id;
    const contactId = typeof rawCid === 'string' ? rawCid.trim() : '';
    if (!contactId) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'handleInbound requires a non-empty "contactId".'
      );
    }

    const text = typeof input?.text === 'string' ? input.text : '';
    const displayName = input?.displayName ?? input?.display_name;
    const suggestedReply = input?.suggestedReply ?? input?.suggested_reply;
    const provider = input?.provider;
    const contextToken = input?.contextToken ?? input?.context_token ?? null;
    const messageId = input?.messageId ?? input?.message_id ?? null;
    const group = input?.group;

    return withLock(async () => {
      const nowMs = getNowMs();
      const nowIso = getNowIso(nowMs);
      const { state, dirty } = await loadAndPrepareState(nowMs);

      // -----------------------------------------------------------------------
      // Branch A: Verified Owner -> messages are ALWAYS commands, NEVER chat.
      // -----------------------------------------------------------------------
      const isOwner = state.owners.some((o) => o.verified && o.contact_id === contactId);
      if (isOwner) {
        const parsedCmd = parseOwnerCommand(text);
        if (!parsedCmd) {
          if (dirty) {
            await writePolicyFile(dataDir, state);
          }
          await logAudit('owner.command.unknown', contactId, text);
          return {
            action: 'owner-command',
            owner_id: contactId,
            executed: false,
            error: 'UNKNOWN_COMMAND',
            message:
              'Unrecognized owner command. Supported: 批准 (approve once), 批准N次 (approve N), 畅聊 (free-chat), 静音 (mute), 拉黑 (block), 回复：<内容> (reply: <text>).',
          };
        }

        // Resolve target report & contact
        let targetReport = null;
        let targetContactId = null;

        if (parsedCmd.target) {
          const byReportId = state.reports.find((r) => r.id === parsedCmd.target);
          if (byReportId) {
            targetReport = byReportId;
            targetContactId = byReportId.contact_id;
          } else {
            targetContactId = parsedCmd.target;
            for (let i = state.reports.length - 1; i >= 0; i -= 1) {
              const r = state.reports[i];
              if (r.contact_id === targetContactId && r.status === 'pending') {
                targetReport = r;
                break;
              }
            }
          }
        } else {
          const pendingReports = state.reports.filter((r) => r.status === 'pending');
          const distinctContacts = [...new Set(pendingReports.map((r) => r.contact_id))];

          if (distinctContacts.length === 0) {
            if (dirty) {
              await writePolicyFile(dataDir, state);
            }
            await logAudit('owner.command.no_pending', contactId);
            return {
              action: 'owner-command',
              owner_id: contactId,
              executed: false,
              command: parsedCmd,
              error: 'NO_PENDING_REPORT',
              message: 'No pending owner report found. Specify a contact ID explicitly.',
            };
          }

          if (distinctContacts.length > 1) {
            if (dirty) {
              await writePolicyFile(dataDir, state);
            }
            await logAudit('owner.command.ambiguous', contactId);
            return {
              action: 'owner-command',
              owner_id: contactId,
              executed: false,
              command: parsedCmd,
              error: 'AMBIGUOUS_TARGET',
              message:
                'Multiple contacts have pending reports. Specify report ID or contact ID explicitly.',
              candidates: distinctContacts,
            };
          }

          targetContactId = distinctContacts[0];
          targetReport = pendingReports[pendingReports.length - 1];
        }

        if (parsedCmd.kind === 'approve-once' && (!targetReport || targetReport.status !== 'pending')) {
          if (dirty) {
            await writePolicyFile(dataDir, state);
          }
          await logAudit('owner.command.no_pending', contactId);
          return {
            action: 'owner-command',
            owner_id: contactId,
            executed: false,
            command: parsedCmd,
            error: 'NO_PENDING_REPORT',
            message: 'One-shot approval requires a pending report for the target contact.',
          };
        }

        const execResult = await executeOwnerInstructionInState(state, nowMs, {
          kind: parsedCmd.kind,
          targetContactId,
          targetReport,
          count: parsedCmd.count,
          replyText: parsedCmd.reply_text,
          actorId: contactId,
        });

        return {
          action: 'owner-command',
          owner_id: contactId,
          executed: true,
          command: {
            ...parsedCmd,
            target_contact_id: targetContactId,
            ...(targetReport ? { report_id: targetReport.id } : {}),
            ...(parsedCmd.kind === 'custom-reply' && execResult.draft
              ? { draft_id: execResult.draft.id }
              : {}),
          },
          report: execResult.report,
          policy: execResult.policy,
          ...(execResult.draft ? { draft: execResult.draft } : {}),
        };
      }

      // -----------------------------------------------------------------------
      // Branch B: Non-owner contact (NEVER parsed as an owner instruction!)
      // -----------------------------------------------------------------------
      const trimmedText = text.trim();

      // Check if non-owner sent an explicit one-time pairing code while pairing records exist
      if (state.pairings.length > 0 && trimmedText.length > 0 && !trimmedText.includes('\n')) {
        const pairMatch =
          trimmedText.match(/^(?:(?:\/pair|pair|配对)\s*[:：]?\s*)(.+)$/i) ||
          trimmedText.match(/^(WXL-[A-Z0-9]{6,32})$/i);

        if (pairMatch) {
          const candidateCode = pairMatch[1].trim();
          try {
            const verifiedOwner = await verifyPairingInState(state, nowMs, {
              contactId,
              code: candidateCode,
              label: typeof displayName === 'string' ? displayName : undefined,
            });
            return {
              action: 'owner-command',
              owner_id: contactId,
              executed: true,
              command: {
                kind: 'pair-confirmed',
                contact_id: contactId,
              },
              owner: verifiedOwner,
            };
          } catch {
            // Invalid or expired pairing attempt: NEVER grant owner privileges;
            // fall through to normal contact policy below (blocked/muted drop, otherwise report).
          }
        }
      }

      let policy = getEffectivePolicyRecord(state, contactId);

      // 1. Blocked or Muted -> drop immediately (zero LLM token spend, zero report spam)
      if (policy.mode === 'blocked') {
        if (dirty) {
          await writePolicyFile(dataDir, state);
        }
        await logAudit('inbound.drop.blocked', contactId, text);
        return {
          action: 'drop',
          reason: 'blocked',
          contact_id: contactId,
          mode: 'blocked',
        };
      }

      if (policy.mode === 'muted') {
        if (dirty) {
          await writePolicyFile(dataDir, state);
        }
        await logAudit('inbound.drop.muted', contactId, text);
        return {
          action: 'drop',
          reason: 'muted',
          contact_id: contactId,
          mode: 'muted',
        };
      }

      // 2. Check limited policy expiration (time or reply count) -> expire back to report-first
      if (policy.mode === 'limited') {
        const timeExpired = Boolean(policy.until && nowMs >= Date.parse(policy.until));
        const countExhausted =
          typeof policy.remaining_replies === 'number' && policy.remaining_replies <= 0;

        if (timeExpired || countExhausted) {
          const expireReason = timeExpired ? 'limited-expired' : 'limited-exhausted';
          policy.mode = 'report-first';
          policy.max_replies = null;
          policy.remaining_replies = null;
          policy.until = null;
          policy.updated_at = nowIso;
          state.policies[contactId] = policy;

          const report = await createOwnerReportInternal(state, {
            contactId,
            displayName,
            text,
            reason: expireReason,
            suggestedReply,
            provider,
            contextToken,
            messageId,
            group,
            nowMs,
          });
          await writePolicyFile(dataDir, state);
          await logAudit('policy.expired', contactId);
          await logAudit('report.create', report.id, text);

          return {
            action: 'report',
            reason: expireReason,
            contact_id: contactId,
            mode: 'report-first',
            report: structuredClone(report),
            remaining: buildRemainingSnapshot(state, policy, contactId),
          };
        }
      }

      // 3. Report-first mode (default for strangers or previously expired limited policy)
      if (policy.mode === 'report-first') {
        const reportReason = policy.last_expired_reason || 'report-first';
        if (policy.last_expired_reason) {
          delete policy.last_expired_reason;
          state.policies[contactId] = policy;
        }

        const report = await createOwnerReportInternal(state, {
          contactId,
          displayName,
          text,
          reason: reportReason,
          suggestedReply,
          provider,
          contextToken,
          messageId,
          group,
          nowMs,
        });
        await writePolicyFile(dataDir, state);
        await logAudit('report.create', report.id, text);

        return {
          action: 'report',
          reason: reportReason,
          contact_id: contactId,
          mode: 'report-first',
          report: structuredClone(report),
          remaining: buildRemainingSnapshot(state, policy, contactId),
        };
      }

      // 4. Free-chat or active Limited mode -> enforce pause state & token-burn protection
      if (policy.paused) {
        const pauseReason = policy.paused_reason || 'cap-exceeded';
        const report = await createOwnerReportInternal(state, {
          contactId,
          displayName,
          text,
          reason: pauseReason,
          capType: policy.paused_cap_type || null,
          suggestedReply,
          provider,
          contextToken,
          messageId,
          group,
          nowMs,
        });
        await writePolicyFile(dataDir, state);
        await logAudit('report.create', report.id, text);

        return {
          action: 'report',
          reason: pauseReason,
          ...(policy.paused_cap_type ? { cap_type: policy.paused_cap_type } : {}),
          contact_id: contactId,
          mode: policy.mode,
          report: structuredClone(report),
          remaining: buildRemainingSnapshot(state, policy, contactId),
        };
      }

      const caps = resolveEffectiveCaps(state, policy);
      const cUsage = getOrCreateContactUsage(state, contactId);
      const inboundTokens = estimateTokens(text);

      let capHitType = null;
      if (cUsage.replies >= caps.max_daily_replies) {
        capHitType = 'contact_daily_replies';
      } else if (state.usage.global_replies >= caps.max_global_daily_replies) {
        capHitType = 'global_daily_replies';
      } else if (cUsage.tokens + inboundTokens > caps.max_daily_tokens) {
        capHitType = 'contact_daily_tokens';
      } else if (state.usage.global_tokens + inboundTokens > caps.max_global_daily_tokens) {
        capHitType = 'global_daily_tokens';
      }

      if (capHitType) {
        policy.paused = true;
        policy.paused_reason = 'cap-exceeded';
        policy.paused_cap_type = capHitType;
        policy.paused_at = nowIso;
        policy.updated_at = nowIso;
        state.policies[contactId] = policy;

        const report = await createOwnerReportInternal(state, {
          contactId,
          displayName,
          text,
          reason: 'cap-exceeded',
          capType: capHitType,
          suggestedReply,
          provider,
          contextToken,
          messageId,
          group,
          nowMs,
        });
        await writePolicyFile(dataDir, state);
        await logAudit('policy.cap_exceeded', contactId);
        await logAudit('report.create', report.id, text);

        return {
          action: 'report',
          reason: 'cap-exceeded',
          cap_type: capHitType,
          contact_id: contactId,
          mode: policy.mode,
          report: structuredClone(report),
          remaining: buildRemainingSnapshot(state, policy, contactId),
        };
      }

      // Per-contact minimum interval between replies
      if (
        caps.min_reply_interval_ms > 0 &&
        cUsage.last_reply_at_ms > 0 &&
        nowMs - cUsage.last_reply_at_ms < caps.min_reply_interval_ms
      ) {
        const retryAfterMs = caps.min_reply_interval_ms - (nowMs - cUsage.last_reply_at_ms);
        if (dirty) {
          await writePolicyFile(dataDir, state);
        }
        await logAudit('inbound.drop.min_interval', contactId, text);
        return {
          action: 'drop',
          reason: 'min-interval',
          retry_after_ms: retryAfterMs,
          contact_id: contactId,
          mode: policy.mode,
          remaining: buildRemainingSnapshot(state, policy, contactId),
        };
      }

      // Account inbound token budget and permit reply
      cUsage.tokens += inboundTokens;
      cUsage.last_inbound_at_ms = nowMs;
      state.usage.global_tokens += inboundTokens;
      await writePolicyFile(dataDir, state);
      await logAudit('inbound.reply_allowed', contactId, text);

      return {
        action: 'reply-allowed',
        contact_id: contactId,
        mode: policy.mode,
        remaining: buildRemainingSnapshot(state, policy, contactId),
      };
    });
  }

  /**
   * Gate and record an actual outbound reply to a contact:
   *   - Blocks replies to `blocked` contacts or unapproved `report-first` contacts
   *   - Enforces `max_reply_length` (`truncate` or `reject` with owner report)
   *   - Enforces `min_reply_interval_ms` per contact
   *   - Enforces per-contact and global daily reply & token budgets (pausing contact + creating report on cap hit)
   *   - Decrements `limited` reply count per actual reply and expires back to `report-first` when reaching 0
   *
   * @param {object} input
   * @param {string} [input.contactId]
   * @param {string} [input.contact_id]
   * @param {string} input.text
   * @param {string} [input.reportId]
   * @param {string} [input.report_id]
   * @param {'truncate' | 'reject'} [input.onTooLong]
   * @param {'truncate' | 'reject'} [input.on_too_long]
   */
  async function recordReply(input = {}) {
    const rawCid = input?.contactId ?? input?.contact_id;
    const contactId = typeof rawCid === 'string' ? rawCid.trim() : '';
    if (!contactId) {
      throw new BridgeError('INVALID_ARGUMENT', 'recordReply requires a non-empty "contactId".');
    }
    const rawText = input?.text;
    if (typeof rawText !== 'string' || rawText.length === 0) {
      throw new BridgeError(
        'INVALID_ARGUMENT',
        'recordReply requires a non-empty string "text".'
      );
    }
    const reportId = input?.reportId ?? input?.report_id ?? null;
    const overrideTooLong = input?.onTooLong ?? input?.on_too_long;

    return withLock(async () => {
      const nowMs = getNowMs();
      const nowIso = getNowIso(nowMs);
      const { state } = await loadAndPrepareState(nowMs);

      const policy = getEffectivePolicyRecord(state, contactId);

      if (policy.mode === 'blocked') {
        await logAudit('reply.blocked', contactId, rawText);
        return {
          allowed: false,
          action: 'drop',
          reason: 'blocked',
          contact_id: contactId,
        };
      }

      // Check whether this reply is delivering an owner-authored custom-reply on an approved report
      let customReplyReport = null;
      for (let i = state.reports.length - 1; i >= 0; i -= 1) {
        const r = state.reports[i];
        if (
          r.contact_id === contactId &&
          r.custom_reply_pending_delivery &&
          (!reportId || r.id === reportId)
        ) {
          customReplyReport = r;
          break;
        }
      }

      // Check limited time/count expiration before sending
      if (policy.mode === 'limited' && !customReplyReport) {
        const timeExpired = Boolean(policy.until && nowMs >= Date.parse(policy.until));
        const countExhausted =
          typeof policy.remaining_replies === 'number' && policy.remaining_replies <= 0;
        if (timeExpired || countExhausted) {
          const expireReason = timeExpired ? 'limited-expired' : 'limited-exhausted';
          policy.mode = 'report-first';
          policy.max_replies = null;
          policy.remaining_replies = null;
          policy.until = null;
          policy.updated_at = nowIso;
          state.policies[contactId] = policy;

          const report = await createOwnerReportInternal(state, {
            contactId,
            text: rawText,
            reason: expireReason,
            nowMs,
            createQueueEntry: false,
          });
          await writePolicyFile(dataDir, state);
          await logAudit('policy.expired', contactId);
          return {
            allowed: false,
            action: 'report',
            reason: expireReason,
            contact_id: contactId,
            report: structuredClone(report),
          };
        }
      }

      if ((policy.mode === 'report-first' || policy.mode === 'muted') && !customReplyReport) {
        const report = await createOwnerReportInternal(state, {
          contactId,
          text: '[outbound reply blocked: contact requires owner approval]',
          suggestedReply: rawText,
          reason: 'report-first',
          nowMs,
        });
        await writePolicyFile(dataDir, state);
        await logAudit('reply.approval_required', report.id, rawText);
        return {
          allowed: false,
          action: 'report',
          reason: 'report-first',
          contact_id: contactId,
          report: structuredClone(report),
        };
      }

      if (policy.paused && !customReplyReport) {
        const report = await createOwnerReportInternal(state, {
          contactId,
          text: '[outbound reply blocked: contact paused due to cap-exceeded]',
          suggestedReply: rawText,
          reason: 'cap-exceeded',
          capType: policy.paused_cap_type || null,
          nowMs,
        });
        await writePolicyFile(dataDir, state);
        await logAudit('reply.cap_exceeded', report.id, rawText);
        return {
          allowed: false,
          action: 'report',
          reason: 'cap-exceeded',
          contact_id: contactId,
          report: structuredClone(report),
        };
      }

      const caps = resolveEffectiveCaps(state, policy);
      const cUsage = getOrCreateContactUsage(state, contactId);

      // 1. Minimum reply interval per contact
      if (
        caps.min_reply_interval_ms > 0 &&
        cUsage.last_reply_at_ms > 0 &&
        nowMs - cUsage.last_reply_at_ms < caps.min_reply_interval_ms
      ) {
        const retryAfterMs = caps.min_reply_interval_ms - (nowMs - cUsage.last_reply_at_ms);
        await logAudit('reply.min_interval', contactId, rawText);
        return {
          allowed: false,
          action: 'drop',
          reason: 'min-interval',
          retry_after_ms: retryAfterMs,
          contact_id: contactId,
        };
      }

      // 2. Max reply length enforcement (truncate or reject with report)
      const chars = Array.from(rawText);
      const originalLength = chars.length;
      let finalText = rawText;
      let truncated = false;
      const lengthAction =
        overrideTooLong === 'truncate' || overrideTooLong === 'reject'
          ? overrideTooLong
          : caps.max_reply_length_action;

      if (originalLength > caps.max_reply_length) {
        if (lengthAction === 'reject') {
          const report = await createOwnerReportInternal(state, {
            contactId,
            text: `[outbound reply rejected: length ${originalLength} exceeds max_reply_length ${caps.max_reply_length}]`,
            suggestedReply: rawText,
            reason: 'reply-too-long',
            nowMs,
          });
          await writePolicyFile(dataDir, state);
          await logAudit('reply.too_long_rejected', report.id, rawText);
          return {
            allowed: false,
            action: 'report',
            reason: 'reply-too-long',
            contact_id: contactId,
            original_length: originalLength,
            max_reply_length: caps.max_reply_length,
            report: structuredClone(report),
          };
        }

        // Truncate within max_reply_length code points
        if (caps.max_reply_length >= 2) {
          finalText = `${chars.slice(0, caps.max_reply_length - 1).join('')}…`;
        } else {
          finalText = chars.slice(0, caps.max_reply_length).join('');
        }
        truncated = true;
      }

      // 3. Daily reply & token caps
      const replyTokens = estimateTokens(finalText);
      let capHitType = null;
      if (cUsage.replies + 1 > caps.max_daily_replies) {
        capHitType = 'contact_daily_replies';
      } else if (state.usage.global_replies + 1 > caps.max_global_daily_replies) {
        capHitType = 'global_daily_replies';
      } else if (cUsage.tokens + replyTokens > caps.max_daily_tokens) {
        capHitType = 'contact_daily_tokens';
      } else if (state.usage.global_tokens + replyTokens > caps.max_global_daily_tokens) {
        capHitType = 'global_daily_tokens';
      }

      if (capHitType) {
        policy.paused = true;
        policy.paused_reason = 'cap-exceeded';
        policy.paused_cap_type = capHitType;
        policy.paused_at = nowIso;
        policy.updated_at = nowIso;
        state.policies[contactId] = policy;

        const report = await createOwnerReportInternal(state, {
          contactId,
          text: `[outbound reply blocked: ${capHitType}]`,
          suggestedReply: finalText,
          reason: 'cap-exceeded',
          capType: capHitType,
          nowMs,
        });
        await writePolicyFile(dataDir, state);
        await logAudit('policy.cap_exceeded', contactId);
        await logAudit('report.create', report.id, finalText);

        return {
          allowed: false,
          action: 'report',
          reason: 'cap-exceeded',
          cap_type: capHitType,
          contact_id: contactId,
          report: structuredClone(report),
          remaining: buildRemainingSnapshot(state, policy, contactId),
        };
      }

      // 4. Commit reply usage and decrement limited count if applicable
      cUsage.replies += 1;
      cUsage.tokens += replyTokens;
      cUsage.last_reply_at_ms = nowMs;
      state.usage.global_replies += 1;
      state.usage.global_tokens += replyTokens;

      if (customReplyReport) {
        customReplyReport.custom_reply_pending_delivery = false;
      } else if (policy.mode === 'limited' && typeof policy.remaining_replies === 'number') {
        policy.remaining_replies -= 1;
        policy.updated_at = nowIso;
        if (policy.remaining_replies <= 0) {
          policy.mode = 'report-first';
          policy.max_replies = null;
          policy.remaining_replies = null;
          policy.until = null;
          policy.last_expired_reason = 'limited-exhausted';
          await logAudit('policy.expired', contactId);
        }
        state.policies[contactId] = policy;
      }

      await writePolicyFile(dataDir, state);
      await logAudit('reply.recorded', contactId, finalText);

      return {
        allowed: true,
        contact_id: contactId,
        text: finalText,
        truncated,
        original_length: originalLength,
        mode_after: policy.mode,
        remaining: buildRemainingSnapshot(state, policy, contactId),
      };
    });
  }

  /**
   * List owner reports, optionally filtered by `status` or `contactId`.
   *
   * @param {{ status?: string, contactId?: string, contact_id?: string }} [filter]
   */
  async function listReports(filter = {}) {
    return withLock(async () => {
      const nowMs = getNowMs();
      const { state, dirty } = await loadAndPrepareState(nowMs);
      if (dirty) {
        await writePolicyFile(dataDir, state);
      }
      const filterCid = filter?.contactId ?? filter?.contact_id;
      return state.reports
        .filter((r) => {
          if (filter?.status && r.status !== filter.status) {
            return false;
          }
          if (filterCid && r.contact_id !== filterCid) {
            return false;
          }
          return true;
        })
        .map((r) => {
          const copy = structuredClone(r);
          delete copy.custom_reply_pending_delivery;
          return copy;
        });
    });
  }

  /**
   * Structured API equivalent to approve or resolve a pending owner report.
   *
   * @param {string} reportIdInput
   * @param {{
   *   action?: 'approve-once' | 'approve-n' | 'free-chat' | 'mute' | 'block' | 'custom-reply',
   *   count?: number,
   *   replies?: number,
   *   until?: string | number,
   *   replyText?: string,
   *   reply_text?: string,
   *   approvedBy?: string,
   *   approved_by?: string
   * }} [options]
   */
  async function approveReport(reportIdInput, options = {}) {
    const reportId = typeof reportIdInput === 'string' ? reportIdInput.trim() : '';
    if (!reportId) {
      throw new BridgeError('INVALID_ARGUMENT', 'approveReport requires a non-empty report "id".');
    }

    return withLock(async () => {
      const nowMs = getNowMs();
      const { state } = await loadAndPrepareState(nowMs);
      const report = state.reports.find((r) => r.id === reportId);
      if (!report) {
        throw new BridgeError('NOT_FOUND', `Owner report not found: "${redactSecrets(reportId)}".`);
      }
      if (report.status !== 'pending') {
        throw new BridgeError(
          'INVALID_STATE',
          `Owner report "${redactSecrets(reportId)}" has already been ${report.status}.`
        );
      }

      const replyText = options?.replyText ?? options?.reply_text;
      const count = options?.count ?? options?.replies;
      let kind = options?.action;
      if (!kind) {
        if (typeof replyText === 'string' && replyText.trim().length > 0) {
          kind = 'custom-reply';
        } else if (typeof count === 'number' && count > 1) {
          kind = 'approve-n';
        } else {
          kind = 'approve-once';
        }
      }

      const actorId =
        (typeof options?.approvedBy === 'string' && options.approvedBy.trim()) ||
        (typeof options?.approved_by === 'string' && options.approved_by.trim()) ||
        'owner';

      return executeOwnerInstructionInState(state, nowMs, {
        kind,
        targetContactId: report.contact_id,
        targetReport: report,
        count,
        until: options?.until,
        replyText,
        actorId,
      });
    });
  }

  /**
   * Dismiss a pending report without changing the contact's policy mode.
   *
   * @param {string} reportIdInput
   * @param {{ dismissedBy?: string, dismissed_by?: string }} [options]
   */
  async function dismissReport(reportIdInput, options = {}) {
    const reportId = typeof reportIdInput === 'string' ? reportIdInput.trim() : '';
    if (!reportId) {
      throw new BridgeError('INVALID_ARGUMENT', 'dismissReport requires a non-empty report "id".');
    }

    return withLock(async () => {
      const nowMs = getNowMs();
      const nowIso = getNowIso(nowMs);
      const { state } = await loadAndPrepareState(nowMs);
      const report = state.reports.find((r) => r.id === reportId);
      if (!report) {
        throw new BridgeError('NOT_FOUND', `Owner report not found: "${redactSecrets(reportId)}".`);
      }
      if (report.status !== 'pending') {
        throw new BridgeError(
          'INVALID_STATE',
          `Owner report "${redactSecrets(reportId)}" has already been ${report.status}.`
        );
      }

      const actorId =
        (typeof options?.dismissedBy === 'string' && options.dismissedBy.trim()) ||
        (typeof options?.dismissed_by === 'string' && options.dismissed_by.trim()) ||
        'owner';

      report.status = 'dismissed';
      report.resolved_at = nowIso;
      report.resolved_by = actorId;
      report.resolution = { action: 'dismiss' };

      if (assistantQueue && report.draft_id) {
        try {
          await assistantQueue.rejectDraft(report.draft_id);
        } catch {
          // ignore
        }
      }

      await writePolicyFile(dataDir, state);
      await logAudit('report.dismiss', report.id);
      return structuredClone(report);
    });
  }

  return {
    startOwnerPairing,
    verifyOwnerPairing,
    addVerifiedOwner,
    verifyOwner: addVerifiedOwner,
    removeOwner,
    listOwners,
    isVerifiedOwner,
    getContactPolicy,
    getPolicy: getContactPolicy,
    setContactPolicy,
    setPolicy: setContactPolicy,
    listContactPolicies,
    listPolicies: listContactPolicies,
    getBudgets,
    setBudgets,
    handleInbound,
    recordReply,
    listReports,
    approveReport,
    dismissReport,
  };
}
