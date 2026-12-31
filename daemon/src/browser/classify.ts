import { sha256Hex } from '@xinu/proto/signing';

import type { Place } from './dialog-words.ts';
import { type FormAsks, type PageFacts, isSearching, lookupOf } from './lookup.ts';
import type { AskKind } from './lookup-words.ts';
import {
  isBooking,
  isDoing,
  isDue,
  isJoin,
  isMoreOfNotice,
  isOrder,
  isPasswordChange,
  isRefusal,
  isSearch,
  isStepper,
  isTakingCode,
  isSignature,
  isWrite,
  lastingWords,
  moneyWords,
  namesNoOrder,
  plainWords,
} from './write-words.ts';

export type BrowserKey =
  | 'Enter'
  | 'Tab'
  | 'Escape'
  | 'Backspace'
  | 'Space'
  | 'ArrowUp'
  | 'ArrowDown'
  | 'ArrowLeft'
  | 'ArrowRight'
  | 'PageUp'
  | 'PageDown'
  | 'Home'
  | 'End';
export type BrowserAct =
  | { kind: 'click' | 'hover'; ref: string }
  | { kind: 'select'; ref: string; values: string[] }
  | { kind: 'type'; ref: string; text: string; replace?: boolean }
  | { kind: 'key'; key: BrowserKey; ref?: string }
  | { kind: 'scroll'; ref?: string; direction: 'up' | 'down'; pages?: number }
  | { kind: 'upload'; ref: string; files: string[] };

/** What stands about money in and around a form, in every document and frame of it. */
export interface PaymentFacts {
  /** Fields for a card or a bank account. */
  fields: number;
  /** Frames of a payment provider. */
  frames: number;
  amounts: number;
  /** Frames that could not be read. */
  unreadable: number;
  freeWords: string[];
  chargeWords: string[];
}

export interface FormOfControl {
  method: 'get' | 'post' | 'dialog';
  actionOrigin: string;
  /** False when there is no form around the control, only a part of the page with fields. */
  isReal?: boolean;
  isSearch: boolean;
  hasTypedText: boolean;
  /** Set by the check of `registerPlanned`, never by a page. */
  allTypedPlanned?: boolean;
  /** The names of the controls that send it. */
  submits: string[];
  passwordFields: number;
  payment: PaymentFacts;
  /** Where it is sent, without what stands behind the path. */
  actionPath?: string;
  asks?: FormAsks;
}

/** What code reads of a control. Everything in it is the page's word, so a doubt makes the class stricter. */
export interface ControlFacts {
  role: string;
  name: string;
  /** What a person sees on it. It may differ from the name, and then both count. */
  visibleText: string;
  tag: string;
  inputType?: string;
  hrefOrigin?: string;
  hrefScheme?: string;
  /** Set when the control sits in a frame of another origin. */
  frameOrigin?: string;
  /** The origin of the document that it stands in. */
  origin: string;
  form?: FormOfControl;
  /** Pressing it sends its form. */
  submits: boolean;
  opensMenu: boolean;
  isPaging: boolean;
  isTab: boolean;
  /** A day or month in a calendar. */
  isCalendar: boolean;
  opensFileChooser: boolean;
  /** Letters that are typed in it stand in it, by what it is and not by what it says of itself. */
  takesText: boolean;
  /** It stands in a notice about cookies, or in a banner or a dialog over a public page. */
  inNotice: boolean;
  /** The tab is one of a site where the owner is signed in. */
  isAccount?: boolean;
  /** It stands in a calendar, among the numbers of travellers, or in a dialog, a menu or a list that code cannot place. */
  standsIn?: Place;
  /** Words around it that say that a press there does more than choose. */
  dialogSays?: string[];
  /** It is an entry of a list that a field for a place or a word to look for has opened. */
  isOfSearchField?: boolean;
  /** It stands in a panel of filters that says nothing of saving, sharing or deleting. */
  isOfFilter?: boolean;
  /** Of a field: what it asks for. */
  asksFor?: AskKind;
  /** Without it nothing counts as looking something up. */
  page?: PageFacts;
}
/** `lookup` goes out to the site and only looks something up: the owner's yes for the task covers it (R-540). */
export type ControlClass =
  'read' | 'lookup' | 'write' | 'order' | 'sign' | 'password_change' | 'unclassified';
