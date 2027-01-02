import type { Json } from '@xinu/proto';
import { Quoted, XinuError } from '../errors.ts';
import { isSeenAlong } from './along.ts';
import { compare, isEmptyValue, type Now } from './canonical.ts';
import { sizeInWords } from './file-limit.ts';
import { untold } from './map.ts';
import { insisted } from './sources.ts';
import type { LineRow } from './store.ts';
import type { FileGiven } from './tab.ts';
import type { Button, ErrandRecord, Errand, Field, KeptField, KeptPage, PageMap, Plan } from './types.ts';

export const RANK = { none: 0, unknown: 1, payment: 2 } as const;
export interface FieldNow {
  field: string;
  now: Now;
}

const stop = (why: string): never => {
  throw new XinuError('approval_mismatch', why);
};
/** The same in words that name what stands on the page: they are the site's, whatever sentence they are in. */
const stopNaming = (why: string): never => {
  throw new Quoted(new XinuError('approval_mismatch', why));
};
const shownIn = (f: Field, l: LineRow): string => (f.kind === 'check' && l.value === '' ? 'false' : l.value);

/** The file that a field was given last in this page, by its digest, and what became of it. */
export type Given = (field: string) => FileGiven | undefined;
/** Each field of the page beside its line. One that has no line has to be empty (rule 10). */
export const stateOf = (map: PageMap, lines: readonly LineRow[], given: Given): FieldNow[] =>
  map.fields.map((f) => {
    const l = lines.find((x) => x.field === f.id);
    if (f.kind === 'file' && l?.source.kind === 'file') {
      // Two files can have one name.
      const last = given(f.id);
      const isIt = last?.digest === l.value && isAttached(map, f, l.source.name, last.is);
      return { field: f.id, now: isIt ? 'matches' : isEmptyValue(f.kind, f.value) ? 'empty' : 'differs' };
    }
    // Nobody can read it, so it counts when it was typed here and something stands there.
    if (l?.source.kind === 'new_password' && f.isNew === true) {
      const isEmpty = isEmptyValue(f.kind, f.value);
      return { field: f.id, now: isEmpty ? 'empty' : given(f.id) === undefined ? 'differs' : 'matches' };
    }
    if (l !== undefined) return { field: f.id, now: compare(f.kind, shownIn(f, l), baseName(f)) };
    return { field: f.id, now: isEmptyValue(f.kind, f.value) ? 'matches' : 'differs' };
  });
/** A browser puts a folder that is none before the name of a file. */
const baseName = (f: Field): string => (f.kind === 'file' ? (f.value.split(/[\\/]/).at(-1) ?? '') : f.value);

/**
 * It stands in its field and goes with the form, or the site has it already and the page says its name. The name alone
 * proves nothing: many a page shows it before anything was sent, and still does when the site has refused the file.
 */
const isAttached = (map: PageMap, f: Field, name: string, is: FileGiven['is']): boolean =>
  is === 'up'
    ? compare('file', name, baseName(f)) === 'matches' ||
      (isEmptyValue(f.kind, f.value) && map.text.includes(name))
    : is === 'stands' && compare('file', name, baseName(f)) === 'matches';

/** The page asks for nothing beyond what was signed: whom it sends to, and what it binds the owner to. */
export function requireSamePlace(e: Errand, record: ErrandRecord, map: PageMap): void {
  const other = map.receives.find((o) => !record.receives.includes(o));
  if (other !== undefined) stopNaming(`the page would send to ${other}, which is not on the sheet`);
  if (map.origin !== e.origin && !record.receives.includes(map.origin))
    stop('the page is of a site that is not on the sheet');
  if (RANK[map.obligation] > RANK[record.obligation])
    stop('the page speaks of money now, and it did not when the owner signed');
}

/** What is kept of one page: as it was read, and what has come up on it since. */
export const keptOn = (plan: Pick<Plan, 'pages' | 'more'>, page: number): KeptPage[] =>
  [...plan.pages, ...plan.more].filter((x) => x.page === page);

/** The one that is pressed there, by its last word. */
export const buttonOn = (kept: readonly KeptPage[]): Button | undefined =>
  kept.findLast((k) => k.button !== undefined)?.button;
/** The pages of which nobody has said which of their buttons is pressed, with those that it can be. */
export const undecided = (plan: Pick<Plan, 'pages' | 'more'>): { page: number; buttons: Button[] }[] =>
  [...new Set([...plan.pages, ...plan.more].map((k) => k.page))].flatMap((page) => {
    const kept = keptOn(plan, page);
    const buttons = kept.flatMap((k) => k.buttons);
    return buttonOn(kept) !== undefined || buttons.length === 0 ? [] : [{ page, buttons }];
  });

const quoted = (s: string): string => `"${s.slice(0, 200)}"`;
const choiceIn = (f: KeptField, value: string): string | undefined =>
  f.options?.find((o) => o.value === value)?.text;
