import { isReserved, isUnsaid } from '../bots/delegation/conditions.ts';
import { holdsBack } from '../bots/delegation/order-words.ts';
import { SMALL } from '../capture/tables.ts';
import { Pieces } from '../reminders/pieces.ts';
import { EN, type Token, tokensOf } from '../reminders/words.ts';
import { EN as ENGLISH, type Language, isHow, words } from './ordered-lists.ts';

// How far the thing itself reaches in an order (R-023). A model has quoted it, and whatever it takes in is no word for the
// bot any more: "Add Red, tomorrow, to Tickets" would go now if "tomorrow" were a second thing. So code sets the bounds.
// What stands in quotation marks is the owner's beyond doubt. Without them it is one line and one sentence, and nothing in
// it may say when, how or whether. Behind a colon a text plainly begins, but a clock time or a condition may still be
// for the bot, even without a comma. A list has its "and", or a line for each thing.

export interface Span {
  from: number;
  to: number;
}
/** A thing of the order, where the message has it. */
export interface Quoted extends Span {
  /** As two are compared. */
  value: string;
  /** As it stands there. */
  raw: string;
  isMarked: boolean;
  /** A line with a dash or a number before it. */
  isPoint: boolean;
  /** It comes right behind a colon, or behind "called". */
  isLed: boolean;
}

const MOST_WORDS = 60;
/** A thing in the middle of a sentence, one in a row, and a line without a mark before it. */
const MOST = { inside: 12, item: 4, line: 8 } as const;

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}\p{M}'-]+/gu) ?? [];
/** It says when, how or whether. */
const isSign = (w: string, l: Language): boolean =>
  l.when.has(w) || l.no.has(w) || l.stops.has(w) || isHow(w, l);
/** What begins with it could be about the order. */
const isTurn = (w: string, l: Language): boolean => isSign(w, l) || l.depends.has(w);

/** Another sentence follows. "Dr. Lee" and "e.g. milk" are none. */
const goesOn = (raw: string): boolean =>
  /[.!?…]["'”»)]*\s+\S/u.test(
    raw.replaceAll(/(?<!\p{L})(?:dr|mr|mrs|ms|prof|st|e\.g|i\.e|z\.b|p\.m|a\.m|approx|vs|sra?)\.\s/giu, 'x '),
  );
/** "at 7" and "um sieben Uhr" can both say when the bot is to do it. */
const HOURS = [
  /at\s+(?:half|quarter|noon|midnight)/,
  /um\s+(?:eins?|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf|halb|viertel|mittag|mitternacht)/,
  /um\s+(?:dreizehn|vierzehn|fünfzehn|sechzehn|siebzehn|achtzehn|neunzehn|zwanzig|(?:ein|zwei|drei)undzwanzig)/,
  /à\s+(?:une\s+heure|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|midi|minuit)/,
  /à\s+(?:treize|quatorze|quinze|seize|vingt)/,
  /las\s+(?:dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)/,
  /las\s+(?:trece|catorce|quince|dieciséis|diecisiete|dieciocho|diecinueve|veinte|veintiuna|veintidós|veintitrés)/,
  /a\s+la\s+(?:una|1)|al\s+mediodía|a\s+medianoche/,
  /alle\s+(?:due|tre|quattro|cinque|sei|sette|otto|nove|dieci|undici|dodici)/,
  /alle\s+(?:tredici|quattordici|quindici|sedici|diciassette|diciotto|diciannove|venti|ventuno|ventidue|ventitré)/,
  /all'una|a\s+(?:mezzogiorno|mezzanotte)/,
  /às\s+(?:duas|três|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)/,
  /às\s+(?:treze|catorze|quatorze|quinze|dez[ae]sseis|dez[ae]ssete|dezoito|dez[ae]nove|vinte)/,
  /à\s+(?:uma|meia-noite)|ao\s+meio-dia/,
  /om\s+(?:een|één|twee|drie|vier|vijf|zes|zeven|acht|negen|tien|elf|twaalf|half|kwart|middernacht)/,
  /om\s+(?:dertien|veertien|vijftien|zestien|zeventien|achttien|negentien|twintig|(?:eenen|tweeën|drieën)twintig)/,
];
const AT_A_TIME = new RegExp(
  String.raw`(?<!\p{L})(?:(?:at|um|à|às|alle|om|las)\s+\d|(?:${HOURS.map((h) => h.source).join('|')})(?!\p{L}))`,
  'iu',
);
const COUNT_UNIT = /^\s+(?:points?|percent|degrees?|metres?|meters?|feet|miles?)\b/iu;
const NAMED_HOURS = new Set([...EN.clock.noon_word, ...EN.clock.midnight]);
/** The reminder reader knows only some written counts. Give it the digits of the offset
 * without "at", so that "thirteen" alone cannot be read as a 24-hour clock. */
