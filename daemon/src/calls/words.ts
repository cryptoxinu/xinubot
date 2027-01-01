import { PLACEHOLDERS, STAND_IN } from '../redact/patterns.ts';
import type { Wish } from './types.ts';

/* What may be asked for and told on a telephone is the owner's to decide: they order the call or sign its sheet (R-547,
   R-699). No list of words judges that here. What stays is what nobody ever means to say aloud: a secret and a card. */

const digitsOf = (text: string): string[] =>
  (text.match(/\d(?:[ -]?\d){12,18}/gu) ?? []).map((x) => x.replace(/\D/g, ''));
/** The check digit that every card number has. */
const isCard = (digits: string): boolean =>
  [...digits].reverse().reduce((sum, c, i) => {
    const n = Number(c) * (i % 2 === 0 ? 1 : 2);
    return sum + (n > 9 ? n - 9 : n);
  }, 0) %
    10 ===
  0;
/** What the redactor has put where a secret stood: nobody could say it on a telephone, and nobody should. */
const hasGap = (text: string): boolean => text.search(PLACEHOLDERS) >= 0 || text.search(STAND_IN) >= 0;
const hasSecretDigits = (text: string): boolean =>
  /\b\d{3}-\d{2}-\d{4}\b/u.test(text) || digitsOf(text).some(isCard);

/** Why no sheet is put up for this, in words for the bot; null: nothing in it forbids that. */
export function wordsForbid(
  w: Pick<Wish, 'business' | 'asks' | 'tells' | 'mayAgree' | 'opens'>,
): string | null {
  const all = [w.asks, ...w.tells, ...w.mayAgree, ...(w.opens === undefined ? [] : [w.opens])];
  if ([w.business, ...all].some(hasGap)) return 'a secret is not told on the telephone';
  if (all.some(hasSecretDigits)) return 'a number that looks like that of a card or an identity is not told';
  return null;
}

/** Of words that are spoken: a stand-in for a secret, a card, or the number of an identity. */
export const holdsSecret = (text: string): boolean => hasGap(text) || hasSecretDigits(text);

const PAYING =
  /\b(?:cards?|cvv|cvc|deposits?|prepay\w*|pre-?pay\w*|pay|pays|paying|payments?|bank account|routing number|iban|wire transfer|contracts?|subscri\w*|social security|ssn|passwords?|pass ?codes?|pin (?:code|number))\b/giu;
/**
 * Of words that are spoken without the owner: they bind them to a payment or a contract that the sheet does not name. A
 * question binds to nothing.
 */
export function obliges(text: string, signed: string): boolean {
  const known = signed.toLowerCase();
  // Whoever has signed for a deposit has signed for paying it.
  const isPaid = /\b(?:deposits?|(?:pre-?)?pay\w*)\b/iu.test(signed);
  return text
    .split(/(?<=[.!?])\s+/u)
    .filter((x) => !x.trim().endsWith('?'))
    .some((x) =>
      (x.match(PAYING) ?? []).some((w) => !known.includes(w.toLowerCase()) && !(isPaid && /^pay/iu.test(w))),
    );
}
