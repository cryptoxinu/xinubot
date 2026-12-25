import type { BrowserAct, ControlClass, ControlFacts } from './classify.ts';
import {
  actsByPath,
  isApplying,
  isConfirming,
  isKeepingCode,
  isListedWhole,
  isOfWhatIsAround,
  isPartOfSearch,
  isPicked,
  isSearchFor,
  isSearchName,
  isShow,
  isSortOrFilter,
  isSortOrFilterBy,
  isStepOn,
  isTake,
  isTakeOfFound,
  isTrip,
  spendsPoints,
} from './lookup-words.ts';
import { isCount, isDoing, isJoin, isStepper, isWrite, plainWords } from './write-words.ts';

/** What the fields of a form that a person sees ask for. */
export interface FormAsks {
  /** For somebody's name, address, telephone, birth or papers. */
  contact: number;
  mail: number;
  /** For text that is written to somebody. */
  long: number;
  file: number;
  code: number;
  /** All others: a place, a day, a number, a list. */
  plain: number;
}
/** What the whole page asks and says, in every document and part of it. */
export interface PageFacts {
  /** Fields for somebody's name, address, telephone, birth or papers. */
  contact: number;
  /** Fields for a mail address in which something stands. */
  mail: number;
  /** Long texts in which something was written. */
  drafts: number;
  /** Fields for a card, and frames of a payment provider that a person sees. */
  payment: number;
  /** Words that bind the owner or cost something. */
  commits: string[];
  /** Words of a sum, which count where the owner is signed in. */
  sums: string[];
  /** What it says of the owner's own things, such as that they will be deleted. */
  stakes: string[];
  /** A part of the page could not be read. */
  hasUnread: boolean;
}

interface Found {
  class: Extract<ControlClass, 'read' | 'lookup'>;
  reason: string;
}

/**
 * Whether an act only looks something up (R-540): it searches, sorts, filters, turns a page or takes one of what was
 * found. Only what is known as one counts. A name that holds a word of doing is none, unless the whole of it stands on a
 * reviewed list; "Done" and "Continue" mean what is around them; and where the owner is signed in a choice has to belong
 * to a search. Code goes by the form, its fields and the reviewed words, never by what the page says of itself. What is
 * not clear is null, and then the act stays what it was.
 */
export function lookupOf(a: BrowserAct, f: ControlFacts, given: readonly string[]): Found | null {
  const { page } = f;
  if (page === undefined) return null;
  // Enter in a field presses the button of its form, and the name of the field says nothing of that.
  const enters = isEnterInField(a, f);
  const words = enters ? (f.form?.submits ?? []).flatMap(asName) : given;
  if (isChoiceOf(a, f)) return choiceOf(f, words);
  if (!asksNothing(f, page) || words.length === 0) return null;
  const looks = (reason: string): Found => ({ class: 'lookup', reason });
  const isAccount = f.isAccount === true;
  const isFree = !isAccount || isSearching(f);

  if (isListedWhole(words) && (isFree || !spendsPoints(words))) return looks('its name is on a list');
  if (isOfWhatIsAround(words)) return isFree || isPlaced(f) ? looks('it changes a search') : null;
  if (isKeepingCode(words) || (isApplying(words) && isOnlyACode(f)))
    return isFree ? looks('it applies a code') : null;
  if (isPicked(words)) return endsChoice(f, page, words) ? looks('it ends a choice') : null;
  if (each(words, isStepper)) return isPlaced(f) || isSearching(f) ? looks('it counts travellers') : null;
  // Whatever stands behind it: "Delete details" and "View and accept" are no looking.
  if (isNamedWrite(words)) return null;
  if (isSearchFor(words) || (enters && isSearching(f))) return looks('it searches');
  if (isAccount ? isSortOrFilterBy(words) : isSortOrFilter(words)) return looks('it shows a list anew');
  if (!isAccount && isShow(words)) return looks('it shows what was found');
  // The next page may be the one that binds the owner, so from here on the page has to be silent of it.
  if (!isUnbound(f, page)) return null;
  if (isStepOn(words))
    return isFree && (f.standsIn !== undefined || page.stakes.length === 0)
      ? looks('it goes one step on')
      : null;
  return (isAccount ? isTakeOfFound(words) : isTake(words)) ? looks('it takes one of what was found') : null;
}

/** By the lists of what changes something, wherever the control stands. */
const isNamedWrite = (words: readonly string[]): boolean =>
  isWrite(words) || isJoin(words) || !each(words, (n) => !isDoing(n, false));

/** Each thing that it is called by. */
const each = (words: readonly string[], fits: (n: readonly string[]) => boolean): boolean =>
  words
    .join(' ')
    .split(' | ')
    .every((n) => fits(n.split(' ')));

