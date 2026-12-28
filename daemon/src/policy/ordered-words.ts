import { isReserved, isUnsaid } from '../bots/delegation/conditions.ts';
import { holdsBack } from '../bots/delegation/order-words.ts';
import { sentencesOf } from '../bots/delegation/sent-on.ts';
import { handleOf } from './case.ts';
import type { OrderRead } from './types.ts';

// The words of an order against the act (R-023, R-547). A model has quoted them, and it may be wrong or lie. So the lists
// here are short and closed: what adds or sends is named, what means nothing is named, and any other word is a question to
// the owner.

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
  values: string[];
  fields: Field[];
  /** What the arguments of the tool are called, also those that are not used. */
  known: string[];
}

const words = (all: string): ReadonlySet<string> => new Set(all.trim().split(/\s+/));
/** What says that something is added or sent, as an order says it. No other act goes by an order. */
const ACTS = words(`
  add send post put create make write note log enter insert append submit publish forward share email mail message text jot save
  schick schicke sende send schreib schreibe poste post trag trage füg füge leg lege erstell erstelle notier notiere setz setze
  ajoute ajoutez envoie envoyez mets mettez écris écrivez crée créez note notez publie publiez
  agrega agregue añade añada envía envíe manda mande pon ponga escribe escriba crea cree anota anote publica publique
`);
/** In these languages the act can stand behind what it is about: "Kannst du Rot eintragen?" */
const INFINITIVES = words(`
  schicken senden schreiben posten eintragen hinzufügen einfügen anlegen erstellen notieren setzen
  ajouter envoyer mettre écrire créer noter publier agregar añadir enviar mandar poner escribir crear anotar publicar
`);
/** Before one of these it is a thing and no act: "the note", "my post". And "to add" alone is no order. */
const NO_ACT_BEHIND = words(`
  a an the my our your his her their its this that these those to of ein eine einen einem einer der die das den dem mein meine
  meinen unser unsere dein deine sein seine ihr ihre dieser diese dieses zu zum zur un une le la les mon ma mes notre votre ce
  cette de una el los las mi mis nuestro su
`);
/**
 * All that may be left of a message beside what the act takes. None of these allows anything: they are what says nothing for or
 * against.
 */
const EMPTY = words(`
  please kindly hey hi hello ok okay thanks thank you now also and that a an the my to in into on onto at with as down cc bcc
  just yes yeah yep sure then again asap new quick short
  bitte danke mal jetzt auch und dass ein eine einen der die das den dem im in ins an ans auf zu zum zur mein meine meinen meiner
  bei beim mit als rein hinzu hallo ja dann nochmal neu neue neuen neues kurz kurze
  merci stp svp et à au aux dans avec le la les sur un une mon ma oui puis bonjour
  por favor gracias y en el los las al con mi una sí luego hola
`);
/** What such a thing is called: "Add the task Red", "Create a ticket in Tickets: Red". Of several, "notes", none is meant. */
const THINGS = words(`
  task todo note ticket item entry card issue row message mail email comment post reminder
  aufgabe notiz eintrag karte nachricht zeile kommentar tâche entrée tarea nota entrada mensaje
`);
/** Beside the name of whoever gets it these are a part of the name. */
const PLACES = '(?:list|board|channel|project|tracker|liste|kanal|projekt|projet|lista|canal|proyecto)';
const SAYS_NOTHING = [
  ...[
    'right now',
    'right away',
    'straight away',
    'as soon as possible',
    'for me',
    'for us',
    'a note of',
    'note of',
  ],
  ...['go ahead and', 'go ahead', "let's", 'für mich', 'für uns', 'so bald wie möglich', 'eine notiz von'],
  ...['pour moi', "s'il te plaît", "s'il vous plaît", 'tout de suite', 'para mí', 'ahora mismo'],
];
/** So a wish begins. Those of the first list have the form of a question. "Did you" and "Hast du" are none. */
const ASKING = [
  ...['can you', 'could you', 'would you', 'will you', 'kannst du', 'könntest du', 'würdest du'],
  ...['können sie', 'könnten sie', 'würden sie', 'peux-tu', 'pourrais-tu', 'puedes', 'podrías'],
];
const WISHING = [
  ...['i want you to', 'i need you to', "i'd like you to", 'i want to', "i'd like to", 'i would like to'],
  ...['ich möchte', 'ich will', 'je veux', 'je voudrais', 'quiero'],
];
/** Two thoughts, so that one could take back the other. */
const JOINED =
  /[,;:.!?…–—()\n]|(?<!\p{L})(?:and|but|or|only|if|unless|until|when|before|after|once|without|except|und|aber|oder|nur|wenn|falls|bis|ohne|sondern|et|mais|ou|si|sans|y|pero|o|sin|cuando)(?!\p{L})/iu;

