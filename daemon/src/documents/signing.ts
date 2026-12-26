import {
  asksToSign,
  dayAskedIn,
  isAskedOf,
  isInvitation,
  isOnlyDay,
  isPlaceToSign,
  isRequest,
} from './pdf/owners-fields.ts';
import { isFirm, kindOfWord } from './signing-words.ts';

/**
 * Whether somebody has signed, by one rule for PDF, Word and Excel (R-548). `signed`: a caption for signing, or a word that
 * people and programs put before their name, together with the name of a person. `cannot tell`: it may be one. Only what is
 * `signed` is held, and only that is ever taken out. Null: nobody has signed with it.
 */
export type Verdict = 'signed' | 'cannot tell' | null;

/** A piece of a text. */
export interface Span {
  from: number;
  to: number;
}
/** Somebody's name, with the day behind it. */
export interface Person extends Span {
  who: string;
  /** Nothing else follows but what they are. In a sentence that goes on somebody only speaks of them. */
  isAlone: boolean;
  /** A day behind words in brackets that are no part of the signature: `Ana Example (Tenant), 4 March 2026`. */
  day: Span | null;
}

const MONTH_DAY = String.raw`\d{1,2}\.?\s+(?:de\s+)?\p{L}{3,10}\.?,?\s+(?:de\s+)?\d{4}|\p{L}{3,10}\.?\s+\d{1,2},?\s+\d{4}`;
const DAY = String.raw`(?:${MONTH_DAY}|\d{1,4}\s?[./-]\s?\d{1,2}\s?[./-]\s?\d{2,4})`;
const HOUR = String.raw`(?:T?\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s?[ap]\.?m\.?)?(?:\s?(?:Z|UTC|GMT|Uhr|CES?T|[+-]\d{2}[':]?\d{2}'?))?)`;
const LEAD = new RegExp(
  String.raw`^[\s:]*(?:[\s,;]*(?:${DAY}|(?:dr|prof|mrs?|ms|mx|herrn?|frau|sra?|do\u00f1a|mme|mlle|mag|dipl\.-ing|ing|i\.\s?[av]|ppa|p\.\s?p)\.?(?=\s)))*[\s,;]*`,
  'iu',
);
/** Brackets that hold a day or words of signing and nothing else: `(signed on 4 March 2026)`. */
const OF_SIGNING = String.raw`\((?:[\s,;]|:(?=\s)|${DAY}|${HOUR}|(?:e-?)?sign(?:ed|ature)|digital(?:ly)?|electronic(?:ally)?|elektronisch|(?:unter|ge)zeichnet|unterschrieben|unterschrift|signiert|gez\.|firmad[oa]|firma|sign[e\u00e9]e?|on|am|el|le|at|um|by|dated?|datum|fecha)+\)`;
const tailOf = (brackets: string): RegExp =>
  new RegExp(String.raw`^(?:[\s,;|\u2013-]*(?:(?:on|am|el|le)\s+)?(?:${DAY}|${HOUR}|${brackets}))+`, 'iu');
