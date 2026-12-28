import type {
  AttentionLessAnswer,
  AttentionLessRequest,
  HeldBackAnswer,
  HeldBackQuery,
  Today,
} from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { ownerActed } from '../gateway/owner-act.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Brief, Composed } from '../scheduler/brief.ts';
import type { Reminders } from '../scheduler/reminders.ts';
import { classOf, threadOfItem } from './classes.ts';
import { heldNotes } from './held.ts';
import { setWord } from './less.ts';
import type { AttentionTalk } from './talk.ts';
import { todayOf } from './today.ts';

interface AttentionParts {
  clock: Clock;
  talk: AttentionTalk;
  brief: () => Brief;
  reminders: () => Pick<Reminders, 'list'>;
  log: () => Pick<Logger, 'error'>;
}

/** What the owner reads and says about the things that nobody asked for. Both need no more than the device. */
export function mountAttention({ clock, talk, ...o }: AttentionParts): void {
  mount<RouteInput, Today>('GET /today', {
    prepare: () => o.brief().compose(),
    handle: (t, _, c, brief) => ({
      status: 200,
      response: todayOf(t, {
        ...{ now: clock.now(), seen: new Visibility(t, c.deviceId), reminders: o.reminders() },
        brief: brief as Composed,
        failed: (name, e) => o.log().error('attention.today', e, { part: name }),
      }),
    }),
  });

  mount<RouteInput<null, HeldBackQuery>, HeldBackAnswer>('GET /attention/held', {
    handle(t, { query }, c) {
      const notes = heldNotes(t, clock.now());
      const rows = talk.held(t, c.deviceId, query);
      return { status: 200, response: { rows, ...(notes.length === 0 ? {} : { notes }) } };
    },
  });

  mount<RouteInput<AttentionLessRequest>, AttentionLessAnswer>('POST /attention/less', {
    handle(t, { body }, c) {
      const { itemId, word } = body;
      const threadId = threadOfItem(t, itemId);
      if (threadId === undefined || (threadId !== null && !new Visibility(t, c.deviceId).thread(threadId)))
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
