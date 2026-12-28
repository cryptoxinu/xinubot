import type { Reader } from '../engine/rows.ts';
import { sameHandle } from './addresses.ts';
import { ownerWords, spokeAlone } from './relations.ts';
import type { Draft, DraftContext, Recipient } from './types.ts';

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

/** Whether the owner has ordered this send, in words of their own. */
export type Ordered = 'ordered' | 'not' | 'nobody could say';
export interface OwnerOrder {
  of(r: Reader, act: { draftId: string; runId: string }): Ordered;
}
/** Until there is one place that can say it, nobody can, and what stands below holds. */
export const ownerOrder: OwnerOrder = { of: () => 'nobody could say' };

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
 * leave it at a Send that did not happen.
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
       FROM drafts WHERE context ->> '$.acted' IS NOT NULL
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

/** Why this draft is the owner's to send, for all that they have done. Null: nothing of that keeps it. */
export function keptByOwner(r: Reader, d: Draft, runId: string): Theirs | null {
  const said = ownerOrder.of(r, { draftId: d.id, runId });
  if (said !== 'nobody could say') return said === 'ordered' ? null : 'not_ordered';
  const [act] = actsOn(r, d);
  if (act !== undefined) return act.draftId === d.id ? 'edited' : 'put_away';
  // It was written to be looked at. The bot may say that they want it sent only when they have spoken since, and when no
  // text of somebody else came with it that could have said so in their place (R-700).
  const { shown, afterOwn } = d.context;
  if (shown !== undefined && !spokeAlone(r, runId, shown, 'talk')) return 'shown';
  // Without a word of the owner nobody has asked for a second one.
  return afterOwn === true && ownerWords(r, runId) === '' ? 'after_own' : null;
}

/** Whether a bot may put another text in the place of this one. One that the owner has had a hand in is theirs to give back. */
export function mayBeReplaced(r: Reader, d: Draft, runId: string): boolean {
  const { acted } = d.context;
  return !isOwners(d) || (acted !== undefined && spokeAlone(r, runId, acted, 'run'));
}
