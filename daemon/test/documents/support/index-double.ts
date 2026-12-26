import assert from 'node:assert/strict';
import type { Labels } from '@xinu/proto';
import type { EntryIndex } from '../../../src/documents/index.ts';

type Source = Parameters<EntryIndex['begin']>[0];
type Entry = Parameters<EntryIndex['add']>[1][number];
interface Version {
  source: Source;
  entries: Entry[];
  coverage?: 'full' | 'partial';
}

/** The search of the memory as this lane sees it: what is not committed is found by nobody, and a purge ends it. */
export class IndexDouble implements EntryIndex {
  readonly whole = new Map<string, Version>();
  readonly #open = new Map<string, Version>();
  /** The sizes of the batches, and what was dropped. */
  readonly batches: number[] = [];
  readonly dropped: string[] = [];
  /** Runs before a batch goes in. */
  between: (source: Source) => void = () => undefined;
  #n = 0;

  begin(source: Source): string {
    const version = `v${++this.#n}`;
    this.#open.set(version, { source, entries: [] });
    return version;
  }
  add(version: string, entries: readonly Entry[]): void {
    const open = this.#open.get(version);
    if (open === undefined) return;
    this.between(open.source);
    this.batches.push(entries.length);
    // The real one leaves such an entry out.
    for (const e of entries) assert.ok(e.title.length + e.text.length <= 2_000, `${e.locator} is too long`);
    open.entries.push(...entries);
  }
  commit(version: string, { coverage }: { coverage: 'full' | 'partial' }): void {
    const open = this.#open.get(version);
    this.#open.delete(version);
    if (open !== undefined) this.whole.set(open.source.id, { ...open, coverage });
  }
  drop(_: unknown, sourceId: string): void {
    this.dropped.push(sourceId);
    this.whole.delete(sourceId);
    for (const [version, { source }] of this.#open) if (source.id === sourceId) this.#open.delete(version);
  }

  has(sourceId: string): boolean {
    return this.whole.has(sourceId);
  }

  /** What a thread finds, as the real one filters it: by the space, and by the thread of a private source. */
  find(word: string, at: { space: string; thread: string }): { id: string; labels: Labels; text: string }[] {
    return [...this.whole.values()]
      .filter(({ source: s }) => s.space === at.space && (s.thread ?? at.thread) === at.thread)
      .flatMap(({ source, entries }) =>
        entries
          .filter((e) => `${e.title}\n${e.text}`.includes(word))
          .map((e) => ({ id: source.id, labels: source.labels, text: e.text })),
      );
  }
}
