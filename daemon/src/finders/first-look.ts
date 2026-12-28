import type { DigestItem, NoticedKind } from '@xinu/proto';
import type { Account } from '../connections/types.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import type { Finds } from './book.ts';
import { IS_OPEN, findsWhere } from './rows.ts';
import type { Find } from './types.ts';
import { FIND } from './words.ts';

const NEAREST = 3;
const NAMES: Readonly<Record<NoticedKind, readonly [one: string, more: string]>> = {
  promise: ['thing you said you would do', 'things you said you would do'],
  waits_for_you: ['person waits for your answer', 'people wait for your answer'],
  no_answer: ['question of yours without an answer', 'questions of yours without an answer'],
  bill: ['bill', 'bills'],
  renewal: ['renewal', 'renewals'],
  delivery: ['parcel', 'parcels'],
  birthday: ['birthday', 'birthdays'],
  expiry: ['thing that runs out', 'things that run out'],
  conflict: ['two things at the same time', 'pairs of things at the same time'],
  meeting: ['meeting to prepare', 'meetings to prepare'],
  repeat: ['thing you do again and again', 'things you do again and again'],
};
export const countOf = (kind: NoticedKind, n: number): string => `${n} ${NAMES[kind][n === 1 ? 0 : 1]}`;
export const itemOf = (f: Find, section?: string): DigestItem => ({
  ...{ id: f.id, title: f.title, summary: f.why, source: { kind: FIND, ref: f.id } },
  ...(section === undefined ? {} : { section }),
  ...{ asksOwner: false, actions: [] },
});

/** What the first look at a mailbox has found, in one card, and nothing when that is nothing. */
export function putFirstCard(t: Tx, finds: Finds, o: { a: Account; read: number; now: number }): void {
  const all = findsWhere(t, `account_id = ? AND ${IS_OPEN} ORDER BY ifnull(clock, ends_at), id`, [o.a.id]);
  // Those that wait for an answer are looked at first, and the rest of them waits until its day.
  const ready = all.filter((f) => f.showsAt <= o.now && f.state === 'found');
  if (ready.length === 0) return;
  const threadId = finds.talkOf(t, o.a.space);
  if (threadId === null) return;
  const counts = new Map<NoticedKind, number>();
  for (const f of ready) counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1);
  const from = Math.min(o.now, ...ready.map((f) => f.fields.askedAt ?? o.now));
  t.putCard({
    ...{ kind: 'digest', threadId, createdBy: 'engine' },
    labels: ready.map((f) => f.labels).reduce(unionLabels, NONE),
    body: {
      title: 'What I found in your mail',
      range: { from, to: o.now, gaps: [] },
      leftOut: Math.max(0, ready.length - NEAREST),
      items: [
        {
          ...{ id: 'counts', title: [...counts].map(([kind, n]) => countOf(kind, n)).join(', ') },
          summary: `I looked through ${o.read} mails, once. All of it stands in Today. From now on I tell you only what is new.`,
          ...{ source: { kind: FIND, ref: 'counts' }, asksOwner: false, actions: [] },
        },
        ...ready.slice(0, NEAREST).map((f) => itemOf(f)),
      ],
    },
  });
  for (const f of ready) finds.toldTogether(t, f);
}
