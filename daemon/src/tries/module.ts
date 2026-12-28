import type { AttemptsAnswer, BlockRequest, JsonObject } from '@xinu/proto';
import type { DaemonModule, Host } from '../host.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import { Attempts } from './attempts.ts';

/** "Who tried" (R-704): what others tried, what the owner can do about it, and whom they have blocked. */
export function triesModule(): DaemonModule {
  return {
    name: 'tries',
    core: false,
    requires: ['audit'],
    wire(h: Host) {
      const attempts = new Attempts(h.clock);
      /** Whoever notes a try has other work to do, which goes on without it. */
      const orElse = <T>(what: string, other: T, fn: () => T): T => {
        try {
          return fn();
        } catch (e) {
          h.log.error('tries.fault', e, { what });
          return other;
        }
      };
      const block = (t: Tx, id: string, wanted?: boolean, deviceId?: string): boolean => {
        const blocked = attempts.block(t, id, wanted);
        const by = deviceId === undefined ? {} : { deviceId };
        const body = { tries: blocked ? 'blocked' : 'unblocked', try: id, ...by };
        h.port('audit').append(t, { kind: 'policy', body });
        return blocked;
      };
      h.provide('ownerAttempts', {
        note: (t, tried) => orElse('note', '', () => t.savepoint(() => attempts.note(t, tried))),
        isBlocked: (r, way, address) => orElse('blocked', false, () => attempts.isBlocked(r, way, address)),
        block: (t, id, blocked) => block(t, id, blocked),
      });
      mount<RouteInput, AttemptsAnswer>('GET /lock/attempts', {
        handle: (t) => ({ status: 200, response: { attempts: attempts.list(t) } }),
      });
      mount<RouteInput<BlockRequest>, JsonObject>('POST /lock/attempts/{id}/block', {
        handle(t, { params, body: { blocked } }, { deviceId }) {
          block(t, params['id'] ?? '', blocked, deviceId);
          return { status: 200, response: {} };
        },
      });
    },
  };
}
