/**
 * The one seam over the Claude Agent SDK. The real adapter in `sdk-transport.ts` loads
 * `@anthropic-ai/claude-agent-sdk` on first use; tests drive a fake. The message shapes are the subset of the SDK's own
 * message union that this lane reads (docs read 2026-12-23: `query()`, the `system`/`assistant`/`stream_event`/`result`
 * messages, `createSdkMcpServer`, `canUseTool`).
 */
import type { JsonObject, ModelEffort } from '@xinu/proto';

/** A tool-permission decision, as the SDK's `canUseTool` returns. */
export type PermissionResult =
  | { behavior: 'allow'; updatedInput?: JsonObject }
  | { behavior: 'deny'; message: string; interrupt?: boolean };
export type CanUseTool = (toolName: string, input: JsonObject) => Promise<PermissionResult>;

/** An in-process MCP tool, the shape `tool()` makes; the handler runs in our process. */
export interface SdkTool {
  name: string;
  description: string;
  /** The raw Zod-or-JSON-Schema shape; the fake only needs the name, the real adapter builds a Zod shape. */
  inputSchema: JsonObject;
  handler: (args: JsonObject) => Promise<SdkToolResult>;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
}
export interface SdkToolResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}
export interface SdkMcpServerConfig {
  name: string;
  version: string;
  tools: SdkTool[];
  /** Keep this server's tools in the initial prompt, like the native lane's always-loaded tools. */
  alwaysLoad: boolean;
}

/** The lockdown-built options handed to `query()`. Only the fields this lane sets. */
export interface TransportOptions {
  effort?: ModelEffort;
  model: string;
  /** A custom string, so Claude Code's own system prompt is replaced by ours. */
  systemPrompt: string;
  /** `[]`: no user, project or local settings are read. */
  settingSources: readonly string[];
  strictMcpConfig: true;
  /**
   * The allow-list of Claude Code's own built-in tools to load: empty, so none loads, whatever new ones a later SDK
   * adds (N18). This is the real limit; `disallowedTools` stays as a named belt-and-suspenders for the known ones.
   */
  tools: readonly string[];
  /** Built-in tool names removed from context (belt-and-suspenders beside the empty `tools` allow-list). */
  disallowedTools: readonly string[];
  /** Nothing is pre-approved; every call falls through to `canUseTool`. */
  allowedTools: readonly string[];
  mcpServers: Record<string, SdkMcpServerConfig>;
  /** No hooks, no sub-agents, no skills. */
  hooks: Record<string, never>;
  agents: Record<string, never>;
  permissionMode: 'default';
  /**
   * The SDK writes each conversation to a transcript (`projects/…/<id>.jsonl`) in the settings folder unless this is
   * false; the daemon's history is the one truth, so no session is kept on disk (LN-10). The lane always sets false.
   */
  persistSession: false;
  includePartialMessages: true;
  maxTurns: number;
  /**
   * Extra CLI flags passed straight to the program (`Record<flag, value|null>`, a `null` value meaning a bare switch).
   * The lane sets `disable-slash-commands` so the program runs no `/command` it finds in a message (LN-22).
   */
  extraArgs: Record<string, string | null>;
  /** A clean environment with no `ANTHROPIC_API_KEY`, so the turn draws from the plan. */
  env: Record<string, string>;
  cwd: string;
  pathToClaudeCodeExecutable?: string;
  canUseTool: CanUseTool;
}

export interface SdkInitMessage {
  type: 'system';
  subtype: 'init';
  /** "none" when signed in with a plan rather than a key. Anything else is refused. */
  apiKeySource: string;
  model: string;
  tools: string[];
  mcp_servers: { name: string; status: string }[];
  /** The Claude Code program version running the session's turns; pinned against the program version, not the SDK's (LN-12). */
  claude_code_version?: string;
}

/**
 * The identity of the signed-in account, from the account block. Used to catch a swap to another login (LN-4). The
 * published `AccountInfo` carries no stable `uuid`, so identity is the owner's `email` and `organization` together.
 */
export interface SdkAccount {
  email?: string;
  organization?: string;
}

/**
 * What `query().initializationResult()` answers (SDKControlInitializeResponse): the account and the available models,
 * read once at open — before the first message — as the early part of the readiness check (LN-2). The authoritative
 * apiKeySource, tool list and MCP status arrive only in the `init` system frame, which the program emits after the
 * first message, so the full check (`verifyInit`) runs on that frame.
 */
export interface SdkInitResult {
  account: SdkAccount | null;
}
/** A non-init system frame (compaction boundary, status, mcp update). It is not an authoritative tool list. */
export interface SdkSystemFrame {
  type: 'system';
  subtype: 'compact_boundary' | 'status' | 'mcp_servers';
  tools?: string[];
}
export type SdkContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: JsonObject }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };
/**
 * One of `SDKAssistantMessageError`: a sign-in or request error carried on the assistant frame itself. The failing
 * result that follows can have `is_error: true` and NO `api_error_status`, so the assistant frame's `error` is the one
 * reliable signal of a lost sign-in (LN-7). `authentication_failed`, `oauth_org_not_allowed` and `account_on_hold`
 * mean the plan login is bad or gone; `billing_error` means a billing problem (lapse, LN-4).
 */
