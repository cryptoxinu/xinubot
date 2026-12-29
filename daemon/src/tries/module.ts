import type { AttemptsAnswer, BlockRequest, JsonObject, KnownRequest } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule, Host } from '../host.ts';
import { protectionPorts } from '../protection/open.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import { Attempts } from './attempts.ts';
import { BLOCK, UNBLOCK } from './notices.ts';

/** "Who tried" (R-704): what others tried, what the owner can do about it, and whom they have blocked. */
export function triesModule(): DaemonModule {
  return {
    name: 'tries',
    core: false,
    requires: ['audit'],
    // Whether nothing but a name speaks against somebody is said by what found it odd.
    wants: protectionPorts(),
    wire(h: Host) {
      const attempts = new Attempts(h);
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
      // The button of the notice, which says what it does next.
      onNoticeAction(
        'who_tried',
        (t, card, action, c) => {
          if (action !== 'other') {
            const tries = h.optional('protection')?.tries;
            if (tries === undefined) throw new XinuError('unsupported', 'this part is switched off');
            return tries.act(t, card, action, c);
          }
          if (card.kind !== 'notice' || card.state !== 'open') return 'stays';
          const { body } = card;
          const isBlocked = block(t, body.opens?.id ?? '', body.other?.label !== UNBLOCK, c.deviceId);
          t.updateCard(card.id, { body: { ...body, other: { label: isBlocked ? UNBLOCK : BLOCK } } });
          return 'stays';
        },
        { alsoSettled: true },
      );
      mount<RouteInput, AttemptsAnswer>('GET /lock/attempts', {
        handle(t, _, { deviceId }) {
          const all = attempts.list(t, deviceId);
          const tries = h.optional('protection')?.tries;
          const shown = tries === undefined ? all : orElse('known', all, () => tries.withKnown(t, all));
          return { status: 200, response: { attempts: shown } };
        },
      });
      mount<RouteInput<BlockRequest>, JsonObject>('POST /lock/attempts/{id}/block', {
        handle(t, { params, body: { blocked } }, { deviceId }) {
          block(t, params['id'] ?? '', blocked, deviceId);
          return { status: 200, response: {} };
        },
      });
      mount<RouteInput<KnownRequest>, JsonObject>('POST /lock/attempts/{id}/known', {
        handle(t, { params, body: { known } }, c) {
          const tries = h.optional('protection')?.tries;
          if (tries === undefined) throw new XinuError('unsupported', 'this part is switched off');
          tries.know(t, params['id'] ?? '', known, c);
          return { status: 200, response: {} };
        },
      });
    },
  };
}
