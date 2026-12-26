import { createHash } from 'node:crypto';
import type { PDFDict, PDFDocument, PDFObject } from '@cantoo/pdf-lib';
import { failed, needsApp } from '../limits.ts';
import { type OwnersWord, outOf, unclearOf, unsureOf } from '../signed.ts';
import type { Doubt } from './by-hand.ts';
import { type Library, library, loaded } from './library.ts';
import { ownersPart } from './read.ts';
import { signaturesIn } from './signatures.ts';
import {
  type Standing,
  asDoubt,
  daysLeft,
  freeIn,
  isAt,
  isHeldAbove,
  partOf,
  standingIn,
  takeOut,
} from './take-out.ts';

/** What the pages are taken for: with pages that a bot has changed or written, or by the owner's own word. */
export interface PagesAsk {
  isAltered?: boolean;
  onSigned?: OwnersWord;
}
export interface OffPages {
  notes: string[];
  takenOut: string[];
  doubts: Doubt[];
}
export const OF_DIGITAL = 'The digital signature';
/** Whether signatures have to go from the pages, as something in the new file is not what was signed (R-548). */
const isStrict = ({ isAltered, onSigned }: PagesAsk): boolean =>
  onSigned === 'take_out' || (isAltered === true && onSigned !== 'blank');

/**
 * Takes the signatures off the pages that are wanted, where changed pages stand in the new file. Single pages of a signed
 * file that nobody has changed keep theirs, as nothing under them is another. `numbers`: from 0.
 */
export async function signaturesOff(
  l: Library,
  pdf: PDFDocument,
  bytes: Buffer,
  numbers: readonly number[],
  ask: PagesAsk,
): Promise<OffPages> {
  const nothing: OffPages = { notes: [], takenOut: [], doubts: [] };
  const wanted = new Set(numbers.map((n) => n + 1));
  const around = await ownersPart(bytes, (n) => wanted.has(n));
  const all = standingIn(l, pdf, signaturesIn(l, pdf, bytes), around);
  // Digital ones go from every new file of pages, whatever stands in it.
  const standing = all.filter((s) => s.as !== 'digital' && s.place !== undefined);
  const digital = all.filter((s) => s.as === 'digital');
  const who = [...new Set(digital.flatMap((s) => (s.who === null ? [] : [s.who])))].join(', ');
  const notes =
    digital.length === 0 ? [] : [`${OF_DIGITAL}${who === '' ? '' : ` of ${who}`} is not in the new file.`];
  // Also where nothing goes: the owner is told of what nobody can judge, unless they have said that nobody has signed.
  const doubts =
    ask.onSigned === 'blank' ? [] : [...around.doubts, ...freeIn(l, pdf, around, standing).flatMap(asDoubt)];
  if (!isStrict(ask)) {
    const pages = [
      ...new Set([...standing.map((s) => s.place?.page ?? 0), ...around.fixed.map((f) => f.page)]),
    ].sort((a, b) => a - b);
    if (pages.length === 0 || ask.onSigned === 'blank')
      return { ...nothing, notes: [...notes, ...unclearOf(doubts)], doubts };
    const named = `page${pages.length === 1 ? '' : 's'} ${pages.join(', ')}`;
    return {
      ...{ ...nothing, doubts },
      notes: [
        ...notes,
        `The signatures on ${named} of the old file are still there, as nothing on them was changed.`,
        ...unclearOf(doubts),
      ],
    };
  }
  const [one] = around.fixed;
  if (one !== undefined)
    throw needsApp(
      `${partOf(one)}, and in the new file it would stand beside changed pages, as if somebody had signed those. Tell the owner so in one sentence, and give the pages in two files, or ask for the page without the signature. Only when they have said that nobody has signed it, call again with signed: "blank"`,
    );
  const days = daysLeft(l, pdf, around, standing);
  takeOut(l, pdf, standing);
  const stuck = standing.find((s) => isHeldAbove(l, pdf, s));
  if (stuck !== undefined)
    throw needsApp(
      `a signature is held in a way that cannot be taken out here, and it would stand beside changed pages: ${outOf([stuck]).join('')}. Tell the owner so in one sentence, and give the pages in two files`,
    );
  if (standing.length > 0)
    notes.push(
      `Changed pages stand in the new file, so the old signature is not in it, and it has to be signed again: ${outOf(standing, around.beside).join('; ')}.`,
      ...unsureOf(standing, around.beside),
      ...days,
    );
  notes.push(...unclearOf(doubts));
  return { notes, takenOut: outOf(standing, around.beside), doubts };
}

