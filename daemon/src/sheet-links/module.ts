import { XinuError } from '../errors.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { FOLLOWS, Follower, HELD, STEPPED, type SheetLinks } from './follow.ts';
import { whenASheetChanges } from './starts.ts';

declare module '../host.ts' {
  interface PortMap {
    sheetLinks: SheetLinks;
  }
}

const noButton = (): XinuError => new XinuError('unsupported', 'this notice has no such button');

/** Trackers that stay in step with a sheet that the owner keeps themselves (L94). */
export function sheetLinksModule(): DaemonModule {
  const stopping = new AbortController();
  let work: Promise<void> = Promise.resolve();
  return {
    name: 'sheet-links',
    core: false,
    requires: ['trackers'],
    wire(h) {
      const follower = new Follower({
        ...{ clock: h.clock, store: () => h.store },
        async workbooks() {
          const books = h.optional('workbooks');
          return books === null || (await h.need('documents')) === 'off' ? null : books;
        },
        writer: () => h.port('trackers').sheet,
        log: (error, at) => h.log.error('sheet_links.step', error, at),
      });
      h.provide('sheetLinks', follower);
      h.extend('trackers', (x) => x.onUndone((t, change) => follower.undone(t, change)));
      h.extend('devices', (d) =>
        d.onDisowned((t, { devices, runs }) => follower.takeBack(t, [...devices, ...runs])),
      );
      h.extend('purger', (p) => p.onDone((t) => follower.tellEnded(t)));
      onNoticeAction(FOLLOWS, (t, card, action) => {
        if (action !== 'undo') throw noButton();
        follower.undoFollow(t, card.id);
        return 'final';
      });
      onNoticeAction(STEPPED, (t, card, action, c) => {
        if (action !== 'undo') throw noButton();
        h.port('trackers').undoChange(t, card.id, c.deviceId);
        return 'final';
      });
      onNoticeAction(HELD, (t, card, action, c) => {
        follower.answered(t, card.id, action, c.deviceId);
        return 'final';
      });
      whenASheetChanges(() => {
        work = follower.look(stopping.signal);
        return work;
      });
    },
    async stop() {
      stopping.abort();
      await work.catch(() => undefined);
    },
  };
}
