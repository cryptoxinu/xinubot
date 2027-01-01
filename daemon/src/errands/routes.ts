import type { ErrandEntry, ErrandsAnswer, ErrandsQuery } from '@xinu/proto';
import { moneyText } from '../checkout/money.ts';
import { Visibility } from '../gateway/private.ts';
import type { CallContext } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Row, SqlValue } from '../store/index.ts';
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

// Use the action suffix as the stable cursor of a payment. A purchase is never a form to press again.
function paymentOf(row: Row): ErrandEntry {
  const state = row['state'];
  const notPaid = state === 'failed' && row['state_reason'] === 'owner';
  const sum = moneyText({ minor: Number(row['total']), currency: String(row['currency']) });
  const site = String(row['origin']);
  return {
    errandId: String(row['id']),
    space: String(row['space']),
    bot: String(row['bot']),
    threadId: String(row['thread_id']),
    site,
    address: typeof row['address'] === 'string' ? row['address'] : site + '/',
    at: Number(row['created_at']),
    pressed: true,
    files: [],
    ...(notPaid ? { resolved: 'not_arrived' as const } : {}),
    state: notPaid
      ? 'closed'
      : state === 'paid'
        ? 'accepted'
        : state === 'failed'
          ? 'refused_by_site'
          : 'unconfirmed',
    purpose: notPaid
      ? 'Not paid — ' + sum
      : state === 'paid'
        ? 'Paid ' + sum
        : state === 'failed'
          ? 'Payment refused for ' + sum
          : 'Payment of ' + sum + ' not confirmed',
    ...(typeof row['service_ref'] === 'string' ? { reference: row['service_ref'] } : {}),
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
      const filter = `${where.join(' AND ')} ORDER BY ${AT} DESC, id DESC LIMIT ?`;
      const args = [...values, limit + 1];
      const forms = errandsWhere(t, filter, args).map(entryOf);
      const payments = t
        .prepare(
          `SELECT * FROM (
        SELECT 'ern_' || substr(p.id,5) AS id, p.shop AS origin, r.space, r.thread_id, p.bot,
          p.created_at, p.created_at AS pressed_at, p.state, p.service_ref, p.total, p.currency, a.state_reason, a.facts ->> '$.address.url' AS address
        FROM purchases p JOIN runs r ON r.id = p.run_id LEFT JOIN actions a ON a.id=p.id WHERE p.state IN ('sent','paid','failed','unknown')
      ) WHERE ${filter}`,
        )
        .all(args)
        .map(paymentOf);
      const all = [...forms, ...payments].sort(
        (a, b) => b.at - a.at || (a.errandId < b.errandId ? 1 : a.errandId > b.errandId ? -1 : 0),
      );
      return {
        status: 200,
        response: { errands: all.slice(0, limit), more: all.length > limit },
      };
    },
  });
}
