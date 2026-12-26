import type { Labels } from '@xinu/proto';
import { Finder } from '../../src/find/finder.ts';
import type {
  Asked,
  Asker,
  FileSource,
  FindQuery,
  Found,
  PastPick,
  SourceAnswer,
  SourceHit,
} from '../../src/find/types.ts';
import { tokensOf } from '../../src/find/words.ts';
import type { Clock } from '../../src/ports.ts';
import type { Store } from '../../src/store/index.ts';
import { type FileRecord, NOW, PLACES } from '../fixtures/find/records.ts';
import { FakeClock } from './fake-clock.ts';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const labelsOf = (source: string): Labels => ({
  ...{ spaces: ['personal'], private: true, untrusted: true, privateSources: [source] },
});
export const asker: Asker = {
  ...{ runId: 'run_1', threadId: 'thr_1', bot: 'primary', space: 'personal', askedBy: null },
};

/** A place that answers as it is told, and notes whatever is asked of it. */
export function fakeSource(
  id: string,
  answer: Partial<SourceAnswer> | ((q: Asked, signal: AbortSignal) => Promise<SourceAnswer>),
  o: { space?: string } = {},
): FileSource & { calls: string[] } {
  const calls: string[] = [];
  return {
    ...{ id, label: `The ${id}`, space: o.space ?? 'personal', labels: labelsOf(id), calls },
    search(q, { signal }) {
      calls.push('search');
      if (typeof answer === 'function') return answer(q, signal);
      return Promise.resolve({ hits: [], truncated: false, coverage: 'content', ...answer });
    },
    check: () => Promise.reject(new Error('nothing was picked')),
    fetch: () => Promise.reject(new Error('nothing was picked')),
  };
}
export const hit = (name: string, more: Partial<SourceHit> = {}): SourceHit => ({
  ...{ ref: name, name, kind: 'pdf', size: 1000, matched: [], dates: {} },
  ...more,
});
export const found = (
  name: string,
  more: Partial<SourceHit> = {},
  source = fakeSource('drive:1', {}),
): Found => ({
  ...hit(name, more),
  source,
});
export const asked = (words: string[], more: Partial<Asked> = {}): Asked => ({
  ...{ words, said: words, kinds: [], days: {}, about: '' },
  ...more,
});

/** Only the time zone of the owner is read from it. */
const noStore = { readTx: () => 'UTC' } as unknown as Store;
export function finderOf(
  sources: readonly FileSource[],
  o: { clock?: Clock; picks?: PastPick[]; failed?: (source: string) => void } = {},
): { find: (q: FindQuery, signal?: AbortSignal) => ReturnType<Finder['find']> } {
  const finder = new Finder({
    ...{ clock: o.clock ?? new FakeClock(NOW), store: () => noStore, picks: () => o.picks ?? [] },
    ...{ failed: o.failed ?? (() => undefined), sources: () => [...sources] },
  });
  return { find: (q, signal = new AbortController().signal) => finder.find(q, asker, signal) };
}

/** Places that search as services do: every word somewhere, inside the days, the newest first, and twenty of them. */
export const placesOf = (files: readonly FileRecord[]): FileSource[] =>
  PLACES.map((place) => {
    const own = files
      .filter((f) => f.place === place)
      .map((f) => ({ f, name: tokensOf(f.name), text: tokensOf(f.text) }));
    const isMail = place === 'mail' || place === 'second-mail';
    return fakeSource(place, (q) => {
      const words = q.words.map((w) => tokensOf(w));
      const begins = (there: string[], w: string[]): boolean =>
        w.every((part) => there.some((t) => t.startsWith(part) || (part.length > 5 && t.endsWith(part))));
      const fitting = own
        .filter(
          ({ f }) => (q.from === undefined || f.at >= q.from) && (q.until === undefined || f.at <= q.until),
        )
        .filter(({ f }) => q.who === undefined || (f.who ?? '').toLowerCase().includes(q.who.toLowerCase()))
        .filter(({ name, text }) => words.every((w) => begins(name, w) || begins(text, w)))
        .sort((a, b) => b.f.at - a.f.at);
      const hits = fitting.slice(0, 20).map(({ f, name }): SourceHit => {
        const isName = words.every((w) => begins(name, w));
        return {
          ...{ ref: f.id, name: f.name, kind: f.kind, size: f.size },
          dates: isMail ? { received: f.at } : { changed: f.at },
          matched: words.length === 0 ? [] : [isName ? 'name' : 'content'],
          holdsAll: true,
          ...(f.who === undefined ? {} : { who: f.who }),
        };
      });
      return Promise.resolve({ hits, truncated: fitting.length > 20, coverage: 'content' });
    });
  });
