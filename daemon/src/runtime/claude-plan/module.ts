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
import { Breakers } from '../../models/breakers.ts';
import type { Profile } from '../../models/profiles.ts';
import type { AllowedChain } from '../../models/types.ts';
import type { BlobStore } from '../../store/index.ts';
import type { GuardedDialer } from '../../web/egress/dialer.ts';
import { Http } from '../../web/http.ts';
import { Contexts } from '../context.ts';
import { registerRuntime } from '../runtimes.ts';
import type { AgentRuntime } from '../types.ts';
import type { AdmitDeps, BillingStatus } from './admission.ts';
import type { Json } from '@xinu/proto';
import { type RouteInput, mount } from '../../routes.ts';
import {
  PINS,
  type FetchTarball,
  type Installed,
  type Pins,
  type Ready,
  installClaude,
  verifyInstalled,
} from './install.ts';
import { FORBIDDEN_ENV } from './lockdown.ts';
import { ClaudePlanRuntime, type RuntimeDeps } from './runtime.ts';
import { createSdkTransport } from './sdk-transport.ts';
import type { SessionState } from './plan.ts';
import { signedTrains } from './trains.ts';
import type { SubscriptionTransport } from './transport.ts';

/**
 * A small readiness port so the planner (L05) can keep a bot on its native model while this lane is off, plus the two
 * owner operations the `xinu runtime` command drives: read what is wrong, and lay the pinned runtime down.
 */
export interface ClaudePlanStatus {
  ready(): boolean;
  /** Null when installed and whole; otherwise one plain sentence naming the repair command (shown in talk and status). */
  notReady(): Promise<string | null>;
  /** Fetches and installs the pinned runtime through the guarded egress, then loads it. The owner's go-ahead (R-147). */
  install(): Promise<Installed>;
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
   * The space-policy filter and the live billing status admission reads (A4, A7). L04 supplies the real `allowedChain`
   * (used by default). The default billing REFUSES (unknown): the lane cannot by itself prove the login is plan-only
   * with overage off, so production must inject a reader that proves it; a test that wants a turn to run passes one too.
   */
  allowed?: AllowedChain;
  billing?: () => BillingStatus;
  /** Whether a profile's provider may train on what it is sent (R-114). Default: the owner's signed value (N13). */
  trains?: (profile: string) => 'no' | 'yes' | 'unknown';
  /** Where to root the per-profile login folder and the per-thread work folder when explicit functions are not given. */
  dataDir?: string;
  loginDir?: (profile: string) => string;
  workDir?: (threadId: string) => string;
  /** Resolves an image blob to base64 for the SDK; omitted means images are left out of the prompt. */
  image?: (blob: string) => Promise<{ base64: string; mediaType: string } | null>;
  /** Observes the child session identity as it changes (session.json); optional. */
  onSession?: (s: SessionState) => void;
  /** Reports a reached plan limit to a breaker (N9). Default: the L04 `breakers` table, keyed by this sign-in. */
  reportLimit?: (p: { provider: string; profile: string }, resetsAt: number | undefined) => void;
  /** Reports a bad or missing login to the breaker's sign-in cause (N17). Default: the L04 `breakers` table. */
  reportSignInLost?: (p: { provider: string; profile: string }, why: string) => void;
  /** Fetches one pinned tarball's bytes; default is the guarded egress. Injected by the install test. */
  fetchTarball?: FetchTarball;
  /** The platform the pins are chosen for; default this Mac. Injected by the install test. */
  platform?: string;
  /** The pin set to install and verify against; default the bundled `sdk-pins.json`. Injected by the install test. */
  pins?: Pins;
}

/** The ceiling on one tarball the installer will read through the egress (a platform binary is the largest). */
const MAX_TARBALL_BYTES = 256 * 1024 * 1024;
/** How long one tarball fetch may take, start to last byte. */
const TARBALL_TIMEOUT_MS = 120_000;

const DEFAULT_MAX_TURNS = 24;

/** A base env the child may start from: a copy with any key that would bill a key removed (R-147). */
function cleanEnv(src: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...src };
  for (const k of FORBIDDEN_ENV) delete out[k];
  return out;
}

/** What `GET /runtime/status` answers: the pinned version, whether the lane has loaded it, and the reason when not. */
async function runtimeStatusOf(
  s: ClaudePlanStatus,
  version: string,
): Promise<{ runtime: string; version: string; ready: boolean; reason: string | null }> {
  const reason = await s.notReady();
  return { runtime: 'claude', version, ready: s.ready(), reason };
}

/** Reads a blob's whole contents as base64, or null if it is gone. */
async function readBlobBase64(blobs: BlobStore, sha256: string): Promise<{ base64: string } | null> {
  try {
    const chunks: Uint8Array[] = [];
    for await (const chunk of blobs.open(sha256)) chunks.push(chunk);
    return { base64: Buffer.concat(chunks).toString('base64') };
  } catch {
    return null;
  }
}