function isOffset(all: readonly Token[], i: number): boolean {
  const first = all[i];
  if (first === undefined) return false;
  const pair = SMALL.get(`${first.word}-${all[i + 1]?.word ?? ''}`);
  const count = pair ?? SMALL.get(first.word);
  if (count === undefined || count > 59) return false;
  const next = i + (pair === undefined ? 1 : 2);
  // At most "minutes past seven" follows the number.
  const phrase = [{ ...first, word: String(count) }, ...all.slice(next, next + 3)];
  return new Pieces(phrase, phrase.length).beginsAt(0);
}
/** The reminder grammar also reads "twenty past seven" and "a quarter to six". A unit of
 * measure right after a number makes it a count instead. Keep looking for another clock. */
function hasTime(raw: string): boolean {
  if (AT_A_TIME.test(raw)) return true;
  if (!/(?<!\p{L})at\s/iu.test(raw)) return false;
  // The reminder grammar takes a numbered hour after "past" or "to". Here we only need
  // to recognise a clock, so both noon and midnight can stand for twelve.
  const all = tokensOf(raw.replaceAll(/[-.:]/gu, ' ')).map((token) =>
    NAMED_HOURS.has(token.word) ? { ...token, word: '12' } : token,
  );
  const pieces = new Pieces(all, all.length);
  return all.some(({ word }, i) => {
    if (word !== 'at') return false;
    const number = all[i + 1];
    if (number === undefined || COUNT_UNIT.test(raw.slice(number.to))) return false;
    return pieces.beginsAt(i) || isOffset(all, i + 1);
  });
}
/** Stronger than "as" or "or": these can put a condition on the act even within the first clause. */
const CONDITIONS = words(`
  if when once unless until till provided assuming after before
  wenn falls sobald bis sofern nach nachdem vor bevor
  si quand dès après avant cuando hasta después antes
  se quando appena finché dopo prima até após depois
  als zodra totdat tot na nadat voor voordat tenzij
`);
/** A connective can last several words. "As" or "assim" alone need not introduce a condition. */
const CONDITIONAL_PHRASE =
  /(?<!\p{L})(?:as\s+(?:soon|long)\s+as|(?:assim|logo)\s+que|(?:una|uma)\s+vez\s+que|en\s+cuanto|une\s+fois\s+que|una\s+volta\s+che)(?!\p{L})/iu;
const APPROVAL = words('approval confirmation permission consent clearance signoff');
const CONDITIONAL = words('upon pending awaiting');
const SUBJECT = words('i we they he she you it');
const ABOUT = words('agreed decided worked focused');
const RECEIVED = words('received got obtained secured earned gained won');
const PERFECT = words('has have had');
const RECEIPT_ADVERB = words('already previously recently finally just also');
const PREDICATE = words('is are was were has have had works worked seems looks sounds arrived came went');
const MODAL = words('will can could would should may might must');

/** A coordinated verb can share the earlier subject, with or without an auxiliary. */
function reportsReceipt(all: readonly string[], at: number): boolean {
  let verb = at;
  if (RECEIPT_ADVERB.has(all[verb] ?? '')) verb++;
  if (PERFECT.has(all[verb] ?? '')) verb++;
  if (RECEIPT_ADVERB.has(all[verb] ?? '')) verb++;
  return RECEIVED.has(all[verb] ?? '');
}

