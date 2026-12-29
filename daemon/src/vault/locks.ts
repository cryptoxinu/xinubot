import {
  type Cue,
  ANOTHER_NUMBER,
  BEFORE_A_TIME,
  OPENS,
  OTHER_AFTER,
  OTHER_BEFORE,
  OTHER_BETWEEN,
  UNIT,
  cueOf,
} from './cues.ts';
import { isSign } from './figures.ts';
import type { Found } from './kinds.ts';
import {
  type Token,
  bare,
  endsClause,
  endsMark,
  hasDigit,
  isNumber,
  isOdd,
  onlyNumber,
  span,
  trim,
  trimmed,
  wordSet,
} from './text.ts';

const at = (list: readonly Token[], i: number): string => bare(list[i]?.text ?? '');
const digits = (s: string): string => s.replace(/\D/g, '');

/** "7:30", "18h15", "1200x800": no lock takes it. */
export const isClockOrSize = (raw: string): boolean =>
  /^(?:\d{1,2}[:h]\d{2}(?:[ap]m|h)?|\d+x\d+\p{L}*)$/iu.test(trim(raw));
/** Four figures that can be the time of a day: "0730", "1800", "630". */
export const isTimeLike = (raw: string): boolean => /^(?:[01]?\d|2[0-3])[0-5]\d[?!]*$/.test(trim(raw));

const PRESS =
  /^(?:types?|enters?|press(?:es)?|punch(?:es)?|dials?|uses?|taps?|key|put|hit|tippe?|drück(?:e|en)?|gib|nimm|marca|pulsa|teclea|usa|tapez|tape|composez|digita|premi)$/;
/** "Punch in 4471": here the word before the number belongs to the verb. */
const isPressed = (list: readonly Token[], i: number): boolean =>
  at(list, i - 1) === 'in' && PRESS.test(at(list, i - 2));

const NO_COUNT = wordSet(
  'thanks always this unless perhaps sometimes besides guys folks boys girls yours ours hers theirs does plus',
  'pals',
);
/** "1200 visitors", "4 bolts": what comes after the number is counted. */
const isCounted = (word: string): boolean => /^\p{Ll}{3,}[^\P{L}su]s$/u.test(word) && !NO_COUNT.has(word);

const PERIOD =
  /^(?:month|year|week|day|night|hour|monat|jahr|woche|tag|mes|año|semana|mois|an|semaine|mese|anno|settimana|mês|ano|maand|jaar)$/;
const STREET = /^(?:street|st|road|rd|avenue|ave|drive|lane|boulevard|blvd|way)$/;
/** The number from `from` to `to` is a size, a sum or a time. */
export function isMeasure(list: readonly Token[], from: number, to: number, cue?: Cue): boolean {
  const next = endsMark(list[to]!) ? '' : at(list, to + 1);
  // "Alarm off is 2468 pound": the sign of a keypad, where "pounds" would be a weight or a sum.
  if (cue?.kind === 'code' && next === 'pound') return false;
  if (next !== '' && /^(?:an?|per|pro|im|al|par|por|por)$/.test(next) && PERIOD.test(at(list, to + 2)))
    return true;
  // "6218, second floor": behind a comma nothing is counted.
  if (UNIT.test(next) || (cue?.place === true && isCounted(next))) return true;
  // "6613 Main Street"
  if ([2, 3].some((k) => STREET.test(at(list, to + k))) && /^\p{Lu}/u.test(list[to + 1]?.text ?? ''))
    return true;
  return BEFORE_A_TIME.test(at(list, from - 1)) && !isPressed(list, from);
}

/** Words of when a thing is open, and of what it costs or holds. */
const HOURS =
  /^(?:open|opens|opened|close[sd]?|shuts?|went|rang|rings|geöffnet|offen|abierta|ouverte?|aperto|aperta)$/;
export const COSTS =
  /^(?:worth|costs?|charged?|charges|quoted|holds?|weighs?|paid|fits?|seats?|kostet|wiegt|cuesta|costó|coûte|pesa|costa|costs)$/;
