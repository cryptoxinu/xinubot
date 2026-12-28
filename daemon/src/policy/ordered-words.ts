import { isReserved, isUnsaid } from '../bots/delegation/conditions.ts';
import { holdsBack } from '../bots/delegation/order-words.ts';
import { sentencesOf } from '../bots/delegation/sent-on.ts';
import { type Mailbox, handleOf } from './case.ts';
import { type Quoted, type Span, isDispatch, isList, isWholeThing } from './ordered-content.ts';
import {
  BOTH,
  EVERYWHERE,
  LANGUAGES,
  type Language,
  PLACES,
  WHAT_FOLLOWS,
  WITH_THING,
  isHow,
} from './ordered-lists.ts';
import type { OrderRead } from './types.ts';

// The words of an order against the act (R-023, R-547). A model has quoted them, and it may be wrong or lie. So the
// message has to be covered whole: each word of it is the act, a thing within its bounds (`ordered-content.ts`), whoever
// gets it, the name of a detail, or one that is known to say nothing (`ordered-lists.ts`). Any word that is left is a
// question to the owner.

/** One argument of the act that has something in it. */
export interface Field {
  /** As the owner could call it, in small letters: "due date". */
  names: string[];
  values: string[];
  /** What it holds is the thing itself and no detail of it, so that nobody has to name it. */
  isMain: boolean;
}
/** What an act takes out, and to whom. */
export interface Outgoing {
  /** Each by the one name that is compared. */
  receivers: string[];
  mailboxes?: Mailbox[];
  values: string[];
  fields: Field[];
  /** What the arguments of the tool are called, also those that are not used. */
  known: string[];
  /** It is a message to somebody, so that "add" and "note" do not order it. */
  isSent: boolean;
  /** A tool specifically for creating a post. */
  createsPost?: boolean;
  /** What the name of the tool says beyond a plain entry. The owner has to have said it too. */
  says: string[];
}

/** A text as two are compared: letters, words and marks as they are, without the space and the full stop around them. */
export const folded = (text: string): string =>
  plain(text)
    .toLowerCase()
    .replaceAll(/\s+/g, ' ')
    .replaceAll(/^ | ?[.,;!]? ?$/g, '');
