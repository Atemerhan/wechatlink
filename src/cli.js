#!/usr/bin/env node
/**
 * WeChatLink (wechatlink) — WeChat for Agents — Command Line Interface
 *
 * Module A (Tencent iLink / ClawBot Bot Channel — QR scan only):
 *   init (alias: start)  One-command QR login + echo self-test
 *   doctor               Environment, state, and optional network diagnostics
 *   status               Print redacted session status JSON
 *   poll                 Poll inbound bot messages once and print normalized JSON
 *   logout               Remove locally persisted bot token and state
 *
 * Module B (Safe Personal-Account Assistant & Official WeCom):
 *   inbox add            Add a forwarded/pasted message to the local inbox queue
 *   inbox list           List local inbox items
 *   draft create         Create a pending reply draft for an inbox item
 *   draft list           List drafts in the approval queue
 *   draft approve <id>   Approve a draft reply
 *   draft reject <id>    Reject a draft reply
 *   draft copy <id>      Print approved copy-ready text + manual-send note
 *   wecom check          Validate WeCom config (redacted, supports --skip-network)
 *   wecom send           Send an approved draft via official WeCom API
 *
 * Agent Interfaces & Adapters:
 *   mcp                  Start MCP stdio server (JSON-RPC 2.0)
 *   gateway              Start Bearer-authenticated local HTTP gateway
 *   webhook              Poll bot messages and forward to an HTTP webhook URL
 *   exec                 Poll bot messages and pipe each to a local command/script
 *   help / --help        Show usage and quickstart
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ADAPTER_TIMEOUT_MS,
  createCommandAdapter,
  createWebhookAdapter,
  runAdapterOnce,
} from './adapters.js';
import {
  DEFAULT_GATEWAY_HOST,
  DEFAULT_GATEWAY_PORT,
  startGatewayServer,
} from './gateway.js';
import { MANUAL_SEND_NOTE, createBridge, redactSecrets } from './index.js';
import { startMcpServer } from './mcp.js';

const HELP_TEXT = `WeChatLink (wechatlink) — WeChat for Agents
Unified WeChat iLink/ClawBot Bot Channel + Safe Assistant, Official WeCom, MCP & HTTP Gateway

Safety scope:
  - Module A (iLink/ClawBot): QR scan login only (NEVER asks for a WeChat password);
    talks only inside your dedicated WeChat bot contact conversation.
  - Module B (Assistant & WeCom): NO personal-account hooking, protocol simulation, or UI
    automation. Personal-account replies use forward -> draft -> approve -> manual copy-send;
    enterprise sends use official WeCom APIs and require an explicit approved draft.
  - Secrets (bot_token, WECOM_CORP_SECRET, webhook keys, WECHATLINK_API_KEY) are redacted everywhere.

Quickstart (one command):
  node src/cli.js init

Usage:
  wechatlink <command> [subcommand] [options]

Module A Commands (iLink / ClawBot Bot Channel):
  init, start                    QR login + automatic "收到：<text>" echo self-test
  doctor [--skip-network]        Diagnose Node version, local session state, and network
  status                         Print redacted login & cursor status as JSON
  poll                           Poll new inbound bot messages once and print normalized JSON
  logout                         Delete local bot token and session state

Module B Commands (Forward + Draft + Approval Queue & Official WeCom):
  inbox add --text "..." [--from X] [--group Y] [--provider forward|wecom]
                                 Create a local inbox item (default provider: forward)
  inbox list [--provider X] [--status Y]
                                 List inbox items in local queue.json
  draft create --inbox <id> --text "..."
                                 Create a pending draft reply for an inbox item
  draft list [--inbox <id>] [--status Y]
                                 List drafts in the approval queue
  draft approve <id> [--by X]    Record human approval for draft <id>
  draft reject <id>              Reject draft <id>
  draft copy <id>                Print copy-ready text + manual-send note (requires approval)
  wecom check [--skip-network]   Validate WECOM_* configuration (redacted)
  wecom send --draft <id>        Send approved draft <id> via official WeCom webhook/app API

Owner Gate Commands (Owner Identity, Contact Policies, Budgets & Reports):
  owner pair [start] [--contact <id>] [--ttl-ms <ms>] [--label <name>]
                                 Generate a single-use, short-expiry owner pairing code
  owner verify [<id>] [--contact <id>] [--code <code>] [--label <name>]
                                 Verify owner via pairing code (--code) or explicit CLI setup
  owner pair verify --contact <id> --code <code> [--label <name>]
                                 Verify owner using a one-time pairing code
  owner remove <id>              Remove a verified owner contact ID
  owner list                     List verified owner contact IDs
  policy list [--mode <mode>]    List per-contact policies in local policy.json
  policy get <contact_id>        Inspect effective policy and daily usage for a contact
  policy set --contact <id> --mode <report-first|free-chat|limited|muted|blocked> [--replies <N>] [--until <iso>]
                                 Set per-contact policy mode and optional limited bounds
  policy budgets [options]       Inspect or update token-burn protection caps
  reports list [--status <pending|approved|dismissed>] [--contact <id>]
                                 List owner reports (pending stranger/cap notifications)
  reports approve <report_id> [--action <approve-once|approve-n|free-chat|mute|block|custom-reply>] [--replies <N>] [--text "..."] [--by <owner>]
                                 Approve or resolve a pending owner report
  reports dismiss <report_id>    Dismiss a pending owner report

Agent Integration & Adapters:
  mcp                            Start MCP stdio server (JSON-RPC 2.0, Module A + B tools)
  gateway [--port 8787] [--host 127.0.0.1] [--api-key <key>]
                                 Start Bearer-authenticated JSON HTTP gateway (WECHATLINK_API_KEY)
  webhook --url <url> [--header "Name: Value"] [--once]
                                 Poll bot messages, POST to webhook, and send replies back
  exec [--once] -- <command> [args...]
                                 Poll bot messages, pass JSON on stdin + env vars, reply with stdout
  help                           Show this help message

Options:
  --base-url <url>               Override iLink base URL (or WECHATLINK_BASE_URL / WECHAT_BRIDGE_BASE_URL)
  --data-dir <dir>               Override data dir (or WECHATLINK_DATA_DIR / WECHAT_BRIDGE_DATA_DIR; default ~/.wechatlink)
  --poll-interval-ms <ms>        Polling interval for init / webhook / exec (default: 2000)
  --timeout-ms <ms>              Timeout for init QR confirm (default: 180000) or webhook/exec (default: 30000)
  --echo-timeout-ms <ms>         Echo self-test timeout for init (default: 120000; 0 skips)
  --no-echo                      Skip the echo self-test after QR login
  --skip-network                 Skip remote reachability probe in doctor / wecom check
  --text <text>                  Message or draft text for inbox add / draft create
  --from <sender>                Optional sender label for inbox add
  --group <group>                Optional group name for inbox add
  --provider <name>              Provider name for inbox add / inbox list (default: forward)
  --inbox <inbox_id>             Target inbox ID for draft create / draft list
  --draft <draft_id>             Target approved draft ID for wecom send
  --status <status>              Filter status for inbox list / draft list
  --by, --approved-by <actor>    Optional approver identifier for draft approve
  --port <port>                  HTTP gateway port (default: 8787)
  --host <host>                  HTTP gateway bind address (default: 127.0.0.1)
  --api-key <key>                HTTP gateway API key (or WECHATLINK_API_KEY)
  --allow-no-auth-localhost      Explicitly allow unauthenticated HTTP gateway on localhost for dev only
  --url <url>                    Target HTTP(S) endpoint for "wechatlink webhook"
  --header <Name: Value>         Extra HTTP header for "wechatlink webhook" (repeatable)
  --once                         Run a single poll-reply cycle for "webhook" or "exec" then exit
  --owner-gate                   Enforce Owner Gate policy on "webhook" or "exec" poll-reply cycles
  --contact <contact_id>         Target contact ID for owner / policy / reports commands
  --code <pairing_code>          One-time pairing code for "owner verify"
  --ttl-ms <ms>                  Pairing code expiry in ms for "owner pair" (default: 300000)
  --label <label>                Optional human label for verified owner (never used for auth)
  --mode <mode>                  Policy mode: report-first | free-chat | limited | muted | blocked
  --replies <N>                  Allowed reply count N for limited policy or approve-n
  --until <iso>                  ISO-8601 expiry timestamp for limited policy
  --note <text>                  Optional policy note for "policy set"
  --action <kind>                Resolution action for "reports approve"
  --daily-replies <N>            Per-contact daily reply cap for "policy budgets"
  --daily-tokens <N>             Per-contact daily char/token budget for "policy budgets"
  --global-daily-replies <N>     Global daily reply cap for "policy budgets"
  --global-daily-tokens <N>      Global daily char/token budget for "policy budgets"
  --min-interval-ms <ms>         Minimum interval between replies per contact for "policy budgets"
  --max-reply-length <N>         Maximum reply character length for "policy budgets"
  --max-reply-action <mode>      Action when exceeding max reply length: truncate | reject
  -h, --help                     Show this help message
`;

/**
 * Sleep helper for polling loops with optional abort support.
 *
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
function sleep(ms, signal = undefined) {
  if (signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      resolve();
    }
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Wait until SIGINT, SIGTERM, or an optional AbortSignal fires.
 *
 * @param {AbortSignal} [externalSignal]
 */