/** What the owner confirmed for a site, or what a task fixed for it. */
export interface SiteRule {
  alwaysAsk?: boolean;
  /** Names of controls that need no question, as they stand on the page. */
  allow?: string[];
}
export interface Classed {
  class: ControlClass;
  reason: string;
  /** Text or a choice for a field that asks for nothing of the owner: a place, a day, a word to look for. */
  fillsSearch?: true;
}

const is = (c: ControlClass, reason: string): Classed => ({ class: c, reason });
const CHOICE_ROLES = new Set(['checkbox', 'radio', 'option', 'menuitemradio', 'menuitemcheckbox', 'slider']);
/** What the arrows change where it stands. Many a site saves that at once. */
const ADJUSTED_ROLES = new Set([...CHOICE_ROLES, 'spinbutton', 'listbox', 'radiogroup']);
const ADJUSTING: ReadonlySet<BrowserKey> = new Set([
  ...(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] as const),
  ...(['PageUp', 'PageDown', 'Home', 'End'] as const),
]);
export const isAdjustingKey = (a: BrowserAct): boolean => a.kind === 'key' && ADJUSTING.has(a.key);
const LINK_TAGS = new Set(['a', 'area']);
/** An entry of a menu and a tab with an address lead there, as a link does. */
const LINK_ROLES = new Set(['link', 'menuitem', 'tab']);

/**
 * What an act on a control is, by code alone (rule 20). The first case that fits wins. `write` and `unclassified` are
 * effects outside, a new account among them; `order`, `sign` and `password_change` are the owner's alone.
 */
export function classify(a: BrowserAct, f: ControlFacts | null, site: SiteRule | null): Classed {
  const presses = isPress(a, f);
  const words = f === null ? null : wordsOf(f, a);
  if (words !== null && f !== null) {
    const link = isPlainLink(f);
    const mutates = presses || a.kind === 'type' || a.kind === 'select' || a.kind === 'upload';
    if (mutates && !link && isSignature(words)) return is('sign', 'it signs');
    if (presses) {
      const money = ofMoney(words, f, link);
      if (money !== null) return money;
      if (!link && changesPassword(words, f)) return is('password_change', 'it changes a password');
    }
  }
  if (a.kind === 'scroll' || (a.kind === 'key' && isMoveKey(a.key) && !adjusts(a, f)) || a.kind === 'hover')
    return is('read', 'it only moves');
  if (f === null) return is('unclassified', 'nothing is known of the control');
  if (words === null) return is('unclassified', 'its name mixes scripts');
  const doubt = contradiction(f);
  if (doubt !== null) return is('unclassified', doubt);
  // A letter given to anything else is a key pressed there, and a space presses a button.
  if ((a.kind === 'type' || (a.kind === 'key' && a.key === 'Backspace')) && !f.takesText)
    return is('unclassified', 'it is no field for text');
  const isField = a.kind === 'type' || a.kind === 'select';
  if (words.length === 0 && !isField && !f.isPaging && !f.isTab && !f.isCalendar && !f.opensMenu)
    return is('unclassified', 'it has no name');

  if (site?.alwaysAsk === true && !isField) return is('write', 'the owner wants to be asked on this site');
  if (site?.allow?.some((n) => same(n, f.name)) === true && same(f.name, f.visibleText))
    return is('read', 'the owner allowed this control');

  const strict = ofChange(a, f, words, isField || !presses);
  const isOpen = strict.class === 'write' || strict.reason === UNKNOWN;
  const looks =
    isOpen && a.kind !== 'upload' && !f.opensFileChooser ? lookupOf(a, f, words, isChoice(a, f)) : null;
  const found = looks === null ? strict : is(looks.class, looks.reason);
  // Whoever wants to be asked on this site is asked for the text too, as it was before.
  const fills =
    isField && site?.alwaysAsk !== true && f.page !== undefined && FILLED.has(f.asksFor ?? 'contact');
  return fills ? { ...found, fillsSearch: true } : found;
}
const FILLED: ReadonlySet<AskKind> = new Set<AskKind>(['plain', 'code']);
const UNKNOWN = 'it is none of the known kinds';

