import type { Reader } from '../engine/rows.ts';
import type { KnownLine } from '../memory/known-lines.ts';
import { called } from './words.ts';

/** The house is a matter of his own life, as its file in `home/` is. */
const SPACE = 'personal';

/** What it learnt of his words, for "What it knows about you" (R-470, point 6): one line a name, each with its undo. */
export const knownNames = (r: Reader, of: { space: string; bot: string | null }): KnownLine[] =>
  of.space !== SPACE
    ? []
    : r
        .prepare(
          `SELECT n.alias, n.created_at, p.id, p.name FROM house_names n JOIN house_parts p ON p.id = n.part_id
           ORDER BY n.created_at DESC, n.alias`,
        )
        .all([])
        .map((row) => {
          const alias = String(row['alias']);
          return {
            ...{
              id: `house:${alias}`,
              text: called(alias, String(row['name'])),
              at: Number(row['created_at']),
            },
            undo: { route: `PATCH /house/parts/${String(row['id'])}`, body: { notCalled: alias } },
          };
        });
