import { statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { Labels } from '@xinu/proto';
import { idMaker } from '../ids.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule, Host } from '../host.ts';
import { isHosted } from '../installation/payer.ts';
import { registerSystemJob, setAutomationGate } from '../engine/module.ts';
import { onSpaceOpened } from '../engine/registry.ts';
import type { Reader } from '../engine/rows.ts';
import type { AutomationWork, Run } from '../engine/types.ts';
import { registerWritten } from '../engine/wrong-clock.ts';
import { onCardAnswer, onNoticeAction, registerAnswerRef } from '../gateway/mount.ts';
import { onClockRight, onOwnerBack } from '../gateway/owner-act.ts';
import { Decisions } from '../attention/log.ts';
import { PlanLeaves } from '../runtime/plan-leaves.ts';
import type { DataDir } from '../store/datadir.ts';
import type { Tx } from '../store/index.ts';
import { wireSchedule } from '../tools/schedule/wire.ts';
import { registerBuilder } from '../tools/not-yet.ts';
import { developerTools } from '../tools/shell/developer.ts';
import { AlarmDesk } from './alarms.ts';
import { type AutomationId, accountsOf, isTimed } from './automation.ts';
import { isMorningNear, morningCard, tellHeld, workBehind } from './attention.ts';
import { ownerBack } from './away.ts';
import {
  type StartReply,
  REPLY,
  askSections,
  composeBrief,
  digestAnswer,
  registerBriefGate,
} from './brief.ts';
import { convert, isStaleTrial, isTrial, isTrialOver, offerCode } from './convert-offer.ts';
import { AutomationFiles } from './digest.ts';
import { takeBackAutomations } from './disowned.ts';
import { nextExpected } from './expected.ts';
import type { BeginTask, TaskForm } from './forms.ts';
import { endOldHolds } from './goes-on.ts';
import { recoverAsks, replacedWork } from './questions.ts';
import { Held } from './held.ts';
import { payHolds } from './holds-owed.ts';
import { type Holds, StoredHolds, accountHolds, inForce } from './holds.ts';
import { PRIVATE_LEFT, endLeft, pauseLeft } from './left-behind.ts';
import { compareMandates, freeUnder, holdUnder } from './mandate-holds.ts';
import { hasNoNetwork } from './network.ts';
import {
  type Fired,
  type Firing,
  fire,
  fireLater,
  foldedIn,
  labelsOfAll,
  latestOccurrence,
  staleIn,
  triggerKeys,
} from './occurrences.ts';
import { Outcomes } from './outcomes.ts';
import { StoredOwnJobs } from './own-jobs.ts';
import type { Parts } from './parts.ts';
import { type Disk, registerDiskRoom } from './ready/free-disk.ts';
import { Ready } from './ready/ready.ts';
import { mountReady } from './ready/routes.ts';
import { Signals, canWatch } from '../reminders/signals.ts';
import { registerReminderJob } from './reminder-job.ts';
import { Reminders } from './reminders.ts';
import { type OffersRefused, awayOf, isImmediate } from './registries.ts';
import { restsAgain } from './rests-again.ts';
import { judge } from './right.ts';
import { mountScheduler, waitingItems } from './routes.ts';
import { audienceOf, findAutomation, readOccurrence } from './rows.ts';
import { RunLog } from './run-log.ts';
import { Scheduler, type SchedulerParts } from './scheduler.ts';
import { SandboxedScripts, type Scripts } from './scripts.ts';
import { setTimesRight } from './set-right.ts';
import { Versions } from './versions.ts';

/** Starts an automation once for this key, in the transaction of whoever saw why. */
export type Fire = (t: Tx, id: AutomationId, f: Firing) => Fired;
/** The later step of a firing that has begun, in the transaction of its first one. */
export type FireLater = (t: Tx, id: AutomationId, f: { of: string; dueAt: number; labels: Labels }) => void;
declare module '../host.ts' {
  interface PortMap {
    fire: Fire;
    fireLater: FireLater;
    holds: Holds;
    /** For the module that watches what starts an automation (L19b). */
    triggerHost: TriggerHost;
    reminders: Reminders;
    /** L89c: which form a taught task has. */
    taskForm: TaskForm;
    /** L89c: what a run of a model is told that works on one. */
    beginTask: BeginTask;
  }
}

export interface TriggerHost {
  p: Parts;
  holds: StoredHolds;
  outcomes: Pick<Outcomes, 'refused'>;
}

export interface SchedulerOptions {
  dir: Pick<DataDir, 'root'>;
  /** Only a test gives it: scripts that no sandbox runs. */
  scripts?: Scripts;
  disk?: Disk;
  offersRefused?: OffersRefused;
  isOffline?: () => boolean;
}

/** What can change which reminders are an alarm, and on which phone. */
const OF_ALARMS: ReadonlySet<string> = new Set([
  ...['automation.changed', 'device.enrolled', 'device.changed'],
]);

/** Work that begins by itself: reminders, jobs and prompts, at their time or when something happens. */
export function schedulerModule(o: SchedulerOptions): DaemonModule {
  let scheduler: Scheduler | null = null;
  let bots = (): Promise<unknown> => Promise.resolve();
  const pulse = (): void => scheduler?.pulse();
  let follow = (): (() => void) => () => undefined;
  let pay = (): void => undefined;
  let lookAtLeft = (): void => undefined;
  return {
    name: 'scheduler',
    core: false,
    requires: [
      'engine',
      'homeRepo',
      'roster',
      'proposals',
      'mandates',
      'blobs',
      'hostSample',
      'toolRegistry',
      'labels',
      'policy',
      'ownerAuthority',
    ],
    wire(h) {
      bots = () => h.need('bots');
      const p = partsOf(h, o);
      const holds = new StoredHolds(p, pulse);
      pay = () => h.store.tx((t) => payHolds(t, holds));
      const tools = () => h.port('toolRegistry').all();
      const versions = new Versions(p, {
        ...{ proposals: () => h.port('proposals'), holds, tools, offersRefused: o.offersRefused ?? {} },
      });
      const outcomes = new Outcomes(p, { holds, versions, tools });
      scheduler = new Scheduler(p, { holds, versions, outcomes });
      const alarms = new AlarmDesk(p, () => h.optional('reminderRows'));
      h.provide('alarms', alarms);
      const reminders = new Reminders(p, {
        ...{ versions, holds, pulse, alarms },
        canWatch: (r, space, c) => canWatch(h, r, space, c),
        rows: () => h.optional('reminderRows'),
        seen: (t, s, text, other) => h.optional('reminderWords')?.tellDone(t, s, text, other),
      });
      /** In a transaction of its own, after the one that changed something. */
      const lookAtAlarms = (how: (t: Tx) => void): void => {
        try {
          h.store.tx(how);
        } catch (e) {
          h.log.error('scheduler.alarms', e);
        }
      };
      let isLooking = false;
      follow = () => {
        lookAtAlarms((t) => alarms.begin(t));
        return h.store.onCommit((events) => {
          if (!isLooking && events.some((e) => OF_ALARMS.has(e.type))) {
            isLooking = true;
            queueMicrotask(() => {
              isLooking = false;
              lookAtAlarms((t) => alarms.look(t));
            });
          }
          const changed = new Map(
            events.flatMap(({ type, payload }) => {
              if (type !== 'record.changed') return [];
              const { space, collection: tracker } = payload as { space: string; collection: string };
              return [[`${space}/${tracker}`, { space, tracker }] as const];
            }),
          );
          // In a transaction of its own, after the one that wrote the row.
          for (const at of changed.values())
            queueMicrotask(() => {
              try {
                reminders.rowChanged(at);
              } catch (e) {
                h.log.error('scheduler.reminders.row', e);
              }
            });
        });
      };
      registerReminderJob(reminders, () => h.optional('reminderChecks'));
      const disk = o.disk ?? (() => roomAt(o.dir.root));
      registerDiskRoom(disk);
      const signals = new Signals(h, reminders, o.dir.root);
      registerSystemJob('reminders.signals', 'every@1m', () => signals.look());
      registerSystemJob('reminders.sweep', 'daily@04:35', () => Promise.try(() => reminders.sweep()));
      // One that was too far ahead to be set comes near.
      registerSystemJob('alarms.look', 'daily@04:50', () =>
        Promise.try(() => h.store.tx((t) => alarms.look(t))),
      );

      h.provide('automations', versions);
      h.provide('ownJobs', new StoredOwnJobs(p, versions));
      h.provide('automationApplier', {
        accept(t, given, o) {
          const turn = convert(t, given, o.deviceId);
          if (turn === null) return versions.accept(t, given, o);
          queueMicrotask(() => p.notify(turn.threadId));
          return turn.taken;
        },
        refused(t, given) {
          const id = versions.offerOf(given);
          if (id !== null) h.optional('offerRefused')?.(t, id);
          versions.refused(t, given);
        },
        isCovered: (r, given) => versions.isCovered(r, given),
      });
      const offers = { ...p, proposals: () => h.port('proposals'), tools: () => h.port('toolRegistry') };
      registerSystemJob('automations.offers', 'daily@04:40', () =>
        Promise.try(() => h.store.tx((t) => offerCode(offers, t))),
      );
      registerSystemJob('automations.log', 'daily@04:45', () => p.runLog.renew());
      h.provide('automationDigests', versions);
      h.provide('holds', holds);
      h.provide('triggerHost', { p, holds, outcomes });
      h.provide('accountHolds', accountHolds(holds));
      const decisions = new Decisions({ store: () => h.store, log: () => h.log });
      const read = <T>(fn: (r: Reader) => T): T => h.store.readTx(fn);
      h.provide('attentionWork', workBehind(p));
      h.provide('nextDelivery', { at: () => read((r) => nextExpected(p, r, decisions)) });
      registerSystemJob('attention.held', 'daily@07:00', () =>
        Promise.try(() => h.store.tx((t) => tellHeld(p, t))),
      );
      registerBriefGate(p);
      h.provide('brief', {
        isNear: (r) => isMorningNear(p, r),
        async compose() {
          const sections = await askSections(p);
          return read((r) => {
            const s = morningCard(p, r);
            const a = s === null ? null : inForce(p, r, s);
            return composeBrief(p, r, s === null || a === null ? null : { s, a }, [], sections);
          });
        },
      });
      onSpaceOpened('scheduler', pulse);
      onOwnerBack((t, from) => ownerBack(p, t, from));
      registerWritten('occurrences', latestOccurrence);
      onClockRight((t) => {
        if (setTimesRight(p, t)) queueMicrotask(pulse);
      });
      onCardAnswer('digest', (t, card, answer, c) => {
        const replies = h.optional('replyDrafts');
        const start: StartReply | null =
          replies === null ? null : (tx, i) => replies.start(tx, { ...i, from: card.threadId });
        return digestAnswer({ start: () => start })(t, card, answer, c);
      });
      registerAnswerRef(REPLY, (_t, threadId) => ({ threadId }));
      h.provide('reminders', reminders);
      h.provide('fire', (t, id, f) => {
        const a = inForce(p, t, id);
        const alone = f.alone === true || (a !== null && isImmediate(a.trigger));
        const how = fire(p, t, id, f, { alone, inGroup: a?.trigger.kind === 'group' });
        // It looks after this transaction, and finds nothing when that is rolled back.
        if (alone) scheduler?.startNow(id);
        pulse();
        return how;
      });
      h.provide('fireLater', (t, id, f) => {
        fireLater(p, t, id, f);
        pulse();
      });
      const held = new Held(p, {
        reminders,
        rows: () => h.optional('reminderRows'),
        rang: (t, deviceId, firingIds) => h.optional('pushStatus')?.rang(t, deviceId, firingIds),
        doubt: (t, deviceId) => alarms.doubt(t, deviceId),
      });
      h.provide('heldFirings', held);
      h.provide('inboxItems', waitingItems(p));
      mountScheduler({
        ...{ p, versions, reminders, holds, held, alarms, pulse },
        ...{ rows: () => h.optional('reminderRows'), words: () => h.optional('reminderWords') },
        authority: () => h.port('ownerAuthority'),
        byHand: (t, id, key) => scheduler?.byHand(t, id, key) ?? { state: 'waits' },
      });
      const hasWeb = () => h.optional('fetchPage') !== null;
      mountReady(new Ready({ p, versions, reminders, tools, disk, hasWeb }), { p, pulse });
      registerBuilder('job');
      wireSchedule(h, {
        ...{
          ...p,
          versions,
          reminders,
          alarms,
          pulse,
          labels: () => h.port('labels'),
          policy: () => h.port('policy'),
          tools,
        },
        ...{ addresses: () => h.optional('addressRecord'), firstCost: () => h.optional('firstCost') },
        words: () => h.optional('reminderWords'),
        ...{ robots: () => h.optional('robots'), openFiles: () => h.optional('fileParts') },
      });
      h.extend('homeRepo', (home) => home.onChange((t, c, info) => versions.fileChanged(t, c, info)));
      h.extend('purger', (purger) => purger.onDone((t) => versions.purged(t)));
      h.extend('updates', (u) =>
        u.onAgain('automations', async (names) => {
          await h.need('bots');
          h.store.tx((t) => {
            for (const name of names) restsAgain(t, { versions, holds }, name);
          });
        }),
      );
      const cancel = (runId: string, by: string): void => h.port('engine').cancel(runId, by);
      onNoticeAction(PRIVATE_LEFT, (t, _card, action, c) => {
        if (action !== 'other') throw new XinuError('unsupported', 'this notice has no such button');
        endLeft(t, { versions, mandates: p.mandates, cancel }, c.deviceId);
      });
      // A restore ends devices while nothing of this runs.
      const atLeft = (t: Tx): void =>
        pauseLeft(t, {
          ...{ holds, now: p.clock.now(), engine: () => h.port('engine') },
          drop: (tx, those, reason) => scheduler?.drop(tx, those, reason),
        });
      lookAtLeft = () =>
        h.store.tx((t) => {
          compareMandates(t, p, holds);
          endOldHolds(t, holds, (s) => inForce(p, t, s)?.name ?? s.slug);
          recoverAsks(p, t);
          atLeft(t);
        });
      h.extend('devices', (d) => {
        d.onRevoked((t, _, { approvalOnly, isDisowned = false }) => {
          if (!approvalOnly && !isDisowned) atLeft(t);
        });
        d.onDisowned((t, gone) => {
          const lines = takeBackAutomations(t, { holds, cancel }, gone);
          atLeft(t);
          return lines;
        });
      });
      h.extend('mandates', (m) => {
        m.onStop((t, id) => {
          const all = holdUnder(t, holds, id);
          // The names go on a notice that every device reads.
          const shared = all.filter((s) => audienceOf(t, s) === 'space');
          return shared.map((s) => inForce(p, t, s)?.name ?? s.slug);
        });
        m.onSigned((t, id) => freeUnder(t, holds, id));
      });
      const gate = (t: Tx, run: Run): string | null => {
        payHolds(t, holds);
        return whyNot(p, t, run);
      };
      setAutomationGate(gate, {
        accounts: (run) => accountsIn(p, run),
        work: (r, run) => workOf(p, r, run),
        takesBack: (t, run) => takesBack(p, t, run),
        replaced: (r, run) => replacedWork(p, r, run),
      });
    },
    async work(_, attempt) {
      // Before it the bots are not there, and their work would look as if it were nobody's.
      await bots();
      if (attempt.signal.aborted) return;
      pay();
      lookAtLeft();
      scheduler?.begin();
      const unfollow = follow();
      attempt.signal.addEventListener(
        'abort',
        () => {
          unfollow();
          void scheduler?.close();
        },
        { once: true },
      );
    },
    stop: () => scheduler?.close() ?? Promise.resolve(),
  };
}

async function roomAt(folder: string): ReturnType<Disk> {
  const { bavail, blocks, bsize } = await statfs(folder);
  return { free: bavail * bsize, total: blocks * bsize };
}

function partsOf(h: Host, o: SchedulerOptions): SchedulerParts & { runLog: RunLog } {
  const scripts =
    o.scripts ??
    new SandboxedScripts({
      async sandbox() {
        await h.need('core-shell');
        return h.optional('sandbox');
      },
      folder: join(o.dir.root, 'workspaces', '.automations'),
      developer: developerTools(),
    });
  const planLeaves = new PlanLeaves({ store: () => h.store, clock: h.clock, isHosted: () => isHosted(h) });
  return {
    runLog: new RunLog({ store: () => h.store, clock: h.clock }, join(o.dir.root, 'logs', 'automations')),
    ...{ store: () => h.store, clock: h.clock, log: () => h.log, newId: idMaker(h.clock) },
    ...{ home: () => h.port('homeRepo'), files: new AutomationFiles(join(o.dir.root, 'home')) },
    ...{ roster: () => h.port('roster'), mandates: () => h.port('mandates'), blobs: () => h.port('blobs') },
    modelControl: () => h.optional('modelControl'),
    modelChoice: () => h.optional('modelChoice'),
    planLeaves: () => planLeaves,
    ...{ taskForm: () => h.optional('taskForm'), runTask: () => h.optional('taskRunner') },
    beginTask: () => h.optional('beginTask'),
    ...{ scripts: () => scripts, fetchPage: () => h.optional('fetchPage') },
    ...{ probe: () => h.port('hostSample'), notify: (threadId) => h.port('engine').notify(threadId) },
    cancel: (runId, by) => h.port('engine').cancel(runId, by),
    firstCost: () => h.optional('firstCost'),
    isOffline: o.isOffline ?? hasNoNetwork,
  };
}

/** Why a run of an automation may not be taken up now, in the transaction that would (rule 4). */
function whyNot(p: SchedulerParts, t: Tx, run: Run): string | null {
  const s = run.automation === undefined ? null : findAutomation(t, { bot: run.bot, slug: run.automation });
  if (s !== null && isTrial(run)) {
    if (isStaleTrial(t, run, s)) return 'over';
    const j = judge(p, t, s);
    return j.ok ? null : j.why;
  }
  if (s === null || run.occurrenceId === undefined) return 'removed';
  const o = readOccurrence(t, run.occurrenceId);
  if (o.state !== 'running' || o.runId !== run.rootId) return 'over';
  // It was started by hand and waits still. Its firing goes back, and is judged there against what is in force.
  const isNew = run.state === 'queued' && run.generation === 0;
  if (isNew && staleIn(foldedIn(t, o), s).length > 0) return 'changed_since';
  const j = judge(p, t, s);
  if (!j.ok) return j.why;
  // It waits as under a hold, and its firing begins again once its source is back.
  return awayOf(t, s, j.a, triggerKeys(t, j.a, foldedIn(t, o))) === 'none' ? null : 'held';
}
/**
 * One that was at work when the daemon stopped, and whose source is not here any more, begins again once that is back.
 * What it has shown or done would be there twice then, so one that has come so far goes on.
 */
function takesBack(p: SchedulerParts, t: Tx, run: Run): boolean {
  if (run.id !== run.rootId || run.automation === undefined || run.occurrenceId === undefined) return false;
  const s = findAutomation(t, { bot: run.bot, slug: run.automation });
  const a = s === null ? null : inForce(p, t, s);
  if (s === null || a === null) return false;
  const all = foldedIn(t, readOccurrence(t, run.occurrenceId));
  return awayOf(t, s, a, triggerKeys(t, a, all)) !== 'none' && !hasBegunToAct(t, run.id);
}
const hasBegunToAct = (r: Reader, rootId: string): boolean =>
  ['actions', 'cards'].some(
    (table) =>
      r
        .prepare(`SELECT 1 FROM ${table} WHERE run_id IN (SELECT id FROM runs WHERE root_id = ?) LIMIT 1`)
        .get([rootId]) !== undefined,
  );
const accountsIn = (p: SchedulerParts, run: Run): string[] => {
  const { automation: slug } = run;
  if (slug === undefined) return [];
  const a = p.store().readTx((r) => inForce(p, r, { bot: run.bot, slug }));
  return a === null ? [] : accountsOf(a);
};

function workOf(
  p: SchedulerParts,
  r: Reader,
  run: Pick<Run, 'id' | 'bot' | 'automation' | 'occurrenceId' | 'linkTools'>,
): AutomationWork | null {
  const { bot, automation: slug, occurrenceId } = run;
  const s = slug === undefined ? null : findAutomation(r, { bot, slug });
  const a = s === null ? null : inForce(p, r, s);
  // A trial is of one version of one routine, and stands still with it. Without that it has nothing to go by, not even
  // what other work has then.
  if (isTrial(run) && (a === null || isTrialOver(p, r, run, s)))
    return {
      ...{ tools: [], perRunMicro: 0, model: 'background', models: [] },
      labels: s?.labels ?? { spaces: [], private: false, untrusted: false, privateSources: [] },
      isOver: true,
    };
  if (s === null || a === null) return null;
  const o = occurrenceId === undefined ? [] : foldedIn(r, readOccurrence(r, occurrenceId));
  const tools = isTrial(run) ? (run.linkTools ?? []) : a.tools;
  return {
    ...{ tools, perRunMicro: a.budget.perRunMicro, model: a.model, models: a.models ?? [] },
    ...(isTimed(a.trigger) ? {} : { isEvent: true }),
    labels: labelsOfAll(o, s.labels),
  };
}
