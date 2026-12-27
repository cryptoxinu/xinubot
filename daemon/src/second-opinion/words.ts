import { STOP_WORDS } from '@xinu/proto/stop-words';

/**
 * What the owner's own words say about a second opinion. `alone`: the message is nothing else, so it is about the last
 * answer. `inside`: it stands beside a question, or names one, and counts once that has been answered. Whoever calls it
 * leaves out every word of another hand.
 */
export type Wish = 'alone' | 'inside' | null;

const longestFirst = (words: readonly string[]): string =>
  [...words].sort((a, b) => b.length - a.length).join('|');
const WE = ['i', 'we'];
const TO_DO = ['', ' to', ' you to'];
/**
 * What people put around a wish, in English and German. A request and a withdrawal both read this one list, so that no
 * courtesy can turn one into the other.
 */
export const COURTESIES = {
  before: [
    ...['ok', 'okay', 'and', 'now', 'then', 'also', 'please', 'hey', 'great', 'thanks', 'thank you'],
    ...[
      'hm',
      'hmm',
      'hmmm',
      'just',
      'kindly',
      'sorry',
      'bitte',
      'danke',
      'vielen dank',
      'und',
      'jetzt',
      'dann',
    ],
    ...['auch', 'gut', 'hallo'],
  ],
  asking: [
    ...['can you', 'could you', 'would you', 'will you', "let's", 'let us'],
    ...WE.flatMap((we) => [`${we}'d like`, `${we} would like`, `${we}'d also like`, `${we} would also like`]),
    ...WE.flatMap((we) => [`${we} want`, `${we} need`, `${we} also want`, `${we} also need`]),
  ].flatMap((x) => (/(?:like|want|need)$/.test(x) ? TO_DO.map((to) => x + to) : [x])),
  /** The same in German, where the verb often stands at the end. */
  bitten: ['kannst du', 'könntest du', 'würdest du', 'ich möchte', 'ich will', 'wir möchten', 'wir wollen'],
  after: [
    ...['too', 'as well', 'also', 'now', 'then', 'please', 'thanks', 'thank you', 'thanks a lot'],
    ...['many thanks', 'thank you very much', 'kindly', 'cheers', 'bitte', 'danke', 'danke schön'],
    ...['vielen dank', 'auch', 'jetzt', 'dann'],
  ],
} as const;
const BEFORE = `(?:(?:${longestFirst(COURTESIES.before)}),? )*`;
const ASKING = longestFirst([...COURTESIES.asking, ...COURTESIES.bitten]);
const MANNERS = new RegExp(`^${BEFORE}(?:(?:${ASKING}) )?${BEFORE}`);
const THANKS = new RegExp(`(?:,? (?:${longestFirst(COURTESIES.after)}))+$`);
/** They may stand in the middle of a withdrawal as well: "cancel, please, the second opinion". */
const ANYWHERE = new RegExp(
  `(?<![^ ])(?:${longestFirst([...COURTESIES.before, ...COURTESIES.after])})(?![^ ])`,
  'g',
);

const OTHER =
  '(?:another|a different|some other|one other)(?: ai| language)? (?:model|maker|ai|company|provider)';
const VERB = '(?:get|give|fetch|find|bring|have|ask for|show)(?: me| us)? ';
const OF_IT =
  '(?:on|about|for) (?:this|that|it|the above|(?:your|the|this|that)(?: last| first)? (?:answer|reply|one))';
const FROM = `(?:from|of|by|with) ${OTHER}`;

const OPINION = new RegExp(
  `^(?:${VERB})?(?:a |another )?second opinion(?: ${FROM})?(?: ${OF_IT})?(?: ${FROM})?$`,
);
const ASK_IT = `(?:ask ${OTHER}(?: (?:what (?:it|they) thinks?|for (?:a second|its|an|their) (?:opinion|answer|view)))?(?: ${OF_IT})?|what (?:would|does|will) ${OTHER} (?:say|think)(?: (?:about|of|to|on) (?:this|that|it))?)`;
const ASKED = new RegExp(`^${ASK_IT}$`);
/** "Get a second opinion on whether I should sell the car": the question stands in the wish itself. */
const NAMES_IT = new RegExp(
  `^${VERB}(?:a |another )?second opinion(?: ${FROM})?(?:: ?| (?:on|about|as to|whether) )(\\S.*)$`,
);
/** A person whose opinion is meant: no model stands for one. */
const PERSON = /\bfrom (?:a|an|my|another|someone|somebody|dr)\b/;
const NAMES_OTHER = new RegExp(OTHER);
/** What is tied to a question by "and" is caught only where it says that a model is meant. */
const BEHIND = /^(.{8,}?),? (?:and|then|and then)(?: also)? ((?:get|give|fetch|ask|bring) .+)$/;

const plain = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?;]+$/, '')
    .trim();
