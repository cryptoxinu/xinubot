/**
 * Google's models on the owner's own Google plan (R-638, R-714): the maker's unmodified program, driven without a window
 * as its maker documents it, put up in the sandbox for one talk, with nothing but Xinu's tools. The steps of a turn, its
 * budget, its approvals and its history are those of the plan's runtime of L39, as for the ChatGPT plan (L32); what is
 * here is the program, its lock and its sign-in.
 *
 * Not core. While its switch is off (`open.ts`) it brings nothing. While its program is not installed, or nobody is signed
 * in, a bot with such a model has its next one.
 */
import { join } from 'node:path';
import { metaOf, putMeta } from '../../backup/claim.ts';
import { XinuError } from '../../errors.ts';
import { ownerZone } from '../../engine/zone.ts';
import type { DaemonModule, Host } from '../../host.ts';
import { isHosted } from '../../installation/payer.ts';
import { Breakers } from '../../models/breakers.ts';
import { seesPictures } from '../../models/control.ts';
import { planCleanup, registerPlanDoor } from '../../models/plan-door.ts';
import { planSignInOf } from '../../models/profiles.ts';
import type { ModelRef } from '../../models/types.ts';
import { hasPlanAt, isOtherAccount, rememberAccount, signedBilling } from '../claude-plan/billing.ts';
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
import bundled from './antigravity-pins.json' with { type: 'json' };
import { programName } from './models.ts';
import { ANTIGRAVITY } from './open.ts';
import { sandboxed } from './process.ts';
import { type StartProgram, openSession } from './session.ts';
import { SignIns, kept } from './sign-in.ts';

export const ANTIGRAVITY_PINS: Pins = bundled;

const MAX_TURNS = 24;
/**
 * A long thought keeps it silent; a tool of ours stops this clock. The owner waits meanwhile, and when nothing was said
 * yet the next model takes over. At a limit it is given up long before (`session.ts`).
 */
const IDLE_MS = 3 * 60_000;

export interface AntigravityPlanOptions {
  folder: string;
  /** Only a test gives these: the switch, a program of its own, already there, and the packages of a made-up one. */
  isOpen?: boolean;
  start?: StartProgram;
  pins?: Pins;
  platform?: string;
  fetchTarball?: FetchTarball;
}

