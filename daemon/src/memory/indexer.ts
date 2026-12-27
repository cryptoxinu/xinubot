import { randomUUID } from 'node:crypto';
import type { Labels } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { IdPrefix } from '../ids.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { isOldChat } from './old-chats.ts';
import { HIDDEN } from './tombstones.ts';

/** Of one source, and of one entry. What lies over them is left out, and the source counts as read in part. */
export const CAPS = { entries: 500, characters: 200_000, entry: 2_000, at_once: 100 } as const;
const MOST_ENTRIES = 200_000;

export interface DocEntry {
  /** Where in the source it stands, as `sheet1!A4`. With the id of the source it is the ref of the item. */
  locator: string;
  title: string;
  text: string;
}
export interface DocSource {
  /** One reference to a file. */
  id: string;
  space: string;
  labels: Labels;
  /** Of a source that belongs to a private thread: only there it is found. */
  thread?: string;
  at: number;
}
/** Text that another part holds and wants found (R-173). A new version is read when it is whole, and not before. */
export interface Indexer {
  begin(source: DocSource): string;
  add(version: string, entries: readonly DocEntry[]): void;
  commit(version: string, o: { coverage: 'full' | 'partial' }): void;
  drop(t: Tx, sourceId: string): void;
  /**
   * Many short sources, each whole and at once, in the transaction that keeps their text. What is there of them goes.
   * They stay until the next ones need the room: whoever gave them looks through the rest itself.
   */
  put(t: Tx, all: readonly { source: DocSource; entries: readonly DocEntry[] }[]): void;
  /** Whether a source needs no new version of the same text: its entries are still here, or it may have none. */
  has(sourceId: string): boolean;
}

export interface IndexerParts {
  clock: Clock;
  store: () => Store;
  redactor: () => Redactor;
  newId: (p: IdPrefix) => string;
  /** Of all sources together. A test takes fewer. */
  most?: number;
}
interface Open {
  source: DocSource;
  entries: number;
  characters: number;
  cut: boolean;
}

/** Its rows are chunks of the kind `document`, and of the kind `pending` until the version is whole. */
export class DocumentIndex implements Indexer {
  readonly #p: IndexerParts;
  readonly #open = new Map<string, Open>();

  constructor(p: IndexerParts) {
    this.#p = p;
  }

  begin(source: DocSource): string {
    if (source.id === '' || source.id.includes('#'))
      throw new XinuError('invalid_argument', 'a source needs an id without #', { field: 'id' });
    this.#p.store().tx((t) => this.#abandon(t, source.id));
    const version = `ver_${randomUUID()}`;
    this.#open.set(version, { source, entries: 0, characters: 0, cut: false });
    return version;
  }

