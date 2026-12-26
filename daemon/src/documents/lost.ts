import { plural } from './telling.ts';

/** What a file holds beside its text and no reader takes, with the words for it. */
const KINDS = {
  picture: ['picture was', 'pictures were'],
  chart: ['chart or drawing was', 'charts or drawings were'],
  equation: ['equation is told', 'equations are told'],
  sign: ['sign of a symbol font was', 'signs of a symbol font were'],
  part: ['part in another format was', 'parts in another format were'],
} satisfies Record<string, [one: string, many: string]>;
export type LostKind = keyof typeof KINDS;

/** Counts what was not read, so that nobody takes the text for all there is. */
export class Lost {
  readonly #counts = new Map<LostKind, number>();
  add(kind: LostKind, n = 1): void {
    this.#counts.set(kind, (this.#counts.get(kind) ?? 0) + n);
  }
  addAll(other: Lost): void {
    for (const [kind, n] of other.#counts) this.add(kind, n);
  }
  get lines(): string[] {
    return [...this.#counts].map(
      ([kind, n]) =>
        `${plural(n, KINDS[kind][0], KINDS[kind][1])} ${kind === 'equation' ? 'as signs in a row, so a fraction reads as one number' : 'not read'}.`,
    );
  }
}
