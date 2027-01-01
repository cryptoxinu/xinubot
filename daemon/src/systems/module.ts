import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Labels } from '@xinu/proto';
import { registerSystemJob } from '../engine/module.ts';
import { XinuError } from '../errors.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { idMaker } from '../ids.ts';
import type { AutomationId } from '../scheduler/automation.ts';
import { registerBriefSection } from '../scheduler/brief.ts';
import { registerFeeds } from '../scheduler/feeds.ts';
import { registerJob } from '../scheduler/registries.ts';
import { findAutomation } from '../scheduler/rows.ts';
import { registerTriggerSource } from '../scheduler/triggers/port.ts';
import { registerReadyView } from '../views/ready.ts';
import { registerViewSource } from '../views/source-registry.ts';
import { registerBuilder } from '../tools/not-yet.ts';
import { whyNotNow } from '../scheduler/view.ts';
import type { DataDir } from '../store/datadir.ts';
import type { Tx } from '../store/index.ts';
import { developerTools } from '../tools/shell/developer.ts';
import type { SandboxRunner } from '../tools/shell/runner.ts';
import { KEEP, MADE, rememberOffer, wireSystemTool } from '../tools/system/wire.ts';
import { paperDays } from './book.ts';
import { healthOf, inMorningCard } from './health.ts';
import { feedsOf } from './feeds.ts';
import { cleanHistory, oweHistory } from './history.ts';
import { BY_HAND, REDRAW, SYSTEM_JOB, StepJob, formEvent, ledgerFor } from './job.ts';
import { SystemKeys, tooLate } from './keys.ts';
import { PACKAGES, automationSlug } from './manifest.ts';
import { PackageStore } from './packages.ts';
import { PageViews } from './page-views.ts';
import './port.ts';
import { stepReader } from './read-step.ts';
import type { FormInput } from './result.ts';
import { mountSystems } from './routes.ts';
import { type Stored, type SystemId, findSystem, findVersion, packagesNamed, runsWhere } from './rows.ts';
import { StepRunner } from './runner.ts';
import { SYSTEM_VIEW, ShownPages } from './shown.ts';
import { CLEANED, Systems } from './systems.ts';

/** What may have taken something away that a system stands on, or let it go on. */
const MOVES_IT: ReadonlySet<string> = new Set([
  ...['automation.changed', 'bot.changed'],
  // A value that was taken out of the space can have stood in the code of a system.
  ...['vault.saved', 'vault.changed', 'purge.applied'],
]);

