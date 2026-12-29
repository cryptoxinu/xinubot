import type { DigestItem } from '@xinu/proto';
import { wordOf } from '../attention/said.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { countsOf, itemOf } from './first-look.ts';
import { readFind } from './rows.ts';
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
  t.putCard({
    ...{ kind: 'digest', threadId: o.threadId, createdBy: 'engine' },
    labels: o.all.map((f) => f.labels).reduce(unionLabels, NONE),
    body: {
      title: countsOf(all),
      range: { from: Math.min(o.now, ...o.all.map((f) => f.fields.askedAt ?? o.now)), to: o.now, gaps: [] },
      leftOut: o.all.length - some.length,
      items: some.map((f) => ({ ...itemOf(f), id: `${TOLD}${f.id}` })),
    },
  });
}
/** Whether one of them would have been heard by itself. */
export const areWorthHearing = (r: Reader, items: readonly DigestItem[], at: number): boolean =>
  items.some((i) => {
    const f = i.id.startsWith(TOLD) && i.source.kind === FIND ? readFind(r, i.source.ref) : null;
    return (
      f !== null &&
      f.worth >= NOTIFY &&
      whyQuiet(r, f, at) === null &&
      wordOf(r, { space: f.space, kind: 'find', class: f.class }) === null
    );
  });
