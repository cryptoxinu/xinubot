import type { BrowserAct, ControlClass, ControlFacts } from './classify.ts';
import {
  actsByPath,
  isApplying,
  isFilter,
  isMore,
  isPicked,
  isSort,
  isStepOn,
  isTake,
  isTakingThisCode,
  isWish,
} from './lookup-words.ts';
import { isSearch, plainWords } from './write-words.ts';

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
  /** Long texts in which something was written. */
  drafts: number;
  /** Fields for a card, and frames of a payment provider that a person sees. */
  payment: number;
  /** Words that bind the owner or cost something. */
  commits: string[];
  /** Words of a sum, which count where the owner is signed in. */
  sums: string[];
  /** A part of the page could not be read. */
  hasUnread: boolean;
}

interface Found {
  class: Extract<ControlClass, 'read' | 'lookup'>;
  reason: string;
}

/**
 * Whether an act only looks something up (R-540): it searches, sorts, filters, turns a page or takes one of what was
 * found. Code goes by the form and its fields and by the reviewed words, never by what the page says of itself. What
 * is not clear is null, and then the act stays what it was.
 */
export function lookupOf(a: BrowserAct, f: ControlFacts, given: readonly string[]): Found | null {
  const { page } = f;
  // Enter in a field presses the button of its form, and the name of the field says nothing of that.
  const words = isEnterInField(a, f) ? (f.form?.submits ?? []).flatMap(asName) : given;
  if (page === undefined) return null;
  const looks = (reason: string): Found => ({ class: 'lookup', reason });
  if (isChoiceOf(a, f)) return choiceOf(f, words);
  if (!asksNothing(f, page)) return null;
  if (words.length === 0) return null;
  if (each(words, isSearch)) return looks('it searches');
  if (isMore(words) || isSort(words) || isFilter(words) || isWish(words))
    return looks('it shows a list anew');
  if (isTakingThisCode(words) || (isApplying(words) && isOnlyACode(f))) return looks('it applies a code');
  // The next page may be the one that binds the owner, so here the whole page has to be silent of it.
  if (!isUnbound(f, page)) return null;
  if (f.inPicker === true && isPicked(words)) return looks('it ends a choice');
  if (isStepOn(words)) return looks('it goes one step on');
  return isTake(words) ? looks('it takes one of what was found') : null;
}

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
  const isListed = isWish(words) || isSort(words) || isFilter(words);
  if (f.isAccount !== true) return isListed ? { class: 'read', reason: 'it narrows a list' } : null;
  const looks = isListed || f.inPicker === true || f.form?.isSearch === true || sendsSearch(f);
  return looks ? { class: 'lookup', reason: 'it makes a choice in a search' } : null;
}
const sendsSearch = (f: ControlFacts): boolean => {
  const names = f.form?.submits ?? [];
  return f.form?.isReal === true && names.length > 0 && names.every((n) => isSearch(wordsIn(n)));
};
const wordsIn = (n: string): string[] => plainWords(n) ?? [];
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
  if (form?.isReal !== true) return page.contact === 0 && page.payment === 0;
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
  page.contact === 0 &&
  page.payment === 0 &&
  page.commits.length === 0 &&
  (f.isAccount !== true || page.sums.length === 0);

/** "Apply" beside a code. The same word sends an application. */
const isOnlyACode = (f: ControlFacts): boolean => {
  const asks = f.form?.asks;
  return asks !== undefined && asks.code > 0 && asks.plain === 0;
};
