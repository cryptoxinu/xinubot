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
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import type { DaemonModule, Host, Try } from '../../host.ts';
import { Breakers } from '../../models/breakers.ts';
import { registerPlanDoor } from '../../models/plan-door.ts';
import { planSignInOf } from '../../models/profiles.ts';
import type { AllowedChain, ModelRef } from '../../models/types.ts';
import type { BlobStore } from '../../store/index.ts';
import { Contexts } from '../context.ts';
import { noteReader } from '../pictures.ts';
import { PlanLogins } from '../plan-logins.ts';
import { registerRuntime } from '../runtimes.ts';
import type { AgentRuntime } from '../types.ts';
import type { AdmitDeps, BillingStatus } from './admission.ts';
import { PINS, type FetchTarball, type Pins, type Ready, programEntry, thisPlatform } from './install.ts';
import { lastAccount, rememberAccount, signedBilling } from './billing.ts';
import { claudeDoor, signedInAs } from './door.ts';
import { planHolds } from './holds.ts';
import { Installer, guardedFetch } from './installer.ts';
import { FORBIDDEN_ENV, programEnv } from './lockdown.ts';
import { ClaudePlanRuntime, type RuntimeDeps } from './runtime.ts';
import { createSdkTransport } from './sdk-transport.ts';
import { ClaudeSignIn } from './sign-in.ts';
import { signedTrains } from './trains.ts';
import type { SubscriptionTransport } from './transport.ts';

/**
 * A small readiness port so the planner (L05) can keep a bot on its native model while this lane is off. The owner
 * reaches the program and its sign-ins through the door of the plan (`door.ts`).
 */
export interface ClaudePlanStatus {
  ready(): boolean;
  /**
   * Whether the sign-in behind this profile (account) id is proven plan-safe to run on right now (LN-4): the owner has
   * signed that it bills the plan with paid overage off. Read through the SAME billing reader admission uses, so the
   * lane-choose gate and admission never disagree. The planner calls this to pick the plan lane only for a proven
   * plan-only login; an unproven one takes the native lane and the bot's next model instead.
   */
  billingSafe(profile: string): boolean;
  /**
   * Until when a reached plan limit of this sign-in holds it back (epoch ms), or null when it is not held. The planner
   * reads it so that when only a held plan is set up — no other model to answer — the run still takes the runtime lane,
   * whose held-path names the limit and its reset to the owner on every message, not only the first (LN-33).
   */
  planLimited(profile: string): number | null;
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
  /** The provider of a sign-in that is no plan's, which this lane then refuses. A plan has a slug of its own. */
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
  /** Where to root the per-profile login folder when no explicit function is given. The work folder defaults elsewhere. */
  dataDir?: string;
  /** The folder with a settings folder for each sign-in, kept across turns (it holds the login). Default: under `dataDir`. */
  loginRoot?: string;
  /**
   * The child's working folder (its `cwd`), made 0700 before each session and removed on close (LN-10, LN-16). The
   * default is a neutral random name in the system temp folder, carrying no account name or thread id — the vendor
   * puts the full cwd path into its own system text, which does not pass our filter, so it must say nothing of the
   * owner. The `threadId` argument is ignored by the default for that reason.
   */
  workDir?: (threadId: string) => string;
  /** Resolves an image blob to base64 for the SDK; omitted means images are left out of the prompt. */
  image?: (blob: string) => Promise<{ base64: string; mediaType: string } | null>;
  /** Reports a reached plan limit to a breaker (N9). Default: the L04 `breakers` table, keyed by this sign-in. */
  reportLimit?: (p: { provider: string; profile: string }, resetsAt: number | undefined) => void;
  /** Reports a bad or missing login to the breaker's sign-in cause (N17). Default: the L04 `breakers` table. */
  reportSignInLost?: (p: { provider: string; profile: string }, why: string) => void;
  /**
   * Reports that the login's billing is no longer certainly plan-only — a frame showed paid overage on, bought credits
   * are required, or a different account answered (LN-4). Default: hold the sign-in at the L04 breaker, so the next
   * turn's resolver passes the plan over and the bot falls to its next model with L40's line.
   */
  reportBillingLapsed?: (p: { provider: string; profile: string }, why: string) => void;
  /** Fetches one pinned tarball's bytes; default is the guarded egress. Injected by the install test. */
  fetchTarball?: FetchTarball;
  /** The platform the pins are chosen for; default this Mac. Injected by the install test. */
  platform?: string;
  /** The pin set to install and verify against; default the bundled `sdk-pins.json`. Injected by the install test. */
  pins?: Pins;
}

const DEFAULT_MAX_TURNS = 24;

/** A base env the child may start from: a copy with any key that would bill a key removed (R-147). */
function cleanEnv(src: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...src };
  for (const k of FORBIDDEN_ENV) delete out[k];
  return out;
}