export type SdkAssistantError =
  | 'authentication_failed'
  | 'oauth_org_not_allowed'
  | 'account_on_hold'
  | 'verification_required'
  | 'billing_error'
  | 'rate_limit'
  | 'overloaded'
  | 'invalid_request'
  | 'model_not_found'
  | 'server_error'
  | 'max_output_tokens'
  | 'cloud_credential_error'
  | 'unknown';
export interface SdkAssistantMessage {
  type: 'assistant';
  message: { content: SdkContentBlock[] };
  /** Present when the turn failed on this frame; a sign-in error here is read even if the result carries no status. */
  error?: SdkAssistantError;
}
export interface SdkStreamEvent {
  type: 'stream_event';
  /** `message_delta` ends one message of the model, and says why. */
  event: {
    type: string;
    delta?: { type?: string; text?: string; stop_reason?: string | null };
    ttft_ms?: number;
  };
}
export interface SdkUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}
export interface SdkModelUsage {
  inputTokens: number;
  outputTokens: number;
  costUSD: number;
}
export type SdkResultSubtype =
  | 'success'
  | 'error_max_turns'
  | 'error_during_execution'
  | 'error_max_budget_usd'
  | 'error_max_structured_output_retries';
/**
 * The documented result shape (code.claude.com/docs/en/agent-sdk/typescript, read 2026-12-23). A failed API request,
 * sign-in or rate limit ends the turn with `subtype: 'success'` **and** `is_error: true`; the HTTP status of that error
 * is `api_error_status`. `usage` is per-turn in a streaming-input session; `modelUsage` and `total_cost_usd` are the
 * running totals of the whole `query()` call, so a per-turn cost is their delta (A7), never the raw total.
 */
export interface SdkResultMessage {
  type: 'result';
  subtype: SdkResultSubtype;
  /** True when the turn ended in an error even though the subtype is still `success`; read it before `result`. */
  is_error?: boolean;
  /** The HTTP status of the API error that ended the turn, else absent or null. */
  api_error_status?: number | null;
  /** Why the last message of the model ended. `refusal`: its provider ended it, whatever the other fields say (L42e). */
  stop_reason?: string | null;
  usage?: SdkUsage;
  modelUsage?: Record<string, SdkModelUsage>;
  total_cost_usd?: number;
  result?: string;
  /** When the stored login is expected to end, as an ISO 8601 time. Absent when no date is known. */
  credential_expires_at?: string;
}
/** Emitted when the session meets a rate or plan limit (SDKRateLimitEvent, docs read 2026-12-23). */
export interface SdkRateLimitEvent {
  type: 'rate_limit_event';
  rate_limit_info: {
    status: 'allowed' | 'allowed_warning' | 'rejected';
    resetsAt?: number;
    utilization?: number;
    /** `credits_required`: a subscription whose included usage is spent; it cannot continue without bought credits. */
    errorCode?: 'credits_required';
    canUserPurchaseCredits?: boolean;
    hasChargeableSavedPaymentMethod?: boolean;
    /** On a warning (`allowed_warning`), whether the account has usage credits (paid overage) turned on. */
    overageEnabled?: boolean;
    /** Paid overage is ALREADY being spent on this turn — true at any status, not only a warning (LN-23). */
    isUsingOverage?: boolean;
    /** The same fact under the other published name; either one ends the turn and lapses billing (LN-23). */
    overageInUse?: boolean;
  };
}
export type SdkMessage =
  | SdkInitMessage
  | SdkSystemFrame
  | SdkAssistantMessage
  | SdkStreamEvent
  | SdkResultMessage
  | SdkRateLimitEvent;

export interface SdkUserMessage {
  type: 'user';
  message: {
    role: 'user';
    content: (
      | { type: 'text'; text: string }
      | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
    )[];
  };
}

export interface SubscriptionSession {
  messages(): AsyncIterable<SdkMessage>;
  /** Buffered programs check at the actual write, after any startup conversation. */
  readonly gatesSend?: true;
  readonly singleTurn?: true;
  /**
   * `beforeSend` is asked right before a request goes out for this message, and again before each later one that goes out
   * ahead of its words (a test of the program). Its first yes uses the turn; a later no only keeps the words here.
   */
  push(m: SdkUserMessage, beforeSend?: () => boolean): void;
  /** The early readiness check (account, models), resolved before the first message goes out (LN-2). */
  initializationResult(): Promise<SdkInitResult>;
  interrupt(): Promise<void>;
  /**
   * The turn is over for the runtime, which is about to keep its words. A program that can only be checked after a turn is
   * checked now, if it was not yet, and what is wrong goes to `canUseTool` before this returns.
   */
  cutOff?(): void;
  close(): Promise<void>;
}
export interface SubscriptionTransport {
  open(o: TransportOptions): SubscriptionSession;
}