/** A character stays a character, so that places in it are places in the message. */
export const plain = (text: string): string => text.normalize('NFC').replaceAll(/[‘’‚]/g, "'");
/** A person, or a channel. */
export const isAddress = (v: string): boolean => /^\s*[#@]|\S@\S/.test(v);
const isSamePlace = (a: string, b: string): boolean =>
  isAddress(a) || isAddress(b) ? handleOf(folded(a)) === handleOf(folded(b)) : folded(a) === folded(b);

/**
 * Whether this message orders the act, by these quotations. `part`: the order names several things, and the act is this one
 * of them. `bot`: what the owner calls the bot.
 */
export function orders(
  message: string,
  read: OrderRead,
  out: Outgoing,
  bot: readonly string[],
): { part?: string } | null {
  const { act, receivers, content } = read;
  // An address among the content could be that of whoever should have got it.
  if (content.some(isAddress) || !fits(receivers, out.receivers, isSamePlace)) return null;
  if (!out.values.every((v) => content.some((x) => folded(x) === folded(v)))) return null;
  const word = plain(act).toLowerCase();
  const possible = LANGUAGES.filter((l) => l.adds.has(word) || l.sends.has(word) || l.infinitives.has(word));
  for (const l of possible) {
    const found = ordersIn(l, possible, message, read, out, bot);
    if (found !== null) return found;
  }
  return null;
}

/** The same in one language. A message that mixes two is a question. */
function ordersIn(
  l: Language,
  possible: readonly Language[],
  message: string,
  { act, receivers, content }: OrderRead,
  out: Outgoing,
  bot: readonly string[],
): { part?: string } | null {
  const text = plain(message);
  const taken: Span[] = [];
  const quotes = [
    ...[...new Set(receivers.map((q) => plain(q).trim()))].map((quote) => ({ quote, isContent: false })),
    ...[...new Set(content.map((q) => plain(q).trim()))].map((quote) => ({ quote, isContent: true })),
  ];
  const things: Quoted[] = [];
  const places: Place[] = [];
  // The longest first, so that a word of one is not taken for another.
  for (const { quote, isContent } of quotes.toSorted((a, b) => b.quote.length - a.quote.length)) {
    const at = placeOf(text, quote, taken);
    if (at === null) return null;
    // `"Buy paint"` is what the owner calls it. Marks around anything else make it the words of somebody else.
    const whole = withMarks(text, at);
    if (isContent) {
      const { led, ...span } = withLead(text, whole, l);
      const isPoint = span.from < whole.from && led === null;
      const isMarked = whole.from !== at.from;
      if (!isMarked && possible.some((language) => isDispatch(quote, language))) return null;
      if (!keepsWording(message, at, isMarked || out.isSent, out.values)) return null;
      things.push({ ...span, value: folded(quote), raw: quote, isMarked, isPoint, isLed: led === true });
    } else places.push({ ...withPlace(text, whole), quote });
    taken.push(isContent ? (things.at(-1) ?? whole) : (places.at(-1) ?? whole));
  }
  things.sort((a, b) => a.from - b.from);
  const verb = actIn(text, act, l, things, taken);
  if (verb === null) return null;
  const linked = linkedTo(text, places, verb, l, out.mailboxes);
  if (linked === null) return null;

  const isRow = isList(text, things, out.receivers, l, possible);
  const isPart = things.some((x) => !out.values.some((v) => folded(v) === x.value));
  if (isPart && !(isRow && out.values.length === 1 && out.fields.length === 1)) return null;
  const named = namesOf(text, things, out, isRow);
  if (named === null) return null;
  // "with high priority": what leads to the value of a detail is a part of it.
  const details = named.map((n) => {
    const its = things.find((x) => x.to === n.from || x.from === n.to) ?? n;
    const whole = { from: Math.min(n.from, its.from), to: Math.max(n.to, its.to) };
    return withLink(text, whole, l, out.isSent ? l.withDetail : undefined) ?? whole;
  });
  const all = [...things, ...linked, verb, ...details];
  if (out.isSent && !things.every((x) => coversDictation(text, x, all, isRow && x !== things.at(-1))))
    return null;
  // "Send" can be English or German. Neither reading may turn the other's "tomorrow" into content.
  if (!isRow) {
    for (const x of things) {
      const beforeField = out.isSent && details.some((d) => d.from >= x.to);
      if (!possible.every((language) => isWholeThing(text, x, out.receivers, language, beforeField)))
        return null;
    }
  }
  const isKnown = isKnownIn(text, things, out, l, isRow);
  if (!saysNoMore(text, all, l, { bot, isKnown, says: [l.today] })) return null;
  if (!isAllowedBy(without(text, [...things, ...linked]), verb, out)) return null;
  // Only the Portuguese preposition bound to a destination means "in the", not a refusal.
  const checked = l.to.has('no')
    ? linked.reduce((s, { from }) => s.slice(0, from) + s.slice(from).replace(/^no(?=\s)/iu, 'em'), text)
    : text;
  if (isKept(checked, things, out.receivers)) return null;
  return isPart ? { part: folded(out.values[0] ?? '') } : {};
}
const fits = <T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean): boolean =>
  a.every((x) => b.some((y) => same(x, y))) && b.every((y) => a.some((x) => same(x, y)));

// -- Where each stands

