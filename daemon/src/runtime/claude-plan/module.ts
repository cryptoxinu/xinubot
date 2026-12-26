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
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import type { DaemonModule, Host, Try } from '../../host.ts';
import { Breakers } from '../../models/breakers.ts';
import type { Profile } from '../../models/profiles.ts';
import type { AllowedChain } from '../../models/types.ts';
import type { BlobStore } from '../../store/index.ts';
import type { GuardedDialer } from '../../web/egress/dialer.ts';
import { Http } from '../../web/http.ts';
import { Contexts } from '../context.ts';
import { noteReader } from '../pictures.ts';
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
  checkInstalledFast,
  installClaude,
  programEntry,
  thisPlatform,
  verifyInstalled,
} from './install.ts';
import { lapseBilling, lastAccount, rememberAccount, signedBilling } from './billing.ts';
import { FORBIDDEN_ENV } from './lockdown.ts';
import { ClaudePlanRuntime, type RuntimeDeps } from './runtime.ts';
import { createSdkTransport } from './sdk-transport.ts';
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
  /**
   * Starts {@link install} without waiting, so the route answers at once and the owner reads progress from `status`
   * rather than a command that gives up mid-download (LN-15). A second call while one runs is ignored (installs are
   * serialized anyway). Does nothing when the runtime is already whole.
   */
  startInstall(): void;
  /** The current install's last progress line, or null when none is running (LN-15). */
  installing(): string | null;
  /** The last install failure's message, cleared when a new install starts, or null (LN-15). */
  lastError(): string | null;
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
  /** Where to root the per-profile login folder when no explicit function is given. The work folder defaults elsewhere. */
  dataDir?: string;
  /** The per-sign-in settings folder, kept across turns (it holds the login). Default: under `dataDir`, mode 0700. */
  loginDir?: (profile: string) => string;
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
  /**
   * Starts the vendor's own unmodified sign-in in the sign-in's settings folder (LN-3). It reads, copies and prints no
   * token. Default: make the folder 0700 and hand the owner the exact command to run; a real spawn and a test stand-in
   * both go here. Real sign-in waits for the owner, so the default performs none.
   */
  login?: (o: { loginDir: string; program: string | null }) => Promise<{ done: boolean; step: string }>;
  /** Fetches one pinned tarball's bytes; default is the guarded egress. Injected by the install test. */
  fetchTarball?: FetchTarball;
  /** The platform the pins are chosen for; default this Mac. Injected by the install test. */
  platform?: string;
  /** The pin set to install and verify against; default the bundled `sdk-pins.json`. Injected by the install test. */
  pins?: Pins;
}

/** The ceiling on one tarball the installer will read through the egress (a platform binary is the largest). */
const MAX_TARBALL_BYTES = 256 * 1024 * 1024;
/**
 * The longest one tarball fetch may go SILENT, reset on every byte (LN-25): a stalled connection is given up quickly,
 * while an honest but slow large download (the platform binary can be well over 100 MB) is not cut off by a short
 * whole-fetch cap. An absolute ceiling still bounds the whole fetch, generously, as a final backstop.
 */
const TARBALL_IDLE_MS = 120_000;
const TARBALL_TOTAL_MS = 30 * 60_000;

const DEFAULT_MAX_TURNS = 24;

/**
 * The account the login route signs in, from the `{account}` path segment. It falls back to the provider slug when the
 * segment is empty, so a one-account owner's `xinu runtime login` still works. The gateway has already matched the
 * route, so this only narrows the `string | undefined` the generic route input hands over (LN-3).
 */
function loginAccountOf(account: string | undefined, fallback: string): string {
  const name = account !== undefined && account !== '' ? account : fallback;
  // The name becomes a path segment of the login folder (`loginDir(name)`), so a `..` or a separator would point the
  // sign-in at the parent of the login root or at another folder altogether. Refuse anything that is not a plain name
  // (LN-3).
  if (name === '.' || name === '..' || /[/\\]/.test(name) || name.includes('..'))
    throw new XinuError('invalid_argument', `"${name}" is not a plain account name`);
  return name;
}

/** A path as one safe shell word: single-quoted, with any embedded single quote closed and re-opened (LN-3). */
function shellQuote(s: string): string {
  return `'${s.replaceAll("'", "'\\''")}'`;
}

