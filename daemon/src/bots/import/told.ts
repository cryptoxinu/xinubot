import type { Json } from '@xinu/proto';
import type { Clock, Redactor } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { About } from './asking.ts';
import { sayAlso } from './brought.ts';
import { CLOSING, goesOn, isReading } from './registry.ts';
import { putPart, savedOf } from './parts.ts';
import { Ended, type ReportItem } from './types.ts';

export interface ToldParts {
  store: () => Store;
  redactor: () => Redactor;
  clock: Clock;
  importId: string;
  isDry: boolean;
  /** Aborted when the import ends early. */
  stop: AbortSignal;
}
type Place = Pick<ReportItem, 'source' | 'part'>;

/** What was not reached is reached by the next run, and conversations are counted anew by it. */
const isLasting = (i: ReportItem): boolean => i.reason !== 'not_reached' && i.kind !== 'conversation';

/**
 * What an import has said so far. It is written beside the import in the transaction that asks for a thing, so whatever
 * ends the import later, each thing that waits stands on the list with its file, its part and its notes. Each write adds
 * only what is new (`parts.ts`).
 */
export class Told {
  readonly #o: ToldParts;
  /** What is written by now, from this run and from those that a stop of the program has cut off. */
  readonly #saved = new Map<string, ReportItem>();
  /** The paths of files as they are written: one can hold a value itself. */
  readonly #sources = new Map<string, string>();
  /** What an earlier run has said of each place. */
  readonly #before: ReadonlyMap<string, readonly ReportItem[]>;
  /** Files of which more follows, also those that an earlier run was in the middle of and this one has not come to. */
  readonly #open: Set<string>;
  /** The same as it is written by now. */
  #openSaved: ReadonlySet<string>;
  /** Said, and not written yet. */
  #waiting: ReportItem[] = [];

  constructor(o: ToldParts) {
    this.#o = o;
    const { items, inside } = o.store().readTx((r) => savedOf(r, o.importId));
    for (const i of items) this.#put(i);
    this.#before = Map.groupBy(items, (i) => this.#placeOf(i));
    this.#open = new Set(inside);
    this.#openSaved = new Set(inside);
  }
  /** A file has several things, and more of them follow after the next one. */
  enter(source: string): void {
    this.#open.add(this.#sourceOf(source));
  }
  /** Nothing follows after the next thing of this file. */
  leave(source: string): void {
    this.#open.delete(this.#sourceOf(source));
  }
  #sourceOf(source: string): string {
    const known = this.#sources.get(source);
    if (known !== undefined) return known;
    const { value } = this.#o.redactor().redactJson(source, 'store', { thread: null });
    // A text stays a text.
    const text = value as string;
    this.#sources.set(source, text);
    return text;
  }
  #placeOf({ source, part }: Place): string {
    return JSON.stringify([this.#sourceOf(source), part ?? null]);
  }
  #keyOf(i: ReportItem): string {
    return JSON.stringify([this.#placeOf(i), i.proposalId ?? null]);
  }
  #put(i: ReportItem): void {
    this.#saved.set(this.#keyOf(i), i);
  }

  /** From here on a report without any items is one that was purged. */
  begin(): void {
    const { store, importId } = this.#o;
    store().tx((t) =>
      t
        .prepare(
          `UPDATE imports SET report = json_set(report, '$.items', json('[]'))
           WHERE id = ? AND state = 'reading' AND json_type(report, '$.items') IS NULL`,
        )
        .run([importId]),
    );
  }

  /**
   * Every write of an import goes through here. One that the owner has stopped or purged by now writes nothing more, also
   * when that came after the last look at it. `itemsOf`: what the report says of what was made.
   */
  tx<T>(make: (t: Tx) => T, itemsOf: (made: T) => readonly ReportItem[]): T {
    const { store, importId, stop } = this.#o;
    const { made, news } = store().tx((t) => {
      if ((stop.aborted && stop.reason !== CLOSING) || !goesOn(t, importId)) throw new Ended();
      const result = make(t);
      return { made: result, news: this.#write(t, [...this.#waiting, ...itemsOf(result)]) };
    });
    this.#took(news);
    return made;
  }

  /** What became of a thing that was not asked for. It is written with the next one that is. */
  add(items: readonly ReportItem[]): void {
    if (this.#o.isDry) return;
    this.#waiting.push(...items.filter((i) => isLasting(i) && !this.#saved.has(this.#keyOf(i))));
  }
  /** Before a stop of the program, or a report that is made of what is written alone. */
  flush(): void {
    const { store, importId, isDry } = this.#o;
    if (isDry) return;
    this.#took(store().tx((t) => (isReading(t, importId) ? this.#write(t, this.#waiting) : [])));
  }

  #write(t: Tx, items: readonly ReportItem[]): ReportItem[] {
    const { redactor, importId, clock } = this.#o;
    const some = new Map(
      items.filter((i) => isLasting(i) && !this.#saved.has(this.#keyOf(i))).map((i) => [this.#keyOf(i), i]),
    );
    const open = [...this.#open.difference(this.#openSaved)];
    const closed = [...this.#openSaved.difference(this.#open)];
    if (some.size + open.length + closed.length === 0) return [];
    const { value } = redactor().redactJson([...some.values()] as unknown as Json, 'store', {
      thread: null,
    });
    const news = value as unknown as ReportItem[];
    putPart(t, importId, { items: news, open, closed }, clock.now());
    // Taking back the import that asked for them first does not take away what this one says too.
    const named = news.flatMap((i) => i.proposalId ?? []);
    sayAlso(t, importId, named, clock.now());
    return news;
  }
  /** After the commit. */
  #took(news: readonly ReportItem[]): void {
    for (const i of news) this.#put(i);
    this.#openSaved = new Set(this.#open);
    this.#waiting = [];
  }

  /** What an earlier run of this import has said of the same thing. */
  before(at: Place, proposalId?: string): ReportItem | undefined {
    return this.#before.get(this.#placeOf(at))?.find((i) => i.proposalId === proposalId);
  }
  /** For things that this run does not come to: what an earlier one has said of them, else `none`. */
  ofRest(some: readonly About[], none: (at: About) => ReportItem): ReportItem[] {
    return some.flatMap((at) => this.#before.get(this.#placeOf(at)) ?? [none(at)]);
  }
  /** For whole files: the rest of one that an earlier run was in the middle of, and no word of one that it had finished. */
  ofRestOfFiles(files: readonly About[], none: (at: About) => ReportItem): ReportItem[] {
    const known = new Set([...this.#saved.values()].map((i) => i.source));
    return files.flatMap((at) => {
      const source = this.#sourceOf(at.source);
      if (!known.has(source)) return [none(at)];
      return this.#open.has(source) ? [none({ ...at, part: 'the rest of it' })] : [];
    });
  }
  /**
   * With what is written and is not among them: a thing that was asked for before its file went away or broke, and
   * when the import ends early all that an earlier run has said.
   */
  whole(items: readonly ReportItem[], isCut: boolean): ReportItem[] {
    const keys = new Set(items.map((i) => this.#keyOf(i)));
    const places = new Set(items.map((i) => this.#placeOf(i)));
    const isMissing = (i: ReportItem): boolean =>
      i.proposalId === undefined ? isCut && !places.has(this.#placeOf(i)) : !keys.has(this.#keyOf(i));
    return [...items, ...[...this.#saved.values()].filter(isMissing)];
  }

  /** What is written as it is now. A value that the owner took back meanwhile stands in it no more. */
  written(): ReportItem[] {
    return this.#o.store().readTx((r) => savedOf(r, this.#o.importId)).items;
  }
}
