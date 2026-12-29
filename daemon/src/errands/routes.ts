import type { ErrandEntry, ErrandsAnswer, ErrandsQuery } from '@xinu/proto';
import { Visibility } from '../gateway/private.ts';
import type { CallContext } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { SqlValue } from '../store/index.ts';
import { sentPage } from './sent.ts';
import { errandsWhere } from './store.ts';
import type { Errand } from './types.ts';

const PAGE = 50;
const AT = 'ifnull(pressed_at, created_at)';

function entryOf(e: Errand): ErrandEntry {
  const files = (e.record?.lines ?? []).flatMap(({ source: s }) =>
    s.kind === 'file' ? [{ name: s.name, sha256: s.sha256 }] : [],
  );
  return {
    ...{ errandId: e.id, space: e.space, bot: e.bot, threadId: e.threadId, site: e.origin },
    ...{ address: e.address, purpose: e.purpose, state: e.state, at: e.pressedAt ?? e.createdAt },
    ...{ pressed: e.pressedAt !== undefined, files },
    ...(e.cardId === undefined ? {} : { cardId: e.cardId }),
    ...(e.forId === undefined ? {} : { for: e.forId }),
    ...(e.resolved === undefined ? {} : { resolved: e.resolved }),
    ...(e.reference === undefined ? {} : { reference: e.reference }),
    ...(e.followUpDue === undefined ? {} : { followUpDue: e.followUpDue }),
  };
}

/** "What I sent": the forms of every space, the newest first (rule 23). */
export function mountErrands(now: () => number): void {
  mount<RouteInput<unknown, ErrandsQuery>, ErrandsAnswer>('GET /errands', {
    handle(t, { query: q }, c: CallContext) {
      if (q.sent === 'all') return { status: 200, response: sentPage(t, q, c.deviceId, now()) };
      const limit = q.limit ?? PAGE;
      const where = ["origin <> ''"];
      const values: SqlValue[] = [];
      if (q.space !== undefined) {
        where.push('space = ?');
        values.push(q.space);
      }
      if (q.before !== undefined) {
        // Two of one moment: the id says which of them was shown already.
        where.push(`(${AT} < ? OR (${AT} = ? AND id < ?))`);
        values.push(q.before, q.before, q.beforeId ?? '');
      }
      // Before the pages are counted, so that none of them is empty while more are to come.
      if (!new Visibility(t, c.deviceId).all) {
        where.push(
          'thread_id NOT IN (SELECT id FROM threads WHERE private_to IS NOT NULL AND private_to <> ?)',
        );
        values.push(c.deviceId);
      }
      const all = errandsWhere(t, `${where.join(' AND ')} ORDER BY ${AT} DESC, id DESC LIMIT ?`, [
        ...values,
        limit + 1,
      ]);
      return {
        status: 200,
        response: { errands: all.slice(0, limit).map(entryOf), more: all.length > limit },
      };
    },
  });
}
