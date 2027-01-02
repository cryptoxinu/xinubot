import { XinuError } from '../../errors.ts';
import type { Redactor } from '../../ports.ts';
import { reading } from '../../redact/remembered.ts';
import { PLACEHOLDERS } from '../../redact/patterns.ts';
import type { Tx } from '../../store/index.ts';
import { masked, valuesIn } from '../../vault/file-text.ts';
import { type Found, KINDS } from '../../vault/kinds.ts';
import type { FileWords, SealedFile } from '../file-words.ts';

/** A text of the old assistant as it may be kept. */
export interface Clean {
  text: string;
  /** What was taken out of it, by kind and number. */
  notes: string[];
  sealed?: SealedFile;
  onlySecret?: true;
}
export interface SealingParts {
  redactor: () => Redactor;
  words: () => FileWords | null;
  /** A dry run looks, and puts nothing into the vault. */
  isDry: boolean;
}

const counted = (names: readonly string[]): string =>
  [...new Set(names)].map((n) => `${n} (${names.filter((x) => x === n).length})`).join(', ');

/** Sends the values in the texts of an import the way that those of a message go: into the vault (rule 7, R-311). */
export class Sealing {
  readonly #o: SealingParts;

  constructor(o: SealingParts) {
    this.#o = o;
  }

  places(path: string, text: string): Found[] {
    return valuesIn(this.#o.redactor(), path, text);
  }
  /** Whether what is left of a text still holds a key or a token that the vault has no kind for. */
  holdsSecret(text: string): boolean {
    return this.#o.redactor().redact(text, 'store', { thread: null }).hits.length > 0;
  }

  /**
   * What the old assistant called something, for a line of a report. A key can stand there too, and half a key is known to
   * nobody, so it is cut only when that is out.
   */
  nameOf(name: string, most: number): string {
    const redactor = this.#o.redactor();
    const without = masked(redactor, 'notes/name.md', name);
    const { text } = redactor.redact(without, 'store', { thread: null });
    return text.length <= most ? text : `${text.slice(0, most).replace(/[\uD800-\uDBFF]$/, '')}…`;
  }

  /** Which parts of a text hold a value, also one that goes on over several of them. */
  secretsIn(path: string, text: string): (p: { start: number; end: number; text: string }) => boolean {
    const { edits } = this.#o.redactor().redact(text, 'store', { thread: null });
    const values = [...this.places(path, text), ...edits];
    return (p) =>
      values.some((v) => v.start < p.end && p.start < v.end) ||
      this.places(path, p.text).length > 0 ||
      this.holdsSecret(p.text);
  }

  /** Whether nothing is said beside the values and keys in it. */
  #isOnlySecret(text: string, found: readonly Found[]): boolean {
    const left = found
      .toSorted((a, b) => b.start - a.start)
      .reduce((x, f) => x.slice(0, f.start) + x.slice(f.end), text);
    return !/[\p{L}\p{N}]/u.test(
      this.#o.redactor().redact(left, 'store', { thread: null }).text.replace(PLACEHOLDERS, ''),
    );
  }

  /** `path`: where the text will stand, which says how it is read and of which space its values are. */
  async of(path: string, text: string): Promise<Clean> {
    return await this.#clean(path, text, this.places(path, text));
  }

  /** Share the recogniser's short-lived word cache across a bounded group, never across an await. */
  async *messages(path: string, all: readonly { text: string }[], start: number): AsyncGenerator<Clean> {
    for (let n = start; n < all.length;) {
      const first = n;
      let size = 0;
      while (n < all.length && n - first < 32 && size < 32_000) {
        size += all[n]?.text.length ?? 0;
        n++;
      }
      const batch = reading(() =>
        all.slice(first, n).map(({ text }) => ({ text, found: this.places(path, text) })),
      );
      for (const { text, found } of batch) yield await this.#clean(path, text, found);
    }
  }

  async #clean(path: string, text: string, found: Found[]): Promise<Clean> {
    const sealed = found.length === 0 || this.#o.isDry ? undefined : await this.#take(path, text);
    const without = found.length === 0 ? text : (sealed?.text ?? masked(this.#o.redactor(), path, text));
    const { text: left, hits } = this.#o.redactor().redact(without, 'store', { thread: null });
    const kinds = found.map((f) => KINDS[f.kind].short);
    const others = hits.map(() => 'a key or a token');
    return {
      text: left,
      ...((found.length > 0 || hits.length > 0) && this.#isOnlySecret(text, found)
        ? { onlySecret: true as const }
        : {}),
      notes: [
        ...(kinds.length === 0
          ? []
          : [
              `${sealed?.holds === true || this.#o.isDry ? 'goes to the vault' : 'left out'}: ${counted(kinds)}`,
            ]),
        ...(others.length === 0 ? [] : [`left out: ${counted(others)}`]),
      ],
      ...(sealed === undefined ? {} : { sealed }),
    };
  }
  /** Without its vault a Mac keeps no value: then its kind alone stands in the text. */
  async #take(path: string, text: string): Promise<SealedFile | undefined> {
    try {
      return await this.#o.words()?.take({ path, text });
    } catch (e) {
      if (e instanceof XinuError) return undefined;
      throw e;
    }
  }

  write(t: Tx, all: readonly Clean[]): void {
    for (const { sealed } of all) this.#o.words()?.write(t, sealed);
  }
  async undo(all: readonly Clean[]): Promise<void> {
    for (const { sealed } of all) await this.#o.words()?.undo(sealed);
  }
}
