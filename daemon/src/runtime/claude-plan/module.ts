/**
 * The `claude-plan` daemon module (R-101, R-147). Not core. It registers the `runtime` lane (runs.lane) with a maker
 * the worker (L05) calls once per run, so an attended owner turn on a `claude-plan` bot runs on Anthropic's own
 * unmodified Claude Code through the official Agent SDK, behind the one `AgentRuntime` interface. Everything the runtime
 * persists — the model step, its budget, its tool steps — is the native lane's, read back by the same `Contexts` and
 * `labels` the agent loop uses, so no second history path exists (ruling 2).
 *
 * The module reads only shared ports (`labels`, `allowedChain`, `blobs`, `redactor`) and makes its own stateless
 * `Contexts`; the executor and the per-turn run context arrive through `SessionSpec.tools` and `TurnInput.run`, not here.
 * If the Claude Agent SDK is not installed (and no transport was injected), `work` leaves the transport null, the
 * `runtime` lane maker refuses, and the planner keeps such bots on their native model instead.
 */
import { XinuError } from '../../errors.ts';
import type { DaemonModule, Host, Try } from '../../host.ts';
import type { AllowedChain } from '../../models/types.ts';
import { Contexts } from '../context.ts';
import { registerRuntime } from '../runtimes.ts';
import type { AgentRuntime } from '../types.ts';
import type { AdmitDeps, BillingStatus } from './admission.ts';
import { FORBIDDEN_ENV } from './lockdown.ts';
import { ClaudePlanRuntime, type RuntimeDeps } from './runtime.ts';
import { createSdkTransport } from './sdk-transport.ts';
import type { SessionState } from './plan.ts';
import type { SubscriptionTransport } from './transport.ts';

/** A small readiness port so the planner (L05) can keep a bot on its native model while this lane is off. */
export interface ClaudePlanStatus {
  ready(): boolean;
}

declare module '../../host.ts' {
  interface PortMap {
    claudePlan: ClaudePlanStatus;
  }
}

export interface ClaudePlanOptions {
  /** Injected in tests; omitted in production, where `work` loads the real SDK transport. */
  transport?: SubscriptionTransport;
  /** The environment a child starts from; defaults to `process.env`, with every key that would bill a key removed. */
  baseEnv?: Readonly<Record<string, string | undefined>>;
  maxTurns?: number;
  executable?: string;
  startupMs?: number;
  handoverMaxChars?: number;
  /** The provider this lane serves. Default `anthropic`. */
  subscriptionProvider?: string;
  /**
   * The space-policy filter and the live billing status admission reads (A4, A7). In the merged tree L04 supplies the
   * real `allowedChain` (used by default) and L05 injects a real billing reader; the default billing is permissive and
   * MUST be replaced in production, because it cannot by itself prove overage is off.
   */
  allowed?: AllowedChain;
  billing?: () => BillingStatus;
  /** Whether a profile's provider may train on what it is sent (R-114); unknown is treated as yes. Default: unknown. */
  trains?: (profile: string) => 'no' | 'yes' | 'unknown';
  /** Where to root the per-profile login folder and the per-thread work folder when explicit functions are not given. */
  dataDir?: string;
  loginDir?: (profile: string) => string;
  workDir?: (threadId: string) => string;
  /** Resolves an image blob to base64 for the SDK; omitted means images are left out of the prompt. */
  image?: (blob: string) => Promise<{ base64: string; mediaType: string } | null>;
  /** Observes the child session identity as it changes (session.json); optional. */
  onSession?: (s: SessionState) => void;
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
  const dataDir = o.dataDir ?? '.xinu';
  const loginDir = o.loginDir ?? ((p: string): string => `${dataDir}/claude/logins/${p}`);
  const workDir = o.workDir ?? ((t: string): string => `${dataDir}/claude/work/${t}`);
  const trains = o.trains ?? ((): 'unknown' => 'unknown');

  return {
    name: 'claude-plan',
    core: false,
    requires: ['blobs', 'redactor', 'labels', 'allowedChain'],
    wire(h: Host) {
      const contexts = new Contexts(
        h.clock,
        () => h.store,
        () => h.port('blobs'),
        () => h.port('redactor'),
      );
      const admit: AdmitDeps = {
        subscriptionProvider: o.subscriptionProvider ?? 'anthropic',
        allowed: o.allowed ?? ((chain, policy) => h.port('allowedChain')(chain, policy)),
        // Permissive default; production injects a reader that proves the login is plan-only with overage off (A7).
        billing: o.billing ?? ((): BillingStatus => ({ planOnly: true, overageEnabled: false })),
      };

      const make = (): AgentRuntime => {
        if (transport === null)
          throw new XinuError('unsupported', 'the Claude Agent SDK is not available on this build');
        const deps: RuntimeDeps = {
          transport,
          redactor: h.port('redactor'),
          clock: h.clock,
          log: h.log,
          contexts,
          labels: h.port('labels'),
          baseEnv,
          maxTurns,
          admit,
          loginDir,
          workDir,
          trains,
          ...(o.executable === undefined ? {} : { executable: o.executable }),
          ...(o.startupMs === undefined ? {} : { startupMs: o.startupMs }),
          ...(o.handoverMaxChars === undefined ? {} : { handoverMaxChars: o.handoverMaxChars }),
          ...(o.image === undefined ? {} : { image: o.image }),
          ...(o.onSession === undefined ? {} : { onSession: o.onSession }),
        };
        return new ClaudePlanRuntime(deps);
      };

      registerRuntime('runtime', make);
      h.provide('claudePlan', { ready: () => transport !== null });
    },
    async work(_h: Host, t: Try) {
      if (transport !== null) return; // injected in tests, or already loaded
      const loaded = await createSdkTransport();
      // A later try may have run, or the module switched off; only keep it if this try is still the live one.
      if (t.live()) transport = loaded;
    },
  };
}
