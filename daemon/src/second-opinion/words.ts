import { STOP_WORDS } from '@xinu/proto/stop-words';

/**
 * What the owner's own words say about a second opinion. Only a message that is nothing but the request buys one:
 * `alone` is about the last answer, `named` names a subject and counts once that has been answered. `beside`: the
 * request stands beside something else, so it may be offered and buys nothing. Whoever calls it leaves out every word of
 * another hand.
 */
export type Wish = 'alone' | 'named' | 'beside' | null;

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
  bitten: [
    ...['kannst du', 'könntest du', 'würdest du', 'ich möchte', 'ich will', 'wir möchten', 'wir wollen'],
    ...['ich hätte gern', 'ich hätte gerne', 'wir hätten gern', 'wir hätten gerne'],
  ],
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

const anyOf = (all: readonly string[]): string => `(?:${all.join('|')})`;

const OTHER =
  '(?:another|a different|some other|one other)(?: ai| language)? (?:model|maker|ai|company|provider)';
const VERB = '(?:get|give|fetch|find|bring|have|ask for|show)(?: me| us)? ';
const OF_IT =
  '(?:on|about|for) (?:this|that|it|the above|(?:your|the|this|that)(?: last| first)? (?:answer|reply|one))';
const FROM = `(?:from|of|by|with) ${OTHER}`;
const A_SECOND = '(?:a |another )?second opinion';
const ASK_IT = `(?:ask ${OTHER}(?: (?:what (?:it|they) thinks?|for (?:a second|its|an|their) (?:opinion|answer|view)))?(?: ${OF_IT})?|what (?:would|does|will) ${OTHER} (?:say|think)(?: (?:about|of|to|on) (?:this|that|it))?)`;

const ANDERES =
  '(?:(?:noch )?ein(?:e|en)? andere[srn]?|noch ein(?:e|en)?) (?:(?:ki-?|sprach)?modell|ki|firma|anbieter)';
const MAL = '(?:(?:mal|doch|bitte|noch|mir|uns|dazu|hierzu|auch) )*';
const DAZU = '(?:dazu|hierzu|darüber|zu (?:dieser|deiner|der)(?: letzten| ersten)? antwort)';
const ZWEITE = '(?:(?:eine|noch eine) )?(?:zweite meinung|zweitmeinung)';
const VON = `(?:von|bei) (?:(?:noch )?eine[mr] anderen (?:(?:ki-?|sprach)?modell|ki|firma|anbieter))`;
const HOLE = '(?:hole?|besorge?|gib|zeige?)';

/** All of a message, without courtesies: about the last answer. */
const REQUEST = new RegExp(
  `^${anyOf([
    `(?:${VERB})?${A_SECOND}(?: ${FROM})?(?: ${OF_IT})?(?: ${FROM})?`,
    ASK_IT,
    `(?:${HOLE} )?${MAL}${ZWEITE}(?: ${VON})?(?: ${DAZU})?(?: ein)?`,
    `${MAL}${ZWEITE}(?: ${VON})?(?: ${DAZU})?(?: (?:ein)?holen| haben)?`,
    `frage? ${MAL}${ANDERES}(?: ${DAZU})?`,
    `${MAL}${ANDERES} fragen`,
    `was (?:sagt|meint|denkt|hält) ${ANDERES}(?: ${DAZU}| davon)?`,
    `was würde ${ANDERES}(?: ${DAZU})? (?:sagen|meinen)`,
  ])}$`,
);
/** The same with a subject, which a few plain words name: no comma, no colon and no second sentence. */
const PLAIN_WORDS = "([\\p{L}\\p{N}€$£%][\\p{L}\\p{N}€$£%'/ -]{0,100}?)";
const NAMES_IT = [
  new RegExp(
    `^(?:${VERB})?${A_SECOND}(?: ${FROM})? (?:on|about|as to|regarding|whether) ${PLAIN_WORDS}(?: ${FROM})?$`,
    'u',
  ),
  new RegExp(`^ask ${OTHER} (?:about|whether|if) ${PLAIN_WORDS}$`, 'u'),
  new RegExp(
    `^(?:${HOLE} )?${MAL}${ZWEITE}(?: ${VON})?(?: ein)? (?:zu|zum|zur|über|ob|wegen) ${PLAIN_WORDS}(?: (?:ein|(?:ein)?holen))?$`,
    'u',
  ),
  new RegExp(`^frage? ${MAL}${ANDERES} (?:nach|zu|zum|zur|ob|wegen) ${PLAIN_WORDS}$`, 'u'),
];
/** Words that make more of it than a subject: a condition, a second order, or a question about these very words. */
const MORE =
  /(?<!\p{L})(?:and|but|if|unless|only|when|before|after|because|then|later|tomorrow|instead|what|how|why|who|mean\p{L}*|say|says|said|translate\p{L}*|spell\p{L}*|und|aber|wenn|falls|außer|bevor|nachdem|weil|erst|nur|später|morgen|sobald|was|wie|warum|wer|heißt|bedeutet|sagt|übersetz\p{L}*)(?!\p{L})/u;
