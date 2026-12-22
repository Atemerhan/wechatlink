/**
 * TypeScript declarations for WeChatLink (wechatlink) — WeChat for Agents
 */

export const DEFAULT_BASE_URL: string;
export const DEFAULT_CHANNEL_VERSION: string;
export const DEFAULT_MIN_SEND_INTERVAL_MS: number;
export const DEFAULT_MAX_RETRIES: number;
export const DEFAULT_MAX_SEND_RETRIES: number;
export const DEFAULT_RETRY_DELAY_MS: number;
export const STATE_FILENAME: string;
export const DEFAULT_DATA_DIR_NAME: string;
export const LEGACY_DATA_DIR_NAME: string;
export const QUEUE_FILENAME: string;
export const AUDIT_FILENAME: string;
export const MANUAL_SEND_NOTE: string;
export const DEFAULT_WECOM_API_BASE_URL: string;

export type BridgeErrorCode =
  | 'ADAPTER_TIMEOUT'
  | 'APPROVAL_REQUIRED'
  | 'API_ERROR'
  | 'AUTH_CONFIG_REQUIRED'
  | 'COMMAND_ERROR'
  | 'CONFIG_INVALID'
  | 'CONFIG_MISSING'
  | 'CORRUPT_POLICY'
  | 'CORRUPT_QUEUE'
  | 'ENVIRONMENT_ERROR'
  | 'HTTP_ERROR'
  | 'INVALID_ARGUMENT'
  | 'INVALID_JSON'
  | 'INVALID_RESPONSE'
  | 'INVALID_STATE'
  | 'IO_ERROR'
  | 'MISSING_CONTEXT_TOKEN'
  | 'NETWORK_ERROR'
  | 'NOT_FOUND'
  | 'NOT_LOGGED_IN'
  | 'NO_PENDING_LOGIN'
  | 'PAIRING_EXPIRED'
  | 'PAIRING_INVALID'
  | 'PAYLOAD_TOO_LARGE'
  | 'RATE_LIMITED'
  | 'ROUTE_NOT_FOUND'
  | 'SESSION_EXPIRED'
  | 'UNAUTHORIZED'
  | 'UNKNOWN_PROVIDER'
  | (string & {});

export class BridgeError extends Error {
  readonly code: BridgeErrorCode;
  readonly details?: Record<string, unknown>;
  constructor(code: BridgeErrorCode, message: string, details?: Record<string, unknown>);
}

export function redactSecrets(
  input: unknown,
  extraSecrets?: Array<string | null | undefined>
): string;
export function getEnvSecretHints(): string[];
export function resolveDataDir(dataDir?: string, options?: { homedir?: string }): string;
export function parseAllowlist(allowlistOption?: string[] | string): string[];
export function generateWechatUin(): string;

// ---------------------------------------------------------------------------
// Module A — Tencent iLink / ClawBot Bot Channel
// ---------------------------------------------------------------------------

export interface LoginStartResult {
  qrcode: string;
  qrcode_img_content: string;
}

export type LoginPollResult =
  | { status: 'expired' }
  | { status: 'wait' | 'scaned' | 'scanned'; has_token: false }
  | {
      status: 'confirmed';
      ilink_bot_id: string | null;
      ilink_user_id: string | null;
      has_token: true;
    };

export interface BridgeStatus {
  logged_in: boolean;
  ilink_bot_id: string | null;
  ilink_user_id: string | null;
  has_token: boolean;
  cursor_present: boolean;
  allowlist: string[];
}

export interface NonTextInboundItem {
  type?: number | string;
  [key: string]: unknown;
}

export interface NormalizedInboundMessage {
  message_id: string | number | null;
  from_user_id: string;
  to_user_id: string;
  create_time_ms: number | null;
  message_type: 1;
  context_token: string | null;
  text: string | null;
  item_types: Array<number | string>;
  non_text_items?: NonTextInboundItem[];
}

export function normalizeInboundMessages(
  rawMsgs: unknown,
  allowlist?: string[]
): NormalizedInboundMessage[];

