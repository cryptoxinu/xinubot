import type { Reader } from '../engine/rows.ts';
import type { ProposedAction } from '../policy/types.ts';
import { sameHandle } from './addresses.ts';
import { isIn } from './claims.ts';
import { ownerWords, spokeAlone } from './relations.ts';
import type { Draft, DraftContext, Ordered, Recipient } from './types.ts';

/*
 * What the owner does with one draft holds for every later one that would say it again (rule 32): in the same conversation,
 * for the same request or to one of the same people, in whichever chat and run it is written. A permission sends none of them
 * until the owner has sent one of them. Which came first is told by the numbers of the events, and no clock has a say.
 * Nothing here reads what the owner wants: whether they ordered an act is asked in one place for everybody.
 */

/** The number of the last event. Whatever is written after this has a higher one. */
export const lastEvent = (r: Reader): number =>
  Number(r.prepare('SELECT ifnull(max(seq), 0) AS n FROM events').get()?.['n'] ?? 0);

/** The owner has had a hand in it on its card, so what it says is theirs: no bot is told of it, and only they send it. */
export const isOwners = ({ state, context }: Pick<Draft, 'state' | 'context'>): boolean =>
  context.touched === true || !context.untouched || state === 'discarded' || state === 'handed_off';

/** The owner has just had a hand in this draft. */
export const byOwnersHand = (r: Reader, c: DraftContext): DraftContext => ({
  ...c,
  touched: true,
  acted: lastEvent(r),
});

/** Why nothing but the owner's own Send may send a draft, whatever they have permitted. */
export type Theirs = 'not_ordered' | 'shown' | 'edited' | 'put_away' | 'after_own';

/** Whether the owner has ordered an act in words of their own: by this message, not at all, or nobody can tell. */
export type OrderAnswer = Ordered | { answer: 'not' } | { answer: 'nobody could say' };
export interface OwnerOrder {
  /** Never inside a transaction, as it can take a while. */
  of(act: ProposedAction): Promise<OrderAnswer>;
}
export const NOBODY = { answer: 'nobody could say' } as const;
/** Until there is one place that can say it, nobody can, and what the owner did with a draft holds. */
export const ownerOrder: OwnerOrder = { of: () => Promise.resolve(NOBODY) };

interface Act {
  n: number;
  draftId: string;
  threadId: string;
  people: Pick<Recipient, 'handle' | 'entity'>[];
}
/** Whether two of these are one person. */
const isSame = (a: Act['people'][number], b: Act['people'][number], byHandle = true): boolean =>
  (a.entity !== undefined && a.entity === b.entity) || (byHandle && sameHandle(a.handle, b.handle));

/**
 * The acts of the owner that bind this draft. For its conversation, its request and each of its readers the last one counts,
 * and a Send of theirs is a yes. Everything else they do with a draft is none: they put it away, change it, stop its run, or
 * leave it at a Send that did not happen. What they typed on the card of the question who writes answers that question alone
 * (R-547, point 6), so whatever became of it says nothing of a draft.
 */
export function actsOn(r: Reader, d: Draft): Act[] {
  // Even a new post has a conversation on its target. Names can change or recur in another workspace.
  const { recipients } = d.context;
  const slack = d.channel === 'slack';
  const conversation = slack ? (d.target as { conversation: string }).conversation : d.context.conversation;
  // When the history cannot put a Send strictly after a hold, the owner still has to decide.
  const acts = r
    .prepare(
      `SELECT id, thread_id, intent_id, account_id, state, channel,
         CASE WHEN channel = 'slack' THEN coalesce(target ->> '$.conversation', context ->> '$.conversation')
              ELSE context ->> '$.conversation' END AS conversation,
         coalesce(context ->> '$.heldThrough', context ->> '$.acted') AS n,
         context ->> '$.recipients' AS people
       FROM drafts WHERE context ->> '$.acted' IS NOT NULL AND context ->> '$.ownAnswer.card' IS NULL
       ORDER BY context ->> '$.acted' DESC, state IN ('sent', 'sending')`,
    )
    .all([])
    .map((row) => ({
      ...{ n: Number(row['n']), draftId: String(row['id']), threadId: String(row['thread_id']) },
      people: JSON.parse(String(row['people'] ?? '[]')) as Act['people'],
      slack: row['channel'] === 'slack',
      isYes: row['state'] === 'sent' || row['state'] === 'sending',
      isSameTalk:
        conversation !== undefined &&
        row['conversation'] === conversation &&
        row['account_id'] === d.accountId,
      isSameRequest: row['intent_id'] === d.intentId,
    }));
  const own = acts.find((a) => a.draftId === d.id);
  const last = [
    acts.find((a) => a.isSameTalk),
    acts.find((a) => a.isSameRequest),
    ...recipients.map((p) => acts.find((a) => a.people.some((q) => isSame(p, q, !slack && !a.slack)))),
  ];
  const binding = [own, ...last].filter((a) => a !== undefined).filter((a) => !a.isYes);
  return [...new Map(binding.map((a) => [a.draftId, a])).values()];
}

/** The number of a message of the owner. One that nobody finds came before everything. */
const saidAt = (r: Reader, message: string): number =>
  Number(
    r
      .prepare(
        `SELECT e.seq FROM messages m JOIN events e ON e.thread_id = m.thread_id AND e.type = 'message.created'
           AND json_extract(e.payload, '$.message.id') = m.id WHERE m.id = ?`,
      )
      .get([message])?.['seq'] ?? -1,
  );

/** Why this draft is the owner's to send, for all that they have done and said. Null: nothing of that keeps it. */
export function keptByOwner(r: Reader, d: Draft, runId: string, order: OrderAnswer): Theirs | null {
  // What they did with a draft after they had ordered this one still counts.
  const since = order.answer === 'ordered' ? saidAt(r, order.message) : -1;
  const act = actsOn(r, d).find((a) => a.n > since);
  if (act !== undefined) return act.draftId === d.id ? 'edited' : 'put_away';
  if (order.answer !== NOBODY.answer) return order.answer === 'ordered' ? null : 'not_ordered';
  // It was written to be looked at. The bot may say that they want it sent only when they have spoken since, and when no
  // text of somebody else came with it that could have said so in their place (R-700).
  const { shownAtEvent, afterOwn } = d.context;
  if (shownAtEvent !== undefined && !spokeAlone(r, runId, shownAtEvent, 'talk')) return 'shown';
  // Without a word of the owner nobody has asked for a second one.
  return afterOwn === true && ownerWords(r, runId) === '' ? 'after_own' : null;
}

/**
 * Whether the figures that are open are the owner's own: they have ordered this send, and each stands in what they wrote in
 * this talk or is one that they point to. That they ordered an answer says nothing of a figure that only somebody else gave
 * (R-125). Nor does it fill in a fact that nobody knows.
 */
export function areFiguresOrdered(r: Reader, d: Draft, runId: string, order: OrderAnswer): boolean {
  const { missing, openFigures = [] } = d.context;
  if (order.answer !== 'ordered' || missing.length > 0 || openFigures.length === 0) return false;
  const words = [ownerWords(r, runId, -1, 'talk')];
  return openFigures.every((f) => order.figures?.includes(f) === true || isIn(words, f));
}

/** Whether a bot may put another text in the place of this one. One that the owner has had a hand in is theirs to give back. */
export function mayBeReplaced(r: Reader, d: Draft, runId: string): boolean {
  const { acted } = d.context;
  return !isOwners(d) || (acted !== undefined && spokeAlone(r, runId, acted, 'run'));
}
