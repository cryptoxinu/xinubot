import type { Json } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';

export interface Speech {
  /** In seconds. */
  length: number;
  lines: readonly (readonly [at: number, end: number, text: string])[];
}
/**
 * The part of Xinu Host that listens, played: it knows what is said in each file of the test, and cuts a line at the edge of
 * a piece as the real one does. The real one has tests of its own (`HelperMediaTests`).
 */
export class Ears {
  readonly calls: { from: number; language?: string; load?: boolean }[] = [];
  /** The languages that are on this Mac. */
  readonly models = new Set(['en-US']);
  before: () => Promise<void> | void = () => undefined;
  readonly #speech: () => Speech;

  constructor(speech: Speech | (() => Speech)) {
    this.#speech = typeof speech === 'function' ? speech : () => speech;
  }

  async hear(params: Json): Promise<Json> {
    const p = params as { blob: string; from: number; most: number; language?: string; load?: boolean };
    const { from, most, language: asked, load } = p;
    this.calls.push({
      from,
      ...(asked === undefined ? {} : { language: asked }),
      ...(load === undefined ? {} : { load }),
    });
    await this.before();
    const { length, lines } = this.#speech();
    if (length === 0) throw new XinuError('invalid_file', 'there is no sound in it that this Mac can read');
    const language = p.language ?? 'en-US';
    if (language === 'tlh') return { state: 'no_language', lines: [], length: length * 1000, language };
    if (p.load === true) this.models.add(language);
    if (!this.models.has(language)) return { state: 'no_model', lines: [], length: length * 1000, language };
    const end = p.from + most;
    const heard = lines
      .map(([at, to, text]) => ({ at: at * 1000, end: to * 1000, text }))
      .filter((l) => l.end > p.from && l.at < end)
      .map((l) => ({
        at: Math.max(l.at, p.from),
        end: Math.min(l.end, end),
        text: l.end > end ? `${l.text.slice(0, 5)}-` : l.at < p.from ? `-${l.text.slice(-5)}` : l.text,
      }));
    return { state: 'heard', lines: heard, length: length * 1000, language };
  }
}
