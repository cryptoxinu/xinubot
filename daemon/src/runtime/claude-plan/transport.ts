/**
 * The one seam over the Claude Agent SDK. The real adapter in `sdk-transport.ts` loads
 * `@anthropic-ai/claude-agent-sdk` on first use; tests drive a fake. The message shapes are the subset of the SDK's own
 * message union that this lane reads (docs read 2026-12-23: `query()`, the `system`/`assistant`/`stream_event`/`result`
 * messages, `createSdkMcpServer`, `canUseTool`).
 */
import type { JsonObject } from './contracts.ts';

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
  model: string;
  /** A custom string, so Claude Code's own system prompt is replaced by ours. */
  systemPrompt: string;
  /** `[]`: no user, project or local settings are read. */
  settingSources: readonly string[];
  strictMcpConfig: true;
  /** Built-in tool names removed from context. */
  disallowedTools: readonly string[];
  /** Nothing is pre-approved; every call falls through to `canUseTool`. */
  allowedTools: readonly string[];
  mcpServers: Record<string, SdkMcpServerConfig>;
  /** No hooks, no sub-agents, no skills. */
  hooks: Record<string, never>;
  agents: Record<string, never>;
  permissionMode: 'default';
  includePartialMessages: true;
  maxTurns: number;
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
}
export type SdkContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: JsonObject }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };
export interface SdkAssistantMessage {
  type: 'assistant';
  message: { content: SdkContentBlock[] };
}
export interface SdkStreamEvent {
  type: 'stream_event';
  event: { type: string; delta?: { type: string; text?: string }; ttft_ms?: number };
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
  'success' | 'error_max_turns' | 'error_during_execution' | 'error_max_budget_usd';
export interface SdkResultMessage {
  type: 'result';
  subtype: SdkResultSubtype;
  usage?: SdkUsage;
  modelUsage?: Record<string, SdkModelUsage>;
  total_cost_usd?: number;
  result?: string;
  /** Set by the vendor when a plan or rate limit is hit, with a reset time where it gives one. */
  limit?: { kind: 'plan' | 'rate'; resetAt?: number };
  /** Set when the login has expired. */
  authError?: boolean;
}
export type SdkMessage = SdkInitMessage | SdkAssistantMessage | SdkStreamEvent | SdkResultMessage;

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
  push(m: SdkUserMessage): void;
  interrupt(): Promise<void>;
  setModel(model: string | undefined): Promise<void>;
  close(): Promise<void>;
}
export interface SubscriptionTransport {
  open(o: TransportOptions): SubscriptionSession;
}
