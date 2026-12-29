import type { DigestItem, NoticedKind } from '@xinu/proto';
import type { Account } from '../connections/types.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import type { Finds } from './book.ts';
import { IS_OPEN, findsWhere, isReady } from './rows.ts';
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
  change: ['change', 'changes'],
  repeat: ['routine', 'routines'],
  prepare: ['thing to prepare', 'things to prepare'],
  travel: ['journey', 'journeys'],
  meeting: ['meeting to prepare', 'meetings to prepare'],
};
export const countOf = (kind: NoticedKind, n: number): string => `${n} ${NAMES[kind][n === 1 ? 0 : 1]}`;
/** "2 bills, 1 birthday". */
export function countsOf(all: readonly Find[]): string {
  const counts = new Map<NoticedKind, number>();
  let answered = 0;
  let uncertain = 0;
  for (const f of all) {
    if (f.kind === 'no_answer' && f.state === 'closed') answered++;
    else if (f.kind === 'no_answer' && f.fields.perhaps) uncertain++;
    else counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1);
  }
  const lines = [...counts].map(([kind, n]) => countOf(kind, n));
  if (answered) lines.push(answered === 1 ? '1 answered question' : answered + ' answered questions');
  if (uncertain) lines.push(uncertain === 1 ? '1 possible reply' : uncertain + ' possible replies');
  return lines.join(', ');
}
export const itemOf = (f: Find, section?: string): DigestItem => ({
  id: f.id,
  title: f.state === 'closed' && f.kind === 'no_answer' ? 'Question answered' : f.title,
  summary: f.state === 'closed' ? (f.fields.closedBy ?? 'Settled') : f.why,
  source: { kind: FIND, ref: f.id },
  ...(section === undefined ? {} : { section }),
  ...{ asksOwner: false, actions: [] },
});

/** What the first look at a mailbox has found, in one card, and nothing when that is nothing. */
export function putFirstCard(
  t: Tx,
  finds: Finds,
  o: { a: Account; read: number; now: number; isPart: boolean },
): void {
  const all = findsWhere(t, `account_id = ? AND ${IS_OPEN} ORDER BY ifnull(clock, ends_at), id`, [o.a.id]);
  // Those that wait for an answer are looked at first, and the rest of them waits until its day.
  const due = all.filter((f) => f.showsAt <= o.now && f.state === 'found');
  const ready = due.filter(isReady);
  const isPart = o.isPart || ready.length < due.length;
  if (ready.length === 0) return;
  const threadId = finds.talkOf(t, o.a.space);
  if (threadId === null) return;
  const from = Math.min(o.now, ...ready.map((f) => f.fields.askedAt ?? o.now));
  const group = t.putCard({
    ...{ kind: 'digest', threadId, createdBy: 'engine' },
    labels: ready.map((f) => f.labels).reduce(unionLabels, NONE),
    body: {
      title: 'What I found in your mail',
      range: { from, to: o.now, gaps: [] },
      leftOut: Math.max(0, ready.length - NEAREST),
      items: [
        {
          ...{ id: 'counts', title: `${isPart ? 'At least ' : ''}${countsOf(ready)}` },
          summary: `I looked through ${o.read} mails, once${isPart ? ', and could not check all of them' : ''}. What I found stands in Today. From now on I tell you only what is new.`,
          ...{ source: { kind: FIND, ref: 'counts' }, asksOwner: false, actions: [] },
        },
        ...ready.slice(0, NEAREST).map((f) => itemOf(f)),
      ],
    },
  });
  for (const f of ready) finds.toldTogether(t, f, group);
}