/** The source as its pages have to read in the new file, for the check, and what may not stand on them. */
export async function withoutSigned(
  bytes: Buffer,
  numbers: readonly number[],
  ask: PagesAsk,
): Promise<{ bytes: Buffer; gone: Standing[] }> {
  if (!isStrict(ask)) return { bytes, gone: [] };
  const l = await library();
  const pdf = await loaded(l, bytes, false);
  const wanted = new Set(numbers.map((n) => n + 1));
  const around = await ownersPart(bytes, (n) => wanted.has(n));
  if (around.fixed.length > 0) throw failed('a signature is part of a page that stands beside changed ones');
  const gone = standingIn(l, pdf, signaturesIn(l, pdf, bytes), around).filter(
    (s) => s.as !== 'digital' && s.place !== undefined,
  );
  if (gone.length === 0) return { bytes, gone };
  takeOut(l, pdf, gone);
  if (gone.some((s) => isHeldAbove(l, pdf, s))) throw failed('a signature is left in it');
  return { bytes: Buffer.from(await pdf.save({ updateFieldAppearances: false })), gone };
}
/** What the fields for a text or a choice show on a page, each picture as the digest of its drawing. */
function shownOn(l: Library, pdf: PDFDocument, page: number): string[] {
  const at = (d: PDFDict, key: string): PDFObject | undefined => d.lookup(l.PDFName.of(key));
  const kindOf = (d: PDFDict): string => {
    let field: PDFObject | undefined = d;
    for (let n = 0; field instanceof l.PDFDict && n < 32; n++, field = at(field, 'Parent'))
      if (at(field, 'FT') !== undefined) return String(at(field, 'FT'));
    return '';
  };
  const all = pdf.getPage(page).node.Annots();
  return (all?.asArray() ?? []).flatMap((_, i) => {
    const d = all?.lookup(i);
    if (!(d instanceof l.PDFDict) || String(at(d, 'Subtype')) !== '/Widget') return [];
    if (!['/Tx', '/Ch'].includes(kindOf(d))) return [];
    const looks = at(d, 'AP');
    const look = looks instanceof l.PDFDict ? at(looks, 'N') : undefined;
    return [
      look instanceof l.PDFStream ? createHash('sha256').update(look.getContents()).digest('hex') : 'nothing',
    ];
  });
}
/** That the fields on these pages of the new file, from `first` on, show what they show in the source. */
export async function checkShown(
  source: Buffer,
  numbers: readonly number[],
  next: Buffer,
  first: number,
): Promise<void> {
  const l = await library();
  const [a, b] = [await loaded(l, source, false), await loaded(l, next, false)];
  for (const [i, n] of numbers.entries())
    if (shownOn(l, a, n).join() !== shownOn(l, b, first + i).join())
      throw failed(`a field on page ${n + 1} of the source shows something else in the new file`);
}
/** That on these pages of the new file, from `first` on, nothing stands any more of what had to go. */
export async function checkGone(
  next: Buffer,
  first: number,
  numbers: readonly number[],
  gone: readonly Standing[],
): Promise<void> {
  if (gone.length === 0) return;
  const l = await library();
  const pdf = await loaded(l, next, false);
  for (const [i, n] of numbers.entries()) {
    const rects = gone.flatMap((s) => (s.place?.page === n + 1 ? [s.place.rect] : []));
    const annots = pdf.getPage(first + i).node.Annots();
    for (const [k] of (annots?.asArray() ?? []).entries()) {
      const d = annots?.lookup(k);
      if (!(d instanceof l.PDFDict)) continue;
      const isThere = rects.some((rect) => isAt(l, d, rect));
      const isShown = ['AP', 'V'].some((key) => d.has(l.PDFName.of(key)));
      if (isThere && isShown) throw failed('a signature is left on a page');
    }
  }
}