/** "For under 260", "about 1500": what a thing may cost, or how much of it there is. */
export const OF_A_PRICE =
  /^(?:under|over|below|above|than|about|around|roughly|nearly|almost|least|most|max|maximum|costs?|pay|paid|worth|budget)$/;
const PREPOSITION =
  /^(?:in|on|under|behind|near|next|inside|outside|beside|opposite|auf|unter|hinter|neben)$/;
const UP_TO = /^(?:to|until|till|through|-|–|bis|à|a|al|alle|às)$/;
const CHANGED =
  /^(?:chang(?:e|ed|es)|switch(?:ed)?|moved|reset|updated?|von|geändert|cambió|cambiado|changé|cambiato)$/;

/**
 * The number at `i` tells something else about the lock at `cue`: when it opens, where it is, what it costs. `linked`
 * is whether a word such as "is" stands between the two.
 */
export function isAboutTheLock(list: readonly Token[], cue: number, i: number, linked: boolean): boolean {
  const between = list.slice(cue + 1, i).map((t) => bare(t.text));
  if (between.some((w) => COSTS.test(w)) || (isNewThing(list, cue) && !/:$/.test(list[cue]!.text)))
    return true;
  if (PRICED.test(at(list, i + 1)) || OF_A_PRICE.test(between.at(-1) ?? '')) return true;
  // "Door number 114": the name of the door.
  if (/^(?:number|no|nr|nummer|número)$/.test(between.at(-1) ?? '') && between.length === 1) return true;
  const changed = list.slice(Math.max(0, cue - 8), i).some((t) => CHANGED.test(bare(t.text)));
  // "La puerta es de 1998." "Changed from 4471 to 5582" gives two codes.
  if (!changed && /^(?:de|di|from|aus)$/.test(between.at(-1) ?? '')) return true;
  // "Gate 4471 is closed": the number is the name of the gate.
  if (!linked && between.length === 0 && /^(?:is|was|has|ist|war)$/.test(at(list, i + 1))) return true;
  const raw = list[i]!.text;
  if (!isTimeLike(raw)) return false;
  // "We meet at the gate, 1530", "the gate closes 2200". "Alarm 1234" stands side by side.
  if (!linked && (between.length > 0 || endsMark(list[cue]!))) return true;
  if (between.some((w) => HOURS.test(w)) && !/^(?:with|to|mit|con|avec|com|met)$/.test(between.at(-1) ?? ''))
    return true;
  const hours = UP_TO.test(at(list, i + 1)) || list[i + 1]?.text === '-' || list[i + 1]?.text === '–';
  if (hours && !changed && isTimeLike(list[i + 2]?.text ?? '')) return true;
  return isWakeUp(list, cue, between);
}

/** "Plus tax", "2400 installed". */
const PRICED =
  /^(?:plus|incl|including|installed|each|fitted|delivered|inkl|zzgl|netto|brutto|installiert|más|instalada?|ttc|ht)$/;
/** "A new garage door is 1500", "new gate, 2400": what is bought has a price. What one has is "the" or "my" lock. */
function isNewThing(list: readonly Token[], cue: number): boolean {
  let from = cue;
  while (from > 0 && cue - from < 4 && !endsMark(list[from - 1]!)) from--;
  const lead = list.slice(from, cue).map((t) => bare(t.text));
  if (
    lead.some((w) =>
      /^(?:the|my|our|your|his|her|their|der|die|das|den|dem|mein|unser|el|la|mi|le|il)$/.test(w),
    )
  )
    return false;
  return lead.some((w) =>
    /^(?:an?|another|new|ein|eine|einen|neue[rsn]?|una?|nuev[oa]|une|nouve(?:au|lle)|nuov[oa]|nov[oa]|een|nieuwe?)$/.test(
      w,
    ),
  );
}

