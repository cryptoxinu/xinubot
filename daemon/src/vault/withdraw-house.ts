import { changed } from '../house/values.ts';
import { type Swap, findsOf, isSaid } from '../redact/withheld.ts';
import type { Row, Tx } from '../store/index.ts';
import { type Changing, EACH_SPACE, NO_TALK, type OfSpace, neutral, rewrite } from './withdraw-entry.ts';

/*
 * What the owner calls the things of the house, without a value that is noticed late (R-545). Every space can use the
 * house, so nothing there tells the name of an item.
 */

type What = 'rooms' | 'links' | 'parts' | 'groups';
const own = (table: string, columns: readonly string[]) => ({
  ...{ columns, from: `${table} x ${EACH_SPACE} ${NO_TALK}`, space: 'k.space', at: 'x.created_at' },
});
/** The names of a table, of which the apps read the house again. */
const named = (table: string, columns: readonly string[], what?: What): OfSpace => ({
  ...own(table, columns),
  change({ t }, x, swaps) {
    rewrite(t, table, x, columns, neutral(swaps));
    changed(t, what === undefined ? {} : { [what]: [String(x['id'])] });
  },
});
const says = (stored: unknown, swaps: readonly Swap[]): boolean =>
  typeof stored === 'string' && isSaid(stored, findsOf(swaps));
const drop = (t: Tx, x: Row): void =>
  void t.prepare('DELETE FROM house_names WHERE rowid = ?').run([Number(x['n'])]);

export const OF_HOUSE = {
  house: named('house', ['name', 'place_label']),
  house_homes: named('house_homes', ['name']),
  house_rooms: named('house_rooms', ['name'], 'rooms'),
  house_links: named('house_links', ['name'], 'links'),
  house_groups: named('house_groups', ['name', 'members'], 'groups'),
  house_parts: {
    ...own('house_parts', ['name', 'runs', 'choice_body']),
    change(p: Changing, x, swaps) {
      const [t, plain] = [p.t, neutral(swaps)];
      // As if the owner had named it, so that the device does not bring its old name back.
      if (rewrite(t, 'house_parts', x, ['name', 'runs'], plain).includes('name'))
        t.prepare("UPDATE house_parts SET name_by = 'owner' WHERE rowid = ?").run([Number(x['n'])]);
      if (says(x['choice_body'], swaps)) p.stays.push('choice');
      changed(t, { parts: [String(x['id'])] });
    },
  },
  house_names: { ...own('house_names', ['alias']), change: ({ t }, x) => drop(t, x) },
} as const satisfies Record<string, OfSpace>;
