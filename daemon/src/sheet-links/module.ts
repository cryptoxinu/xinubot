import { XinuError } from '../errors.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { registerJob } from '../scheduler/registries.ts';
import type { WatchFolder } from '../scheduler/triggers/folder-ears.ts';
import { registerTriggerSource } from '../scheduler/triggers/port.ts';
import { FOLLOWS, Follower, HELD, REVIEW, STEPPED, type SheetLinks } from './follow.ts';
import { GONE } from './gone.ts';
import { OnlineSheets } from './online.ts';
import { registerReaders } from './readers.ts';
import { SheetSource } from './source.ts';
import { STAYS } from './stays.ts';
import { SheetWrites } from './writer.ts';
import { idMaker } from '../ids.ts';
import { FOLLOW, SOURCE, STANDS, Starts, followParts, linkIn } from './starts.ts';

declare module '../host.ts' {
  interface PortMap {
    sheetLinks: SheetLinks;
  }
}

const noButton = (): XinuError => new XinuError('unsupported', 'this notice has no such button');
/** What may have stopped the automation of a link, or let it go on, or have ended the link itself. */
const MOVES_IT: ReadonlySet<string> = new Set([
  ...['automation.changed', 'bot.changed'],
  ...['vault.saved', 'vault.changed', 'connection.changed'],
]);

/** Trackers that stay in step with a sheet that the owner keeps themselves (L94). */
export function sheetLinksModule(o: { watchFolder?: WatchFolder; everyMs?: number } = {}): DaemonModule {
  let settleNow = (): void => undefined;
  let hearNow: (changed: readonly { space: string; collection: string }[]) => void = () => undefined;
  let tellNow = (): void => undefined;
  let source: SheetSource | null = null;
  let isOpen = false;
  let isDue = false;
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
    name: 'sheet-links',
    core: false,
    requires: [],
    wants: ['trackers', 'ownJobs'],
    wire(h) {
      const own = new Starts({
        ...{ clock: h.clock, store: () => h.store, jobs: () => h.port('ownJobs') },
        log: (error) => h.log.error('sheet_links.starts', error),
      });
      const online = new OnlineSheets({
        ...{ clock: h.clock, store: () => h.store },
        async cloud() {
          const cloud = h.optional('cloudFiles');
          return cloud === null || (await h.need('cloud-files')) === 'off' ? null : cloud;
        },
        ...(o.everyMs === undefined ? {} : { everyMs: o.everyMs }),
      });
      const writes = new SheetWrites({
        ...{ clock: h.clock, store: () => h.store, newId: idMaker(h.clock) },
        ...{ blobs: () => h.port('blobs'), policy: () => h.port('policy'), files: () => h.port('fileParts') },
        async work() {
          const work = h.optional('documentWork');
          return work === null || (await h.need('documents')) === 'off' ? null : work;
        },
      });
      const follower = new Follower({
        ...{ clock: h.clock, store: () => h.store, starts: () => own, online, writes },
        async workbooks() {
          const books = h.optional('workbooks');
          return books === null || (await h.need('documents')) === 'off' ? null : books;
        },
        writer: () => h.port('trackers').sheet,
        policy: () => h.port('policyChanges'),
        log: (error) => h.log.error('sheet_links.step', error),
      });
      settleNow = () => {
        try {
          follower.tellNow();
        } catch (e) {
          h.log.error('sheet_links.ended', e);
        }
        // Whatever has ended has no automation any more.
        own.settle();
      };
      const tellSource = (): void => h.optional('sourceChanged')?.(`registered:${SOURCE}`);
      tellNow = tellSource;
      hearNow = (changed) => {
        // The file is as it was, so nothing else tells that there is something to be written into it.
        if (h.store.readTx((r) => changed.some((at) => follower.isBothWays(r, at)))) tellSource();
      };
      source = new SheetSource({
        ...{ clock: h.clock, store: () => h.store, tell: tellSource },
        news: (at, signal) => follower.news(at, signal),
        ...(o.watchFolder === undefined ? {} : { watch: o.watchFolder }),
      });
      registerTriggerSource(`registered:${SOURCE}`, source);
      registerJob(
        FOLLOW,
        async (_, params, signal) => {
          const at = linkIn(params);
          if (at !== null) await follower.look(at, signal);
          return { result: 'nothing' };
        },
        followParts,
      );
      registerReaders((t, key) => {
        follower.signed(t, key);
        tellSource();
      });
      h.provide('sheetLinks', follower);
      h.extend('trackers', (x) => x.onUndone((t, change, rows) => follower.undone(t, change, rows)));
      h.extend('devices', (d) =>
        d.onDisowned((t, { devices, runs }) => follower.takeBack(t, [...devices, ...runs])),
      );
      h.extend('purger', (p) =>
        p.onDone((t) => {
          follower.tellEnded(t);
          // The purge has the files of `home/` in its hands, so theirs go right after it.
          settle();
        }),
      );
      onNoticeAction(FOLLOWS, (t, card, action) => {
        if (action !== 'undo') throw noButton();
        follower.undoFollow(t, card.id);
        return 'final';
      });
      onNoticeAction(STEPPED, (t, card, action, c) => {
        if (action !== 'undo') throw noButton();
        h.port('trackers').undoCard(t, card, c.deviceId);
        return 'final';
      });
      for (const code of [HELD, REVIEW])
        onNoticeAction(code, (t, card, action, c) => {
          follower.answered(t, card.id, action, c.deviceId);
          // The file is the one that it has looked at already.
          tellSource();
          return 'final';
        });
      onNoticeAction(STAYS, (t, card, action) => {
        if (action !== 'other') throw noButton();
        follower.putThere(t, card.id);
        tellSource();
        return 'final';
      });
      onNoticeAction(GONE, (t, card, action, c) => {
        if (action !== 'other') throw noButton();
        follower.removeGone(t, card.id, c.deviceId);
        return 'final';
      });
      onNoticeAction(STANDS, (t, card, action) => {
        if (action !== 'go_on' && action !== 'unfollow') throw noButton();
        const link = own.answered(t, card.id);
        if (action === 'go_on') own.begin(t, link);
        else follower.stop(t, link);
        return 'final';
      });
    },
    async work(h, attempt) {
      // Before it no bot is there that could have one.
      await Promise.all([h.need('bots'), h.need('scheduler'), h.need('triggers')]);
      if (attempt.signal.aborted) return;
      isOpen = true;
      settleNow();
      const undo = h.store.onCommit((events) => {
        if (events.some((e) => MOVES_IT.has(e.type))) settle();
        const changed = events.flatMap(({ type, payload }) =>
          type === 'record.changed' ? [payload as { space: string; collection: string }] : [],
        );
        if (changed.length > 0) queueMicrotask(() => (isOpen ? hearNow(changed) : undefined));
      });
      attempt.signal.addEventListener('abort', () => (undo(), void (isOpen = false)), { once: true });
      // This part begins late in the first minute, and nobody has heard what was changed in a tracker until now.
      tellNow();
    },
    stop() {
      isOpen = false;
      source?.close();
      return Promise.resolve();
    },
  };
}
