import { sentencesOf } from './sent-on.ts';

// What the owner says of a bot, by its words (R-543, point 3): whether they send it to work, and whether something is kept
// from it. Both are read narrowly where they allow and widely where they refuse, so what is unclear is asked about.

/** A bot by the words that the owner has for it. */
export interface Named {
  slug: string;
  names: readonly string[];
}
/** Something is to stay from this bot, or with null from every one; `everywhere`: not only in the chat where it was said. */
export interface Held {
  bot: string | null;
  everywhere: boolean;
}

const start = '(?<!\\p{L})';
const end = '(?!\\p{L})';
const re = (source: string): RegExp => new RegExp(source, 'iu');
const any = (words: string): RegExp => re(`${start}(?:${words})${end}`);
/** Words of the same clause. */
const few = (most: number): string => `(?:(?!(?:and|then|so|but|und|dann)\\s)[\\p{L}'’]+\\s+){0,${most}}`;
const inSentence = (most: number): string => `[^.!?\\n]{0,${most}}`;

const NOT = any(`not|never|no|nothing|nobody|cannot|without|(?:do|does|did|must|should|ca|wo|need)n['’]t`);
/** In these languages it can stand behind the verb: "Sag ihm nichts davon". */
const NOT_ELSEWHERE_WORDS =
  'nicht|nie|niemals|niemand\\p{L}*|kein\\p{L}*|nichts|ohne|pas|jamais|sans|ne|sin|nunca|jamás|nadie|non|senza|mai|nessuno|não|sem|ninguém|niet|niets|nooit|geen|zonder';
const NOT_ELSEWHERE = any(NOT_ELSEWHERE_WORDS);
/** What one does with something that another is to know of. */
const TELL_ELSEWHERE =
  'erwähn\\p{L}*|erzähl\\p{L}*|sag\\p{L}*|wissen|erfahr\\p{L}*|verrat\\p{L}*|dire|dis|dites|parle[rz]?|sache|savoir|digas?|dile|decir\\p{L}*|menciones?|sepa|saber|dirgli|dirle|menzionar\\p{L}*|sappia|sapere|diga|contes?|contar|saiba|vertel\\p{L}*|zeg\\p{L}*|noem\\p{L}*|weten';
const TELL = any(
  `tell\\p{L}*|told|say\\p{L}*|said|mention\\p{L}*|know\\p{L}*|hear\\p{L}*|learn\\p{L}*|shar(?:e|ing)|reveal\\p{L}*|giv(?:e|ing) away|let on|bring up|includ(?:e|ing)|${TELL_ELSEWHERE}`,
);
/** What they speak of as a matter, and no person or thing. */
const MATTER = '(?:this|that|these|those|it|what|all|everything|anything)';
/** Where a clause begins: "the friend that stays with me" is about the friend. */
const AT_CLAUSE = '(?<=(?:^|[.!?,;:–—\\n]|(?<!\\p{L})(?:and|but|so|then)\\s)\\s*)';
const PRIVATE = '(?:private|secret|confidential)';
/** The same words in the other languages: "between us", and what is private. */
const AMONG_US = '(?:unter uns|entre nous|entre nosotros|entre nós|tra noi|onder ons)';
const PRIVATE_ELSEWHERE =
  '(?:geheim|privat|vertraulich|secrète?|privée?|confidentiel\\p{L}*|secreto|segredo|privad[oa]|segret[oa]|privat[oa]|privé|vertrouwelijk)';
const KEEP_ELSEWHERE =
  '(?:bleib\\p{L}*|behalt\\p{L}*|halte?|qued[ae]|guarda|mantén|reste|garde|resta|rimane|tieni|fica|fique|mantenha|blijft?|houd?)';