/** A person whose opinion is meant: no model stands for one. */
const PERSON =
  /\bfrom (?:a|an|my|another|someone|somebody|dr)\b|(?<!\p{L})(?:von|vom|bei|beim) (?:eine[mr]|meine[mr]|dr|arzt|anwalt)(?!\p{L})/u;
const NAMES_OTHER = new RegExp(`${OTHER}|${VON}`, 'g');

/** Emoji can hold invisible characters beside their symbol. */
const SYMBOLS = /(?![€$£%'])[\p{S}\p{Cf}\p{Variation_Selector}]/gu;
const plain = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll('’', "'")
    .replaceAll(SYMBOLS, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?;…]+$/, '')
    .trim();
const bare = (sentence: string): string => plain(sentence).replace(MANNERS, '').replace(THANKS, '');

/** Without code and without what somebody else is quoted with. */
const ownWords = (text: string): string =>
  text
    .replaceAll(/```[\s\S]*?(?:```|$)/g, ' ')
    .replaceAll(/`[^`\n]*`/g, ' ')
    .replaceAll(/^\s*>.*$/gm, ' ')
    .replaceAll(/["“„«][^"“”„«»]*["”“»]/g, ' ')
    // A word's apostrophe neither opens nor closes a quote.
    .replaceAll(/(?<!\w)['‘](?:[^'‘’]|(?<=\w)['’](?=\w))*['’](?!\w)/g, ' ');

// -- What takes it back

/** Each is a plain no when a message holds nothing else, and several may follow each other: "No, leave it". */
const NO_PHRASES = [
  ...STOP_WORDS,
  ...['never mind', 'nevermind', 'undo', 'undo it', 'undo that', 'forget it', 'forget that', 'leave it'],
  ...['leave that', 'drop it', 'drop that', 'skip it', 'skip that', 'take it back', 'take that back'],
  ...['call it off', 'abort', 'no', 'nope', 'nah', 'not', 'no need', 'not needed', 'not necessary'],
  ...['better not', 'rather not', 'id rather not', 'not now', 'not any more', 'not anymore', 'please dont'],
  ...['do not', 'dont do it', 'dont do that', 'do not do that', 'dont bother', 'i changed my mind'],
  ...['ive changed my mind', 'changed my mind', 'i dont want it', 'i dont want that', 'i dont need it'],
  ...['i dont need that', 'no more', 'thats enough', 'im good', 'were good', 'all good', 'its fine'],
  ...['stopp', 'halt', 'warte', 'abbrechen', 'brich ab', 'brich es ab', 'brich das ab', 'vergiss es'],
  ...['vergiss das', 'lass es', 'lass das', 'lass es sein', 'lass das sein', 'lass gut sein', 'lass mal'],
  ...['doch nicht', 'schon gut', 'nein', 'nö', 'nee', 'ne', 'nicht', 'lieber nicht', 'besser nicht'],
  ...['nicht nötig', 'nicht mehr nötig', 'nicht mehr', 'nicht notwendig', 'brauche ich nicht'],
  ...['brauch ich nicht', 'brauchen wir nicht', 'will ich nicht', 'ich will das nicht', 'mach das nicht'],
  ...['kein bedarf', 'passt schon', 'das reicht', 'reicht schon', 'hat sich erledigt', 'spar dir das'],
  ...['ich habe es mir anders überlegt', 'habs mir anders überlegt', 'egal'],
];
const PLAIN_NO = new RegExp(`^(?:(?:${longestFirst(NO_PHRASES)})(?: |$))+$`);

const THING = '(?:second opinion|zweite meinung|zweitmeinung)';
const IT = `(?:(?:the|that|this|your|my|any|a|another|die|diese|deine|meine|eine) )?${THING}(?: ${FROM})?(?: ${OF_IT})?`;
const NOT = "(?:do not|don't|dont|never|no need to|not)";
const ENDING = `(?:stop|stopping|cancel|cancell?ing|drop|dropping|forget|forget about|skip|skipping|undo|abort|scrap|withdraw|revoke|leave|leave out|call off|take back|no|not|without|no more|no need for|stopp|stoppe|storniere|vergiss|streich|streiche|lass|brich|keine|ohne|hol keine)`;
const ENDED = `(?:(?:is|be|to be|ist|wird) )?(?:cancell?ed|stopped|dropped|withdrawn|off|not needed|no longer needed|unnecessary|ab|abbrechen|absagen|stoppen|stornieren|streichen|vergessen|weglassen|sein|sein lassen|bleiben lassen|weg|nicht|doch nicht|nicht mehr|nicht nötig|unnötig|abgebrochen|gestoppt|storniert)`;
const WITHDRAWS = new RegExp(
  `^(?:(?:(?:no|actually|wait|nein) )?${anyOf([
    `(?:${ENDING} )+${IT}(?: ${ENDED})?`,
    `never ?mind (?:about )?(?:the|that|this|your) ${THING}`,
    `${IT} ${ENDED}`,
    `(?:sag|blas) ${IT} ab`,
    `(?:(?:i|we) )?${NOT} (?:(?:want|need) )?(?:to )?(?:${VERB})?${IT}`,
    `(?:${NOT}|stop|cancel|skip) ${ASK_IT.replace('ask ', 'ask(?:ing)? ')}`,
  ])})$`,
);
/** No longer text is a plain no. */
const NO_LENGTH = 240;

/** A message that is nothing but a no, in English or German. It ends a request that waits, sent or not. */
export function saysNo(text: string): boolean {
  if (text.length > NO_LENGTH || ownWords(text) !== text) return false;
  const said = plain(text)
    .replaceAll(/(?!')\p{P}/gu, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
  const without = said.replaceAll(ANYWHERE, ' ').replaceAll(/\s+/g, ' ').trim();
  return [said, said.replace(MANNERS, '').replace(THANKS, ''), without, without.replace(MANNERS, '')].some(
    (x) => PLAIN_NO.test(x.replaceAll("'", '')) || WITHDRAWS.test(x),
  );
}

/** Any word that denies, stops or puts off, wherever it stands. */
const DENIES = new RegExp(
  `(?<!\\p{L})${anyOf([
    ...['cancel', 'cancell?ed', 'cancell?ing', 'stop', 'stopped', 'stopping', 'drop', 'dropping', 'forget'],
    ...['skip', 'skipping', 'undo', 'abort', 'scrap', 'withdraw', 'revoke', 'no', 'nope', 'nah', 'not'],
    ...['never', 'nevermind', 'dont', "\\p{L}+n't", 'cannot', 'without', 'nothing', 'nobody', 'unnecessary'],
    ...['wait', 'hold on', 'hold off', 'leave it', 'leave that', 'take (?:it|that) back', 'call it off'],
    ...['changed my mind', 'enough', 'too expensive', 'instead', 'later', "i'm good", "we're good"],
    ...['all good', "it's fine", "that's fine", 'rather', 'halt', 'brich', 'abbrechen', 'abbruch', 'vergiss'],
    ...[
      'stopp\\p{L}*',
      'stornier(?!ung)\\p{L}*',
      'streich\\p{L}*',
      'lass',
      'lassen',
      'lieber',
      'kein\\p{L}*',
    ],
    ...['nein', 'nö', 'nee', 'ne', 'nicht', 'nichts', 'nie', 'niemals', 'ohne', 'unnötig', 'warte', 'moment'],
    ...['schon gut', 'passt schon', 'reicht', 'egal', 'erledigt', 'später', 'stattdessen', 'überlegt'],
    ...['zu teuer', 'spar dir'],
  ])}(?!\\p{L})`,
  'u',
);
/** What may be a no beside other words. In doubt nothing is sent. */
export const mayMeanNo = (text: string): boolean => DENIES.test(plain(text)) || saysNo(text);

// -- What asks for it

/** So long a message says more than this wish. */
const WISH_LENGTH = 200;
/** What one sentence says when it is the request and nothing more, courtesies aside. */
function requestIn(sentence: string): Wish {
  const said = bare(sentence);
  if (REQUEST.test(said)) return 'alone';
  const about = NAMES_IT.map((x) => x.exec(said)?.[1]).find((x) => x !== undefined);
  if (about === undefined || PERSON.test(said.replaceAll(NAMES_OTHER, ''))) return null;
  return MORE.test(about) ? 'beside' : 'named';
}

/** "What is the best tent, and ask another model as well". In "Write to Eva and ask for a second opinion" none is meant. */
const BEHIND = /^(?:.{8,}?),? (?:and|then|und|dann)(?: also)? (.+)$/;
const NAMES_MODEL = new RegExp(`${OTHER}|${ANDERES}`);

export function wantsSecond(text: string): Wish {
  const own = ownWords(text);
  // A word that denies may be about something else, but who is to know?
  if (mayMeanNo(own)) return null;
  const isWhole = own === text && text.length <= WISH_LENGTH && !text.trim().includes('\n');
  const whole = isWhole ? requestIn(text) : null;
  if (whole !== null) return whole;
  const isBeside = own.split(/(?<=[.!?;])\s+/).some((sentence) => {
    const behind = BEHIND.exec(plain(sentence))?.[1] ?? '';
    return requestIn(sentence) !== null || (NAMES_MODEL.test(behind) && requestIn(behind) !== null);
  });
  return isBeside ? 'beside' : null;
}

/** The last request in the messages of a run, oldest first. Whatever may be a no after it ends it. */
export function lastWish(texts: readonly string[]): { wish: Exclude<Wish, null>; at: number } | null {
  for (const [at, text] of [...texts.entries()].reverse()) {
    const wish = wantsSecond(text);
    if (wish !== null) return { wish, at };
    if (mayMeanNo(text)) return null;
  }
  return null;
}