  add(version: string, entries: readonly DocEntry[]): void {
    if (entries.length > CAPS.at_once)
      throw new XinuError('invalid_argument', `at most ${CAPS.at_once} entries at once`);
    const open = this.#open.get(version);
    // It was purged or begun again meanwhile.
    if (open === undefined) return;
    const { source } = open;
    this.#p.store().tx((t) => {
      const put = this.#putter(t, 'pending');
      for (const e of entries) {
        const length = e.title.length + e.text.length;
        if (
          open.entries >= CAPS.entries ||
          length > CAPS.entry ||
          open.characters + length > CAPS.characters
        ) {
          open.cut = true;
          continue;
        }
        open.entries++;
        open.characters += length;
        put(source, e, version);
      }
    });
  }
  #putter(t: Tx, kind: 'pending' | 'document'): (source: DocSource, e: DocEntry, version: string) => void {
    const { newId, redactor } = this.#p;
    const clean = (text: string): string => redactor().redact(text, 'store', { thread: null }).text;
    const put = t.prepare(
      `INSERT INTO chunks (id, kind, scope, space, path, heading, text, origin, labels, file_sha, created_at)
       VALUES (?, '${kind}', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    return (source, e, version) =>
      put.run([
        ...[newId('chk'), scopeOf(source), source.space, `${source.id}#${e.locator}`],
        ...[clean(e.title), clean(e.text), source.labels.untrusted ? 'untrusted' : 'imported'],
        ...[JSON.stringify(source.labels), version, source.at],
      ]);
  }

  put(t: Tx, all: readonly { source: DocSource; entries: readonly DocEntry[] }[]): void {
    if (all.length === 0) return;
    const put = this.#putter(t, 'document');
    const version = `ver_${randomUUID()}`;
    for (const { source, entries } of all) {
      this.drop(t, source.id);
      for (const e of entries.slice(0, CAPS.entries))
        if (e.title.length + e.text.length <= CAPS.entry) put(source, e, version);
    }
    this.#makeRoom(t, '', version);
  }

  commit(version: string, o: { coverage: 'full' | 'partial' }): void {
    const open = this.#open.get(version);
    if (open === undefined) return;
    this.#open.delete(version);
    this.#p.store().tx((t) => {
      const { id } = open.source;
      const purged = t.prepare(`SELECT 1 AS n WHERE ? IN (${HIDDEN})`).get([id]) !== undefined;
      this.#delete(t, id, purged ? undefined : version);
      if (purged) return;
      t.prepare(
        "UPDATE chunks SET kind = 'document', partial = ? WHERE file_sha = ? AND kind = 'pending'",
      ).run([o.coverage === 'partial' || open.cut ? 1 : 0, version]);
      this.#makeRoom(t, id);
    });
  }

  /** For the purge of a source, by the part that gave it. */
  drop(t: Tx, sourceId: string): void {
    this.#abandon(t, sourceId);
    this.#delete(t, sourceId);
  }

  /** Rows go by themselves when there are too many (`#makeRoom`). What was purged is not to be read again. */
  has(sourceId: string): boolean {
    return this.#p.store().readTx(
      (r) =>
        r
          .prepare(
            `SELECT 1 AS n WHERE ?1 IN (${HIDDEN}) OR EXISTS (SELECT 1 FROM chunks
               WHERE path >= ?1 || '#' AND path < ?1 || '$' AND kind = 'document')`,
          )
          .get([sourceId]) !== undefined,
    );
  }

  /** Versions that a stop left half done. */
  tidy(t: Tx): void {
    t.prepare(
      "DELETE FROM chunks WHERE kind = 'pending' AND file_sha NOT IN (SELECT value FROM json_each(?))",
    ).run([JSON.stringify([...this.#open.keys()])]);
  }

  #abandon(t: Tx, sourceId: string): void {
    for (const [version, open] of this.#open) {
      if (open.source.id !== sourceId) continue;
      this.#open.delete(version);
      t.prepare("DELETE FROM chunks WHERE file_sha = ? AND kind = 'pending'").run([version]);
    }
  }
  /** The rows of a source, but for those of one version. `$` is the sign after `#`. */
  #delete(t: Tx, sourceId: string, but = ''): void {
    t.prepare(
      `DELETE FROM chunks WHERE path >= ? || '#' AND path < ? || '$' AND kind IN ('document', 'pending')
         AND file_sha <> ?`,
    ).run([sourceId, sourceId, but]);
  }
  /**
   * The sources used longest ago go first, and are read again when somebody uses them. Old chats go before all others.
   * What was just put, a source or a version, stays.
   */
  #makeRoom(t: Tx, but: string, version = ''): void {
    const count = (): number =>
      Number(t.prepare("SELECT count(*) AS n FROM chunks WHERE kind = 'document'").get()?.['n']);
    const most = this.#p.most ?? MOST_ENTRIES;
    // The integer primary key bounds the number of rows. Two end lookups avoid recounting every previous batch.
    const span = t.prepare('SELECT (SELECT max(n) FROM chunks) - (SELECT min(n) FROM chunks) + 1 AS n').get();
    if (Number(span?.['n'] ?? 0) <= most) return;
    const over = count() - most;
    if (over <= 0) return;
    this.#dropOldChats(t, over + Math.floor(most / 50), version);
    for (let left = count(); left > most; left = count()) {
      const oldest = t
        .prepare(
          `SELECT substr(path, 1, instr(path, '#') - 1) AS source FROM chunks WHERE kind = 'document'
             AND substr(path, 1, instr(path, '#') - 1) <> ? AND file_sha <> ? ORDER BY created_at, n LIMIT 1`,
        )
        .get([but, version])?.['source'];
      if (typeof oldest !== 'string') return;
      this.#delete(t, oldest);
    }
  }
  /** At least so many entries of the oldest days, in one go: an import can bring a hundred thousand. */
  #dropOldChats(t: Tx, entries: number, version: string): void {
    t.prepare(
      `WITH days AS (SELECT substr(path, 1, instr(path, '#') - 1) AS source, count(*) AS size, min(created_at) AS at
           FROM chunks WHERE kind = 'document' AND ${isOldChat('path')} AND file_sha <> ?1 GROUP BY source),
         gone AS (SELECT source, sum(size) OVER (ORDER BY at, source ROWS UNBOUNDED PRECEDING) - size AS ahead FROM days)
       DELETE FROM chunks WHERE kind = 'document' AND ${isOldChat('path')} AND file_sha <> ?1
         AND substr(path, 1, instr(path, '#') - 1) IN (SELECT source FROM gone WHERE ahead < ?2)`,
    ).run([version, entries]);
  }
}

const scopeOf = (s: DocSource): string =>
  s.thread === undefined ? `space:${s.space}` : `thread:${s.thread}`;
