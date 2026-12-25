import { LINK, cueOf } from './cues.ts';
import type { Found, Kind } from './kinds.ts';
import { asks } from './locks.ts';
import { isOfAClock } from './moment.ts';
import { namesNew, nextMessage } from './next-sentence.ts';
import {
  isMadeUp,
  isNumbered,
  isOrdinary,
  isOtherFigure,
  isPlainThing,
  isPointer,
  isRound,
} from './ordinary.ts';
import { CHANGED } from './phrases.ts';
import { namesSecret, withoutCustomers } from './suspect.ts';
import {
  type Token,
  bare,
  endsClause,
  hasDigit,
  isAddress,
  isNumber,
  isOdd,
  span,
  tokens,
  trimmed,
  wordSet,
} from './text.ts';

/*
 * The second message of two: "the wifi password at the cabin is", then "marmaladejar"; "alarm code: 9034", then "no
 * sorry, 9043". What it means stands in the one before it, so the two are read together.
 */

/** What the owner's message before this one leaves open. */
export interface Before {
  kind: Kind;
  field: string;
  /** It gave a value, which this one can correct. Else it only named one. */
  gave: boolean;
  /** It gave the beginning of one. */
  part?: true;
  /** It says that there is a new one, and not which. */
  isNew?: true;
  /** It says that the value comes next, so plain words can be one. After any other message only figures are. */
  open?: true;
}

