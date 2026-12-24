import { inflateSync, unzipSync } from 'node:zlib';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * The ways in which a value can lie somewhere: as it is, without its signs, escaped, and in the usual codings. Base64
 * looks different by where in a longer text the value began, so its middle stands here for all three places.
 */
export function spellings(value: string): string[] {
  const bare = value.replaceAll(/[\s-]/g, '');
  const all = [value, value.toLowerCase(), bare, bare.toLowerCase()];
  const out = all.flatMap((v) => {
    const bytes = Buffer.from(v);
    const coded = [0, 1, 2].flatMap((shift) => {
      const text = Buffer.concat([Buffer.alloc(shift), bytes]).toString('base64');
      // Only the groups that nothing but the value makes.
      const middle = text.slice(shift === 0 ? 0 : 4, Math.floor((shift + bytes.length) / 3) * 4);
      return [middle, middle.replaceAll('+', '-').replaceAll('/', '_')];
    });
    return [
      ...[
        v,
        JSON.stringify(v).slice(1, -1),
        encodeURIComponent(v),
        encodeURIComponent(v).replaceAll('%20', '+'),
      ],
      ...[bytes.toString('hex'), bytes.toString('hex').toUpperCase(), ...coded],
      Buffer.from(v, 'utf16le').toString('latin1'),
    ];
  });
  return [...new Set(out)].filter((s) => s.length >= 6);
}

/** Every file below a folder by its path, as it is and, where it is packed as git and zip do it, unpacked. */
export function filesIn(root: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const f of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue;
    const path = join(f.parentPath, f.name);
    const bytes = readFileSync(path);
    const name = relative(root, path);
    out.set(name, bytes);
    for (const unpack of [inflateSync, unzipSync]) {
      try {
        out.set(`${name}, unpacked`, unpack(bytes));
      } catch {
        // Not packed.
      }
    }
  }
  return out;
}

/** Where a value lies, as `place: spelling`. */
export function finds(value: string, places: ReadonlyMap<string, Buffer | string>): string[] {
  const looked = [...places].map(([name, p]) => [name, typeof p === 'string' ? Buffer.from(p) : p] as const);
  return spellings(value).flatMap((s) => {
    const needle = Buffer.from(s, 'latin1');
    return looked.filter(([, p]) => p.includes(needle)).map(([name]) => `${name}: ${s}`);
  });
}

export interface Tables {
  /** Every table that the schema names, row by row, the ones of the search index included. */
  tables: Map<string, string>;
  /** The search indexes that find these words. An index holds a value cut into its words. */
  indexed: (value: string) => string[];
}
/** Reads the database of a daemon that runs, in a copy: the store has its file for itself. */
export function withTables<T>(root: string, fn: (x: Tables) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'xinu-tables-'));
  let db: DatabaseSync | undefined;
  try {
    for (const end of ['', '-wal'])
      if (existsSync(join(root, `xinu.db${end}`)))
        copyFileSync(join(root, `xinu.db${end}`), join(dir, `copy.db${end}`));
    db = new DatabaseSync(join(dir, 'copy.db'));
    const rows = (sql: string, ...params: string[]): Record<string, unknown>[] =>
      db?.prepare(sql).all(...params) ?? [];
    const all = rows("SELECT name, sql FROM sqlite_schema WHERE type = 'table'").map((x) => ({
      name: String(x['name']),
      isIndex: /USING fts5\b/i.test(String(x['sql'])),
    }));
    const text = (_: string, v: unknown): unknown =>
      v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v;
    return fn({
      tables: new Map(
        all.map(({ name }) => [`table ${name}`, JSON.stringify(rows(`SELECT * FROM "${name}"`), text)]),
      ),
      indexed: (value) =>
        all
          .filter((x) => x.isIndex)
          .map((x) => x.name)
          .filter(
            (n) => rows(`SELECT rowid FROM "${n}" WHERE "${n}" MATCH ?`, JSON.stringify(value)).length > 0,
          ),
    });
  } finally {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
