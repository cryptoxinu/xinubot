import type { Annotation, Any } from './fields.ts';
import { type Caption, type Printed, captionsOf, printed } from './captions.ts';

/** What a bot leaves to the owner in every form: the signature and the initials, and the day on which they were given. */
export type OwnersPart = 'signature' | 'date';

/** `signature` in the languages of the forms that people get, also as the end of a German compound. */
const SIGNATURE =
  /(signatures?|signatur|unterschrift|underskrift|handtekening|assinatura|allekirjoitus)(?!\p{L})|(?<!\p{L})(podpis|firmado|firma d(el|ella|i))(?!\p{L})/iu;
/** The other ways in which forms ask for a name in somebody's own hand, in English, German, Spanish and French. */
const BY_HAND = new RegExp(
  [
    String.raw`(?<!\p{L})(?<!middle )initials(?!\p{L})|(?<!\p{L})initial( here|\W*$)`,
    String.raw`(?<!\p{L})sign(ed)?( (here|by|below|for|in (this|the) (box|space|field))|\W*$)|(?<!\p{L})signed\s*[,:(]`,
    String.raw`(?<!\p{L})(sig|signator(y|ies))(?!\p{L})|^\W*by\s*:\W*$`,
    String.raw`(?<!\p{L})(paraphen?|initialen|handzeichen|namenszeichen|gezeichnet|gez\.)(?!\p{L})`,
    String.raw`(?<!\p{L})(unterschreiben|unterzeichnen|hier signieren)(?!\p{L})|unter(schrieben|zeichnet)( von|\W*$)`,
    String.raw`(?<!\p{L})(iniciales|r[u\u00fa]brica|firm(e|ar|a) aqu[i\u00ed]|firmad[oa] por)(?!\p{L})`,
    String.raw`(?<!\p{L})(firma y (sello|nombre|fecha|aclaraci[o\u00f3]n)|(nombre|fecha|sello) y firma)(?!\p{L})`,
    String.raw`(?<!\p{L})(parapher|initiales|sign(ez|er) ici|sign[e\u00e9]e? par|signataire)(?!\p{L})`,
  ].join('|'),
  'iu',
);
/** Signs that somebody else has made, or that stand on a road. */
const NO_HAND =
  /(?<!\p{L})(zodiac|star|call|road|traffic|street|shop|warning|dollar|plus|minus) signs?\W*$/iu;
/** `Firma` is a company in German and a signature in Spanish, so the other words of the page tell which it is. */
const FIRMA = /^\W*(la |su )?firma\W*$/iu;
const SPANISH =
  /(?<!\p{L})(nombre|apellidos?|fecha|direcci[o\u00f3]n|calle|solicitante|tel[e\u00e9]fono|del|los|las|por)(?!\p{L})/iu;
/** The letter of a middle name stands with the names. */
const OF_NAME = /(?<!\p{L})(first|middle|given|last|second|m\.?)\P{L}.*initial/iu;
const asks = (text: string): boolean =>
  SIGNATURE.test(text) || (BY_HAND.test(text) && !NO_HAND.test(text) && !OF_NAME.test(text));

