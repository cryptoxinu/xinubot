import { asksToSign } from '../pdf/owners-fields.ts';
import type { Signed } from '../signed.ts';
import {
  type Mark,
  type Span,
  type Verdict,
  captionOf,
  dayIn,
  isParty,
  judge,
  personAt,
} from '../signing.ts';

/** A piece of a text between wide gaps, with the caption that it begins with and what stands behind that. */
export interface Asked {
  caption: string;
  value: string;
  /** Where the value begins in the text. */
  from: number;
  /** What stands between the two. A dash, or only a blank, does not say that the value belongs to the caption. */
  mark: 'colon' | 'line' | 'dash' | null;
  /** An empty line stands there to sign on. What follows behind it is printed, and so is a name below it. */
  isEmptyLine: boolean;
}
const GAP = /\t|\n|\ufffc| {3,}/g;
const SPLIT = /^(.{1,80}?)(\s*:\s*|\s*[_.\u2026]{3,}\s*)(.*)$/su;
const DASH = /\s+[\u2013\u2014-]+\s+|\s+(?=\p{Lu})/gu;
const FOR_DAY = /^\s*(?:dated?|datum|fecha)\s+(?=\d|\p{L}{3,9} \d{1,2},? \d{4})/iu;
/** A caption with a name behind it is not longer. */
const LONGEST = 120;
/** The next caption in the same line, where only a blank stands before it: `Signature: Ana Example Date: 4 March`. */
const NEXT =
  /\s+(?=(?:Date|Datum|Fecha|Data|Dato|Dated|Name|Print(?:ed)? [Nn]ame|Title|Titel|Place|Ort|Lugar|Witness)(?!\p{L})[^:\d_]{0,24}(?::|_{3}))/u;
const LINE = /[\s_.\u2026]*$/u;

export function askedIn(text: string, isSpanish: boolean): Asked[] {
  const out: Asked[] = [];
  const ends = [...text.matchAll(GAP)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
  for (let [at, i] = [0, 0]; at < text.length;) {
    const gap = ends[i] ?? { from: text.length, to: text.length };
    const whole = text.slice(at, gap.from);
    const colon = whole.search(/:|[_.\u2026]{3}/u);
    const next = colon < 0 ? null : NEXT.exec(whole.slice(colon));
    const cut = next === null ? whole.length : colon + next.index;
    const piece = whole.slice(0, cut);
    out.push(...pieceOf(piece, at, isSpanish));
    if (next === null) [at, i] = [gap.to, i + 1];
    else at += cut + next[0].length;
  }
  // A caption and what belongs to it may stand on both sides of a gap: `Signature:   Ana Example`.
  return out.map((a, i) => {
    const b = out[i + 1];
    const isOpen = a.mark !== null && a.value === '' && !a.isEmptyLine && b?.mark === null;
    return isOpen ? { ...a, value: b.caption, from: text.indexOf(b.caption, b.from) } : a;
  });
}
function pieceOf(piece: string, at: number, isSpanish: boolean): Asked[] {
  const [, caption = '', mark = '', rest = ''] = SPLIT.exec(piece) ?? [];
  if (mark !== '') {
    const line = /^[\s_.\u2026]*/u.exec(rest)?.[0].length ?? 0;
    const value = rest.slice(line).replace(LINE, '');
    const before = mark + rest.slice(0, line);
    // `____Ana Example____` is written on the line, and `____ Ana Example` stands behind it.
    const isEmptyLine = /[_.\u2026]{3}/u.test(before) && (value === '' || /\s$/u.test(before));
    return [
      {
        ...{ caption, value, isEmptyLine, mark: mark.includes(':') ? 'colon' : 'line' },
        from: at + caption.length + mark.length + line,
      },
    ];
  }
  if (piece.trim() === '') return [];
  // `Dated 4 March 2026`.
  const [day = ''] = FOR_DAY.exec(piece) ?? [];
  if (day !== '' && piece.length <= LONGEST)
    return [
      {
        ...{
          caption: day.trim(),
          value: piece.slice(day.length).trimEnd(),
          mark: 'dash',
          isEmptyLine: false,
        },
        from: at + day.length,
      },
    ];
  // `Signature - Ana Example`, and `Signature Ana Example`.
  if (piece.length <= LONGEST && asksToSign(piece))
    for (const m of piece.matchAll(DASH)) {
      const [caption, from] = [piece.slice(0, m.index).trim(), m.index + m[0].length];
      const value = piece.slice(from).trimEnd();
      if (captionOf(caption, isSpanish) !== null && personAt(value) !== null)
        return [{ caption, value, mark: 'dash', isEmptyLine: false, from: at + from }];
    }
  return [{ caption: piece.trim(), value: '', from: at, mark: null, isEmptyLine: false }];
}

/** Whether somebody has signed with what stands behind this caption in the same text. */
export function behind(a: Asked, isSpanish: boolean): Verdict {
  const kind = captionOf(a.caption, isSpanish);
  if (kind === null || a.isEmptyLine || a.value === '') return null;
  return judge(a.value, kind, a.mark === 'dash' ? 'near' : 'behind');
}
export const typedBy = (at: string, text: string, who: string | null): Signed => ({
  ...{ as: 'typed', part: 'signature', at, text: text.trim(), who, isUnsure: false },
});
/** The name in what stands at a caption, and where it ends. What somebody is stays there. */
export function nameIn(value: string): { to: number; who: string | null; day: Span | null } {
  const { to = value.length, who = null, day = null } = personAt(value) ?? {};
  return { to, who, day };
}
export const ofMark = (m: Mark, at = ''): Signed => typedBy(at, m.text, m.who);
/** The day at a caption for one, beside a signature that stands there. */
export function dayAt({ caption, value }: Pick<Asked, 'caption' | 'value'>): {
  from: number;
  to: number;
  signed: Signed;
} | null {
  const day = dayIn(caption, value);
  if (day === null) return null;
  const text = value.slice(day.from, day.to);
  return { ...day, signed: { ...typedBy(caption, text, null), part: 'date' } };
}
export const drawnAt = (at: string, name: string): Signed => ({
  ...{ as: 'drawn', part: 'signature', name, at, text: '', who: null, isUnsure: false },
});
/** `Signed by` in a cell is the name of a column as well, and what stands beside it is data. */
export const ofCell = (caption: string): boolean => /^\W*signed\W*(by)?\W*$/iu.test(caption);
/** What stands in the first cell of a row and says what belongs into the next one. */
export const isLabel = (text: string): boolean =>
  /^\W*(name|date|place|title|position|address|datum|ort|titel|anschrift|adresse|funktion|fecha|nombre|lugar|cargo|nom|lieu|fonction|telefon|phone|e-?mail)(?!\p{L})/iu.test(
    text,
  ) || isParty(text);
