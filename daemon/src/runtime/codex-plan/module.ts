/**
 * OpenAI's models on the owner's own ChatGPT plan (lane L32, R-147): the vendor's unmodified program `codex app-server`,
 * put up in the sandbox for one run, with nothing but Xinu's tools. A plan answers only a message that the owner has just
 * written. The steps of a turn, its budget, its approvals and its history are those of the plan's runtime of L39; what is
 * here is the program, its lock and its sign-in.
 *
 * Not core. While its program is not installed, or nobody is signed in, a bot with such a model has its next one.
 */
import { join } from 'node:path';
import { ownerZone } from '../../engine/zone.ts';
import type { DaemonModule, Host } from '../../host.ts';
import { Breakers } from '../../models/breakers.ts';
import { registerPlanDoor } from '../../models/plan-door.ts';
import { planSignInOf } from '../../models/profiles.ts';
import type { ModelRef } from '../../models/types.ts';
import { lastAccount, rememberAccount, signedBilling } from '../claude-plan/billing.ts';
import { planHolds } from '../claude-plan/holds.ts';
import { type FetchTarball, type Pins, programEntry, thisPlatform } from '../claude-plan/install.ts';
import { Installer, guardedFetch } from '../claude-plan/installer.ts';
import { ClaudePlanRuntime } from '../claude-plan/runtime.ts';
import { signedTrains } from '../claude-plan/trains.ts';
import { Contexts } from '../context.ts';
import { blobAsBase64, noteReader } from '../pictures.ts';
import { registerPlanLane } from '../runtimes.ts';
import type { AgentRuntime } from '../types.ts';
import bundled from './codex-pins.json' with { type: 'json' };
import { sandboxed } from './process.ts';
import type { ProgramParts, StartProgram } from './program.ts';
import { openSession } from './session.ts';
import { SignIns } from './sign-in.ts';

export const CODEX_PINS: Pins = bundled;

const MAX_TURNS = 24;
/** The program itself waits five minutes for a silent vendor. It is given the time to say so. */
const IDLE_MS = 6 * 60_000;

export interface CodexPlanOptions {
  folder: string;
  /** Only a test gives these: a program of its own, already there, and the packages of a made-up one. */
  start?: StartProgram;
  pins?: Pins;
  platform?: string;
  fetchTarball?: FetchTarball;
}