/** What goes with a name, and all that may follow it while nobody only speaks of somebody. */
const [TAIL, BEHIND] = [tailOf(OF_SIGNING), tailOf(String.raw`\([^()]*\)`)];
const WHEN = new RegExp(String.raw`${DAY}(?:[\s,]*${HOUR})?`, 'iu');
const IS_DAY = new RegExp(String.raw`^${DAY}`, 'iu');
const SMALL = /^(van|von|vom|zu|zur|der|den|de|del|della|di|da|dos|du|la|le|el|al|bin|ibn)$/iu;
const NAME = /^\p{Lu}[\p{L}\p{M}'\u2019.-]*$/u;
/** What is no name is longer, or has more words. */
const [MOST_WORDS, LONGEST] = [5, 200];

/** The name of a person at the start of a text. `mayBeOne`: one word is enough, as a sign before it says what it is. */
export function personAt(text: string, mayBeOne = false): Person | null {
  if (text.length > LONGEST) return null;
  const from = LEAD.exec(text)?.[0].length ?? 0;
  let [to, sure, words] = [from, 0, 0];
  for (const m of text.slice(from).matchAll(/[^\s,;()|_]+/gu)) {
    const [word] = m;
    const at = from + m.index;
    // Between two names stand small words of theirs and nothing else, and `March 4, 2026` begins as a name does.
    const between = text.slice(to, at).trim();
    if (words > 0 && between !== '' && !between.split(/\s+/).every((w) => SMALL.test(w))) break;
    if (words > 0 && SMALL.test(word)) continue;
    const kind = NAME.test(word) && !IS_DAY.test(text.slice(at)) ? kindOfWord(word) : 'word';
    if (kind === 'word' || kind === 'ending' || words === MOST_WORDS) break;
    if (kind === 'name' && word.replaceAll(/\P{L}/gu, '').length > 1) sure++;
    words++;
    to = at + word.length;
  }
  const who = text.slice(from, to).replaceAll(/\s+/gu, ' ');
  const isOne = mayBeOne && words === 1 && who.length > 2 && !/^[\p{Lu}.]{1,5}$/u.test(who);
  if (sure === 0 || (words < 2 && !isOne)) return null;
  const end = to + (BEHIND.exec(text.slice(to))?.[0].length ?? 0);
  to += TAIL.exec(text.slice(to))?.[0].length ?? 0;
  // What stands within brackets that stay belongs to them.
  const kept = text.slice(to, end).replaceAll(/\([^()]*\)/g, (b) => ' '.repeat(b.length));
  const when = WHEN.exec(kept);
  const day = when === null ? null : { from: to + when.index, to: to + when.index + when[0].length };
  const rest = text
    .slice(end)
    .replaceAll(/[\s\p{P}|_]+/gu, ' ')
    .trim();
  const isAlone = rest === '' || (rest.split(' ').length <= 4 && !isFirm(rest) && isAskedOf(rest));
  return { from: text.length - text.trimStart().length, to, who, isAlone, day };
}

/** A name that stands alone near a caption: written with large letters, or as people type it in haste. */
export function isNameNear(text: string): boolean {
  const said = text.trim();
  if (personAt(said)?.isAlone === true) return !isFirm(said);
  const words = said.split(/\s+/);
  return (
    /^[\p{Ll}\s.'\u2019-]+$/u.test(said) &&
    words.length > 1 &&
    words.length < 4 &&
    !words.every((w) => SMALL.test(w)) &&
    words.every((w) => w.length > 1 && (SMALL.test(w) || kindOfWord(w) === 'name'))
  );
}

/** Words for one that signs, or a thing whose name begins with `Signature`. Nobody signs at such words. */
const NO_PLACE =
  /signature\W+(dish|drink|cocktail|style|look|sound|scent|series|collection|edition|move|menu|recipe|page|block|card|pad|book|bank|bread|sauce|blend|colou?r|event|service|room|suite|loan)(e?s)?(?!\p{L})|(?<!\p{L})(e-?mail|no|without|sample|ohne|sin|sans)\s+(signature|unterschrift|firma)/iu;
/** Such captions ask for a signature, and as often for the name of somebody or for what has become of it. */
const OF_NAMES =
  /(?<!\p{L})(names?|nombre|nom|initials?|initialen|iniciales|initiales|paraphen?|handzeichen|signator(y|ies)|signers?|unterzeichner(in)?|firmantes?|signataires?)(?!\p{L})|^\W*(signed( by)?|unterschrieben von|firmado por|sign[e\u00e9] par)\W*$/iu;
const OF_STATE = /(?<!\p{L})(status|required|needed|pending|missing|erforderlich|fehlt|fehlende)(?!\p{L})/iu;
/** `hand`: a pen line there is a signature or the initials of somebody, and a name may as well be printed. */
export type Kind = 'sure' | 'hand' | 'weak';

/** Whether words ask for a signature: surely, or perhaps for something else as well. */
export function captionOf(text: string, isSpanish: boolean): Kind | null {
  const words = text.replaceAll(/\([^()]*\)/g, ' ').trim() || text.trim();
  if (/^\W*(by|per)\W*$/iu.test(words)) return 'weak';
  if (NO_PLACE.test(words)) return null;
  if (!isPlaceToSign(text, isSpanish) && !asksForBoth(text)) return null;
  // `Firma del Sol` is a company outside of a Spanish text.
  if (OF_STATE.test(words) || (!isSpanish && /^\W*firma(?!\p{L})/iu.test(words))) return 'weak';
  if (OF_NAMES.test(words)) return 'hand';
  return isRequest(words) ? 'sure' : 'weak';
}
const asksForBoth = (text: string): boolean =>
  text.length <= 60 &&
  asksToSign(text) &&
  dayAskedIn(text) !== null &&
  /[,/&+;]|\s(and|und|y|e|et)\s/iu.test(text);

/** Where a text stands: behind its caption in one text, in the cell or the field for it, or only near it. */
export type Where = 'behind' | 'beside' | 'field' | 'near';
/** Whether somebody has signed with this text at a caption of this kind. */
export function judge(value: string, kind: Kind, where: Where): Verdict {
  const text = value.trim();
  if (text === '' || isInvitation(text)) return null;
  if (where === 'near') return isNameNear(text) ? 'cannot tell' : null;
  const person = personAt(text);
  if (person !== null) {
    if (person.isAlone) return kind === 'sure' && !isFirm(text) ? 'signed' : 'cannot tell';
    return isSentence(text.slice(person.to)) ? null : 'cannot tell';
  }
  return saysNothing(text) ? null : 'cannot tell';
}
/** What goes on in small letters behind a name speaks of somebody. */
const isSentence = (rest: string): boolean => /^\s+\p{Ll}+(\s+\P{Lu}+)+$/u.test(rest);
/** Words of state, labels, and sentences. */
function saysNothing(text: string): boolean {
  if (!/[\p{L}\d]/u.test(text)) return /^[\s\p{Pd}_.,;:/\\|\u2026]*$/u.test(text);
  if (isOnlyDay(text)) return false;
  const words = text.split(/[\s,;()/]+/u).filter((w) => /\p{L}/u.test(w));
  // Large letters alone may be the initials of somebody.
  if (/^[\p{Lu}.]{1,5}$/u.test(text))
    return /^(NO|YES|NONE|NA|N\.A\.|TBD|TBA|TBC|OK|JA|NEIN|SI|OUI|NON|VOID)$/u.test(text);
  const kinds = words.map(kindOfWord);
  // `Will Follow` says what is to come. `Mark Fleming` and `A. Kunde` may be somebody.
  const isSaid = words.some((w, i) => kinds[i] === 'word' && w.replaceAll(/\P{L}/gu, '').length > 1);
  // `Mark, Tenant` is somebody and what they are.
  const isWithRole = kinds[0] === 'either' && isAskedOf(words.slice(1).join(' '));
  if (isSaid && !isWithRole && !kinds.includes('name')) return true;
  const said = kinds.filter((k) => k === 'word' || k === 'ending').length;
  return said === words.length || (words.length > 4 && said > 0);
}

/** A signature that says of itself that it is one, wherever it stands in a text. */
export interface Mark extends Span {
  text: string;
  who: string | null;
  is: Exclude<Verdict, null>;
  /** The day behind a caption of its own, as programs write it. */
  day?: Span & { text: string };
}
const BY_SOMEBODY = /(?<![\p{L}\d/])\/s\/|(?<!\p{L})gez\./giu;
const BY_PROGRAM =
  /(?<=^|[:.!;]\s*)\s*(?:(?:(?:digitally|electronically) )?signed (?:(?:digitally|electronically) )?by(?::|(?=\s))|e-?signed by:?|(?:electronic|digital) signature:|(?:digital |elektronisch )?(?:unterschrieben|unterzeichnet|signiert) von:?|gezeichnet:?|firmado (?:digitalmente |electr[o\u00f3]nicamente )?por:?|sign[e\u00e9] (?:[\p{L}]+ment )?par:?)(?:(?<=:)|(?=\s))/giu;
/** `Signed by` without a colon also stands in what somebody writes about a signature. */
const PLAIN = /^\s*(signed|unterschrieben|unterzeichnet|firmado|sign[e\u00e9]) (by|von|por|par)$/iu;
const ITS_DAY = new RegExp(
  String.raw`^(?:[\s,;]|\([^()]*\))*(?:date|datum|fecha|on|am)\s*:?\s*(${DAY}(?:[\s,]*${HOUR})?)`,
  'iu',
);
const PIECE = /(?:(?!\t|\n|\ufffc| {3,}).)+/gsu;

const MAY_SIGN = /\/s\/|gez|sign|unterschr|unterz|firmad/iu;
export function marksIn(text: string): Mark[] {
  const out: Mark[] = [];
  if (!MAY_SIGN.test(text)) return out;
  for (const piece of text.matchAll(PIECE)) {
    const [said] = piece;
    if (!MAY_SIGN.test(said)) continue;
    const all = [
      ...[...said.matchAll(BY_SOMEBODY)].map((m) => ({ m, isPlain: false, isHand: true })),
      ...[...said.matchAll(BY_PROGRAM)].map((m) => ({ m, isPlain: PLAIN.test(m[0]), isHand: false })),
    ].sort((a, b) => a.m.index - b.m.index);
    for (const [i, { m, isPlain, isHand }] of all.entries()) {
      const next = all[i + 1]?.m.index ?? said.length;
      const begins = m.index + m[0].length;
      const rest = said.slice(begins, next);
      const from = m.index + (m[0].length - m[0].trimStart().length);
      const isSlash = /^\/s\/$/iu.test(m[0]);
      // However much stands behind it, `/s/` says what the name after it is.
      const person = personAt(isSlash ? rest.slice(0, LONGEST) : rest, !isPlain);
      if (person === null) {
        // Behind a sign that nothing else has, whatever it is may be somebody.
        const own = rest.trim();
        const isLong = own.length > 60 || (/^\p{Ll}/u.test(own) && own.split(/\s+/).length > 3);
        if (own === '' || isLong || isPlain || isInvitation(own) || saysNothing(own)) continue;
        out.push(at(piece.index, said, from, begins + rest.trimEnd().length, null, 'cannot tell'));
        continue;
      }
      const day = ITS_DAY.exec(rest.slice(person.to));
      // `gez.` also stands for a drawing or a plan, and a sentence may speak of who has signed.
      const isOpen = isSlash || !isHand || /(^|[:.,;!)])\s*$/u.test(said.slice(0, m.index));
      const behind = rest.slice(person.to);
      const [, follows = ''] = /^[\s,&]*([\p{L}.]+)/u.exec(behind) ?? [];
      const isOfFirm = isFirm(person.who) || isFirm(follows);
      const isWhole = person.isAlone || day !== null || (isHand && !/^\s+\p{Ll}/u.test(behind));
      const isSure = isOpen && isWhole && !isPlain && !isOfFirm && (isSlash || /\s/.test(person.who));
      const mark = at(
        piece.index,
        said,
        from,
        begins + person.to,
        person.who,
        isSure ? 'signed' : 'cannot tell',
      );
      if (day !== null) {
        const [whole, own = ''] = day;
        const start = piece.index + begins + person.to + whole.length - own.length;
        mark.day = { from: start, to: start + own.length, text: own };
      } else if (person.day !== null) {
        const { from, to } = person.day;
        const base = piece.index + begins;
        mark.day = { from: base + from, to: base + to, text: rest.slice(from, to) };
      }
      out.push(mark);
    }
  }
  return out;
}
const at = (
  base: number,
  said: string,
  from: number,
  to: number,
  who: string | null,
  is: Mark['is'],
): Mark => ({
  ...{ from: base + from, to: base + to, text: said.slice(from, to), who, is },
});

/** Whether a text surely reads as somebody's signature that did not stand in the old one. Only the owner signs. */
export function signsAnew(was: string, now: string): boolean {
  const old = marksIn(was).map((m) => m.text);
  return marksIn(now).some((m) => m.is === 'signed' && !old.includes(m.text));
}

/** Words that a letter ends with. What stands below them may be a signature. */
export const isEnd = (text: string): boolean => text.length < 60 && END.test(text);
const END =
  /^\W*(yours( \p{L}+)?|sincerely( yours)?|((with )?(kind|best|warm) )?(regards|wishes)|respectfully( \p{L}+)?|mit (freundlich|best)en gr(\u00fc(\u00df|ss)en|u(\u00df|ss))|(freundliche|beste|viele) gr\u00fc(\u00df|ss)e|hochachtungsvoll|cordialement|atentamente|((cordiales|atentos|un) )?saludos?( cordial(es)?)?)\W*$/iu;
const PARTY =
  /^\W*(the |der |die |el |la |le )?(tenant|landlord|landlady|lessee|lessor|buyer|purchaser|seller|vendor|employer|employee|client|customer|contractor|borrower|lender|licensor|licensee|applicant|witness|guarantor|owner|mieter|vermieter|k\u00e4ufer|verk\u00e4ufer|arbeitgeber|arbeitnehmer|auftraggeber|auftragnehmer|kunde|zeuge|antragsteller|arrendador|arrendatario|inquilino|propietario|comprador|vendedor|testigo|cliente|bailleur|locataire|acheteur|vendeur|employeur|t\u00e9moin)(in|s|\(in\)|\(s\))?\W*$/iu;
/** A word for one of those who sign a contract, alone, as it stands below their line. */
export const isParty = (text: string): boolean => PARTY.test(text);

/** The day in a text at a caption for one, where nothing else is meant by it. */
export function dayIn(caption: string, value: string): Span | null {
  if (dayAskedIn(caption) === null || !isDayOfSigning(caption)) return null;
  const m = WHEN.exec(value);
  if (m !== null) return { from: m.index, to: m.index + m[0].length };
  const own = value.trim();
  return /^[\d\s./:-]{3,}$/u.test(own)
    ? { from: value.indexOf(own), to: value.indexOf(own) + own.length }
    : null;
}
/** `Date`, `Place, date` and `Date signed`. The day of a contract or of a birth is another one. */
export const isDayOfSigning = (caption: string): boolean => {
  const asked = dayAskedIn(caption);
  const rest = caption
    .replaceAll(
      /\([^()]*\)|(?<!\p{L})(date[ds]?|fecha|dato|data|dagtekening|today['\u2019]?s?|place|ort|lugar|lieu|time|uhrzeit)(?!\p{L})/giu,
      ' ',
    )
    .replaceAll(/(?<!\p{L})[dmyjta]{1,4}([\s./-][dmyjta]{1,4}){1,2}(?!\p{L})/giu, ' ');
  return asked === 'of signing' || (asked === 'any' && isAskedOf(rest));
};
