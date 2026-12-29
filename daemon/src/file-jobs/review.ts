import { createHash } from 'node:crypto';
import type { Json, PageArea, RedactReviewCard } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { CardAnswer } from '../gateway/ports.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { MOST_PLACES } from './kinds/redact.ts';
import { isPlace } from './options.ts';
import { JobRows, said } from './rows.ts';
import type { Found, JobOptions, JobRow, Place, Review } from './types.ts';

/** Of the file, the list and how the new file is made: what the owner has said yes to holds for nothing else (rule 22). */
function digestOf(tag: string, places: readonly Place[], options: JobOptions): string {
  const list = places.map(({ page, area: a, by }) => [page, a.left, a.top, a.right, a.bottom, by]);
  const isSearchable = options.kind === 'pdf.redact' && options.searchable === true;
  return createHash('sha256')
    .update(JSON.stringify([tag, isSearchable, list]))
    .digest('hex');
}
const tagOf = (args: JobRow['args']): string => args.inputs[0]?.tag ?? '';

export const reviewOf = (
  args: JobRow['args'],
  { places, look }: Found,
  pictures: readonly string[],
): Review => ({
  ...{ digest: digestOf(tagOf(args), places, args.options), places, look },
  pages: pictures.map((picture, i) => ({ page: i + 1, picture })),
});
/** Whether the list is the one that the digest stands for. */
export const isWhole = ({ args }: Pick<JobRow, 'args'>, { digest, places }: Review): boolean =>
  digest === digestOf(tagOf(args), places, args.options);

export function reviewCard(row: Pick<JobRow, 'id' | 'args'>, review: Review): RedactReviewCard {
  const { digest, places, pages, look } = review;
  return {
    ...{ jobId: row.id, name: (row.args.inputs[0]?.name ?? '').slice(0, 300), digest, pages, places },
    ...(look.length === 0 ? {} : { look }),
  };
}
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** For an app that does not know the card. It can say no yes there, as nobody has seen the places. */
export const reviewWords = ({ name, places, pages }: RedactReviewCard): string =>
  `Blacking out ${name}: ${count(places.length, 'place', 'places')} on ${count(pages.length, 'page', 'pages')}. Open this in a newer version of the app to look at them.`;

const wrong = (): never => {
  throw new XinuError('invalid_argument', 'the answer does not fit the card');
};
const isArea = (v: Json | undefined): v is JsonArea =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  Object.keys(v).sort().join() === 'bottom,left,right,top' &&
  Object.values(v).every((n) => typeof n === 'number' && n >= 0 && n <= 1);
type JsonArea = PageArea & { [k: string]: Json };

/** "These are all", "One is missing" and "This one stays" (rule 22). Nothing is made here: the run that waits goes on with it, or the job alone. */
export const reviewAnswer =
  (clock: Clock): CardAnswer =>
  (t, card, answer) => {
    if (card.kind !== 'redact_review') return wrong();
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return wrong();
    const { action, digest, page, area, place, ...rest } = answer;
    if (Object.keys(rest).length > 0 || typeof digest !== 'string') return wrong();
    const row = JobRows.in(t, card.body.jobId);
    const review = row?.review;
    if (row === null || review === undefined || row.state !== 'review')
      throw new XinuError('conflict', 'this job is over. Ask for it again');
    // Two devices show the same card, and one of them may still have the list before.
    if (digest !== review.digest) throw new XinuError('conflict', 'the list has changed. Look at it again');
    const newList = (next: Omit<Review, 'digest'>): 'stays' => {
      const digest = digestOf(tagOf(row.args), next.places, row.args.options);
      JobRows.change(t, row, { review: { ...next, digest } });
      const body = reviewCard(row, { ...next, digest });
      t.updateCard(card.id, { body, fallback: reviewWords(body) });
      return 'stays';
    };
    if (action === 'wrong') {
      if (page !== undefined || area !== undefined || typeof place !== 'number') return wrong();
      const off = review.places[place] ?? wrong();
      const places = review.places.filter((p) => p !== off);
      return newList({ ...review, places, spared: [...(review.spared ?? []), off] });
    }
    if (place !== undefined) return wrong();
    if (action === 'all') {
      if (page !== undefined || area !== undefined) return wrong();
      if (review.places.length === 0)
        throw new XinuError('conflict', 'there is no place on the list yet. Mark what has to go');
      JobRows.change(t, row, { review: { ...review, isAgreed: true, answeredAt: clock.now() } });
      said(t, row.threadId, row.id, 'review');
      return { final: { ...card.body, answer: 'all' } };
    }
    if (action !== 'missing' || typeof page !== 'number' || !Number.isInteger(page) || !isArea(area))
      return wrong();
    if (page < 1 || page > review.pages.length) return wrong();
    if (!isPlace(area.left, area.top, area.right, area.bottom))
      throw new XinuError('invalid_argument', 'the marked place is too small');
    if (review.places.length >= MOST_PLACES)
      throw new XinuError('too_large', 'the list holds no more places');
    const { left, top, right, bottom } = area;
    const places: Place[] = [...review.places, { page, area: { left, top, right, bottom }, by: 'owner' }];
    return newList({ ...review, places, look: review.look.filter((n) => n !== page) });
  };

/** The card of a job that nobody waits for any more takes no answer. */
export function closeCard(t: Tx, card: string | undefined, state: 'expired' | 'superseded'): void {
  if (card === undefined) return;
  const row = t.prepare('SELECT state FROM cards WHERE id = ?').get([card]);
  if (row?.['state'] === 'open') t.updateCard(card, { state });
}
