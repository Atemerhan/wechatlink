import type { BridgeInstance, DraftItem } from './index.js';

export const POLICY_FILENAME: string;
export const DEFAULT_PAIRING_TTL_MS: number;
export const MAX_PAIRING_TTL_MS: number;
export const MAX_PAIRING_FAILED_ATTEMPTS: number;
export const VALID_POLICY_MODES: readonly [
  'report-first',
  'free-chat',
  'limited',
  'muted',
  'blocked',
];

export type PolicyMode = 'report-first' | 'free-chat' | 'limited' | 'muted' | 'blocked';
export type MaxReplyLengthAction = 'truncate' | 'reject';

export interface OwnerGateBudgets {
  max_daily_replies_per_contact: number;
  max_daily_tokens_per_contact: number;
  max_global_daily_replies: number;
  max_global_daily_tokens: number;
  min_reply_interval_ms: number;
  max_reply_length: number;
  max_reply_length_action: MaxReplyLengthAction;
}

export const DEFAULT_OWNER_GATE_BUDGETS: Readonly<OwnerGateBudgets>;

export interface OwnerGateBudgetsInput {
  max_daily_replies_per_contact?: number;
  maxDailyRepliesPerContact?: number;
  max_daily_tokens_per_contact?: number;
  maxDailyTokensPerContact?: number;
  max_global_daily_replies?: number;
  maxGlobalDailyReplies?: number;
  max_global_daily_tokens?: number;
  maxGlobalDailyTokens?: number;
  min_reply_interval_ms?: number;
  minReplyIntervalMs?: number;
  max_reply_length?: number;
  maxReplyLength?: number;
  max_reply_length_action?: MaxReplyLengthAction;
  maxReplyLengthAction?: MaxReplyLengthAction;
}

export interface OwnerRecord {
  contact_id: string;
  verified: true;
  verified_via: 'pairing' | 'cli' | 'api' | 'config';
  verified_at: string;
  label?: string;
}

export interface OwnerPairingStartOptions {
  contactId?: string;
  contact_id?: string;
  ttlMs?: number;
  ttl_ms?: number;
  label?: string;
}

export interface OwnerPairingStartResult {
  pairing_id: string;
  code: string;
  expires_at: string;
  ttl_ms: number;
  expected_contact_id: string | null;
}

export interface VerifyOwnerPairingInput {
  contactId?: string;
  contact_id?: string;
  code: string;
  label?: string;
}

export interface AddVerifiedOwnerInput {
  contactId?: string;
  contact_id?: string;
  label?: string;
  verifiedVia?: 'cli' | 'api';
}

export interface RemainingBudgetSnapshot {
  replies: number | null;
  until: string | null;
  daily_replies: number;
  daily_tokens: number;
  global_daily_replies: number;
  global_daily_tokens: number;
}

export interface ContactUsageToday {
  day: string;
  replies: number;
  tokens: number;
  last_reply_at_ms: number | null;
}

export interface ContactPolicyRecord {
  contact_id: string;
  mode: PolicyMode;
  max_replies: number | null;
  remaining_replies: number | null;
  until: string | null;
  paused: boolean;
  paused_reason?: string;
  paused_cap_type?: string;
  paused_at?: string;
  updated_at: string | null;
  updated_by?: string;
  note?: string;
  max_daily_replies?: number;
  max_daily_tokens?: number;
  min_reply_interval_ms?: number;
  max_reply_length?: number;
  usage_today: ContactUsageToday;
  remaining: RemainingBudgetSnapshot;
}

export interface SetContactPolicyInput {
  mode: PolicyMode;
  maxReplies?: number | null;
  max_replies?: number | null;
  remainingReplies?: number | null;
  remaining_replies?: number | null;
  replies?: number | null;
  count?: number | null;
  until?: string | number | null;
  note?: string;
  updatedBy?: string;
  updated_by?: string;
  maxDailyReplies?: number | null;
  max_daily_replies?: number | null;
  maxDailyTokens?: number | null;
  max_daily_tokens?: number | null;
  minReplyIntervalMs?: number | null;
  min_reply_interval_ms?: number | null;
  maxReplyLength?: number | null;
  max_reply_length?: number | null;
}

export interface BudgetsSummary {
  budgets: OwnerGateBudgets;
  usage: {
    day: string;
    global_replies: number;
    global_tokens: number;
    active_contacts: number;
  };
}

export type OwnerReportReason =
  | 'report-first'
  | 'limited-exhausted'
  | 'limited-expired'
  | 'cap-exceeded'
  | 'reply-too-long';

export type OwnerReportStatus = 'pending' | 'approved' | 'dismissed';

export interface OwnerReport {
  id: string;
  contact_id: string;
  contact_display_name?: string;
  reason: OwnerReportReason | (string & {});
  cap_type?: string;
  status: OwnerReportStatus;
  summary: string;
  text_length: number;
  inbox_id: string | null;
  draft_id: string | null;
  context_token: string | null;
  owner_ids: string[];
  owner_configured: boolean;
  notification_text: string;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  resolution: Record<string, unknown> | null;
}

export type OwnerCommandKind =
  | 'approve-once'
  | 'approve-n'
  | 'free-chat'
  | 'mute'
  | 'block'
  | 'custom-reply'
  | 'report-first';

export interface ParsedOwnerCommand {
  kind: OwnerCommandKind;
  target: string | null;
  count?: number;
  reply_text?: string;
}

