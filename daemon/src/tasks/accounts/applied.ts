import type { Offer } from '../compare/offer.ts';
import type { PageLine } from '../lookup/page.ts';

/** Which line of a page shows that a code counted: words that stand on it. It is a place, and code looks there. */
export interface SignAt {
  role?: string;
  has: string;
}
/** A field holds what was typed into it, and says nothing of what the site made of that. */
const FIELDS: ReadonlySet<string> = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'option']);
/** What sites say of a code that did not count, in a list that is reviewed. It is held against a line that speaks of one. */
const OF_CODE = /(?<!\p{L})(?:codes?|promo\p{L}*|corporate|company|discount|member\p{L}*|rate)(?!\p{L})/iu;
const REFUSED =
  /(?<!\p{L})(?:invalid|expired|unknown|incorrect|rejected|not (?:valid|accepted|recogni[sz]ed|found|applied|applicable|eligible|available)|(?:could not|couldn['’]t|cannot|can['’]t) be (?:applied|used|found)|does not (?:exist|apply)|no longer valid)(?!\p{L})/iu;

const plain = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
export const linesSeen = (lines: readonly PageLine[]): string[] => lines.map((l) => plain(l.said));
const sameRate = (a: Offer, b: Offer): boolean => {
  const flat = (o: Offer): string => JSON.stringify(Object.entries(o.fields).toSorted());
  return a.kind === b.kind && flat(a) === flat(b);
};

/**
 * Whether the place took the owner's code (L89 rule 72). `yes` only by a line that the page shows since the search and did
 * not show before; `no` when nothing was typed, when the page says so, or when its rows cost what they did without one.
 * Else nobody knows, and the row says that.
 */
export function codeState(o: {
  isTyped: boolean;
  sign?: SignAt | undefined;
  lines: readonly PageLine[];
  /** What stood there before the search. */
  before: readonly string[];
  offers: readonly Offer[];
  /** What was read there without a code. */
  open: readonly Offer[];
}): NonNullable<Offer['code']> {
  const { sign, lines, offers, open } = o;
  if (!o.isTyped) return 'no';
  const was = new Set(o.before);
  const fresh = lines.filter((l) => !FIELDS.has(l.role) && l.said !== '' && !was.has(plain(l.said)));
  if (fresh.some((l) => OF_CODE.test(l.said) && REFUSED.test(l.said))) return 'no';
  if (offers.length > 0 && offers.every((x) => open.some((y) => sameRate(x, y)))) return 'no';
  const wanted = plain(sign?.has ?? '');
  const isShown =
    wanted.length > 2 &&
    fresh.some((l) => (sign?.role === undefined || l.role === sign.role) && plain(l.said).includes(wanted));
  return isShown ? 'yes' : 'unknown';
}
