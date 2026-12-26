import type { ErrandEntry, ErrandsAnswer, ErrandsQuery } from '@xinu/proto';
import { Visibility } from '../gateway/private.ts';
import type { CallContext } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { SqlValue } from '../store/index.ts';
import { errandsWhere } from './store.ts';
import type { Errand } from './types.ts';

const PAGE = 50;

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
export function mountErrands(): void {
  mount<RouteInput<unknown, ErrandsQuery>, ErrandsAnswer>('GET /errands', {
    handle(t, { query: q }, c: CallContext) {
      const limit = q.limit ?? PAGE;
      const where = ["origin <> ''"];
      const values: SqlValue[] = [];
      if (q.space !== undefined) {
        where.push('space = ?');
        values.push(q.space);
      }
      if (q.before !== undefined) {
        where.push('ifnull(pressed_at, created_at) < ?');
        values.push(q.before);
      }
      const seen = new Visibility(t, c.deviceId);
      const all = errandsWhere(
        t,
        `${where.join(' AND ')} ORDER BY ifnull(pressed_at, created_at) DESC, id DESC LIMIT ?`,
        [...values, limit + 1],
      );
      const errands = all.slice(0, limit).filter((e) => seen.thread(e.threadId));
      return { status: 200, response: { errands: errands.map(entryOf), more: all.length > limit } };
    },
  });
}