export function codexPlanModule(o: CodexPlanOptions): DaemonModule {
  const pins = o.pins ?? CODEX_PINS;
  const platform = o.platform ?? thisPlatform();
  /** Its files were there and whole when they were last looked at. Each start looks again. */
  let isReady = o.start !== undefined;
  let signIns: SignIns | null = null;
  let installer: Installer | null = null;
  let unfollow: (() => void) | null = null;

  return {
    name: 'codex-plan',
    core: false,
    requires: ['blobs', 'redactor', 'labels', 'allowedChain', 'egressProxy', 'guardedDialer'],
    wire(h: Host) {
      const { clock } = h;
      const store = (): Host['store'] => h.store;
      const files = new Installer({
        ...{ name: 'codex_plan', dataDir: o.folder, pins, platform, log: () => h.log },
        fetch: o.fetchTarball ?? guardedFetch(h, 'runtime:codex-install'),
        onInstalled: () => {
          isReady = true;
        },
      });
      installer = files;
      const logins = join(o.folder, 'runtimes', 'logins', 'codex');
      const start: StartProgram =
        o.start ??
        sandboxed({
          ...{ log: h.log, data: o.folder, jobs: join(o.folder, 'workspaces', '.plans', 'jobs') },
          sandbox: () => h.optional('sandbox'),
          sandboxReady: () => h.need('core-shell'),
          proxy: () => h.port('egressProxy'),
          installed: () => files.checkFast(),
          programIn: (dir) => programEntry(dir, platform, pins),
          loginDir: (account) => signs.folder(account),
        });
      const program: ProgramParts = { start, clock, log: h.log, version: pins.programVersion };
      const holds = planHolds({
        ...{ breakers: new Breakers(store, clock), store, clock, runtime: 'codex' },
      });
      const signs = new SignIns({
        ...{ program, store, clock, log: () => h.log, holds, logins },
        installed: async () => {
          if (!isReady) await files.installed();
        },
        providerOf: (account) => {
          const signIn = planSignInOf(h.store, account);
          return signIn?.runtime === 'codex' ? signIn.provider : null;
        },
      });
      signIns = signs;
      const billing = signedBilling(store);
      const contexts = new Contexts(clock, store, () => h.port('blobs'));
      const trains = signedTrains(store);
      const noteOf = noteReader({
        log: () => h.log,
        redactor: () => h.port('redactor'),
        pictures: () => h.optional('pictures'),
      });

      const make = (ref: ModelRef): AgentRuntime =>
        new ClaudePlanRuntime({
          ...{ clock, log: h.log, contexts, trains, noteOf },
          redactor: h.port('redactor'),
          labels: h.port('labels'),
          names: { program: 'ChatGPT', log: 'codex_plan' },
          openSession: (plan, { server, canUseTool, maxTurns }) =>
            openSession(
              { ...program, start: signs.start },
              {
                ...{ account: plan.profile, model: plan.model, systemPrompt: plan.systemPrompt },
                ...{ tools: server.tools, canUseTool, maxTurns },
                onRoom: (room) => signs.noteRoom(plan.profile, room),
              },
            ),
          // Its environment is made of constants (`settings.ts`), and nothing of the daemon's goes in.
          baseEnv: {},
          ...{ maxTurns: MAX_TURNS, idleMs: IDLE_MS, programVersion: pins.programVersion },
          admit: {
            // One slug is one bill, and two sign-ins at this vendor can have two.
            subscriptionProvider: ref.provider,
            allowed: (chain, policy) => h.port('allowedChain')(chain, policy),
            billing,
          },
          loginDir: (account) => signs.folder(account),
          // The start of the program makes the folder that it works in. This one stays empty, and goes with the session.
          workDir: (threadId) => join(o.folder, 'workspaces', '.plans', 'sessions', threadId),
          image: (blob) => blobAsBase64(h.port('blobs'), blob),
          reportLimit: (p, resetsAt) => holds.limit(p, resetsAt),
          reportSignInLost: (p, why) => holds.signInLost(p, why),
          reportSignInOk: (p) => holds.signInOk(p),
          reportBillingLapsed: (p, why) => holds.billingLapsed(p, why),
          rememberAccount: (account, who) => h.store.tx((t) => rememberAccount(t, account, who, clock.now())),
          lastAccount: (account) => h.store.readTx((r) => lastAccount(r, account)),
          planLimited: (profile) => holds.limitedUntil({ provider: ref.provider, profile }),
          zone: () => h.store.readTx(ownerZone),
        });

      registerPlanLane('codex', {
        make,
        ready: () => isReady,
        billingSafe: (account) => billing(account).planOnly && signs.state(account).step === 'signed_in',
        planLimited: (profile) => {
          const provider = planSignInOf(h.store, profile)?.provider;
          return provider === undefined ? null : holds.limitedUntil({ provider, profile });
        },
      });
      registerPlanDoor({
        runtime: 'codex',
        program: () => files.step(isReady),
        install: () => files.start(),
        signIn: (account) => signs.state(account),
        start: (account) => signs.begin(account),
        cancel: (account) => signs.cancel(account),
        signOut: (account) => signs.signOut(account),
        models: (account) => signs.models(account),
        room: (account) => signs.room(account),
        training: {
          ask: 'Is "Improve the model for everyone" switched off in your ChatGPT account? Only you can see that setting, so your word counts.',
          where:
            'It is a switch with that name in the settings of ChatGPT, among the controls for your data. The same place holds for its website and its app.',
        },
      });
    },
    async work(h, t) {
      if (o.start === undefined) {
        const ready = await installer?.check();
        if (!t.live()) return;
        isReady = ready?.ready === true;
      }
      const sweep = (): void => {
        signIns?.sweep().catch((e: unknown) => h.log.error('codex_plan.sweep', e));
      };
      unfollow ??= h.store.onCommit((events) => {
        if (events.some((e) => e.type === 'connection.changed')) sweep();
      });
      await signIns?.sweep();
    },
    async stop() {
      unfollow?.();
      unfollow = null;
      await signIns?.stop();
    },
  };
}