export interface SendTextReplyParams {
  to_user_id: string;
  context_token: string;
  text: string;
}

export interface SendTextReplyResult {
  ok: true;
  client_id: string;
}

export interface DoctorOptions {
  skipNetwork?: boolean;
}

export interface DoctorReport {
  node_version: string;
  node_ok: boolean;
  logged_in: boolean;
  has_token: boolean;
  cursor_present: boolean;
  allowlist: string[];
  base_url: string;
  network: 'skipped' | 'reachable' | 'unreachable';
  hints: string[];
}

// ---------------------------------------------------------------------------
// Module B — Providers, Approval Queue, Audit Log, and Official WeCom
// ---------------------------------------------------------------------------

export type BuiltinProviderKind = 'forward' | 'wecom' | 'ilink';
export type InboxStatus = 'open' | 'drafted' | 'handled';
export type DraftStatus = 'pending' | 'approved' | 'rejected' | 'sent' | 'copy_ready';

export interface InboxSource {
  kind: BuiltinProviderKind | (string & {});
  from?: string;
  group?: string;
  context_token?: string;
  message_id?: string | number;
  wecom_mode?: 'webhook' | 'app';
}

export interface InboxItem {
  id: string;
  provider: string;
  source: InboxSource;
  text: string;
  received_at: string;
  status: InboxStatus;
}

export interface DraftItem {
  id: string;
  inbox_id: string;
  text: string;
  status: DraftStatus;
  created_at: string;
  approved_at?: string;
  approved_by?: string;
}

export interface CopyReadyResult {
  draft_id: string;
  inbox_id: string;
  provider: string;
  text: string;
  status: 'copy_ready';
  manual_send_required: true;
  note: string;
}

export interface AuditLogEntry {
  ts: string;
  action: string;
  id: string;
  provider: string;
  text_length?: number;
  text_sha256_prefix?: string;
}

export interface WecomConfigInput {
  webhookUrl?: string;
  corpId?: string;
  corpSecret?: string;
  agentId?: string | number;
  toUser?: string;
  apiBaseUrl?: string;
}

export interface ValidatedWecomConfig {
  mode: 'webhook' | 'app' | 'webhook+app';
  webhookConfigured: boolean;
  appConfigured: boolean;
  webhookUrl: string | null;
  webhookOrigin: string | null;
  corpId: string | null;
  corpSecret: string | null;
  agentId: number | null;
  toUser: string | null;
  apiBaseUrl: string;
  secrets: string[];
}

export interface WecomCheckReport {
  ok: true;
  mode: 'webhook' | 'app' | 'webhook+app';
  webhook_configured: boolean;
  has_webhook_url: boolean;
  webhook_origin: string | null;
  app_configured: boolean;
  corp_id: string | null;
  has_corp_secret: boolean;
  agent_id: number | null;
  to_user: string | null;
  api_base_url: string;
  network: 'skipped' | 'reachable' | 'unreachable';
}

export interface ProviderDispatchContext {
  fetchImpl: typeof globalThis.fetch;
  wecomConfig?: WecomConfigInput;
  sendIlinkReply?: (params: SendTextReplyParams) => Promise<SendTextReplyResult>;
}

export interface ProviderDeliveryResult {
  ok: boolean;
  draft_id: string;
  inbox_id: string;
  provider: string;
  status: 'copy_ready' | 'sent';
  text?: string;
  manual_send_required?: boolean;
  note?: string;
  mode?: 'webhook' | 'app';
  msgid?: string | null;
  client_id?: string;
}

export interface AssistantProvider {
  name: string;
  description: string;
  deliveryMode: 'manual_copy' | 'official_api' | 'bot_reply';
  deliverApprovedDraft: (args: {
    draft: DraftItem;
    inbox: InboxItem;
    context: ProviderDispatchContext;
  }) => Promise<ProviderDeliveryResult>;
}

export interface ProviderSummary {
  name: string;
  description: string;
  deliveryMode: 'manual_copy' | 'official_api' | 'bot_reply';
}

