import { cueOf } from './cues.ts';
import { type Token, bare, endsClause, hasDigit, tokens, wordSet } from './text.ts';

/*
 * The number of a parcel, an order, a claim. Many people know it and it opens nothing, so it is no secret whatever the
 * reader says of it, unless a word for a secret stands with it. So is the number of a customer (R-551), of a machine, a
 * member, a patient or a pupil: a number of a thing is no secret by itself.
 */

interface Place {
  start: number;
  end: number;
}

/** The sum of the digits, each times its weight in turn. */
const weighed = (digits: string, weights: readonly number[]): number =>
  [...digits].reduce((sum, d, i) => sum + Number(d) * (weights[i % weights.length] ?? 0), 0);

/** The universal postal form: "RB123456785GB", with its check digit. */
function isPostal(s: string): boolean {
  const [, digits = '', check = ''] = /^[A-Z]{2}(\d{8})(\d)[A-Z]{2}$/.exec(s) ?? [];
  if (digits === '') return false;
  const rest = 11 - (weighed(digits, [8, 6, 4, 2, 3, 5, 9, 7]) % 11);
  return Number(check) === (rest === 10 ? 0 : rest === 11 ? 5 : rest);
}
/** UPS: "1Z999AA10123456784". A letter counts as its place in the alphabet, two further, and only its last digit. */
function isUps(s: string): boolean {
  if (!/^1Z[A-Z\d]{15}\d$/.test(s)) return false;
  const digits = [...s.slice(2, -1)].map((c) => (/\d/.test(c) ? c : String((c.charCodeAt(0) - 63) % 10)));
  return (10 - (weighed(digits.join(''), [1, 2]) % 10)) % 10 === Number(s.at(-1));
}
/** The label of a parcel at DHL ("00340…") and at the post of the United States ("9400…"), checked as every barcode is. */
const isLabel = (s: string): boolean =>
  /^(?:00\d{18}|9[1-5]\d{18}|9[1-5]\d{20})$/.test(s) &&
  (10 - (weighed([...s.slice(0, -1)].reverse().join(''), [3, 1]) % 10)) % 10 === Number(s.at(-1));