const isChoiceOf = (a: BrowserAct, f: ControlFacts): boolean =>
  a.kind === 'select' ||
  ((a.kind === 'click' || (a.kind === 'key' && a.key === 'Space')) &&
    ['checkbox', 'radio', 'option', 'menuitemradio', 'menuitemcheckbox', 'slider'].includes(f.role));

/** A tick or an entry of a list. In a public tab nobody is there for whom it could be saved. */
function choiceOf(f: ControlFacts, words: readonly string[]): Found | null {
  if (f.submits || (f.page !== undefined && f.form !== undefined && !asksNothing(f, f.page))) return null;
  if (f.isAccount !== true) {
    const narrows = isListedWhole(words) || isTrip(words) || (isSortOrFilter(words) && !isNamedWrite(words));
    return narrows ? { class: 'read', reason: 'it narrows a list' } : null;
  }
  const isWish = isListedWhole(words) || (isSortOrFilterBy(words) && !isNamedWrite(words));
  const isOfSearch =
    (isSearching(f) || f.isOfSearchField === true || f.isOfFilter === true) &&
    (f.dialogSays ?? []).length === 0 &&
    !isNamedWrite(words);
  const isCounting = f.standsIn === 'travellers' && each(words, isCount);
  const looks = (isWish && !spendsPoints(words)) || isOfSearch || isCounting;
  return looks ? { class: 'lookup', reason: 'it makes a choice in a search' } : null;
}

/**
 * Whether a form does nothing but search: the page marks it so or it has a button for it, and every button of it is one
 * that a search has. One "Save" among them, or a dialog around it that says "share", and it is none.
 */
export function isSearching(f: ControlFacts): boolean {
  const { form } = f;
  if (form === undefined || form.passwordFields > 0 || (f.dialogSays ?? []).length > 0) return false;
  const { asks } = form;
  if (asks !== undefined && asks.contact + asks.mail + asks.long + asks.file > 0) return false;
  const names = form.submits.map((n) => plainWords(n) ?? ['?']);
  const isMarked = form.isSearch;
  const fits = (n: readonly string[]): boolean =>
    n.length === 0 ? isMarked : isPartOfSearch(n) || (isMarked && isStepOn(n));
  return (isMarked || (form.isReal === true && names.some(isSearchName))) && names.every(fits);
}

const isPlaced = (f: ControlFacts): boolean => f.standsIn === 'calendar' || f.standsIn === 'travellers';

/** "Done" and its like, by what the dialog around it is about. "Confirm" where code cannot place the dialog asks. */
function endsChoice(f: ControlFacts, page: PageFacts, words: readonly string[]): boolean {
  if (f.standsIn === undefined || !isUnbound(f, page)) return false;
  if (isPlaced(f)) return true;
  return !isConfirming(words) && (f.isAccount !== true || isSearching(f));
}
/** With a mark before every name but the first. One without words fits no list. */
const asName = (n: string, i: number): string[] => [...(i === 0 ? [] : ['|']), ...(plainWords(n) ?? ['?'])];
const isEnterInField = (a: BrowserAct, f: ControlFacts): boolean =>
  a.kind === 'key' &&
  a.key === 'Enter' &&
  ['textbox', 'searchbox', 'combobox', 'spinbutton'].includes(f.role);

/** What goes with the press: nothing that says who somebody is, and nothing written to anybody. */
function asksNothing(f: ControlFacts, page: PageFacts): boolean {
  if (page.hasUnread || page.drafts > 0) return false;
  const { form } = f;
  // Without a form nobody can say which fields go with it, so all of the page count.
  if (form?.isReal !== true) return page.contact === 0 && page.mail === 0 && page.payment === 0;
  const { asks } = form;
  return (
    asks !== undefined &&
    asks.contact + asks.mail + asks.long + asks.file === 0 &&
    form.passwordFields === 0 &&
    form.payment.fields === 0 &&
    form.actionOrigin === f.origin &&
    !actsByPath(form.actionPath ?? '')
  );
}
const isUnbound = (f: ControlFacts, page: PageFacts): boolean =>
  (f.dialogSays ?? []).length === 0 &&
  page.contact === 0 &&
  page.mail === 0 &&
  page.payment === 0 &&
  page.commits.length === 0 &&
  (f.isAccount !== true || page.sums.length === 0);

/** "Apply" beside a code. The same word sends an application. */
const isOnlyACode = (f: ControlFacts): boolean => {
  const asks = f.form?.asks;
  return asks !== undefined && asks.code > 0 && asks.plain === 0;
};
