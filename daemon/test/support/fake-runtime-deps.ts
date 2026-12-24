/**
 * Small fakes for the dependencies the Claude-plan runtime and tool server consume from L04/L05/L06 before those lanes
 * land: a tool executor whose outcomes a test programs, a policy engine stub, and a redactor that marks what it touched
 * so tests can prove redaction ran at the `provider` boundary. None reaches the network.
 */
import type { Json } from '@xinu/proto';
import type { RedactPlace, Redactor } from '../../src/ports.ts';
import type { AdmitDeps, BillingStatus } from '../../src/runtime/claude-plan/admission.ts';
import type {
  Decision,
  JsonObject,
  PolicyEngine,
  RunRef,
  ToolExecutor,
  ToolOutcome,
  ToolSet,
} from '../../src/runtime/claude-plan/contracts.ts';

/** A plain, non-private ok outcome carrying the given text. */
export const okText = (text: string): ToolOutcome => ({
  status: 'ok',
  result: {
    text,
    origin: 'owner',
    labels: { spaces: ['home'], private: false, untrusted: false, privateSources: [] },
  },
});

export function fakeRun(over: Partial<RunRef> = {}): RunRef {
  return {
    runId: 'run-1',
    threadId: 'th-1',
    bot: 'assistant',
    space: 'home',
    mode: 'ask',
    attended: true,
    source: 'owner',
    parentId: null,
    ...over,
  };
}

export type CallFn = (call: { tool: string; operation: string; args: JsonObject }) => ToolOutcome;

/** A tool executor with a fixed toolset and a programmable `call`. Records every call it received. */
export class FakeExecutor implements ToolExecutor {
  readonly calls: { tool: string; operation: string; args: JsonObject }[] = [];
  #toolset: ToolSet;
  #onCall: CallFn;

  constructor(toolNames: string[], onCall: CallFn) {
    this.#toolset = {
      tools: toolNames.map((name) => ({
        name,
        description: `the ${name} tool`,
        parameters: { type: 'object' },
        load: 'always' as const,
      })),
    };
    this.#onCall = onCall;
  }

  toolset(): ToolSet {
    return this.#toolset;
  }

  call(_run: RunRef, call: { tool: string; operation: string; args: JsonObject }): Promise<ToolOutcome> {
    this.calls.push(call);
    return Promise.resolve(this.#onCall(call));
  }
}

export const fakePolicy: PolicyEngine = {
  evaluate: (): Promise<Decision> => Promise.resolve({ answer: 'allow', floor: false }),
  requestApproval: () => Promise.resolve({ outcome: 'denied' as const }),
};

/** Admission deps that admit a plan turn by default; a test overrides the allow filter or the billing status. */
export function fakeAdmit(over: Partial<AdmitDeps> = {}, billing: Partial<BillingStatus> = {}): AdmitDeps {
  return {
    subscriptionProvider: 'anthropic',
    allowed: (chain) => chain,
    billing: () => ({ planOnly: true, overageEnabled: false, ...billing }),
    ...over,
  };
}

/**
 * A redactor that wraps any text it is given with a marker naming the place, so a test can assert the provider boundary
 * ran. It does not need real patterns; the pattern redactor has its own tests.
 */
export class MarkingRedactor implements Redactor {
  readonly places: RedactPlace[] = [];
  redact(text: string, place: RedactPlace): { text: string; hits: []; edits: [] } {
    this.places.push(place);
    return { text: `[${place}]${text}`, hits: [], edits: [] };
  }
  redactJson(v: Json, place: RedactPlace): { value: Json; hits: [] } {
    this.places.push(place);
    return { value: v, hits: [] };
  }
}