/** The order of the largest shop, its parcels, and those of DHL: no check digit, and a form that nothing else has. */
const OF_A_SHOP = /^(?:\d{3}-\d{7}-\d{7}|TBA\d{12}|JJ?D\d{14,20})$/;
/** A public form that says itself what it is. */
export function isPublicNumber(said: string): boolean {
  const s = said.replace(/[ ]/g, '').replace(/^#|[.,;:!?)]+$/g, '');
  return OF_A_SHOP.test(s) || isUps(s) || isPostal(s) || isLabel(s);
}

/** A thing that has a number of its own. Whatever number stands in one clause with it and no secret is that. */
const THING = wordSet(
  'order orders ordered parcel parcels package packages tracking track trackingnumber shipment shipping delivery reference ref quote quotation',
  'application claim invoice receipt ticket case booking reservation confirmation return refund complaint serial',
  'bestellung bestellnummer bestellnr auftrag auftragsnummer sendung sendungsnummer paket paketnummer lieferung rechnung',
  'rechnungsnummer angebot angebotsnummer antrag antragsnummer aktenzeichen vorgangsnummer schadennummer buchung ticketnummer',
  'referenz referenznummer retoure',
  'pedido paquete envío seguimiento referencia factura presupuesto solicitud reserva reclamación entrega albarán',
  'commande colis envoi suivi référence facture devis demande réservation livraison dossier',
  'ordine pacco spedizione riferimento fattura preventivo prenotazione encomenda fatura bestelling pakket zending',
);
/** These are a thing with a number only where the word for the number stands right behind: "part number", "patient id". */
const HAS_A_NUMBER = wordSet(
  'patient student pupil employee staff part model product item article sku meter',
);
/** So is the number of a member, unless a bot is to use it: "use my frequent flyer number". */
const OF_A_MEMBER = wordSet('member membership loyalty rewards flyer library');
const FOR_USE = /^(?:use|using|enter|type)$/;
/** Who brings a parcel, or sells what is in it. A shop that has members is none of them: "costco 111…" is a card. */
const SENDER = wordSet(
  'dhl ups usps fedex hermes evri dpd gls tnt yodel postnl postnord bpost correos seur inpost colissimo chronopost parcelforce auspost ontrac',
  'amazon ebay etsy ikea zalando otto asos aliexpress temu shein walmart target argos wayfair mediamarkt decathlon',
);
const THE_MAIL =
  /(?<!\p{L})(?:royal mail|canada post|an post|la poste|poste italiane|mondial relay|best buy|home depot)(?!\p{L})/iu;

/** A number after one of these is known to many as well, but only when it stands right behind. */
const REFERENCE = wordSet(
  'uuid guid employee staff zip postal postcode plz conf flight train bus tram room error errors commit branch build digest hash',
  'sha checksum version release model vehicle meeting desk seat platform page chapter lot channel promo ending ends isbn doi edition',
  'personal contract vertrag contrato contrat colour color farbe ral pantone flug zug zimmer vuelo tren vol',
);
/** The word for something that has a number, and no secret. */
export const isThing = (word: string): boolean => REFERENCE.has(word) || THING.has(word);
/** What can stand between such a word and its number. */
const FILLS = wordSet(
  'code codes number numbers no nr num id ids is was are says reads starts begins ends ending with in on the a my our for',
  'of it its nummer número numéro numero ist es est',
);
const OF = /^(?:for|of|at|in|on|from)$/;
const AND = /^(?:and|und|y|et|e|but|aber|pero|mais)$/;
const IS = /^(?:is|was|are|ist|war|es|est|è|é)$/;
const OF_A_THING =
  /^(?:numbers?|no|nr|num|id|ref|reference|nummer|número|numero|numéro|referenz|referencia|référence)$/;
/** These say what a number is for, and name no secret: "the code of the order", "card" on an order. */
const SAYS_NOTHING = /^(?:codes?|id|customer|insurance|account|tax|claim|membership)$/;
const isNumbered = (word: string): boolean => THING.has(word) || CUSTOMER.has(word);
const isSecretWord = (word: string): boolean =>
  GIVES_MONEY.test(word) || (cueOf(word) !== undefined && !SAYS_NOTHING.test(word));
const GIVES_MONEY = /^(?:gift|giftcard|voucher|gutschein\p{L}*|geschenkkarte|regalo|cadeau)$/u;
/** Behind the word for the thing these have a number of their own: "the invoice is open, and my tax id is". */
const HAS_ITS_OWN =
  /^(?:tax|account|customer|insurance|membership|member|loyalty|steuer\p{L}*|konto|kunden\p{L}*)$/u;
/** Who has bought something has a number there. "Konto" and "cuenta" are of a bank. */
const CUSTOMER = wordSet(
  'customer client account acct subscriber subscription cliente suscriptor suscripción abonado abonné abonnement',
  'abbonato abbonamento assinante assinatura klant abonnee',
);
/** The same in one word with its number. */
const CUSTOMER_NUMBER = /^(?:kunden|abo|abonnement|klant)-?(?:nummer|nr)$/u;
/** "Log in with my customer number", "access", a bank: then it says more, and is read like any other value. */
const SAYS_MORE =
  /^(?:access|zugang\p{L}*|acceso|accès|accesso|acesso|toegang|log|sign|user|username|benutzer\p{L}*|usuario|bank\p{L}*|banco|banque|banca|savings|checking|iban|bic)$/u;
/** "Ikea family number" */
const IS_A_CLUB = /^(?:family|club|bonus|rewards?|loyalty|member(?:ship)?|plus|prime|points)$/;
const ID = /^(?:id|number|no|nr|nummer|card)$/;

/** The words of the clause before a value: behind the last end, and behind an "and" or a comma that follows another number. */
function clauseBefore(before: readonly Token[]): Token[] {
  // "My account no. is" goes on.
  const isNo = (t: Token, last: Token | undefined): boolean =>
    /^(?:no|nr|num|núm)$/u.test(bare(t.text)) && last !== undefined && isNumbered(bare(last.text));
  const clause = before.slice(before.findLastIndex((t, i) => endsClause(t) && !isNo(t, before[i - 1])) + 1);
  const and = clause.findLastIndex(
    (t, i) =>
      (AND.test(bare(t.text)) || t.text.endsWith(',')) &&
      clause.slice(0, i + 1).some((x) => hasDigit(x.text)),
  );
  return clause.slice(and + 1);
}

/** "My order number is", "dhl", "the case number at the insurance is", when no word for a secret stands with it. */
function isOfAThing(before: readonly Token[], after: readonly Token[]): boolean {
  const lead = clauseBefore(before);
  const words = lead.map((t) => bare(t.text));
  // "Order number for the wifi box": it says itself what it is, whatever follows.
  const isForUse = words.some((w) => FOR_USE.test(w));
  const own = words.findLastIndex(
    (w, i) =>
      (THING.has(w) || HAS_A_NUMBER.has(w) || (OF_A_MEMBER.has(w) && !isForUse)) &&
      OF_A_THING.test(words[i + 1] ?? ''),
  );
  if (own >= 0) return true;
  const end = after.findIndex(endsClause);
  const next = after.slice(0, end < 0 ? 8 : Math.min(end + 1, 8)).map((t) => bare(t.text));
  if (IS.test(next[0] ?? '')) {
    // "4471223 is my order number"
    const thing = next.findIndex((w) => THING.has(w));
    if (thing > 0 && !next.slice(0, thing).some(isSecretWord)) return true;
  }
  const at = words.findLastIndex((w) => THING.has(w) || SENDER.has(w));
  const isNamed = at >= 0 || THE_MAIL.test(words.join(' '));
  // "The code for the parcel box", "amazon pin": a secret all the same. "The code of the order" is none.
  if (!isNamed || words.some(isSecretWord) || next.some(isSecretWord)) return false;
  if (words.some((w, i) => i > at && IS_A_CLUB.test(w))) return false;
  if (words.some((w, i) => i > at && HAS_ITS_OWN.test(w) && ID.test(words[i + 1] ?? ''))) return false;
  const isCode = words.some((w) => /^codes?$/.test(w));
  return !isCode || (THING.has(words[at] ?? '') && words.slice(at + 1).every((w) => FILLS.has(w)));
}

/** "My customer number is 88213", and no word beside it that says what it opens. */
function isOfACustomer(before: readonly Token[], after: readonly Token[]): boolean {
  const words = clauseBefore(before).map((t) => bare(t.text));
  const end = after.findIndex(endsClause);
  const next = after.slice(0, end < 0 ? 8 : Math.min(end + 1, 8)).map((t) => bare(t.text));
  if ([...words, ...next].some((w) => isSecretWord(w) || SAYS_MORE.test(w) || IS_A_CLUB.test(w)))
    return false;
  const isIn = (list: readonly string[]): boolean =>
    list.some(
      (w, i) =>
        CUSTOMER_NUMBER.test(w) ||
        (CUSTOMER.has(w) &&
          (OF_A_THING.test(list[i + 1] ?? '') ||
            // "Número de cliente", "numero cliente"
            list.slice(Math.max(0, i - 2), i).some((x) => OF_A_THING.test(x)))),
    );
  if (isIn(words) || (IS.test(next[0] ?? '') && isIn(next))) return true;
  // "My account is 88213". "Avios account 308…" is the card of a club.
  return words.some((w) => CUSTOMER.has(w)) && words.every((w) => CUSTOMER.has(w) || FILLS.has(w));
}

/** "The confirmation number is XK4T9Q", "commit a0db6de". `after`: what follows the value, when it is known. */
export function isReference(before: readonly Token[], after: readonly Token[] = []): boolean {
  if (isKnownToMany(before, after)) return true;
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
    if (isThing(word)) return !isNamed;
    if (word === '' || FILLS.has(word)) continue;
    // "The zip for the office is": what the number is for. A lock is no such thing, its number is a code.
    if (names > 0 || cueOf(word) !== undefined) return false;
    [names, isNamed] = [1, true];
  }
  return false;
}