/** Something is to stay with whoever hears it. */
const SECRET = any(
  [
    `(?:(?:my|our)${end}${inSentence(60)}\\s|${AT_CLAUSE}${MATTER}\\s+(?:${inSentence(60)}\\s)?)(?:is|are|stays?|remains?)\\s+(?:a\\s+|strictly\\s+)?${PRIVATE}`,
    `(?:it|that|this)['’]s\\s+(?:a\\s+|strictly\\s+)?${PRIVATE}`,
    `(?:keep|kept)\\s+(?:my|our|${MATTER})${end}${inSentence(60)}${start}(?:${PRIVATE}|quiet)`,
    `keep\\p{L}*\\s+(?:quiet|silent|mum)\\s+(?:about|on)`,
    `${AT_CLAUSE}${MATTER}\\s+(?:${inSentence(60)}\\s)?stays?\\s+(?:here|with (?:us|me))|stays?\\s+with you`,
    `(?:is|are|stays?|remains?|keep\\p{L}*|just|only|strictly)${end}(?:\\s+(?:it|this|that|just|only|strictly))*\\s+between (?:us(?!\\s+and)|you and me)|off the record`,
    `(?:keep|kept)${end}${inSentence(60)}${start}(?:to yourself|to you)|(?:keep|kept|leave|left)${end}${inSentence(60)}${start}out of (?:it|this|that)`,
    `(?:keep|kept|hide|hidden)\\s+(?:my|our|it|this|that|these|those|the fact)${end}${inSentence(60)}\\sfrom (?:it|them|him|her|(?:the )?others?|any(?:one|body)|every(?:one|body))`,
    `(?:off limits|out of bounds) (?:for|to)\\s+(?:(?:the|my|all|any|every|other)\\s+)*(?:bots?|others?|ones|every(?:one|body)|any(?:one|body))|none of its (?:business|concern)`,
    `${KEEP_ELSEWHERE}${end}${inSentence(40)}${start}(?:${AMONG_US}|${PRIVATE_ELSEWHERE}|für dich)|nur für dich`,
    `(?:ist|sind|es|est|è|é|is)\\s+(?:\\p{L}+\\s+)?${AMONG_US}`,
    `(?:das|dies|mein\\p{L}*|eso|esto|mi|ça|cela|mon|ma|questo|quello|mio|mia|isso|isto|meu|minha|dit|dat|mijn)${end}${inSentence(40)}${start}(?:ist|es|est|è|é|is)\\s+${PRIVATE_ELSEWHERE}|c['’]est\\s+${PRIVATE_ELSEWHERE}`,
  ].join('|'),
);
const OUT_OF_IT = /(?<!\p{L})(?:out of (?:it|this|that)|none of its (?:business|concern))(?!\p{L})/giu;
/** It may be meant so. That counts in the chat where it stands. */
const MAYBE_SECRET = any(
  `secret|confidential|(?:is|are|stays?|remains?) private|stays? (?:here|with (?:us|me))|between (?:us|you and me)|(?:keep|leave|kept|left)${end}${inSentence(60)}${start}out|${AMONG_US}|geheim|vertraulich|confidentiel\\p{L}*|vertrouwelijk`,
);
/** Whoever it is: so it is no word about somebody else. */
const ANYBODY = any(
  'any(?:one|body)|no(?:body|\\s+one)|every(?:one|body)|any (?:other )?bots?|(?:the |my )?other (?:bots?|ones?)|the others?|the bots|all (?:of them|bots)|niemand\\p{L}*|nadie|personne|nessuno|ninguém|jemand\\p{L}*',
);

/** Before the name of a bot, however it is written: they talk to it or of it. */
const LEADS =
  'ask|tell|have|let|get|give|hand|bot|frag|frage|sag|sage|lass|gib|bitte|demande à|dis à|laisse|pregunta a|dile a|pide a|chiedi a|di a|fai fare a|pergunte a|peça a|diga a|vraag|laat|zeg|geef';
const escaped = (names: readonly string[]): string => names.map((n) => RegExp.escape(n)).join('|');
const botOf = (names: readonly string[]): string =>
  `(?:the\\s+)?(?:${escaped(names)})(?:\\s+bot)?(?![\\p{L}\\p{N}-])`;

/** Patterns with the names of a bot in them, made once for each. */
function once<T>(make: (names: readonly string[]) => T): (names: readonly string[]) => T {
  const made = new Map<string, T>();
  return (names) => {
    const key = names.join('\n');
    const had = made.get(key);
    if (had !== undefined) return had;
    if (made.size > 200) made.clear();
    const fresh = make(names);
    made.set(key, fresh);
    return fresh;
  };
}

