import type { Operation, UpdateUndoAnswer } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { type RouteInput, mount } from '../routes.ts';
import { isUnderWay, stateIn } from '../update/state.ts';

/**
 * Brings to the bots what is new for them (R-567), once the build that brings it has been called good: in its trial a way
 * back would leave them with texts of a version that is gone. It works while paused as well, since a bot reads its new
 * words only when it works again.
 */
export function shippedModule(): DaemonModule {
  let unfollow: (() => void) | null = null;
  return {
    name: 'shipped',
    core: false,
    requires: ['botUpdates', 'updates'],
    wire(h) {
      const updates = () => h.port('botUpdates');
      mount<RouteInput<Operation>, UpdateUndoAnswer>('POST /bots/{slug}/shipped/{version}/undo', {
        handle: (t, { params }, c) => ({
          status: 200,
          response: updates().undo(t, params['slug'] ?? '', params['version'] ?? '', c.deviceId),
        }),
      });
    },
    async work(h, attempt) {
      const give = (): void => {
        if (attempt.live() && !h.store.readTx((r) => isUnderWay(stateIn(r)))) h.port('botUpdates').giveAll();
      };
      unfollow?.();
      unfollow = h.store.onCommit((events) => {
        if (!events.some((e) => e.type === 'update.state')) return;
        try {
          give();
        } catch (e) {
          h.log.error('shipped.give', e);
        }
      });
      // The update comes before this one and says by then what became of the build that ran before.
      if ((await h.need('bots')) !== 'ready')
        throw new XinuError('conflict', 'the bots are not there yet', { reason: 'starting' });
      give();
    },
    stop() {
      unfollow?.();
      unfollow = null;
      return Promise.resolve();
    },
  };
}