/** A text as two are compared: letters, words and marks as they are, without the space and the full stop around them. */
export const folded = (text: string): string =>
  plain(text)
    .toLowerCase()
    .replaceAll(/\s+/g, ' ')
    .replaceAll(/^ | ?[.,;!]? ?$/g, '');
/** A character stays a character, so that places in it are places in the message. */
const plain = (text: string): string => text.normalize('NFC').replaceAll(/[‘’‚]/g, "'");
/** A person, or a channel. */
export const isAddress = (v: string): boolean => /^\s*[#@]|\S@\S/.test(v);
const isSamePlace = (a: string, b: string): boolean =>
  isAddress(a) || isAddress(b) ? handleOf(folded(a)) === handleOf(folded(b)) : folded(a) === folded(b);

interface Span {
  from: number;
  to: number;
}
interface Quoted extends Span {
  value: string;
  isMarked: boolean;
}

/**
 * Whether this message orders the act, by these quotations. `part`: the order names several things, and the act is this one
 * of them. `bot`: what the owner calls the bot.
 */
export function orders(
  message: string,
  { act, receivers, content }: OrderRead,
  out: Outgoing,
  bot: readonly string[],
): { part?: string } | null {
  const text = plain(message);
  // An address among the content could be that of whoever should have got it.
  if (content.some(isAddress) || !fits(receivers, out.receivers, isSamePlace)) return null;
  if (!out.values.every((v) => content.some((x) => folded(x) === folded(v)))) return null;

  const taken: Span[] = [];
  const quotes = [
    ...[...new Set(receivers.map((q) => plain(q).trim()))].map((quote) => ({ quote, isContent: false })),
    ...[...new Set(content.map((q) => plain(q).trim()))].map((quote) => ({ quote, isContent: true })),
  ];
  const things: Quoted[] = [];
  // The longest first, so that a word of one is not taken for another.
  for (const { quote, isContent } of quotes.toSorted((a, b) => b.quote.length - a.quote.length)) {
    const at = placeOf(text, quote, taken);
    if (at === null) return null;
    if (isContent) {
      // `"Buy paint"` is what the owner calls it. Marks around anything else make it the words of somebody else.
      const whole = withMarks(text, at);
      things.push({ ...whole, value: folded(quote), isMarked: whole.from !== at.from });
      taken.push(whole);
    } else taken.push(withPlace(text, at));
  }
  things.sort((a, b) => a.from - b.from);
  const verb = actIn(text, act, things, taken);
  if (verb === null) return null;
  taken.push(verb);

  const isRow = isEnumeration(text, things);
  const isPart = things.some((x) => !out.values.some((v) => folded(v) === x.value));
  if (isPart && !(isRow && out.values.length === 1 && out.fields.length === 1)) return null;
  const named = namesOf(text, things, out, isRow);
  if (named === null) return null;
  taken.push(...named);
  if (!saysNoMore(text, taken, out, bot) || isKept(text, things, out.receivers)) return null;
  return isPart ? { part: folded(out.values[0] ?? '') } : {};
}
const fits = <T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean): boolean =>
  a.every((x) => b.some((y) => same(x, y))) && b.every((y) => a.some((x) => same(x, y)));

// -- Where each stands