/** "Set my alarm to 630" is a wish for a clock. "I set the alarm to 1234" is the code of a house. */
function isWakeUp(list: readonly Token[], cue: number, between: readonly string[]): boolean {
  if (!/^alarms?$/.test(at(list, cue))) return false;
  const lead = list.slice(Math.max(0, cue - 3), cue).map((t) => bare(t.text));
  const set = lead.findIndex((w) => /^(?:set|move|change|put|snooze)$/.test(w));
  if (/^(?:my|an|another)$/.test(lead.at(-1) ?? '')) return set >= 0 || between.includes('set');
  return set >= 0 && !/^(?:i|we|they|he|she|i've|we've)$/.test(at(list, cue - lead.length + set - 1));
}

/** After "the safe is" a place can follow instead of the code: "in room 4471", "under desk 12". */
export const saysWhere = (list: readonly Token[], i: number): boolean =>
  PREPOSITION.test(at(list, i)) && !isNumber(list[i + 1]?.text ?? '');
/** "Room 4471", "channel 4471": the number belongs to the word before it. */
export const isNumberOfAnother = (list: readonly Token[], i: number): boolean =>
  ANOTHER_NUMBER.has(at(list, i - 1));

/** "12 - 34 - 56", "12, 34, 56": the turns of a dial. The place of the last one. */
export function dialAt(list: readonly Token[], from: number): number | undefined {
  const isTurn = (i: number): boolean => /^\d{1,2}[,.;?!]?$/.test(list[i]?.text ?? '');
  if (!isTurn(from)) return undefined;
  let [last, turns] = [from, 1];
  while (!endsClause(list[last]!)) {
    const next = /^[-–/]$/.test(list[last + 1]?.text ?? '') ? last + 2 : last + 1;
    if (!isTurn(next)) break;
    last = next;
    turns++;
  }
  return turns >= 3 ? last : undefined;
}

const BESIDE = wordSet(
  'to or and not now then it was is the old new instead of previously used be before formerly nicht statt auf zu ist',
  'war und oder a en no y o era ahora por à et ou pas était e non ora',
  '',
);
/** "Changed from 4471 to 5582", "5582, not 4471": the other code of the same lock, just as long. */
export function others(list: readonly Token[], from: number, first: Token): Token[] {
  if (first.end > list[from]!.end || !isNumber(list[from]!.text)) return [];
  const long = digits(list[from]!.text).length;
  const out: Token[] = [];
  let gap = 0;
  for (let i = from + 1; i < list.length && gap <= 5; i++) {
    const t = list[i]!;
    if (isNumber(t.text)) {
      if (gap === 0 || digits(t.text).length !== long || isMeasure(list, i, i)) break;
      out.push(trimmed(t));
      gap = 0;
    } else if (BESIDE.has(bare(t.text))) gap++;
    else break;
    if (endsClause(t)) break;
  }
  return out;
}

const ROOM =
  /^(?:house|office|building|flat|apartment|gym|pool|basement|cabin|workshop|lobby|haus|büro|casa|oficina|bureau|maison|ufficio)$/;
const isLock = (w: string): boolean => cueOf(w)?.kind === 'code';
const IS = /^(?:is|was|ist|es|est|è|é|=)$/;
/** What can stand between "4471 is" and the name of the lock. */
const LEADS_TO = wordSet(
  'the a my our your his her their for to of front back main side new old current correct right der die das den dem für',
  'zum zur unser mein el la los las del de para mi nuestra le les du pour mon notre il lo per mia code pin',
);
const MOST_DIGITS = 10;

/** The value stands before its lock: "type 4471 to open the gate", "4471 opens the gate", "4471 is the gate code". */
export function before(text: string, list: readonly Token[]): Found[] {
  const found: Found[] = [];
  for (const [i, t] of list.entries()) {
    const long = digits(t.text).length;
    // "XJ4K88PL is the code for the locker"
    if (long >= 2 && /^[A-Z\d]{5,12}$/.test(trim(t.text)) && !isNumber(t.text) && opensOrIs(list, i))
      found.push({ start: trimmed(t).start, end: trimmed(t).end, kind: 'code', field: 'code', by: 'word' });
    if (isWayInWithSigns(list, i)) {
      const { start, end } = trimmed(t);
      found.push({ start, end, kind: 'code', field: 'code', by: 'word' });
      continue;
    }
    if (!isNumber(t.text) || long > MOST_DIGITS || isMeasure(list, i, i) || isNumberOfAnother(list, i))
      continue;
    if (isTyped(list, i) || opensOrIs(list, i) || isForLock(list, i)) {
      const { start, end } = onlyNumber(text, trimmed(t));
      found.push({ start, end, kind: 'code', field: 'code', by: 'word' });
    }
  }
  return found;
}

