/**
 * WeChatLink (wechatlink) — MCP stdio server (newline-delimited JSON-RPC 2.0)
 *
 * Exposes both Module A (WeChat iLink / ClawBot bot-channel tools) and Module B
 * (safe forward-draft-approve personal-account assistant + WeCom validation tools)
 * to MCP-compatible AI agents with zero runtime dependencies.
 * All outputs and errors are redacted.
 */

import readline from 'node:readline';
import { createBridge, redactSecrets } from './index.js';

export const DEFAULT_MCP_PROTOCOL_VERSION = '2024-11-05';
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2024-11-05',
  '2025-03-26',
  '2025-06-18',
]);

export const MCP_SERVER_INFO = {
  name: 'wechatlink',
  version: '0.1.0',
};

export const MCP_TOOLS = [
  // Module A — Tencent iLink / ClawBot Bot Channel
  {
    name: 'login_start',
    description:
      'Start WeChat iLink / ClawBot QR-code login (bot channel only; never asks for or accepts a password). Returns qrcode and qrcode_img_content to display/scan.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'login_poll',
    description:
      'Poll confirmation status of the pending QR-code login. On confirmation, persists bot_token locally with 0600 permissions and returns a redacted summary.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'poll_messages',
    description:
      'Poll new inbound user messages sent to the WeChat bot contact and persist the updated message cursor.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'send_text_reply',
    description:
      'Send a plain-text reply in the WeChat bot conversation. Requires both to_user_id and context_token from an inbound message (reply-only, rate-limited).',
    inputSchema: {
      type: 'object',
      properties: {
        to_user_id: {
          type: 'string',
          description: 'Recipient user ID (from_user_id of the inbound message).',
        },
        context_token: {
          type: 'string',
          description: 'context_token echoed from the inbound message being replied to.',
        },
        text: {
          type: 'string',
          description: 'Plain-text reply message to send.',
        },
      },
      required: ['to_user_id', 'context_token', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'status',
    description:
      'Return current redacted login status, token presence, cursor presence, and sender allowlist.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'logout',
    description: 'Delete locally stored WeChat bot token and session state.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'doctor',
    description:
      'Run redacted diagnostics on Node version, local session state, file permissions, and optional iLink network reachability.',
    inputSchema: {
      type: 'object',
      properties: {
        skip_network: {
          type: 'boolean',
          description: 'If true, skip probing the iLink endpoint over the network.',
        },
        skipNetwork: {
          type: 'boolean',
          description: 'Alias for skip_network.',
        },
      },
      additionalProperties: false,
    },
  },

  // Module B — Safe Personal-Account Assistant (Forward + Draft + Approval Queue) & WeCom
  {
    name: 'inbox_add_forward',
    description:
      'Add a manually forwarded or pasted WeChat friend/group message into the local inbox queue (provider: "forward").',
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Forwarded or pasted message text to draft a reply for.',
        },
        from: {
          type: 'string',
          description: 'Optional sender display name or remark.',
        },
        group: {
          type: 'string',
          description: 'Optional WeChat group name where the message originated.',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'inbox_list',
    description:
      'List inbox items stored in the local assistant queue, optionally filtered by provider or status.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: {
          type: 'string',
          description: 'Optional provider filter ("forward", "wecom", "ilink").',
        },
        status: {
          type: 'string',
          description: 'Optional inbox status filter ("open", "drafted", "handled").',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'draft_create',
    description:
      'Create a pending reply draft linked to an inbox item. Does not send anything; human approval is required next.',
    inputSchema: {
      type: 'object',
      properties: {
        inbox_id: {
          type: 'string',
          description: 'ID of the inbox item being replied to.',
        },
        text: {
          type: 'string',
          description: 'Proposed plain-text reply draft.',
        },
      },
      required: ['inbox_id', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'draft_list',
    description:
      'List reply drafts in the local approval queue, optionally filtered by inbox_id or status.',
    inputSchema: {
      type: 'object',
      properties: {
        inbox_id: {
          type: 'string',
          description: 'Optional inbox item ID filter.',
        },
        status: {
          type: 'string',
          description:
            'Optional draft status filter ("pending", "approved", "rejected", "sent", "copy_ready").',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'draft_approve',
    description:
      'Record human approval for a pending draft reply. IMPORTANT: MCP agent hosts SHOULD gate this tool behind explicit user confirmation.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Draft ID to approve.',
        },
        approved_by: {
          type: 'string',
          description: 'Optional identifier of the user or host confirming approval.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'draft_reject',
    description: 'Reject a draft reply so it cannot be copied as approved or sent.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Draft ID to reject.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'draft_copy_ready',
    description:
      'Retrieve copy-ready text for an approved draft so the user can manually paste and send it in personal WeChat. Throws APPROVAL_REQUIRED if not approved.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Approved draft ID.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'wecom_check',
    description:
      'Validate official Enterprise WeChat (WeCom) configuration (WECOM_WEBHOOK_URL or enterprise app env vars) with all secrets redacted.',
    inputSchema: {
      type: 'object',
      properties: {
        skip_network: {
          type: 'boolean',
          description: 'If true, validate configuration locally without probing WeCom endpoints.',
        },
        skipNetwork: {
          type: 'boolean',
          description: 'Alias for skip_network.',
        },
      },
      additionalProperties: false,
    },
  },
];

const TOOL_NAMES = new Set(MCP_TOOLS.map((t) => t.name));

/**
 * Create a pure JSON-RPC 2.0 request handler bound to a bridge instance.
 * Exported directly so unit tests can also invoke it without stdio framing.
 *
 * @param {ReturnType<typeof createBridge>} [bridge]
 */
export function createMcpHandler(bridge = createBridge()) {
  /**
   * @param {any} request
   * @returns {Promise<Record<string, any> | null>}
   */
  return async function handleMcpRequest(request) {
    if (
      !request ||
      typeof request !== 'object' ||
      Array.isArray(request) ||
      request.jsonrpc !== '2.0' ||
      typeof request.method !== 'string'
    ) {
      return {
        jsonrpc: '2.0',
        id: request && typeof request === 'object' && 'id' in request ? request.id : null,
        error: {
          code: -32600,
          message: 'Invalid JSON-RPC 2.0 request.',
        },
      };
    }

    const isNotification =
      !Object.prototype.hasOwnProperty.call(request, 'id') || request.id === undefined;

    // Notifications (such as notifications/initialized) must never produce a reply.
    if (isNotification) {
      return null;
    }

    const { id, method, params } = request;

    if (method === 'initialize') {
      const requestedVersion = params?.protocolVersion;
      const protocolVersion =
        typeof requestedVersion === 'string' && SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
          ? requestedVersion
          : DEFAULT_MCP_PROTOCOL_VERSION;

      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: {},
          },
          serverInfo: MCP_SERVER_INFO,
        },
      };
    }

    if (method === 'ping') {
      return {
        jsonrpc: '2.0',
        id,
        result: {},
      };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: MCP_TOOLS,
        },
      };
    }

    if (method === 'tools/call') {
      const name = params?.name;
      const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};

      if (typeof name !== 'string' || !TOOL_NAMES.has(name)) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32602,
            message: redactSecrets(`Unknown tool: ${String(name ?? '')}`),
          },
        };
      }

      try {
        let result;
        switch (name) {
          // Module A
          case 'login_start':
            result = await bridge.loginStart();
            break;
          case 'login_poll':
            result = await bridge.loginPoll();
            break;
          case 'poll_messages':
            result = await bridge.pollMessages();
            break;
          case 'send_text_reply':
            result = await bridge.sendTextReply({
              to_user_id: args.to_user_id,
              context_token: args.context_token,
              text: args.text,
            });
            break;
          case 'status':
            result = await bridge.status();
            break;
          case 'logout':
            result = await bridge.logout();
            break;
          case 'doctor':
            result = await bridge.doctor({
              skipNetwork: Boolean(args.skip_network ?? args.skipNetwork),
            });
            break;

          // Module B
          case 'inbox_add_forward':
            result = await bridge.createForwardInbox({
              text: args.text,
              from: args.from,
              group: args.group,
            });
            break;
          case 'inbox_list':
            result = await bridge.listInbox({
              provider: args.provider,
              status: args.status,
            });
            break;
          case 'draft_create':
            result = await bridge.createDraft({
              inbox_id: args.inbox_id,
              text: args.text,
            });
            break;
          case 'draft_list':
            result = await bridge.listDrafts({
              inbox_id: args.inbox_id,
              status: args.status,
            });
            break;
          case 'draft_approve':
            result = await bridge.approveDraft(args.id, {
              approved_by: args.approved_by,
            });
            break;
          case 'draft_reject':
            result = await bridge.rejectDraft(args.id);
            break;
          case 'draft_copy_ready':
            result = await bridge.getCopyReady(args.id);
            break;
          case 'wecom_check':
            result = await bridge.wecomCheck({
              skipNetwork: Boolean(args.skip_network ?? args.skipNetwork),
            });
            break;

          default:
            throw new Error(`Unsupported tool: ${name}`);
        }

        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: redactSecrets(JSON.stringify(result)),
              },
            ],
          },
        };
      } catch (err) {
        const errorPayload = {
          error: typeof err?.code === 'string' ? err.code : 'BRIDGE_ERROR',
          message: redactSecrets(err?.message || 'Tool execution failed'),
        };
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: redactSecrets(JSON.stringify(errorPayload)),
              },
            ],
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: redactSecrets(`Method not found: ${method}`),
      },
    };
  };
}

