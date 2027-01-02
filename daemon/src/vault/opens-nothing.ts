import { cueOf, isPasswordWord } from './cues.ts';
import { isInDate, isMoment } from './moment.ts';
import { type Token, bare, hasDigit, tokens, wordSet } from './text.ts';

/*
 * What has a number or a name of its own and opens nothing: a gate at an airport, a colour, a product, a meeting, a car, a
 * network, a place, a year, a speed, a saying. The word for it stands in the same clause, and no word for a secret stands
 * between the two. These lists take from what is found and add nothing (L80b, rule 26a).
 */

interface Place {
  start: number;
  end: number;
}
interface Thing {
  /** The words right before the value, to their end. */
  before?: RegExp;
  /** The words right behind it. */
  after?: RegExp;
  value: RegExp;
  /** What the message has to speak of as well. */
  about?: RegExp;
  /** Only where nothing in the message is a word for a secret or a lock. */
  alone?: true;
}

/** Between the word for a thing and its number: "is", "number", "code". */
const TO = String.raw`(?:[\s:#]+(?:is|was|has|the|a|of|for|number|no|nr|id|code)){0,4}[\s:#]*$`;
const NUMBER = /^#?[A-Z\d][A-Z\d /.-]*$/;
const words = (list: string): RegExp => new RegExp(String.raw`(?<![\p{L}\d])(?:${list})${TO}`, 'iu');

const THINGS: readonly Thing[] = [
  {
    before: words('gates?|terminal'),
    value: /^[A-Z]?\d{1,3}[A-Z]?$/,
    about: /(?<!\p{L})(?:flights?|fly|flies|boarding|airport|plane|terminal)(?!\p{L})/iu,
  },
  {
    before: words('ral|pantone|ncs|paint|colou?r|shade'),
    value: NUMBER,
  },
  {
    before: words('product(?: code| id| number)?|sku|article|item|model'),
    value: NUMBER,
  },
  {
    before: words('(?:meeting|webinar|conference|zoom|teams|call)[ -]?(?:id|number)'),
    value: /^[\d\s-]{6,}$/,
  },
  {
    before: words('plates?|registration'),
    value: /^[A-Z\d]{1,4}(?:[ -]?[A-Z\d]{1,4}){1,3}$/,
  },
  {
    before: words('post ?codes?|zip(?: code)?|postal code'),
    value: /^[A-Z\d]{2,5}(?:[ -][A-Z\d]{2,4})?$/,
  },
  {
    before: words('rooms?|suite|seats?'),
    value: /^[A-Z]?\d{1,4}[A-Z]?$/,
    alone: true,
  },
  {
    // "Type in 1987" is none.
    before: /(?<!\p{L})(?:(?<!(?:type|punch|key|put|tap|dial|enter|go|get|let)\p{L}*\s+)in|since|from)\s+$/iu,
    value: /^(?:1[89]|20)\d\d$/,
  },
  {
    // "Juniper and then the year 1987": it goes on with the value.
    before: /(?<!\p{L})(?<!(?:then|plus|with|followed by)\s+(?:the\s+)?)year\s+$/iu,
    value: /^(?:1[89]|20)\d\d$/,
  },
  {
    after: /^\s+(?:born|built)(?!\p{L})/iu,
    value: /^(?:1[89]|20)\d\d$/,
  },
  {
    before: /(?<!\p{L})(?:speed|limit)(?!\p{L})[^.,;!?\n]{0,40}$/iu,
    value: /^\d{2,4}$/,
  },
  { after: /^\s*(?:km\/h|kmh|mph|mbit\p{L}*|mbps|gbit\p{L}*)(?!\p{L})/iu, value: /^\d{2,4}$/ },
  {
    // "The insurance number to ring is …"
    before: /(?<!\p{L})(?:ring|call|phone|dial|reach)(?!\p{L})[^.,;!?\n]{0,50}$/iu,
    // "To unlock the phone use 4829104": a number to ring has its area before it.
    // Figures said one by one are a code.
    value:
      /^(?!\d(?:[ .-]\d)+$)(?:\+|\(|0)(?:[\s()/.-]*\d){8,}$|^(?:1[ .-])?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}$/,
  },
];

