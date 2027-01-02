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
import { type SignedOffice, addedTo, namesIn, signedOffice } from './office.ts';

const SIGNS =
  'which goes in when the owner tells you to sign. If they have, call again with `signs`: true; else leave it as it is, and make the other changes without it';
const FIRST = 'Take the signature out first, and make this change in the copy';

/** The lists of what a package holds. */
const LISTS = /^\[Content_Types\]\.xml$|(?:^|\/)_rels\//i;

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
/** What a change says of the signatures. */
export interface Copied {
  notes: string[];
  takenOut: string[];
  /** Nobody can tell whether something in it is a signature, so the file itself has to stay as it is (R-548). */
  isUnsure: boolean;
}
/** What goes from an Office file together with a change of it. Nothing, where nobody has signed it. */
export class Unsigned {
  readonly #office: SignedOffice;
  /** What stays, as the owner has said that nobody has signed the file. */
  readonly #stays: readonly Signed[];
  /** The names that stood there as signatures before the change. */
  readonly #were: readonly Signed[];
  /** The owner has ordered that names go where the file asks for a signature (R-710). */
  readonly #isSigning: boolean;
  constructor(parts: Package, word: OwnersWord | undefined, isSigning = false) {
    this.#isSigning = isSigning;
    const found = signedOffice(parts);
    requireWord(found.standing, word);
    this.#stays = word === 'blank' ? found.standing : [];
    this.#were = namesIn(parts, found);
    this.#office = word === 'blank' ? NOTHING : found;
    const { stuck } = this.#office;
    if (stuck !== null)
      throw needsApp(
        `${stuck}. A change would stand above it, so tell the owner so in one sentence and ask for a file without it`,
      );
  }
  /** Whether something goes out of the sheets themselves, and not only a digital signature with its parts. */
  get isInSheets(): boolean {
    const { cells, spans } = this.#office;
    return cells.length > 0 || [...spans.keys()].some((part) => !LISTS.test(part));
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
      throw needsApp(`one of the changes would write over a signature. ${FIRST}`);
    return [...own, ...all.map((g): Span<'signature'> => ({ ...g, text: '', kind: 'signature' }))];
  }
  /** The cells to set: those that were asked for, and those that a signature or its day has filled. */
  cells(asked: readonly OneCell[]): OneCell[] {
    const key = (c: OneCell): string => `${c.sheet.toLowerCase()}!${c.ref.replaceAll('$', '').toUpperCase()}`;
    const own = new Set(asked.map(key));
    const { cells } = this.#office;
    const twice = cells.find((c) => own.has(key(c)));
    if (twice !== undefined)
      throw needsApp(`${twice.sheet}!${twice.ref} holds a signature or its day. ${FIRST}`);
    return [...asked, ...cells];
  }
  /** The copy holds none any more, and no change has put one there. `mayName`: whether it has written any words. */
  done(next: Buffer, mayName = true): Copied {
    const { standing } = this.#office;
    const unclear = unclearOf(this.#office.doubts);
    if (standing.length > 0 || mayName) {
      const parts = new Parts(next);
      const found = signedOffice(parts);
      const left = standing.length > 0 ? found.standing : [];
      const wrong = this.#isSigning
        ? left.filter((s) => s.as === 'digital')
        : [...new Set([...left, ...addedTo(this.#were, namesIn(parts, found))])];
      if (wrong.length > 0)
        throw needsApp(
          `${outOf(wrong).slice(0, 3).join('; ')} would stand in the copy as a signature, ${SIGNS}`,
        );
    }
    const isUnsure = unclear.length > 0;
    if (standing.length === 0) return { notes: [...leftAs(this.#stays), ...unclear], takenOut: [], isUnsure };
    const { left: days } = this.#office;
    return {
      notes: [toSignAgain(standing), ...(days.length === 0 ? [] : [dayStays(days)]), ...unclear],
      ...{ takenOut: outOf(standing), isUnsure },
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
/**
 * Whether every signature is out of the new file, no name has come to stand there as one, and nothing else went under that
 * name. `mayName`: whether the change that was asked for has any words. `isSigning`: the owner has ordered names there.
 */
export function checkUnsigned(
  old: Buffer,
  next: Buffer,
  {
    manifest,
    onSigned: word,
    mayName = true,
    isSigning = false,
  }: {
    manifest: readonly StatedSpan[];
    onSigned?: OwnersWord | undefined;
    mayName?: boolean;
    isSigning?: boolean;
  },
): CheckedOut {
  const before = new Parts(old);
  const found = signedOffice(before);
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
  if (standing.length === 0 && !mayName) return { parts, cells, texts };
  const after = new Parts(next);
  const now = signedOffice(after);
  const left = isSigning ? now.standing.filter((s) => s.as === 'digital') : now.standing;
  if (standing.length > 0 && left.length > 0) throw failed('a signature stands in it still');
  if (!isSigning && addedTo(namesIn(before, found), namesIn(after, now)).length > 0)
    throw failed('a name stands in it as a signature, and nobody but the owner signs');
  return { parts, cells, texts };
}
