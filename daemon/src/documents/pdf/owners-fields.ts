import type { Annotation, Any } from './fields.ts';
import { type Printed, captionsOf, printed } from './captions.ts';

/** What a bot leaves to the owner in every form: the signature and the initials, and the day on which they were given. */
export type OwnersPart = 'signature' | 'date';

/** `signature` in the languages of the forms that people get, also as the end of a German compound. */
const SIGNATURE =
  /(signatures?|signatur|unterschrift|underskrift|handtekening|assinatura|allekirjoitus)(?!\p{L})|(?<!\p{L})(podpis|firmado|firma d(el|ella|i))(?!\p{L})/iu;
/** The other ways in which forms ask for a name in somebody's own hand, in English, German, Spanish and French. */
const BY_HAND = new RegExp(
  [
    String.raw`(?<!\p{L})(?<!middle )initials(?!\p{L})|(?<!\p{L})initial here`,
    String.raw`(?<!\p{L})sign(ed)?( (here|by|below)|\W*$)|(?<!\p{L})sig\W*$`,
    String.raw`(?<!\p{L})(paraphen?|initialen|handzeichen|namenszeichen|gezeichnet|gez\.)(?!\p{L})`,
    String.raw`(?<!\p{L})hier (unterschreiben|unterzeichnen|signieren)|unter(schrieben|zeichnet)( von|\W*$)`,
    String.raw`(?<!\p{L})(iniciales|r[u\u00fa]brica|firm(e|ar|a) aqu[i\u00ed]|firmad[oa] por)(?!\p{L})`,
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
const asks = (text: string): boolean => SIGNATURE.test(text) || (BY_HAND.test(text) && !NO_HAND.test(text));
/** What a form itself puts into such a field, so that somebody finds it: no name of anybody. */
export const isInvitation = (text: string): boolean =>
  asks(text) || FIRMA.test(text) || !/[\p{L}\p{N}]/u.test(text);

const DATE = /(?<!\p{L})(date[ds]?|signed on|datum|fecha|data|dato|dagtekening)(?!\p{L})/iu;
const SIGNED = /(?<!\p{L})(sign(ed|ing)?|unterzeichn\p{L}*|firmad[ao]|signé|ondertekend)(?!\p{L})/iu;
/** Words that make it another field: the name in letters below a signature, or the office of who signed. */
const BESIDE =
  /(?<!\p{L})(names?|nom|nombre|naam|nome|title|titel|phone|numbers?|address|print(ed)?)(?!\p{L})/iu;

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

/** The caption to the left of a field where it is close, else the nearer one above or below. */
function nearest(a: Annotation, texts: readonly Printed[], all: readonly Annotation[]): string {
  const { left, above, below } = captionsOf(a, texts, all);
  if (left !== undefined && left.far < CLOSE) return left.text;
  const over = [above, below].filter((c) => c !== undefined).sort((x, y) => x.far - y.far)[0];
  return (over ?? left)?.text ?? '';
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
    .filter((t) => isToSign(t.text.slice(0, LONGEST)))
    .map((t) => ({ low: t.y - NEAR, high: t.y + NEAR }));
  const fields = annotations.flatMap((a) =>
    a.subtype === 'Widget' && a.fieldName != null && !isUnseen(a) ? [{ ...a, name: a.fieldName }] : [],
  );
  const texted = fields
    .filter((a) => a.fieldType === 'Tx')
    .map((a) => ({
      a,
      said: [a.alternativeText ?? '', words(a.name), nearest(a, texts, fields)].map((s) =>
        s.slice(0, LONGEST),
      ),
    }));
  const mark = (a: Annotation & { name: string }): void => {
    found.set(a.name, 'signature');
    lines.push({ low: (a.rect[1] ?? 0) - NEAR, high: (a.rect[3] ?? 0) + NEAR });
  };
  for (const a of fields) if (a.fieldType === 'Sig') mark(a);
  for (const { a, said } of texted)
    if (said.some((s) => isToSign(s) && !DATE.test(s) && !BESIDE.test(s))) mark(a);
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
  printed(items).some((t) => asks(t.text.slice(0, LONGEST)));
