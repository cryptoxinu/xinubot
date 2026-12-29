import type {
  FindStateAnswer,
  FindStateRequest,
  FindsAnswer,
  FindsQuery,
  NoticingAnswer,
  NoticingRequest,
} from '@xinu/proto';
import { ownerActed } from '../gateway/owner-act.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import type { Finds } from './book.ts';
import { IS_OPEN, findsWhere, readFind } from './rows.ts';
import { noticedOf } from './shown.ts';
import { setNoticing } from './noticing.ts';
import type { Find } from './types.ts';

const MOST = 200;

/** Everything that was noticed, and what the owner says to one of them. Both need no more than the device. */
export function mountFinds({
  clock,
  finds,
  settle,
}: {
  clock: Clock;
  finds: Finds;
  settle: (t: Tx) => void;
}): void {
  const isSeen = (t: Tx, f: Find, deviceId: string): boolean => {
    const row =
      f.cardId === null ? undefined : t.prepare('SELECT thread_id FROM cards WHERE id = ?').get([f.cardId]);
    return row === undefined || new Visibility(t, deviceId).thread(String(row['thread_id']));
  };
  mount<RouteInput<null, FindsQuery>, FindsAnswer>('GET /finds', {
    handle(t, { query: { space, state = 'open' } }, c) {
      const where = [
        ...(state === 'open' ? [IS_OPEN] : []),
        ...(space === undefined ? [] : ['space = ?']),
        // Of one that was not right long ago nothing is kept but that it was.
        "title <> ''",
      ].join(' AND ');
      const all = findsWhere(
        t,
        `${where} ORDER BY created_at DESC, id DESC LIMIT ${MOST}`,
        space === undefined ? [] : [space],
      );
      const shown = all.filter((f) => isSeen(t, f, c.deviceId)).map((f) => noticedOf(f, finds.able(f.space)));
      return { status: 200, response: { finds: shown } };
    },
  });
  mount<RouteInput<FindStateRequest>, FindStateAnswer>('POST /finds/{id}/state', {
    handle(t, { params, body }, c) {
      const f = readFind(t, params['id'] ?? '');
      if (f === null || !isSeen(t, f, c.deviceId)) return hidden('find');
      const { find, threadId } = finds.act(t, f.id, body, { who: 'owner', deviceId: c.deviceId });
      ownerActed(t, c.deviceId, clock.now());
      settle(t);
      return {
        status: 200,
        response: {
          find: noticedOf(find, finds.able(find.space)),
          ...(threadId === undefined ? {} : { threadId }),
        },
      };
    },
  });
  mount<RouteInput<NoticingRequest>, NoticingAnswer>('POST /finds/noticing', {
    handle(t, { body: { on } }, c) {
      setNoticing(t, on, c.deviceId);
      if (on) finds.resume(t);
      else finds.stop(t);
      ownerActed(t, c.deviceId, clock.now());
      return { status: 200, response: { on } };
    },
  });
}
