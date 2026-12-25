import { dayAskedIn, isPlaceToSign, signsWith, whoIn } from '../pdf/owners-fields.ts';
import type { Signed } from '../signed.ts';

/** A piece of a text between wide gaps, with the caption that it begins with and what stands behind that. */
export interface Asked {
  caption: string;
  value: string;
  /** Where the value begins in the text. */
  from: number;
  /** A sign or a line stands between the two, so the value belongs to the caption for sure. */
  isMarked: boolean;
}
const GAP = /\t|\n|\ufffc| {3,}/g;
const SPLIT = /^(.{1,80}?)(\s*:\s*|\s*[_.\u2026]{3,}\s*|\s+(?=\/s\/))(.*)$/su;
/** The next caption in the same line, where only a blank stands before it: `Signature: Ana Example Date: 4 March`. */
const NEXT =
  /\s+(?=(?:Date|Datum|Fecha|Data|Dato|Dated|Name|Print(?:ed)? [Nn]ame|Title|Titel|Place|Ort|Lugar|Witness)(?!\p{L})[^:\d]{0,24}:)/u;
const LINE = /[\s_.\u2026]*$/u;

export function askedIn(text: string): Asked[] {
  const out: Asked[] = [];
  const ends = [...text.matchAll(GAP)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
  for (let [at, i] = [0, 0]; at < text.length;) {
    const gap = ends[i] ?? { from: text.length, to: text.length };
    const whole = text.slice(at, gap.from);
    const colon = whole.search(/:|[_.\u2026]{3}/u);
    const next = colon < 0 ? null : NEXT.exec(whole.slice(colon));
    const cut = next === null ? whole.length : colon + next.index;
    const piece = whole.slice(0, cut);
    const [, caption = '', mark = '', rest = ''] = SPLIT.exec(piece) ?? [];
    const line = /^[\s_.\u2026]*/u.exec(rest)?.[0].length ?? 0;
    if (mark !== '')
      out.push({
        ...{ caption, value: rest.slice(line).replace(LINE, ''), isMarked: true },
        from: at + caption.length + mark.length + line,
      });
    else if (piece.trim() !== '') out.push({ caption: piece.trim(), value: '', from: at, isMarked: false });
    if (next === null) [at, i] = [gap.to, i + 1];
    else at += cut + next[0].length;
  }
  // A caption and what belongs to it may stand on both sides of a gap: `Signature:   Ana Example`.
  return out.map((a, i) => {
    const b = out[i + 1];
    const isOpen = a.isMarked && a.value === '' && b?.isMarked === false && isAsking(a.caption);
    return isOpen ? { ...a, value: b.caption, from: text.indexOf(b.caption, b.from) } : a;
  });
}
const isAsking = (caption: string): boolean => isPlaceToSign(caption, true) || dayAskedIn(caption) !== null;

/** A text that stands for a signature at its caption, or null. */
export function typedAt(
  { caption, value, isMarked }: Pick<Asked, 'caption' | 'value' | 'isMarked'>,
  isSpanish: boolean,
): Signed | null {
  const isDay = dayAskedIn(caption) === 'of signing';
  if (isDay && /\d/.test(value) && value.length <= LONGEST)
    return { ...typed(caption, value), part: whoIn(value) === null ? 'date' : 'signature' };
  if (!isPlaceToSign(caption, isSpanish)) return null;
  const how = signsWith(value, isMarked);
  return how === null ? null : { ...typed(caption, value), isUnsure: how === 'mark' };
}
const LONGEST = 80;
const typed = (at: string, text: string): Signed => ({
  ...{ as: 'typed', part: 'signature', at, text: text.trim(), who: whoIn(text.trim()), isUnsure: false },
});
/** The day beside a signature that stands there. */
export function dayAt({ caption, value }: Pick<Asked, 'caption' | 'value'>): Signed | null {
  const day = dayAskedIn(caption);
  if (day === null || !/\d/.test(value) || value.trim().length > LONGEST) return null;
  return { ...typed(caption, value), part: 'date', who: null, isUnsure: day === 'any' };
}
export const drawnAt = (at: string, name: string, isUnsure = false): Signed => ({
  ...{ as: 'drawn', part: 'signature', name, at, text: '', who: null, isUnsure },
});