/** "The wifi is called Heron Loft 44": what a network is called stands on its box for everybody. */
const NAME_OF_A_NETWORK =
  /(?<!\p{L})(?:wi-?fi|wlan|network|hotspot|router)(?!\p{L})[^.,;!?\n]{0,30}(?<!\p{L})(?:(?:is )?(?:called|named)|name is|ssid(?: is)?)[:\s]+(?:\p{L}[\p{L}\d]*\s+){0,3}$/iu;
/** "As my gran says, …" */
const A_SAYING =
  /(?<!\p{L})(?:as|like)(?: \p{L}+){0,3} (?:says?|said|used to say)(?: \p{L}+)?[,:]?\s*["“„«]?$/iu;

const clauseBefore = (text: string, at: number): string =>
  text
    .slice(Math.max(0, at - 120), at)
    .split(/[.!?;]\s|\n/)
    .at(-1) ?? '';
/** A word for something that lets somebody in, or for a lock. */
const namesSecret = (said: string): boolean =>
  tokens(said).some((t) => {
    const word = bare(t.text);
    return cueOf(word) !== undefined && !SAYS_LITTLE.test(word);
  });
const SAYS_LITTLE = /^(?:id|codes?|insurance|licen[cs]e|passport|wi-?fi|wlan|hotspot)$/;
/** "Gate code B44", "the code for the wifi" */
const saysCode = (said: string): boolean => /(?<!\p{L})(?:codes?|pin)\s*(?:is|:)?\s*$/iu.test(said);

/** "2210 7731" of "meeting id 884 2210 7731", and "Meeting-ID 884 2210 7731": the number, and all of it. */
function wholeNumber(text: string, p: Place): Place {
  const said = text.slice(p.start, p.end).split(/(?<=\s)(?=\S)/);
  const first = said.findIndex((word) => !/\p{Ll}/u.test(word));
  const start = p.start + said.slice(0, Math.max(0, first)).join('').length;
  const lead =
    /(?<![\p{L}\d-])(?:(?!PIN|PUK|TAN|WPA|KEY)[A-Z\d]{1,4}[ -])+$/u.exec(text.slice(0, start))?.[0].length ??
    0;
  const rest = /^(?:[ -][A-Z\d]{2,4})+(?![\p{L}\d])/u.exec(text.slice(p.end))?.[0].length ?? 0;
  return { start: start - lead, end: p.end + rest };
}
/** "The alarm of the paint shop is 7016": the number is of the lock, and the thing only says where that is. */
const isOfALock = (lead: string, between: string): boolean => {
  const own = lead.split(',').at(-1) ?? '';
  return /\sis\s*$/iu.test(between) && /\s(?:of|for|at|by)\s/iu.test(own) && namesSecret(own);
};

/** Whether what stands there has a name or a number of its own that lets nobody in. */
export function opensNothing(text: string, p: Place): boolean {
  if (isThingAt(text, p)) return true;
  const whole = wholeNumber(text, p);
  return (whole.start !== p.start || whole.end !== p.end) && isThingAt(text, whole);
}
function isThingAt(text: string, p: Place): boolean {
  const value = text.slice(p.start, p.end).replace(/[.,;:!?]+$/, '');
  const [lead, rest] = [clauseBefore(text, p.start), text.slice(p.end, p.end + 60)];
  if (NAME_OF_A_NETWORK.test(lead) && !namesSecret(lead)) return true;
  if (!hasDigit(value)) return A_SAYING.test(lead) && !tokens(text).some((t) => isPasswordWord(bare(t.text)));
  return THINGS.some(({ before, after, value: form, about, alone }) => {
    if (!form.test(value) || (about !== undefined && !about.test(text))) return false;
    if (alone === true && (namesSecret(text) || /(?<!\p{L})\p{L}*(?:code|pin)s?(?!\p{L})/iu.test(text)))
      return false;
    if (after !== undefined) return after.test(rest) && !namesSecret(lead) && !saysCode(lead);
    const m = before?.exec(lead);
    if (m === undefined || m === null) return false;
    const between = lead.slice(m.index);
    if (isOfALock(lead.slice(0, m.index), between)) return false;
    const isItsCode = /^(?:product|post|zip|postal|sku)/iu.test(between);
    return !namesSecret(between.replace(/^\S+/, '')) && (isItsCode || !saysCode(between));
  });
}

const THE = wordSet('the a an my our');
/**
 * "…, connect the tablet", "…, valid until March 2027": beside a value that is known these are the rest of the sentence.
 * What the words before it lead on to ("the other one is feed the cat") can be a value.
 */
export function isBeside(text: string, p: Place, known: readonly Place[], list: readonly Token[]): boolean {
  if (!known.some((k) => k.end <= p.start)) return false;
  const value = text.slice(p.start, p.end);
  if (isMoment(value, text) || isInDate(text, p)) return true;
  if (hasDigit(value) || !/[,.;!?]\s*$/.test(text.slice(0, p.start))) return false;
  const own = list.filter((t) => t.start >= p.start && t.end <= p.end + 1).map((t) => bare(t.text));
  return own.length >= 3 && own.slice(1, 3).some((w) => THE.has(w));
}

/** How a gate, a door or a safe looks or stands. Nothing here is in doubt: "Heron" can be a colour of paint and is no such word. */
const LOOKS = wordSet(
  'red green blue yellow white black grey gray brown orange purple pink silver gold golden beige cream turquoise navy',
  'dark light pale bright deep dull shiny matte plain rusty rusted dirty clean dusty muddy wet dry icy frozen old new',
  'wooden metal steel iron glass plastic heavy big small tall high low wide narrow loose stiff stuck jammed bent broken',
  'cracked damaged fixed repaired open opened closed shut locked unlocked ajar empty full noisy loud quiet painted',
);
/** What can stand between "is" and such a word. */
const HOW_MUCH = wordSet(
  'a bit now still already again always very quite rather really so too all almost and',
);
const IS_SO = /^(?:is|was|are|were|looks|looked|stays|stayed|got|gets)$/;
/** The sentence ends there, or goes on with something else than the rest of a name. */
const ENDS_THERE =
  /^["'”’)]*\s*(?:$|[.,;:!?…)–—-]|\n|(?:and|but|or|so|as|because|since|when|while|with|on|in|at|from|by|after|again|today|now)(?!\p{L}))/iu;
/** "The magic word", "the phrase for the gate" */
const A_WORD_FOR_IT = /^(?:words?|phrases?|slogan|magic)$/;
const isCodeWord = (word: string): boolean => {
  const c = cueOf(word);
  return (
    isPasswordWord(word) ||
    A_WORD_FOR_IT.test(word) ||
    (c !== undefined && c.place !== true && c.linked !== true)
  );
};

/**
 * "The gate is dark green" says what the gate looks like. It is no code as long as nothing in the message, or in the one
 * before it, is a word like "code". "The lockbox is heron" and "the gate code is green" are what they were.
 */
export function isHowItLooks(text: string, p: Place, list: readonly Token[], before = ''): boolean {
  const own = list.filter((t) => t.start >= p.start && t.end <= p.end + 1).map((t) => bare(t.text));
  const isLook = (word: string): boolean => LOOKS.has(word) || HOW_MUCH.has(word);
  if (!own.some((w) => LOOKS.has(w)) || !own.every(isLook)) return false;
  if (!ENDS_THERE.test(text.slice(p.end))) return false;
  const said = list.filter((t) => t.end <= p.start).map((t) => bare(t.text));
  const is = said.findLastIndex((word) => !isLook(word));
  const thing = cueOf(said[is - 1] ?? '');
  if (!IS_SO.test(said[is] ?? '') || thing?.place !== true || thing.linked === true) return false;
  return ![...list, ...tokens(before)].some((t) => isCodeWord(bare(t.text)));
}