export function claudePlanModule(o: ClaudePlanOptions = {}): DaemonModule {
  let transport: SubscriptionTransport | null = o.transport ?? null;
  const baseEnv = cleanEnv(o.baseEnv ?? process.env);
  const maxTurns = o.maxTurns ?? DEFAULT_MAX_TURNS;
  const dataDir = o.dataDir ?? '.xinu';
  const loginDir = o.loginDir ?? ((p: string): string => `${dataDir}/claude/logins/${p}`);
  const workDir = o.workDir ?? ((t: string): string => `${dataDir}/claude/work/${t}`);

  return {
    name: 'claude-plan',
    core: false,
    requires: ['blobs', 'redactor', 'labels', 'allowedChain'],
    wire(h: Host) {
      const contexts = new Contexts(
        h.clock,
        () => h.store,
        () => h.port('blobs'),
      );
      const trains = o.trains ?? signedTrains(() => h.store);
      // Read a picture's bytes from the one blob store, so an attached image reaches the child (N12).
      const image =
        o.image ??
        ((blob: string): Promise<{ base64: string } | null> => readBlobBase64(h.port('blobs'), blob));
      // A reached plan limit is reported to the L04 breaker table, keyed by this sign-in with the vendor's own reset
      // time, so the next message is held back rather than sent to a fresh child of a vendor that already said no (N9).
      const breakers = new Breakers(() => h.store, h.clock);
      const planProfile = (p: { provider: string; profile: string }): Profile => ({
        provider: p.provider,
        profile: p.profile,
        kind: 'plan_login',
        runtime: 'claude',
        models: [],
        allowance: null,
        paused: false,
        signInLost: false,
        rev: 0,
        binding: 0,
      });
      const reportLimit =
        o.reportLimit ??
        ((p: { provider: string; profile: string }, resetsAt: number | undefined): void => {
          breakers.trip(planProfile(p), 'limit', 'the plan limit was reached', resetsAt);
        });
      // A bad or missing login trips the sign-in cause, which the model surface reads as `sign_in_lost`, so the owner
      // is shown a sign-in card rather than a dead error (N17), the same lever the native lane uses (chain.signInLost).
      const reportSignInLost =
        o.reportSignInLost ??
        ((p: { provider: string; profile: string }, why: string): void => {
          breakers.trip(planProfile(p), 'sign_in', why);
        });
      const admit: AdmitDeps = {
        subscriptionProvider: o.subscriptionProvider ?? 'anthropic',
        allowed: o.allowed ?? ((chain, policy) => h.port('allowedChain')(chain, policy)),
        // Refuse by default (unknown billing): the lane cannot prove plan-only with overage off on its own (A7, N1).
        billing: o.billing ?? ((): BillingStatus => ({ planOnly: false, overageEnabled: false })),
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
          image,
          reportLimit,
          reportSignInLost,
          ...(o.executable === undefined ? {} : { executable: o.executable }),
          ...(o.startupMs === undefined ? {} : { startupMs: o.startupMs }),
          ...(o.handoverMaxChars === undefined ? {} : { handoverMaxChars: o.handoverMaxChars }),
          ...(o.onSession === undefined ? {} : { onSession: o.onSession }),
        };
        return new ClaudePlanRuntime(deps);
      };

      registerRuntime('runtime', make);

      // A tarball fetch over the one guarded egress (the web lane's dialer), looked up when install runs so the web
      // lane need not have started first. A test injects its own fetch against a loopback registry instead.
      const fetchTarball: FetchTarball =
        o.fetchTarball ??
        (async (url: string): Promise<Uint8Array> => {
          const dialer: GuardedDialer = h.port('guardedDialer');
          const http = new Http({ dialer: () => dialer, clock: h.clock });
          // The timeout is Http's own, through the clock (totalMs); the signal is only an external cancel hook, and
          // this fetch has none, so a never-aborting one stands in. Using AbortSignal.timeout here would dodge the clock.
          const got = await http.ask({
            url: new URL(url),
            signal: new AbortController().signal,
            totalMs: TARBALL_TIMEOUT_MS,
            maxBytes: MAX_TARBALL_BYTES,
            asker: { credentialId: 'runtime:claude-install' },
          });
          if (got.status !== 200)
            throw new XinuError('tool_failed', `the registry answered ${got.status} for ${url}`);
          return got.body;
        });
      const pins = o.pins ?? PINS;
      const check = (): Promise<Ready> =>
        verifyInstalled({ dataDir, pins, ...(o.platform === undefined ? {} : { platform: o.platform }) });

      const status: ClaudePlanStatus = {
        ready: () => transport !== null,
        notReady: async () => {
          const r = await check();
          return r.ready ? null : r.reason;
        },
        install: async () => {
          const done = await installClaude({
            dataDir,
            fetch: fetchTarball,
            pins,
            log: (m) => h.log.info('claude-plan.install', { step: m }),
            ...(o.platform === undefined ? {} : { platform: o.platform }),
          });
          transport = await createSdkTransport(done.entry);
          return done;
        },
      };
      h.provide('claudePlan', status);

      // `xinu runtime status` and `xinu runtime install claude` reach the lane here. The install does its slow fetch in
      // `prepare` (no store transaction); `handle` only returns the outcome. Both work while the lane is degraded, so
      // the owner can read the reason and set it right (req 1, 4).
      mount<RouteInput, Json>('GET /runtime/status', {
        prepare: () => runtimeStatusOf(status, pins.version),
        handle: (_t, _q, _c, prepared) => ({ status: 200, response: prepared as Json }),
      });
      mount<RouteInput, Json>('POST /runtime/install', {
        prepare: async () => {
          const done = await status.install();
          return { runtime: 'claude', version: done.version, already: done.already, ready: status.ready() };
        },
        handle: (_t, _q, _c, prepared) => ({ status: 200, response: prepared as Json }),
      });
    },
    async work(_h: Host, t: Try) {
      if (transport !== null) return; // injected in tests, or already loaded
      const ready = await verifyInstalled({
        dataDir,
        pins: o.pins ?? PINS,
        ...(o.platform === undefined ? {} : { platform: o.platform }),
      });
      // Not installed, or a vendor file changed: leave the transport null. The runtime maker then refuses and the
      // planner keeps such bots on their next model (L40); `xinu runtime status` shows the plain reason (R-147, req 4).
      if (!ready.ready) return;
      const loaded = await createSdkTransport(ready.entry);
      // A later try may have run, or the module switched off; only keep it if this try is still the live one.
      if (t.live()) transport = loaded;
    },
  };
}
