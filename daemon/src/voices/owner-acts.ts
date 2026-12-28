import { type Reader, readRun } from '../engine/rows.ts';
import { sameHandle } from './addresses.ts';
import { type Called, type Wish, asksForAnother, isAsked, wishOf } from './asked.ts';
import { ownerWords, ownerWordsSince, peopleOf } from './relations.ts';
import type { Draft, DraftContext, Recipient } from './types.ts';

/*
 * What the owner does with one draft holds for every later one that would say it again (rule 32): in the same conversation,
 * for the same request or to one of the same people, in whichever chat and run it is written. A permission sends none of them
 * until words of the owner ask for it. Which came first is told by the numbers of the events, and no clock has a say.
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
export type Theirs = 'see_first' | 'edited' | 'put_away' | 'after_own';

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

const talkOf = (r: Reader, runId: string): string => readRun(r, readRun(r, runId).rootId).threadId;
function calledIn(r: Reader, { space, context }: Pick<Draft, 'space' | 'context'>): Called[] {
  const known = peopleOf(r, space);
  return context.recipients.map((p) => ({
    handle: p.handle,
    names: [p.name ?? '', known.find((k) => k.id === p.entity)?.name ?? ''].filter((n) => n !== ''),
  }));
}

/** Whether the owner has said to this run that they look at it before it goes, or that it does not go. */
export const wantsToSee = (r: Reader, runId: string, d: Pick<Draft, 'space' | 'context'>): boolean =>
  wishOf(ownerWords(r, runId), calledIn(r, d), true).isHeld;

/** Why this draft is the owner's to send, for all that they have done and said. Null: nothing of that keeps it. */
export function keptByOwner(r: Reader, d: Draft, runId: string): Theirs | null {
  const readers = calledIn(r, d);
  const now = wishOf(ownerWords(r, runId), readers, true);
  if (now.isHeld) return 'see_first';
  const talk = talkOf(r, runId);
  const since = (n: number, threadId: string): Wish =>
    wishOf(ownerWordsSince(r, runId, n, 'talk'), readers, threadId === talk);

  for (const act of actsOn(r, d)) {
    const about = d.context.recipients.filter((p) => act.people.some((q) => isSame(p, q)));
    const wish = since(act.n, act.threadId);
    if (
      !isAsked(
        wish,
        about.map((p) => p.handle),
      )
    )
      return act.draftId === d.id ? 'edited' : 'put_away';
  }
  const { shown, afterOwn } = d.context;
  if (shown !== undefined && !isAsked(since(shown, d.threadId), [])) return 'see_first';
  // Only this very run can have been asked for a second one: the message there may be the answer to what was asked before.
  return afterOwn === true && !isAsked(now, []) ? 'after_own' : null;
}

/** Whether a bot may put another text in the place of this one. One that the owner has had a hand in is theirs to give back. */
export function mayBeReplaced(r: Reader, d: Draft, runId: string): boolean {
  const { acted } = d.context;
  return !isOwners(d) || (acted !== undefined && asksForAnother(ownerWordsSince(r, runId, acted, 'run')));
}
