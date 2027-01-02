import { openDatabase } from '../../store/driver-node-sqlite.ts';
import type { SqlDriver } from '../../store/driver.ts';
import { PREDICATES, spoken } from '../predicates.ts';

/** Words that say nothing about what is asked, in English and Spanish. */
const STOP = new Set(
  `a about am an and any are as at be been but by can could did do does for from get go had has have he her him his how
  i if in into is it its me my no not of on once one or our out she should so some than that the their them then there
  these they this to up us was we were what when where which who whom whose why will with would you your
  el la los las un una de del que qué en y a al se me mi es son por para con cómo cuándo cuánto dónde quién cuál lo le
  hay ha han ya`.split(/\s+/),
);
export const isStop = (word: string): boolean => STOP.has(word);
export const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The stems of words, by SQLite's own tokenizer, so that they are those of the index. A database in memory holds none. */
export class Stems {
  #db: SqlDriver | null = null;
  #spoken: { slug: string; phrases: string[][] }[] | null = null;

  #load(texts: readonly string[]): SqlDriver {
    this.#db ??= open();
    const db = this.#db;
    db.transaction(() => {
      db.exec('DELETE FROM t');
      const add = db.prepare('INSERT INTO t (rowid, x) VALUES (?, ?)');
      for (const [n, text] of texts.entries()) add.run([n + 1, text]);
    });
    return db;
  }

  of(texts: readonly string[]): string[][] {
    const db = this.#load(texts);
    const out: string[][] = texts.map(() => []);
    for (const r of db.prepare('SELECT term, doc FROM v ORDER BY doc, "offset"').all())
      out[Number(r['doc']) - 1]?.push(String(r['term']));
    return out;
  }

  /** The predicates that a text names, by their own words or by a synonym with all of its words. */
  predicates(text: string, more: readonly string[] = []): string[] {
    this.#spoken ??= this.#phrases(PREDICATES.map((p) => [p.slug, [spoken(p.slug), ...p.words]]));
    const known = more.length === 0 ? [] : this.#phrases(more.map((slug) => [slug, [spoken(slug)]]));
    // A predicate only needs membership. Ask the same index for one row per stem, without positions.
    const terms = this.#load([text]).prepare('SELECT term FROM terms').all();
    const have = new Set(terms.map((row) => String(row['term'])));
    return [...this.#spoken, ...known]
      .filter((p) =>
        p.phrases.some(
          (words) => words.some((w) => !STOP.has(w)) && words.every((w) => have.has(w) || STOP.has(w)),
        ),
      )
      .map((p) => p.slug);
  }
  #phrases(of: readonly (readonly [string, readonly string[]])[]): { slug: string; phrases: string[][] }[] {
    const stems = this.of(of.flatMap(([, texts]) => texts));
    return of.map(([slug, texts]) => ({ slug, phrases: stems.splice(0, texts.length) }));
  }

  /** Whether one of these single words, given by their stems, stands in a text. */
  has(text: string, stems: ReadonlySet<string>): boolean {
    return (this.of([text])[0] ?? []).some((s) => stems.has(s));
  }

  close(): void {
    this.#db?.close();
    this.#db = null;
  }
}

function open(): SqlDriver {
  const db = openDatabase(':memory:', { waitMs: 0 });
  db.exec(`CREATE VIRTUAL TABLE t USING fts5 (x, tokenize = 'porter unicode61 remove_diacritics 2');
    CREATE VIRTUAL TABLE terms USING fts5vocab (t, row);
    CREATE VIRTUAL TABLE v USING fts5vocab (t, instance)`);
  return db;
}
