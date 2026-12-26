import type { HomeView } from '../../bots/home-repo.ts';
import { readJournal } from '../notes.ts';
import { masked } from '../secrets.ts';
import type { Reader } from '../types.ts';
import { lineRef, refOfWords } from './files.ts';
import type { Digest } from './rows.ts';

/** A piece of a note or a journal as the index has it, where its file is there. */
export interface Passage {
  id: string;
  path: string;
  text: string;
  /** What it is in its file. Null: it is only a part of a line, or the file says it in another way. */
  ref: string | null;
}
/** Those of these rows that are such a piece. */
export function passagesOf(
  r: Reader,
  view: HomeView | null,
  refs: readonly string[],
  digest: Digest,
): Passage[] {
  if (view === null || refs.length === 0) return [];
  return r
    .prepare(
      `SELECT id, kind, path, heading, text FROM chunks
       WHERE kind IN ('note', 'journal') AND id IN (SELECT value FROM json_each(?))`,
    )
    .all([JSON.stringify(refs)])
    .flatMap((row): Passage[] => {
      const [id, path, heading, text] = [row['id'], row['path'], row['heading'], row['text']].map(String) as [
        string,
        string,
        string,
        string,
      ];
      const file = view.read(path);
      if (file === null) return [];
      if (row['kind'] === 'note') return [{ id, path, text, ref: refOfWords(digest, path, file, text) }];
      // The line of a journal has its time and where it came from around what it says.
      const line = file
        .split('\n')
        .find((x) => readJournal(x).some((l) => heading.endsWith(` ${l.time}`) && masked(l.text) === text));
      return [{ id, path, text, ref: line === undefined ? null : lineRef(digest, path, line) }];
    });
}
