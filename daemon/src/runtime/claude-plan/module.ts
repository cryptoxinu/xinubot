/**
 * The `claude-plan` daemon module (R-101, R-147). Not core. It provides the `claudePlan` port: a factory that the
 * engine (L05) uses to make a `ClaudePlanRuntime` for an attended owner turn on the run's `runtime` lane. It needs only
 * the redactor to wire; the tool executor and policy engine are handed in per turn by the engine, so the module starts
 * cleanly in a tree where L05/L06 are not built yet. If the Claude Agent SDK is not installed, `work` fails and the
 * module is switched off, and a bot set to `claude-plan` falls back to its native model.
 */
import { XinuError } from '../../errors.ts';
import type { DaemonModule, Host } from '../../host.ts';
import type { AdmitDeps, AllowedChain, BillingStatus } from './admission.ts';
import type { PolicyEngine, RunRef, ToolExecutor } from './contracts.ts';
import { FORBIDDEN_ENV } from './lockdown.ts';
import { ClaudePlanRuntime } from './runtime.ts';
import { createSdkTransport } from './sdk-transport.ts';
import type { SubscriptionTransport } from './transport.ts';

export interface ClaudePlanProvider {
  readonly provider: 'claude-plan';
  /** Make a runtime for one attended owner turn, bound to its run and given the shared executor and policy. */
  runtime(run: RunRef, exec: ToolExecutor, policy: PolicyEngine): ClaudePlanRuntime;
  /** True once a transport is available (the SDK is installed or one was injected). */
  ready(): boolean;
}

declare module '../../host.ts' {
  interface PortMap {
    claudePlan: ClaudePlanProvider;
  }
}

export interface ClaudePlanOptions {
  /** Injected in tests; omitted in production, where `work` loads the real SDK transport. */
  transport?: SubscriptionTransport;
  /** The environment to start a child from; defaults to `process.env`, with forbidden keys stripped. */
  baseEnv?: Readonly<Record<string, string | undefined>>;
  maxTurns?: number;
  executable?: string;
  /** The provider this lane serves. Default `anthropic`. */
  subscriptionProvider?: string;
  /**
   * The space policy filter and live billing status that admission reads (A4, A7). L04 and L05 supply the real ones at
   * merge; until then the defaults allow every space and report a plan-only login with overage off. Attendance, the
   * parent and the provider are always taken from the real run and spec, so those four are enforced now.
   */
  allowed?: AllowedChain;
  billing?: () => BillingStatus;
}

const DEFAULT_MAX_TURNS = 24;

/** A base env the child may start from: a copy with any key that would bill a key removed (R-147). */
function cleanEnv(src: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...src };
  for (const k of FORBIDDEN_ENV) delete out[k];
  return out;
}

export function claudePlanModule(o: ClaudePlanOptions = {}): DaemonModule {
  let transport: SubscriptionTransport | null = o.transport ?? null;
  const baseEnv = cleanEnv(o.baseEnv ?? process.env);
  const maxTurns = o.maxTurns ?? DEFAULT_MAX_TURNS;
  let host: Host | null = null;
  const admit: AdmitDeps = {
    subscriptionProvider: o.subscriptionProvider ?? 'anthropic',
    allowed: o.allowed ?? ((chain) => chain),
    billing: o.billing ?? (() => ({ planOnly: true, overageEnabled: false })),
  };

  const provider: ClaudePlanProvider = {
    provider: 'claude-plan',
    ready: () => transport !== null,
    runtime(run, exec, policy) {
      const h = host;
      if (h === null) throw new XinuError('conflict', 'claude-plan used before wiring');
      if (transport === null) throw new XinuError('unsupported', 'claude-plan transport is not available');
      const rt = new ClaudePlanRuntime({
        transport,
        executor: exec,
        policy,
        redactor: h.port('redactor'),
        clock: h.clock,
        log: h.log,
        baseEnv,
        maxTurns,
        admit,
        ...(o.executable === undefined ? {} : { executable: o.executable }),
      });
      rt.bind(run);
      return rt;
    },
  };

  return {
    name: 'claude-plan',
    core: false,
    requires: ['redactor'],
    wire(h) {
      host = h;
      h.provide('claudePlan', provider);
    },
    async work(h) {
      if (transport !== null) return;
      // No transport injected: load the real SDK. A failure here switches the module off (R-101).
      transport = await createSdkTransport();
      h.log.info('claude_plan.ready', {});
    },
  };
}