export function antigravityPlanModule(o: AntigravityPlanOptions): DaemonModule {
  const isOpen = o.isOpen ?? ANTIGRAVITY.open;
  const pins = o.pins ?? ANTIGRAVITY_PINS;
  const platform = o.platform ?? thisPlatform();
  /** Its files were there and whole when they were last looked at. Each start looks again. */
  let isReady = o.start !== undefined;
  /** Why it is off although its files are whole: it offered or did what it must not. Until they are looked at again. */
  let unfit: string | null = null;
  const heldKey = 'antigravity_unfit:' + pins.programVersion;
  let repairing = false;
  let signIns: SignIns | null = null;
  let installer: Installer | null = null;

  return {
    name: 'antigravity-plan',
    core: false,
    requires: ['blobs', 'redactor', 'labels', 'judging'],
    wants: ['allowedChain', 'egressProxy', 'guardedDialer'],
    wire(h: Host) {
      const { clock } = h;
      const store = (): Host['store'] => h.store;
      if (!isOpen) {
        const holds = planHolds({
          breakers: new Breakers(store, clock),
          store,
          clock,
          runtime: 'antigravity',
        });
        const local = new PlanLogins({
          runtime: 'antigravity',
          root: join(o.folder, 'runtimes', 'logins', 'antigravity'),
          store,
          clock,
          log: () => h.log,
          letGo: (id) => holds.forget(id),
          drop: (t, id) => {
            const had = kept.read(t, id) !== null;
            kept.drop(t, id);
            return had;
          },
        });
        planCleanup.add('antigravity', (id) => local.forget(id));
        return;
      }
      // The one engine of leaves (R-637). A run that the owner did not start waits while a message of theirs is queued for
      // a sign-in of the same company, by the very check with which the engine ends that wait.
      const planLeaves = new PlanLeaves({
        ...{ store, clock },
        isHosted: () => isHosted(h),
        queuedBusy: (account, exceptRunId) =>
          h.store.readTx((r) => planQueuedBusyIn(r, h, account, exceptRunId)),
      });
      const files = new Installer({
        ...{ name: 'antigravity_plan', dataDir: o.folder, pins, platform, log: () => h.log },
        fetch: o.fetchTarball ?? guardedFetch(h, 'runtime:antigravity-install'),
        onInstalled: () => {
          isReady = unfit === null || repairing;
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
      const holds = planHolds({
        ...{ breakers: new Breakers(store, clock), store, clock, runtime: 'antigravity' },
      });
      const logins: PlanLogins = new PlanLogins({
        runtime: 'antigravity',
        ...{ root: join(o.folder, 'runtimes', 'logins', 'antigravity'), store, clock, log: () => h.log },
        letGo: (account) => holds.forget(account),
        giveUp: (account) => signs.cancel(account),
        tell: (account) => signs.tell(account),
        drop: (t, account) => signs.drop(t, account),
        known: () => signs.known(),
        takeAway: (t, account) => h.optional('connections')?.remove(t, account),
      });
      const signs: SignIns = new SignIns({
        ...{ start, store, clock, log: () => h.log, holds, logins },
        installed: async () => {
          if (unfit !== null && !repairing)
            throw new XinuError('unsupported', 'Repair the Google plan program first.');
          if (!isReady) await files.installed();
        },
        providerOf: (account) => {
          const signIn = planSignInOf(h.store, account);
          return signIn?.runtime === 'antigravity' ? signIn.provider : null;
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
      const program = { start: signs.start, clock, log: h.log, version: pins.programVersion };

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
          // No `fill`: this program writes what it hears to its disk, and a value of the vault stays in memory (R-728).
          redactor: h.port('redactor'),
          labels: h.port('labels'),
          judging: h.port('judging'),
          names: { program: 'Google', log: 'antigravity_plan' },
          openSession: (plan, { server, canUseTool, maxTurns }) =>
            openSession(program, {
              ...{ account: plan.profile, model: plan.model, systemPrompt: plan.systemPrompt },
              variant: programName(plan.model, signs.models(plan.profile), plan.effort),
              ...{ tools: server.tools, canUseTool, maxTurns },
              onUnfit: (why) => {
                [isReady, unfit, repairing] = [false, why, false];
                h.store.tx((t) =>
                  putMeta(
                    t,
                    heldKey,
                    'The program offered a tool outside Xinu. Install it again and check it before use.',
                    clock.now(),
                  ),
                );
              },
              verified: () => {
                if (unfit === null) return;
                if (!repairing || !isReady)
                  throw new XinuError('unsupported', 'Repair the Google plan program first.');
                h.store.tx((t) => {
                  t.prepare('DELETE FROM meta WHERE key = ?').run([heldKey]);
                });
                [unfit, repairing] = [null, false];
              },
            }),
          // Its environment is made of constants (`settings.ts`), and nothing of the daemon's goes in.
          baseEnv: {},
          ...{ maxTurns: MAX_TURNS, idleMs: IDLE_MS, programVersion: pins.programVersion },
          admit: {
            // One slug is one bill, and two sign-ins at this vendor can have two.
            subscriptionProvider: ref.provider,
            allowed: (chain, policy) => h.port('allowedChain')(chain, policy),
            billing,
          },
          ...{ planLeaves, passesOnUnanswered: true },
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
            ? []
            : [
                {
                  ...{ component: 'antigravity-plan', title: 'Google plan', state: 'degraded' },
                  detail: `it is off until it is installed again: ${unfit}`,
                },
              ],
        ),
      );
      registerPlanLane('antigravity', {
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
        runtime: 'antigravity',
        isWithoutVault: true,
        program: () => {
          const now = files.step(isReady);
          return now.step === 'not_installed' && unfit !== null ? { step: 'failed', reason: unfit } : now;
        },
        install: () => {
          repairing = unfit !== null;
          files.start();
        },
        signIn: (account) => signs.state(account),
        start: (account) => signs.begin(account),
        code: (account, code) => signs.code(account, code),
        cancel: (account) => signs.cancel(account),
        stop: (account) => logins.stop(account),
        signOut: (account) => logins.signOut(account),
        forget: (account) => logins.forget(account),
        removeBy:
          'open your Google Account, go to Security, then to the connections with other apps, and take away Antigravity.',
        models: (account) => signs.models(account),
        // It says nothing of what is left before the limit is met.
        room: () => null,
        unasked:
          'Google allows this through its own program, but may suspend Antigravity access if it finds a breach.',
        training: {
          ask: '"Enable Telemetry" is off for my Google account in Antigravity',
          where:
            'It is a switch in the settings of Antigravity, and is kept with your Google account. Only you can see it, so your word counts. With it off, Google still uses what passes through to provide the service, to process feedback and to keep Antigravity safe.',
        },
      });
    },
    async work(h, t) {
      if (!isOpen) return;
      unfit = h.store.readTx((r) => metaOf(r, heldKey));
      if (unfit !== null) isReady = false;
      if (o.start === undefined && unfit === null) {
        const ready = await installer?.check();
        if (!t.live()) return;
        isReady = ready?.ready === true;
        // Whoever has a plan signed in has ordered the program, also the version that an update brings (R-579).
        if (!isReady && h.store.readTx((r) => hasPlanAt(r, 'antigravity'))) installer?.start();
      }
      // A folder that cannot be read keeps no plan from answering.
      await signIns?.sweep().catch((e: unknown) => h.log.error('antigravity_plan.sweep', e));
    },
    async stop() {
      await signIns?.stop();
    },
  };
}