const LETTER = /[\p{L}\p{N}\p{M}_]/u;
const MARKS = /["“”„«»]/u;
const isMark = (x: string | undefined): boolean => x === "'" || MARKS.test(x ?? '');

/** Where it stands as a whole: "Tickets" is not in "Tickets-West", and no address is in a longer one. */
function placeOf(text: string, quote: string, taken: readonly Span[], start = 0): Span | null {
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
function withMarks(text: string, at: Span): Span {
  const [before, behind] = [text[at.from - 1], text[at.to]];
  const isPair = isMark(before) && isMark(behind) && (before === "'") === (behind === "'");
  return isPair ? { from: at.from - 1, to: at.to + 1 } : at;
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

/** Where the word stands as an act. Null: it is none that adds or sends, or it is the name of a thing there. */
function actIn(text: string, act: string, things: readonly Quoted[], taken: readonly Span[]): Span | null {
  const word = act.toLowerCase();
  const isInfinitive = INFINITIVES.has(word);
  if (!isInfinitive && !ACTS.has(word)) return null;
  for (let start = 0; ;) {
    const at = placeOf(text, act, taken, start);
    if (at === null) return null;
    start = at.from + 1;
    if (!isInfinitive && at.from > (things[0]?.from ?? 0)) return null;
    const before = text.slice(0, at.from).toLowerCase();
    const isWish = [...WISHING, ...ASKING].some((w) => new RegExp(`(?<!\\p{L})${w}\\s+$`, 'u').test(before));
    if (isWish || !NO_ACT_BEHIND.has(/([\p{L}\p{M}]+)\s+$/u.exec(before)?.[1] ?? '')) return at;
  }
}

/** "Red, Blue and Green": nothing else stands between them, and each is one word or stands in marks. */
function isEnumeration(text: string, things: readonly Quoted[]): boolean {
  return (
    things.length > 1 &&
    things.every(
      ({ value, isMarked }) =>
        isMarked || (/^[\p{L}\p{N}\p{M}-]+$/u.test(value) && !ACTS.has(value) && !JOINED.test(value)),
    ) &&
    things
      .slice(1)
      .every((x, i) => /^\s*(?:,|,?\s*(?:and|und|et|y|&))\s*$/iu.test(text.slice(things[i]?.to ?? 0, x.from)))
  );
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

function saysNoMore(text: string, taken: readonly Span[], out: Outgoing, bot: readonly string[]): boolean {
  const spans = taken.toSorted((a, b) => a.from - b.from);
  const gaps = [...spans, { from: text.length, to: text.length }].map((s, i) =>
    text.slice(spans[i - 1]?.to ?? 0, s.from).toLowerCase(),
  );
  // "Send Red to Tickets …" trails off.
  if (gaps.some((g) => /\.\s*\./.test(g))) return false;
  let first = gaps[0] ?? '';
  let last = gaps.at(-1) ?? '';
  for (const name of bot.map((b) => RegExp.escape(plain(b).toLowerCase()))) {
    first = first.replace(
      new RegExp(`^(\\s*(?:hey|hi|hello|ok|okay|hallo)[\\s,]+)${name}(?!\\p{L})`, 'u'),
      '$1 ',
    );
    first = first.replace(new RegExp(`^\\s*${name}\\s*[,:]`, 'u'), ' ');
    last = last.replace(new RegExp(`,\\s*${name}(?=\\s*[.!?]?\\s*$)`, 'u'), ' ');
  }
  const isQuestion = ASKING.some((w) => phrase(w).test(first));
  for (const wish of [...ASKING, ...WISHING]) {
    const without = first.replace(phrase(wish), ' ');
    if (without === first) continue;
    first = without;
    break;
  }
  const between = gaps.slice(1, -1);
  const left = SAYS_NOTHING.reduce(
    (all, p) => all.replaceAll(new RegExp(phrase(p).source, 'gu'), ' '),
    [first, ...between, ...(gaps.length > 1 ? [last] : [])].join('\n'),
  );
  // A question that is no wish orders nothing.
  if (left.includes('?') && !isQuestion) return false;
  if (!/^(?:[\p{L}\p{N}\p{M}\s.,:;!?–—-]|[👍🙏🙂😊😀✅🎉]\p{Emoji_Modifier}?\u{fe0f}?)*$/u.test(left))
    return false;
  // Where several things go out, "the note Red" names an argument, and it was not that one.
  const isOther = (w: string): boolean => out.values.length > 1 && out.known.includes(w);
  return (left.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).every(
    (w) => EMPTY.has(w) || (THINGS.has(w) && !isOther(w)),
  );
}
const phrase = (words: string): RegExp => new RegExp(`(?<!\\p{L})${words}(?!\\p{L})`, 'u');

/**
 * Whether the message makes it depend on something, or keeps the last word. What the owner wants written down says neither:
 * `Add "Call my mother without me"`. Without marks only one thought counts as that.
 */
function isKept(text: string, things: readonly Quoted[], receivers: readonly string[]): boolean {
  const without = (all: readonly Quoted[]): string =>
    all.reduceRight((left, { from, to }) => `${left.slice(0, from)}X${left.slice(to)}`, text);
  if (sentencesOf(without(things)).some(isUnsaid)) return true;
  const isAside = ({ from, to, value, isMarked }: Quoted): boolean =>
    isMarked ||
    !JOINED.test(value) ||
    (/:\s*$/.test(text.slice(0, from)) && /^[\s.!]*$/.test(text.slice(to)));
  const rest = without(things.filter(isAside));
  return isReserved(rest) || holdsBack(rest, receivers);
}