export interface HandleInboundInput {
  contactId?: string;
  contact_id?: string;
  from_user_id?: string;
  text?: string | null;
  displayName?: string;
  display_name?: string;
  suggestedReply?: string;
  suggested_reply?: string;
  provider?: string;
  contextToken?: string | null;
  context_token?: string | null;
  messageId?: string | number | null;
  message_id?: string | number | null;
  group?: string;
}

export type InboundDecision =
  | {
      action: 'reply-allowed';
      contact_id: string;
      mode: 'free-chat' | 'limited';
      remaining: RemainingBudgetSnapshot;
    }
  | {
      action: 'report';
      reason: OwnerReportReason | (string & {});
      cap_type?: string;
      contact_id: string;
      mode: PolicyMode;
      report: OwnerReport;
      remaining: RemainingBudgetSnapshot;
    }
  | {
      action: 'drop';
      reason: 'muted' | 'blocked' | 'min-interval';
      retry_after_ms?: number;
      contact_id: string;
      mode: PolicyMode;
      remaining?: RemainingBudgetSnapshot;
    }
  | {
      action: 'owner-command';
      owner_id: string;
      executed: boolean;
      command?: Record<string, unknown>;
      report?: OwnerReport | null;
      policy?: ContactPolicyRecord | null;
      draft?: DraftItem | null;
      owner?: OwnerRecord;
      error?: string;
      message?: string;
      candidates?: string[];
    };

export interface RecordReplyInput {
  contactId?: string;
  contact_id?: string;
  text: string;
  reportId?: string;
  report_id?: string;
  onTooLong?: MaxReplyLengthAction;
  on_too_long?: MaxReplyLengthAction;
}

export type RecordReplyResult =
  | {
      allowed: true;
      contact_id: string;
      text: string;
      truncated: boolean;
      original_length: number;
      mode_after: PolicyMode;
      remaining: RemainingBudgetSnapshot;
    }
  | {
      allowed: false;
      action: 'report' | 'drop';
      reason:
        | 'cap-exceeded'
        | 'reply-too-long'
        | 'min-interval'
        | 'blocked'
        | 'report-first'
        | 'limited-exhausted'
        | 'limited-expired';
      cap_type?: string;
      retry_after_ms?: number;
      contact_id: string;
      original_length?: number;
      max_reply_length?: number;
      report?: OwnerReport;
      remaining?: RemainingBudgetSnapshot;
    };

export interface ListReportsFilter {
  status?: OwnerReportStatus | string;
  contactId?: string;
  contact_id?: string;
}

export interface ApproveReportOptions {
  action?: Exclude<OwnerCommandKind, 'report-first'>;
  count?: number;
  replies?: number;
  until?: string | number;
  replyText?: string;
  reply_text?: string;
  approvedBy?: string;
  approved_by?: string;
}

export interface ApproveReportResult {
  report: OwnerReport | null;
  policy: ContactPolicyRecord;
  draft: DraftItem | null;
}

export interface DismissReportOptions {
  dismissedBy?: string;
  dismissed_by?: string;
}

export interface OwnerGateOptions {
  dataDir: string;
  assistantQueue?: Pick<
    BridgeInstance,
    'createInboxItem' | 'createDraft' | 'approveDraft' | 'rejectDraft'
  >;
  now?: () => number | Date | string;
  budgets?: OwnerGateBudgetsInput;
  verifiedOwnerIds?: string[];
  getExtraSecrets?: () => Promise<Array<string | null | undefined>>;
}

export interface OwnerGateController {
  startOwnerPairing(options?: OwnerPairingStartOptions): Promise<OwnerPairingStartResult>;
  verifyOwnerPairing(input: VerifyOwnerPairingInput): Promise<OwnerRecord>;
  addVerifiedOwner(input: AddVerifiedOwnerInput | string): Promise<OwnerRecord>;
  verifyOwner(input: AddVerifiedOwnerInput | string): Promise<OwnerRecord>;
  removeOwner(contactId: string): Promise<{ ok: true; removed: boolean; contact_id: string }>;
  listOwners(): Promise<OwnerRecord[]>;
  isVerifiedOwner(contactId: string): Promise<boolean>;
  getContactPolicy(contactId: string): Promise<ContactPolicyRecord>;
  getPolicy(contactId: string): Promise<ContactPolicyRecord>;
  setContactPolicy(contactId: string, spec: SetContactPolicyInput): Promise<ContactPolicyRecord>;
  setPolicy(contactId: string, spec: SetContactPolicyInput): Promise<ContactPolicyRecord>;
  listContactPolicies(filter?: { mode?: PolicyMode | string; paused?: boolean }): Promise<
    ContactPolicyRecord[]
  >;
  listPolicies(filter?: { mode?: PolicyMode | string; paused?: boolean }): Promise<
    ContactPolicyRecord[]
  >;
  getBudgets(): Promise<BudgetsSummary>;
  setBudgets(patch: OwnerGateBudgetsInput): Promise<BudgetsSummary>;
  handleInbound(input: HandleInboundInput): Promise<InboundDecision>;
  recordReply(input: RecordReplyInput): Promise<RecordReplyResult>;
  listReports(filter?: ListReportsFilter): Promise<OwnerReport[]>;
  approveReport(reportId: string, options?: ApproveReportOptions): Promise<ApproveReportResult>;
  dismissReport(reportId: string, options?: DismissReportOptions): Promise<OwnerReport>;
}

export function estimateTokens(text: string | null | undefined): number;
export function parseOwnerCommand(text: string | null | undefined): ParsedOwnerCommand | null;
export function createOwnerGate(params: OwnerGateOptions): OwnerGateController;