/**
 * Start the newline-delimited JSON-RPC 2.0 MCP server over stdio streams.
 *
 * @param {object} [options]
 * @param {ReturnType<typeof createBridge>} [options.bridge]
 * @param {NodeJS.ReadableStream} [options.input]
 * @param {NodeJS.WritableStream} [options.output]
 * @returns {Promise<void>} Resolves when the input stream closes.
 */
export function startMcpServer(options = {}) {
  const bridge = options.bridge ?? createBridge();
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const handler = createMcpHandler(bridge);

  const rl = readline.createInterface({
    input,
    crlfDelay: Infinity,
  });

  let chain = Promise.resolve();

  function writeJsonLine(obj) {
    output.write(`${redactSecrets(JSON.stringify(obj))}\n`);
  }

  rl.on('line', (rawLine) => {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      return;
    }

    chain = chain
      .then(async () => {
        let parsed;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          writeJsonLine({
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32700,
              message: 'Parse error: invalid JSON.',
            },
          });
          return;
        }

        const response = await handler(parsed);
        if (response !== null) {
          writeJsonLine(response);
        }
      })
      .catch((err) => {
        writeJsonLine({
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32603,
            message: redactSecrets(`Internal error: ${err?.message || 'unknown'}`),
          },
        });
      });
  });

  return new Promise((resolve) => {
    rl.on('close', () => {
      chain.finally(() => resolve());
    });
  });
}