/** All words of a request for a signature or its day, and those for whoever is asked. */
const ASKING = new RegExp(
  String.raw`(?<!\p{L})(${[
    ...[
      'sign',
      'signed',
      'signature',
      'signatures',
      'sig',
      'initial',
      'initials',
      'here',
      'below',
      'please',
      'click',
      'tap',
    ],
    ...[
      'to',
      'by',
      'of',
      'the',
      'your',
      'a',
      'and',
      'or',
      'required',
      'type',
      'enter',
      'electronic',
      'digital',
      'authori[sz]ed',
    ],
    ...[
      'applicant',
      'employee',
      'employer',
      'owner',
      'buyer',
      'seller',
      'tenant',
      'landlord',
      'client',
      'customer',
      'taxpayer',
    ],
    ...[
      'spouse',
      'parent',
      'guardian',
      'witness',
      'signatory',
      'name',
      'date',
      'day',
      'in',
      'this',
      'box',
      'field',
      'space',
    ],
    ...[
      'unterschrift',
      'unterschreiben',
      'unterzeichnen',
      'signieren',
      'signatur',
      'hier',
      'bitte',
      'der',
      'die',
      'des',
      'vom',
      'und',
    ],
    ...[
      'antragstellers?',
      'antragstellerin',
      'arbeitnehmers?',
      'arbeitgebers?',
      'mieters?',
      'vermieters?',
      'k[a\u00e4]ufers?',
    ],
    ...[
      'verk[a\u00e4]ufers?',
      'kunden?',
      'datum',
      'handzeichen',
      'initialen',
      'paraphe',
      'rechtsverbindliche',
    ],
    ...[
      'firma',
      'firme',
      'firmar',
      'aqu[i\u00ed]',
      'por',
      'favor',
      'del',
      'de',
      'la',
      'el',
      'solicitante',
      'iniciales',
      'fecha',
      'y',
    ],
    ...[
      'signez',
      'signer',
      'ici',
      'du',
      'et',
      'demandeur',
      'employ[e\u00e9]',
      'initiales',
      'parapher',
      'veuillez',
      'le',
      'dato',
      'data',
    ],
    // How a day is to be written.
    ...['d{1,2}', 't{1,2}', 'm{2,4}', 'y{2,4}', 'j{2,4}', 'a{2,4}'],
  ].join('|')})(?!\p{L})`,
  'giu',
);
/** A line to write on, with the cross that stands before it. */
const LINE = /(?<!\p{L})x(?=[\s_.]*[_.]{3})|[\s\p{P}_]+/giu;
/** What a form itself puts into such a field, so that somebody finds it. Whatever is left beside those words is of somebody. */
export const isInvitation = (text: string): boolean =>
  text
    .replaceAll(LINE, (m) => (/x/i.test(m) ? '' : ' '))
    .replaceAll(ASKING, ' ')
    .trim() === '';
/** Words that programs for signing, and people, put before their name: a signature wherever it stands. */
const SIGNED_AS =
  /^\s*(\/s\/|gez\.|gezeichnet:?|((digitally|electronically) )?signed by:?|e-?signed by:?|(electronic|digital) signature:?|(digital |elektronisch )?(unterschrieben|unterzeichnet|signiert) von:?|firmado (digitalmente |electr[o\u00f3]nicamente )?por:?|sign[e\u00e9] ([\p{L}]+ment )?par:?)\s+\S/iu;
export const isSignedAs = (text: string): boolean =>
  text.length <= LONGEST_NAME && SIGNED_AS.test(text) && !isInvitation(text);
const LONGEST_NAME = 200;

const DATE = /(?<!\p{L})(date[ds]?|signed on|datum|fecha|data|dato|dagtekening)(?!\p{L})/iu;
const SIGNED = /(?<!\p{L})(sign(ed|ing)?|unterzeichn\p{L}*|firmad[ao]|signé|ondertekend)(?!\p{L})/iu;
/** Words that make it another field: the name in letters below a signature, or the office of who signed. */
const BESIDE =
  /(?<!\p{L})(names?|nom|nombre|naam|nome|title|titel|phone|numbers?|address|print(ed)?|e-?mail|position|capacity)(?!\p{L})/iu;
/** One field for both. */
const BOTH = /[,/&+;]|\s(and|und|y|e|et|en|og)\s/iu;

/** A caption is short. A sentence that speaks of a signature stands beside many fields that are for none. */
const LONGEST = 60;
/** As far as a signature stands from its date above or below it, and a caption to the left of its field, in points. */
const [NEAR, CLOSE] = [16, 60];

/** `EmployeeSignature_1[0]` as words. */
const words = (name: string): string =>
  (name.split('.').at(-1) ?? '')
    .replaceAll(/\[\d+\]/g, '')
    .replaceAll(/([\p{Ll}\d])(?=\p{Lu})/gu, '$1 ')
    .replaceAll(/[_\-\d]+/g, ' ');

