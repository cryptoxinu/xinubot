import type { Operation, ReleaseEntry, TryStart, TryStatus } from '@xinu/proto';
import { registerSystemJob } from '../engine/registry.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { type RouteInput, mount } from '../routes.ts';
import { stateIn } from '../update/state.ts';
import { TryOut, type TryOutParts } from './out.ts';

const NAME = 'try';

/** A place to try things: a second daemon on a copy of the data, which can reach nobody (R-569). */
export function tryModule(o: Omit<TryOutParts, 'host'>): DaemonModule {
  let tryOut: TryOut;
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
          if (tryOut.status().state !== 'none') return;
          await tryOut.mayBegin(version === undefined ? undefined : offered(version));
        },
        handle(t, { body: { model, version } }) {
          if (stateIn(t)?.state === 'installing')
            throw new XinuError('conflict', 'an update is being put in place', { reason: 'update_running' });
          const { state, limitMicro, version: its } = tryOut.status();
          if (state !== 'none' && version !== undefined && version !== its)
            throw new XinuError('conflict', 'there is a try-out already. Delete it first', {
              reason: 'try_there',
            });
          const next = state === 'none' || state === 'stopped' ? 'making' : state;
          const tried = version === undefined ? {} : { version };
          return { status: 200, response: { state: next, limitMicro, model, ...tried } };
        },
        after: ({ model = false, version }) => tryOut.begin(model, version),
      });
      mount<RouteInput<Operation>, { deleted: true }>('DELETE /try', {
        handle: () => ({ status: 200, response: { deleted: true } }),
        after: () => tryOut.leave(),
      });
    },
    // Nobody waits for it: it takes a while, and the real bots come first.
    work(h) {
      tryOut.resume().catch((e: unknown) => h.log.error('try.resume', e));
      return Promise.resolve();
    },
    stop: () => tryOut.stop(),
  };
}
