import type { Annotation, Any } from './fields.ts';
import { type Caption, type Printed, captionsOf, printed } from './captions.ts';

/** What a bot leaves to the owner in every form: the signature and the initials, and the day on which they were given. */
export type OwnersPart = 'signature' | 'date';

/** `signature` in the languages of the forms that people get, also as the end of a German compound. */
const SIGNATURE =
  /(signatures?|signatur|unterschrift|underskrift|handtekening|assinatura|allekirjoitus|namnteckning|al[a\u00e1][i\u00ed]r[a\u00e1]s)(?!\p{L})|(?<!\p{L})(podpis|potpis|firmado|firma d(el|ella|i))(?!\p{L})/iu;
/** The other ways in which forms ask for a name in somebody's own hand, in English, German, Spanish and French. */
const BY_HAND = new RegExp(
  [
    String.raw`(?<!\p{L})(?<!middle )initials(?!\p{L})|(?<!\p{L})initial( (here|each|every|all|and date)(?!\p{L})|\W*$)`,
    String.raw`(?<!\p{L})sign(ed)?( (here|by|below|for|as|in (this|the) (box|space|field))|\W*$)|(?<!\p{L})signed\s*[,:(]`,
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
  /(?<!\p{L})(nombre|apellidos?|fecha|direcci[o\u00f3]n|calle|solicitante|tel[e\u00e9]fono|contrato|arrendatari[oa]|arrendador|inquilin[oa]|testigo|lugar|ciudad)(?!\p{L})/iu;
/** Words of a Spanish sentence. Alone they also stand in the names of places and in other languages. */
const IN_SPANISH = /(?<!\p{L})(del|los|las|una?|por|para|con|que|como|est[ae]|sus?)(?!\p{L})/gu;
/** Whether these texts are in Spanish: one word says so that nobody else uses, or two different ones do. */
export function isInSpanish(texts: Iterable<string>): boolean {
  const seen = new Set<string>();
  for (const text of texts) {
    if (SPANISH.test(text)) return true;
    for (const [word] of text.matchAll(IN_SPANISH)) seen.add(word);
    if (seen.size > 1) return true;
  }
  return false;
}
/** The letter of a middle name stands with the names. */
const OF_NAME = /(?<!\p{L})(first|middle|given|last|second|m\.?)\P{L}.*initial/iu;
const asks = (text: string): boolean =>
  SIGNATURE.test(text) || (BY_HAND.test(text) && !NO_HAND.test(text) && !OF_NAME.test(text));

const wordsOf = (all: string): RegExp =>
  new RegExp(String.raw`(?<!\p{L})(?:${all.trim().split(/\s+/).join('|')})(?!\p{L})`, 'giu');
/** Words that ask for a signature. A request has one of them at least. */
const ASKS = wordsOf(String.raw`
  sign signed signatures? sig initials? here click
  unterschrift unterschreiben unterzeichnen signieren signatur hier handzeichen initialen paraphe
  firma firme firmar aqu[i\u00ed] iniciales signez signer ici initiales parapher`);
/** The words around them: small ones, and those for whoever is asked. Alone they ask for nothing and may be a name. */
const AROUND = wordsOf(String.raw`
  of the by to your my and or in on at this below above please required type enter electronic digital authori[sz]ed
  applicant employee employer owner buyer seller tenant landlord client customer taxpayer spouse parent guardian
  witness signatory name date day box field space full
  bitte der die des vom und antragstellers? antragstellerin arbeitnehmers? arbeitgebers? mieters? vermieters?
  k[a\u00e4]ufers? verk[a\u00e4]ufers? kunden? datum rechtsverbindliche
  por favor del de la el solicitante fecha y du et demandeur employ[e\u00e9] veuillez le dato data`);
/** How a day is to be written: the whole pattern with its signs. A part of it may be somebody's initials. */
const [OF_DAY, OF_YEAR] = ['(?:d{1,2}|t{1,2}|j{1,2}|m{2,4})', '(?:y{2,4}|j{2,4}|a{2,4})'];
const DAY_ASKED = new RegExp(
  String.raw`(?<!\p{L})(?:${OF_DAY}([\s./-]+)${OF_DAY}\1${OF_YEAR}|${OF_YEAR}([./-])${OF_DAY}\2${OF_DAY}|m{2}[./-](?:y{4}|j{4}|a{4}))(?!\p{L})`,
  'giu',
);
/** Whether words ask for a signature and say no more than by whom. */
export function isRequest(text: string): boolean {
  const { before = '', behind = '' } = REQUEST.exec(text)?.groups ?? {};
  const isKnown = (words: string): boolean => {
    const left = words
      .replaceAll(ASKS, ' ')
      .replaceAll(AROUND, ' ')
      .split(/[^\p{L}'\u2019]+/u);
    return left.every(
      (w) => w === '' || ROLES.test(w) || /(er|or|ee|ant|ent|ist|erin|['\u2019]s|s['\u2019])$/u.test(w),
    );
  };
  if (!asks(text) && !FIRMA.test(text)) return false;
  return isKnown(before) && (isKnown(behind) || /^\W*(of|des|der|del?|du|von|von der)\s/iu.test(behind));
}
const REQUEST = new RegExp(
  String.raw`^(?<before>.*?)(?:\p{L}*(?:${SIGNATURE.source})|$)(?<behind>.*)$`,
  'isu',
);
/** Whether words say only who somebody is, as `Tenant` and `Managing Director` do. */
export const isAskedOf = (text: string): boolean =>
  text
    .replaceAll(AROUND, ' ')
    .split(/[^\p{L}]+/u)
    .every(
      (w) =>
        w === '' ||
        ROLES.test(w) ||
        BESIDE.test(w) ||
        /^(managing|chief|senior|general|executive)$/iu.test(w),
    );
export const asksToSign = asks;
const FOR_DAY = /^\W*(date|datum|fecha|dagtekening)\W*$/iu;
/** A line to write on, with the cross that stands before it. */
const LINE = /(?<!\p{L})x(?=[\s_.]*[_.]{3})|[\s\p{P}_]+/giu;
/** What a form itself puts into such a field, so that somebody finds it. Whatever is left beside those words is of somebody. */
export function isInvitation(text: string): boolean {
  if (FOR_DAY.test(text)) return true;
  const bare = (t: string): string => t.replaceAll(LINE, (m) => (/x/i.test(m) ? '' : ' ')).trim();
  const rest = text.replaceAll(DAY_ASKED, ' ');
  const own = rest.replaceAll(ASKS, ' ');
  return bare(rest) === '' || (own !== rest && bare(own.replaceAll(AROUND, ' ')) === '');
}
/** Words that programs for signing, and people, put before their name: a signature wherever it stands. */
const SIGNED_AS =
  /^\s*(\/s\/|gez\.|gezeichnet:?|((digitally|electronically) )?signed ((digitally|electronically) )?by:?|e-?signed by:?|(electronic|digital) signature:?|(digital |elektronisch )?(unterschrieben|unterzeichnet|signiert) von:?|firmado (digitalmente |electr[o\u00f3]nicamente )?por:?|sign[e\u00e9] ([\p{L}]+ment )?par:?)\s+\S/iu;
export const isSignedAs = (text: string): boolean =>
  text.length <= LONGEST_NAME && SIGNED_AS.test(text) && !isInvitation(text);
const LONGEST_NAME = 200;

/** A day, in figures or with the name of its month. */
const DAY = /\d{1,2}\.?\s+\p{L}{3,9}\.?,?\s+\d{4}|\p{L}{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d[\d./: -]*/gu;
/** The days that a text names, each with its year. */
export const daysIn = (text: string): string[] =>
  [...text.matchAll(DAY)].flatMap(([day]) =>
    WHOLE_DAY.test(day) ? [day.trim().replace(/[\s.:/-]+$/, '')] : [],
  );
const WHOLE_DAY = /\p{L}|^\d{1,4}\s?([./-])\s?\d{1,2}\s?\1\s?\d{2,4}(?!\d)/u;
/** Whether it is a day and nothing else. */
export const isOnlyDay = (text: string): boolean =>
  daysIn(text).length === 1 && !/[\p{L}\d]/u.test(text.replaceAll(DAY, ''));
/** Large letters alone are initials and name nobody. */
const LETTERS = /^[\p{Lu}.]{1,5}$/u;
/** One to five words that begin with a large letter, as a name does. */
const NAME = /^\p{Lu}[\p{L}.'\u2019-]+(\s+[\p{L}.'\u2019-]+){0,4}$/u;
/** Who has signed with this text, where it is a name. Neither a mark nor a request to sign names anybody. */
export function whoIn(text: string): string | null {
  const prefix = SIGNED_AS.exec(text);
  const own = prefix === null ? text : text.slice(prefix[0].length - 1);
  const name = (own.split(/[\r\n]/)[0] ?? '')
    .replaceAll(/\([^()]*\)/g, ' ')
    .replaceAll(DAY, ' ')
    .replaceAll(/^[\s,;:]+|[\s,;:]+$/g, '')
    .replaceAll(/\s+/g, ' ');
  const isName = NAME.test(name) && !LETTERS.test(name) && !isInvitation(name);
  return isName && name.length > 2 && name.length <= LONGEST ? name : null;
}

const DATE = /(?<!\p{L})(date[ds]?|signed on|datum|fecha|data|dato|dagtekening)(?!\p{L})/iu;
const SIGNED =
  /(?<!\p{L})(sign(ed|ing)?(?![\s-]?(?:up|in|out)(?!\p{L}))|unterzeichn\p{L}*|firmad[ao]|signé|ondertekend)(?!\p{L})/iu;
/** Words that make it another field: the name in letters below a signature, or the office of who signed. */
const BESIDE =
  /(?<!\p{L})(names?|nom|nombre|naam|nome|title|titel|phone|numbers?|address|print(ed)?|e-?mail|position|capacity)(?!\p{L})/iu;
/** The name or the office of somebody who signs, and no signature. */
const OF_SIGNER =
  /(?<!\p{L})(names?|title|titel|position|capacity|office|e-?mail|phone|address|place|city|town|ort|lieu|lugar|ciudad|luogo)\s+(of|des|der|del|della|de|du)\s/iu;
/** A caption that begins with it asks for it, whatever follows: `Signature (print name below)`. */
const FIRST = new RegExp(String.raw`^\W*(?:${SIGNATURE.source})`, 'iu');
/** One field for both. */
const BOTH = /[,/&+;]|\s(and|und|y|e|et|en|og)\s/iu;

/** A day that has nothing to do with who signs when. */
const OTHER_DAY =
  /(?<!\p{L})(births?|born|sign(?:ed)?[\s-]?(?:up|in|out)|geburt\p{L}*|geb(oren)?|nacimiento|naissance|nascita|hired?|start(ing)?|begin(ning)?|beginn|end(ing)?|issued?|expir\p{L}*|due|valid|from|until|since|entry|delivery|invoice|ablauf\p{L}*|g[u\u00fc]ltig\p{L}*|f[a\u00e4]llig\p{L}*|ausstell\p{L}*|liefer\p{L}*|rechnung\p{L}*|eintritt\p{L}*)(?!\p{L})/iu;
/** Captions of names. A letter that is asked for in their line is that of a middle name. */
const OF_NAMES =
  /(?<!\p{L})(first|last|given|family|middle|sur|full)\s?names?(?!\p{L})|^\W*(first|last|given|middle|family)\W*$|^\W*(names?|surname|vorname|nachname|nombre|apellidos?|nom|pr[e\u00e9]nom)\W*$/iu;
const LETTER = /^\W*(initials?|m\.? ?i\.?)\W*$/iu;
/** As far as fields of one line stand from each other in height, in points. */
const LEVEL = 8;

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
/** Words that ask for a signature and say nothing else. */
const isPlainRequest = (text: string): boolean =>
  !/_{3}/.test(text) && asks(text) && !FOR_DAY.test(text) && isInvitation(text);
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
  const isOfAnother = (c: Caption): boolean =>
    all.some((b) => {
      const theirs = b === a ? [] : Object.values(captionsOf(b, texts, all) as Record<string, Caption>);
      return theirs.some((t) => t.text === c.text && t.far < c.far);
    });
  const more = over.filter((c) => c !== main && !isOfAnother(c));
  // `(Signature)` below a line asks for one, whatever stands to its left.
  if (!WEAK.test(main.text) && (isClose || main.text.length <= LONGEST))
    return [
      main.text,
      ...more.filter((c) => !BESIDE.test(main.text) && isPlainRequest(c.text)).map((c) => c.text),
    ];
  return [main.text, ...more.map((c) => c.text)];
}

/** A field for a signature without any size holds the one of a publisher, and nobody signs there. */
export const isUnseen = ({ fieldType, rect }: Annotation): boolean =>
  fieldType === 'Sig' && (rect[0] === rect[2] || rect[1] === rect[3]);

/** Fields of a page that only the owner fills, by name. They are known by their kind, their own words and their caption. */
export function ownersFields(
  items: readonly Any[],
  annotations: readonly Annotation[],
): Map<string, OwnersPart> {
  return new Map([...ownersPlaces(items, annotations)].map(([name, { part }]) => [name, part]));
}
export interface OwnersPlace {
  part: OwnersPart;
  /** The words that say so. */
  at: string;
  rect: readonly number[];
  /** A day whose own words do not speak of signing. It may be another one while nobody has signed beside it. */
  isUnsure: boolean;
}
/** Whether a day stands in the line of a signature. */
export function isBeside(day: readonly number[], [, bottom = 0, , top = 0]: readonly number[]): boolean {
  const middle = ((day[1] ?? 0) + (day[3] ?? 0)) / 2;
  return middle > bottom - NEAR && middle < top + NEAR;
}
/** The name under which something that is drawn over a page is looked at as if it were a field. */
const DRAWN = '\u0000drawn';
/** The place for a signature or its day on which this lies: the one that a field there would be for. */
export function placeUnder(
  rect: readonly number[],
  items: readonly Any[],
  annotations: readonly Annotation[],
): OwnersPlace | undefined {
  const drawn = { subtype: 'Widget', fieldType: 'Tx', fieldName: DRAWN, rect: [...rect] };
  const texts = printed(items).flatMap(withTheirLines);
  return ownersPlaces(items, [...annotations, drawn], texts).get(DRAWN);
}
/** `Signature ________ Date ________` is one text, and has two places to write on. */
function withTheirLines(t: Printed): Printed[] {
  const wide = (t.right - t.left) / Math.max(1, t.text.length);
  const all = [...t.text.matchAll(/(?:(?!_{3}).)+(?:_{3,})?|_{3,}/gu)];
  if (all.length < 2) return [t];
  return all.map((m) => ({
    ...{ ...t, text: m[0].trim(), left: t.left + wide * (m.index + m[0].length - m[0].trimStart().length) },
    right: t.left + wide * (m.index + m[0].length),
  }));
}
/** Captions that something drawn lies on, as a signature does on `Signature ________`. */
const under = ({ rect }: Annotation, texts: readonly Printed[]): string[] =>
  texts.filter((t) => meet(rect, [t.left, t.y, t.right, t.y + t.height])).map((t) => t.text);
export const meet = (
  [left = 0, bottom = 0, right = 0, top = 0]: readonly number[],
  [l = 0, b = 0, r = 0, t = 0]: readonly number[],
): boolean => left < r && right > l && bottom < t && top > b;

export function ownersPlaces(
  items: readonly Any[],
  annotations: readonly Annotation[],
  texts: readonly Printed[] = printed(items),
): Map<string, OwnersPlace> {
  const found = new Map<string, OwnersPlace>();
  const isSpanish = isInSpanish(texts.map((t) => t.text));
  const isToSign = (s: string): boolean => asks(s) || (isSpanish && FIRMA.test(s));
  const lines = texts
    .filter((t) => isToSign(ends(t.text)) && !OF_SIGNER.test(ends(t.text)))
    .map((t) => ({ low: t.y - NEAR, high: t.y + NEAR }));
  const fields = annotations.flatMap((a) =>
    a.subtype === 'Widget' && a.fieldName != null && !isUnseen(a) ? [{ ...a, name: a.fieldName }] : [],
  );
  const saidOf = (a: Annotation & { name: string }): string[] => {
    const beside = nearest(a, texts, fields);
    if (a.name !== DRAWN) return [a.alternativeText ?? '', words(a.name), ...beside];
    const own = under(a, texts);
    // On the line of a caption it belongs to that one, whatever stands left of it: `Signature ____ Date ____`.
    const onLine = own.filter((s) => /_{3}/.test(s) && (DATE.test(s) || isToSign(s)));
    return onLine.length > 0 ? onLine : [...own, ...beside];
  };
  const texted = fields
    // Some forms take a picture of a signature on a button.
    .filter((a) => a.fieldType === 'Tx' || a.pushButton === true)
    .map((a) => ({
      a,
      said: saidOf(a).map(ends),
    }));
  const isAmongNames = (a: Annotation): boolean =>
    texted.some(
      (b) =>
        b.a !== a &&
        Math.abs((b.a.rect[1] ?? 0) - (a.rect[1] ?? 0)) < LEVEL &&
        b.said.some((s) => OF_NAMES.test(s) && !isToSign(s)),
    );
  const mark = (a: Annotation & { name: string }, at: string): void => {
    found.set(a.name, { part: 'signature', at, rect: a.rect, isUnsure: false });
    lines.push({ low: (a.rect[1] ?? 0) - NEAR, high: (a.rect[3] ?? 0) + NEAR });
  };
  for (const a of fields)
    if (a.fieldType === 'Sig') mark(a, nearest(a, texts, fields).map(ends).find(isToSign) ?? '');
  for (const { a, said } of texted) {
    const at = said.find(
      (s) =>
        isToSign(s) &&
        !DATE.test(s) &&
        !OF_SIGNER.test(s) &&
        (!BESIDE.test(s) || BOTH.test(s) || FIRST.test(s)),
    );
    if (at !== undefined && !(LETTER.test(at) && isAmongNames(a))) mark(a, at);
  }
  for (const { a, said } of texted) {
    if (found.has(a.name)) continue;
    const middle = ((a.rect[1] ?? 0) + (a.rect[3] ?? 0)) / 2;
    const isNear = lines.some((l) => middle > l.low && middle < l.high);
    const isOfSigning = (s: string): boolean => SIGNATURE.test(s) || SIGNED.test(s) || isToSign(s);
    // A field that is only named `Date` is another day where any caption of it says so, as `Date of birth`.
    const isOther = said.some((s) => OTHER_DAY.test(s) && !isOfSigning(s));
    const at = said.find((s) => DATE.test(s) && (isOfSigning(s) || (isNear && !isOther)));
    if (at !== undefined) found.set(a.name, { part: 'date', at, rect: a.rect, isUnsure: !isOfSigning(at) });
  }
  return found;
}
/** Whether a short text is the caption of a place for a signature, outside of a form with fields. */
export const isPlaceToSign = (text: string, isSpanish = false): boolean =>
  text.length <= LONGEST &&
  (asks(text) || (isSpanish && FIRMA.test(text))) &&
  !DATE.test(text) &&
  !OF_SIGNER.test(text) &&
  (!BESIDE.test(text) || BOTH.test(text) || FIRST.test(text));
/** Whether it asks for a day, and whether its own words say that it is that of a signature. */
export function dayAskedIn(text: string): 'of signing' | 'any' | null {
  if (text.length > LONGEST || !DATE.test(text)) return null;
  if (SIGNATURE.test(text) || SIGNED.test(text) || asks(text)) return 'of signing';
  return OTHER_DAY.test(text) ? null : 'any';
}
/** Fields that ask for a day and do not say which, by name. Each may be that of a signature above or below it. */
export function bareDays(
  items: readonly Any[],
  annotations: readonly Annotation[],
): Map<string, Omit<OwnersPlace, 'part'>> {
  const texts = printed(items);
  const fields = annotations.filter((a) => a.subtype === 'Widget' && a.fieldName != null && !isUnseen(a));
  return new Map(
    fields.flatMap((a) => {
      if (a.fieldType !== 'Tx') return [];
      const said = [a.alternativeText ?? '', words(a.fieldName ?? ''), ...nearest(a, texts, fields)].map(
        ends,
      );
      const at = said.find((s) => dayAskedIn(s) === 'any');
      const isOther = said.some((s) => OTHER_DAY.test(s));
      return at === undefined || isOther
        ? []
        : [[a.fieldName ?? '', { at, rect: a.rect, isUnsure: true }] as const];
    }),
  );
}
/** Whoever signs, by what they are and not by name. */
const ROLES =
  /(?<!\p{L})(\p{L}*vertreter(in)?|prokurist(in)?|vorstand|inhaber(in)?|bevollm[a\u00e4]chtigter?|representatives?|repr[e\u00e9]sentante?|officers?|officials?|members?|presidents?|partners?|executives?|agents?|trustees?|executors?|attorneys?|notary|designee|preparer|notar(in)?|holders?|suppliers?|contractors?|consultants?|less(or|ee)|licens(or|ee)|compan(y|ies)|directors?|managers?|part(y|ies)|chair(man|person)?|secretary|treasurer|auftrag(nehmer|geber)(in)?|gesch[a\u00e4]ftsf[u\u00fc]hrer(in)?|vertragspartner|proveedor|gerente|directeur|fournisseur)(?!\p{L})/iu;
/** Whether it says what belongs beside or below it, as `Date`, `Title` and `Name of the witness` do. */
const isLabel = (text: string): boolean =>
  /:\s*$/.test(text) || [BESIDE, DATE, ROLES].some((x) => x.test(text)) || asks(text);
/** Small words within a name. In a sentence others are small too. */
const SMALL = /^(van|von|vom|zu|zur|der|den|de|del|della|di|da|dos|du|la|le|el|al|bin|ibn|y|e|und)$/u;
/** What stands at such a place in the text of a document. A name is one, and a word that says what belongs there is none. */
export function signsWith(value: string, isWord = false): 'name' | 'mark' | null {
  const text = value.trim();
  if (text === '' || text.length > LONGEST_NAME || isInvitation(text)) return null;
  if (isSignedAs(text)) return 'name';
  if (isLabel(text)) return null;
  const isName = whoIn(text) !== null && text.split(/\s+/).every((w) => /^\P{Ll}/u.test(w) || SMALL.test(w));
  if (!isName) return isWord && LETTERS.test(text) ? 'mark' : null;
  return /\s/.test(text) ? 'name' : isWord ? 'mark' : null;
}

/** Whether it says what somebody is and not who, as `Authorized Representative` does. Such words are printed in blank forms. */
export function isOffice(text: string): boolean {
  if (isLabel(text)) return true;
  const own = text.replaceAll(AROUND, ' ').replaceAll(/[\s\p{P}_]+/gu, '');
  return own === '';
}
/** Words that ask for a signature: a caption of a place for it, or a sentence, which may only speak of one. */
export function signPlace(text: string, isSpanish: boolean): 'caption' | 'sentence' | null {
  const said = ends(text);
  if (!(asks(said) || (isSpanish && FIRMA.test(said))) || OF_SIGNER.test(said)) return null;
  if (DATE.test(said) && !BOTH.test(said)) return null;
  if (text.length > LONGEST) return ENDING.test(text) && /:\s*$/.test(text) ? 'caption' : 'sentence';
  return !BESIDE.test(text) || BOTH.test(text) || FIRST.test(text) ? 'caption' : null;
}

/** Where the page asks for a signature on paper, and whether it does so at all, be it in a field or not. */
export const askingTexts = (items: readonly Any[]): Printed[] =>
  printed(items).filter((t) => asks(ends(t.text)));
export const asksForSignature = (items: readonly Any[]): boolean => askingTexts(items).length > 0;