/** Without the lists of what only looks something up. */
function ofChange(a: BrowserAct, f: ControlFacts, words: readonly string[], isFilled: boolean): Classed {
  // Many a site saves a choice at once, and there it would be the owner's own setting.
  if (f.isAccount === true && isChoice(a, f) && !isSearching(f))
    return is('write', 'a choice on a signed-in site can be saved at once');
  if (isFilled) return a.kind === 'upload' ? is('write', 'it uploads') : is('read', 'it fills a field');
  if (f.opensFileChooser) return is('write', 'it opens a choice of files');
  if (f.inNotice && saysNo(words)) return is('read', 'it says no to a notice, or shows what it offers');
  return ofPress(a, f, words);
}

function ofPress(a: BrowserAct, f: ControlFacts, words: readonly string[]): Classed {
  const link = isPlainLink(f);
  if (!link && isOfSearch(f, words)) return is('read', 'it changes a search');
  if (isWrite(words) || (isJoin(words) && !link))
    // The field that takes the text has a name too, and pressing it only puts the cursor there.
    return isPlainField(a, f)
      ? is('read', 'it goes to a field')
      : is('write', 'its name is on the list of writes');
  // The mark of a menu, of a fold or of a tab is the word of the site, and there it may be the owner's own thing.
  if (f.isAccount === true && namesIn(words).some((n) => isDoing(n, link)) && !isPlainField(a, f))
    return is('write', 'its name says that it does something on a signed-in site');
  if (link) {
    if (isOrder(words) || isBooking(words) || isPasswordChange(words))
      return namesNoOrder(words) ? is('read', 'a link') : is('unclassified', 'a link that names an order');
    return is('read', 'a link');
  }
  const form = f.form;
  const sends = form !== undefined && (f.submits || (a.kind === 'key' && a.key === 'Enter'));
  if (!sends && (f.opensMenu || f.isTab || f.isPaging || f.isCalendar))
    return is('read', 'it shows more of the page');
  if (isPlainField(a, f) || (a.kind === 'click' && f.role === 'combobox' && !f.submits))
    return is('read', 'it goes to a field');
  if (isChoice(a, f) && (form !== undefined || f.role === 'option'))
    return is('read', 'it makes a choice in a form');
  if (sends && form.method === 'get' && form.isSearch) return is('read', 'it sends a search');
  if (form !== undefined && isPlannedSearch(f, form)) return is('read', 'a planned search');
  if (sends) return is('write', 'it sends a form');
  if (form?.hasTypedText === true) return is('write', 'it is pressed in a form with typed text');
  return is('unclassified', UNKNOWN);
}

/** A tick, a radio button, or one entry of a list. */
const isChoice = (a: BrowserAct, f: ControlFacts): boolean =>
  a.kind === 'select' ||
  (CHOICE_ROLES.has(f.role) && (a.kind === 'click' || a.kind === 'type' || isSpace(a))) ||
  adjusts(a, f);
/** An arrow on a slider, a radio button or a list where the owner is signed in chooses as a click does. */
const adjusts = (a: BrowserAct, f: ControlFacts | null): boolean =>
  f?.isAccount === true && isAdjustingKey(a) && (ADJUSTED_ROLES.has(f.role) || f.tag === 'select');
const isSpace = (a: BrowserAct): boolean => a.kind === 'key' && a.key === 'Space';

/** Each thing it is called by refuses, closes or shows the choices. A cross alone says nothing. */
function saysNo(words: readonly string[]): boolean {
  const names = namesIn(words);
  const isX = (n: readonly string[]): boolean => n.length === 1 && n[0] === 'x';
  return names.some((n) => !isX(n)) && names.every((n) => isX(n) || isRefusal(n) || isMoreOfNotice(n));
}