const LETTER = /[\p{L}\p{N}\p{M}_]/u;
const MARKS = /["“”„«»]/u;
const isMark = (x: string | undefined): boolean => x === "'" || MARKS.test(x ?? '');

/** Where it stands as a whole: "Tickets" is not in "Tickets-West", and no address is in a longer one. */
export function placeOf(text: string, quote: string, taken: readonly Span[], start = 0): Span | null {
  if (quote === '') return null;
  for (let from = text.indexOf(quote, start); from >= 0; from = text.indexOf(quote, from + 1)) {
    const to = from + quote.length;
    const isWhole = !joins(text.slice(0, from), 'before') && !joins(text.slice(to), 'behind');
    if (isWhole && taken.every((s) => to <= s.from || from >= s.to)) return { from, to };
  }
  return null;
}
/** Whether what stands there belongs to the same word, name or address. */
function joins(side: string, where: 'before' | 'behind'): boolean {
  const near = where === 'before' ? [...side.slice(-8)].reverse() : [...side.slice(0, 8)];
  for (const [i, x] of near.entries()) {
    if (/\s/u.test(x) || MARKS.test(x)) return false;
    // "Red's" is another word, and 'Red' is not.
    if (x === "'") return LETTER.test(near[i + 1] ?? ' ');
    if (LETTER.test(x) || !/[.,:;!?]/u.test(x)) return true;
  }
  return false;
}
export function withMarks(text: string, at: Span): Span {
  const [before, behind] = [text[at.from - 1], text[at.to]];
  const isPair = isMark(before) && isMark(behind) && (before === "'") === (behind === "'");
  if (!isPair) return at;
  // Two quotations and the instruction between them are not one literal.
  const inside = text.slice(at.from, at.to);
  const closes = before === "'" ? /(?<!\p{L})'|'(?!\p{L})/u : MARKS;
  return closes.test(inside) ? at : { from: at.from - 1, to: at.to + 1 };
}

/** After a colon the reader cannot leave "Thanks," before the text or "!" after it for
 * saysNoMore to treat as courtesy. The subject, receiver and other items have their own bounds. */
function coversDictation(text: string, x: Quoted, all: readonly Span[], anotherItem: boolean): boolean {
  if (x.isMarked) return true;
  let from = 0;
  let to = text.length;
  for (const part of all) {
    if (part.to <= x.from) from = Math.max(from, part.to);
    if (part.from >= x.to) to = Math.min(to, part.from);
  }
  const before = text.slice(from, x.from);
  if (/:\s*\S/u.test(before)) return false;
  const after = text.slice(x.to, to);
  if (/^[.!?…]/u.test(after)) return false;
  // isList already checked every separator between items. Before a different field
  // only its punctuation can remain. "With" in "with subject" belongs to that field.
  if (anotherItem || (!x.isLed && !x.isPoint)) return true;
  if (to < text.length) return /^[,;:]?$/u.test(after.trim());
  return /^[^\S\n]*(?:\n|$)/u.test(after);
}

/** Compare sends and marked text before folding case, apostrophes, spaces or punctuation. The reader
 * can include the marks in its span. That still binds the wording, but does not establish
 * that the whole span is one quotation. A list may include items for another call. */
export function keepsWording(
  message: string,
  at: Span,
  literal: boolean,
  values: readonly string[],
): boolean {
  const written = message.normalize('NFC').slice(at.from, at.to);
  // A single quote can open immediately after punctuation. An apostrophe inside a word cannot.
  if (!literal && !MARKS.test(written) && !/(?<![\p{L}\p{N}\p{M}])['‘’‚]/u.test(written)) return true;
  const key = folded(written);
  return values.every((v) => folded(v) !== key || v.normalize('NFC') === written);
}

/** "my Tickets list", "the list Tickets". */
function withPlace(text: string, { from, to }: Span): Span {
  const behind = new RegExp(`^\\s+${PLACES}(?!\\p{L})`, 'iu').exec(text.slice(to))?.[0].length ?? 0;
  const before =
    behind > 0
      ? 0
      : (new RegExp(`(?<!\\p{L})${PLACES}\\s+$`, 'iu').exec(text.slice(0, from))?.[0].length ?? 0);
  return { from: from - before, to: to + behind };
}

/** One preposition and an optional article or possessive: "to our Tickets", "with the subject".
 * Stop at the preposition and stay on the same line. A new field cannot take the last word
 * of the preceding line as its preposition. In a send only "with" links a field:
 * "in" in "Count me in subject: Travel" belongs to the message. */
function withLink(text: string, at: Span, l: Language, only?: string): Span | null {
  let { from } = at;
  for (;;) {
    const word = /(?<![\p{L}\p{N}\p{M}'])([\p{L}\p{M}']+)[\p{Zs}\t]+$/u.exec(text.slice(0, from));
    if (word === null) return null;
    const w = word[1]?.toLowerCase() ?? '';
    if (l.to.has(w)) return only === undefined || w === only ? { from: word.index, to: at.to } : null;
    if (from !== at.from || !l.its.has(w) || !l.empty.has(w)) return null;
    from = word.index;
  }
}
interface Place extends Span {
  quote: string;
}
/**
 * Whoever gets it, each with what makes them that: "to", an act that sends right before them, or the one before. Null where
 * one of them only stands there.
 */
function linkedTo(
  text: string,
  places: readonly Place[],
  verb: Act,
  l: Language,
  mailboxes: readonly Mailbox[] | undefined,
): Span[] | null {
  const and = new RegExp(`^\\s*(?:,|,?\\s*(?:${[...l.joins].join('|')}))\\s*$`, 'iu');
  const found: Span[] = [];
  const remaining = [...(mailboxes ?? [])];
  let role: Mailbox['role'] = 'to';
  for (const at of places.toSorted((a, b) => a.from - b.from)) {
    const label =
      mailboxes === undefined
        ? null
        : /(?<![\p{L}\p{N}])(to|cc|bcc)(?:\s*:\s*|\s+)$/iu.exec(text.slice(0, at.from));
    const named = label?.[1]?.toLowerCase();
    const linked = label === null ? withLink(text, at, l) : { from: label.index, to: at.to };
    const last = found.at(-1);
    // "Email ann@example.com: …". And "Tickets: add Red".
    const isSentTo = verb.isSending && /^\s+$/.test(text.slice(verb.to, at.from));
    const isCalled =
      /^\s*$/.test(text.slice(0, at.from)) &&
      /^\s*:/.test(text.slice(at.to)) &&
      !isAddress(text.slice(at.from, at.to));
    if (linked !== null || isSentTo || isCalled) {
      role = named === 'cc' || named === 'bcc' ? named : 'to';
      found.push(linked ?? at);
    } else if (last !== undefined && and.test(text.slice(last.to, at.from))) {
      // "Bcc Ann and Sam" keeps both hidden until the next label.
      found.push({ ...at, from: last.to });
    } else return null;
    if (mailboxes !== undefined && isAddress(at.quote)) {
      const index = remaining.findIndex((x) => x.role === role && isSamePlace(at.quote, x.handle));
      if (index < 0) return null;
      remaining.splice(index, 1);
    } else if (role !== 'to') return null;
  }
  return remaining.length === 0 ? found : null;
}
/** With the dash or the number before a line, or with "called" before a name. `led`: a colon or "called" is before it. */
function withLead(text: string, at: Span, l: Language): Span & { led: boolean | null } {
  const before = text.slice(0, at.from);
  const point = /(?<=^|\n)[^\S\n]*(?:[-*•–]|\d{1,2}[.)])[^\S\n]+$/u.exec(before);
  if (point !== null) return { from: point.index, to: at.to, led: null };
  const called = new RegExp(`(?<!\\p{L})(?:${l.called.join('|')})\\s*:?\\s*$`, 'iu').exec(before);
  if (called !== null) return { from: called.index, to: at.to, led: true };
  return { ...at, led: /:\s*$/.test(before) };
}

interface Act extends Span {
  isSending: boolean;
}
/** Where the word stands as an act. Null: it is none that adds or sends, or it is the name of a thing there. */
function actIn(
  text: string,
  act: string,
  l: Language,
  things: readonly Quoted[],
  taken: readonly Span[],
): Act | null {
  const word = act.toLowerCase();
  const at = placeOfAct(text, act, l, taken);
  if (at === null || (!l.infinitives.has(word) && at.from > (things[0]?.from ?? 0))) return null;
  // "Open a ticket", and not "Open Red".
  if (WITH_THING.has(word) && !isWithThing(text.slice(at.to), l)) return null;
  return { ...at, isSending: l.sends.has(word) || l.sendings.has(word) };
}
/** The first place where this word is what is to be done. "The note", "my post" and "to add" alone are none. */
export function placeOfAct(text: string, act: string, l: Language, taken: readonly Span[]): Span | null {
  for (let start = 0; ;) {
    const at = placeOf(text, act, taken, start);
    if (at === null) return null;
    start = at.from + 1;
    const before = text.slice(0, at.from).toLowerCase();
    const isWish = [...l.wishing, ...l.asking].some((w) =>
      new RegExp(`(?<!\\p{L})${w}\\s+$`, 'u').test(before),
    );
    const last = /([\p{L}\p{M}]+)\s+$/u.exec(before)?.[1] ?? '';
    if (isWish || !(l.its.has(last) || l.to.has(last))) return at;
  }
}
function isWithThing(behind: string, l: Language): boolean {
  const next = (behind.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []).find(
    (w) => !l.its.has(w) && !l.empty.has(w),
  );
  return next !== undefined && l.things.has(next);
}

// -- Which value is for which argument

/**
 * The words that name the arguments. One value may go without a name, if its argument is for the thing itself. Of two that the
 * message does not tell apart code cannot say which is which: "Move Red to Blue".
 */
function namesOf(text: string, things: readonly Quoted[], out: Outgoing, isRow: boolean): Span[] | null {
  const found: Span[] = [];
  const unnamed: { value: string; field: Field }[] = [];
  const all = out.fields
    .flatMap((field) => field.values.map((v) => ({ field, value: folded(v) })))
    .toSorted((a, b) => longest(b.field) - longest(a.field));
  for (const { field, value } of all) {
    const at = things.find((x) => x.value === value);
    const name = at === undefined ? null : nameBeside(text, at, field.names, [...things, ...found]);
    if (name === null) unnamed.push({ value, field });
    else found.push(name);
  }
  const isOneList = isRow && out.fields.length === 1;
  if (new Set(unnamed.map((x) => x.value)).size > 1 && !isOneList) return null;
  return unnamed.every((x) => x.field.isMain) ? found : null;
}
const longest = ({ names }: Field): number => Math.max(0, ...names.map((n) => n.length));

/** "priority: high", "title Red", "high priority". A name between two values could be that of either, unless a colon follows. */
function nameBeside(text: string, at: Span, names: readonly string[], taken: readonly Span[]): Span | null {
  const any = names.map((n) => RegExp.escape(n).replaceAll(/\\x20| /g, '\\s+')).join('|');
  if (any === '') return null;
  const isFree = ({ from, to }: Span): boolean => taken.every((s) => to <= s.from || from >= s.to);
  const before = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${any})(\\s*[:=]|\\s+(?:is|as|to|ist|auf|als))?\\s*$`,
    'iu',
  ).exec(text.slice(0, at.from));
  if (before !== null) {
    const span = { from: before.index, to: at.from };
    const isSure = /[:=]/.test(before[1] ?? '') || !taken.some((s) => touches(text, s.to, span.from));
    if (isSure && isFree(span)) return span;
  }
  const behind = new RegExp(`^\\s+(?:${any})(?![\\p{L}\\p{N}])(?!\\s*[:=])`, 'iu').exec(text.slice(at.to));
  if (behind === null) return null;
  const span = { from: at.to, to: at.to + behind[0].length };
  return isFree(span) && !taken.some((s) => touches(text, span.to, s.from)) ? span : null;
}
const touches = (text: string, from: number, to: number): boolean =>
  from <= to && /^\s*(?:(?:is|as|to|ist|auf|als)\s+)?$/iu.test(text.slice(from, to));

// -- What is left

/** Which words may be left because of this act: what the thing is called, and what the name of the tool says. */
function isKnownIn(
  text: string,
  things: readonly Quoted[],
  out: Outgoing,
  l: Language,
  isRow: boolean,
): (w: string) => boolean {
  const isBegun = things.some((x) => x.isLed || x.isPoint || /\n\s*$/.test(text.slice(0, x.from)));
  return (w) =>
    // Where several things go out, "the note Red" names an argument, and it was not that one.
    (l.things.has(w) && !(out.values.length > 1 && out.known.includes(w))) ||
    (isRow && l.things.has(w.replace(/s$/, ''))) ||
    (isBegun && WHAT_FOLLOWS.has(w)) ||
    (things.length === 2 && isRow && BOTH.has(w)) ||
    (out.says.some((x) => isSameWord(w, x)) && !l.when.has(w) && !l.no.has(w) && !isHow(w, l));
}
const isSameWord = (a: string, b: string): boolean => a === b || `${a}s` === b || a === `${b}s`;

/** What the tool does beyond adding a plain entry stands in the order, outside what is written down and whoever gets it. */
function isAllowedBy(rest: string, verb: Act, out: Outgoing): boolean {
  const said = rest.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  // A noun like "message" never turns "save" into "send". Only creating a post names a posting act.
  if (out.isSent && !verb.isSending && !(out.createsPost && /\bcreate (?:a |the )?post\b/iu.test(rest)))
    return false;
  return out.says.every((x) => said.some((w) => isSameWord(w, x)));
}

const GREETINGS = 'hey|hi|hello|ok|okay|hallo|hola|ciao|olá|oi|salut|bonjour|hoi';
const EMOJI = '[👍👌💪🙏🙂😊😀😃😄😁☺🤗😘🥰❤♥🧡💛💚💙💜✅🎉]';
const HARMLESS = new RegExp(
  `^(?:[\\p{L}\\p{N}\\p{M}\\s.,:;!?¿¡–—-]|${EMOJI}\\p{Emoji_Modifier}?\\u{fe0f}?)*$`,
  'u',
);
/**
 * Whether nothing is left beside these places that could change what is meant. `bot`: what the owner calls it. `isKnown` and
 * `says`: words and phrases that say nothing here either.
 */
export function saysNoMore(
  text: string,
  taken: readonly Span[],
  l: Language,
  o: { bot: readonly string[]; isKnown: (w: string) => boolean; says?: readonly string[] },
): boolean {
  const gaps: string[] = [];
  let end = 0;
  for (const s of [...taken.toSorted((a, b) => a.from - b.from), { from: text.length, to: text.length }]) {
    gaps.push(text.slice(end, Math.max(end, s.from)).toLowerCase());
    end = Math.max(end, s.to);
  }
  // "Send Red to Tickets …" trails off.
  if (gaps.some((g) => /\.\s*\./.test(g))) return false;
  let first = gaps[0] ?? '';
  let last = gaps.at(-1) ?? '';
  for (const name of o.bot.map((b) => RegExp.escape(plain(b).toLowerCase()))) {
    first = first.replace(new RegExp(`^(\\s*(?:${GREETINGS})[\\s,]+)${name}(?!\\p{L})`, 'u'), '$1 ');
    first = first.replace(new RegExp(`^\\s*${name}\\s*[,:]`, 'u'), ' ');
    last = last.replace(new RegExp(`,\\s*${name}(?=\\s*[.!?]?\\s*$)`, 'u'), ' ');
  }
  const isQuestion = l.asking.some((w) => phrase(w).test(first));
  const wish = [...l.asking, ...l.wishing].find((w) => phrase(w).test(first));
  if (wish !== undefined) first = first.replace(phrase(wish), ' ');
  const shorter = (part: string): string =>
    [...l.says, ...(o.says ?? [])].reduce(
      (all, p) => all.replaceAll(new RegExp(phrase(p).source, 'gu'), ' '),
      part.replaceAll(/(?<!\S)[:;=]-?[)d](?!\S)/gu, ' '),
    );
  // Before the act: "Next, add …", "Oh and add …".
  let begins = shorter(first);
  for (;;) {
    const next = begins.replace(/^[\s,.!–—-]*([\p{L}\p{M}]+)(?![\p{L}\p{M}'])/u, (all, w: string) =>
      l.first.has(w) || l.empty.has(w) || EVERYWHERE.has(w) ? '' : all,
    );
    if (next === begins) break;
    begins = next;
  }
  const left = [begins, ...gaps.slice(1, -1).map(shorter), ...(gaps.length > 1 ? [shorter(last)] : [])].join(
    '\n',
  );
  // A question that is no wish orders nothing.
  if (left.includes('?') && !isQuestion) return false;
  if (!HARMLESS.test(left)) return false;
  // The optional presentation mark of an emoji is not a word.
  return (left.replaceAll(/\uFE0F/gu, '').match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).every(
    (w) => l.empty.has(w) || EVERYWHERE.has(w) || o.isKnown(w),
  );
}
const phrase = (words: string): RegExp => new RegExp(`(?<!\\p{L})${words}(?!\\p{L})`, 'u');

/** Each thing as one letter, so that what is written down says nothing of the order. */
const without = (text: string, things: readonly Span[]): string =>
  things
    .toSorted((a, b) => a.from - b.from)
    .reduceRight((left, { from, to }) => `${left.slice(0, from)} X${left.slice(to)}`, text);
/** Whether the message makes it depend on something, or keeps the last word. */
export function isKept(text: string, things: readonly Span[], receivers: readonly string[]): boolean {
  const rest = without(text, things);
  return sentencesOf(rest).some(isUnsaid) || isReserved(rest) || holdsBack(rest, receivers);
}