/** A new subject needs a predicate of its own, as in "I got approval" or "we can join". */
function startsStatement(all: readonly string[], at: number): boolean {
  if (!SUBJECT.has(all[at] ?? '')) return false;
  const verb = all[at + 1] ?? '';
  if (MODAL.has(verb)) return at + 2 < all.length;
  return PREDICATE.has(verb) || RECEIVED.has(verb) || verb.endsWith('ed');
}

/** Read complete statements back from the end. If a list resumes after an
 * aside, even a subject and verb in the aside cannot end that list. */
function partsOf(text: string) {
  const clauses = clausesOf(text);
  const parts = clauses.map(wordsIn);
  const last = parts.findLastIndex((all) => all.length > 0);
  let boundary = last;
  while (boundary > 0) {
    const all = parts[boundary] ?? [];
    if (!startsStatement(all, all[0] === 'and' ? 1 : 0)) break;
    if (boundary !== last && !/[,;]$/u.test(clauses[boundary - 1] ?? '')) break;
    boundary--;
  }
  return parts.map((all, i) => ({ all, ends: i >= boundary }));
}

const TOPIC_HEAD = words(
  'criteria process procedures rules policy policies requirements guidelines standards',
);
/** In "approval criteria", approval modifies a noun of its own. */
const isTopic = (all: readonly string[], i: number): boolean =>
  APPROVAL.has(all[i] ?? '') && TOPIC_HEAD.has(all[i + 1] ?? '');
/** Read through the modifiers of an approval, whatever their number or wording.
 * "We agreed on" introduces a topic. It cannot cancel a separate condition. */