/** "Add adult" and "Apply" beside a code: they change what is looked for and send nothing that stays (BW-10). */
function isOfSearch(f: ControlFacts, words: readonly string[]): boolean {
  const { form } = f;
  const looksUp =
    form?.isReal === true &&
    form.passwordFields === 0 &&
    form.payment.fields + form.payment.frames + form.payment.unreadable === 0 &&
    (form.isSearch || (form.submits.length > 0 && form.submits.every((s) => isSearch(plainWords(s) ?? []))));
  const names = namesIn(words);
  // A dialog that says "share" or "delete" is no search, and in an account its "Apply" may do that.
  if (f.submits || (f.isAccount === true && (f.dialogSays ?? []).length > 0)) return false;
  if (names.every(isStepper)) return looksUp || (f.isAccount !== true && form?.hasTypedText !== true);
  return looksUp && names.every(isTakingCode);
}

/** What a page says of money: an order, or a booking that nothing hangs on. Null when neither is named. */
function ofMoney(words: readonly string[], f: ControlFacts, link: boolean): Classed | null {
  const order = isOrder(words);
  const booking = isBooking(words);
  if (!order && !booking) return null;
  // A link leads to a page, and what is on that page is judged there. One that is an order in full stays one.
  if (link)
    return order && !namesNoOrder(words) && words.length <= 3 ? is('order', 'it orders or pays') : null;
  if (!order && isFree(f.form?.payment)) return is('write', 'it books, and nothing is charged for it');
  return is('order', order ? 'it orders or pays' : 'it books, and it may cost something');
}
export const isFree = (p: PaymentFacts | undefined): boolean =>
  p?.fields === 0 &&
  p.frames === 0 &&
  p.amounts === 0 &&
  p.unreadable === 0 &&
  p.chargeWords.length === 0 &&
  p.freeWords.length > 0;

/** All four conditions of a lookup that was planned before a page was read (R-378, point 2). */
function isPlannedSearch(f: ControlFacts, form: FormOfControl): boolean {
  const name = plainWords(f.name);
  const { fields, frames, unreadable } = form.payment;
  const names = f.submits ? [name] : form.submits.map(plainWords);
  return (
    form.hasTypedText &&
    form.allTypedPlanned === true &&
    form.actionOrigin === f.origin &&
    form.passwordFields === 0 &&
    fields === 0 &&
    frames === 0 &&
    unreadable === 0 &&
    names.length > 0 &&
    names.every((n) => n !== null && isSearch(n))
  );
}

function changesPassword(words: readonly string[], f: ControlFacts): boolean {
  const passwords = f.form?.passwordFields ?? 0;
  // Two fields for a password: one of them is a new one. A word of joining says that it is that of a new account.
  return isPasswordChange(words) || (f.submits && passwords > 1 && !isJoin(words));
}

/** The words of the control, and for the Enter key those of what it would press. Null when nobody can read them. */
function wordsOf(f: ControlFacts, a: BrowserAct): string[] | null {
  const enters = a.kind === 'key' && a.key === 'Enter';
  const names = [f.name, f.visibleText, ...(enters ? (f.form?.submits ?? []) : [])];
  const all = [...new Set(names)].map(plainWords);
  // A mark between them, so that the end of one and the beginning of the next make no phrase.
  return all.some((w) => w === null)
    ? null
    : all
        .flatMap((w, i) => (i === 0 ? (w ?? []) : ['|', ...(w ?? [])]))
        .filter((w, i, x) => w !== '|' || (i > 0 && i < x.length - 1));
}
/** What `wordsOf` put together, each name for itself. */
const namesIn = (words: readonly string[]): string[][] =>
  words
    .join(' ')
    .split(' | ')
    .map((n) => n.split(' '));
const same = (a: string, b: string): boolean => {
  const [x, y] = [plainWords(a), plainWords(b)];
  return x !== null && y !== null && x.length > 0 && x.join(' ') === y.join(' ');
};