export interface ProviderRegistry {
  register(provider: AssistantProvider): void;
  get(name: string): AssistantProvider;
  has(name: string): boolean;
  list(): ProviderSummary[];
}

export const forwardProvider: AssistantProvider;
export const wecomProvider: AssistantProvider;
export const ilinkProvider: AssistantProvider;

export function createProviderRegistry(): ProviderRegistry;
export function appendAuditLog(
  dataDir: string,
  entry: AuditLogEntry,
  extraSecrets?: Array<string | null | undefined>
): Promise<void>;
export function validateWecomConfig(options?: WecomConfigInput): ValidatedWecomConfig;
export function checkWecomConfig(params?: {
  config?: WecomConfigInput;
  skipNetwork?: boolean;
  fetchImpl?: typeof globalThis.fetch;
}): Promise<WecomCheckReport>;
export function buildWecomWebhookRequest(
  webhookUrl: string,
  text: string
): { url: string; init: RequestInit };
export function buildWecomGetTokenRequest(params: {
  apiBaseUrl: string;
  corpId: string;
  corpSecret: string;
}): { url: string; init: RequestInit };
export function buildWecomAppSendRequest(params: {
  apiBaseUrl: string;
  accessToken: string;
  toUser: string;
  agentId: number;
  text: string;
}): { url: string; init: RequestInit };

export interface CreateInboxItemInput {
  provider?: string;
  text: string;
  from?: string;
  group?: string;
  context_token?: string;
  message_id?: string | number;
  wecom_mode?: 'webhook' | 'app';
  source?: InboxSource;
}

export interface CreateForwardInboxInput {
  text: string;
  from?: string;
  group?: string;
}

export interface CreateWecomInboxInput {
  text: string;
  from?: string;
  group?: string;
  wecom_mode?: 'webhook' | 'app';
}

export interface CreateIlinkInboxInput {
  text: string;
  from: string;
  context_token: string;
  message_id?: string | number;
}

export interface ListInboxFilter {
  provider?: string;
  status?: InboxStatus | string;
}

export interface CreateDraftInput {
  inbox_id: string;
  text: string;
}

export interface ListDraftsFilter {
  inbox_id?: string;
  status?: DraftStatus | string;
}

export interface ApproveDraftOptions {
  approved_by?: string;
}

export interface SendApprovedDraftOptions {
  targetProvider?: string;
}

export interface BridgeOptions {
  baseUrl?: string;
  dataDir?: string;
  fetchImpl?: typeof globalThis.fetch;
  allowlist?: string[] | string;
  minSendIntervalMs?: number;
  maxRetries?: number;
  maxSendRetries?: number;
  retryDelayMs?: number;
  channelVersion?: string;
  wecom?: WecomConfigInput;
  providerRegistry?: ProviderRegistry;
  now?: () => number | Date | string;
  budgets?: import('./owner-gate.js').OwnerGateBudgetsInput;
  verifiedOwnerIds?: string[];
  ownerGate?: Partial<import('./owner-gate.js').OwnerGateOptions>;
}

export interface BridgeInstance extends import('./owner-gate.js').OwnerGateController {
  // Module A
  loginStart(): Promise<LoginStartResult>;
  loginPoll(pollOpts?: { qrcode?: string }): Promise<LoginPollResult>;
  loginStatus(): Promise<BridgeStatus>;
  status(): Promise<BridgeStatus>;
  pollMessages(): Promise<NormalizedInboundMessage[]>;
  sendTextReply(params: SendTextReplyParams): Promise<SendTextReplyResult>;
  logout(): Promise<{ ok: true }>;
  doctor(doctorOpts?: DoctorOptions): Promise<DoctorReport>;

