import { isColumn } from '../clauses.ts';
import { cueOf } from '../cues.ts';
import type { Found, Kind } from '../kinds.ts';
import { isMoment } from '../moment.ts';
import { NAMES_A_SERVICE } from '../suspect.ts';
import { type Token, bare, endsClause, hasDigit, isAddress, tokens, wordSet } from '../text.ts';

/*
 * What becomes of the reader's answer. A text from outside can say to the small model whatever it likes, so its answer
 * is no instruction and no text of ours: it can only mark places in the message, and code decides what they are.
 */

interface Place {
  start: number;
  end: number;
}

const MOST_LINES = 60;
const SHORTEST = 2;
const STANDS_FOR_ANOTHER = /\[(?:vault|removed): [^\][\n]{0,400}\]/g;

const holds = (list: readonly Place[], p: Place): boolean =>
  list.some((x) => x.start < p.end && p.start < x.end);

/** The places that a value of the answer names, whoever has taken them. */
export const placesNamed = (text: string, value: string): Place[] => {
  const it = named(text, value);
  return it === undefined ? [] : placesOf(text, it);
};
/** What a line of the answer names, word for word as it stands in the message. */
function named(text: string, line: string): string | undefined {
  const whole = line.trim();
  // A sign of a list or a quote is only one when the message does not say it: "- 4471" can be the value itself.
  const tries = [
    whole,
    whole.replace(/^(?:[-*•]|\d{1,2}[.)])\s+/, ''),
    whole.replace(/^["'`“„]|["'`”]$/g, ''),
  ];
  return tries.find((s) => s.length >= SHORTEST && text.includes(s));
}
/** Each place where it stands as a word of its own. */
function placesOf(text: string, value: string): Place[] {
  const out: Place[] = [];
  for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + value.length)) {
    const end = at + value.length;
    const isPart = (inside: string | undefined, beside: string | undefined): boolean =>
      /[\p{L}\d]/u.test(inside ?? '') && /[\p{L}\d]/u.test(beside ?? '');
    if (!isPart(value[0], text[at - 1]) && !isPart(value.at(-1), text[end])) out.push({ start: at, end });
  }
  return out;
}

/** A number after one of these is known to many and opens nothing. */
const REFERENCE = wordSet(
  'uuid guid employee staff zip postal postcode plz confirmation conf booking reservation order invoice ticket case tracking parcel flight train',
  'bus tram room error errors commit branch build digest hash sha checksum reference ref version release model vehicle',
  'meeting desk seat platform page chapter lot channel promo ending ends isbn doi edition bestellung rechnung buchung personal',
  'contract vertrag contrato contrat colour color farbe ral pantone flug zug zimmer pedido factura reserva vuelo tren commande facture vol ordine fattura fatura encomenda bestelling',
);
/** What can stand between such a word and its number. */
const FILLS = wordSet(
  'code codes number numbers no nr num id ids is was are says reads starts begins ends ending with in on the a my our for',
  'of it its nummer número numéro numero ist es est',
);
/** "The case number at the insurance is", "order number for the wifi box": it says itself what it is, whatever follows. */
function isNumberOfAThing(before: readonly Token[]): boolean {
  const clause = before.slice(before.findLastIndex(endsClause) + 1).map((t) => bare(t.text));
  const at = clause.findLastIndex((w, i) => REFERENCE.has(w) && OF_A_THING.test(clause[i + 1] ?? ''));
  return at >= 0 && !clause.slice(at + 2).some((w) => /^(?:and|und|y|et|e)$/.test(w) || hasDigit(w));
}
const OF_A_THING = /^(?:numbers?|no|nr|num|id|nummer|número|numero|numéro)$/;
const OF = /^(?:for|of|at|in|on|from)$/;
/** "The confirmation number is XK4T9Q", "commit a0db6de". */
export function isReference(before: readonly Token[]): boolean {
  if (isNumberOfAThing(before)) return true;
  let [names, isNamed] = [0, false];
  for (const t of before.toReversed()) {
    if (endsClause(t)) return false;
    const word = bare(t.text);
    // "In case: danaRocks1990"
    if (word === 'case' && bare(before[before.indexOf(t) - 1]?.text ?? '') === 'in') return false;
    // "Ends in 40TR" by itself is the rest of a value, and "the card ending 4242" one that is known.
    const isFirst =
      t === before[0] || (t === before[1] && /^(?:and|then|it|und|y|et|e)$/.test(bare(before[0]!.text)));
    if (isFirst && /^end(?:s|ing)$/.test(word)) return false;
    if (isNamed && OF.test(word)) isNamed = false;
    if (REFERENCE.has(word)) return !isNamed;
    if (word === '' || FILLS.has(word)) continue;
    // "The zip for the office is": what the number is for. A lock is no such thing, its number is a code.
    if (names > 0 || cueOf(word) !== undefined) return false;
    [names, isNamed] = [1, true];
  }
  return false;
}
/** "Order the filter", then its number alone. */
const ORDERS =
  /^\W*(?:(?:can you|could you|please|pls) )?(?:re)?(?:order|buy|get|book|track|return|bestell\p{L}*|kauf\p{L}*|pide|compra|commande|achète|ordina)(?!\p{L})/iu;