const isKnownToMany = (before: readonly Token[], after: readonly Token[]): boolean =>
  isOfAThing(before, after) || isOfACustomer(before, after);

/** "The password is", right before it. "The wifi box is late, 1Z…" is not. */
const isCalledSecret = (before: readonly Token[]): boolean => {
  const near = before.slice(-4);
  return near
    .slice(near.findLastIndex((t) => /[,.;!?]$/.test(t.text)) + 1)
    .some((t) => isSecretWord(bare(t.text)));
};

/** Whether what stands there is the number of a thing, by its own form or by the words with it. */
export const isNumberOfAThing = (text: string, p: Place, list: readonly Token[] = tokens(text)): boolean =>
  isNumberWith(text, p, list, isReference);
/** The same for what code found by a word for a secret: only the number of a thing or of a customer is stronger than that. */
export const isNumberOfAParcel = (text: string, p: Place, list: readonly Token[]): boolean =>
  isNumberWith(text, p, list, isKnownToMany);

function isNumberWith(text: string, p: Place, list: readonly Token[], isWith: typeof isOfAThing): boolean {
  const value = text.slice(p.start, p.end);
  if (!hasDigit(value)) return false;
  const [before, after] = [list.filter((t) => t.end <= p.start), list.filter((t) => t.start >= p.end)];
  if (isPublicNumber(value) && !isCalledSecret(before)) return true;
  // What has small letters or signs in it was made up by somebody, but for the sum of a file or a commit.
  const isPrinted = /^#?[A-Z\d][A-Z\d /.-]*$|^(?:sha\d+:)?[a-f\d]{7,64}$/.test(value.trim());
  return isPrinted && isWith(before, after);
}
