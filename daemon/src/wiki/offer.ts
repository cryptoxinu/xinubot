import type { TodayRow, WikiKind, WikiOffer } from '@xinu/proto';
import { SPACE_NAMES } from '../bots/names.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { switchOf } from './guard.ts';
import { FEED_KINDS, type FeedKind, OWN_KINDS, type Reader } from './types.ts';

const KEY = 'wiki_offer';
const DAY = 24 * 60 * 60_000;
/** So long after the first mail account of a space it is offered (rule 36). */
const AFTER_MS = 3 * DAY;

/** The kinds of which the owner has said no, for each space. */
type Declined = Record<string, WikiKind[] | undefined>;
const declinedIn = (r: Reader): Declined =>
  JSON.parse(
    String(r.prepare('SELECT value FROM meta WHERE key = ?').get([KEY])?.['value'] ?? '{}'),
  ) as Declined;

const NAMES: Readonly<Record<FeedKind, string>> = {
  ...{ mail: 'mail', slack: 'Slack', telegram: 'Telegram', text: 'texts', event: 'calendar' },
};
const nameOf = (space: string): string => SPACE_NAMES[space] ?? space;

/** `kinds`: those that something is there to be read of, with the time since when. */
export type There = (r: Reader, space: string) => ReadonlyMap<FeedKind, number>;

/** What may be offered now, one thing at a time. "No" ends it for good, and so does the signature. */
export function offerIn(r: Reader, space: string, there: There, now: number): WikiOffer | null {
  const on = switchOf(r, space);
  const declined = declinedIn(r)[space] ?? [];
  const known = there(r, space);
  if (on === null) {
    const since = known.get('mail');
    if (since === undefined || now < since + AFTER_MS || declined.includes('mail')) return null;
    return {
      ...{ kinds: ['mail', ...OWN_KINDS], adds: ['mail', ...OWN_KINDS] },
      title: `Keep pages on the people and companies in your ${nameOf(space)} mail?`,
      why: 'A model would read the last 30 days at night, and then what is new, for at most $0.10 a night.',
    };
  }
  const next = FEED_KINDS.find((k) => known.has(k) && !on.kinds.includes(k) && !declined.includes(k));
  if (next === undefined) return null;
  return {
    ...{ kinds: [...on.kinds, next], adds: [next] },
    title: `Also read your ${nameOf(space)} ${NAMES[next]} for the pages?`,
    why: 'At night, within the same $0.10.',
  };
}
export function decline(t: Tx, space: string, kinds: readonly WikiKind[], now: number): WikiKind[] {
  if (kinds.length === 0) throw new XinuError('invalid_argument', 'no kind is named', { field: 'kinds' });
  const all = declinedIn(t);
  const mine = [...new Set([...(all[space] ?? []), ...kinds])];
  t.prepare(
    `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run([KEY, JSON.stringify({ ...all, [space]: mine }), now]);
  return mine;
}

/** The offer as one row of Today, never as a notice. */
export function offerRows(r: Reader, space: string, there: There, now: number): TodayRow[] {
  const offer = offerIn(r, space, there, now);
  return offer === null
    ? []
    : [
        {
          ...{ id: `wiki.offer:${space}:${offer.adds.join('+')}`, kind: 'wiki_offer' },
          ...{ title: offer.title, why: offer.why, actions: ['open'], more: [] },
          on: { screen: 'wiki', itemId: space },
        },
      ];
}
