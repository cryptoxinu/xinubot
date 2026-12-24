import { UNIT, cueOf } from './cues.ts';
import type { Found, Kind } from './kinds.ts';
import { hasPhoneForm } from './phone.ts';
import { type Token, bare, endsAt, endsClause, hasDigit, isNumber, span, wordSet } from './text.ts';

/*
 * Values of figures that need more than one number, or a name that is no word for a secret: the turns of a dial, a sign
 * before a code, the number of a programme, the words that bring a wallet back.
 */

const at = (list: readonly Token[], i: number): string => bare(list[i]?.text ?? '');
const found = (t: Token, kind: Kind, field: string): Found => ({
  ...{ start: t.start, end: t.end, kind, field },
  by: 'word',
});

const SIDE =
  /^(?:left|right|l|r|links|rechts|izquierda|derecha|gauche|droite|sinistra|destra|esquerda|direita|clockwise|counterclockwise|anticlockwise|cw|ccw)$/;
const STEP =
  /^(?:to|on|at|then|and|dann|und|auf|bis|luego|y|a|puis|et|à|poi|e|em|naar|past|-|–|turn|twice|once)$/;
const TURN = /^\d{1,2}[,.;!?]?$/;
const SIDED = /^[LR]\d{1,2}[,.;!?]?$/i;
const DIAL =
  /^(?:safes?|vault|lockers?|locks?|padlock|lockbox|combination|combo|dial|tresor|schloss|zahlenschloss|spind|kombination|caja|candado|taquilla|combinación|coffre|cadenas|casier|cassaforte|lucchetto|cofre|cadeado|kluis|kluisje|slot)$/;

/** "12 right, 34 left, 6 right", "R12 L34 R6", "24 then 8 then 16": three turns at least. */
function turnsAt(list: readonly Token[], from: number): { last: number; isSided: boolean } | undefined {
  let [turns, sides, last] = [0, 0, from];
  for (let i = from; i < list.length && i - from < 24; i++) {
    const { text } = list[i]!;
    const w = bare(text);
    if (SIDED.test(text)) [turns, sides, last] = [turns + 1, sides + 1, i];
    else if (TURN.test(text)) [turns, last] = [turns + 1, i];
    else if (SIDE.test(w)) [sides, last] = [sides + 1, i];
    else if (!STEP.test(w) && !STEP.test(text)) break;
    if (endsClause(list[i]!)) break;
  }
  return turns >= 3 ? { last, isSided: sides >= 2 } : undefined;
}
function dials(list: readonly Token[]): Found[] {
  const out: Found[] = [];
  for (let i = 0; i < list.length; i++) {
    const { text } = list[i]!;
    if (!TURN.test(text) && !SIDED.test(text) && !SIDE.test(bare(text))) continue;
    const run = turnsAt(list, i);
    if (run === undefined) continue;
    const near = [...list.slice(Math.max(0, i - 9), i), ...list.slice(run.last + 1, run.last + 7)];
    const isLock = near.some((t) => DIAL.test(bare(t.text)));
    if (isLock || (run.isSided && SIDED.test(text))) {
      // "Right, then left": a side alone at the end belongs to it, one that nothing follows at the start as well.
      out.push(found(span(list, i, run.last), 'code', 'code'));
      i = run.last;
    }
  }
  return out;
}

