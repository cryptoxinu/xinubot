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
import type { Json, JsonObject, Labels } from '@xinu/proto';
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
  /** The args the model sent (operation folded in as `op`), so the call can be recorded in history (N3). */
  args: Json;
  /** What the call returned, so its result is recorded in history beside the call (N3). `null` for a wait. */
  result: Pick<Called, 'content' | 'isError' | 'labels'> | null;
  /** Set when the call waits for the owner (approval, question, …): the turn must end and the run wait (rule 9). */
  wait?: { needs: NonNullable<Called['wait']>['needs']; stepId: string; ref: string; expiresAt: number };
  /** Set when a result was withheld from the provider (R-114, N6), whether a clean result or an error (LN-9). */
  privateWithheld?: true;
  /** Why it was withheld: a training provider (`train`) or a space that forbids this provider (`space`) — for wording (LN-20). */
  withheld?: 'train' | 'space';
  /** Why this program may not go on with the work (R-736): the result is kept, and it gets none of it. */
  astray?: string;
}

/** What the runtime gives the server: the live run context, the executor, the redactor, the train gate, and callbacks. */
export interface ToolHost {
  run(): RunContext;
  executor: ToolExecutor;
  redactor: Redactor;
  /** The last hand on the answer of a call: a value of the vault that this provider alone may read (R-728). */
  fill?: (text: string) => string;
  /** True when the provider may train, so a private result must not be returned (R-114). */
  mayTrain: boolean;
  /** Whether a result with these labels may go to this provider under the space policy, checked per result (N6). */
  maySee(labels: Labels | undefined): boolean;
  /** Why this program may not do the work any more, asked after each call: its model is asked again with the result. */
  astray?(): string | null;
  /** A stable id for this call, made from the run and the running number of the call (ruling 2a). */
  nextCallId(): string;
  onStarted(callId: string, name: string, summary: string): void;
  onFinished(report: ToolReport): void;
  /** A lost lease or an ended leg is fatal to the whole turn: end it and close the child, don't let it keep calling (N16). */
  fatal(e: unknown): void;
}

const errorResult = (text: string): SdkToolResult => ({ content: [{ type: 'text', text }], isError: true });
const okResult = (text: string): SdkToolResult => ({ content: [{ type: 'text', text }] });

/**
 * The operation and the inner fields of a call. The child is shown each tool's own flat schema — a required `op` and the
 * fields of every operation (tools/schema.ts `modelSchema`) — so it calls in the native form `{ op, …fields }` (N5). An
 * older `{ operation, args }` wrapper is still accepted, so neither shape arrives as `op: ""`.
 */
function unwrap(args: JsonObject): { op: string; inner: JsonObject } {
  if (typeof args['op'] === 'string') {
    const inner = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'op'));
    return { op: args['op'], inner };
  }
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
    const resultOf = (c: Called): Pick<Called, 'content' | 'isError' | 'labels'> => ({
      content: c.content,
      ...(c.isError === undefined ? {} : { isError: c.isError }),
      ...(c.labels === undefined ? {} : { labels: c.labels }),
    });
    let called: Called;
    try {
      called = await host.executor.call(call, host.run());
    } catch (e) {
      // A lost lease or an ended leg is not this call's failure: the run is being taken over or run in legs. End the
      // whole turn and close the child, rather than report a tool error and let it keep calling (N16).
      if (e instanceof LeaseLost || e instanceof LegEnded) {
        host.fatal(e);
        throw e;
      }
      // The executor never throws for a policy block or a tool error; any other throw is a real failure of the call.
      host.onFinished({ callId, name: tool, outcome: 'error', summary, args: call.args, result: null });
      return errorResult('tool_failed');
    }
    // A call that waits (approval, question, …) ends the turn; the run waits in needs_owner (rule 9).
    if (called.wait !== undefined) {
      host.onFinished({
        callId,
        name: tool,
        outcome: 'denied',
        summary,
        args: call.args,
        result: null,
        wait: {
          needs: called.wait.needs,
          stepId: called.stepId,
          ref: refOf(called.stepId, called.wait),
          expiresAt: called.wait.expiresAt,
        },
      });
      return errorResult('waiting for the owner');
    }
    // The provider-boundary checks run BEFORE the error branch, so even an error result carrying private text, or a
    // result from a space this provider may not see, is withheld rather than returned (LN-9). A private result is kept
    // in the daemon when the provider may train (R-114); a result a contributing space forbids is withheld too (N6).
    if (host.mayTrain && called.labels?.private === true) {
      host.onFinished({
        callId,
        name: tool,
        outcome: 'denied',
        summary,
        args: call.args,
        result: null,
        privateWithheld: true,
        withheld: 'train',
      });
      return errorResult('provider_not_allowed');
    }
    if (!host.maySee(called.labels)) {
      host.onFinished({
        callId,
        name: tool,
        outcome: 'denied',
        summary,
        args: call.args,
        result: null,
        privateWithheld: true,
        withheld: 'space',
      });
      return errorResult('provider_not_allowed');
    }
    const astray = host.astray?.() ?? null;
    if (astray !== null) {
      host.onFinished({
        callId,
        name: tool,
        outcome: called.code !== undefined ? 'denied' : called.isError === true ? 'error' : 'ok',
        summary,
        args: call.args,
        result: resultOf(called),
        astray,
      });
      return errorResult('provider_not_allowed');
    }
    if (called.code !== undefined || called.isError === true) {
      host.onFinished({
        callId,
        name: tool,
        outcome: called.code === undefined ? 'error' : 'denied',
        summary,
        args: call.args,
        result: resultOf(called),
      });
      const { text } = host.redactor.redact(
        plainText(called.content) || (called.code ?? 'tool_failed'),
        'provider',
        { thread: host.run().run.threadId },
      );
      return errorResult(text);
    }
    host.onFinished({
      callId,
      name: tool,
      outcome: 'ok',
      summary,
      args: call.args,
      result: resultOf(called),
    });
    const { text } = host.redactor.redact(plainText(called.content), 'provider', {
      thread: host.run().run.threadId,
    });
    return okResult(host.fill?.(text) ?? text);
  };
}

/** Builds the server config and the exact tool-name list the runtime checks the init message against. */
export function buildToolServer(
  tools: readonly ToolDescriptor[],
  host: ToolHost,
): { server: SdkMcpServerConfig; expected: string[] } {
  // Descriptions and parameter schemas leave for the provider, so they pass the same outbound filter as the native
  // lane's tool schemas (models/outbound.ts: redact text, redactJson parameters) — rule 11 / audit N6.
  const whose = { thread: host.run().run.threadId, inMemory: true } as const;
  const sdkTools: SdkTool[] = tools.map((t) => ({
    name: t.name,
    description: host.redactor.redact(t.description, 'provider', whose).text,
    inputSchema: host.redactor.redactJson(t.parameters, 'provider', whose).value as JsonObject,
    handler: makeHandler(host, t.name),
    // Every Xinu tool reaches the gate and then the executor; none is read-only-known in advance, so it is marked
    // destructive so the host classifier cannot approve it in our place (SDK annotation note).
    annotations: { readOnlyHint: false, destructiveHint: true },
  }));
  const server: SdkMcpServerConfig = { name: 'xinu', version: '1', tools: sdkTools, alwaysLoad: true };
  const expected = tools.map((t) => mcpName(t.name));
  return { server, expected };
}