/** Whether this account is a plan sign-in (`plan_login`) — the only kind the login lane serves (LN-3). */
function isPlanAccount(store: Host['store'], account: string): boolean {
  return store.readTx((r) => {
    const row = r.prepare('SELECT config FROM accounts WHERE id = ?').get([account]);
    if (row === undefined) return false;
    const config = JSON.parse(String(row['config'])) as { provider?: { kind?: unknown } };
    return config.provider?.kind === 'plan_login';
  });
}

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
): Promise<{
  runtime: string;
  version: string;
  ready: boolean;
  reason: string | null;
  installing: string | null;
  error: string | null;
}> {
  const reason = await s.notReady();
  return {
    runtime: 'claude',
    version,
    ready: s.ready(),
    reason,
    installing: s.installing(),
    error: s.lastError(),
  };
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
  // A neutral random name in the system temp folder, with no account name or thread id in the path (LN-16): the vendor
  // writes the whole cwd into its own system text, which does not pass our outbound filter, so the path must not carry
  // anything of the owner. Made and removed per session by the runtime.
  const workDir = o.workDir ?? ((): string => join(tmpdir(), `xinu-${randomBytes(9).toString('hex')}`));
  const subscriptionProvider = o.subscriptionProvider ?? 'anthropic';
  // The owner's sign-in (LN-3): make the settings folder 0700 and hand back the exact, unmodified step. We start no
  // real sign-in and touch no token (R-147); the owner runs the vendor's own `/login` against this folder. A test, or
  // a future real wiring, injects its own.
  const login =
    o.login ??
    (async ({
      loginDir: dir,
      program,
    }: {
      loginDir: string;
      program: string | null;
    }): Promise<{ done: boolean; step: string }> => {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      // Both paths are single-quoted: the shipped data folder lives under "Application Support", which has a space, so
      // an unquoted path pasted into a shell would be cut at the space (LN-3).
      const which =
        program === null
          ? 'the installed Claude program (run `xinu runtime install claude` first)'
          : `the installed Claude program at ${shellQuote(program)}`;
      return {
        done: false,
        step: `sign in by running ${which} with CLAUDE_CONFIG_DIR=${shellQuote(dir)} and its own \`/login\`; it reads and writes only that folder`,
      };
    });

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
      // The note L48 keeps for a picture, so the handover carries it across children rather than dropping it (LN-19).
      const noteOf = noteReader({
        log: () => h.log,
        redactor: () => h.port('redactor'),
        pictures: () => h.optional('pictures'),
      });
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
      // The next good answer clears the sign-in mark (LN-7): drop the breaker's sign-in row for this sign-in, the
      // counterpart to the trip above, so the owner is not left looking at a stale "needs sign-in". The generation to
      // compare against is the one captured when the turn's request began (`heardSignIn`), not the one now, so a turn
      // that started before a newer lost-login does not clear that newer card when it finishes (BR8-7).
      const heardSignIn = (p: { provider: string; profile: string }): number =>
        breakers.heard(planProfile(p)).get('sign_in') ?? 0;
      // Returns whether the sign-in's generation is still the one this turn carried from its start: true means no newer
      // lost-login stands, so the caller may clear the card too. `clear` drops the row only when sign_in is not newer
      // (its own boolean looks at every cause and so cannot answer about sign_in alone, which is why we compare here).
      const reportSignInOk = (p: { provider: string; profile: string }, heard: number): boolean => {
        const prof = planProfile(p);
        const current = breakers.heard(prof).get('sign_in') ?? 0;
        breakers.clear(prof, new Map([['sign_in', heard]]));
        return current === heard;
      };
      // A billing lapse holds the sign-in at the breaker (the `limit` cause, the one that keys to the profile and holds
      // it back) for the immediate turn, and — so the hold is not undone by the breaker's own timer a minute later —
      // records the lapse time for the account. From then on `signedBilling` reads the login as not plan-safe until the
      // owner signs a plan-only statement anew, so the plan lane is not retried and cannot spend real dollars in the
      // meantime; it survives a restart (LN-23, LN-4).
      const reportBillingLapsed =
        o.reportBillingLapsed ??
        ((p: { provider: string; profile: string }, why: string): void => {
          breakers.trip(planProfile(p), 'limit', why);
          h.store.tx((t) => lapseBilling(t, p.profile, h.clock.now()));
        });
      const admit: AdmitDeps = {
        subscriptionProvider,
        allowed: o.allowed ?? ((chain, policy) => h.port('allowedChain')(chain, policy)),
        // The owner's signed statement that this sign-in bills the plan with paid overage off (LN-4, A7). Without such a
        // signed statement it stays unproven and admission refuses, so the lane never spends real dollars by surprise.
        billing: o.billing ?? signedBilling(() => h.store),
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
          noteOf,
          reportLimit,
          reportSignInLost,
          reportSignInOk,
          heardSignIn,
          reportBillingLapsed,
          // The last signed-in identity each sign-in showed, kept across runs so a login swapped between runs (each a
          // fresh runtime) still lapses the plan-only billing, not only a swap within one run (LN-4).
          rememberAccount: (profile, account) =>
            h.store.tx((t) => rememberAccount(t, profile, account, h.clock.now())),
          lastAccount: (profile) => h.store.readTx((r) => lastAccount(r, profile)),
          // Until when a reached plan limit of this sign-in holds it back, read before each child start so a continued
          // run does not ask the held plan again but hands the turn to the owner's next model at once (LN-31).
          planLimited: (profile) =>
            breakers.limited(planProfile({ provider: subscriptionProvider, profile })),
          // The owner's time zone, so a reached plan limit's reset time is shown to them as a local clock, not UTC (LN-6).
          zone: () => h.store.readTx(ownerZone),
          // Pinned program version, checked on every `init` frame beside the digests (LN-12), and a cheap re-check of
          // the installed tree before each child start, so a file changed since daemon start is caught (LN-14). The
          // fast check guards the real installed tree, so it is skipped when a transport is injected (tests): there is
          // no tree on disk to re-check, and `checkInstalledFast` would wrongly report "not installed".
          programVersion: (o.pins ?? PINS).programVersion,
          ...(o.transport === undefined
            ? {
                checkInstalled: (): Promise<Ready> =>
                  checkInstalledFast({
                    dataDir,
                    pins: o.pins ?? PINS,
                    ...(o.platform === undefined ? {} : { platform: o.platform }),
                  }),
              }
            : {}),
          ...(o.executable === undefined ? {} : { executable: o.executable }),
          ...(o.startupMs === undefined ? {} : { startupMs: o.startupMs }),
          ...(o.handoverMaxChars === undefined ? {} : { handoverMaxChars: o.handoverMaxChars }),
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
            totalMs: TARBALL_TOTAL_MS,
            idleMs: TARBALL_IDLE_MS,
            maxBytes: MAX_TARBALL_BYTES,
            asker: { credentialId: 'runtime:claude-install' },
          });
          if (got.status !== 200)
            throw new XinuError('tool_failed', `the registry answered ${got.status} for ${url}`);
          return got.body;
        });
      const pins = o.pins ?? PINS;
      // `GET /runtime/status` is polled, so read the install with the cheap per-file stat check (size, mtime, ctime,
      // inode against the manifest), the same check each run start uses, not the whole-tree content digest that reads
      // every byte of the ~340 MB program on each call (fifth look, point 11). `checkInstalledFast` still confirms with
      // the full digest when a stat has drifted, so a real tamper is caught; only a healthy, unchanged tree is fast.
      const check = (): Promise<Ready> =>
        checkInstalledFast({ dataDir, pins, ...(o.platform === undefined ? {} : { platform: o.platform }) });

      // The progress line of a running install, and the last failure, both read by `GET /runtime/status` so the owner
      // follows a slow download instead of a command that gives up (LN-15).
      let installing: string | null = null;
      let lastError: string | null = null;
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
            log: (m) => {
              installing = m;
              h.log.info('claude-plan.install', { step: m });
            },
            ...(o.platform === undefined ? {} : { platform: o.platform }),
          });
          transport = await createSdkTransport(done.entry);
          return done;
        },
        installing: () => installing,
        lastError: () => lastError,
        billingSafe: (profile) => admit.billing(profile).planOnly,
        planLimited: (profile) => breakers.limited(planProfile({ provider: subscriptionProvider, profile })),
        startInstall: () => {
          if (installing !== null) return; // one is already running (installs are serialized anyway)
          installing = 'starting';
          lastError = null;
          void status
            .install()
            .catch((e: unknown) => {
              lastError = e instanceof Error ? e.message : String(e);
              h.log.error('claude-plan.install', e, {});
            })
            .finally(() => {
              installing = null;
            });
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
      // Answer at once (LN-15): if the runtime is already whole, say so; otherwise start the install in the background
      // and return `started`, so the owner polls `GET /runtime/status` for progress instead of holding a request open
      // through a minutes-long download that the client would time out.
      mount<RouteInput, Json>('POST /runtime/install', {
        prepare: async () => {
          const r = await check();
          if (r.ready)
            return { runtime: 'claude', version: pins.version, already: true, started: false, ready: true };
          status.startInstall();
          return { runtime: 'claude', version: pins.version, already: false, started: true, ready: false };
        },
        handle: (_t, _q, _c, prepared) => ({ status: 200, response: prepared as Json }),
      });
      // `xinu runtime login <account>` reaches the lane here (LN-3). The account names the sign-in, so the settings
      // folder is `loginDir(account)` — the very folder the runtime opens the child against, keyed by the account/
      // profile, not the provider slug. It makes that folder 0700, names the installed program's full path so the owner
      // knows which binary to run `/login` with, and starts (or, by default, names) the vendor's own unmodified sign-in
      // there; it reads, copies and prints no token.
      mount<RouteInput, Json>('POST /runtime/login/{account}', {
        prepare: async (q) => {
          const account = loginAccountOf(q.params['account'], subscriptionProvider);
          // Only a plan sign-in reaches this lane; any other account (or none) is refused, so a login folder is never
          // made for an account no run will use (LN-3). No shipped code creates a plan_login yet — the owner adds one
          // where other sign-ins are added (L40's profiles); see the lane file's "plan sign-in seam".
          if (!isPlanAccount(h.store, account))
            throw new XinuError('invalid_argument', `${account} is not a plan sign-in`);
          const ready = await check();
          // Name the vendor's `claude` PROGRAM (the platform binary), not the library we import (`sdk.mjs`) (LN-3).
          const program = ready.ready ? programEntry(ready.dir, o.platform ?? thisPlatform(), pins) : null;
          return {
            runtime: 'claude',
            provider: subscriptionProvider,
            account,
            program,
            ...(await login({ loginDir: loginDir(account), program })),
          };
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