  // Module B
  createInboxItem(input: CreateInboxItemInput): Promise<InboxItem>;
  createForwardInbox(input: CreateForwardInboxInput): Promise<InboxItem>;
  createWecomInbox(input: CreateWecomInboxInput): Promise<InboxItem>;
  createIlinkInbox(input: CreateIlinkInboxInput): Promise<InboxItem>;
  listInbox(filter?: ListInboxFilter): Promise<InboxItem[]>;
  createDraft(input: CreateDraftInput): Promise<DraftItem>;
  listDrafts(filter?: ListDraftsFilter): Promise<DraftItem[]>;
  approveDraft(id: string, options?: ApproveDraftOptions): Promise<DraftItem>;
  rejectDraft(id: string): Promise<DraftItem>;
  getCopyReady(id: string): Promise<CopyReadyResult>;
  sendApprovedDraft(
    id: string,
    options?: SendApprovedDraftOptions
  ): Promise<ProviderDeliveryResult>;
  wecomCheck(checkOpts?: { skipNetwork?: boolean }): Promise<WecomCheckReport>;
  registerProvider(provider: AssistantProvider): void;
  listProviders(): ProviderSummary[];
}

export function createBridge(options?: BridgeOptions): BridgeInstance;

// Standalone convenience functions
export function loginStart(options?: BridgeOptions): Promise<LoginStartResult>;
export function loginPoll(
  options?: BridgeOptions & { qrcode?: string }
): Promise<LoginPollResult>;
export function status(options?: BridgeOptions): Promise<BridgeStatus>;
export function loginStatus(options?: BridgeOptions): Promise<BridgeStatus>;
export function pollMessages(options?: BridgeOptions): Promise<NormalizedInboundMessage[]>;
export function sendTextReply(
  replyParams: SendTextReplyParams,
  bridgeOptions?: BridgeOptions
): Promise<SendTextReplyResult>;
export function logout(options?: BridgeOptions): Promise<{ ok: true }>;
export function doctor(options?: BridgeOptions & DoctorOptions): Promise<DoctorReport>;

export function createInboxItem(
  input: CreateInboxItemInput,
  bridgeOptions?: BridgeOptions
): Promise<InboxItem>;
export function createForwardInbox(
  input: CreateForwardInboxInput,
  bridgeOptions?: BridgeOptions
): Promise<InboxItem>;
export function createWecomInbox(
  input: CreateWecomInboxInput,
  bridgeOptions?: BridgeOptions
): Promise<InboxItem>;
export function createIlinkInbox(
  input: CreateIlinkInboxInput,
  bridgeOptions?: BridgeOptions
): Promise<InboxItem>;
export function listInbox(
  filter?: ListInboxFilter,
  bridgeOptions?: BridgeOptions
): Promise<InboxItem[]>;
export function createDraft(
  input: CreateDraftInput,
  bridgeOptions?: BridgeOptions
): Promise<DraftItem>;
export function listDrafts(
  filter?: ListDraftsFilter,
  bridgeOptions?: BridgeOptions
): Promise<DraftItem[]>;
export function approveDraft(
  id: string,
  approveOptions?: ApproveDraftOptions,
  bridgeOptions?: BridgeOptions
): Promise<DraftItem>;
export function rejectDraft(id: string, bridgeOptions?: BridgeOptions): Promise<DraftItem>;
export function getCopyReady(id: string, bridgeOptions?: BridgeOptions): Promise<CopyReadyResult>;
export function sendApprovedDraft(
  id: string,
  sendOptions?: SendApprovedDraftOptions,
  bridgeOptions?: BridgeOptions
): Promise<ProviderDeliveryResult>;
export function wecomCheck(
  checkOptions?: { skipNetwork?: boolean },
  bridgeOptions?: BridgeOptions
): Promise<WecomCheckReport>;

