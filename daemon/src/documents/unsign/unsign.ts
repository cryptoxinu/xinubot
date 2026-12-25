import type { OneCell } from '../edits.ts';
import { failed, needsApp } from '../limits.ts';
import { type Parts as Package, type Span, Parts } from '../patch/zip.ts';
import {
  type OwnersWord,
  type Signed,
  leftAs,
  outOf,
  dayStays,
  requireWord,
  toSignAgain,
  unclearOf,
} from '../signed.ts';
import type { StatedSpan } from '../verify.ts';
import { type SignedOffice, signedOffice } from './office.ts';

const SIGNS = 'which only the owner does. Leave it as it is, and make the other changes without it';

const NOTHING: SignedOffice = {
  ...{
    standing: [],
    doubts: [],
    left: [],
    parts: new Set(),
    spans: new Map(),
    cells: [],
    texts: [],
    stuck: null,
  },
};
/** What goes from an Office file together with a change of it. Nothing, where nobody has signed it. */
export class Unsigned {
  readonly #office: SignedOffice;
  /** What stays, as the owner has said that nobody has signed the file. */
  readonly #stays: readonly Signed[];
  constructor(parts: Package, word: OwnersWord | undefined) {
    const found = signedOffice(parts);
    requireWord(found.standing, word);
    this.#stays = word === 'blank' ? found.standing : [];
    this.#office = word === 'blank' ? NOTHING : found;
    const { stuck } = this.#office;
    if (stuck !== null)
      throw needsApp(
        `${stuck}. A change would stand above it, so tell the owner so in one sentence and ask for a file without it`,
      );
  }
  get parts(): ReadonlySet<string> {
    return this.#office.parts;
  }
  /** The parts that have a place to empty, beside those of the change. */
  get touched(): Iterable<string> {
    return this.#office.spans.keys();
  }
  /** All places of a part that are written anew: those of the change, and those of the signatures. */
  spans<K extends string>(part: string, own: readonly Span<K>[]): Span<K | 'signature'>[] {
    const all = this.#office.spans.get(part) ?? [];
    if (own.some((x) => all.some((g) => x.from < g.to && x.to > g.from)))
      throw needsApp(`one of the changes would write over a signature, ${SIGNS}`);
    return [...own, ...all.map((g): Span<'signature'> => ({ ...g, text: '', kind: 'signature' }))];
  }
  /** The cells to set: those that were asked for, and those that a signature or its day has filled. */
  cells(asked: readonly OneCell[]): OneCell[] {
    const key = (c: OneCell): string => `${c.sheet.toLowerCase()}!${c.ref.replaceAll('$', '').toUpperCase()}`;
    const own = new Set(asked.map(key));
    const { cells } = this.#office;
    const twice = cells.find((c) => own.has(key(c)));
    if (twice !== undefined)
      throw needsApp(`${twice.sheet}!${twice.ref} holds a signature or its day, ${SIGNS}`);
    return [...asked, ...cells];
  }
  /** The copy holds none any more, and no change has put one back. */
  done(next: Buffer): { notes: string[]; takenOut: string[] } {
    const { standing } = this.#office;
    const unclear = unclearOf(this.#office.doubts);
    if (standing.length === 0) return { notes: [...leftAs(this.#stays), ...unclear], takenOut: [] };
    const left = signedOffice(new Parts(next)).standing;
    if (left.length > 0)
      throw needsApp(
        `${outOf(left).slice(0, 3).join('; ')} would stand in the copy as a signature, ${SIGNS}`,
      );
    const { left: days } = this.#office;
    return {
      notes: [toSignAgain(standing), ...(days.length === 0 ? [] : [dayStays(days)]), ...unclear],
      takenOut: outOf(standing),
    };
  }
}

/** What the checker found by its own look at both files. */
export interface CheckedOut {
  /** Parts of the old file that are not in the new one. */
  parts: ReadonlySet<string>;
  cells: readonly OneCell[];
  texts: readonly { at: string; text: string }[];
}
/** Whether every signature is out of the new file, and nothing else went under that name. */
export function checkUnsigned(
  old: Buffer,
  next: Buffer,
  { manifest, onSigned: word }: { manifest: readonly StatedSpan[]; onSigned?: OwnersWord | undefined },
): CheckedOut {
  const found = signedOffice(new Parts(old));
  if (found.standing.length > 0 && word === undefined)
    throw failed('it was signed, and nobody has ordered a change of it');
  if (word === 'blank' && found.standing.some((s) => s.as === 'digital')) throw failed('it is not blank');
  const { standing, parts, spans, cells, texts } = word === 'blank' ? NOTHING : found;
  const said = (all: readonly string[]): string => all.toSorted().join('\n');
  const stated = manifest.flatMap(({ part, was, now, kind }) =>
    kind === 'signature' ? [`${was.join('-')} ${now[1] - now[0]} ${part}`] : [],
  );
  const wanted = [...spans].flatMap(([part, all]) => all.map((g) => `${g.from}-${g.to} 0 ${part}`));
  if (said(stated) !== said(wanted)) throw failed('something else was taken out than the signatures');
  if (standing.length > 0 && signedOffice(new Parts(next)).standing.length > 0)
    throw failed('a signature stands in it still');
  return { parts, cells, texts };
}
