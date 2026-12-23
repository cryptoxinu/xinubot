/**
 * TEMPORARY STAND-IN for the interfaces this lane consumes from lanes that are not yet merged into this branch
 * (change request L39-CR). L05 owns `AgentRuntime`, the tool executor and the run context; L06 owns `PolicyEngine`.
 * Neither is built in this tree, so this lane states the subset it uses here, with the shapes of `07-contracts.md`
 * section 7. When those lanes land this file is deleted and the imports repoint to `daemon/src/runtime/` and
 * `daemon/src/policy/`.
 *
 * Reconciled 2026-12-23 with the real, unmerged L03 (`t3/reliable-action-effects`) and L04
 * (`t3/multi-provider-model-layer`): `Labels`, `Mode` and `Origin` are proto's own types, imported here, not redefined;
 * the model catalogue and the streaming `ModelClient` are L04's (`daemon/src/models/types.ts`) and this runtime lane
 * does not carry a second copy of them; L03's `runs` row already has `lane: 'native' | 'runtime'`, which is how the
 * engine selects this lane. `RunRef` below is the narrow run context L05 hands the executor, not L03's full `Run` row.
 */
import type { ErrorCode, Json, JsonObject, Labels, Mode, Origin } from '@xinu/proto';

export type { ErrorCode, Json, JsonObject, Labels, Mode, Origin };

/** Usage of one turn, mapped from the runtime's own report. Tokens are those the vendor reports. */
export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** The vendor's own estimate, never billed; the plan is the source of truth (R-117e). */
  estimatedCostUsd: number;
  /** One per model the turn touched, by model id. */
  byModel: Record<string, { inputTokens: number; outputTokens: number; estimatedCostUsd: number }>;
}

/** 07-contracts §7, runtime/. `SessionSpec`, `TurnInput` and `RuntimeEvent` are L05's; these are the SDK path's shapes. */
export interface SessionSpec {
  threadId: string;
  bot: string;
  space: string;
  /** The provider-qualified model the resolver chose, e.g. `claude-sonnet-5-6`. */
  model: string;
  /** The frozen Xinu prefix; the assistant's own system prompt. */
  systemPrompt: string;
  /** `no` only when the owner signed it so (R-114). */
  trains: 'no' | 'yes' | 'unknown';
  /** The labels of the context read into the thread so far. */
  labels: Labels;
  /** The login settings folder for this profile (no secret; Claude Code owns the login there). */
  loginDir: string;
  /** The child's empty working folder. */
  workDir: string;
}
export type TextPart = { kind: 'text'; text: string };
export type ImagePart = { kind: 'image'; mediaType: string; base64: string };
export type InputPart = TextPart | ImagePart;
export interface TurnInput {
  parts: InputPart[];
}
export type RuntimeEvent =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; tool: string; status: 'ok' | 'denied' | 'error' }
  | { kind: 'usage'; usage: TurnUsage }
  | { kind: 'notice'; code: string; text: string }
  | { kind: 'done'; reason: DoneReason }
  | { kind: 'error'; code: ErrorCode; message: string };
export type DoneReason =
  | 'succeeded'
  | 'needs_approval'
  | 'cancelled'
  | 'provider_quota'
  | 'provider_capacity'
  | 'needs_sign_in'
  | 'provider_not_allowed'
  | 'provider_error';
export interface SessionHandle {
  sessionId: string;
}
export interface AgentRuntime {
  start(spec: SessionSpec): Promise<SessionHandle>;
  send(input: TurnInput): AsyncIterable<RuntimeEvent>;
  steer(text: string): void;
  interrupt(): void;
  stop(): Promise<void>;
}

/** 07-contracts §7, policy/. Only the shapes the gate reads. */
export interface Decision {
  answer: 'allow' | 'ask' | 'block';
  floor: boolean;
  grantId?: string;
}
export interface ProposedAction {
  run: RunRef;
  tool: string;
  operation: string;
  args: JsonObject;
  labels: Labels;
}
export interface PolicyEngine {
  evaluate(p: ProposedAction): Promise<Decision>;
  requestApproval(p: ProposedAction): Promise<ApprovalOutcome>;
}
export type ApprovalOutcome =
  { outcome: 'approved'; actionId: string } | { outcome: 'denied' } | { outcome: 'expired' };

/**
 * The one tool executor both lanes share (L05 owns it). It runs a Xinu tool call under the run context: policy, labels,
 * digests, step limits, redaction and audit, then the tool itself. `07-contracts.md` §7 `Tool.run`/`PolicyEngine`.
 */
export interface RunRef {
  runId: string;
  threadId: string;
  bot: string;
  space: string;
  mode: Mode;
  attended: boolean;
  source: Origin;
  parentId: string | null;
}
export interface ToolDescriptor {
  /** The Xinu tool name, e.g. `files`, `tool_search`. The MCP name is `mcp__xinu__<name>`. */
  name: string;
  description: string;
  /** JSON Schema for `{ operation, args }`. */
  parameters: JsonObject;
  load: 'always' | 'deferred';
}
export interface ToolSet {
  tools: ToolDescriptor[];
}
export interface ToolResult {
  /** Already redacted by the executor. */
  text: string;
  origin: Origin;
  labels: Labels;
}
export type ToolOutcome =
  | { status: 'ok'; result: ToolResult }
  | { status: 'blocked'; message: string }
  | { status: 'needs_approval'; actionId: string }
  | { status: 'error'; code: ErrorCode; message: string };
export interface ToolExecutor {
  /** The always-loaded tools and the bot's pins, as the MCP server must expose them. */
  toolset(bot: string): ToolSet;
  /** Runs one call to completion under the run context. Never throws for a policy block; returns an outcome. */
  call(
    run: RunRef,
    call: { tool: string; operation: string; args: JsonObject },
    signal: AbortSignal,
  ): Promise<ToolOutcome>;
}