function createShutdownController(externalSignal = undefined) {
  const controller = new AbortController();

  const trigger = () => {
    if (!controller.signal.aborted) {
      controller.abort();
    }
  };

  process.once('SIGINT', trigger);
  process.once('SIGTERM', trigger);
  if (externalSignal) {
    if (externalSignal.aborted) {
      trigger();
    } else {
      externalSignal.addEventListener('abort', trigger, { once: true });
    }
  }

  function cleanup() {
    process.removeListener('SIGINT', trigger);
    process.removeListener('SIGTERM', trigger);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', trigger);
    }
  }

  return {
    signal: controller.signal,
    cleanup,
    waitForStop: () =>
      controller.signal.aborted
        ? Promise.resolve()
        : new Promise((resolve) => {
            controller.signal.addEventListener('abort', () => resolve(), { once: true });
          }),
  };
}

/**
 * Parse CLI arguments without external dependencies.
 * Everything after `--` is captured verbatim into `afterDoubleDash` (used by `wechatlink exec -- <cmd> [args...]`).
 *
 * @param {string[]} argv
 */
export function parseCliArgs(argv) {
  const positionals = [];
  const afterDoubleDash = [];
  const flags = {
    baseUrl: undefined,
    dataDir: undefined,
    pollIntervalMs: 2000,
    timeoutMs: undefined,
    echoTimeoutMs: 120000,
    noEcho: false,
    skipNetwork: false,
    text: undefined,
    from: undefined,
    group: undefined,
    provider: undefined,
    inbox: undefined,
    draft: undefined,
    status: undefined,
    approvedBy: undefined,
    port: DEFAULT_GATEWAY_PORT,
    host: DEFAULT_GATEWAY_HOST,
    apiKey: undefined,
    allowNoAuthLocalhost: false,
    url: undefined,
    headers: [],
    once: false,
    ownerGate: false,
    contact: undefined,
    code: undefined,
    ttlMs: undefined,
    label: undefined,
    mode: undefined,
    replies: undefined,
    until: undefined,
    note: undefined,
    action: undefined,
    dailyReplies: undefined,
    dailyTokens: undefined,
    globalDailyReplies: undefined,
    globalDailyTokens: undefined,
    minIntervalMs: undefined,
    maxReplyLength: undefined,
    maxReplyAction: undefined,
    help: false,
    unknown: [],
    missingValue: [],
  };

  function readFlagValue(arg, prefix, currentIndex) {
    if (arg.includes('=')) {
      return { value: arg.slice(prefix.length + 1), nextIndex: currentIndex };
    }
    if (currentIndex + 1 >= argv.length) {
      flags.missingValue.push(prefix);
      return { value: undefined, nextIndex: currentIndex };
    }
    return { value: argv[currentIndex + 1], nextIndex: currentIndex + 1 };
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      afterDoubleDash.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
    } else if (arg === '--no-echo') {
      flags.noEcho = true;
    } else if (arg === '--skip-network') {
      flags.skipNetwork = true;
    } else if (arg === '--allow-no-auth-localhost') {
      flags.allowNoAuthLocalhost = true;
    } else if (arg === '--once') {
      flags.once = true;
    } else if (arg === '--owner-gate') {
      flags.ownerGate = true;
    } else if (arg === '--contact' || arg.startsWith('--contact=')) {
      const r = readFlagValue(arg, '--contact', i);
      flags.contact = r.value;
      i = r.nextIndex;
    } else if (arg === '--code' || arg.startsWith('--code=')) {
      const r = readFlagValue(arg, '--code', i);
      flags.code = r.value;
      i = r.nextIndex;
    } else if (arg === '--ttl-ms' || arg.startsWith('--ttl-ms=')) {
      const r = readFlagValue(arg, '--ttl-ms', i);
      flags.ttlMs = Number(r.value);
      i = r.nextIndex;
    } else if (arg === '--label' || arg.startsWith('--label=')) {
      const r = readFlagValue(arg, '--label', i);
      flags.label = r.value;
      i = r.nextIndex;
    } else if (arg === '--mode' || arg.startsWith('--mode=')) {
      const r = readFlagValue(arg, '--mode', i);
      flags.mode = r.value;
      i = r.nextIndex;
    } else if (arg === '--replies' || arg.startsWith('--replies=')) {
      const r = readFlagValue(arg, '--replies', i);
      flags.replies = Number(r.value);
      i = r.nextIndex;
    } else if (arg === '--count' || arg.startsWith('--count=')) {
      const r = readFlagValue(arg, '--count', i);
      flags.replies = Number(r.value);
      i = r.nextIndex;
    } else if (arg === '--until' || arg.startsWith('--until=')) {
      const r = readFlagValue(arg, '--until', i);
      flags.until = r.value;
      i = r.nextIndex;
    } else if (arg === '--note' || arg.startsWith('--note=')) {
      const r = readFlagValue(arg, '--note', i);
      flags.note = r.value;
      i = r.nextIndex;
    } else if (arg === '--action' || arg.startsWith('--action=')) {
      const r = readFlagValue(arg, '--action', i);
      flags.action = r.value;
      i = r.nextIndex;
    } else if (arg === '--daily-replies' || arg.startsWith('--daily-replies=')) {
      const r = readFlagValue(arg, '--daily-replies', i);
      flags.dailyReplies = Number(r.value);
      i = r.nextIndex;
    } else if (arg === '--daily-tokens' || arg.startsWith('--daily-tokens=')) {
      const r = readFlagValue(arg, '--daily-tokens', i);
      flags.dailyTokens = Number(r.value);
      i = r.nextIndex;
    } else if (arg === '--global-daily-replies' || arg.startsWith('--global-daily-replies=')) {
      const r = readFlagValue(arg, '--global-daily-replies', i);
      flags.globalDailyReplies = Number(r.value);
      i = r.nextIndex;
    } else if (arg === '--global-daily-tokens' || arg.startsWith('--global-daily-tokens=')) {
      const r = readFlagValue(arg, '--global-daily-tokens', i);
      flags.globalDailyTokens = Number(r.value);
      i = r.nextIndex;
    } else if (arg === '--min-interval-ms' || arg.startsWith('--min-interval-ms=')) {
      const r = readFlagValue(arg, '--min-interval-ms', i);
      flags.minIntervalMs = Number(r.value);
      i = r.nextIndex;
    } else if (arg === '--max-reply-length' || arg.startsWith('--max-reply-length=')) {
      const r = readFlagValue(arg, '--max-reply-length', i);
      flags.maxReplyLength = Number(r.value);
      i = r.nextIndex;
    } else if (arg === '--max-reply-action' || arg.startsWith('--max-reply-action=')) {
      const r = readFlagValue(arg, '--max-reply-action', i);
      flags.maxReplyAction = r.value;
      i = r.nextIndex;
    } else if (arg === '--base-url' || arg.startsWith('--base-url=')) {
      const r = readFlagValue(arg, '--base-url', i);
      flags.baseUrl = r.value;
      i = r.nextIndex;
    } else if (arg === '--data-dir' || arg.startsWith('--data-dir=')) {
      const r = readFlagValue(arg, '--data-dir', i);
      flags.dataDir = r.value;
      i = r.nextIndex;
    } else if (arg === '--poll-interval-ms' || arg.startsWith('--poll-interval-ms=')) {
      const r = readFlagValue(arg, '--poll-interval-ms', i);
      flags.pollIntervalMs = Number.parseInt(String(r.value), 10);
      i = r.nextIndex;
    } else if (arg === '--timeout-ms' || arg.startsWith('--timeout-ms=')) {
      const r = readFlagValue(arg, '--timeout-ms', i);
      flags.timeoutMs = Number.parseInt(String(r.value), 10);
      i = r.nextIndex;
    } else if (arg === '--echo-timeout-ms' || arg.startsWith('--echo-timeout-ms=')) {
      const r = readFlagValue(arg, '--echo-timeout-ms', i);
      flags.echoTimeoutMs = Number.parseInt(String(r.value), 10);
      i = r.nextIndex;
    } else if (arg === '--text' || arg.startsWith('--text=')) {
      const r = readFlagValue(arg, '--text', i);
      flags.text = r.value;
      i = r.nextIndex;
    } else if (arg === '--from' || arg.startsWith('--from=')) {
      const r = readFlagValue(arg, '--from', i);
      flags.from = r.value;
      i = r.nextIndex;
    } else if (arg === '--group' || arg.startsWith('--group=')) {
      const r = readFlagValue(arg, '--group', i);
      flags.group = r.value;
      i = r.nextIndex;
    } else if (arg === '--provider' || arg.startsWith('--provider=')) {
      const r = readFlagValue(arg, '--provider', i);
      flags.provider = r.value;
      i = r.nextIndex;
    } else if (arg === '--inbox' || arg.startsWith('--inbox=')) {
      const r = readFlagValue(arg, '--inbox', i);
      flags.inbox = r.value;
      i = r.nextIndex;
    } else if (arg === '--draft' || arg.startsWith('--draft=')) {
      const r = readFlagValue(arg, '--draft', i);
      flags.draft = r.value;
      i = r.nextIndex;
    } else if (arg === '--status' || arg.startsWith('--status=')) {
      const r = readFlagValue(arg, '--status', i);
      flags.status = r.value;
      i = r.nextIndex;
    } else if (arg === '--by' || arg.startsWith('--by=')) {
      const r = readFlagValue(arg, '--by', i);
      flags.approvedBy = r.value;
      i = r.nextIndex;
    } else if (arg === '--approved-by' || arg.startsWith('--approved-by=')) {
      const r = readFlagValue(arg, '--approved-by', i);
      flags.approvedBy = r.value;
      i = r.nextIndex;
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const r = readFlagValue(arg, '--port', i);
      flags.port = Number.parseInt(String(r.value), 10);
      i = r.nextIndex;
    } else if (arg === '--host' || arg.startsWith('--host=')) {
      const r = readFlagValue(arg, '--host', i);
      flags.host = r.value;
      i = r.nextIndex;
    } else if (arg === '--api-key' || arg.startsWith('--api-key=')) {
      const r = readFlagValue(arg, '--api-key', i);
      flags.apiKey = r.value;
      i = r.nextIndex;
    } else if (arg === '--url' || arg.startsWith('--url=')) {
      const r = readFlagValue(arg, '--url', i);
      flags.url = r.value;
      i = r.nextIndex;
    } else if (arg === '--header' || arg.startsWith('--header=')) {
      const r = readFlagValue(arg, '--header', i);
      if (typeof r.value === 'string') {
        flags.headers.push(r.value);
      }
      i = r.nextIndex;
    } else if (arg.startsWith('-')) {
      flags.unknown.push(arg);
    } else {
      positionals.push(arg);
    }
  }

  return {
    command: positionals[0] || '',
    subcommand: positionals[1] || '',
    positionals,
    afterDoubleDash,
    flags,
  };
}

