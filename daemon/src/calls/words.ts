import { PLACEHOLDERS, STAND_IN } from '../redact/patterns.ts';
import type { Wish } from './types.ts';

/* What no call is made for, by the words of the bot. The signature of the owner stands behind it: these only keep a sheet
   from being put up that nobody should sign. */

const NOT_CALLED =
  /\b(?:hospitals?|hospices?|nursing homes?|care homes?|assisted living|memory care|emergency|urgent care|poison control|crisis|suicide|police|sheriff|fire (?:department|station)|ambulance|911)\b/iu;
const SELLS =
  /\b(?:sell(?:s|ing)?|advertis\w*|promot(?:e|es|ing|ion|ions|ional)|marketing|special offer|sales pitch|sponsor\w*|donat\w*|fundrais\w*|survey|vote for|campaign|our (?:products?|services?|company))\b/iu;
const OBLIGES =
  /\b(?:(?:credit|debit|gift) cards?|card (?:number|details)|cvv|cvc|expir(?:y|ation) date|deposits?|prepay\w*|pre-?pay\w*|pay|pays|paying|payments?|bank account|routing number|iban|wire transfer|contracts?|subscri\w*|social security|ssn|passwords?|pass ?codes?|pin (?:code|number))\b/iu;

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
  if (NOT_CALLED.test(w.business)) return 'hospitals, care homes and emergency services are not called';
  if (all.some((x) => SELLS.test(x))) return 'no call is made to sell, to advertise or to ask for money';
  if (all.some((x) => OBLIGES.test(x)))
    return 'a call names no card, deposit, payment or contract: the owner does that themselves';
  if ([w.business, ...all].some(hasGap)) return 'a secret is not told on the telephone';
  if (all.some(hasSecretDigits)) return 'a number that looks like that of a card or an identity is not told';
  return null;
}

/** Of words that are spoken: a stand-in for a secret, a card, or the number of an identity. */
export const holdsSecret = (text: string): boolean => hasGap(text) || hasSecretDigits(text);
/** Of words that are spoken: they are about paying or signing. */
export const obliges = (text: string): boolean => OBLIGES.test(text);