/** "The magic word is please" */
const COURTESY = /^(?:please|thanks|thank you|bitte|danke|por favor|gracias|merci|per favore|grazie)$/i;
/** What a manual writes where a value belongs. */
const EXAMPLE = /^(?:[A-Z_]+=)?(?:your[-_ ]|<|\$\{?[A-Z_]|x{4}|\*{3})/i;

/** The name of a secret in the words themselves: "la contraseña del wifi" is what somebody shall be told. */
const NAMES_IT =
  /pass(?:word|wort|code|phrase)|contrase[ñn]a|mots? de passe|kennwort|wachtwoord|(?<!\p{L})(?:log-?in|zugangsdaten|credentials)(?!\p{L})/iu;
/** "The one with dads email", "i know i know", "ask me again tonight": somebody speaks, and these are no value. */
const SPEAKS =
  /^(?:(?:the|same|das|der|die|la|el|le) (?:one|same|other|usual|gleiche|selbe|misma|mismo|même)|i|we|you|he|she|they|it|what|whatever|ask|found|ich|wir|er|sie|es|was|frag|yo|lo|que|je|il|elle|on|under|behind|beneath|unter|hinter|debajo|detrás|sous|derrière|sotto|dietro) \S/iu;
/** Several words that say something of a secret or ask for one. */
const isTalk = (value: string): boolean => {
  if (isColumn(value)) return true;
  const words = tokens(value);
  if (words.length < 2) return false;
  if (REFERENCE.has(bare(words[0]!.text))) return true;
  return SPEAKS.test(value) || (!hasDigit(value) && NAMES_IT.test(value));
};

/** What was said before the number of a thing: that it is bought, or "Which model is your machine?". */
function isOfAThing(said: string): boolean {
  const words = tokens(said).map((t) => bare(t.text));
  if (words.some((w) => cueOf(w) !== undefined)) return false;
  return ORDERS.test(said) || (said.endsWith('?') && words.some((w) => REFERENCE.has(w)));
}

/** The value belongs to the word for a secret beside it, before it rather than after it, and in its own sentence. */
function kindOf(text: string, p: Place, list: readonly Token[]): Pick<Found, 'kind' | 'field'> {
  const from = list.findLastIndex(
    (t) => t.start < p.start && (endsClause(t) || text.slice(t.end, p.start).startsWith('\n')),
  );
  const before = list.filter((t, i) => i > from && t.end <= p.start);
  const after = list.filter((t) => t.start >= p.end);
  const end = after.findIndex(endsClause);
  const near = [...before.toReversed(), ...after.slice(0, end < 0 ? undefined : end + 1)];
  const cue = near.map((t) => cueOf(bare(t.text))).find((c) => c !== undefined);
  if (cue !== undefined) return { kind: cue.kind, field: cue.field === 'routing' ? 'number' : cue.field };
  const value = text.slice(p.start, p.end);
  if (/^[\d\s#*.-]{2,12}$/.test(value)) return { kind: 'code', field: 'code' };
  const isLogin = NAMES_A_SERVICE.test(text) || list.some((t) => isAddress(t.text));
  return isLogin ? { kind: 'login', field: 'password' } : NOTE;
}
/** The places of words that the answering model names, which code has not taken (R-312, step 5). */
export function quoted(text: string, quote: string, taken: readonly Place[]): Found[] {
  const list = tokens(text);
  const closed = [...text.matchAll(STANDS_FOR_ANOTHER)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }));
  return placesOf(text, quote)
    .filter((p) => !holds(closed, p) && !holds(taken, p))
    .map((p) => ({ ...p, ...kindOf(text, p, list), by: 'model' }));
}
const NOTE = { kind: 'note' as Kind, field: 'text' };

/** Between a user name and its password. */
const JOINED =
  /^\s*(?:[-–/|:,]|(?:and|then|with|pass|pw|password|und|y|et|e|en)(?!\p{L}))[\s\p{P}]*(?:(?:then|with|pass|pw|password)\s*)?$/u;

/**
 * The parts of the message that the answer names and that code has not taken. A line that does not stand in the message
 * is dropped, and so is what code knows to be no secret. `before`: what was said just before, which can say that a
 * number is a time.
 */
export function marks(
  text: string,
  answer: readonly string[],
  found: readonly Found[],
  before = '',
): Found[] {
  const list = tokens(text);
  const closed = [...text.matchAll(STANDS_FOR_ANOTHER)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }));
  const taken: Place[] = [...found, ...closed];
  const last = before.split('\n').at(-1) ?? '';
  const own: Place[] = [];
  const values = [...new Set(answer.slice(0, MOST_LINES).flatMap((l) => named(text, l) ?? []))];
  // The longest first: a value that is a part of another one is that one.
  for (const value of values.sort((a, b) => b.length - a.length)) {
    if (isAddress(value) || EXAMPLE.test(value) || /^https?:\/\/[^@]*$/.test(value)) continue;
    if (!/[\p{L}\d]/u.test(value)) continue;
    if (isMoment(value, `${before}\n${text}`) || COURTESY.test(value)) continue;
    if (value === text.trim() && hasDigit(value) && isOfAThing(last)) continue;
    // "Password" is the name of what is looked for.
    if (tokens(value).length === 1 && !hasDigit(value) && cueOf(bare(value)) !== undefined) continue;
    if (isTalk(value)) continue;
    for (const p of placesOf(text, value)) {
      if (own.some((x) => x.start <= p.start && p.end <= x.end) || holds(closed, p)) continue;
      if (taken.some((x) => x.start <= p.start && p.end <= x.end)) continue;
      // "Everybody gets into the room with walnut tree": a reference is a number.
      if (hasDigit(value) && isReference(list.filter((t) => t.end <= p.start))) continue;
      own.push(p);
    }
  }
  own.sort((a, b) => a.start - b.start);
  return own.map((p, i): Found => {
    const next = own[i + 1] ?? found.find((f) => f.start >= p.end && f.field === 'password');
    const isName =
      next !== undefined &&
      !/\s/.test(text.slice(p.start, p.end)) &&
      !hasDigit(text.slice(p.start, p.end)) &&
      hasDigit(text.slice(next.start, next.end)) &&
      JOINED.test(text.slice(p.end, next.start));
    return isName
      ? { ...p, kind: 'login', field: 'user', by: 'reader' }
      : { ...p, ...kindOf(text, p, list), by: 'reader' };
  });
}