/** Whether somebody is signed in at this plan. An account whose login has ended, or never began, orders nothing. */
const hasPlan = (r: Reader): boolean =>
  r
    .prepare(
      `SELECT id FROM accounts WHERE kind = 'provider' AND state <> 'removing'
         AND json_extract(config, '$.provider.runtime') = 'claude'`,
    )
    .all([])
    .some((x) => lastAccount(r, String(x['id'])) !== null);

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
  let logins: PlanLogins | null = null;
  let installer: Installer | null = null;
  let signer: ClaudeSignIn | null = null;
  // A neutral random name in the system temp folder, with no account name or thread id in the path (LN-16): the vendor
  // writes the whole cwd into its own system text, which does not pass our outbound filter, so the path must not carry
  // anything of the owner. Made and removed per session by the runtime.
  const workDir = o.workDir ?? ((): string => join(tmpdir(), `xinu-${randomBytes(9).toString('hex')}`));
  const subscriptionProvider = o.subscriptionProvider ?? 'anthropic';

  return {
    name: 'claude-plan',
    core: false,
    requires: ['blobs', 'redactor', 'labels', 'allowedChain', 'judging'],
    wire(h: Host) {
      const contexts = new Contexts(
        h.clock,
        () => h.store,
        () => h.port('blobs'),
        () => h.port('redactor'),
      );
      const trains = o.trains ?? signedTrains(() => h.store);
      // Read a picture's bytes from the one blob store, so an attached image reaches the child (N12).
      const image =
        o.image ??
        ((blob: string): Promise<{ base64: string } | null> => readBlobBase64(h.port('blobs'), blob));
      // The note L48 keeps for a picture, so the handover carries it across children rather than dropping it (LN-19).
      const noteOf = noteReader({
        log: () => h.log,
        redactor: () => h.port('redactor'),
        pictures: () => h.optional('pictures'),
      });
      // A reached plan limit is reported to the L04 breaker table, keyed by this sign-in with the vendor's own reset
      // time, so the next message is held back rather than sent to a fresh child of a vendor that already said no (N9).
      const breakers = new Breakers(() => h.store, h.clock);
      const holds = planHolds({ breakers, store: () => h.store, clock: h.clock, runtime: 'claude' });
      const signIns: PlanLogins = new PlanLogins({
        ...{ root: o.loginRoot ?? join(dataDir, 'claude', 'logins'), store: () => h.store, clock: h.clock },
        ...{ log: () => h.log, letGo: (profile) => holds.forget(profile) },
        giveUp: (profile) => signIn.cancel(profile),
        tell: (profile) => signIn.signOut(profile),
        takeAway: (t, profile) => h.optional('connections')?.remove(t, profile),
      });
      logins = signIns;
      const reportLimit = o.reportLimit ?? ((p, resetsAt) => holds.limit(p, resetsAt));
      const reportSignInLost = o.reportSignInLost ?? ((p, why) => holds.signInLost(p, why));
      // A turn clears only what was known when it began, so a sign-in that was lost since keeps its mark (BR8-7).
      const heardSignIn = (p: { provider: string; profile: string }): number => holds.heardSignIn(p);
      const reportSignInOk = (p: { provider: string; profile: string }, heard: number): boolean =>
        holds.signInOk(p, heard);
      const reportBillingLapsed = o.reportBillingLapsed ?? ((p) => holds.billingLapsed(p));
      const admit: AdmitDeps = {
        subscriptionProvider,
        allowed: o.allowed ?? ((chain, policy) => h.port('allowedChain')(chain, policy)),
        // The owner's signed statement that this sign-in bills the plan with paid overage off (LN-4, A7). Without such a
        // signed statement it stays unproven and admission refuses, so the lane never spends real dollars by surprise.
        billing: o.billing ?? signedBilling(() => h.store),
      };

      /**
       * Every plan is billed under a slug of its own, and a key of the vendor can hold the slug `anthropic`. So the slug
       * of a sign-in is looked up, or a second plan would be refused as if it were another vendor.
       */
      const providerOf = (profile: string): string => {
        const plan = planSignInOf(h.store, profile);
        return plan?.runtime === 'claude' ? plan.provider : subscriptionProvider;
      };
      const limitedUntil = (profile: string): number | null =>
        holds.limitedUntil({ provider: providerOf(profile), profile });

      const make = (first?: ModelRef): AgentRuntime => {
        if (transport === null)
          throw new XinuError('unsupported', 'the Claude Agent SDK is not available on this build');
        const deps: RuntimeDeps = {
          transport,
          redactor: h.port('redactor'),
          clock: h.clock,
          log: h.log,
          contexts,
          labels: h.port('labels'),
          judging: h.port('judging'),
          baseEnv,
          maxTurns,
          admit:
            first === undefined
              ? admit
              : { ...admit, subscriptionProvider: providerOf(first.profile ?? first.provider) },
          loginDir: (profile) => signIns.folder(profile),
          begins: (profile, end) => signIns.begins(profile, end),
          workDir,
          trains,
          image,
          noteOf,
          reportLimit,
          reportSignInLost,
          reportSignInOk,
          heardSignIn,
          reportBillingLapsed,
          reportModelRefused: (profile, model) => holds.modelRefused(profile, model),
          // The last signed-in identity each sign-in showed, kept across runs so a login swapped between runs (each a
          // fresh runtime) still lapses the plan-only billing, not only a swap within one run (LN-4).
          rememberAccount: (profile, account) =>
            h.store.tx((t) => rememberAccount(t, profile, account, h.clock.now())),
          lastAccount: (profile) => h.store.readTx((r) => lastAccount(r, profile)),
          // Until when a reached plan limit of this sign-in holds it back, read before each child start so a continued
          // run does not ask the held plan again but hands the turn to the owner's next model at once (LN-31).
          planLimited: limitedUntil,
          // The owner's time zone, so a reached plan limit's reset time is shown to them as a local clock, not UTC (LN-6).
          zone: () => h.store.readTx(ownerZone),
          // Pinned program version, checked on every `init` frame beside the digests (LN-12), and a cheap re-check of
          // the installed tree before each child start, so a file changed since daemon start is caught (LN-14). The
          // fast check guards the real installed tree, so it is skipped when a transport is injected (tests): there is
          // no tree on disk to re-check, and `checkInstalledFast` would wrongly report "not installed".
          programVersion: (o.pins ?? PINS).programVersion,
          ...(o.transport === undefined
            ? { checkInstalled: (): Promise<Ready> => installs.checkFast() }
            : {}),
          ...(o.executable === undefined ? {} : { executable: o.executable }),
          ...(o.startupMs === undefined ? {} : { startupMs: o.startupMs }),
          ...(o.handoverMaxChars === undefined ? {} : { handoverMaxChars: o.handoverMaxChars }),
        };
        return new ClaudePlanRuntime(deps);
      };

      registerRuntime('runtime', make);

      const pins = o.pins ?? PINS;
      const installs = new Installer({
        ...{ name: 'claude-plan', dataDir, pins, log: () => h.log },
        // A test injects its own fetch against a loopback registry instead.
        fetch: o.fetchTarball ?? guardedFetch(h, 'runtime:claude-install'),
        ...(o.platform === undefined ? {} : { platform: o.platform }),
        onInstalled: async (done) => {
          transport = await createSdkTransport(done.entry);
        },
      });
      installer = installs;
      /** The vendor's `claude` PROGRAM (the platform binary), not the library we import (`sdk.mjs`) (LN-3). */
      const program = async (): Promise<string | null> => {
        if (o.executable !== undefined) return o.executable;
        const r = await installs.checkFast();
        return r.ready ? programEntry(r.dir, o.platform ?? thisPlatform(), pins) : null;
      };
      const signIn: ClaudeSignIn = new ClaudeSignIn({
        ...{ logins: signIns, clock: h.clock, log: () => h.log, installed: program },
        // The page is opened by the owner, on the device that they hold, and not by the program on the Mac.
        env: (folder) => ({ ...programEnv(baseEnv, folder), BROWSER: '/usr/bin/true' }),
        program: async () => {
          if (transport === null || (await program()) === null) await installs.installed();
          const file = await program();
          if (file === null) throw new XinuError('unsupported', 'its program is not in place');
          return file;
        },
        signedIn: (profile, who) =>
          signedInAs({ store: () => h.store, provider: providerOf, holds, clock: h.clock }, profile, who),
      });
      signer = signIn;
      const status: ClaudePlanStatus = {
        ready: () => transport !== null,
        billingSafe: (profile) => admit.billing(profile).planOnly,
        planLimited: limitedUntil,
      };
      h.provide('claudePlan', status);

      registerPlanDoor(
        claudeDoor({
          ...{ store: () => h.store, provider: providerOf, holds, installer: installs, signIn },
          ...{ isReady: () => transport !== null, logins: signIns },
        }),
      );
    },
    async work(h: Host, t: Try) {
      // A folder that cannot be read keeps no plan from answering.
      await logins?.sweep().catch((e: unknown) => h.log.error('claude-plan.sweep', e));
      if (transport !== null) return; // injected in tests, or already loaded
      const ready = await installer?.check();
      if (ready?.ready !== true) {
        // Not there, or a file of it changed, and the planner keeps such bots on their next model (L40). Whoever has a
        // plan signed in has ordered the program: an update of Xinu Bot that pins another one must not end the plan.
        if (h.store.readTx((r) => hasPlan(r))) installer?.start();
        return;
      }
      const loaded = await createSdkTransport(ready.entry);
      // A later try may have run, or the module switched off; only keep it if this try is still the live one.
      if (t.live()) transport = loaded;
    },
    stop: async () => signer?.stop(),
  };
}
