import type { DigestItem, DigestCard } from '@xinu/proto';
import { wordOf } from '../attention/said.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { countsOf, itemOf } from './first-look.ts';
import { readFind, changeFind, findsWhere, IS_OPEN, OPEN } from './rows.ts';
import type { Find } from './types.ts';
import { FIND } from './words.ts';
import { NOTIFY, whyQuiet } from './worth.ts';

/** Of a card that tells several for the first time. The cards that only look back have these finds too, and make no sound. */
const TOLD = 'told:';
const MOST = 7;

/** What came at one moment. Its title counts and names nobody, as it can stand on a lock screen. */
export function putTogether(t: Tx, o: { threadId: string; all: readonly Find[]; now: number }): void {
  const all = o.all.toSorted((a, b) => b.worth - a.worth);
  const some = all.slice(0, MOST);
  const group = t.putCard({
    ...{ kind: 'digest', threadId: o.threadId, createdBy: 'engine' },
    labels: o.all.map((f) => f.labels).reduce(unionLabels, NONE),
    body: {
      title: countsOf(all),
      range: { from: Math.min(o.now, ...o.all.map((f) => f.fields.askedAt ?? o.now)), to: o.now, gaps: [] },
      leftOut: o.all.length - some.length,
      items: some.map((f) => ({ ...itemOf(f), id: `${TOLD}${f.id}` })),
    },
  });
  for (const f of all)
    changeFind(t, f.id, { fields: { ...f.fields, groups: [...(f.fields.groups ?? []), group] } });
}
/** Whether one of them would have been heard by itself. */
export const areWorthHearing = (r: Reader, items: readonly DigestItem[], at: number): boolean =>
  items.some((i) => {
    const f = i.id.startsWith(TOLD) && i.source.kind === FIND ? readFind(r, i.source.ref) : null;
    return (
      f !== null &&
      f.state === 'told' &&
      f.worth >= NOTIFY &&
      whyQuiet(r, f, at) === null &&
      wordOf(r, { space: f.space, kind: 'find', class: f.class }) === null
    );
  });

/** Keep the count and the visible lines in step, including finds below the fold. Never issue another notice. */
export function refreshGroups(t: Tx, f: Find, remove: boolean): void {
  const rows = t
    .prepare(
      `SELECT id,body FROM cards WHERE state='open' AND kind='digest' AND
 (id IN (SELECT value FROM json_each(?)) OR EXISTS(SELECT 1 FROM json_each(cards.body,'$.items') j
 WHERE j.value ->> '$.source.kind'=? AND j.value ->> '$.source.ref'=?))`,
    )
    .all([JSON.stringify(f.fields.groups ?? []), FIND, f.id]);
  for (const row of rows) {
    const id = String(row['id']);
    const body = JSON.parse(String(row['body'])) as DigestCard;
    const count = body.items.find((i) => i.source.kind === FIND && i.id === 'counts');
    const grouped = body.items.some((i) => i.id.startsWith(TOLD));
    let updated: DigestCard;
    if (count || grouped) {
      // A settled item really was noticed. Keep its place in the original count, unlike a withdrawn claim.
      const remaining = findsWhere(
        t,
        `(${IS_OPEN} OR state='closed') AND EXISTS(SELECT 1 FROM json_each(fields,'$.groups') WHERE value=?) ORDER BY worth DESC, ifnull(clock,ends_at),id`,
        [id],
      );
      // Cards made before membership was recorded still identify their visible lines.
      if (!f.fields.groups?.includes(id))
        for (const i of body.items) {
          const member = i.source.kind === FIND ? readFind(t, i.source.ref) : null;
          if (
            member &&
            (OPEN.includes(member.state) || member.state === 'closed') &&
            !remaining.some((x) => x.id === member.id)
          )
            remaining.push(member);
        }
      const title = countsOf(remaining);
      const items = remaining.slice(0, count ? 3 : MOST).map((x) => {
        const item = itemOf(x, x.state === 'closed' ? 'Settled' : undefined);
        return count ? item : { ...item, id: TOLD + x.id };
      });
      const leftOut = remaining.length - items.length;
      if (count && items.length)
        items.unshift({ ...count, title: (count.title.startsWith('At least ') ? 'At least ' : '') + title });
      updated = { ...body, title: count ? body.title : title, leftOut, items };
    } else {
      updated = {
        ...body,
        items: body.items.flatMap((i) =>
          i.source.kind !== FIND || i.source.ref !== f.id
            ? [i]
            : remove
              ? []
              : [{ ...i, title: f.title, summary: f.why }],
        ),
      };
    }
    t.updateCard(
      id,
      updated.items.length
        ? { body: updated }
        : { state: 'expired', body: { ...updated, title: 'Nothing pending' } },
    );
  }
}