/** "It is 6613 for the gate", "6613 for the side door". A round sum, or one for a new thing, is a price. */
function isForLock(list: readonly Token[], i: number): boolean {
  if (endsMark(list[i]!) || !/^(?:for|für|para|pour|per|voor)$/.test(at(list, i + 1))) return false;
  const n = digits(list[i]!.text);
  if (n.length < 4 || n.length > 8 || /00$/.test(n)) return false;
  if (
    i > 0 &&
    !endsMark(list[i - 1]!) &&
    !/^(?:is|it's|it’s|its|that's|that’s|code|ist|es|est|è|é|c'est|c’est)$/.test(at(list, i - 1))
  )
    return false;
  if (!/^(?:the|my|our|your|die|das|den|der|la|el|le|il|mi)$/.test(at(list, i + 2))) return false;
  return [3, 4, 5].some((k) => isLock(at(list, i + k)) && !list.slice(i + 2, i + k).some(endsMark));
}

function isTyped(list: readonly Token[], i: number): boolean {
  let verb = i - 1;
  while (verb > i - 4 && /^(?:in|the|code|pin|a|den|el|le|il|with)$/.test(at(list, verb))) verb--;
  const says = PRESS.test(at(list, verb));
  // "You get into the office with 9921."
  const lead = list.slice(Math.max(0, i - 9), i).map((t) => bare(t.text));
  const gets =
    /^(?:with|mit|con|avec|com|met)$/.test(lead.at(-1) ?? '') &&
    lead.some((w) => /^(?:gets?|got|lets?|come|go)$/.test(w)) &&
    lead.some((w) => /^(?:in|into|inside)$/.test(w));
  if (isWayIn(list, i, lead)) return true;
  // "You need 6613 to get through the gate."
  const [to1, does, where] = [1, 2, 3].map((k) => at(list, i + k));
  const leadsIn =
    to1 === 'to' &&
    (/^(?:open|unlock|enter|disarm)$/.test(does ?? '') ||
      (/^(?:get|go)$/.test(does ?? '') && /^(?:in|into|inside|through|past)$/.test(where ?? '')));
  if (!says && !gets && !leadsIn) return false;
  // "Type 1200 words", "use 1200 grit": something is counted when a word of its own follows.
  const next = at(list, i + 1);
  if (!endsMark(list[i]!) && next !== '' && !FOLLOWS.has(next)) return false;
  let from = i;
  while (from > 0 && i - from < 10 && !endsClause(list[from - 1]!)) from--;
  let to = i;
  while (to + 1 < list.length && to - i < 10 && !endsClause(list[to]!)) to++;
  return list.slice(from, to + 1).some((x, k) => {
    const w = bare(x.text);
    return from + k !== i && (!says || from + k !== verb) && (isLock(w) || ROOM.test(w));
  });
}

/** "The cleaner gets in with 7788", "die Putzhilfe kommt mit 7788 rein": the way in is a code, though no lock is named. */
function isWayIn(list: readonly Token[], i: number, lead: readonly string[]): boolean {
  const n = trim(list[i]!.text);
  if (!/^\d{4,8}$/.test(n) || /00$/.test(n)) return false;
  const [verb, by] = [
    lead.findLast((w) => COMES_IN.test(w)),
    lead.at(/^(?:the|le|el|il|dem|der|code|código|codice)$/.test(lead.at(-1) ?? '') ? -2 : -1) ?? '',
  ];
  if (verb === undefined || !/^(?:with|using|mit|con|avec|com|met)$/.test(by)) return false;
  const next = endsMark(list[i]!) ? '' : at(list, i + 1);
  // German and Dutch say the "in" after the number.
  if (/^(?:komm|kom|geh)/.test(verb))
    return /^(?:rein|herein|hinein|binnen|naar)$/.test(next) || /^ins?$/.test(next);
  if (next !== '' && !FOLLOWS.has(next)) return false;
  return /^(?:entr|accè|acced)/.test(verb) || /^(?:in|inside)$/.test(lead.at(-2) ?? '');
}
/** "To get in press star 4471 pound": a way in, a key that is pressed and a sign of a keypad beside the number. */
function isWayInWithSigns(list: readonly Token[], i: number): boolean {
  if (!/^\d{3,8}[.,;!?]*$/.test(list[i]!.text)) return false;
  const after = list.slice(i + 1, i + 3);
  const isKeyed = isSign(list[i - 1]) || (!endsMark(list[i]!) && after.some(isSign));
  if (!isKeyed) return false;
  let from = i;
  while (from > 0 && i - from < 12 && !endsClause(list[from - 1]!)) from--;
  const lead = list.slice(from, i).map((t) => bare(t.text));
  if (!lead.some((w) => PRESS.test(w) || /^(?:pressing|typing|punching|dialling|dialing|entering)$/.test(w)))
    return false;
  const said = lead.join(' ');
  return WAY_IN.test(said) && !NO_DOOR.test(said);
}
const WAY_IN =
  /(?<!\p{L})(?:(?:get|gets|go|come|comes|let) (?:yourself |himself |herself |them |people )?in(?:side)?|to enter|rein\p{L}*|herein\p{L}*|hinein\p{L}*|(?:para|pour|per|om) (?:entrar|entrer|entrare|binnen))(?!\p{L})/u;
/** "To get in touch", "to get in the meeting": a telephone is dialled there. */
const NO_DOOR =
  /(?<!\p{L})(?:touch|line|queue|meeting|call|conference|webinar|contact|besprechung|kontakt|reunión|llamada|réunion|appel|riunione)(?!\p{L})/u;
const COMES_IN =
  /^(?:gets?|lets?|comes?|kommt|kommst|kommen|komt|komen|geht|gehen|entra|entran|entras|entre|entrent|entrano|entram|accede|acceden|accède|accedono)$/;
const FOLLOWS = wordSet(
  'followed gefolgt seguido suivi seguito twice hash star # * to for at on in and then if when or but as after once please now by zum für an am und dann para en y pour à et per al',
);

function opensOrIs(list: readonly Token[], i: number): boolean {
  if (endsMark(list[i]!)) return false;
  const next = at(list, i + 1);
  if (OPENS.test(next))
    return list.slice(i + 2, i + 7).some((t) => isLock(bare(t.text)) || ROOM.test(bare(t.text)));
  if (!IS.test(next) && list[i + 1]?.text !== '=') return false;
  for (let k = i + 2; k < list.length && k <= i + 8; k++) {
    const w = at(list, k);
    if (isLock(w)) {
      if (OTHER_AFTER.has(at(list, k + 1)) || OTHER_BEFORE.has(at(list, k - 1))) return false;
      // "4821 es el código de error"
      if (
        /^(?:de|di|d|for|of|für|pour|per|para)$/.test(at(list, k + 1)) &&
        OTHER_BETWEEN.has(at(list, k + 2))
      )
        return false;
      const last = list[k + 1] === undefined || endsMark(list[k]!) || !/^\p{L}/u.test(at(list, k + 1));
      if (last || /^(?:codes?|pin|c[óo]digo|codice|combination|combo)$/.test(w)) return true;
      continue;
    }
    if (!LEADS_TO.has(w) || endsClause(list[k]!)) return false;
  }
  return false;
}

const NO_NAME = wordSet(
  'this that it here there what which who where how when why he she they we i you nothing something everything security',
  'length strength changing das dies es hier was wo wie esto eso esta aquí qué ce ça ceci quel questo quello qui',
);
/** "Quokka is my password for the bank": a sentence that begins with the value. */
export function isMyPassword(
  list: readonly Token[],
  cue: number,
  about: (w: string) => boolean,
): Token | undefined {
  let from = cue;
  while (from > 0 && cue - from <= 7 && !endsClause(list[from - 1]!)) from--;
  // "Sand castle is the wifi password": two or three words can be the value as well.
  const is = list.findIndex((t, i) => i > from && i <= from + 3 && IS.test(bare(t.text)));
  const [first, last] = [list[from], list[is - 1]];
  if (first === undefined || last === undefined || is < 0 || cue - is < 2 || cue - is > 6) return undefined;
  const value = list.slice(from, is);
  const isWord = (t: Token): boolean => {
    const w = bare(t.text);
    if (NO_NAME.has(w) || about(w) || cueOf(w) !== undefined || endsMark(t)) return false;
    return /^\p{L}{4,}(?:-\p{L}{3,})*$/u.test(w) || isOdd(t.text);
  };
  if (!value.every(isWord)) return undefined;
  if (!/^(?:the|my|our|das|mein|unser|mi|la|nuestra|le|mon|notre|mia)$/.test(at(list, is + 1)))
    return undefined;
  const after = list[cue + 1];
  const ends = after === undefined || endsMark(list[cue]!);
  return ends ||
    /^(?:for|to|at|on|für|para|pour|per|of|del?|du|di|do|vom|von|van|voor)$/.test(bare(after.text))
    ? span(list, from, is - 1)
    : undefined;
}

const WH =
  /^(?:what(?:['’]s)?|which|who|where|when|why|how|do|does|did|should|can|could|would|wo|wie|warum|kann|qué|cuál|dónde|quel|quelle|où|qual|dove)$/;
const VERB_FIRST = /^(?:is|are|was|were|will|have|has|any|hast|ist|war|es|est|è|é)$/;
const FILLER = /^(?:so|and|but|or|hey|hi|ok|okay|btw|sorry|oh|wait|also|und|y|et|e)$/;
const ASKS_YOU =
  /^(?:can|could|would|will|please|kannst|könntest|puedes|podrías|peux-tu|pouvez-vous|puoi|potresti)$/;
const TELL =
  /^(?:tell|text|send|message|write|remember|remind|save|store|keep|note|let|say|email|mail|merk|merken|schreib|sag|dile|guarda|recuerda|dis|scrivi|ricorda|add|put|give)$/;
/** In words. A text without an end to its sentences is read in a moment all the same. */
const LONGEST_SENTENCE = 60;
/**
 * The sentence asks for what the word at `cue` names. "Can you text Kim that …?" asks for something else, and "the gate
 * is 4471, ok?" gives it.
 */
export function asks(list: readonly Token[], cue: number): boolean {
  let end = cue;
  while (end < list.length && end - cue < LONGEST_SENTENCE && !/[.!?]$/.test(list[end]!.text)) {
    if (/[:=]$/.test(list[end]!.text)) return false;
    end++;
  }
  if (!(list[end]?.text.endsWith('?') ?? false)) return false;
  let from = cue;
  while (from > 0 && cue - from < LONGEST_SENTENCE && !endsClause(list[from - 1]!)) from--;
  while (from < cue && FILLER.test(at(list, from))) from++;
  const lead = list.slice(from, cue + 1).map((t) => bare(t.text));
  if (lead.some((w) => ASKS_YOU.test(w)) && lead.some((w) => TELL.test(w))) return false;
  return VERB_FIRST.test(lead[0] ?? '') || lead.some((w) => WH.test(w));
}
/** "Is the gate code still 4471?" In a question only a value with a digit counts, and beside the name of a lock only one that ends the sentence. */
export function givenInQuestion(list: readonly Token[], value: Token, cue: Cue, text: string): boolean {
  if (!hasDigit(text.slice(value.start, value.end))) return false;
  const last = list.find((t) => t.start < value.end && value.end <= t.end);
  return cue.place !== true || (last !== undefined && last.text.endsWith('?'));
}
