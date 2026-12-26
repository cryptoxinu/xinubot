import { dayInWords } from '../backup/whereabouts.ts';
import type { SqlDriver } from '../store/index.ts';

/**
 * What was sent since the copy was made, as the older data cannot know of it (R-542): counts and times alone, never to
 * whom or what. The build before reads it, so its form only ever grows.
 */
export interface Went {
  mails: number;
  messages: number;
  /** So many of them may have gone. */
  unsure: number;
  first: number;
  last: number;
}

/** The states that this build knows. With another one nobody can say what it means. */
const OF_ACTIONS = `'proposed', 'approved', 'dispatched', 'confirmed', 'unconfirmed', 'failed', 'refused', 'expired', 'superseded'`;
const OF_HANDOFFS = `'open', 'reported', 'seen', 'not_sent', 'unknown'`;

/** Null: the newer build keeps it in another way, and nobody can say. */
export function wentSince(r: Pick<SqlDriver, 'prepare'>, since: number): Went | null {
  try {
    const row = r
      .prepare(
        `SELECT count(*) AS n, ifnull(sum(mail), 0) AS mails, ifnull(sum(unsure), 0) AS unsure,
           ifnull(min(at), 0) AS first, ifnull(max(at), 0) AS last,
           (SELECT count(*) FROM actions WHERE state NOT IN (${OF_ACTIONS}))
             + (SELECT count(*) FROM handoffs WHERE state NOT IN (${OF_HANDOFFS})) AS strange
         FROM (
           SELECT ifnull(json_extract(target, '$.channel') = 'mail', 0) AS mail, state <> 'confirmed' AS unsure,
             dispatched_at AS at
           FROM actions
           WHERE target_key IS NOT NULL AND state IN ('dispatched', 'confirmed', 'unconfirmed') AND dispatched_at >= ?1
           UNION ALL
           SELECT 0, state IN ('open', 'unknown'), at FROM handoffs WHERE state <> 'not_sent' AND at >= ?1
         )`,
      )
      .get([since]);
    const of = (name: string): number => Number(row?.[name]);
    if (of('strange') > 0) return null;
    const mails = of('mails');
    return {
      ...{ mails, messages: of('n') - mails, unsure: of('unsure') },
      ...{ first: of('first'), last: of('last') },
    };
  } catch {
    return null;
  }
}

const isWent = ({ mails, messages, unsure, first, last }: Partial<Went>): boolean =>
  [mails, messages, unsure, first, last].every(Number.isSafeInteger);
const LOOK = 'is not shown here any more, so look in what was sent before you send something again.';

/** For the notice after a way back. Empty: nothing went. */
export function wentWords(went: Went | null | undefined, zone: string): string {
  // Another build may have written it down.
  if (went == null || !isWent(went)) return ` What your bots sent after the update did go out. It ${LOOK}`;
  const { mails, messages, unsure, first, last } = went;
  if (mails + messages === 0) return '';
  const what = [
    ...(mails === 0 ? [] : [mails === 1 ? '1 mail' : `${mails} mails`]),
    ...(messages === 0 ? [] : [messages === 1 ? '1 message' : `${messages} messages`]),
  ].join(' and ');
  const [from, to] = [dayInWords(first, zone), dayInWords(last, zone)];
  const when = from === to ? `on ${from}` : `between ${from} and ${to}`;
  const doubt = unsure === 0 ? '' : ` For ${unsure} of them it is not certain.`;
  return ` After the update ${what} went out, ${when}.${doubt} That ${LOOK}`;
}