/** "Here comes the code", "I'll send you the password now". */
const COMES =
  /(?<!\p{L})(?:here (?:comes?|is|are|it comes)|coming|next message|(?:what )?comes next|follows|(?:send|sending|text|texting|give|giving|type|typing|write) (?:you |it |over )?(?:the|my|our)?|(?:schicke?|sende|gebe?|kommt|folgt)|(?:te|le) (?:mando|paso|envío|doy)|aquí (?:va|viene|está)|(?:voici|je t'envoie|je te donne)|(?:ecco|ti mando|ti do)|(?:hier komt|ik stuur)|(?:aqui vai|mando))(?!\p{L})/iu;

/** "Here comes the wifi password", "ebay login coming": nothing else stands in the message, and no question. */
const ANNOUNCES =
  /^\W*(?:ok(?:ay)?,? |so,? )?(?:here (?:comes?|is|are)|here['’]s|(?:i['’]m |i am )?(?:sending|texting|giving) you|next message|hier (?:kommt|ist)|jetzt kommt|aquí (?:va|viene|está)|ahí va|te (?:mando|paso)|voici|je t['’]envoie|ecco|ti mando|hier komt|aqui vai)(?!\p{L})|(?:coming(?: up| now| next)?|comes next|follows|folgt|kommt gleich)\W*$/iu;
/** Of a password that is not there, or that somebody else has, or later. */
const NOT_NOW =
  /(?<!\p{L})(?:forg[eo]t(?:ten)?|lost|need|know|remember|what|where|who|which|why|how|when|don['’]t|can['’]t|not|never|no|if|tomorrow|later|tonight|ask|vergessen|weiß|brauche|was|wo|wer|wie|nicht|kein|morgen|später|olvid\p{L}+|necesito|sé|qué|cuál|dónde|mañana|oublié|besoin|sais|quel(?:le)?|où|pas|demain|dimenticat\p{L}|serve|so|qual|dove|non|domani)(?!\p{L})/iu;
const ENDS_OPEN =
  /(?:(?<!\p{L})(?:is|are|its|it['’]s|ist|es|est|è|é|lautet|reads|sind|son|sont)|[:=])\s*(?:…|\.\.\.)?\s*$|(?:…|\.\.\.)\s*$/iu;
const isOpenFor = (text: string): boolean =>
  !text.includes('?') && !NOT_NOW.test(text) && (ENDS_OPEN.test(text) || ANNOUNCES.test(text));

/** What the message before says of this one. `gave` are the kinds that the vault took from it. */
export function contextOf(text: string, gave: readonly { kind: Kind; field: string }[]): Before | undefined {
  const part = PART.test(text) ? partOf(text) : undefined;
  if (part !== undefined) return part;
  const last = gave.at(-1);
  if (last !== undefined) return { ...last, gave: true };
  // "My customer number is", and nothing that it opens.
  const others = withoutCustomers(text);
  if (others !== text && !namesSecret(others)) return undefined;
  const list = tokens(text);
  const end = list.at(-1);
  if (end === undefined || list.length > MOST_BEFORE || isOfAClock(text)) return undefined;
  for (let i = list.length - 1; i >= 0; i--) {
    const word = bare(list[i]!.text);
    const cue =
      cueOf(word) ?? (MEMBER.test(word) ? { kind: 'membership' as const, field: 'number' } : undefined);
    if (cue === undefined || ('linked' in cue && list.length > 6)) continue;
    const rest = list.slice(i + 1);
    const open = isOpenFor(text) ? { open: true as const } : {};
    const isOpen =
      open.open === true ||
      LINK.test(bare(end.text)) ||
      /[:=…]$|\.\.\.$/.test(end.text) ||
      /(?:…|\.\.\.)$/.test(list[i]!.text) ||
      (list.length <= 9 && list.some((t) => CHANGED.test(bare(t.text)))) ||
      COMES.test(text) ||
      asks(list, i);
    const isName = list.length <= 6 && rest.length <= 4 && !rest.some((t) => LINK.test(bare(t.text)));
    const isNew = namesNew(text, list);
    if (isOpen || isName || isNew)
      return {
        ...ofKind(list, i, cue.kind, cue.field),
        ...{ gave: false, ...open, ...(isNew ? { isNew } : {}) },
      };
  }
  // "My Hilton Honors number is": a number that has a name.
  if (
    LINK.test(bare(end.text)) &&
    list.slice(-3).some((t) => /(?:number|nummer|número|numéro|numero)$/.test(bare(t.text)))
  )
    return { kind: 'membership', field: 'number', gave: false };
  // "netflix, sam@example.com": the rest of a login may come next.
  if (list.length <= 5 && list.some((t) => isAddress(t.text)))
    return { kind: 'login', field: 'password', gave: false };
  return undefined;
}
/** "The first half of the code is 44", "the card starts with 4111": the rest comes next. */
const PART =
  /(?<!\p{L})(?:(?:starts?|begins?) with|first (?:half|part|bit|two|three|four|six|eight)|(?:fängt|beginnt) mit|erste (?:hälfte|teil)|empieza (?:por|con)|primera (?:mitad|parte)|commence par|première (?:moitié|partie)|inizia con|prima (?:metà|parte))(?!\p{L})/iu;
function partOf(text: string): Before | undefined {
  if (/(?<!\p{L})(?:card|visa|mastercard|amex|karte|kreditkarte|tarjeta|carte|carta)(?!\p{L})/iu.test(text))
    return { kind: 'card', field: 'number', gave: false, part: true };
  const list = tokens(text);
  for (const [i, t] of list.entries()) {
    const cue = cueOf(bare(t.text));
    if (cue !== undefined) return { ...ofKind(list, i, cue.kind, cue.field), gave: false, part: true };
  }
  return undefined;
}
const MEMBER = /^(?:member|membership|loyalty|library|mitglieds\p{L}*|socio|tessera)$/u;
const MOST_BEFORE = 40;
function ofKind(list: readonly Token[], i: number, kind: Kind, field: string): { kind: Kind; field: string } {
  const says = (form: RegExp): boolean => list.some((t) => form.test(bare(t.text)));
  if (kind === 'login' && says(/^(?:wi-?fi|wlan|hotspot)$/)) return { kind: 'wifi', field: 'password' };
  if (
    /^(?:pin|pincode)$/.test(bare(list[i]!.text)) &&
    says(/^(?:card|debit|credit|visa|mastercard|karte|tarjeta)$/)
  )
    return { kind: 'card', field: 'pin' };
  return { kind, field };
}

/** How a correction begins: "no sorry", "oops, I meant", "Entschuldigung", "perdón, es". */
const TAKES_BACK = wordSet(
  'no nope sorry oops ups wait actually correction typo wrong mistake my bad i meant mean make that nein doch entschuldigung',
  'falsch korrektur quatsch perdón perdon mejor quiero decir quise pardon non désolé scusa scusami no, anzi desculpa',
  'não errata sorry, nee fout ik bedoel ich meine meinte je veux dire voulais intendevo rather should be have been read',
  'jetzt aber ahora now then actually jetzt ja also genau was war era était',
  "it's that's",
  'that spelled spelt written geschrieben escrito say says read reads it its it’s is the new code password pin number one ist es war est era c’est o é het was not and of course',
);
/** At least one of these has to be there: the others only join. */
const IS_CORRECTION =
  /^(?:no|nope|sorry|oops|ups|wait|actually|correction|typo|wrong|mistake|meant|mean|nein|doch|entschuldigung|falsch|korrektur|quatsch|perdón|perdon|quise|pardon|non|désolé|scusa|scusami|anzi|desculpa|não|nee|fout|bedoel|meinte|meine|voulais|intendevo|should)$/;
/** These say it by themselves; of the others it takes two, or one with "it is". */
const PUTS_RIGHT =
  /(?<!\p{L})(?:meant|typo|correction|mistake|should (?:be|have been|read|say)|make that|falsch|korrektur|meinte?|quise decir|quiero decir|voulais dire|veux dire|intendevo|errata|bedoel)(?!\p{L})/iu;
const IT_IS = /^(?:it['’]?s|is|was|ist|es|era|est|c['’]est|è|é|war|was)$/;
function putsRight(lead: readonly string[]): boolean {
  if (PUTS_RIGHT.test(lead.join(' '))) return true;
  const weak = lead.filter((w) => IS_CORRECTION.test(w)).length;
  return weak >= 2 || (weak === 1 && lead.some((w) => IT_IS.test(w)));
}
/** "8821 nicht 8812", "9043, not 9034". */
const NOT = /^(?:not|nicht|statt|no|pas|non|não|niet|instead)$/;
/** What leads to the value and is none of it. */
const LEADS = wordSet(
  'jetzt ahora now then was war era nueva nuevo neue neues nouveau nuova nova one',
  'it its it’s is the new code password pin number one ist es est c’est é het and so ok okay here hier aquí voici ecco this that',
  'der das la el le il und y et e en with exp expires valid cvv now number passwort código contraseña',
);

const plainText = (t: Token): string => t.text.replace(/[.,;:!?]+$/, '');
/** Digits in groups, with the signs of a keypad: "4471", "55 82", "2580#", "12-34-56". */
function numberAt(list: readonly Token[], from: number, least = 3): Token | undefined {
  let last = from - 1;
  while (last + 1 < list.length && /^[#*]?\d[\d-]*[#*]?$/.test(plainText(list[last + 1]!))) {
    last++;
    if (endsClause(list[last]!) || list[last]!.text.endsWith(',')) break;
  }
  if (last < from) return undefined;
  const signs = list
    .slice(from, last + 1)
    .map(plainText)
    .join('');
  const first = list[from]!;
  return signs.replace(/\D/g, '').length >= least
    ? { text: '', start: first.start, end: list[last]!.start + plainText(list[last]!).length }
    : undefined;
}

const NUMBERS: ReadonlySet<string> = new Set(['code', 'number', 'pin', 'routing']);
const isSimple = (t: Token): boolean => /^\p{L}{4,}$/u.test(plainText(t));
const isRemark = (t: Token): boolean => isOrdinary(t.text);

/** Whether the message says that it puts something right: "no sorry, 9043", "9043, not 9034", "I meant pelican-18". */
export function isCorrection(text: string): boolean {
  const list = tokens(text);
  if (list.length > MOST_BEFORE) return false;
  const lead = list.slice(0, 4).map((t) => bare(t.text));
  return (
    PUTS_RIGHT.test(text) ||
    lead.some((w) => IS_CORRECTION.test(w)) ||
    IS_CORRECTION.test(bare(list.at(-1)?.text ?? '')) ||
    list.some((t, i) => i > 0 && NOT.test(bare(t.text)) && hasDigit(list[i + 1]?.text ?? '')) ||
    DESCRIBES.test(text)
  );
}
/**
 * Whether text that is still being typed can be the beginning of what the message before it leaves open. It is asked at
 * each pause, so a part of a value counts.
 */
export function mayFollow(text: string, before: Before): boolean {
  const list = tokens(text);
  if (list.length === 0) return false;
  if (list.length <= 5 && before.open === true && !isOrdinary(list[0]!.text)) return true;
  if (list.length <= 5 && /^[#*\d][\d #*-]*$/.test(text.trim())) return true;
  return isCorrection(text) && (hasDigit(text) || list.some((t) => isOdd(t.text)));
}

/** What this message gives when it is read with the one before it. */
export function follows(text: string, before: Before): Found[] {
  const rest = restIn(text, before);
  if (rest !== undefined) return [rest];
  const isWord = !NUMBERS.has(before.field) && before.kind !== 'card';
  const given =
    before.isNew === true
      ? nextMessage(text, tokens(text), { kind: before.kind, field: before.field, isNumber: !isWord })
      : [];
  if (given.length > 0) return given;
  const about = DESCRIBES.exec(text);
  if (about === null) return following(text, before);
  // "The one ending in 88 is right, teapot88"
  const after = /^[^,:]*[,:]\s+(?=\S)/.exec(text.slice(about.index + about[0].length))?.[0].length;
  if (
    after !== undefined &&
    /(?:the|that|one|it|es|er|der|das|die|la|el|le|il)\s*$/i.test(text.slice(0, about.index))
  ) {
    const from = about.index + about[0].length + after;
    return following(text.slice(from), before).map((f) => ({
      ...f,
      start: f.start + from,
      end: f.end + from,
    }));
  }
  // "No wait, it's lantern with a capital L": who describes its letters means it. "Dinner starts in 20" says more.
  const lead = text.slice(0, about.index).trimEnd();
  const saysIt = OF_LETTERS.test(about[0]) || /^\W*(?:it|es|c['’]est|è)(?!\p{L})/iu.test(lead);
  return following(lead, before, isWord && before.gave && saysIt);
}
const OF_LETTERS =
  /capital|caps|case|big|small|letter|dash|hyphen|dot|gro(?:ß|ss)|klein|bindestrich|mayús|minús|majus|minus|maius/iu;
/** What somebody says of the letters of a value. */
const DESCRIBES =
  /,?\s*(?<!\p{L})(?:(?:with|without) (?:an? |the |one |two |three |double |no )?(?:big |small )?(?:capitals?|upper ?case|lower ?case|(?!an?(?!\p{L}))\p{L}(?:['’]?s)?(?=[\s.,!?]|$)|digits?|numbers?|dash|hyphen|space|dot|\d+ at)|(?:ending|beginning|starting|ends|starts|begins) (?:in|with)|(?:all|in) (?:caps|capitals|lower ?case|upper ?case|small letters)|(?:mit|ohne) (?:\p{L}+ )?(?:großem|kleinem|groß\p{L}*|klein\p{L}*|zwei|bindestrich)|con (?:la |una |dos )?(?:\p{L}{1,2} )?(?:mayúsculas?|minúsculas?|dos)|avec (?:une |un |deux )?(?:majuscules?|minuscules?|(?![aà])\p{L}(?=[\s.,!?]|$))|con (?:la )?(?:maiuscola|minuscola|due))(?!\p{L})/iu;

const REST =
  /^\W*(?:and |und |y |et |e |so |then )?(?:(?:the )?rest|the (?:second (?:half|part|bit)|other half|last (?:part|bit|two|three|four|six|eight))|der rest|die zweite hälfte|der zweite teil|el resto|la segunda (?:mitad|parte)|le reste|la (?:deuxième|seconde) (?:moitié|partie)|il resto|la seconda (?:metà|parte)|o resto|de rest)(?: of (?:it|the \p{L}+))?(?: (?:is|are|ist|es|est|è|é)|[:,]| -)\s+(?=\S)/iu;
/** "The rest is 7731", after a message that gave the beginning. */
function restIn(text: string, before: Before): Found | undefined {
  const lead = REST.exec(text)?.[0].length;
  if (lead === undefined || (before.part !== true && !before.gave)) return undefined;
  const list = tokens(text).filter((t) => t.start >= lead);
  const [first, last] = [list[0], list.at(-1)];
  if (first === undefined || last === undefined || list.length > 5) return undefined;
  const { kind, field } = before;
  const as = (t: Token): Found => ({ start: t.start, end: t.end, kind, field, by: 'word' });
  if (kind === 'card' || NUMBERS.has(field)) {
    const isAll = list.every((t) => /^[#*]?\d[\d-]*[#*]?[.!]?$/.test(t.text));
    return isAll ? as(span(list, 0, list.length - 1)) : undefined;
  }
  if (list.length === 1 && (isOdd(first.text) || isNumber(first.text))) return as(trimmed(first));
  const isPlain = list.every((t) => isSimple(t) && !isRemark(t) && !NO_REST.has(bare(t.text)));
  return before.part === true && list.length <= 3 && isPlain ? as(span(list, 0, list.length - 1)) : undefined;
}
const NO_REST = wordSet(
  'history easy same tomorrow later gone fine yours mine simple obvious silence noise coming missing below above here there',
  'egal gleich morgen später geschichte einfach igual mañana después historia fácil histoire facile storia domani',
);

/** Figures that can open something, in a place where only the message before says so. */
const isFigure = (t: Token, before: Before): boolean =>
  isNumber(t.text) && canOpen(plainText(t), before, false);
/** A date is none, wherever it stands. "2027" and "1200" are a year and a sum, unless a value was to come. */
const canOpen = (said: string, before: Before, isCorrected: boolean): boolean =>
  (before.kind === 'membership' && before.open === true) ||
  (!isOtherFigure(said) && (before.open === true || isCorrected || !isRound(said)));

function following(text: string, before: Before, isMeantAnyway = false): Found[] {
  const list = tokens(text);
  if (list.length === 0 || list.length > 14) return [];
  const as = (t: Token, field = before.field, kind = before.kind): Found => ({
    ...{ start: t.start, end: t.end, kind, field },
    by: 'word',
  });
  if (before.kind === 'card' && before.field !== 'pin') return restOfCard(list, as);

  let from = 0;
  let isCorrected = isMeantAnyway;
  while (from < list.length - 1) {
    const w = bare(list[from]!.text);
    if (!(before.gave ? TAKES_BACK.has(w) : LEADS.has(w))) break;
    isCorrected ||= IS_CORRECTION.test(w);
    from++;
  }
  // "Sorry, wrong person": it says what was wrong, and nothing in its place.
  const isOfWrong = /^(?:wrong|falsche?[rsn]?|equivocad\p{L}|mauvaise?|sbagliat\p{L})$/iu.test(
    list[from - 1]?.text ?? '',
  );
  const lead = list.slice(0, from).map((t) => bare(t.text));
  const isMeant = isMeantAnyway || (before.gave && !isOfWrong && putsRight(lead));
  const first = list[from];
  if (first === undefined) return [];
  const isLast = (t: Token): boolean => t.end >= list.at(-1)!.end - 2;

  if (NUMBERS.has(before.field)) {
    // "Door code coming", then "7": they send it sign by sign.
    const isAlone = before.open === true && /^\d{1,2}$/.test(text.trim());
    const value = numberAt(list, from, isAlone ? 1 : 3);
    if (value === undefined) {
      const isId =
        /^[A-Z\d-]{5,}$/.test(plainText(first)) &&
        hasDigit(first.text) &&
        (before.open === true || (isMadeUp(first.text) && !isNumbered(first.text)));
      return isId && list.length - from === 1 ? [as(trimmed(first))] : [];
    }
    if (!canOpen(text.slice(value.start, value.end), before, isCorrected)) return [];
    const next = list.find((t) => t.start >= value.end);
    if (next === undefined || isLast(value)) return [as(value)];
    // "5582 I mean", "5582 sorry"
    if (
      list.filter((t) => t.start >= value.end).every((t) => TAKES_BACK.has(bare(t.text))) &&
      !NOT.test(bare(next.text))
    )
      return [as(value)];
    if (!NOT.test(bare(next.text))) return [];
    const other = numberAt(list, list.indexOf(next) + 1);
    return other === undefined ? [as(value)] : [as(value), as(other)];
  }
  // "dkettle / marzipan": a name and its password.
  if (
    before.open === true &&
    list.length === 3 &&
    /^[/|]$/.test(list[1]!.text) &&
    before.field === 'password'
  )
    return [as(trimmed(list[2]!))];
  const not = list.findIndex((t, i) => i > from && NOT.test(bare(t.text)));
  const to = (not < 0 ? list.length : not) - 1;
  const run = list.slice(from, to + 1);
  const isShaped = isOdd(first.text) || (/-/.test(first.text) && !isAddress(first.text));
  const isExpected = before.open === true || isCorrected;
  const isMade =
    !isPointer(first.text) &&
    ((isMadeUp(first.text) && (isExpected || !isNumbered(first.text))) ||
      (isExpected && isShaped && !isPlainThing(first.text)));
  if (run.length === 1 && (isMade || isFigure(first, before))) return [as(trimmed(first))];
  if (run.some((t) => t.text.endsWith('?'))) return [];
  // Plain words are a value only where one was to come. Of a correction one word is.
  const most = before.open === true ? 5 : isMeant ? 1 : 0;
  if (run.length > most || !run.every(isSimple) || run.some(isRemark)) return [];
  return [as(span(list, from, to))];
}

/** After a card come the date it ends and the figures on its back. */
function restOfCard(list: readonly Token[], as: (t: Token, field?: string) => Found): Found[] {
  const out: Found[] = [];
  const isOnly = list.every((t) => {
    const w = bare(t.text);
    return (hasDigit(t.text) && !/\d{5}/.test(t.text)) || /^[/,&+-]$/.test(t.text) || CARD_WORDS.has(w);
  });
  if (!isOnly) return [];
  for (const t of list) {
    const said = plainText(t);
    const start = t.start;
    if (/^(?:0[1-9]|1[0-2])\/(?:\d{4}|\d{2})$/.test(said))
      out.push(as({ text: '', start, end: start + said.length }, 'expiry'));
    else if (/^\d{3,4}$/.test(said) && !/^20[2-4]\d$/.test(said))
      out.push(as({ text: '', start, end: start + said.length }, 'code'));
  }
  return out;
}
const CARD_WORDS = wordSet(
  'exp expires expiry expiration valid until thru through good and the it its it’s is date code cvv cvc cid security number',
  'says reads front says: on back of with pin bis gültig und der das code prüfziffer vence caduca y el código expire et le valable scade e il',
);
