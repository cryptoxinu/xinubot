/**
 * Xinu's in-process MCP server for a Claude-plan session. It offers exactly the always-loaded tools and the bot's pins
 * from the frozen prefix; each handler routes to the ONE tool executor the native lane uses, so policy, labels, step
 * limits, approvals, waits, effects and audit are the native lane's, not a second path (R-147, ruling 2a). A private
 * result never reaches a provider that may train (R-114); redaction runs before anything is returned (rule 11). The
 * runtime checks the init tool list against `expected`.
 *
 * The SDK offers every Xinu tool under one wrapper input `{ operation, args }` (sdk-transport builds that Zod shape).
 * The handler maps it to the executor's `ToolCall` form, where the operation rides inside `args` as `op`
 * (`targetOf`/`fieldsOf` in tools/outcome.ts), and gives the call a stable id made from the run and a per-session
 * counter (ruling 2a), so a retry of the same model turn is the same call.
 */
import type { JsonObject } from '@xinu/proto';
import { LeaseLost, LegEnded, type RunContext } from '../../engine/types.ts';
import type { Redactor } from '../../ports.ts';
import { plainText } from '../history.ts';
import { refOf } from '../../tools/outcome.ts';
import type { Called, ToolExecutor } from '../../tools/types.ts';
import type { SdkMcpServerConfig, SdkTool, SdkToolResult } from './transport.ts';

/** The MCP name a Xinu tool is exposed under. */
export const mcpName = (tool: string): string => `mcp__xinu__${tool}`;

/** The tool descriptors the server exposes: the frozen prefix's `tools` (name, description, JSON-Schema parameters). */
export interface ToolDescriptor {
  name: string;
  description: string;
  parameters: JsonObject;
}

/** What a tool call came to, as the runtime needs it for its events and its turn end. */
export interface ToolReport {
  callId: string;
  name: string;
  outcome: 'ok' | 'denied' | 'error';
  summary: string;
  /** Set when the call waits for the owner (approval, question, …): the turn must end and the run wait (rule 9). */
  wait?: { needs: NonNullable<Called['wait']>['needs']; stepId: string; ref: string; expiresAt: number };
  /** Set when a private result was withheld from a training provider (R-114). */
  privateWithheld?: true;
  /** The call never began: this leg of the run is over, or the run is no longer this worker's. The turn ends with it. */
  over?: LegEnded | LeaseLost;
}

/** What the runtime gives the server: the live run context, the executor, the redactor, the train gate, and callbacks. */
export interface ToolHost {
  run(): RunContext;
  executor: ToolExecutor;
  redactor: Redactor;
  /** True when the provider may train, so a private result must not be returned (R-114). */
  mayTrain: boolean;
  /** A stable id for this call, made from the run and the running number of the call (ruling 2a). */
  nextCallId(): string;
  onStarted(callId: string, name: string, summary: string): void;
  onFinished(report: ToolReport): void;
}

const errorResult = (text: string): SdkToolResult => ({ content: [{ type: 'text', text }], isError: true });
const okResult = (text: string): SdkToolResult => ({ content: [{ type: 'text', text }] });

/** The operation and inner args the model sent under the wrapper schema `{ operation, args }`. */
function unwrap(args: JsonObject): { op: string; inner: JsonObject } {
  const op = typeof args['operation'] === 'string' ? args['operation'] : '';
  const raw = args['args'];
  const inner = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {};
  return { op, inner };
}

function makeHandler(host: ToolHost, tool: string): (args: JsonObject) => Promise<SdkToolResult> {
  return async (args) => {
    const { op, inner } = unwrap(args);
    const callId = host.nextCallId();
    // The operation rides in `args` as `op`; put it last so the model cannot shadow it with a field of its own.
    const call = { id: callId, name: tool, args: { ...inner, op } };
    const summary = host.executor.describe({ name: tool, args: call.args });
    host.onStarted(callId, tool, summary);
    let called: Called;
    try {
      called = await host.executor.call(call, host.run());
    } catch (e) {
      if (e instanceof LegEnded || e instanceof LeaseLost) {
        host.onFinished({ callId, name: tool, outcome: 'error', summary, over: e });
        return errorResult('not started');
      }
      // The executor never throws for a policy block or a tool error; a throw here is a real failure of the call.
      host.onFinished({ callId, name: tool, outcome: 'error', summary });
      return errorResult('tool_failed');
    }
    // A call that waits (approval, question, …) ends the turn; the run waits in needs_owner (rule 9).
    if (called.wait !== undefined) {
      host.onFinished({
        callId,
        name: tool,
        outcome: 'denied',
        summary,
        wait: {
          needs: called.wait.needs,
          stepId: called.stepId,
          ref: refOf(called.stepId, called.wait),
          expiresAt: called.wait.expiresAt,
        },
      });
      return errorResult('waiting for the owner');
    }
    if (called.code !== undefined || called.isError === true) {
      host.onFinished({
        callId,
        name: tool,
        outcome: called.code === undefined ? 'error' : 'denied',
        summary,
      });
      const { text } = host.redactor.redact(
        plainText(called.content) || (called.code ?? 'tool_failed'),
        'provider',
      );
      return errorResult(text);
    }
    // A clean, private result is kept in the daemon when the provider may train; the run finishes elsewhere (R-114).
    if (host.mayTrain && called.labels?.private === true) {
      host.onFinished({ callId, name: tool, outcome: 'denied', summary, privateWithheld: true });
      return errorResult('provider_not_allowed');
    }
    host.onFinished({ callId, name: tool, outcome: 'ok', summary });
    const { text } = host.redactor.redact(plainText(called.content), 'provider');
    return okResult(text);
  };
}

/** Builds the server config and the exact tool-name list the runtime checks the init message against. */
export function buildToolServer(
  tools: readonly ToolDescriptor[],
  host: ToolHost,
): { server: SdkMcpServerConfig; expected: string[] } {
  const sdkTools: SdkTool[] = tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.parameters,
    handler: makeHandler(host, t.name),
    // Every Xinu tool reaches the gate and then the executor; none is read-only-known in advance, so it is marked
    // destructive so the host classifier cannot approve it in our place (SDK annotation note).
    annotations: { readOnlyHint: false, destructiveHint: true },
  }));
  const server: SdkMcpServerConfig = { name: 'xinu', version: '1', tools: sdkTools, alwaysLoad: true };
  const expected = tools.map((t) => mcpName(t.name));
  return { server, expected };
}