function isPress(a: BrowserAct, f: ControlFacts | null): boolean {
  if (a.kind === 'click') return true;
  if (a.kind !== 'key') return false;
  if (a.key === 'Enter') return true;
  // A space in a text is a letter. Anywhere else it presses.
  return a.key === 'Space' && f?.takesText !== true;
}
const isMoveKey = (k: BrowserKey): boolean => k !== 'Enter' && k !== 'Space' && k !== 'Backspace';
const isPlainLink = (f: ControlFacts): boolean =>
  LINK_TAGS.has(f.tag) && LINK_ROLES.has(f.role) && f.hrefScheme === 'https' && !f.submits;
/** A click into a field, which only puts the cursor there. A button can say of itself that it is one. */
const isPlainField = (a: BrowserAct, f: ControlFacts): boolean =>
  a.kind === 'click' && !f.submits && (takesCursor(f) || (f.tag === 'select' && f.role === 'combobox'));
/** A slider takes a value, and a click on it sets one. */
const takesCursor = (f: ControlFacts): boolean =>
  f.takesText && f.inputType !== 'range' && !CHOICE_ROLES.has(f.role);

function contradiction(f: ControlFacts): string | null {
  if (f.role === 'link' && !isPlainLink(f) && !(f.isPaging || f.isTab || f.opensMenu))
    return f.hrefScheme === 'http' ? 'a link without encryption' : 'a link that leads nowhere';
  const hidesLink = LINK_TAGS.has(f.tag) && f.hrefScheme !== undefined && !isPlainLink(f);
  if (hidesLink && f.role !== 'link' && !f.isTab && !f.opensMenu)
    return 'a link that says it is something else';
  if (f.tag === 'button' && f.hrefScheme !== undefined) return 'a button with an address';
  if (f.role === '' || f.role === 'generic') return 'it says of itself that it is no control';
  return null;
}

/** Out of the text of every document of a form, for the exception of bookings. */
export function paymentFacts(o: {
  texts: readonly string[];
  fields: number;
  frames: number;
  unreadable: number;
}): PaymentFacts {
  const text = o.texts.join('\n');
  const { free, charges } = moneyWords(text);
  return {
    ...{ fields: o.fields, frames: o.frames, unreadable: o.unreadable },
    ...{ amounts: text.match(AMOUNT)?.length ?? 0, freeWords: free, chargeWords: charges },
  };
}
/** What speaks of money on the form of an errand. */
export const chargesOn = (texts: readonly string[]): string[] => {
  const text = texts.join('\n');
  return unique([...moneyWords(text).charges, ...lastingWords(text)]);
};
/** What a page says of money, by the lines in which it does. */
export interface MoneyLines {
  /** The first ones, as they stand there. */
  said: string[];
  count: number;
  /** Of all of them, so that another sum is another page. */
  digest: string;
  /** One of them names a sum and says that whoever sends the form owes it. */
  isDue: boolean;
}
export function moneyLines(texts: readonly string[]): MoneyLines {
  const lines = unique(texts.flatMap((t) => t.split('\n')).map((l) => l.replace(/\s+/g, ' ').trim()))
    .filter((l) => l !== '')
    .map((text) => ({ text, hasSum: text.match(AMOUNT) !== null, charges: chargesOn([text]) }))
    .filter((l) => l.hasSum || l.charges.length > 0);
  return {
    ...{ said: lines.slice(0, 10).map((l) => l.text.slice(0, 300)), count: lines.length },
    digest: sha256Hex(lines.map((l) => l.text).join('\n')),
    isDue: lines.some((l) => l.hasSum && isDue(plainWords(l.text) ?? [])),
  };
}
const unique = (all: readonly string[]): string[] => [...new Set(all)];
const AMOUNT =
  /(?:[$€£¥₹]|\b(?:usd|eur|gbp|chf|cad|aud|jpy)\b)\s*\d|\d(?:[\d.,\s]*\d)?\s*(?:[$€£¥₹%]|\b(?:usd|eur|gbp|chf|cad|aud|jpy|euros?|dollars?|dolares|pounds?|franken|francs?|pesos?)\b)/giu;
