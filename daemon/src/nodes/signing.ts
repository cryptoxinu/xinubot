import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { HOME } from '../house/far/where.ts';
import { NODE_KEYS, houseIn, isLending, mayLendIn, nodeIn } from '../policy/node-items.ts';
import { insideQuotes } from '../policy/outside-name.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../policy/registries.ts';
import type { Clock } from '../ports.ts';
import { type Tx, openOf } from '../store/index.ts';
import type { Registry } from './registry.ts';

/** `reason`: what the page of that Mac says it by. */
const refused = (why: string, reason?: string): XinuError =>
  new XinuError('invalid_argument', why, reason === undefined ? undefined : { reason });
const alike = (a: string, b: string): boolean =>
  a.normalize('NFKC').toLowerCase() === b.normalize('NFKC').toLowerCase();

/** The networks that the owner calls home for the server itself. */
function ownMarks(r: Reader): string[] {
  const row = r.prepare('SELECT marks FROM house WHERE id = 1').get([]);
  return row === undefined ? [] : (JSON.parse(String(row['marks'])) as string[]);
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
    const lending = isLending(of.namespace);
    if (lending && !registry.desks.isOpen)
      throw new XinuError('unsupported', 'Lending an app, screen or folder is not available yet.');
    if (nameOf(r, of.device) === null) throw refused('there is no such Mac');
    if (lending) {
      if (!mayLendIn(value)) throw refused('this is not what that Mac can be lent for');
      return;
    }
    const house = of.namespace === 'house' ? houseIn(value) : null;
    if (house === null) throw refused('this does not say which house, or is not built yet');
    if (ownMarks(r).includes(house.mark))
      throw refused('that Mac is in the same house as the server', 'same_house');
    const others = registry
      .list(r)
      .filter(({ id }) => id !== of.device)
      .flatMap(({ id }) => {
        const beside = all.find((x) => {
          const at = nodeIn(x.key);
          return at?.device === id && at.namespace === 'house';
        });
        return (beside === undefined ? registry.houseOf(r, id) : houseIn(beside.value)) ?? [];
      });
    if (others.some((h) => h.mark === house.mark))
      throw refused('another Mac of yours is there for that house already', 'has_mac');
    if ([HOME, ...others.map((h) => h.name)].some((name) => alike(name, house.name)))
      throw refused('another house has this name already', 'name_taken');
    const before = keptHome(r, of.device);
    const isSamePlace = registry.houseOf(r, of.device)?.mark === house.mark;
    if (before !== null && !isSamePlace && !alike(before, house.name))
      throw new XinuError('conflict', 'the things of the house before are still here. Remove them first', {
        ...{ reason: 'other_house', name: before },
      });
  }

  /** What is signed is the house that the Mac stands in at this moment, and none that somebody has written down. */
  async function beforeStage({ key, value }: ChangedItem): Promise<void> {
    const [of, house] = [nodeIn(key), houseIn(value)];
    if (of?.namespace !== 'house' || house === null) return;
    const seen = await registry.hostOf(of.device).mark();
    if (seen === null) throw new XinuError('node_offline', 'that Mac is not connected now');
    if (seen === 'unknown' || seen.mark !== house.mark)
      throw new XinuError('conflict', 'that Mac is in another network by now. Look at it again', {
        reason: 'moved',
      });
  }

  const called = (r: Reader, key: string): string | undefined => {
    const name = nameOf(r, nodeIn(key)?.device ?? '');
    return name === null ? undefined : `your Mac "${insideQuotes(name)}"`;
  };

  onPolicyChange('thing_setting', { check, beforeStage, beforeConfirm: beforeStage, called }, NODE_KEYS);
  onPolicyConfirm('thing_setting', NODE_KEYS, (t, item) => {
    const { key, value } = item as unknown as ChangedItem;
    const [of, house] = [nodeIn(key), houseIn(value)];
    if (of === null) return;
    if (of.namespace !== 'house') {
      openOf(t).afterCommit.push(() => registry.changed(of.device));
      return;
    }
    if (house !== null) {
      const seen = registry.hostOf(of.device).seen;
      if (seen === null || seen === 'unknown' || seen.mark !== house.mark)
        throw new XinuError('conflict', 'That Mac is in another network now.', { reason: 'moved' });
    } else {
      t.prepare("UPDATE house_waiting SET state='ended' WHERE home=? AND state='waiting'").run([of.device]);
    }
    if (house !== null) keepHome(t, { id: of.device, name: house.name, at: clock.now() });
    openOf(t).afterCommit.push(() => registry.changed(of.device));
  });
}

/** What the house of that Mac is called while things in it are still the owner's. They never move into another house. */
function keptHome(r: Reader, id: string): string | null {
  const row = r
    .prepare(
      'SELECT name FROM house_homes WHERE id = ? AND EXISTS (SELECT 1 FROM house_links WHERE home = ?)',
    )
    .get([id, id]);
  return row === undefined ? null : String(row['name']);
}

/** The name stays when the permission goes: the things of that house are still the owner's, and out of reach. */
const keepHome = (t: Tx, h: { id: string; name: string; at: number }): void =>
  void t
    .prepare(
      `INSERT INTO house_homes (id, name, created_at) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name`,
    )
    .run([h.id, h.name, h.at]);
