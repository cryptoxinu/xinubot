/** Recall inside a story, on the real full-text index and, where the model is there, with real vectors. */
import { fuse, scanFloat } from '../vectors.ts';
import { Store, type Hit } from '../store.ts';
import type { Item } from '../world.ts';
import type { Memory } from './engine.ts';

export interface Vectors {
  dim: number;
  items: Float32Array;
  of: (question: string) => Float32Array | undefined;
}
export type Recall = (question: string, at: number, bot: number, space: string) => Memory[];
const day = (at: number): string => String(Math.floor(at)).padStart(9, '0');

const KEPT = /^(decision|promise_bot|promise_owner|preference):/;
/** Decisions, promises and preferences on what the message names, searched among themselves: talk cannot crowd them out. */
export function reserved(
  list: readonly Memory[],
  file: string,
  places: number,
): (rest: Recall) => { recall: Recall; close: () => void } {
  const own = recallFrom(
    list.filter((m) => KEPT.test(m.key)),
    file,
  );
  return (rest) => ({
    recall: (q, at, bot, space) => {
      const first = own.recall(q, at, bot, space).slice(0, places);
      return [...first, ...rest(q, at, bot, space).filter((m) => !first.some((x) => x.text === m.text))];
    },
    close: own.close,
  });
}

export function recallFrom(
  list: readonly Memory[],
  file: string,
  vectors?: Vectors,
): { recall: Recall; close: () => void } {
  const items = list.map((m, n): Item => ({
    id: String(n),
    kind: 'message',
    scope: `space:${m.space}`,
    subject: '',
    predicate: '',
    heading: '',
    text: m.text,
    at: day(m.at),
    validTo: '',
    origin: 'owner',
  }));
  const s = new Store(file, items, [], ['plain']);
  const newest = new Map<string, number[]>();
  for (const [n, m] of list.entries()) if (m.key !== '') newest.set(m.key, [...(newest.get(m.key) ?? []), n]);
  const recall: Recall = (question, at, bot, space) => {
    const may = (h: Hit): boolean => {
      const m = list[h.n] as Memory;
      return m.at < at && (m.bot === undefined || m.bot === bot);
    };
    const words = s.lexical({ text: question, space }, 'plain', 60, { from: '0', to: day(at) }).filter(may);
    let hits = words;
    const q = vectors?.of(question);
    if (vectors !== undefined && q !== undefined) {
      const allowed = Uint32Array.from(
        list.flatMap((m, n) => (m.space === space && may({ n, score: 0 }) ? [n] : [])),
      );
      hits = fuse([
        { hits: words, weight: 1 },
        { hits: scanFloat(vectors.items, vectors.dim, q, allowed, 60), weight: 1 },
      ]);
    }
    // A value that was replaced gives way to the one in force, where the replacement may be read.
    const out: Memory[] = [];
    for (const h of hits.slice(0, 30)) {
      const m = list[h.n] as Memory;
      const now = (newest.get(m.key) ?? []).filter((n) => may({ n, score: 0 })).at(-1);
      const x = now === undefined ? m : (list[now] as Memory);
      if (!out.includes(x)) out.push(x);
    }
    return out;
  };
  return { recall, close: () => s.close() };
}