const namings = once((names) => {
  const all = escaped(names);
  return {
    led: [
      re(`${start}(?:${LEADS})\\s+(?:the\\s+)?(?=(?:${all})(?![\\p{L}\\p{N}-]))`),
      re(`(?:^|[.!?\\n]\\s*)(?:hey\\s+)?@?(?=(?:${all})\\s*[,:])`),
    ],
    // Inside a sentence a capital tells the name from the word.
    capital: names.map((n) => {
      const name = RegExp.escape(`${n.slice(0, 1).toUpperCase()}${n.slice(1)}`);
      return new RegExp(`(?<![\\p{L}\\p{N}-])${name}(?![\\p{L}\\p{N}-])`, 'gu');
    }),
  };
});
/** Where they speak of the bot, or -1. Many a name is a word as well, as in "research the best price". */
function namedAt(text: string, names: readonly string[]): number {
  const { led, capital } = namings(names);
  const found = led.flatMap((x) => {
    const at = x.exec(text);
    return at === null ? [] : [at.index + at[0].length];
  });
  for (const name of capital)
    for (const { index } of text.matchAll(name))
      if (!/(?:^|[.!?:\n])\s*$/u.test(text.slice(Math.max(0, index - 9), index))) found.push(index);
  return found.length === 0 ? -1 : Math.min(...found);
}
export const namesBot = (text: string, names: readonly string[]): boolean => namedAt(text, names) >= 0;