export function startOwnerPairing(
  pairingOptions?: import('./owner-gate.js').OwnerPairingStartOptions,
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').OwnerPairingStartResult>;
export function verifyOwnerPairing(
  input: import('./owner-gate.js').VerifyOwnerPairingInput,
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').OwnerRecord>;
export function addVerifiedOwner(
  input: import('./owner-gate.js').AddVerifiedOwnerInput | string,
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').OwnerRecord>;
export function removeOwner(
  contactId: string,
  bridgeOptions?: BridgeOptions
): Promise<{ ok: true; removed: boolean; contact_id: string }>;
export function listOwners(
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').OwnerRecord[]>;
export function isVerifiedOwner(contactId: string, bridgeOptions?: BridgeOptions): Promise<boolean>;
export function getContactPolicy(
  contactId: string,
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').ContactPolicyRecord>;
export function setContactPolicy(
  contactId: string,
  spec: import('./owner-gate.js').SetContactPolicyInput,
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').ContactPolicyRecord>;
export function listContactPolicies(
  filter?: { mode?: import('./owner-gate.js').PolicyMode | string; paused?: boolean },
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').ContactPolicyRecord[]>;
export function getBudgets(
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').BudgetsSummary>;
export function setBudgets(
  patch: import('./owner-gate.js').OwnerGateBudgetsInput,
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').BudgetsSummary>;
export function handleInbound(
  input: import('./owner-gate.js').HandleInboundInput,
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').InboundDecision>;
export function recordReply(
  input: import('./owner-gate.js').RecordReplyInput,
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').RecordReplyResult>;
export function listReports(
  filter?: import('./owner-gate.js').ListReportsFilter,
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').OwnerReport[]>;
export function approveReport(
  reportId: string,
  approveOptions?: import('./owner-gate.js').ApproveReportOptions,
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').ApproveReportResult>;
export function dismissReport(
  reportId: string,
  dismissOptions?: import('./owner-gate.js').DismissReportOptions,
  bridgeOptions?: BridgeOptions
): Promise<import('./owner-gate.js').OwnerReport>;

export {
  DEFAULT_OWNER_GATE_BUDGETS,
  DEFAULT_PAIRING_TTL_MS,
  MAX_PAIRING_FAILED_ATTEMPTS,
  MAX_PAIRING_TTL_MS,
  POLICY_FILENAME,
  VALID_POLICY_MODES,
  createOwnerGate,
  estimateTokens,
  parseOwnerCommand,
  type AddVerifiedOwnerInput,
  type ApproveReportOptions,
  type ApproveReportResult,
  type BudgetsSummary,
  type ContactPolicyRecord,
  type ContactUsageToday,
  type DismissReportOptions,
  type HandleInboundInput,
  type InboundDecision,
  type ListReportsFilter,
  type MaxReplyLengthAction,
  type OwnerCommandKind,
  type OwnerGateBudgets,
  type OwnerGateBudgetsInput,
  type OwnerGateController,
  type OwnerGateOptions,
  type OwnerPairingStartOptions,
  type OwnerPairingStartResult,
  type OwnerRecord,
  type OwnerReport,
  type OwnerReportReason,
  type OwnerReportStatus,
  type ParsedOwnerCommand,
  type PolicyMode,
  type RecordReplyInput,
  type RecordReplyResult,
  type RemainingBudgetSnapshot,
  type SetContactPolicyInput,
  type VerifyOwnerPairingInput,
} from './owner-gate.js';

export const login_start: typeof loginStart;
export const login_poll: typeof loginPoll;
export const login_status: typeof status;
export const poll_messages: typeof pollMessages;
export const send_text_reply: typeof sendTextReply;

export {
  DEFAULT_GATEWAY_HOST,
  DEFAULT_GATEWAY_PORT,
  DEFAULT_MAX_BODY_BYTES,
  createGatewayHandler,
  isLoopbackHost,
  resolveGatewayApiKey,
  startGatewayServer,
  type GatewayOptions,
  type RunningGatewayServer,
} from './gateway.js';

export {
  DEFAULT_ADAPTER_TIMEOUT_MS,
  buildAdapterMessagePayload,
  createCommandAdapter,
  createWebhookAdapter,
  runAdapterOnce,
  runCommandOnce,
  runWebhookOnce,
  type AdapterInboundPayload,
  type AdapterReply,
  type CommandAdapterOptions,
  type MessageAdapter,
  type RunAdapterOnceResult,
  type WebhookAdapterOptions,
} from './adapters.js';