/** Code that a bot has written and tested, and that the clock starts from then on, on paper alone (L41a). */
export function systemsModule(o: {
  dir: Pick<DataDir, 'root'>;
  /** Only a test gives it: a runner without a sandbox, for code of its own. */
  sandbox?: SandboxRunner;
}): DaemonModule {
  let settleNow = (): void => undefined;
  let isOpen = false;
  let isDue = false;
  /** One after another, and the daemon stops only when the last one is over. */
  let cleaning = Promise.resolve();
  /** After the transaction that it is called in, and once for all that happens in the meantime. */
  const settle = (): void => {
    if (!isOpen || isDue) return;
    isDue = true;
    queueMicrotask(() => {
      isDue = false;
      if (isOpen) settleNow();
    });
  };
  return {
    name: 'systems',
    core: false,
    requires: ['homeRepo', 'toolRegistry', 'blobs', 'redactor', 'secretSource', 'secretCarrier'],
    wants: [
      ...(['ownJobs', 'triggerHost', 'fire', 'trackers', 'mail', 'ownPlaces', 'systemHttp'] as const),
      ...(['packageFetcher', 'fetchPage', 'pauseSwitch', 'helper'] as const),
    ],
    wire(h) {
      const p = {
        ...{ store: () => h.store, clock: h.clock, log: () => h.log, home: () => h.port('homeRepo') },
        ...{ root: join(o.dir.root, 'home'), jobs: () => h.port('ownJobs') },
        ...{ blobs: () => h.port('blobs'), redactor: () => h.port('redactor') },
        halts: (t: Tx, id: AutomationId): void => h.optional('ownJobs')?.halt(t, id),
        talkOf: (t: Tx, id: AutomationId) => h.optional('ownJobs')?.talkOf(t, id) ?? null,
      };
      const systems = new Systems(p);
      const packages = new PackageStore({
        root: join(o.dir.root, 'toolchains', 'env'),
        fetcher: () => h.optional('packageFetcher'),
      });
      const keys = new SystemKeys({
        clock: h.clock,
        secrets: () => ({
          get: (name) => h.port('secretSource').get(name),
          put: (name, value) => h.port('secretCarrier').put(name, value),
          drop: async (name) => void (await h.port('helper').call('system.secret_delete', { name })),
        }),
      });
      const runner = new StepRunner({
        packages,
        async sandbox() {
          if (o.sandbox !== undefined) return o.sandbox;
          await h.need('core-shell');
          return h.optional('sandbox');
        },
        folder: join(o.dir.root, 'workspaces', '.systems'),
        developer: developerTools(),
      });
      const theirs = {
        places: () => h.optional('ownPlaces'),
        mail: () => h.optional('mail')?.connector ?? null,
      };
      const job = new StepJob({
        ...{ p, runner: () => runner, fetchPage: () => h.optional('fetchPage') },
        changed: (t, id) => systems.changedOnDisk(t, id),
        ran(t, id) {
          const s = findSystem(t, id);
          if (s !== null) systems.announce(t, s);
        },
        moved: (t, id, e) => systems.movedAway(t, id, e),
        gather: theirs,
        ...{ trackers: () => h.optional('trackers'), http: () => h.optional('systemHttp'), keys },
        redactor: () => h.port('redactor'),
        start: (t, s, step, key, labels) => goOn(t, s, step, key, labels),
      });
      settleNow = () => {
        // Nobody waits for this, so what one of them throws here would end the daemon.
        try {
          systems.settle();
        } catch (e) {
          h.log.error('systems.settle', e);
        }
        cleaning = cleaning
          .then(() => (isOpen ? cleanHistory(p) : undefined))
          .catch((e: unknown) => h.log.error('systems.history', e));
      };
      registerJob(SYSTEM_JOB, job.run, job.parts);
      registerBuilder('system');
      registerTriggerSource(`registered:${BY_HAND}`, {
        everyMinutes: () => null,
        describe: () => 'when you start it',
        poll: () => Promise.resolve({ firings: [], state: null }),
      });
      systems.onReady = (t, s, { draft }, isAnew) => {
        if (isAnew) keys.askAnew(t, s);
        keys.askFor(t, s, draft, s.threadId);
      };
      systems.onForgotten = (t) => keys.leave(t);
      registerSystemJob('systems.upkeep', 'daily@04:50', async () => {
        systems.upkeep();
        packages.sweep(h.store.readTx(packagesNamed));
        await keys.drop(
          (fn) => h.store.readTx(fn),
          (fn) => h.store.tx(fn),
        );
      });

      const start = (
        t: Tx,
        id: SystemId,
        step: string,
        key: string,
        form?: FormInput,
        labels?: Labels,
      ): string => {
        const s = findSystem(t, id);
        const at = { bot: id.bot, slug: automationSlug(id.slug, step) };
        const a = findAutomation(t, at);
        const v = s === null ? null : findVersion(t, s, s.digest);
        if (s === null || v?.draft.system.steps.some((x) => x.name === step) !== true)
          throw new XinuError('not_found', 'this system has no such step', { field: 'step' });
        if (s.state !== 'on' || a === null)
          throw new XinuError('conflict', `this system does not run now: it is ${s.state}`, {
            reason: 'not_now',
          });
        const why = whyNotNow(h.port('triggerHost').p, t, a);
        if (why !== null) throw new XinuError('conflict', why, { reason: 'not_now' });
        const typed = form === undefined ? {} : { event: formEvent(form), alone: true as const };
        return h.port('fire')(t, at, { key, labels: labels ?? v.labels, ...typed });
      };
      /** By the hand of the owner: a key that they did not want to give before is asked for once more. */
      const tapped: typeof start = (t, id, ...more) => {
        keys.askAnew(t, id);
        return start(t, id, ...more);
      };
      /** What code starts. A step that the owner has stopped stays where it is, and says so on its page. */
      const goOn = (t: Tx, s: Stored, step: string, key: string, labels: Labels = s.labels): void => {
        try {
          t.savepoint(() => start(t, s, step, key, undefined, labels));
        } catch (e) {
          if (!(e instanceof XinuError)) throw e;
          h.log.info('systems.not_started', { system: `${s.bot}/${s.slug}`, step, reason: e.code });
        }
      };
      registerFeeds(feedsOf({ clock: h.clock, start: goOn }));
      h.provide('systemKeys', {
        give(cardId, value) {
          const of = h.store.readTx((r) => keys.behind(r, cardId));
          return of === null ? Promise.reject(tooLate()) : keys.give(of.name, value);
        },
        given(t, card) {
          const s = findSystem(t, keys.given(t, card));
          const v = s === null ? null : findVersion(t, s, s.digest);
          if (s === null || v === null) return;
          // What had stood still for want of it is done now, and nobody waits for its next time.
          for (const { name } of v.draft.system.steps) {
            const where = 'bot = ? AND slug = ? AND step = ?';
            const [last] = runsWhere(t, where, [s.bot, s.slug, name], 1);
            if (['no_key', 'bad_key'].includes(last?.reason ?? '')) goOn(t, s, name, `n:${card.id}`);
          }
          systems.announce(t, s);
        },
      });
      const shown = new ShownPages({ p, start: tapped });
      const views = new PageViews({
        ...{ shown, kept: () => h.optional('keptViews'), cards: () => h.optional('viewCards') },
      });
      registerReadyView(SYSTEM_VIEW, shown.ready);
      registerViewSource(SYSTEM_VIEW, shown.source);
      // `fire` looks for work itself, after the commit.
      mountSystems({ systems, start: tapped, shown, views });
      systems.onVersion = (t, s, { draft }, was) => {
        const { pages = [] } = draft.system;
        views.keepNew(t, s, pages);
        // A first version has its page from the moment it was tried, unless it had to be signed before it could run. A later
        // one draws it with what is kept now.
        const isDrawn = was === null && draft.files[PACKAGES] === undefined;
        if (isDrawn || s.state !== 'on') return;
        for (const step of new Set(pages.map((x) => x.step)))
          h.port('fire')(
            t,
            { bot: s.bot, slug: automationSlug(s.slug, step) },
            { key: `${REDRAW}${s.digest.slice(0, 16)}:${h.clock.now()}`, labels: s.labels },
          );
      };
      systems.onRestored = (t, id, at) => views.bringBack(t, id, at);

      const removed: ((t: Tx, id: SystemId) => void)[] = [];
      systems.onRemoved = (t, id) => {
        views.hide(t, id);
        removed.forEach((fn) => fn(t, id));
      };
      const newId = idMaker(h.clock);
      h.provide('systems', {
        paperDays: (r, id, digest) =>
          paperDays(ledgerFor(r, id, findVersion(r, id, digest)?.draft.system.book), digest),
        health(r, id) {
          const s = findSystem(r, id);
          return s === null ? null : healthOf(p, r, s).health;
        },
        onRemoved: (fn) => void removed.push(fn),
        readStep: stepReader({
          ...{ p, newId: () => newId('occ'), runner: () => runner },
          fetchPage: () => h.optional('fetchPage'),
          changed: (at) => h.store.tx((t) => systems.changedOnDisk(t, at)),
        }),
        code: {
          run: (x, signal) => runner.code({ id: `code_${randomUUID()}`, ...x }, signal),
          tests: ({ files, tests }, signal) =>
            runner.tests({ id: `code_${randomUUID()}-tests`, draft: { files }, files: tests }, signal),
        },
      });
      registerBriefSection('Systems', (space) =>
        Promise.resolve({ accounts: [], items: h.store.readTx((r) => inMorningCard(p, r, space)) }),
      );
      const tool = wireSystemTool(h, { systems, runner, start, views, gather: theirs });
      onNoticeAction(KEEP, tool.onKeep);
      onNoticeAction(MADE, tool.onUndo);
      onNoticeAction(CLEANED, tool.onGoOn);
      systems.onOffered = (t, s, card) => rememberOffer(t, h.clock, s, card);
      h.extend('purger', (x) =>
        x.onDone((t) => {
          oweHistory(t, h.clock.now());
          settle();
        }),
      );
      h.extend('devices', (d) =>
        d.onDisowned((t, gone) => {
          const held = systems.takeBack(t, gone);
          return held.length === 0
            ? []
            : [`These systems stand still, for it had a part in them: ${held.join(', ')}.`];
        }),
      );
    },
    async work(h, attempt) {
      await Promise.all([h.need('bots'), h.need('scheduler'), h.need('triggers')]);
      if (attempt.signal.aborted) return;
      isOpen = true;
      settleNow();
      const undo = h.store.onCommit((events) => {
        if (events.some((e) => MOVES_IT.has(e.type))) settle();
      });
      attempt.signal.addEventListener('abort', () => (undo(), void (isOpen = false)), { once: true });
    },
    stop() {
      isOpen = false;
      return cleaning;
    },
  };
}
