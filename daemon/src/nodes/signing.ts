import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { NODE_KEYS, houseIn, nodeIn } from '../policy/node-items.ts';
import { insideQuotes } from '../policy/outside-name.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../policy/registries.ts';
import type { Clock } from '../ports.ts';
import { type Tx, openOf } from '../store/index.ts';
import type { Registry } from './registry.ts';

const refused = (why: string): XinuError => new XinuError('invalid_argument', why);
const alike = (a: string, b: string): boolean =>
  a.normalize('NFKC').toLowerCase() === b.normalize('NFKC').toLowerCase();

/** The networks that the owner calls home for the server itself, and the name of that house. */
function ownHouse(r: Reader): { name: string; marks: string[] } {
  const row = r.prepare('SELECT name, marks FROM house WHERE id = 1').get([]);
  if (row === undefined) return { name: '', marks: [] };
  return { name: String(row['name']), marks: JSON.parse(String(row['marks'])) as string[] };
}
const nameOf = (r: Reader, device: string): string | null => {
  const row = r
    .prepare("SELECT name FROM devices WHERE id = ? AND kind = 'node' AND state = 'enrolled'")
    .get([device]);
  return row === undefined ? null : String(row['name']);
};

/**
 * What the owner chooses for a further Mac (R-683, point 3). In `wire`. Each house has one Mac and one name, so that an
 * order that names a house can mean one alone.
 */
export function registerNodeSigning(o: { registry: Registry; clock: Clock }): void {
  const { registry, clock } = o;

  function check(r: Reader, { key, value }: ChangedItem, all: readonly ChangedItem[]): void {
    const of = nodeIn(key);
    if (of === null) throw refused('there is no such setting');
    if (value === null) return;
    if (!registry.isOpen) throw new XinuError('unsupported', 'a further Mac cannot help yet');
    if (nameOf(r, of.device) === null) throw refused('there is no such Mac');
    const house = of.namespace === 'house' ? houseIn(value) : null;
    if (house === null) throw refused('this does not say which house, or is not built yet');
    const own = ownHouse(r);
    if (own.marks.includes(house.mark)) throw refused('that Mac is in the same house as the server');
    const others = registry
      .list(r)
      .filter(({ id }) => id !== of.device)
      .flatMap(({ id }) => {
        const beside = all.find((x) => nodeIn(x.key)?.device === id);
        return (beside === undefined ? registry.houseOf(r, id) : houseIn(beside.value)) ?? [];
      });
    if (others.some((h) => h.mark === house.mark))
      throw refused('another Mac of yours is there for that house already');
    if ([own.name, ...others.map((h) => h.name)].some((name) => alike(name, house.name)))
      throw refused('another house has this name already');
  }

  /** What is signed is the house that the Mac stands in at this moment, and none that somebody has written down. */
  async function beforeStage({ key, value }: ChangedItem): Promise<void> {
    const [of, house] = [nodeIn(key), houseIn(value)];
    if (of === null || house === null) return;
    const seen = await registry.hostOf(of.device).mark();
    if (seen === null) throw new XinuError('node_offline', 'that Mac is not connected now');
    if (seen === 'unknown' || seen.mark !== house.mark)
      throw new XinuError('conflict', 'that Mac is in another network by now. Look at it again');
  }

  const called = (r: Reader, key: string): string | undefined => {
    const name = nameOf(r, nodeIn(key)?.device ?? '');
    return name === null ? undefined : `your Mac "${insideQuotes(name)}"`;
  };

  onPolicyChange('thing_setting', { check, beforeStage, called }, NODE_KEYS);
  onPolicyConfirm('thing_setting', NODE_KEYS, (t, item) => {
    const { key, value } = item as unknown as ChangedItem;
    const [of, house] = [nodeIn(key), houseIn(value)];
    if (of === null) return;
    if (house !== null) keepHome(t, { id: of.device, name: house.name, at: clock.now() });
    openOf(t).afterCommit.push(() => registry.changed(of.device));
  });
}

/** The name stays when the permission goes: the things of that house are still the owner's, and out of reach. */
const keepHome = (t: Tx, h: { id: string; name: string; at: number }): void =>
  void t
    .prepare(
      `INSERT INTO house_homes (id, name, created_at) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name`,
    )
    .run([h.id, h.name, h.at]);