/** The words that stand next to the field, where they are many. */
const ends = (text: string): string => (ENDING.test(text) ? text.slice(-LONGEST) : text.slice(0, LONGEST));
const ENDING = new RegExp(String.raw`(?:${SIGNATURE.source})\W*$`, 'iu');
/** `By:` and a cross say that somebody signs only together with what stands above or below the line. */
const WEAK = /^\W*(by|per|x|por|par|pour|durch|i\. ?[av]\.|ppa?\.)?\W*$/iu;

/**
 * The captions that speak of a field: the one to its left where that is close, else the nearer one above or below. Where
 * that says little by itself, or is a whole sentence, the others count as well, unless they stand nearer to another field.
 */
function nearest(a: Annotation, texts: readonly Printed[], all: readonly Annotation[]): string[] {
  const { left, above, below } = captionsOf(a, texts, all);
  const over = [above, below].filter((c) => c !== undefined).sort((x, y) => x.far - y.far);
  const isClose = left !== undefined && left.far < CLOSE;
  const main = isClose ? left : (over[0] ?? left);
  if (main === undefined) return [];
  if (!WEAK.test(main.text) && (isClose || main.text.length <= LONGEST)) return [main.text];
  const isOfAnother = (c: Caption): boolean =>
    all.some((b) => {
      const theirs = b === a ? [] : Object.values(captionsOf(b, texts, all) as Record<string, Caption>);
      return theirs.some((t) => t.text === c.text && t.far < c.far);
    });
  return [main.text, ...over.filter((c) => c !== main && !isOfAnother(c)).map((c) => c.text)];
}

/** A field for a signature without any size holds the one of a publisher, and nobody signs there. */
export const isUnseen = ({ fieldType, rect }: Annotation): boolean =>
  fieldType === 'Sig' && (rect[0] === rect[2] || rect[1] === rect[3]);

/** Fields of a page that only the owner fills, by name. They are known by their kind, their own words and their caption. */
export function ownersFields(
  items: readonly Any[],
  annotations: readonly Annotation[],
): Map<string, OwnersPart> {
  const texts = printed(items);
  const found = new Map<string, OwnersPart>();
  const isSpanish = texts.some((t) => SPANISH.test(t.text));
  const isToSign = (s: string): boolean => asks(s) || (isSpanish && FIRMA.test(s));
  const lines = texts
    .filter((t) => isToSign(ends(t.text)))
    .map((t) => ({ low: t.y - NEAR, high: t.y + NEAR }));
  const fields = annotations.flatMap((a) =>
    a.subtype === 'Widget' && a.fieldName != null && !isUnseen(a) ? [{ ...a, name: a.fieldName }] : [],
  );
  const texted = fields
    .filter((a) => a.fieldType === 'Tx')
    .map((a) => ({
      a,
      said: [a.alternativeText ?? '', words(a.name), ...nearest(a, texts, fields)].map(ends),
    }));
  const mark = (a: Annotation & { name: string }): void => {
    found.set(a.name, 'signature');
    lines.push({ low: (a.rect[1] ?? 0) - NEAR, high: (a.rect[3] ?? 0) + NEAR });
  };
  for (const a of fields) if (a.fieldType === 'Sig') mark(a);
  for (const { a, said } of texted)
    if (said.some((s) => isToSign(s) && !DATE.test(s) && (!BESIDE.test(s) || BOTH.test(s)))) mark(a);
  for (const { a, said } of texted) {
    if (found.has(a.name)) continue;
    const middle = ((a.rect[1] ?? 0) + (a.rect[3] ?? 0)) / 2;
    const isBeside = lines.some((l) => middle > l.low && middle < l.high);
    if (said.some((s) => DATE.test(s) && (isBeside || SIGNATURE.test(s) || SIGNED.test(s))))
      found.set(a.name, 'date');
  }
  return found;
}
/** Whether the page asks for a signature at all, be it in a field or on paper. */
export const asksForSignature = (items: readonly Any[]): boolean =>
  printed(items).some((t) => asks(ends(t.text)));
