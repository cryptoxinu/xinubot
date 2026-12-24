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
  /** Tokens of reasoning. */
  reasoning: string;
  /** Pieces of `cacheWrite`, by the time they live. */
  written?: string[];
  /**
   * `input` leaves out what was read from the cache and written to it, and is stated when the answer starts. That count
   * is an estimate: one that comes with the end stands in its place, also a lower one, such as none for a prompt that was
   * wholly cached. The other formats count all of the input in one and state it at the end.
   */
  inputApart?: true;
  /** `output` leaves out the reasoning. */
  reasoningApart?: true;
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
const at = (v: unknown, path: string): unknown => path.split('.').reduce((o, k) => objOf(o)[k], v);

/** The last that was said of one count, and whether that was at the end of the answer. */
interface Said {
  count: number;
  final: boolean;
}

/**
 * Follows the frames of one answer and says whether its counts are those of the whole of it. Each count has a history of
 * its own, so a frame that leaves one out hides nothing that was said of it before.
 */
export class Meter {
  readonly #at: Counts;
  readonly #paths: string[];
  readonly #said = new Map<string, Said>();
  #content = false;
  #ended = false;
  /** Counts came with the end or after it, and nothing of the answer after them. */
  #final = false;
  /** A count that cannot be one, that went down, or that has two values at the end: nobody can say what is right. */
  #torn = false;
  /** The most that one frame left for a side that it did not state, from its total. */
  readonly #implied = { all: 0, output: 0 };

  constructor(counts: Counts) {
    this.#at = counts;
    const { input, output, total, cachedRead, cacheWrite, reasoning, written = [] } = counts;
    this.#paths = [input, output, total, cachedRead, cacheWrite, reasoning, ...written].filter(
      (p) => p !== undefined,
    );
  }

  see({ content, end, usage }: Frame): void {
    if (content) {
      this.#content = true;
      this.#final = false;
    }
    this.#ended ||= end;
    if (typeof usage !== 'object' || usage === null) return;
    const now = new Map<string | undefined, number>();
    for (const path of this.#paths) {
      const v = at(usage, path);
      if (v === undefined || v === null) continue;
      if (!Number.isSafeInteger(v) || (v as number) < 0) {
        this.#torn = true;
        continue;
      }
      const count = v as number;
      now.set(path, count);
      const before = this.#said.get(path);
      const settles = this.#at.inputApart === true && path === this.#at.input && this.#ended;
      this.#torn ||=
        before !== undefined && (before.final ? count !== before.count : count < before.count && !settles);
      this.#said.set(path, { count, final: this.#ended });
    }
    this.#final = this.#ended;
    const total = now.get(this.#at.total);
    if (total === undefined) return;
    const { all, output } = this.#sides((path) => now.get(path) ?? null);
    if (all === null && output !== null) this.#implied.all = Math.max(this.#implied.all, total - output);
    if (output === null && all !== null) this.#implied.output = Math.max(this.#implied.output, total - all);
  }

  /** All of the input and all of the output, by the counts that are given; null for a side that is not stated. */
  #sides(count: (path: string | undefined) => number | null): { all: number | null; output: number | null } {
    const { inputApart, reasoningApart, cachedRead, cacheWrite, reasoning } = this.#at;
    const [fresh, answer] = [count(this.#at.input), count(this.#at.output)];
    const cache = inputApart ? (count(cachedRead) ?? 0) + (count(cacheWrite) ?? 0) : 0;
    const thought = reasoningApart ? (count(reasoning) ?? 0) : 0;
    return { all: fresh === null ? null : fresh + cache, output: answer === null ? null : answer + thought };
  }

  /**
   * The counts, when they are final and agree with each other and with the answer; else null. A missing side is worked
   * out from the total. However a side was found, it is never less than what was said of it before.
   */
  usage(): TokenUsage | null {
    if (!this.#final || this.#torn) return null;
    const { input: fresh, output: answer, total: sum, reasoning: thought, written = [] } = this.#at;
    const { inputApart = false, reasoningApart = false } = this.#at;
    const last = (path: string | undefined): number | null =>
      path === undefined ? null : (this.#said.get(path)?.count ?? null);
    const known = (path: string | undefined, early = false): number | null =>
      path !== undefined && (early || this.#said.get(path)?.final === true) ? last(path) : null;
    const cache = { cachedRead: this.#at.cachedRead, cacheWrite: this.#at.cacheWrite };
    // What was only said on the way is missing at the end.
    if (!inputApart && Object.values(cache).some((p) => last(p) !== null && known(p) === null)) return null;
    const cachedRead = last(cache.cachedRead) ?? 0;
    const cacheWrite = last(cache.cacheWrite) ?? 0;
    const reasoning = last(thought) ?? 0;
    const total = known(sum);
    const seen = this.#sides(last);
    let all = known(fresh, inputApart) === null ? null : seen.all;
    // Reasoning that is counted beside the answer belongs to the end as the answer does.
    const whole = !reasoningApart || last(thought) === null || known(thought) !== null;
    let output = known(answer) === null || !whole ? null : seen.output;
    if (all === null && output !== null && total !== null) all = total - output;
    else if (output === null && all !== null && total !== null) output = total - all;
    if (all === null || output === null) return null;
    if (all < Math.max(seen.all ?? 0, this.#implied.all)) return null;
    if (output < Math.max(seen.output ?? 0, this.#implied.output)) return null;
    if (total !== null ? total !== all + output : (last(sum) ?? 0) > all + output) return null;
    if (reasoning > output || (this.#content && output === 0)) return null;
    if (written.reduce((n, p) => n + (last(p) ?? 0), 0) > cacheWrite) return null;
    const input = all - cachedRead - cacheWrite;
    if (input < 0) return null;
    const unreported = (['cachedRead', 'cacheWrite'] as const).filter((k) => last(cache[k]) === null);
    return {
      ...{ input, cachedRead, cacheWrite, output, units: {} },
      ...(unreported.length === 0 ? {} : { unreported }),
    };
  }
}