function hasApprovalCondition(raw: string): boolean {
  let link: 'condition' | 'topic' | undefined;
  for (const { all, ends } of partsOf(raw.replaceAll('&', ' and ').replaceAll(/[-']/gu, ' '))) {
    for (const [i, word] of all.entries()) {
      const before = all[i - 1] ?? '';
      // A coordinated verb can share the subject of "we agreed", but "pending" still
      // governs a list such as "legal and signed approval".
      if (
        link === 'topic' &&
        (before === 'and' || before === 'then') &&
        (reportsReceipt(all, i) || startsStatement(all, i))
      ) {
        link = undefined;
      }
      if (CONDITIONAL.has(word) || (word === 'to' && before === 'subject')) link = 'condition';
      if (word === 'on' && link !== 'condition') {
        link = ABOUT.has(before) && SUBJECT.has(all[i - 2] ?? '') ? 'topic' : 'condition';
      }
      if (link === undefined || !(APPROVAL.has(word) || (word === 'off' && before === 'sign'))) continue;
      if (link === 'condition' || !isTopic(all, i)) return true;
      link = undefined;
    }
    if (ends) link = undefined;
  }
  return false;
}
/** "The second half of the game" ends there. In "the second half of the team agrees"
 * a verb follows, so it can still be a condition. */
const ORDINAL =
  /second\s+\p{L}[\p{L}'-]*\s+of\s+(?:an?|the|this|that|my|our|your|their|his|her)\s+\p{L}[\p{L}'-]*(?=\s*(?:[.!?,;:]|$))/u;
/** A title at the start of the subject can end in a period, as in "the moment Dr. Lee agrees". */
const ON_EVENT = new RegExp(
  String.raw`(?<!\p{L})the\s+(?:very\s+)?(?!${ORDINAL.source})(?:moment|instant|minute|second)\s+(?!of\s)\p{L}[\p{L}'-]*\.?\s+\p{L}`,
  'iu',
);
/** "From my email" can choose the sender even though "email" is a noun. */
const MAIL_KIND = words('work personal private business other primary secondary shared');
const MAILBOX =
  String.raw`(?:(?:my|our|the|an?)\s+)?(?:(?:${[...MAIL_KIND].join('|')})\s+)?` +
  String.raw`(?:e-?mail|mail|mailbox|account|address|alias)(?!\p{L})`;
const SENDER = new RegExp(String.raw`(?<!\p{L})(?:from|via|using|through|with)\s+${MAILBOX}`, 'iu');
const USE_SENDER = new RegExp(String.raw`^use\s+${MAILBOX}`, 'u');
/** In "help with my account", "with" introduces the topic. Keep looking for a separate sender choice. */
const TOPIC =
  /(?<!\p{L})(help(?:\s+(?:me|us))?|assistance|trouble|difficulty|issues?|problems?)\s+with(?=\s)/giu;
const qualifies = (raw: string): boolean =>
  hasTime(raw) ||
  CONDITIONAL_PHRASE.test(raw) ||
  hasApprovalCondition(raw) ||
  ON_EVENT.test(raw) ||
  SENDER.test(raw.replaceAll(TOPIC, '$1'));

/** A condition can follow any number of words of courtesy, even in a short aside. */
function isAside(clause: string, l: Language): boolean {
  return isReserved(clause) || wordsIn(clause).some((w) => isTurn(w, l));
}
// Keep list separators with the preceding clause.
const clausesOf = (raw: string): string[] => raw.split(/(?<=[,;])|[:–—()&]|\s-\s/u);
const withoutFirst = (raw: string): string => raw.replace(/^\s*\S+\s*/u, '');

/** An explicit role still chooses the sender in "help with my account as sender". */
const SENDER_ROLE =
  /(?<!\p{L})as\s+(?:(?:the|my|our|a)\s+)?(?:default\s+)?(?:sender|(?:sending|from)\s+(?:address|account|mailbox|alias))(?!\p{L})/iu;
const REQUEST = words('please pls plz kindly then also bitte dann');
const REFERENCE = words('it this that these those them es das sie');
const STATEMENT = words("you you'll will can could would should may might must");
/** An instruction can take an infinitive ("remember to email") or a clause ("make sure
 * you send"). In either position even a word like "email" is a verb. */
const DIRECTS =
  /(?:^| )(?:(?:be sure|make sure|remember|try|you) to|(?:be sure|make sure|ensure|remember)(?: that)? you(?:'ll| will)?)$/u;
/** Follow a stated subject through its own verbs, up to the act being checked. In "I often
 * use my work account to send it" this covers both verbs. A new instruction, even in the
 * same clause, breaks the match. "Remember that you" needs a subject of its own too. */
const DESCRIBES = new RegExp(
  String.raw`(?:^| )(?:i|we|they)(?:'ll|'d)?(?: (?:do|will|can|could|would|should|may|might|must))?` +
    String.raw`(?: (?:often|sometimes|always|seldom))?` +
    String.raw`(?: (?:plan|intend|want|need|hope|like|try|remember|make sure|used) to| remember(?: that)? you(?:'ll| will)?)?` +
    String.raw`(?: use ${MAILBOX} to)?$`,
  'u',
);

/** In "your work email" and "one message" the act is a noun, even with "this" right after it. */
function isSending(all: readonly string[], i: number, l: Language): boolean {
  const word = all[i] ?? '';
  const before = all[i - 1] ?? '';
  const article = MAIL_KIND.has(before) ? (all[i - 2] ?? '') : before;
  if (l.things.has(word) && (l.its.has(article) || SMALL.has(article))) return false;
  return l.sends.has(word) || l.sendings.has(word);
}

/** At the start of a new instruction, "email" can take a recipient just like "send".
 * In "email is working" and "email delivery has resumed" it is part of the subject. */
const MAIL_NOUN = words('address account delivery service server provider system inbox notifications alerts');
const VERB = words('work resume start stop arrive come go');

/** The verb must finish the clause. In "email Will work notes" Will can still be a recipient. */
function isStatement(all: readonly string[], after: number, ends: boolean): boolean {
  const at = MAIL_NOUN.has(all[after] ?? '') ? after + 1 : after;
  const word = all[at] ?? '';
  if (PREDICATE.has(word)) return true;
  return ends && at + 2 === all.length && MODAL.has(word) && VERB.has(all[at + 1] ?? '');
}

/** A second instruction can specify any time or condition. Recognise the act itself, even
 * without a comma. "I will send it" is a statement and "Send flowers" can be a task. */
export function isDispatch(raw: string, l: Language): boolean {
  if (SENDER_ROLE.test(raw)) return true;
  // Like "and", "&" can start a new instruction or join the objects of one.
  // It cannot end "email Will work" while "travel receipts" still follows.
  const text = l === ENGLISH ? raw.replaceAll('&', ' and ') : raw;
  return partsOf(text).some(({ all, ends }, index) => {
    return all.some((word, i) => {
      const before = all[i - 1] ?? '';
      const chooses = word === 'use' && USE_SENDER.test(all.slice(i, i + 4).join(' '));
      if (!chooses && !isSending(all, i, l)) return false;
      if (REQUEST.has(before) || l.asking.includes(`${all[i - 2] ?? ''} ${before}`)) return true;
      const prefix = all.slice(0, i).join(' ');
      if (DESCRIBES.test(prefix)) return false;
      if (DIRECTS.test(prefix) || (l === ENGLISH && before === 'do')) return true;
      if (STATEMENT.has(before)) return false;
      if (chooses) return true;
      const next = all[i + 1] ?? '';
      if (REFERENCE.has(next) || (l.its.has(next) && l.things.has(all[i + 2] ?? ''))) return true;
      const starts = l.joins.has(before) || (index > 0 && i === 0);
      if (!l.things.has(word)) return before === 'to' || starts;
      return l === ENGLISH && starts && next !== '' && !isStatement(all, i + 1, ends);
    });
  });
}

/** Behind a colon: the first line and sentence, without what could be an aside. */
function isText(raw: string, receivers: readonly string[], l: Language): boolean {
  const tail = withoutFirst(raw);
  const all = wordsIn(raw);
  return (
    !isReserved(tail) &&
    !holdsBack(tail, receivers) &&
    !qualifies(raw) &&
    // A second sending instruction can specify how to do it without a comma.
    !(all.some((_, i) => isSending(all, i, l)) && all.some((w) => isHow(w, l))) &&
    !all.some((w) => l.depends.has(w) && CONDITIONS.has(w)) &&
    // "Reply to Ann: tomorrow" could be either.
    !all.every((w) => l.when.has(w) || l.stops.has(w) || isHow(w, l)) &&
    !clausesOf(raw)
      .slice(1)
      .some((c) => isAside(c, l))
  );
}
/** A stated subject governs the act, its object and its frequency together. A comma,
 * a new request or another word after the frequency leaves the timing in doubt. */
const PERIOD = words('day week month year');
function reportsHabit(raw: string, all: readonly string[]): boolean {
  if (all.at(-2) !== 'every' || !PERIOD.has(all.at(-1) ?? '') || clausesOf(raw).length !== 1) return false;
  // "... you email Dana every week"
  const act = all.length - 4;
  return act > 0 && isSending(all, act, ENGLISH) && DESCRIBES.test(all.slice(0, act).join(' '));
}

/** Within the sentence of the order: nothing in it says when, how or whether. */
function isPhrase(
  { raw, isLed }: Quoted,
  receivers: readonly string[],
  l: Language,
  beforeField: boolean,
): boolean {
  const all = wordsIn(raw);
  const [first = '', second = ''] = all;
  // "Don't forget milk" begins as a thing to do does. So does "Check the oven".
  const isReminder = /^(?:don't|do)$/.test(first) && /^(?:not|forget)$/.test(second);
  const rest = all.slice(isReminder ? (first === 'do' ? 3 : 2) : 1);
  const habit = beforeField && isLed && l === ENGLISH && reportsHabit(raw, all);
  const statement = beforeField && isLed && SUBJECT.has(first);
  return (
    all.length <= MOST.inside &&
    !isReserved(raw) &&
    !holdsBack(raw, receivers) &&
    !qualifies(raw) &&
    (isReminder || !isTurn(first, l) || (l.stops.has(first) && rest.length > 0)) &&
    !rest.some((w, i) => {
      // In "the revised approval process" the adjective belongs to the noun, not the act.
      if (w === 'revised' && isTopic(rest, i + 1)) return false;
      // "Previously" modifies the receipt in a statement, even before a subject field.
      if (statement && RECEIPT_ADVERB.has(w) && reportsReceipt(rest, i)) return false;
      return isTurn(w, l) && !(habit && i === rest.length - 1);
    }) &&
    // At the end of a dictated phrase ("Count me in"), a preposition has no detail to introduce.
    !rest.some((w, i) => l.detail.has(w) && !(isLed && i === rest.length - 1 && l.to.has(w)))
  );
}
/** One of several in a row. What is said of the owner or the bot is no thing. */
function isItem(raw: string, l: Language): boolean {
  const all = wordsIn(raw);
  return (
    /^[\p{L}\p{N}\p{M}' -]+$/u.test(raw) &&
    all.length <= MOST.item &&
    !qualifies(raw) &&
    !l.adds.has(all[0] ?? '') &&
    !l.sends.has(all[0] ?? '') &&
    !all.some((w) => isTurn(w, l) || l.detail.has(w) || l.who.has(w))
  );
}
/** One of several with a line for each. */
function isLine(x: Quoted, isFirst: boolean, receivers: readonly string[], l: Language): boolean {
  const { raw } = x;
  if (!isText(raw, receivers, l) || goesOn(raw)) return false;
  if (!isFirst && (isReserved(raw) || holdsBack(raw, receivers))) return false;
  if (x.isPoint) return true;
  const all = wordsIn(raw);
  const [first = '', last = ''] = [all[0], all.at(-1)];
  return (
    all.length <= MOST.line &&
    !(isTurn(first, l) || l.detail.has(first) || l.adds.has(first) || l.sends.has(first)) &&
    !isUnsaid(raw) &&
    !isSign(last, l) &&
    !all.some((w) => l.who.has(w))
  );
}

const ENDS = /^[^\S\n]*[.!?…]*[^\S\n]*(?:\n|$)|^[.!?…]+\s/u;
/** Whether these are several things: nothing else stands between them, and none of them could be a word for the bot. */
export function isList(
  text: string,
  things: readonly Quoted[],
  receivers: readonly string[],
  l: Language,
  possible: readonly Language[],
): boolean {
  const [first, last] = [things[0], things.at(-1)];
  if (first === undefined || last === undefined || first === last) return false;
  const between = things.slice(1).map((x, i) => text.slice(things[i]?.to ?? 0, x.from));
  if (between.every((g) => /^[,;]?[^\S\n]*\n\s*$/u.test(g)))
    return (
      /(?:^|[:\n])\s*$/u.test(text.slice(0, first.from)) &&
      ENDS.test(text.slice(last.to)) &&
      things.every((x) => x.isMarked || possible.every((lang) => isLine(x, x === first, receivers, lang)))
    );
  const and = `(?:${[...l.joins].join('|')})`;
  const isRow = between.every((g) => new RegExp(`^\\s*(?:,|,?\\s*${and})\\s*$`, 'iu').test(g));
  if (!isRow) return false;
  if (things.every((x) => x.isMarked)) return true;
  // "Red, tomorrow, to Tickets" has no "and", and "Red, and tomorrow, to Tickets" goes on behind a comma.
  return (
    new RegExp(`${and}\\s*$`, 'iu').test(between.at(-1) ?? '') &&
    !/^\s*,/u.test(text.slice(last.to)) &&
    things.every((x) => x.isMarked || possible.every((lang) => isItem(x.raw, lang)))
  );
}
/** Whether all of it is the thing itself, and nothing in it a word for the bot. */
export function isWholeThing(
  text: string,
  x: Quoted,
  receivers: readonly string[],
  l: Language,
  beforeField = false,
): boolean {
  if (x.isMarked) return true;
  if (x.raw.includes('\n') || goesOn(x.raw) || wordsIn(x.raw).length > MOST_WORDS) return false;
  const isEnd = (x.isLed || x.isPoint) && ENDS.test(text.slice(x.to));
  return isEnd ? isText(x.raw, receivers, l) : isPhrase(x, receivers, l, beforeField);
}
