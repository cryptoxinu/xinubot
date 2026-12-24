import { LINK, cueOf } from './cues.ts';
import type { Found, Kind } from './kinds.ts';
import { asks } from './locks.ts';
import { CHANGED, CHAT, REMARK } from './phrases.ts';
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
}

/** "Here comes the code", "I'll send you the password now". */
const COMES =
  /(?<!\p{L})(?:here (?:comes?|is|are|it comes)|coming|next message|(?:what )?comes next|follows|(?:send|sending|text|texting|give|giving|type|typing|write) (?:you |it |over )?(?:the|my|our)?|(?:schicke?|sende|gebe?|kommt|folgt)|(?:te|le) (?:mando|paso|envío|doy)|aquí (?:va|viene|está)|(?:voici|je t'envoie|je te donne)|(?:ecco|ti mando|ti do)|(?:hier komt|ik stuur)|(?:aqui vai|mando))(?!\p{L})/iu;

/** What the message before says of this one. `gave` are the kinds that the vault took from it. */
export function contextOf(text: string, gave: readonly { kind: Kind; field: string }[]): Before | undefined {
  const last = gave.at(-1);
  if (last !== undefined) return { ...last, gave: true };
  const list = tokens(text);
  const end = list.at(-1);
  if (end === undefined || list.length > MOST_BEFORE) return undefined;
  for (let i = list.length - 1; i >= 0; i--) {
    const word = bare(list[i]!.text);
    const cue =
      cueOf(word) ?? (MEMBER.test(word) ? { kind: 'membership' as const, field: 'number' } : undefined);
    if (cue === undefined || ('linked' in cue && list.length > 6)) continue;
    const rest = list.slice(i + 1);
    const isOpen =
      LINK.test(bare(end.text)) ||
      /[:=…]$|\.\.\.$/.test(end.text) ||
      /(?:…|\.\.\.)$/.test(list[i]!.text) ||
      (list.length <= 9 && list.some((t) => CHANGED.test(bare(t.text)))) ||
      COMES.test(text) ||
      asks(list, i);
    const isName = list.length <= 6 && rest.length <= 4 && !rest.some((t) => LINK.test(bare(t.text)));
    if (isOpen || isName) return { ...ofKind(list, i, cue.kind, cue.field), gave: false };
  }
  // "My Hilton Honors number is": a number that has a name.
  if (
    LINK.test(bare(end.text)) &&
    list.slice(-3).some((t) => /(?:number|nummer|número|numéro|numero)$/.test(bare(t.text)))
  )
    return { kind: 'membership', field: 'number', gave: false };
  // "netflix, sam@example.com": the rest of a login comes next.
  if (list.length <= 5 && list.some((t) => isAddress(t.text)))
    return { kind: 'login', field: 'password', gave: false };
  return undefined;
}
const MEMBER = /^(?:member|membership|loyalty|library|mitglieds\p{L}*|kunden\p{L}*|socio|tessera)$/u;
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
  'that say says read reads it its it’s is the new code password pin number one ist es war est era c’est o é het was not and of course',
);
/** At least one of these has to be there: the others only join. */
const IS_CORRECTION =
  /^(?:no|nope|sorry|oops|ups|wait|actually|correction|typo|wrong|mistake|meant|mean|nein|doch|entschuldigung|falsch|korrektur|quatsch|perdón|perdon|quise|pardon|non|désolé|scusa|scusami|anzi|desculpa|não|nee|fout|bedoel|meinte|meine|voulais|intendevo|should)$/;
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
function numberAt(list: readonly Token[], from: number): Token | undefined {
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
  return signs.replace(/\D/g, '').length >= 3
    ? { text: '', start: first.start, end: list[last]!.start + plainText(list[last]!).length }
    : undefined;
}

const NUMBERS: ReadonlySet<string> = new Set(['code', 'number', 'pin', 'routing']);
const isSimple = (t: Token): boolean => /^\p{L}{4,}$/u.test(plainText(t));
/** Words that somebody says of the weather or the day, never as a password on their own. */
const isRemark = (t: Token): boolean => {
  const w = bare(t.text);
  return CHAT.has(w) || REMARK.has(w) || /(?:ing|ed|ly)$/.test(w);
};

/** What this message gives when it is read with the one before it. */
export function follows(text: string, before: Before): Found[] {
  const list = tokens(text);
  if (list.length === 0 || list.length > 14) return [];
  const as = (t: Token, field = before.field, kind = before.kind): Found => ({
    ...{ start: t.start, end: t.end, kind, field },
    by: 'word',
  });
  if (before.kind === 'card' && before.field !== 'pin') return restOfCard(list, as);

  let from = 0;
  let isTakenBack = false;
  while (from < list.length - 1) {
    const w = bare(list[from]!.text);
    if (!(before.gave ? TAKES_BACK.has(w) : LEADS.has(w))) break;
    isTakenBack ||= IS_CORRECTION.test(w);
    from++;
  }
  const first = list[from];
  if (first === undefined) return [];
  const isLast = (t: Token): boolean => t.end >= list.at(-1)!.end - 2;

  if (NUMBERS.has(before.field)) {
    const value = numberAt(list, from);
    if (value === undefined) {
      const isId = /^[A-Z\d-]{5,}$/.test(plainText(first)) && hasDigit(first.text);
      return isId && list.length - from === 1 ? [as(trimmed(first))] : [];
    }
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
  if (list.length === 3 && /^[/|]$/.test(list[1]!.text) && before.field === 'password')
    return [as(trimmed(list[2]!))];
  const not = list.findIndex((t, i) => i > from && NOT.test(bare(t.text)));
  const to = (not < 0 ? list.length : not) - 1;
  const run = list.slice(from, to + 1);
  const isMade = isOdd(first.text) || (/-/.test(first.text) && !isAddress(first.text));
  if (isMade && run.length === 1) return [as(trimmed(first))];
  if (isNumber(first.text) && run.length === 1) return [as(trimmed(first))];
  if (run.some((t) => t.text.endsWith('?'))) return [];
  // Plain words are a value only when one was named and not given yet, or in the words of a correction.
  const isAsked = !before.gave && list.length - from <= 5;
  const isMeant = before.gave && isTakenBack && run.length <= 4;
  if (!(isAsked || isMeant) || !run.every((t) => isSimple(t) || /^\d+$/.test(plainText(t)))) return [];
  if (run.some(isRemark)) return [];
  return [as(span(list, from, to))];
}

/** After a card come the date it ends and the figures on its back. */
function restOfCard(list: readonly Token[], as: (t: Token, field?: string) => Found): Found[] {
  const out: Found[] = [];
  const isOnly = list.every((t) => {
    const w = bare(t.text);
    return hasDigit(t.text) || /^[/,&+-]$/.test(t.text) || CARD_WORDS.has(w);
  });
  if (!isOnly) return [];
  for (const t of list) {
    const said = plainText(t);
    const start = t.start;
    if (/^(?:0[1-9]|1[0-2])\/(?:\d{4}|\d{2})$/.test(said))
      out.push(as({ text: '', start, end: start + said.length }, 'expiry'));
    else if (/^\d{3,4}$/.test(said)) out.push(as({ text: '', start, end: start + said.length }, 'code'));
  }
  return out;
}
const CARD_WORDS = wordSet(
  'exp expires expiry expiration valid until thru through good and the it its it’s is date code cvv cvc cid security number',
  'says reads front says: on back of with pin bis gültig und der das code prüfziffer vence caduca y el código expire et le valable scade e il',
);