/**
 * Parse repeatable `--header "Name: Value"` arguments into a plain headers object.
 *
 * @param {string[]} headerStrings
 * @returns {Record<string, string>}
 */
function parseHeaderFlags(headerStrings) {
  /** @type {Record<string, string>} */
  const headers = {};
  for (const raw of headerStrings) {
    const sepIndex = raw.indexOf(':');
    if (sepIndex <= 0) {
      throw new Error('Invalid --header value (expected "Name: Value").');
    }
    const name = raw.slice(0, sepIndex).trim();
    const value = raw.slice(sepIndex + 1).trim();
    if (!name) {
      throw new Error('Invalid --header value (header name cannot be empty).');
    }
    headers[name] = value;
  }
  return headers;
}

/**
 * Verify Node.js >= 20.
 *
 * @param {string} [versionStr]
 */
function checkNodeVersion(versionStr = process.versions.node) {
  const major = Number.parseInt(String(versionStr).split('.')[0], 10);
  return {
    version: versionStr,
    ok: Number.isFinite(major) && major >= 20,
  };
}

/**
 * Determine whether an error during CLI polling is an unrecoverable auth/session/client failure.
 * Transient network, gateway (408/429/5xx), and upstream poll glitches return false so init
 * loops can log a redacted warning and keep polling within their deadline.
 *
 * @param {any} err
 * @returns {boolean}
 */
