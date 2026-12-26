import type { JsonObject, SendTarget, Subject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { handleOf, recipientsOf, sendTargetOf } from '../../policy/case.ts';
import type { ProposedAction, StoredFacts } from '../../policy/types.ts';
import { sourceRef } from './handles.ts';

/** What the policy engine wants to know of a message before anybody is asked about it (rules 23 and 24). */
export type SendFacts = Pick<
  StoredFacts,
  'subject' | 'recipients' | 'repliedTo' | 'threadPeople' | 'destination' | 'ownRecords' | 'risks'
>;

/** What a connector reads of the thread that a message answers. */
export interface AnsweredThread {
  conversation: string;
  /** The addresses that wrote there, of messages whose sender the receiving server has proved. */
  repliedTo: string[];
  /** Everybody in From, To and Cc of the message that is answered, but for the owner. */
  people: string[];
}

/**
 * What a grant can name of this message, narrowest first: the conversation that it answers, with exactly those who get it,
 * and the one person whom it goes to. A new message to several people has none.
 */
export function sendSubjects(target: SendTarget): Subject[] {
  const { account } = target;
  const handles = recipientsOf(target, [])
    .map((r) => r.handle)
    .toSorted();
  const [only, ...more] = handles;
  const replyTo = target.channel === 'mail' ? target.replyTo : undefined;
  return [
    ...(replyTo === undefined
      ? []
      : [{ kind: 'conversation' as const, account, conversation: replyTo.threadId, recipients: handles }]),
    ...(only === undefined || more.length > 0 ? [] : [{ kind: 'contact' as const, account, handle: only }]),
  ];
}

/**
 * The facts of one message. Nothing in here comes from what a message says of itself: `Reply-To` and a name that somebody
 * added are recipients like any other, and nobody that the thread knows.
 */
export function sendFacts(
  target: SendTarget,
  thread: AnsweredThread | null,
  entityOf: (handle: string) => string | null,
): SendFacts & Required<Pick<SendFacts, 'recipients' | 'repliedTo' | 'destination' | 'ownRecords'>> {
  const recipients = recipientsOf(target, []);
  const handles = recipients.map((r) => r.handle).toSorted();
  const [only, ...more] = handles;
  const { account } = target;
  const alone = only !== undefined && more.length === 0;
  const subject: SendFacts['subject'] =
    thread !== null
      ? { kind: 'conversation', account, conversation: thread.conversation, recipients: handles }
      : alone
        ? { kind: 'contact', account, handle: only }
        : null;
  return {
    ...{ subject, recipients, risks: [] },
    repliedTo: thread?.repliedTo ?? [],
    ...(thread === null ? {} : { threadPeople: thread.people }),
    destination: thread === null ? null : sourceRef(account, thread.conversation),
    ownRecords: handles.flatMap((h) => {
      const id = entityOf(h);
      return id === null ? [] : [`contact:${id}`];
    }),
  };
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** Contracts, section 11: what goes out by a grant alone, over mail, Slack and texts together. */
export const PER_RECIPIENT_HOUR = 5;
export const PER_DAY = 30;

/** Whether one more message may go out without the owner, and when the next one may (rule 25). */
export function grantLimit(
  t: Reader,
  a: Pick<ProposedAction, 'target' | 'recipients' | 'actionId'>,
  now: number,
): { limit: string; retryAt: number } | null {
  const sent = t
    .prepare(
      `SELECT target, facts, ifnull(dispatched_at, created_at) AS at FROM actions
       WHERE tool = 'draft_message' AND operation = 'send' AND state IN ('dispatched', 'confirmed', 'unconfirmed')
         AND authorised_by GLOB 'grant:*' AND id <> ? AND ifnull(dispatched_at, created_at) > ? ORDER BY at`,
    )
    .all([a.actionId ?? '', now - DAY]);
  const over = (rows: readonly { at: number }[], most: number, time: number): number | null => {
    const oldest = rows[rows.length - most];
    return oldest === undefined ? null : oldest.at + time;
  };
  const all = sent.map((r) => ({
    at: Number(r['at']),
    to: reached(String(r['target']), String(r['facts'])),
  }));
  const day = over(all, PER_DAY, DAY);
  if (day !== null) return { limit: 'sends_a_day', retryAt: day };
  const lately = all.filter((x) => x.at > now - HOUR);
  for (const { handle } of recipientsOf(sendTargetOf(a.target), a.recipients ?? [])) {
    const hour = over(
      lately.filter((x) => x.to === null || x.to.has(handleOf(handle))),
      PER_RECIPIENT_HOUR,
      HOUR,
    );
    if (hour !== null) return { limit: 'sends_to_one_an_hour', retryAt: hour };
  }
  return null;
}
/** Null when a purge has taken the names: then it may have been anybody. */
function reached(target: string, facts: string): Set<string> | null {
  const to = JSON.parse(target) as JsonObject;
  if ('purged' in to) return null;
  const { recipients = [] } = JSON.parse(facts) as Partial<StoredFacts>;
  return new Set(recipientsOf(sendTargetOf(to), recipients).map((p) => p.handle));
}