const bare = (sentence: string): string => plain(sentence).replace(MANNERS, '');
function isWish(said: string): boolean {
  const core = said.replace(THANKS, '');
  return OPINION.test(core) || ASKED.test(core);
}

function standsIn(sentence: string): boolean {
  const said = bare(sentence);
  if (isWish(said)) return true;
  const about = NAMES_IT.exec(said)?.[1];
  if (about !== undefined) return !PERSON.test(about.replace(NAMES_OTHER, ''));
  const [, head = '', tail] = BEHIND.exec(plain(sentence)) ?? [];
  // "Do not wait and ask another model" can mean that neither is to be done.
  return (
    tail !== undefined && isWish(tail) && NAMES_OTHER.test(tail) && !DENIED.test(head.replace(MANNERS, ''))
  );
}

/** Keep the sentence break in 'She said “Yes.” Never mind.' */
const withoutQuote = (quote: string): string => (/[.!?;].$/.test(quote) ? '. ' : ' ');

/** Without code and without what somebody else is quoted with. */
const ownWords = (text: string): string =>
  text
    .replaceAll(/```[\s\S]*?(?:```|$)/g, ' ')
    .replaceAll(/`[^`\n]*`/g, ' ')
    .replaceAll(/^\s*>.*$/gm, ' ')
    .replaceAll(/["“„«][^"“”„«»]*["”“»]/g, withoutQuote)
    // A word's apostrophe neither opens nor closes a quote.
    .replaceAll(/(?<!\w)['‘](?:[^'‘’]|(?<=\w)['’](?=\w))*['’](?!\w)/g, withoutQuote);

const BACK: ReadonlySet<string> = new Set<string>([
  ...STOP_WORDS,
  ...[
    'never mind',
    'nevermind',
    'undo',
    'undo it',
    'undo that',
    'forget it',
    'leave it',
    'drop it',
    'skip it',
  ],
  ...['take it back', 'take that back', 'call it off', 'no stop', 'no cancel', 'no never mind'],
  ...['stopp', 'abbrechen', 'brich ab', 'brich es ab', 'brich das ab', 'vergiss es', 'vergiss das'],
  ...['lass es', 'lass das', 'lass es sein', 'lass gut sein', 'doch nicht', 'schon gut'],
]);
const THING = '(?:second opinion|zweite meinung|zweitmeinung)';
const IT = `(?:(?:the|that|this|your|my|any|a|another|die|diese|deine|meine|eine) )?${THING}(?: ${FROM})?(?: ${OF_IT})?`;
const NOT = "(?:do not|don't|dont|never|no need to|not)";
const ENDING = `(?:stop|stopping|cancel|cancell?ing|drop|dropping|forget|forget about|skip|skipping|undo|abort|scrap|withdraw|revoke|leave|leave out|call off|take back|no|not|without|no more|no need for|stopp|stoppe|storniere|vergiss|streich|streiche|lass|brich|keine|ohne|hol keine)`;
const ENDED = `(?:(?:is|be|to be|ist|wird) )?(?:cancell?ed|stopped|dropped|withdrawn|off|not needed|no longer needed|unnecessary|ab|abbrechen|absagen|stoppen|stornieren|streichen|vergessen|weglassen|sein|sein lassen|bleiben lassen|weg|nicht|doch nicht|nicht mehr|nicht nötig|unnötig|abgebrochen|gestoppt|storniert)`;
const WITHDRAWS = new RegExp(
  `^(?:(?:(?:no|actually|wait|nein) )?(?:${[
    `(?:${ENDING} )+${IT}(?: ${ENDED})?`,
    `never ?mind (?:about )?(?:the|that|this|your) ${THING}`,
    `${IT} ${ENDED}`,
    `(?:sag|blas) ${IT} ab`,
    `(?:(?:i|we) )?${NOT} (?:(?:want|need) )?(?:to )?(?:${VERB})?${IT}`,
    `(?:${NOT}|stop|cancel|skip) ${ASK_IT.replace('ask ', 'ask(?:ing)? ')}`,
  ].join('|')}))$`,
);
/** So much text is joined over lines, and looked at in the end of a sentence, to find a withdrawal. */
const BACK_LENGTH = 240;

function isBack(text: string): boolean {
  if (text.length > BACK_LENGTH) return false;
  const said = plain(text)
    // An emoji can hold invisible characters beside its symbol.
    .replaceAll(/(?!')[\p{P}\p{S}\p{Cf}\p{Variation_Selector}]/gu, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
  const without = said.replaceAll(ANYWHERE, ' ').replaceAll(/\s+/g, ' ').trim();
  return [said, said.replace(MANNERS, '').replace(THANKS, ''), without, without.replace(MANNERS, '')].some(
    (x) => BACK.has(x.replaceAll("'", '')) || WITHDRAWS.test(x),
  );
}

/** Only a whole message can stop a second opinion already in progress. */
export const takesBack = (text: string): boolean => isBack(text) && ownWords(text) === text;

/** Whether these words are a withdrawal, alone or with the lines from `next` on: a short one may wrap. */
function isBackWith(words: string, lines: readonly string[], next: number): boolean {
  let span = words;
  for (let i = next; span.length <= BACK_LENGTH; i++) {
    if (isBack(span)) return true;
    if (i >= lines.length) return false;
    span += ' ' + (lines[i] ?? '');
  }
  return false;
}

/** Whether a withdrawal that began on an earlier line runs through this one: "cancel the / second opinion". */
function endsBack(lines: readonly string[], at: number): boolean {
  let span = lines[at] ?? '';
  for (let i = at - 1; i >= 0 && span.length <= BACK_LENGTH; i--) {
    span = (lines[i] ?? '') + ' ' + span;
    if (isBackWith(span, lines, at + 1)) return true;
  }
  return false;
}

// -- What could be either. Nothing is bought for it.

const DENIES =
  /(?<!\p{L})(?:cancel\p{L}*|stop\p{L}*|drop|dropping|forget|skip|skipping|undo|abort|scrap|withdraw|revoke|no|not|never|dont|\p{L}+n't|without|brich|vergiss|stornier\p{L}*|streich\p{L}*|lass|kein\p{L}*|nicht|ohne)(?!\p{L})/u;
const DENIED = new RegExp(`^(?:(?:i|we) )?(?:do )?(?:${DENIES.source})`, 'u');
const NAMES_WISH = new RegExp(`${THING}|ask(?:ing)? ${OTHER}`, 'g');
/** A line that ends so goes on in the next one. */
const GOES_ON =
  /(?<!\p{L})(?:the|a|an|that|this|your|my|any|another|no|not|never|to|for|of|or|dont|\p{L}+n't|cancel|stop|drop|forget|skip|undo|die|diese|deine|eine|keine|nicht|brich|vergiss|storniere|stoppe|stopp|lass)$/u;
const DENIED_AFTER =
  /^(?:(?:is|are|was|would be|ist|wird) )?(?:not|no longer|isn't|unnecessary|off|cancell?ed|nicht|unnötig|ab|abbrechen|absagen|stoppen|stornieren)(?!\p{L})/u;

/** Whether a request on this line may be the middle of a sentence that says the opposite. */
function mayBeDenied(lines: readonly string[], at: number): boolean {
  const open = plain(lines.slice(0, at).join(' ').slice(-BACK_LENGTH)).replace(/,$/, '').replace(THANKS, '');
  return (DENIES.test(open) && GOES_ON.test(open)) || DENIED_AFTER.test(plain(lines[at + 1] ?? ''));
}

/** "Cancel that second opinion, it costs too much": no withdrawal that code can read whole, and surely no request. */
function speaksAgainst(line: string): boolean {
  const said = plain(line);
  const last = [...said.matchAll(NAMES_WISH)].at(-1);
  return last !== undefined && DENIES.test(said.slice(0, last.index));
}

/** "Get a second opinion on the rent, no, never mind". */
function endsInBack(line: string): boolean {
  const end = line.slice(-BACK_LENGTH);
  return [...end.matchAll(/[,:–—]| - | (?:or|but|oder|aber) /g)].some((x) =>
    isBack(end.slice(x.index + x[0].length)),
  );
}

const NO = /^(?:no|nope|nah|nein|no need|not needed|better not|rather not|not now|lieber nicht|nicht nötig)$/;
/** Behind a wish in the same message. Alone it answers whatever the bot has asked. */
const isNo = (sentence: string): boolean => NO.test(bare(sentence).replace(THANKS, '').replace(/,$/, ''));

/** A withdrawal in a sentence can undo a wish earlier in this message or in the question it steers. */
export function lastWish(text: string): Wish | 'back' {
  if (text.length <= 200 && !text.trim().includes('\n') && isWish(bare(text))) return 'alone';
  const sentences = ownWords(text).split(/(?<=[.!?;])\s+/);
  for (const [n, sentence] of [...sentences.entries()].reverse()) {
    if (isNo(sentence) && sentences.slice(0, n).some((s) => s.split(/\n+/).some(standsIn))) return 'back';
    const lines = sentence.split(/\n+/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i] ?? '';
      if (isBackWith(line, lines, i + 1) || endsInBack(line)) return 'back';
      // The end of a wrapped withdrawal can read like a request of its own.
      if (standsIn(line)) return endsBack(lines, i) || mayBeDenied(lines, i) ? 'back' : 'inside';
      if (speaksAgainst(line)) return 'back';
    }
  }
  return null;
}

export function wantsSecond(text: string): Wish {
  const wish = lastWish(text);
  return wish === 'back' ? null : wish;
}
