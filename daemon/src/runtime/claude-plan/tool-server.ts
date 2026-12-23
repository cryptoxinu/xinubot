/**
 * Xinu's in-process MCP server for a Claude-plan session. It offers exactly the 18 always-loaded tools and the bot's
 * pins; each handler routes to the one tool executor, so policy, labels, step limits and audit are the native lane's
 * (R-147). A private result never reaches a child whose provider may train (R-114); redaction runs before anything is
 * returned (rule 11). The runtime watches `expected` against the init tool list.
 */
import type { Redactor } from '../../ports.ts';
import type { JsonObject, RunRef, ToolExecutor, ToolSet } from './contracts.ts';
import type { SdkMcpServerConfig, SdkTool, SdkToolResult } from './transport.ts';

/** The MCP name a Xinu tool is exposed under. */
export const mcpName = (tool: string): string => `mcp__xinu__${tool}`;

/** What the runtime gives the server: the live run, the executor, the redactor, the train gate, and callbacks. */
export interface ToolHost {
  run(): RunRef;
  executor: ToolExecutor;
  redactor: Redactor;
  /** True when the provider may train, so a private result must not be returned (R-114). */
  mayTrain: boolean;
  signal: AbortSignal;
  onToolEvent(e: { tool: string; status: 'ok' | 'denied' | 'error' }): void;
  /** The turn must end and the run wait in needs_owner (rule 9). */
  onNeedsApproval(actionId: string): void;
  /** A private result in a clean turn stays in the daemon; the run finishes on an allowed provider (R-114). */
  onPrivateWithheld(tool: string): void;
}

const errorResult = (text: string): SdkToolResult => ({ content: [{ type: 'text', text }], isError: true });

function makeHandler(host: ToolHost, tool: string): (args: JsonObject) => Promise<SdkToolResult> {
  return async (args) => {
    const operation = typeof args['operation'] === 'string' ? args['operation'] : '';
    const inner = (args['args'] ?? {}) as JsonObject;
    let outcome;
    try {
      outcome = await host.executor.call(host.run(), { tool, operation, args: inner }, host.signal);
    } catch {
      // The executor never throws for a policy block; a throw here is a real failure of the call.
      host.onToolEvent({ tool, status: 'error' });
      return errorResult('tool_failed');
    }
    switch (outcome.status) {
      case 'ok': {
        if (host.mayTrain && outcome.result.labels.private) {
          host.onPrivateWithheld(tool);
          host.onToolEvent({ tool, status: 'denied' });
          return errorResult('provider_not_allowed');
        }
        host.onToolEvent({ tool, status: 'ok' });
        const { text } = host.redactor.redact(outcome.result.text, 'provider');
        return { content: [{ type: 'text', text }] };
      }
      case 'blocked':
        host.onToolEvent({ tool, status: 'denied' });
        return errorResult(`policy_blocked: ${outcome.message}`);
      case 'needs_approval':
        host.onNeedsApproval(outcome.actionId);
        host.onToolEvent({ tool, status: 'denied' });
        return errorResult('needs_approval');
      case 'error':
        host.onToolEvent({ tool, status: 'error' });
        return errorResult(outcome.code);
    }
  };
}

/** Builds the server config and the exact tool-name list the runtime checks the init message against. */
export function buildToolServer(
  toolset: ToolSet,
  host: ToolHost,
): { server: SdkMcpServerConfig; expected: string[] } {
  const tools: SdkTool[] = toolset.tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.parameters,
    handler: makeHandler(host, t.name),
    // Every Xinu tool reaches the gate; none is read-only-known in advance, so it is marked destructive so the host
    // classifier cannot approve it in our place (SDK annotation note).
    annotations: { readOnlyHint: false, destructiveHint: true },
  }));
  const server: SdkMcpServerConfig = { name: 'xinu', version: '1', tools, alwaysLoad: true };
  const expected = toolset.tools.map((t) => mcpName(t.name));
  return { server, expected };
}