function isFatalIlinkPollError(err) {
  const code = err?.code;
  if (
    code === 'NOT_LOGGED_IN' ||
    code === 'SESSION_EXPIRED' ||
    code === 'NO_PENDING_LOGIN'
  ) {
    return true;
  }
  if (code === 'HTTP_ERROR') {
    const status = err?.details?.status;
    if (
      typeof status === 'number' &&
      status >= 400 &&
      status < 500 &&
      status !== 408 &&
      status !== 429
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Run continuous poll -> adapter -> sendTextReply loop until interrupted.
 *
 * @param {object} params
 * @param {ReturnType<typeof createBridge>} params.bridge
 * @param {{ handleMessage: (msg: Record<string, any>) => Promise<{ text: string } | null> }} params.adapter
 * @param {number} params.pollIntervalMs
 * @param {string} params.label
 * @param {(line?: string) => void} params.out
 * @param {(line?: string) => void} params.errOut
 * @param {AbortSignal} [params.externalSignal]
 * @returns {Promise<number>}
 */
async function runAdapterLoop(params) {
  const { bridge, adapter, pollIntervalMs, label, out, errOut, externalSignal, ownerGate = false } =
    params;
  const shutdown = createShutdownController(externalSignal);

  out(`WeChatLink ${label} loop running (poll interval: ${pollIntervalMs}ms). Press Ctrl+C to stop.`);

  try {
    while (!shutdown.signal.aborted) {
      try {
        const summary = await runAdapterOnce({ bridge, adapter, ownerGate });
        if (summary.replied > 0) {
          out(`[${label}] Polled ${summary.polled} message(s), sent ${summary.replied} reply(ies).`);
        }
      } catch (err) {
        if (err?.code === 'NOT_LOGGED_IN' || err?.code === 'SESSION_EXPIRED') {
          errOut(`Error: [${err.code}] ${err.message}`);
          return 1;
        }
        const codePrefix = typeof err?.code === 'string' ? `[${err.code}] ` : '';
        errOut(`Warning (${label}): ${codePrefix}${err?.message || String(err)}`);
      }

      await sleep(pollIntervalMs, shutdown.signal);
    }
    return 0;
  } finally {
    shutdown.cleanup();
  }
}

/**
 * Run CLI with custom argv and output streams (always redacting output).
 *
 * @param {string[]} argv
 * @param {{
 *   stdout?: NodeJS.WritableStream,
 *   stderr?: NodeJS.WritableStream,
 *   stdin?: NodeJS.ReadableStream,
 *   signal?: AbortSignal,
 *   bridge?: ReturnType<typeof createBridge>,
 *   fetchImpl?: typeof globalThis.fetch
 * }} [io]
 * @returns {Promise<number>} Exit code
 */
export async function runCli(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const stdin = io.stdin ?? process.stdin;

  const { command, subcommand, positionals, afterDoubleDash, flags } = parseCliArgs(argv);
  const cliSecrets =
    typeof flags.apiKey === 'string' && flags.apiKey.trim().length >= 4
      ? [flags.apiKey.trim()]
      : [];

  const out = (line = '') => {
    stdout.write(`${redactSecrets(String(line), cliSecrets)}\n`);
  };
  const errOut = (line = '') => {
    stderr.write(`${redactSecrets(String(line), cliSecrets)}\n`);
  };

  if (flags.help || command === 'help' || command === '') {
    out(HELP_TEXT.trimEnd());
    return 0;
  }

  if (flags.unknown.length > 0) {
    errOut(`Unknown option(s): ${flags.unknown.join(', ')}`);
    errOut('Run "wechatlink --help" for usage.');
    return 2;
  }

  if (flags.missingValue.length > 0) {
    errOut(`Missing value for option(s): ${flags.missingValue.join(', ')}`);
    errOut('Run "wechatlink --help" for usage.');
    return 2;
  }

  const nodeCheck = checkNodeVersion();
  if (!nodeCheck.ok && command !== 'doctor') {
    errOut(
      `Error: Node.js >= 20 is required (current version: v${nodeCheck.version}). Please upgrade Node.js.`
    );
    return 1;
  }

  const bridge =
    io.bridge ??
    createBridge({
      baseUrl: flags.baseUrl,
      dataDir: flags.dataDir,
      fetchImpl: io.fetchImpl,
    });

  try {
    // -------------------------------------------------------------------------
    // Module A: iLink / ClawBot commands
    // -------------------------------------------------------------------------
    if (command === 'init' || command === 'start') {
      const qrTimeoutMs = flags.timeoutMs ?? 180000;
      if (!Number.isFinite(flags.pollIntervalMs) || flags.pollIntervalMs <= 0) {
        errOut('Error: --poll-interval-ms must be a positive integer.');
        return 2;
      }
      if (!Number.isFinite(qrTimeoutMs) || qrTimeoutMs <= 0) {
        errOut('Error: --timeout-ms must be a positive integer.');
        return 2;
      }
      if (!Number.isFinite(flags.echoTimeoutMs) || flags.echoTimeoutMs < 0) {
        errOut('Error: --echo-timeout-ms must be >= 0.');
        return 2;
      }

      out('=== WeChatLink Quickstart (Bot Channel / QR Scan Only) ===');
      out('Safety: Never asks for a WeChat password. Connects only to your ClawBot/iLink bot contact.');
      out('');
      out('[1/3] Requesting WeChat bot QR code...');

      const qr = await bridge.loginStart();
      const isUrl = /^https?:\/\//i.test(qr.qrcode_img_content);

      out('');
      if (isUrl) {
        out('Open this link in your browser or scan it with WeChat to authorize your bot:');
      } else {
        out('Scan this QR content with WeChat to authorize your bot:');
      }
      out(qr.qrcode_img_content);
      out('');
      out('[2/3] Waiting for QR scan and confirmation on your phone...');

      const loginDeadline = Date.now() + qrTimeoutMs;
      let confirmed = null;
      let lastPrintedStatus = 'wait';

      while (Date.now() < loginDeadline) {
        const remainingBeforePoll = loginDeadline - Date.now();
        if (remainingBeforePoll <= 0) {
          break;
        }
        await sleep(Math.min(flags.pollIntervalMs, remainingBeforePoll), io.signal);
        if (io.signal?.aborted) {
          break;
        }

        let pollRes;
        try {
          pollRes = await bridge.loginPoll();
        } catch (pollErr) {
          if (isFatalIlinkPollError(pollErr) || pollErr?.code === 'INVALID_RESPONSE') {
            throw pollErr;
          }
          const codePrefix = typeof pollErr?.code === 'string' ? `[${pollErr.code}] ` : '';
          errOut(
            `Warning (QR login poll): ${codePrefix}${pollErr?.message || String(pollErr)} — retrying within timeout...`
          );
          continue;
        }

        if (pollRes.status === 'expired') {
          errOut('QR code expired before confirmation. Re-run "node src/cli.js init" to get a fresh QR code.');
          return 1;
        }

        if (
          (pollRes.status === 'scaned' || pollRes.status === 'scanned') &&
          lastPrintedStatus !== pollRes.status
        ) {
          out('QR code scanned! Please tap confirm in WeChat on your phone...');
          lastPrintedStatus = pollRes.status;
        }

        if (pollRes.status === 'confirmed') {
          confirmed = pollRes;
          break;
        }
      }

      if (!confirmed) {
        errOut('Timed out waiting for QR confirmation. Re-run "node src/cli.js init" to try again.');
        return 1;
      }

      out(
        `Login confirmed! Bot ID: ${confirmed.ilink_bot_id ?? '(connected)'} | User ID: ${confirmed.ilink_user_id ?? '(connected)'} (token saved locally with 0600 permissions)`
      );

      if (flags.noEcho || flags.echoTimeoutMs === 0) {
        out('');
        out('[3/3] Echo self-test skipped (--no-echo).');
        out('Next step: connect your AI agent to the MCP server with "node src/cli.js mcp".');
        return 0;
      }

      out('');
      out(
        `[3/3] Echo self-test: send a message to your bot contact in WeChat now (waiting up to ${Math.ceil(flags.echoTimeoutMs / 1000)}s)...`
      );

      const echoDeadline = Date.now() + flags.echoTimeoutMs;
      let echoed = false;

      while (Date.now() < echoDeadline) {
        let msgs;
        try {
          msgs = await bridge.pollMessages();
        } catch (pollErr) {
          if (isFatalIlinkPollError(pollErr)) {
            throw pollErr;
          }
          const codePrefix = typeof pollErr?.code === 'string' ? `[${pollErr.code}] ` : '';
          errOut(
            `Warning (echo self-test): ${codePrefix}${pollErr?.message || String(pollErr)} — retrying within timeout...`
          );
          const remainingAfterErr = echoDeadline - Date.now();
          if (remainingAfterErr <= 0) {
            break;
          }
          await sleep(Math.min(flags.pollIntervalMs, remainingAfterErr), io.signal);
          if (io.signal?.aborted) {
            break;
          }
          continue;
        }

        const candidate = msgs.find(
          (m) => typeof m.context_token === 'string' && m.context_token.length > 0
        );

        if (candidate) {
          const receivedText = candidate.text ?? '(non-text message)';
          const replyText = `收到：${receivedText}`;
          try {
            await bridge.sendTextReply({
              to_user_id: candidate.from_user_id,
              context_token: candidate.context_token,
              text: replyText,
            });
          } catch (sendErr) {
            if (isFatalIlinkPollError(sendErr)) {
              throw sendErr;
            }
            const codePrefix = typeof sendErr?.code === 'string' ? `[${sendErr.code}] ` : '';
            errOut(
              `Warning (echo self-test): failed to send echo reply (${codePrefix}${sendErr?.message || String(sendErr)}). Send another message to retry within timeout (your login is already saved).`
            );
            const remainingAfterSendErr = echoDeadline - Date.now();
            if (remainingAfterSendErr <= 0) {
              break;
            }
            await sleep(Math.min(flags.pollIntervalMs, remainingAfterSendErr), io.signal);
            if (io.signal?.aborted) {
              break;
            }
            continue;
          }

          out(`Received bot message and sent echo reply: "${replyText}"`);
          out('');
          out('Setup complete! Connect your AI agent via MCP: node src/cli.js mcp');
          echoed = true;
          break;
        }

        const remainingMs = echoDeadline - Date.now();
        if (remainingMs <= 0) {
          break;
        }
        await sleep(Math.min(flags.pollIntervalMs, remainingMs), io.signal);
        if (io.signal?.aborted) {
          break;
        }
      }

      if (!echoed) {
        errOut(
          'Echo self-test timed out waiting for a message. Your login is saved; verify you messaged the bot contact (not a personal friend) or run "node src/cli.js doctor".'
        );
        return 1;
      }

      return 0;
    }

    if (command === 'doctor') {
      const report = await bridge.doctor({ skipNetwork: flags.skipNetwork });
      out('wechatlink doctor');
      out('-----------------');
      out(
        `Node.js:        v${report.node_version} (${report.node_ok ? 'OK' : 'UNSUPPORTED - need >=20'})`
      );
      out(`Logged in:      ${report.logged_in ? 'yes' : 'no'}`);
      out(`Token saved:    ${report.has_token ? 'yes (redacted)' : 'no'}`);
      out(`Cursor saved:   ${report.cursor_present ? 'yes' : 'no'}`);
      out(
        `Allowlist:      ${report.allowlist.length > 0 ? report.allowlist.join(', ') : '(none - all bot senders allowed)'}`
      );
      out(`Base URL:       ${report.base_url}`);
      out(`Network check:  ${report.network}`);
      if (report.hints.length > 0) {
        out('Hints:');
        for (const hint of report.hints) {
          out(`  - ${hint}`);
        }
      }
      return report.node_ok && report.network !== 'unreachable' ? 0 : 1;
    }

    if (command === 'status') {
      const st = await bridge.status();
      out(JSON.stringify(st, null, 2));
      return 0;
    }

    if (command === 'logout') {
      await bridge.logout();
      out('Logged out. Local bot token and session state removed.');
      return 0;
    }

    if (command === 'poll') {
      const msgs = await bridge.pollMessages();
      out(JSON.stringify(msgs, null, 2));
      return 0;
    }

    // -------------------------------------------------------------------------
    // Module B: Inbox, Draft Approval Queue, Copy-Ready, and Official WeCom
    // -------------------------------------------------------------------------
    if (command === 'inbox') {
      if (subcommand === 'add') {
        if (typeof flags.text !== 'string' || flags.text.trim().length === 0) {
          errOut('Error: "inbox add" requires --text "<message>".');
          return 2;
        }
        const provider = flags.provider ? flags.provider.trim() : 'forward';
        const item =
          provider === 'forward'
            ? await bridge.createForwardInbox({
                text: flags.text,
                from: flags.from,
                group: flags.group,
              })
            : await bridge.createInboxItem({
                provider,
                text: flags.text,
                from: flags.from,
                group: flags.group,
              });
        out(JSON.stringify(item, null, 2));
        return 0;
      }

      if (subcommand === 'list') {
        const items = await bridge.listInbox({
          provider: flags.provider,
          status: flags.status,
        });
        out(JSON.stringify(items, null, 2));
        return 0;
      }

      errOut(`Unknown inbox subcommand: "${subcommand}". Expected "inbox add" or "inbox list".`);
      return 2;
    }

    if (command === 'draft') {
      if (subcommand === 'create') {
        if (typeof flags.inbox !== 'string' || flags.inbox.trim().length === 0) {
          errOut('Error: "draft create" requires --inbox <inbox_id>.');
          return 2;
        }
        if (typeof flags.text !== 'string' || flags.text.trim().length === 0) {
          errOut('Error: "draft create" requires --text "<reply_text>".');
          return 2;
        }
        const draft = await bridge.createDraft({
          inbox_id: flags.inbox,
          text: flags.text,
        });
        out(JSON.stringify(draft, null, 2));
        return 0;
      }

      if (subcommand === 'list') {
        const drafts = await bridge.listDrafts({
          inbox_id: flags.inbox,
          status: flags.status,
        });
        out(JSON.stringify(drafts, null, 2));
        return 0;
      }

      if (subcommand === 'approve') {
        const draftId = positionals[2] || flags.draft || '';
        if (!draftId) {
          errOut('Error: "draft approve" requires a draft <id>.');
          return 2;
        }
        const approved = await bridge.approveDraft(draftId, {
          approved_by: flags.approvedBy,
        });
        out(JSON.stringify(approved, null, 2));
        return 0;
      }

      if (subcommand === 'reject') {
        const draftId = positionals[2] || flags.draft || '';
        if (!draftId) {
          errOut('Error: "draft reject" requires a draft <id>.');
          return 2;
        }
        const rejected = await bridge.rejectDraft(draftId);
        out(JSON.stringify(rejected, null, 2));
        return 0;
      }

      if (subcommand === 'copy') {
        const draftId = positionals[2] || flags.draft || '';
        if (!draftId) {
          errOut('Error: "draft copy" requires an approved draft <id>.');
          return 2;
        }
        const copyReady = await bridge.getCopyReady(draftId);
        out(copyReady.text);
        out('');
        out('---');
        out(`[Manual Send Note] ${copyReady.note || MANUAL_SEND_NOTE}`);
        return 0;
      }

      errOut(
        `Unknown draft subcommand: "${subcommand}". Expected create, list, approve, reject, or copy.`
      );
      return 2;
    }

    if (command === 'wecom') {
      if (subcommand === 'check') {
        const report = await bridge.wecomCheck({ skipNetwork: flags.skipNetwork });
        out('wechatlink wecom check');
        out('----------------------');
        out(`Mode:           ${report.mode}`);
        out(
          `Webhook:        ${report.webhook_configured ? `configured (${report.webhook_origin ?? 'redacted'})` : 'not configured'}`
        );
        out(
          `Enterprise App: ${report.app_configured ? `configured (corp_id=${report.corp_id}, agent_id=${report.agent_id}, to_user=${report.to_user}, secret=redacted)` : 'not configured'}`
        );
        out(`Network check:  ${report.network}`);
        return report.network !== 'unreachable' ? 0 : 1;
      }

      if (subcommand === 'send') {
        const draftId = flags.draft || positionals[2] || '';
        if (!draftId) {
          errOut('Error: "wecom send" requires --draft <approved_draft_id>.');
          return 2;
        }
        const sent = await bridge.sendApprovedDraft(draftId, {
          targetProvider: 'wecom',
        });
        out(JSON.stringify(sent, null, 2));
        return 0;
      }

      errOut(`Unknown wecom subcommand: "${subcommand}". Expected "wecom check" or "wecom send".`);
      return 2;
    }

    // -------------------------------------------------------------------------
    // Owner Gate: Owner Identity, Per-Contact Policies, Budgets & Reports
    // -------------------------------------------------------------------------
    if (command === 'owner') {
      if (subcommand === 'pair') {
        const pairAction = positionals[2] || 'start';
        if (pairAction === 'start') {
          const started = await bridge.startOwnerPairing({
            contactId: flags.contact,
            ttlMs: flags.ttlMs,
            label: flags.label,
          });
          out(JSON.stringify(started, null, 2));
          return 0;
        }
        if (pairAction === 'verify') {
          const contactId = flags.contact || positionals[3] || '';
          const code = flags.code || positionals[4] || '';
          if (!contactId || !code) {
            errOut('Error: "owner pair verify" requires --contact <contact_id> and --code <code>.');
            return 2;
          }
          const verified = await bridge.verifyOwnerPairing({
            contactId,
            code,
            label: flags.label,
          });
          out(JSON.stringify(verified, null, 2));
          return 0;
        }
        errOut(`Unknown "owner pair" action: "${pairAction}". Expected "start" or "verify".`);
        return 2;
      }

      if (subcommand === 'verify' || subcommand === 'add') {
        const contactId = flags.contact || positionals[2] || '';
        if (!contactId) {
          errOut(`Error: "owner ${subcommand}" requires a contact ID (--contact <id> or <id>).`);
          return 2;
        }
        if (typeof flags.code === 'string' && flags.code.trim().length > 0) {
          const verified = await bridge.verifyOwnerPairing({
            contactId,
            code: flags.code,
            label: flags.label,
          });
          out(JSON.stringify(verified, null, 2));
          return 0;
        }
        const added = await bridge.addVerifiedOwner({
          contactId,
          label: flags.label,
          verifiedVia: 'cli',
        });
        out(JSON.stringify(added, null, 2));
        return 0;
      }

      if (subcommand === 'remove') {
        const contactId = flags.contact || positionals[2] || '';
        if (!contactId) {
          errOut('Error: "owner remove" requires a contact ID (--contact <id> or <id>).');
          return 2;
        }
        const removed = await bridge.removeOwner(contactId);
        out(JSON.stringify(removed, null, 2));
        return 0;
      }

      if (subcommand === 'list') {
        const owners = await bridge.listOwners();
        out(JSON.stringify(owners, null, 2));
        return 0;
      }

      errOut(
        `Unknown owner subcommand: "${subcommand}". Expected pair, verify, add, remove, or list.`
      );
      return 2;
    }

    if (command === 'policy') {
      if (subcommand === 'list') {
        const policies = await bridge.listContactPolicies({
          mode: flags.mode,
        });
        out(JSON.stringify(policies, null, 2));
        return 0;
      }

      if (subcommand === 'get') {
        const contactId = flags.contact || positionals[2] || '';
        if (!contactId) {
          errOut('Error: "policy get" requires a contact ID (--contact <id> or <id>).');
          return 2;
        }
        const policy = await bridge.getContactPolicy(contactId);
        out(JSON.stringify(policy, null, 2));
        return 0;
      }

      if (subcommand === 'set') {
        const contactId = flags.contact || positionals[2] || '';
        const mode = flags.mode || positionals[3] || '';
        if (!contactId || !mode) {
          errOut(
            'Error: "policy set" requires --contact <id> and --mode <report-first|free-chat|limited|muted|blocked>.'
          );
          return 2;
        }
        const updated = await bridge.setContactPolicy(contactId, {
          mode,
          maxReplies: flags.replies,
          until: flags.until,
          note: flags.note,
          updatedBy: flags.approvedBy || 'cli',
        });
        out(JSON.stringify(updated, null, 2));
        return 0;
      }

      if (subcommand === 'budgets') {
        const patch = {};
        if (flags.dailyReplies !== undefined) {
          patch.max_daily_replies_per_contact = flags.dailyReplies;
        }
        if (flags.dailyTokens !== undefined) {
          patch.max_daily_tokens_per_contact = flags.dailyTokens;
        }
        if (flags.globalDailyReplies !== undefined) {
          patch.max_global_daily_replies = flags.globalDailyReplies;
        }
        if (flags.globalDailyTokens !== undefined) {
          patch.max_global_daily_tokens = flags.globalDailyTokens;
        }
        if (flags.minIntervalMs !== undefined) {
          patch.min_reply_interval_ms = flags.minIntervalMs;
        }
        if (flags.maxReplyLength !== undefined) {
          patch.max_reply_length = flags.maxReplyLength;
        }
        if (flags.maxReplyAction !== undefined) {
          patch.max_reply_length_action = flags.maxReplyAction;
        }
        const summary =
          Object.keys(patch).length > 0
            ? await bridge.setBudgets(patch)
            : await bridge.getBudgets();
        out(JSON.stringify(summary, null, 2));
        return 0;
      }

      errOut(
        `Unknown policy subcommand: "${subcommand}". Expected list, get, set, or budgets.`
      );
      return 2;
    }

    if (command === 'reports' || command === 'report') {
      if (subcommand === 'list') {
        const reports = await bridge.listReports({
          status: flags.status,
          contactId: flags.contact,
        });
        out(JSON.stringify(reports, null, 2));
        return 0;
      }

      if (subcommand === 'approve') {
        const reportId = positionals[2] || '';
        if (!reportId) {
          errOut('Error: "reports approve" requires a <report_id>.');
          return 2;
        }
        const resolved = await bridge.approveReport(reportId, {
          action: flags.action,
          count: flags.replies,
          until: flags.until,
          replyText: flags.text,
          approvedBy: flags.approvedBy,
        });
        out(JSON.stringify(resolved, null, 2));
        return 0;
      }

      if (subcommand === 'dismiss') {
        const reportId = positionals[2] || '';
        if (!reportId) {
          errOut('Error: "reports dismiss" requires a <report_id>.');
          return 2;
        }
        const dismissed = await bridge.dismissReport(reportId, {
          dismissedBy: flags.approvedBy,
        });
        out(JSON.stringify(dismissed, null, 2));
        return 0;
      }

      errOut(
        `Unknown ${command} subcommand: "${subcommand}". Expected list, approve, or dismiss.`
      );
      return 2;
    }

    // -------------------------------------------------------------------------
    // Agent Integration: MCP stdio, HTTP Gateway, Webhook Adapter, Exec Adapter
    // -------------------------------------------------------------------------
    if (command === 'mcp') {
      await startMcpServer({
        bridge,
        input: stdin,
        output: stdout,
      });
      return 0;
    }

    if (command === 'gateway') {
      if (!Number.isInteger(flags.port) || flags.port < 0 || flags.port > 65535) {
        errOut('Error: --port must be an integer between 0 and 65535.');
        return 2;
      }

      const gw = await startGatewayServer({
        bridge,
        port: flags.port,
        host: flags.host,
        apiKey: flags.apiKey,
        allowNoAuthLocalhost: flags.allowNoAuthLocalhost,
        onWarn: (msg) => errOut(msg),
      });

      const shutdown = createShutdownController(io.signal);
      out(
        `WeChatLink HTTP gateway listening on ${gw.baseUrl} (${gw.authEnabled ? 'Bearer API key required' : 'NO AUTH - localhost dev only'})`
      );

      try {
        await shutdown.waitForStop();
      } finally {
        shutdown.cleanup();
        await gw.close();
      }
      return 0;
    }

    if (command === 'webhook') {
      if (typeof flags.url !== 'string' || flags.url.trim().length === 0) {
        errOut('Error: "webhook" requires --url <http(s)://...>.');
        return 2;
      }
      if (!Number.isFinite(flags.pollIntervalMs) || flags.pollIntervalMs <= 0) {
        errOut('Error: --poll-interval-ms must be a positive integer.');
        return 2;
      }
      const adapterTimeoutMs = flags.timeoutMs ?? DEFAULT_ADAPTER_TIMEOUT_MS;
      if (!Number.isFinite(adapterTimeoutMs) || adapterTimeoutMs <= 0) {
        errOut('Error: --timeout-ms must be a positive integer.');
        return 2;
      }

      let headers = {};
      try {
        headers = parseHeaderFlags(flags.headers);
      } catch (headerErr) {
        errOut(`Error: ${headerErr.message}`);
        return 2;
      }

      const adapter = createWebhookAdapter({
        url: flags.url,
        headers,
        timeoutMs: adapterTimeoutMs,
      });

      if (flags.once) {
        const summary = await runAdapterOnce({ bridge, adapter, ownerGate: flags.ownerGate });
        out(JSON.stringify(summary, null, 2));
        return 0;
      }

      return runAdapterLoop({
        bridge,
        adapter,
        pollIntervalMs: flags.pollIntervalMs,
        label: 'webhook',
        out,
        errOut,
        externalSignal: io.signal,
        ownerGate: flags.ownerGate,
      });
    }

    if (command === 'exec') {
      const execTokens =
        afterDoubleDash.length > 0 ? afterDoubleDash : positionals.slice(1);
      if (execTokens.length === 0 || !execTokens[0]) {
        errOut('Error: "exec" requires a command (e.g. wechatlink exec -- <command> [args...]).');
        return 2;
      }
      if (!Number.isFinite(flags.pollIntervalMs) || flags.pollIntervalMs <= 0) {
        errOut('Error: --poll-interval-ms must be a positive integer.');
        return 2;
      }
      const adapterTimeoutMs = flags.timeoutMs ?? DEFAULT_ADAPTER_TIMEOUT_MS;
      if (!Number.isFinite(adapterTimeoutMs) || adapterTimeoutMs <= 0) {
        errOut('Error: --timeout-ms must be a positive integer.');
        return 2;
      }

      const adapter = createCommandAdapter({
        command: execTokens[0],
        args: execTokens.slice(1),
        timeoutMs: adapterTimeoutMs,
      });

      if (flags.once) {
        const summary = await runAdapterOnce({ bridge, adapter, ownerGate: flags.ownerGate });
        out(JSON.stringify(summary, null, 2));
        return 0;
      }

      return runAdapterLoop({
        bridge,
        adapter,
        pollIntervalMs: flags.pollIntervalMs,
        label: 'exec',
        out,
        errOut,
        externalSignal: io.signal,
        ownerGate: flags.ownerGate,
      });
    }

    errOut(`Unknown command: "${command}"`);
    errOut('Run "wechatlink --help" for available commands.');
    return 2;
  } catch (err) {
    const codePrefix = typeof err?.code === 'string' ? `[${err.code}] ` : '';
    errOut(`Error: ${codePrefix}${err?.message || String(err)}`);
    return 1;
  }
}

const isDirectExecution = (() => {
  if (!process.argv[1]) {
    return false;
  }
  try {
    const selfReal = fs.realpathSync(fileURLToPath(import.meta.url));
    const argReal = fs.realpathSync(process.argv[1]);
    return selfReal === argReal;
  } catch {
    try {
      return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
    } catch {
      return false;
    }
  }
})();

if (isDirectExecution) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
