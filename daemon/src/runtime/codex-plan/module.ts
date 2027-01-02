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
import { isHosted } from '../../installation/payer.ts';
import { Breakers } from '../../models/breakers.ts';
import { seesPictures } from '../../models/control.ts';
import { registerPlanDoor } from '../../models/plan-door.ts';
import { planSignInOf } from '../../models/profiles.ts';
import type { ModelRef } from '../../models/types.ts';
import {
  hasPlanAt,
  isOtherAccount,
  lastAccount,
  rememberAccount,
  signedBilling,
} from '../claude-plan/billing.ts';
import { planHolds } from '../claude-plan/holds.ts';
import { type FetchTarball, type Pins, programEntry, thisPlatform } from '../claude-plan/install.ts';
import { Installer, guardedFetch } from '../claude-plan/installer.ts';
import { ClaudePlanRuntime } from '../claude-plan/runtime.ts';
import { signedTrains } from '../claude-plan/trains.ts';
import { Contexts } from '../context.ts';
import { PictureReader } from '../picture-reader.ts';
import { planQueuedBusyIn } from '../plan-busy-check.ts';
import { PlanLeaves } from '../plan-leaves.ts';
import { PlanLogins } from '../plan-logins.ts';
import { registerPlanLane } from '../runtimes.ts';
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
  /** Why it is off although its files are whole: it offered or did what it must not. Until they are looked at again. */
  let unfit: string | null = null;
  let signIns: SignIns | null = null;
  let installer: Installer | null = null;
  let planLeaves: PlanLeaves | null = null;

  return {
    name: 'codex-plan',
    core: false,
    requires: ['blobs', 'redactor', 'labels', 'judging'],
    wants: ['allowedChain', 'egressProxy', 'guardedDialer'],
    wire(h: Host) {
      const { clock } = h;
      const store = (): Host['store'] => h.store;
      // The same leave engine as the Claude plan (R-637): one engine, no rule of its own for Codex. Its crash recovery
      // runs at start (in `work`), not here — the store is not read while the modules are wired. A marked held turn
      // counts as used and one without the mark is given back (point 9).
      // Owner-first (point 5): a run the owner did not start waits while the owner has a message QUEUED in another thread
      // on a sign-in of the same company, before that queued turn has stamped its plan_account. The one shared check
      // (`planQueuedBusyIn`) resolves the queued run the owner's own way; the engine ends the wait by the very same check,
      // so the two never disagree and a queued message cannot flap the wait.
      const queuedOwnerOn = (account: string, exceptRunId: string): boolean =>
        h.store.readTx((r) => planQueuedBusyIn(r, h, account, exceptRunId));
      planLeaves = new PlanLeaves({
        store: () => h.store,
        clock,
        queuedBusy: queuedOwnerOn,
        isHosted: () => isHosted(h),
      });
      const files = new Installer({
        ...{ name: 'codex_plan', dataDir: o.folder, pins, platform, log: () => h.log },
        fetch: o.fetchTarball ?? guardedFetch(h, 'runtime:codex-install'),
        onInstalled: () => {
          [isReady, unfit] = [true, null];
        },
      });
      installer = files;
      const start: StartProgram =
        o.start ??
        sandboxed({
          ...{ log: h.log, data: o.folder, jobs: join(o.folder, 'workspaces', '.plans', 'jobs') },
          sandbox: () => h.optional('sandbox'),
          sandboxReady: () => h.need('core-shell'),
          proxy: () => h.port('egressProxy'),
          installed: async () => {
            const ready = await files.checkFast();
            // Else an installation that is asked for would find nothing to do.
            if (!ready.ready) isReady = false;
            return ready;
          },
          programIn: (dir) => programEntry(dir, platform, pins),
          loginDir: (account) => logins.folder(account),
        });
      const program: ProgramParts = { start, clock, log: h.log, version: pins.programVersion };
      const holds = planHolds({
        wake: () => h.optional('signals')?.limitChanged(),
        ...{ breakers: new Breakers(store, clock), store, clock, runtime: 'codex' },
      });
      const logins: PlanLogins = new PlanLogins({
        runtime: 'codex',
        ...{ root: join(o.folder, 'runtimes', 'logins', 'codex'), store, clock, log: () => h.log },
        letGo: (account) => holds.forget(account),
        giveUp: (account) => signs.cancel(account),
        tell: (account) => signs.tell(account),
        drop: (t, account) => signs.drop(t, account),
        known: () => signs.known(),
        takeAway: (t, account) => h.optional('connections')?.remove(t, account),
      });
      const signs: SignIns = new SignIns({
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
      const contexts = new Contexts(
        clock,
        store,
        () => h.port('blobs'),
        () => h.port('redactor'),
      );
      const trains = signedTrains(store);

      const make = (ref: ModelRef): ClaudePlanRuntime => {
        const reader = new PictureReader({
          ...{ clock, log: () => h.log, contexts, labels: h.port('labels') },
          redactor: () => h.port('redactor'),
          client: () => h.port('modelClient'),
          allowed: () => h.port('allowedChain'),
          pictures: () => h.optional('pictures'),
        });
        return new ClaudePlanRuntime({
          ...{ clock, log: h.log, contexts, trains },
          pictures: () => h.optional('pictures'),
          look: (pictures, x) => reader.look(pictures, x),
          sees: (at) => seesPictures(h.optional('modelControl'), at),
          redactor: h.port('redactor'),
          fill: (text, by) => h.optional('vaultUse')?.fill(text, by) ?? text,
          labels: h.port('labels'),
          judging: h.port('judging'),
          names: { program: 'ChatGPT', log: 'codex_plan' },
          openSession: (plan, { server, canUseTool, maxTurns }) =>
            openSession(
              { ...program, start: signs.start },
              {
                ...{ account: plan.profile, model: plan.model, systemPrompt: plan.systemPrompt },
                ...(plan.effort === undefined ? {} : { effort: plan.effort }),
                ...{ tools: server.tools, canUseTool, maxTurns },
                onRoom: (room) => signs.noteRoom(plan.profile, room),
                onUnfit: (why) => {
                  [isReady, unfit] = [false, why];
                },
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
          planLeaves: planLeaves ?? undefined,
          loginDir: (account) => logins.folder(account),
          begins: (account, end) => logins.begins(account, end),
          // The start of the program makes the folder that it works in. This one stays empty, and goes with the session.
          workDir: (threadId) => join(o.folder, 'workspaces', '.plans', 'sessions', threadId),
          reportLimit: (p, resetsAt) => holds.limit(p, resetsAt),
          reportSignInLost: (p, why) => holds.signInLost(p, why),
          reportSignInOk: (p, heard) => holds.signInOk(p, heard),
          heardSignIn: (p) => holds.heardSignIn(p),
          reportBillingLapsed: (p) => holds.billingLapsed(p),
          reportModelRefused: (profile, model) => holds.modelRefused(profile, model),
          rememberAccount: (account, who) => h.store.tx((t) => rememberAccount(t, account, who, clock.now())),
          isOtherAccount: (account, who) => h.store.readTx((r) => isOtherAccount(r, account, who)),
          planLimited: (profile) => holds.limitedUntil({ provider: ref.provider, profile }),
          zone: () => h.store.readTx(ownerZone),
        });
      };

      h.extend('healthParts', (parts) =>
        parts.also(() =>
          unfit === null
            ? signs.usingBuiltIns()
              ? [
                  {
                    component: 'codex-plan',
                    title: 'ChatGPT plan',
                    state: 'degraded',
                    detail: 'Using the built-in list until ChatGPT sends its models.',
                  },
                ]
              : []
            : [
                {
                  ...{ component: 'codex-plan', title: 'ChatGPT plan', state: 'degraded' },
                  detail: `it is off until it is installed again: ${unfit}`,
                },
              ],
        ),
      );
      registerPlanLane('codex', {
        make,
        notice: (ref, turn) => make(ref).notice(ref, turn),
        ready: () => isReady,
        billingSafe: (account) => billing(account).planOnly,
        planLimited: (profile) => {
          const provider = planSignInOf(h.store, profile)?.provider;
          return provider === undefined ? null : holds.limitedUntil({ provider, profile });
        },
      });
      registerPlanDoor({
        runtime: 'codex',
        program: () => {
          const now = files.step(isReady);
          return now.step === 'not_installed' && unfit !== null ? { step: 'failed', reason: unfit } : now;
        },
        install: () => files.start(),
        signIn: (account) => signs.state(account),
        start: (account) => signs.begin(account),
        cancel: (account) => signs.cancel(account),
        stop: (account) => logins.stop(account),
        signOut: (account) => logins.signOut(account),
        forget: (account) => logins.forget(account),
        removeBy: 'open the settings of ChatGPT, go to Security, and end the session of Codex there.',
        models: (account) => signs.models(account),
        room: (account) => signs.room(account),
        account: (account) => h.store.readTx((r) => lastAccount(r, account)?.email ?? null),
        training: {
          ask: '"Improve the model for everyone" is off in my ChatGPT account',
          where:
            'It is a switch with that name in the settings of ChatGPT, among the controls for your data. The same place holds for its website and its app. Only you can see it, so your word counts.',
        },
        unasked:
          'OpenAI advises a key for work that runs by itself, and describes a plan only for private use. It could limit your ChatGPT account.',
      });
    },
    async work(h, t) {
      // The plan-leave crash sweep is the engine's now, run once at the core start before any worker or lane (R-637
      // points 2, 7, 8, 9) — never here, so a module restart cannot re-sweep a live reservation.
      if (o.start === undefined) {
        const ready = await installer?.check();
        if (!t.live()) return;
        [isReady, unfit] = [ready?.ready === true, null];
        // Whoever has a plan signed in has ordered the program, also the version that an update brings (R-579).
        if (!isReady && h.store.readTx((r) => hasPlanAt(r, 'codex'))) installer?.start();
      }
      // A folder that cannot be read keeps no plan from answering.
      await signIns?.sweep().catch((e: unknown) => h.log.error('codex_plan.sweep', e));
    },
    async stop() {
      await signIns?.stop();
    },
  };
}
