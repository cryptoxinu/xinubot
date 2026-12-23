import type { LanguageModelV4Usage } from '@ai-sdk/provider';
import type { TokenUsage } from '../types.ts';

/** Where the provider's own usage object keeps each count, as a path with dots. */
export interface Counts {
  input: string;
  output: string;
  /** Of input and output together. */
  total?: string;
  cachedRead: string;
  /** Missing: this format has no count of written tokens. */
  cacheWrite?: string;
}

/** What one frame of a wire format says. Within a frame its content comes first, then the end, then the counts. */
export interface Frame {
  /** A piece of the answer, reasoning and refusals included. */
  content: boolean;
  /** The provider's own sign that the answer is over. */
  end: boolean;
  /** Its usage object, when the frame has one. */
  usage: unknown;
}
export type Obj = Record<string, unknown>;
export const objOf = (v: unknown): Obj => (typeof v === 'object' && v !== null ? (v as Obj) : {});
export const listOf = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(objOf) : []);

function countAt(v: unknown, path: string | undefined): number | null {
  if (path === undefined) return null;
  const n = path.split('.').reduce<unknown>((at, k) => objOf(at)[k], v);
  return Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : null;
}

/** Follows the frames of one answer and says whether its counts are those of the whole of it. */
export class Meter {
  readonly #paths: string[];
  #content = false;
  #ended = false;
  #last: unknown = null;
  /** Counts came with the end or after it, and nothing of the answer after them. */
  #final = false;
  /** A count went down: of two that differ, nobody can say which is right. */
  #torn = false;

  constructor(counts: Counts) {
    this.#paths = Object.values(counts) as string[];
  }

  see({ content, end, usage }: Frame): void {
    if (content) {
      this.#content = true;
      this.#final = false;
    }
    this.#ended ||= end;
    if (typeof usage !== 'object' || usage === null) return;
    this.#torn ||= this.#paths.some((p) => (countAt(usage, p) ?? Infinity) < (countAt(this.#last, p) ?? 0));
    this.#last = usage;
    this.#final = this.#ended;
  }

  /**
   * The counts, when they are final and agree with each other and with the answer; else null. The library writes 0 for
   * a count that is missing, so the provider's own object says what was stated; a missing side is worked out from the
   * total.
   */
  usage(u: LanguageModelV4Usage, at: Counts): TokenUsage | null {
    if (!this.#final || this.#torn) return null;
    const total = countAt(u.raw, at.total);
    const stated = { input: countAt(u.raw, at.input) !== null, output: countAt(u.raw, at.output) !== null };
    let all = u.inputTokens.total ?? 0;
    let output = u.outputTokens.total ?? 0;
    if (!stated.input && !stated.output) return null;
    if (!stated.input || !stated.output) {
      if (total === null) return null;
      if (stated.input) output = total - all;
      else all = total - output;
    }
    if (total !== null && total !== all + output) return null;
    if (this.#content && output === 0) return null;
    const { cacheRead: cachedRead = 0, cacheWrite = 0 } = u.inputTokens;
    const input = all - cachedRead - cacheWrite;
    if (![input, cachedRead, cacheWrite, output].every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
    const unreported = (['cachedRead', 'cacheWrite'] as const).filter((k) => countAt(u.raw, at[k]) === null);
    return {
      ...{ input, cachedRead, cacheWrite, output, units: {} },
      ...(unreported.length === 0 ? {} : { unreported }),
    };
  }
}
