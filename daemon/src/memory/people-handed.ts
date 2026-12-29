import type { Tx } from '../store/index.ts';
import { canBeOne } from './people-cards.ts';
import { calledBy } from './people-names.ts';
import { headOf, wholeOf } from './people-parts.ts';
import { SELECT, groupOf, keep, keepLeft } from './people-store.ts';

interface Step {
  isSplit: boolean;
  target: string;
  /** Whoever came of the split, or was joined to the target. */
  other: string;
}

/**
 * Once at each start. An address that the owner gave to somebody else was parted from whoever had it and joined to the other
 * one in one go, and until CHANGES 1789 the name went along with it, so that it still leads to the wrong person. The notes
 * say of whom that is true: somebody whom that split has made, and whom nothing but the join right after it has joined.
 */
export function letGoOfNames(t: Tx): number {
  const steps = t
    .prepare(
      `SELECT op, target, ifnull(after ->> '$.other', before ->> '$.from.id') AS other FROM memory_audit
       WHERE op IN ('people_join', 'people_split') AND origin = 'owner' ORDER BY rowid`,
    )
    .all()
    .map((x): Step => ({
      isSplit: x['op'] === 'people_split',
      ...{ target: String(x['target']), other: String(x['other']) },
    }));
  const times = Map.groupBy(steps, (s) => s.other);
  const handed = steps.flatMap((s, i) => {
    const next = steps[i + 1];
    const isOnce = times.get(s.other)?.length === 2;
    return s.isSplit &&
      next?.isSplit === false &&
      next.other === s.other &&
      next.target !== s.target &&
      isOnce
      ? [s.other]
      : [];
  });
  return handed.filter((id) => isUnnamed(t, id)).length;
}

/** What is left of them is the address, for as long as they are one with whoever got it. */
function isUnnamed(t: Tx, id: string): boolean {
  const row = t
    .prepare(`${SELECT} AND merged_into IS NULL AND id = (SELECT merged_into FROM entities WHERE id = ?)`)
    .get([id]);
  if (row === undefined) return false;
  const g = groupOf(t, row);
  const one = g.all.find((x) => x.id === id);
  if (one === undefined || one === headOf(g) || calledBy(one, one.entries).isAddress) return false;
  if (canBeOne(one.name, wholeOf(g).name)) return false;
  const [first] = one.entries;
  if (first === undefined) keepLeft(t, g, [id]);
  else
    keep(t, {
      ...g,
      all: g.all.map((x) => (x === one ? { ...x, name: first.value, cardNames: {} } : x)),
    });
  return true;
}
