import type { AttentionLessAnswer, AttentionLessRequest, HeldBackAnswer, HeldBackQuery } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { ownerActed } from '../gateway/owner-act.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import { classOf } from './classes.ts';
import { setWord } from './less.ts';
import type { AttentionTalk } from './talk.ts';

/** What the owner reads and says about the things that nobody asked for. Both need no more than the device. */
export function mountAttention(clock: Clock, talk: AttentionTalk): void {
  mount<RouteInput<null, HeldBackQuery>, HeldBackAnswer>('GET /attention/held', {
    handle: (t, { query }, c) => ({ status: 200, response: { rows: talk.held(t, c.deviceId, query) } }),
  });

  mount<RouteInput<AttentionLessRequest>, AttentionLessAnswer>('POST /attention/less', {
    handle(t, { body }, c) {
      const { itemId, word } = body;
      const row = t
        .prepare(
          'SELECT thread_id FROM cards WHERE id = ?1 UNION ALL SELECT thread_id FROM runs WHERE id = ?1',
        )
        .get([itemId]);
      if (row === undefined || !new Visibility(t, c.deviceId).thread(String(row['thread_id'])))
        return hidden('item');
      const found = classOf(t, itemId);
      if (found === null)
        throw new XinuError('unsupported', 'you asked for this, or it has to be told', { field: 'itemId' });
      setWord(t, found, word, clock.now());
      ownerActed(t, c.deviceId, clock.now());
      return { status: 200, response: { word } };
    },
  });
}