/** The words by which the owner knew this field, and what stands in it, are those of the page that they signed for. */
function requireSameWords(f: Field, was: KeptField): void {
  const words = (x: KeptField): unknown[] => [
    ...[x.label, x.kind, x.isNew, x.consent, x.link, x.mark, choiceIn(x, f.value)],
  ];
  const then = words(was);
  // Its help is left out, for a page counts there how many letters are left.
  if (words(f).some((w, i) => w !== then[i]))
    stopNaming(`the field ${quoted(was.label)} says something else than when the owner signed`);
}

/**
 * The page can take less now than it did when the owner signed. A file over that does not go to it, unless the owner has
 * read this very limit and wants it there all the same.
 */
export function requireFits(
  map: PageMap,
  o: { plan: Pick<Plan, 'insists'>; field: string; sha256: string; bytes: number },
): void {
  const { maxBytes } = map.fields.find((x) => x.id === o.field) ?? {};
  if (maxBytes === undefined || o.bytes <= maxBytes) return;
  if (o.plan.insists?.includes(insisted(o.field, o.sha256, maxBytes)) === true) return;
  stop(`the page takes at most ${sizeInWords(maxBytes)} for this file now, so the owner sees that first`);
}

/**
 * The last look before something goes out, with nothing given to the page yet (rules 10, 17 and 20). The whole page as it
 * would go out is held against the sheet: whom it goes to, what the page sends along, what it says of money, every field
 * with its words and what stands in it, and the control. Whatever is on the page and not on the sheet stops it.
 */
export function requireAsSigned(
  e: Errand,
  o: {
    record: ErrandRecord;
    map: PageMap;
    lines: readonly LineRow[];
    given: Given;
    ref: string;
    is: 'step' | 'final';
    /** What the owner has allowed on the sheet of this very press: that it orders or signs, and the words about money. */
    ordered: { orders?: Json | undefined; money?: Json | undefined };
  },
): void {
  const { map, record } = o;
  requireSamePlace(e, record, map);
  if (map.wants === 'card') stop('the page now asks for a card, which only the owner can give');
  const hidden = untold(map);
  if (hidden !== null) stopNaming(hidden);
  const control = map.controls.find((c) => c.ref === o.ref);
  const { orders, money } = o.ordered;
  if (control?.class !== (orders === undefined ? o.is : 'order') || control.orders !== orders)
    stop('this control is not what it was when the owner signed');
  // Also when the page has come to say nothing of it.
  if (orders !== undefined && map.money.digest !== money)
    stop('the page says something else of money than on the card that the owner has allowed');

  const kept = keptOn(e.plan, map.page);
  // One button is signed for: its word, what it adds and where it sends the page. Any other is not pressed, whatever it does.
  if (buttonOn(kept)?.id !== control?.id) stop('this is not the button that stands on the sheet');
  if (map.to.some((x) => !kept.some((k) => k.to.includes(x))))
    stop('the form would go to another address than the one on the sheet');
  const values = o.lines.map((l) => l.value);
  const other = map.along.find((a) => !isSeenAlong(a, kept, values));
  if (other !== undefined)
    stopNaming(
      `the page would send something along that is not on the sheet as it is now: ${quoted(other.name)}`,
    );
  if (map.money.count > 0 && !kept.some((k) => k.money.digest === map.money.digest))
    stop('the page says something else of money than when the owner signed');

  const states = new Map(stateOf(map, o.lines, o.given).map((x) => [x.field, x.now]));
  for (const f of map.fields) {
    // Of a page with something new on it, the last word counts.
    const then = kept.flatMap((k) => k.fields).findLast((x) => x.id === f.id);
    if (then === undefined) return stopNaming(`the page has a new field, ${quoted(f.label)}`);
    requireSameWords(f, then);
    if (states.get(f.id) !== 'matches')
      stopNaming(`the field ${quoted(f.label)} does not hold what is on the sheet`);
    // A page that has taken a file at once empties its field, and says the name beside it.
    const isTaken = f.kind === 'file' && o.given(f.id)?.is === 'up';
    // One that lies in its field leaves by this very press, also when the site had it before.
    const l = o.lines.find((x) => x.field === f.id);
    if (l?.source.kind === 'file' && !(isTaken && isEmptyValue(f.kind, f.value)))
      requireFits(map, { plan: e.plan, field: f.id, sha256: l.value, bytes: l.source.bytes });
    if (f.required && isEmptyValue(f.kind, f.value) && !isTaken)
      stopNaming(`the page wants something in ${quoted(f.label)}`);
    if (f.invalid !== undefined && !isEmptyValue(f.kind, f.value))
      stopNaming(`the page does not take what stands in ${quoted(f.label)}: ${f.invalid}`);
  }
  const gone = o.lines.find((l) => l.page === map.page && !map.fields.some((f) => f.id === l.field));
  if (gone !== undefined && gone.value !== '')
    stopNaming(`the field ${quoted(gone.label)} is not on the page any more`);
  // Last, for whoever is given the page then finds all the rest of it as it was signed.
  if (map.puzzle !== 'none')
    throw new XinuError('approval_mismatch', 'the page has a check that only the owner can do', {
      puzzle: map.puzzle,
    });
}
/** Nothing but a check for a person, which stands there now, has kept the page from going out: it is the owner's. */
export const isPuzzleLeft = (e: unknown): boolean =>
  e instanceof XinuError && e.details?.['puzzle'] !== undefined;
