import { join } from 'node:path';
import { registerSystemJob } from '../engine/module.ts';
import { XinuError } from '../errors.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { registerBriefSection } from '../scheduler/brief.ts';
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
import { KEEP, MADE, wireSystemTool } from '../tools/system/wire.ts';
import { paperDays } from './book.ts';
import { healthOf } from './health.ts';
import { cleanHistory, oweHistory } from './history.ts';
import { BY_HAND, REDRAW, SYSTEM_JOB, StepJob, formEvent } from './job.ts';
import { automationSlug } from './manifest.ts';
import { PageViews } from './page-views.ts';
import './port.ts';
import type { FormInput } from './result.ts';
import { mountSystems } from './routes.ts';
import { type SystemId, findSystem, findVersion, ledgerOf, systemsWhere } from './rows.ts';
import { StepRunner } from './runner.ts';
import { SYSTEM_VIEW, ShownPages } from './shown.ts';
import { Systems } from './systems.ts';

/** What may have taken something away that a system stands on, or let it go on. */
const MOVES_IT: ReadonlySet<string> = new Set([
  ...['automation.changed', 'bot.changed'],
  ...['vault.saved', 'vault.changed'],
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
    requires: ['ownJobs', 'homeRepo', 'triggerHost', 'fire', 'toolRegistry', 'blobs', 'redactor'],
    wire(h) {
      const p = {
        ...{ store: () => h.store, clock: h.clock, log: () => h.log, home: () => h.port('homeRepo') },
        ...{ root: join(o.dir.root, 'home'), jobs: () => h.port('ownJobs') },
        ...{ blobs: () => h.port('blobs'), redactor: () => h.port('redactor') },
      };
      const systems = new Systems(p);
      const runner = new StepRunner({
        async sandbox() {
          if (o.sandbox !== undefined) return o.sandbox;
          await h.need('core-shell');
          return h.optional('sandbox');
        },
        folder: join(o.dir.root, 'workspaces', '.systems'),
        developer: developerTools(),
      });
      const job = new StepJob({
        ...{ p, runner: () => runner, fetchPage: () => h.optional('fetchPage') },
        changed: (t, id) => systems.changedOnDisk(t, id),
        ran(t, id) {
          const s = findSystem(t, id);
          if (s !== null) systems.announce(t, s);
        },
      });
      settleNow = () => {
        systems.settle();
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
      registerSystemJob('systems.upkeep', 'daily@04:50', () => Promise.try(() => systems.upkeep()));

      const start = (t: Tx, id: SystemId, step: string, key: string, form?: FormInput): string => {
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
        return h.port('fire')(t, at, { key, labels: v.labels, ...typed });
      };
      const shown = new ShownPages({ p, start });
      const views = new PageViews({
        ...{ shown, kept: () => h.optional('keptViews'), cards: () => h.optional('viewCards') },
      });
      registerReadyView(SYSTEM_VIEW, shown.ready);
      registerViewSource(SYSTEM_VIEW, shown.source);
      // `fire` looks for work itself, after the commit.
      mountSystems({ systems, start, shown, views });
      systems.onVersion = (t, s, { draft }, was) => {
        const { pages = [] } = draft.system;
        views.keepNew(t, s, pages);
        // A first version has its page from the moment it was tried. A later one draws it with what is kept now.
        if (was === null || s.state !== 'on') return;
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
      h.provide('systems', {
        paperDays: (r, id, digest) => paperDays(ledgerOf(r, id), digest),
        health(r, id) {
          const s = findSystem(r, id);
          return s === null ? null : healthOf(p, r, s).health;
        },
        onRemoved: (fn) => void removed.push(fn),
      });
      // The morning card names a step of its own that failed already. Of the others it hears from here.
      registerBriefSection('Systems', (space) =>
        Promise.resolve({
          accounts: [],
          items: h.store.readTx((r) =>
            systemsWhere(r, "space = ? AND state IN ('on', 'held')", [space]).flatMap((s) => {
              const { health, words, steps } = healthOf(p, r, s);
              if (health === 'ok' || words === undefined) return [];
              const isTold = steps
                .filter((x) => x.isFailing || x.isLate || x.view.held !== undefined)
                .some((x) => x.view.delivery !== 'brief');
              if (health !== 'held' && !isTold) return [];
              const name = findVersion(r, s, s.digest)?.draft.system.name ?? s.slug;
              return [
                {
                  ...{ id: `system/${s.bot}/${s.slug}`, title: name, summary: words, asksOwner: false },
                  ...{ source: { kind: 'xinu' as const, ref: `system:${s.bot}/${s.slug}` }, actions: [] },
                },
              ];
            }),
          ),
        }),
      );
      const tool = wireSystemTool(h, { systems, runner, start, views });
      onNoticeAction(KEEP, tool.onKeep);
      onNoticeAction(MADE, tool.onUndo);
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
