import type { ReleaseEntry, TryEnd, TryStart, TryStatus } from '@xinu/proto';
import { registerSystemJob } from '../engine/registry.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { type RouteInput, mount } from '../routes.ts';
import { stateIn } from '../update/state.ts';
import { TryOut, type TryOutParts } from './out.ts';
import { wantedIn, wants, wantsNone } from './wanted.ts';

const NAME = 'try';

/** A place to try things: a second daemon on a copy of the data, which can reach nobody (R-569). */
export function tryModule(o: Omit<TryOutParts, 'host'>): DaemonModule {
  let tryOut: TryOut;
  let unfollow: (() => void) | undefined;
  return {
    name: NAME,
    core: false,
    // Not the part for updates: where that is off, a purge still has to find the copy.
    requires: ['homeRepo', 'purger'],
    wire(h) {
      tryOut = new TryOut({ ...o, host: () => h });
      h.provide('tryOut', tryOut);
      // Whoever forgets something does not think of a copy, so a purge does not end while there is one (rule 49).
      h.extend('purger', (p) =>
        p.place({
          name: 'try/',
          find: () => Promise.resolve([]),
          remove: () => tryOut.end(),
        }),
      );
      const offered = (version: string): ReleaseEntry => {
        const updates = h.optional('updates');
        if (updates === null) throw new XinuError('unsupported', 'no new version can be fetched here now');
        return h.store.readTx((r) => updates.offered(r, version));
      };
      registerSystemJob('try-tidy', 'every@60m', () => tryOut.tidy());
      mount<RouteInput, TryStatus>('GET /try', {
        handle: () => ({ status: 200, response: tryOut.status() }),
      });
      mount<RouteInput<TryStart>, TryStatus>('POST /try', {
        async prepare({ body: { version } }) {
          if (!tryOut.isOpen) throw new XinuError('unsupported', 'this version makes no try-out yet');
          if (h.store.readTx(wantedIn) !== null) return;
          await tryOut.mayBegin(version === undefined ? undefined : offered(version));
        },
        handle(t, { body: { model, version } }) {
          if (stateIn(t)?.state === 'installing')
            throw new XinuError('conflict', 'an update is being put in place', { reason: 'update_running' });
          const there = wantedIn(t);
          if (there !== null && version !== undefined && version !== there.version)
            throw new XinuError('conflict', 'there is a try-out already. Delete it first', {
              reason: 'try_there',
            });
          const wanted =
            there ?? wants(t, { model, ...(version === undefined ? {} : { version }) }, h.clock.now());
          const now = tryOut.status();
          const state = now.state === 'on' && now.id === wanted.id ? 'on' : 'making';
          return { status: 200, response: { state, limitMicro: now.limitMicro, ...wanted } };
        },
        // By what stands in the store: this can be a late repeat, and the copy it asked for long gone.
        after: () => void tryOut.settle().catch(() => undefined),
      });
      mount<RouteInput<TryEnd>, { deleted: boolean }>('DELETE /try', {
        handle(t, { body: { id } }) {
          const there = wantedIn(t);
          const isIt = id === undefined || there === null || there.id === id;
          if (isIt) wantsNone(t, h.clock.now());
          return { status: 200, response: { deleted: isIt } };
        },
        after: () => tryOut.left(),
      });
    },
    // Nobody waits for it: it takes a while, and the real bots come first.
    work(h) {
      // A word that goes into the vault leaves the messages in one transaction, and tells no purge of it.
      unfollow ??= h.store.onCommit((events) => {
        if (events.some((e) => e.type === 'purge.applied')) tryOut.forgot();
        if (events.some((e) => e.type === 'system.paused')) tryOut.paused();
      });
      tryOut.resume().catch((e: unknown) => h.log.error('try.resume', e));
      return Promise.resolve();
    },
    stop() {
      unfollow?.();
      return tryOut.stop();
    },
  };
}