/** They hold a "not" and refuse nothing: "I don't know which", "don't forget to", "No, ask Research". */
const NO_REFUSAL = new RegExp(
  [
    `${start}(?:i|we)\\s+(?:do|did)(?:n['’]t| not)\\s+(?:know|mind|care|(?:want|need) to (?:hear|know|read|learn))${end}`,
    `${start}(?:(?:do not|don['’]t|never) (?:forget|hesitate|fail)(?: to)?|(?:do not|don['’]t) worry|never mind|not only|why not|why (?:don['’]t|do not) (?:you|we)|if not|not sure|no (?:problem|rush|hurry))${end}`,
    `^\\s*(?:no|nein|non|não|nee)\\s*[,.!–—]`,
    // "My sister stays with me until Sunday."
    `(?<!(?:this|that|it|these|those|all)\\s)${start}stay(?:s|ing)?\\s+(?:here|with (?:me|us))\\s+(?:until|till|tonight|today|tomorrow|overnight|over (?:the|night)|for (?:an?|the|some|\\d+|two|three|dinner|lunch)|(?:this|next) (?:week|weekend|month|evening))${end}`,
  ].join('|'),
  'giu',
);
/** It asks how something is. "Can you …?" and "Do not …, ok?" ask for something. */
const ASKS =
  /^\s*(?:(?:and|but|so|then|ok|okay)[\s,]+)*(?:why|who|whom|what|when|where|which|how|does|did|is|are|was|were|has|had|should|shall|do(?!\s+not|n['’]t)).*\?\s*$/isu;

/** A clause of its own begins between the two: "There is nothing in the fridge, ask …". */
const NEW_CLAUSE = re(
  `(?:[,;:–—]\\s*(?:(?:and|so|then|but|please|just|instead|rather)\\s+)*|${start}(?<!go\\s)(?:and|so|then|but|instead)\\s+(?:please\\s+)?)(?:(?:can|could|would) you\\s+)?(?:${LEADS})\\s+(?:the\\s+)?$`,
);
const PAST = re(
  `${start}(?:(?:did|had|has|have|was|were)(?:n['’]t| not)|(?:i|we|you|he|she|they|it)(?:\\s+(?:have|had)|['’]ve)?\\s+never(?!\\s+(?:want|wish|ever)))${end}`,
);

/** "No news from Research?" */
const FROM_IT = /(?<!\p{L})(?:from|by)\s+(?:the\s+)?$/iu;

/** "Write to Tom: this stays between us." Those are words for somebody else. */
const DICTATED = new RegExp(
  `(?:^|[.!?,;\\n]\\s*)\\s*(?:(?:[Pp]lease|[Aa]nd|[Tt]hen|[Nn]ow|[Bb]itte|[Cc]an you|[Cc]ould you)\\s+)*(?:[Ww]rite|[Tt]ext|[Mm]ail|[Mm]essage|[Aa]nswer|[Rr]eply|[Tt]ell|[Ss]end|[Ss]chreib)(?!\\p{L})[^.!?:\\n]{0,40}\\s(?:\\p{Lu}\\p{Ll}+|(?:my|our|the)\\s+\\p{Ll}+|him|her|them|back)(?:\\s[^.!?:\\n]{0,40})?:\\s`,
  'u',
);
const NOT_ITS = any('(?:none of|not) its (?:business|concern)');

/** In so many words: this bot is to stay out of it. */
const keptOut = once((names) => {
  const bot = botOf(names);
  return [
    `${start}(?:keep|kept|leave|left)\\s+${bot}\\s+${few(3)}(?:away|out|off|alone)${end}`,
    `${start}${bot}\\s+${few(3)}(?:stays?|stayed|staying|keeps?|kept|left)\\s+(?:away|out|off|alone)${end}`,
    `${start}(?:hide|hides|hidden|hiding|withhold|withheld|conceal|protect|shield|secret|private|safe)${end}${inSentence(80)}\\sfrom\\s+${bot}`,
    `${start}(?:keep|kept|keeping)\\s+(?:it|this|that|these|those|all|everything|anything|what|my|our|the fact)${end}${inSentence(80)}\\s(?:away\\s+)?from\\s+${bot}`,
    `${start}(?:any\\p{L}*|every\\p{L}*|all|nobody|no one|whoever|each)\\s+${few(4)}(?:but|except|excluding|other than|apart from|aside from|save)\\s+(?:for\\s+)?${bot}`,
    `${start}(?:except|excluding|instead of|rather than|not|minus)\\s+(?:for\\s+)?(?:(?:asking|telling|letting|having|using|with|to|by)\\s+)?${bot}`,
    `${start}(?:stop|avoid|refrain from|quit|cease|hold off|forbid|prevent|ban|block|spare|no longer|no more|never again)\\s+${few(5)}${bot}`,
    `${start}${bot}\\s+(?:less|as little)${end}`,
    `${start}${bot}\\s+(?:(?:hears?|learns?|reads?|sees?|is told)\\s+(?:nothing|no more|none)|gets?\\s+(?:nothing|no more|none)\\s+(?:of|about|more))${end}`,
    `${start}(?:none of|off limits (?:for|to)|out of bounds for|take)\\s+${bot}(?:['’]s business| off${end}|\\s*(?:$|[.,;:!?]))`,
    `${start}${bot}\\s+(?:no longer|no\\s+(?:${TELL_ELSEWHERE}|debe|puede|tiene))${end}`,
    `${start}${bot}\\s+(?:to\\s+)?(?:stop|forget|ignore|disregard|(?:stay|keep) (?:out|away|off))${end}`,
    `${start}${bot}\\s+(?:has no (?:business|need|right)|knows (?:too much|enough)|(?:should|must|may|is to|gets to)\\s+(?:know|hear|learn)\\s+(?:nothing|less|as little))${end}`,
    `${start}${bot}\\s+(?:(?:to|rather|please|better|must|should|shall|may)\\s+){0,2}(?:not|never|nothing|none)${end}`,
    `${start}${bot}\\s+(?:(?:must|should|need)n['’]t|(?:is|does)(?:n['’]t| not) (?:need )?to|(?:can(?:['’]t|not| not)|could(?:n['’]t| not)) (?:know|hear|learn|be told))${end}`,
    `${start}(?:keep|kept|leave|left)${end}${inSentence(60)}\\sout of\\s${inSentence(40)}${bot}`,
    `${start}(?:forget|ignore|scrap)\\s+(?:that|what|(?:(?:that|what)\\s+)?i(?!\\p{L}))\\s+[^.!?,;:\\n]{0,60}${bot}`,
    `${start}${bot}\\s+(?:has\\s+)?(?:already\\s+)?(?:heard|knows?|known|seen|learnt|learned|read|been told|got)\\s+(?:quite\\s+|more than\\s+|far\\s+)?(?:enough|too much)${end}`,
    `${start}(?:changed my mind|take (?:it|that) back|no (?:reason|need))${end}[^.!?,;:\\n]{0,60}${bot}`,
    // "Frag Research nicht nach …", "Halte Research da raus", "Frag nicht Research".
    `${start}${bot}\\s+${few(3)}(?:${NOT_ELSEWHERE_WORDS}|raus|heraus|fuera|al margen|en dehors|fuori|fora|buiten|erbuiten)${end}`,
    `${start}(?:${NOT_ELSEWHERE_WORDS})\\s+${few(3)}${bot}`,
  ].map(re);
});
const isKeptOut = (s: string, names: readonly string[]): boolean => keptOut(names).some((x) => x.test(s));

const PASS_ON =
  '(?:tell|mention|say|share|reveal|disclose|let on|let (?!me|us)|give (?:it |this |that )?away|bring (?:it |this |that )?up|pass(?!\\p{L})[^.!?\\n]{0,40}(?<!\\p{L})on|talk|speak|discuss|breathe|repeat|leak|hint|refer)';
const GETS_TO_KNOW = '(?:know|hear|learn|told|mentioned?|shared?|find out|discussed)';
const CLAUSE_START = '(?:^|[.!?,;:–—\\n]\\s*)';
/** Said to nobody in particular, and still an order that something is kept: not only that somebody cannot tell. */
const FORBIDS = [
  `(?:${CLAUSE_START}|${start}(?:please|and|but|so|also|just|then|now|on|you)\\s+)(?:do not|don['’]t|never|no longer|stop|avoid)\\s+(?:(?:you|ever|please|again|go and|dare|want|to)\\s+)*${PASS_ON}`,
  `${start}not to ${PASS_ON}`,
  `${start}(?:must|should|may|shall|is|are|need)(?:n['’]t|\\s+not|\\s+never)\\s+(?:(?:to|ever|be|get)\\s+)*${GETS_TO_KNOW}${end}`,
  `${start}(?:nobody|no one|no bot|none of (?:them|the bots))\\s+(?:else\\s+)?(?:must|should|may|shall|can|needs to|has to|gets to|is (?:to|allowed to))\\s+(?:(?:ever|be|get)\\s+)*(?:see|${GETS_TO_KNOW})${end}`,
  `${start}(?:make sure|ensure|see to it|take care|careful)${end}${inSentence(30)}${start}(?:nobody|no one|no bot|not?)${end}${inSentence(30)}${start}(?:hears?|knows?|learns?|finds? out|told)${end}`,
  `${start}(?:nobody|no one)['’]s business${end}`,
  `${start}(?:i|we)\\s+(?:do not|don['’]t|never)\\s+want${end}${inSentence(60)}${start}(?:to tell|to share|${GETS_TO_KNOW})${end}`,
  `${start}(?:rather|prefer|wish)${end}${inSentence(40)}${start}(?:didn['’]t|did not|not)\\s+${few(2)}(?:${PASS_ON}|${GETS_TO_KNOW})`,
  `${start}without\\s+(?:telling|mentioning|saying|revealing|sharing)${end}`,
  `${CLAUSE_START}(?:please\\s+)?(?:not a word|nothing|no word|no mention)\\s+(?:of|about|on)${end}`,
  `${CLAUSE_START}(?:bitte\\s+|por favor,?\\s+)?(?:(?:${NOT_ELSEWHERE_WORDS}|no)\\s+(?:[\\p{L}'’]+\\s+)?(?:${TELL_ELSEWHERE})|(?:${TELL_ELSEWHERE})\\s+${few(4)}(?:${NOT_ELSEWHERE_WORDS}))${end}`,
  `${start}(?:niemand|keiner|nadie|personne|nessuno|ninguém)\\s+${few(5)}(?:${TELL_ELSEWHERE})${end}`,
].map((x) => re(x));
/** "Don't tell Ines", "say nothing to my wife": a matter between people, and no bot is meant. */
const TO_SOMEBODY = new RegExp(
  `${start}(?:[Tt]ell|[Tt]elling|[Ii]nform|[Ll]et|(?:it|this|that|anything|nothing|word|mention|speak|talk|say)\\s+to|(?:[Ss]hare|[Dd]iscuss)(?!\\p{L})[^.!?\\n]{0,40}\\swith)\\s+(?:\\p{Lu}\\p{Ll}+|(?:my|our|your|his|her|their|the)\\s+(?!(?:others?|bots?|rest|team|lower|upper|back)${end}|(?:\\p{L}+\\s+){1,2}bots?${end})\\p{Ll}+)`,
  'u',
);

/** The same as an order of its own beside the name of a bot: "Have … book a table, but don't tell Ines". */
const NOT_TO_SOMEBODY = new RegExp(
  `(?:${start}(?:[Dd]o not|[Nn]ot|[Nn]ever|[Ww]ithout)|n['’]t)\\s+(?:(?:ever|please|to|you|say|mention|anything|a|it|this|that)\\s+)*${TO_SOMEBODY.source}|${start}(?:[Ss]ag|[Ee]rzähl)\\p{L}*\\s+\\p{Lu}\\p{Ll}+\\s+(?:\\p{L}+\\s+){0,3}(?:nichts?|nie)${end}`,
  'u',
);
/** Without it, where no bot and nobody else is meant by it. */
function withoutPeople(s: string, bots: readonly Named[]): string {
  const found = NOT_TO_SOMEBODY.exec(s);
  if (found === null || !bots.some(({ names }) => isIn(s.slice(0, found.index), names))) return s;
  const rest = s.slice(found.index);
  return ANYBODY.test(rest) || bots.some(({ names }) => namesBot(rest, names) || isIn(rest, names))
    ? s
    : `${s.slice(0, found.index)} ${rest.slice(found[0].length)}`;
}
const isIn = (text: string, names: readonly string[]): boolean =>
  names.some((n) => text.toLowerCase().includes(n.toLowerCase()));

/**
 * What a message of the owner keeps back, and from whom. A bot that it names has it kept from it in every chat. A refusal
 * that names nobody counts for every bot, and beyond its chat only when it is plainly an order to keep something.
 */
export function heldBack(text: string, bots: readonly Named[]): Held[] {
  const held = new Map<string | null, boolean>();
  const add = (bot: string | null, everywhere: boolean): void => {
    held.set(bot, everywhere || held.get(bot) === true);
  };
  for (const given of sentencesOf(text)) {
    const dictated = DICTATED.exec(given);
    if (
      dictated !== null &&
      !bots.some(({ names }) => isIn(given.slice(0, dictated.index + dictated[0].length), names))
    )
      continue;
    const s = withoutPeople(given.replace(NO_REFUSAL, ' '), bots);
    const isQuestion = ASKS.test(given);
    const not = NOT.exec(s);
    const rest = not === null ? '' : s.slice(not.index);
    const isForbidden = FORBIDS.some((x) => x.test(s));
    const isTold =
      isForbidden || (not !== null && TELL.test(rest)) || (NOT_ELSEWHERE.test(s) && TELL.test(s));
    let [isNamed, isOnlyThem] = [false, false];
    for (const { slug, names } of bots) {
      const at = namedAt(s, names);
      const isOut = isKeptOut(s, names) || (at >= 0 && NOT_ITS.test(s));
      if (!isOut && at < 0) continue;
      isNamed = true;
      if (isOut) {
        isOnlyThem = !ANYBODY.test(s);
        add(slug, !isQuestion);
        continue;
      }
      const between = not === null || at < not.index ? '' : s.slice(not.index, at);
      if (NEW_CLAUSE.test(between)) continue;
      if (isTold || between !== '')
        add(
          slug,
          !isQuestion && (isForbidden || (between !== '' && !PAST.test(s) && !FROM_IT.test(between))),
        );
    }
    // "Keep Research out of it" says nothing of the others.
    const isSecret = SECRET.test(isOnlyThem ? s.replace(OUT_OF_IT, ' ') : s);
    if (isSecret || ((isTold || MAYBE_SECRET.test(s)) && (!isNamed || ANYBODY.test(s)))) {
      const isMeant = ANYBODY.test(s) || !TO_SOMEBODY.test(s);
      add(null, !isQuestion && isMeant && (isSecret || isForbidden));
    }
  }
  return [...held].map(([bot, everywhere]) => ({ bot, everywhere }));
}
/** Whether something in it is to be kept from that bot, so that it is no order to it. */
export const holdsBack = (text: string, names: readonly string[]): boolean =>
  heldBack(text, [{ slug: '', names }]).length > 0;

const POLITE =
  "(?:(?:please|do|and|so|then|ok|okay|hey|hi|now|also|just|first|next|yes|yeah|sure|great|good|thanks|right|well|actually|instead|later|today|tomorrow|tonight|again|kindly|bitte|und|dann|ja|por favor|y|et|s['’]il te plaît|per favore|en|graag|alsjeblieft)[\\s,]+){0,5}";
/** Where an order can begin. "My wife told Research" has none, and neither has "I will ask Research". */
const CLAUSE = `(?:^\\s*|[,;:–—]\\s+|\\s-\\s|${start}(?:and|then|so|but|und|dann|y|e|et|luego|puis|poi|en|dan)\\s+)${POLITE}`;
const WISH = `(?:(?:can|could|will) (?:you|we)\\s+|would you\\s+(?!let${end})|(?:i['’]d|i would) (?:like|love|want) (?:you )?to\\s+|i (?:want|need) (?:you )?to\\s+(?=have|let|get)|i (?:want|need) you to\\s+|you (?:can|may|should|might want to)\\s+|it['’]s (?:fine|ok|okay|all right) to\\s+|(?:go ahead and|feel free to|remember to|be sure to|make sure (?:to|you)|let['’]s)\\s+)`;
const LEAD =
  '(?:ask|tell|have|let|get|give|hand|send|show|use|allow|frag|frage|sag|sage|lass|gib|bitte|demande à|dis à|laisse|pregunta a|dile a|pide a|deja que|chiedi a|di a|fai fare a|lascia che|pergunte a|peça a|diga a|deixe|vraag|laat|zeg|geef)';
const TO_LEAD =
  '(?:give|hand|send|pass|forward|show|leave|take|bring|assign|delegate|share|put|gib|schick|übergib|envía|manda|envoie|invia|envie|stuur|geef)';
/** What a bot is asked to do, so that "Can Research be trusted?" is no request. */
const WORK =
  '(?:find|look|check|search|compare|write|draft|book|plan|collect|make|get|give|help|sort|summari[sz]e|research|dig|prepare|pick|choose|list|order|send|answer|reply|call|ask|explain|figure|suggest|recommend|calculate|schedule|set|run|track|watch|gather|review|take (?:the|this|that|care|over|on|up)|go (?:through|over)|see (?:if|whether|what|which|how))';
/** Behind the name these send it nowhere. */
const NO_WORK = `(?!\\s+(?:to\\s+)?(?:(?:${NOT_ELSEWHERE_WORDS}|not|never|nothing|rather|stop|forget|ignore|disregard|wait|rest|stay|leave|quit|already|have|be|been|was|were|is|has|had)${end}|see${end}(?!\\s+(?:if|whether))[^.!?\\n]*\\?)|['’]s${end})`;
/** Somebody else says it, or it holds only once something has happened. */
const REPORTED =
  /(?<!(?:^|\P{L})(?:i|as i|i have|i've|i already) )(?<!\p{L})(?:said|says|saying|thinks|thought|wrote|writes|wondered|joked|dreamt|dreamed|suggested|claims|reads)(?!\p{L})|(?<!\p{L})(?:told|asked) (?:me|us)(?!\p{L})/iu;
const CONDITION =
  /^\s*(?:(?:and|but|so|then|only)\s+)*(?:if i|if we|unless|until|in case|once i|when i (?:say|tell|ask|give)|suppose|imagine|what if|before (?:i|you|we)|maybe|perhaps)(?!\p{L})/iu;
/** They want to be asked, whatever else the message says. */
const ASK_FIRST =
  /(?<!\p{L})(?:(?:check|confirm|clear (?:it|this|that)|agree (?:it|this|that)) with me|(?:ask|tell) me (?:first|before)|wait (?:for (?:me|my)|until i)|not yet|let me (?:think|decide)|need my (?:ok|okay|yes)|before you (?:do|ask|tell|have|let|send|give))(?!\p{L})/iu;
const QUOTED = /["“„«][^"“”„«»]*["”“»]/gu;
/** Words that make a vocative of nothing: "Research, by the way, …". */
const NO_VOCATIVE =
  '(?!(?:which|who|whose|that|by|in|as|on|like|however|though|and|or|is|was|has|had)(?!\\p{L}))';

/** "… apart from my back", "… and leave out my back": what is excepted was not ordered. */
const EXCEPTED =
  /(?<!\p{L})(?:(?:(?:apart|aside) from|except(?: for)?|excluding|other than|instead of|rather than|but not|without|minus|not(?: about| for| with)?|nothing (?:about|of|on))\s+(?:(?:mentioning|telling|saying|naming|any mention of)\s+)?(?:my|our|the fact|that i|it|this|that)|(?:leave|leaving|left|keep|keeping|kept)(?!\p{L})[^.!?\n]{0,60}(?<!\p{L})(?:out|away|off|aside)|(?:leave|skip|omit|drop) (?:out |away )?(?:my|our)|(?:skip|omit|leave out) the|excepted|excluded|unsaid|off the record|off limits|none of (?:its|their|his|her) (?:business|concern))(?!\p{L})/iu;

const sendings = once((names) => {
  const bot = botOf(names);
  const wish = `${CLAUSE}${WISH}${POLITE}`;
  const wished = [
    `${wish}${LEAD}\\s+(?:(?:it|this|that) to\\s+)?${bot}${NO_WORK}`,
    `${wish}${TO_LEAD}${end}${inSentence(80)}\\s(?:to|with)\\s+${bot}`,
    `${CLAUSE}(?:kannst|könntest|würdest) du\\s+(?:bitte\\s+)?${bot}`,
    `${CLAUSE}(?:(?:puedes|podrías) (?:preguntarle|pedirle|decirle) a|(?:tu peux|peux-tu|pourrais-tu) (?:demander|dire) à|(?:puoi|potresti) (?:chiedere|dire) a|(?:pode|podes|poderia) (?:perguntar|pedir|dizer) ao?|(?:kun|kan|wil) je(?: aan)?)\\s+${bot}`,
    `^${POLITE}@?${bot}\\s*[,:]\\s*${NO_VOCATIVE}\\S`,
    `${CLAUSE}(?:can|could|will|would)\\s+${bot}\\s+(?:please\\s+|also\\s+)*${WORK}${end}`,
  ];
  const told = [
    `${CLAUSE}${LEAD}\\s+${bot}${NO_WORK}`,
    `${CLAUSE}(?:put ${bot} on|(?:work|team up|check|speak|talk) with ${bot})${end}`,
    `${CLAUSE}${TO_LEAD}${end}${inSentence(80)}\\s(?:to|with|an|a|à|aan)\\s+${bot}`,
    `${CLAUSE}(?:i['’]d|i would|i|we)\\s+(?:like|want|need)\\s+${bot}\\s+to\\s+(?:please\\s+|also\\s+)*${WORK}${end}`,
    `${CLAUSE}${bot}\\s+(?:should|shall|can|could|must|may|is to|needs? to|has to)\\s+(?:please\\s+|also\\s+|now\\s+)*${WORK}${end}`,
    `${CLAUSE}${bot}\\s+(?:may|is allowed to)\\s+(?:know|hear|see|be told|read)${end}`,
    `${CLAUSE}${bot}\\s+(?:soll|sollte|darf|kann|debe|debería|puede|doit|devrait|peut|deve|dovrebbe|può|pode|moet|mag|kan)${end}`,
    `^${POLITE}(?:@${bot}\\s|${bot}\\s+(?:please\\s+)?${WORK}${end})`,
  ];
  // "Find me stretches, Research."
  const atEnd = `^(?!\\s*(?:i|we|he|she|they|it|my|our|the|thanks|thank|that|this)${end}).*,\\s*${bot}\\s*[.!]*$`;
  return { wish: re(wish), wished: wished.map(re), told: [...told, atEnd].map(re) };
});
/** No order is as long as this. */
const LONGEST = 1000;

/** Whether this sentence sends that bot to work, or gives it something. To speak of both is not enough. */
export function sends(sentence: string, names: readonly string[]): boolean {
  if (sentence.length > LONGEST) return false;
  const s = sentence.replace(QUOTED, '""').replace(NO_REFUSAL, ' ').trim();
  if (REPORTED.test(s) || CONDITION.test(s)) return false;
  const { wish, wished, told } = sendings(names);
  if (!/\?\s*$/.test(s)) return [...wished, ...told].some((x) => x.test(s));
  return (!TELL.test(s) || wish.test(s)) && wished.some((x) => x.test(s));
}

/**
 * What the owner says of the matter in a message that sends that bot to work: all but the sentences that only ask or only
 * speak of the bot. Null when it sends it nowhere, or when they want to be asked first.
 */
export function orderIn(text: string, names: readonly string[]): string | null {
  const sentences = sentencesOf(text);
  if (ASK_FIRST.test(text) || EXCEPTED.test(text) || !sentences.some((s) => sends(s, names))) return null;
  return sentences.filter((s) => sends(s, names) || !namesBot(s, names)).join('');
}
