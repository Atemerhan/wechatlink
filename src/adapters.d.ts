import type { BridgeInstance, NonTextInboundItem, NormalizedInboundMessage } from './index.js';

export const DEFAULT_ADAPTER_TIMEOUT_MS: number;

export interface AdapterInboundPayload {
  id: string | number | null;
  from_user_id: string;
  text: string | null;
  context_token: string | null;
  received_at: string;
  item_types?: Array<number | string>;
  non_text_items?: NonTextInboundItem[];
}

export interface AdapterReply {
  text: string;
}

export interface MessageAdapter {
  handleMessage(
    message: NormalizedInboundMessage | Partial<AdapterInboundPayload> | Record<string, unknown>
  ): Promise<AdapterReply | null>;
}

export interface WebhookAdapterOptions {
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetchImpl?: typeof globalThis.fetch;
}

export interface CommandAdapterOptions {
  command: string;
  args?: string[];
  timeoutMs?: number;
  cwd?: string;
  env?: Record<string, string | undefined>;
}

export interface RunAdapterOnceResult {
  polled: number;
  replied: number;
  skipped: number;
  replies: Array<{
    message_id: string | number | null;
    to_user_id: string;
    client_id: string;
  }>;
  reports?: import('./owner-gate.js').OwnerReport[];
}

export function buildAdapterMessagePayload(
  message: NormalizedInboundMessage | Partial<AdapterInboundPayload> | Record<string, unknown>
): AdapterInboundPayload;

export function createWebhookAdapter(options: WebhookAdapterOptions): MessageAdapter;
export function createCommandAdapter(options: CommandAdapterOptions): MessageAdapter;

export function runAdapterOnce(params: {
  bridge: BridgeInstance;
  adapter: MessageAdapter;
  ownerGate?: boolean;
}): Promise<RunAdapterOnceResult>;

export const runWebhookOnce: typeof runAdapterOnce;
export const runCommandOnce: typeof runAdapterOnce;