const SIGN =
  /^(?:[#*]+|star|pound|hash|asterisk|stern|sternchen|raute|asterisco|almohadilla|numeral|étoile|dièse|cancelletto|ster|hekje|hashtag)$/;
export const isSign = (t: Token | undefined): boolean =>
  t !== undefined &&
  (SIGN.test(t.text.toLowerCase().replace(/[.,;!?]+$/, '')) || /^[#*]\d{1,3}$/.test(t.text));
/** "star 4471 pound", "*77 4471", "# 5582 *": the signs beside a code are typed with it. */
export function withSigns(list: readonly Token[], f: Found): Found {
  if (f.kind !== 'code') return f;
  let first = list.findIndex((t) => t.start <= f.start && f.start < t.end);
  let last = list.findLastIndex((t) => t.start < f.end && f.end <= t.end);
  if (first < 0 || last < 0) return f;
  const [from, to] = [first, last];
  while (isSign(list[first - 1]) && !endsClause(list[first - 1]!)) first--;
  while (isSign(list[last + 1]) && !/[.,;!?]$/.test(list[last]!.text)) last++;
  return {
    ...f,
    start: first < from ? list[first]!.start : f.start,
    end: last > to ? endOf(list[last]!) : f.end,
  };
}
const endOf = (t: Token): number => t.start + t.text.replace(/[.,;!?]+$/, '').length;

/** The number of a paper or a programme: letters and figures in groups, six signs at least. */
export function idRun(list: readonly Token[], from: number, fewest = 6): number | undefined {
  let [last, signs, figures] = [-1, 0, 0];
  for (let i = from; i < list.length && i - from < 9; i++) {
    const text = list[i]!.text.replace(/[.,;!?)]+$/, '');
    if (!/^[\dA-Z][\dA-Z./-]*$/.test(text)) break;
    // A word in capitals is a word.
    if (!hasDigit(text) && text.length > (hasDigit(list[i + 1]?.text ?? '') ? 5 : 3)) break;
    signs += text.replace(/[^\dA-Z]/g, '').length;
    figures += text.replace(/\D/g, '').length;
    last = i;
    if (/[.,;!?)]$/.test(list[i]!.text)) break;
  }
  while (last > from && !hasDigit(list[last]!.text)) last--;
  return last >= from && signs >= fewest && figures >= Math.min(4, fewest) ? last : undefined;
}

/** The papers of a person, in six languages. */
const PAPER =
  /^(?:passport|reisepass\p{L}*|passnummer|pasaporte|passeport|passaporto|passaporte|paspoort\p{L}*|personalausweis\p{L}*|ausweis\p{L}*|führerschein\p{L}*|sozialversicherungs\p{L}*|rentenversicherungs\p{L}*|krankenversicherung\p{L}*|krankenkasse|versicherten\p{L}*|versicherungsnummer|steuer(?:nummer|-?id\p{L}*|identifikationsnummer)|dni|nie|nif|cif|nss|curp|rfc|cpf|bsn|nino|burgerservicenummer|rijbewijs\p{L}*|licencia|permiso|permis|patente|carnet|cédula|residence|residencia|séjour|aufenthaltstitel|medicare|nhs)$/u;
const PAPER_OF_TWO =
  /^(?:seguridad social|sécurité sociale|codice fiscale|carte d'identité|carta d'identità|tessera sanitaria|national insurance|national id|identity card|health insurance|driver['’]s licen[cs]e|driving licen[cs]e|residence permit|residence card)/;
function papers(list: readonly Token[]): Found[] {
  const out: Found[] = [];
  for (let i = 0; i < list.length; i++) {
    if (!PAPER.test(at(list, i)) && !PAPER_OF_TWO.test(`${at(list, i)} ${at(list, i + 1)}`)) continue;
    for (let k = i + 1; k < list.length && k - i <= 8; k++) {
      const small = /^[a-z]{1,3}\d{6,}[a-z]?$/i.test(list[k]!.text.replace(/[.,;!?)]+$/, ''));
      const last = small ? k : idRun(list, k);
      if (last !== undefined && !UNIT.test(at(list, last + 1))) {
        out.push(found(span(list, k, last), 'identity', 'number'));
        i = last;
        break;
      }
      if (endsAt(list, k)) break;
    }
  }
  return out;
}

const COUNTED =
  /^(?:miles|points?|punkte|puntos|punti|pontos|punten|meilen|millas|stamps?|euros?|dollars?|people)$/;
/** A programme by its name, in one word or in the first of several. */
const PROGRAMMES = wordSet(
  'skywards bonvoy avios honors honours payback clubcard nectar aadvantage skymiles mileageplus krisflyer flyingblue',
  'rapidrewards aeroplan oneworld skyteam accor hyatt ihg sephora esselunga coop migros cumulus deutschlandcard bahncard',
  'interrail airmiles advantage',
);
const PROGRAMME = /^(?:miles (?:and|&) more|flying blue|air miles|star alliance|rapid rewards|gift ?card)/;
const MEMBER_NUMBER =
  /^(?:airline|vielflieger\p{L}*|mitglieds?-?(?:nummer|nr)|kunden-?(?:nummer|nr)|kundenkarte|bonuskarte|socio|socia|abonado|adhérent|abonné|fidélité|tessera|lidnummer|lidmaatschapsnummer|klantnummer|klantenkaart|treuekarte|library|policy|police|póliza|polizza|bibliotheksausweis|gift|giftcard|voucher|geschenkkarte|gutschein(?:karte|code)?|regalo|cadeau|cadeaubon|rewards?|loyalty)$/u;
/** The card of a shop or a club, by a number that no scheme of a bank has: "mi tarjeta del súper es la 6004 1182 0033". */
function shopCards(list: readonly Token[]): Found[] {
  const out: Found[] = [];
  for (const [i] of list.entries()) {
    if (
      !/^(?:card|tarjeta|karte|\p{L}{3,}karte|carte|carta|tessera|cartão|kaart|\p{L}{3,}kaart)$/u.test(
        at(list, i),
      )
    )
      continue;
    for (let k = i + 1; k < list.length && k - i <= 7; k++) {
      const isNamed = list.slice(i, k).some((t) => IS_NUMBER.test(bare(t.text)));
      const last = hasDigit(list[k]!.text) ? idRun(list, k, isNamed ? 5 : 9) : undefined;
      if (last !== undefined) out.push(found(span(list, k, last), 'membership', 'number'));
      if (last !== undefined || endsAt(list, k)) break;
    }
  }
  return out;
}

/** Numbers that name something and open nothing. */
const PUBLIC =
  /^(?:phone|telephone|mobile|cell|call|calls?|fax|whatsapp|text|po|purchase|contract|confirmation|conf|hotel|reservation|bestätigungs\p{L}*|reservierungs\p{L}*|buchungs\p{L}*|confirmación|reserva|réservation|conferma|prenotazione|boekings\p{L}*|reserverings\p{L}*|vertrag\p{L}*|contrato|contrat|contratto|batch|lot|version|build|order|tracking|booking|invoice|ticket|case|reference|ref|parcel|flight|model|part|article|item|isbn|telefon\p{L}*|handy\p{L}*|ruf\p{L}*|bestell\p{L}*|rechnungs\p{L}*|sendungs\p{L}*|auftrags\p{L}*|teléfono|móvil|pedido|factura|téléphone|portable|commande|facture|telefono|cellulare|ordine|fattura|telefone|encomenda|hotline|serial|street|house|room|page|line)$/u;
/** "My Ikea family number is 627598 0341 8820 112": a number that has a name, and is none of the public ones. */
function namedNumbers(list: readonly Token[]): Found[] {
  const out: Found[] = [];
  for (let i = 0; i < list.length; i++) {
    if (!IS_NUMBER.test(at(list, i))) continue;
    const near = list.slice(Math.max(0, i - 4), i + 7).map((t) => bare(t.text));
    // "My number is" is the one of a telephone.
    const isBare =
      /^(?:number|no|nr|nummer)$/.test(at(list, i)) &&
      /^(?:my|his|her|their|the|new|a|mein|meine|die|seine|ihre)$/.test(at(list, i - 1));
    if (isBare || near.some((w) => PUBLIC.test(w))) continue;
    for (let k = i + 1; k < list.length && k - i <= 6; k++) {
      const last = hasDigit(list[k]!.text) ? idRun(list, k, 7) : undefined;
      const value =
        last === undefined
          ? ''
          : list
              .slice(k, last + 1)
              .map((t) => t.text)
              .join(' ')
              .replace(/[.,;!?)]+$/, '');
      if (last !== undefined && !UNIT.test(at(list, last + 1)) && !hasPhoneForm(value))
        out.push(found(span(list, k, last), 'membership', 'number'));
      if (last !== undefined || endsAt(list, k)) break;
    }
  }
  return out;
}

const MEMBER =
  /^(?:soci[oa]|sóci[oa]|afiliad[oa]|abonad[oa]|miembro|client[e]?|adhérente?|abonnée?|membre|iscritto|abbonato|membro|tessera|fidélité|fedeltà|fidelidad)$/u;
const IS_NUMBER = /(?:^number|^no|nummer|^nr|^número|^numéro|^numero)$/;
function programmes(list: readonly Token[]): Found[] {
  const out: Found[] = [];
  for (let i = 0; i < list.length; i++) {
    const w = at(list, i);
    const words = `${w} ${at(list, i + 1)} ${at(list, i + 2)}`;
    // "Número de socio", "numéro d'adhérent", "numero cliente": here the number is named before the member.
    const who = w.replace(/^[dl]['’]/, '');
    const isCounted =
      MEMBER.test(who) &&
      (/^(?:número|numero|numéro)$/.test(at(list, i - 1)) ||
        (/^(?:número|numero|numéro)$/.test(at(list, i - 2)) &&
          /^(?:de|di|du|del|da)$/.test(at(list, i - 1))));
    const isMember = isCounted || MEMBER_NUMBER.test(w);
    if (!PROGRAMMES.has(w) && !PROGRAMME.test(words) && !isMember) continue;
    for (let k = i + 1; k < list.length && k - i <= 10; k++) {
      // The word for a number says enough: the shorter ones count as well.
      const fewest =
        isMember && (isCounted || list.slice(i, k).some((t) => IS_NUMBER.test(bare(t.text)))) ? 4 : 6;
      const isStart = hasDigit(list[k]!.text) || /^[A-Z]{2,3}$/.test(list[k]!.text);
      const last = isStart ? idRun(list, k, fewest) : undefined;
      if (last !== undefined && !COUNTED.test(at(list, last + 1)) && !UNIT.test(at(list, last + 1))) {
        const isGift = /^(?:gift|giftcard|voucher|geschenk|gutschein|regalo|cadeau)/.test(w);
        out.push(found(span(list, k, last), isGift ? 'code' : 'membership', isGift ? 'code' : 'number'));
        i = last;
        break;
      }
      if (endsAt(list, k)) break;
    }
  }
  return out;
}

const SETUP =
  /^(?:authenticator|authentifikator|2fa|totp|setup|set-up|einrichtungs-?(?:schlüssel|code)|kopplungscode|pairing|homekit)$/;
const KEY = /^(?:key|code|pin|schlüssel|clave|clé|chiave|chave|sleutel)$/;
/** "The set-up key is JBSW Y3DP EHPK 3PXP": groups of one length, or one long group. */
function setUpKeys(text: string, list: readonly Token[]): Found[] {
  const out: Found[] = [];
  for (let i = 0; i < list.length; i++) {
    const w = at(list, i);
    const isTwo = w === 'set' && at(list, i + 1) === 'up';
    const isRecovery = /^(?:bitlocker|filevault|recovery|wiederherstellungsschlüssel|backup)$/.test(w);
    if (!SETUP.test(w) && !isTwo && !isRecovery) continue;
    if (!isRecovery && !list.slice(i, i + 4).some((t) => KEY.test(bare(t.text)) || SETUP.test(bare(t.text))))
      continue;
    for (let k = i + 1; k < list.length && k - i <= 9; k++) {
      const group = /^[A-Z\d]{4,}$|^[A-Z\d]{2,}(?:-[A-Z\d]{2,})+$/i;
      const form = (n: number): string => (list[n]?.text ?? '').replace(/[.,;!?)]+$/, '');
      if (!group.test(form(k)) || (!hasDigit(form(k)) && form(k) !== form(k).toUpperCase())) continue;
      let last = k;
      while (
        last + 1 < list.length &&
        form(last + 1).length === form(k).length &&
        /^[A-Z\d]+$/.test(form(last + 1))
      )
        last++;
      const value = span(list, k, last);
      const said = text.slice(value.start, value.end);
      if (said.replace(/[^\p{L}\d]/gu, '').length >= 8 && (hasDigit(said) || last > k || said.length >= 16)) {
        out.push(isRecovery ? found(value, 'recovery', 'codes') : found(value, 'login', 'seed'));
        i = last;
      }
      break;
    }
  }
  return out;
}

const WORDS =
  /(?<!\p{L})(?:recovery|seed|backup|mnemonic|wallet|secret|twelve|twenty-?four|12|24|zwölf|vierundzwanzig|doce|douze|dodici|doze|twaalf)\s(?:words?|phrase|wörter|palabras|mots|parole|palavras|woorden)[^\n]{0,30}?(?:\sare\s|\sis\s|\ssind\s|\sson\s|\ssont\s|\ssono\s|:\s{0,3})(?<v>(?:\p{Ll}{3,8}[ ,]{1,2}){11,23}\p{Ll}{3,8})(?!\p{L})/giu;
const IN_A_SENTENCE = /(?<!\p{L})(?:the|and|that|with|have|which|und|der|die|que|les|des)(?!\p{L})/u;

/** Everything of this sort in a text. */
export function figures(text: string, list: readonly Token[]): Found[] {
  const out = [
    ...dials(list),
    ...papers(list),
    ...programmes(list),
    ...shopCards(list),
    ...namedNumbers(list),
    ...setUpKeys(text, list),
  ];
  for (const m of text.matchAll(WORDS)) {
    const value = m.groups?.['v'] ?? '';
    if (IN_A_SENTENCE.test(value)) continue;
    const start = m.index + m[0].length - value.length;
    out.push({ start, end: start + value.length, kind: 'recovery', field: 'codes', by: 'word' });
  }
  return out;
}
/** A number that is the name of a lock or stands right beside it, for the sentence before it. */
export const isLockWord = (w: string): boolean => cueOf(w)?.kind === 'code';
export { isNumber };
