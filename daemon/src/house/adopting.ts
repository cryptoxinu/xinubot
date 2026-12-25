import type { HouseLimits, HouseLink, HouseReach, HouseRoom } from '@xinu/proto';
import type { Paired, PairedDevice, PairedPart } from '@xinu/proto/house';
import type { NewId } from '../ids.ts';
import type { Tx } from '../store/index.ts';
import { shownText } from './model.ts';
import { asWords } from './grammar.ts';
import { type PartRow, readGroups, readParts, readRooms } from './rows.ts';

export interface Adopted {
  link: { id: HouseLink['id']; kind: HouseLink['kind']; name: string };
  added: PartRow[];
  /** The parts that are gone, behind a bridge or of one device. */
  gone: string[];
}

/** Makes the rows what the program says is ours. What the owner has set himself stays: a name, a room, an order. */
export function adopt(t: Tx, { link, devices }: Paired, o: { now: number; newId: NewId }): Adopted {
  const { now } = o;
  t.prepare(
    `INSERT INTO house_links (id, driver, kind, name, reach, reach_since, added_at, created_at)
     VALUES (?1, ?2, ?3, ?4, 'ok', ?5, ?5, ?5) ON CONFLICT (id) DO UPDATE SET name = excluded.name`,
  ).run([link.id, link.driver, link.kind, shownText(link.name), now]);
  const before = new Set(readParts(t).map((p) => p.id));
  for (const d of devices) putDevice(t, d, link, o);
  const parts = readParts(t);
  const own = new Set<string>(devices.map((d) => d.id));
  // A device of no parts is one that has not said yet what it is: it takes away nothing of what was known of it.
  const silent = new Set<string>(devices.filter((d) => d.parts.length === 0).map((d) => d.id));
  const named = new Set<string>(devices.flatMap((d) => d.parts.map((p) => p.id)));
  // A bridge says all that it has. The fabric is told of one device at a time, so it takes none of the others away.
  const gone = parts.filter((p) =>
    own.has(p.device)
      ? !named.has(p.id) && !silent.has(p.device)
      : link.kind === 'bridge' && p.link === link.id,
  );
  forgetParts(
    t,
    gone.map((p) => p.id),
  );
  if (link.kind === 'bridge')
    for (const row of t.prepare('SELECT id FROM house_devices WHERE link_id = ?').all([link.id]))
      if (!own.has(String(row['id'])))
        t.prepare('DELETE FROM house_devices WHERE id = ?').run([row['id'] as string]);
  t.prepare('UPDATE house SET first_added_at = COALESCE(first_added_at, ?) WHERE id = 1').run([now]);
  const added = parts.filter((p) => !before.has(p.id));
  return { link, added, gone: gone.map((p) => p.id) };
}

function putDevice(t: Tx, d: PairedDevice, link: Paired['link'], o: { now: number; newId: NewId }): void {
  const there = t.prepare('SELECT 1 AS n FROM house_devices WHERE id = ?').get([d.id]) !== undefined;
  const text = (s: string | undefined): string | null => (s === undefined ? null : shownText(s));
  if (there)
    t.prepare('UPDATE house_devices SET maker = ?, model = ?, kind = ? WHERE id = ?').run([
      ...[text(d.maker), text(d.model), d.kind, d.id],
    ]);
  else
    t.prepare(
      `INSERT INTO house_devices
         (id, link_id, driver, maker, model, room_id, kind, reach, reach_since, added_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'ok', ?8, ?8, ?8)`,
    ).run([
      ...[d.id, link.id, link.driver, text(d.maker), text(d.model)],
      ...[roomFor(t, d, o), d.kind, o.now],
    ]);
  for (const p of d.parts) putPart(t, d.id, p, o.now);
}

function putPart(t: Tx, device: string, p: PairedPart, now: number): void {
  const row = t.prepare('SELECT name, name_by, limits FROM house_parts WHERE id = ?').get([p.id]);
  const own: HouseLimits = row === undefined ? {} : (JSON.parse(String(row['limits'])) as HouseLimits);
  // What its driver cannot do yet is the driver's word alone, and may be over.
  delete own.tellsOnly;
  const limits = { ...own, ...p.limits };
  const name = row?.['name_by'] === 'owner' ? String(row['name']) : shownText(p.name) || 'Device';
  t.prepare(
    `INSERT INTO house_parts
       (id, device_id, name, name_by, kind, abilities, tells, class_floor, choice, limits, leave_alone, ord, created_at)
     VALUES (?1, ?2, ?3, 'device', ?4, ?5, ?6, ?7, 'ask', ?8, 0, (SELECT COALESCE(max(ord), 0) + 1 FROM house_parts), ?9)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind, abilities = excluded.abilities,
       tells = excluded.tells, class_floor = COALESCE(excluded.class_floor, class_floor), limits = excluded.limits`,
  ).run([
    ...[p.id, device, name, p.kind, JSON.stringify(p.abilities), p.tells ? 1 : 0],
    ...[limits.heats === true ? 'guarded' : null, JSON.stringify(limits), now],
  ]);
  t.prepare(
    `DELETE FROM house_state WHERE part_id = ?1 AND ability NOT IN (SELECT value FROM json_each(?2))`,
  ).run([p.id, JSON.stringify(p.abilities)]);
}

/** The bridge's own room, else one whose name stands in the name of the thing, else none (rule 13). */
function roomFor(t: Tx, d: PairedDevice, o: { now: number; newId: NewId }): string | null {
  const said = shownText(d.room ?? '');
  if (said !== '') return roomNamed(t, said, o).id;
  const names = d.parts.map((p) => ` ${asWords(p.name)} `);
  const fits = readRooms(t).filter((r) => names.some((n) => n.includes(` ${asWords(r.name)} `)));
  return fits.sort((a, b) => b.name.length - a.name.length)[0]?.id ?? null;
}
export function roomNamed(t: Tx, name: string, o: { now: number; newId: NewId }): HouseRoom {
  const rooms = readRooms(t);
  const there = rooms.find((r) => asWords(r.name) === asWords(name));
  if (there !== undefined) return there;
  const room = { id: o.newId('rm'), name, order: Math.max(0, ...rooms.map((r) => r.order)) + 1 };
  t.prepare('INSERT INTO house_rooms (id, name, ord, created_at) VALUES (?, ?, ?, ?)').run([
    ...[room.id, room.name, room.order, o.now],
  ]);
  return room;
}

/** Their states, their log and the names that he gave them go with them. */
export function forgetParts(t: Tx, ids: readonly string[]): void {
  if (ids.length === 0) return;
  for (const id of ids) t.prepare('DELETE FROM house_parts WHERE id = ?').run([id]);
  for (const g of readGroups(t)) {
    const members = g.members.filter((m) => !ids.includes(m.part));
    if (members.length === g.members.length) continue;
    if (members.length === 0) t.prepare('DELETE FROM house_groups WHERE id = ?').run([g.id]);
    else t.prepare('UPDATE house_groups SET members = ? WHERE id = ?').run([JSON.stringify(members), g.id]);
  }
}

/** A device or a link with all that hangs on it. Returns the devices that went. */
export function forget(t: Tx, ref: string): { devices: string[]; parts: string[] } {
  const devices = t
    .prepare('SELECT id FROM house_devices WHERE id = ?1 OR link_id = ?1')
    .all([ref])
    .map((r) => String(r['id']));
  const parts = readParts(t)
    .filter((p) => devices.includes(p.device))
    .map((p) => p.id);
  forgetParts(t, parts);
  for (const id of devices) t.prepare('DELETE FROM house_devices WHERE id = ?').run([id]);
  t.prepare(
    'DELETE FROM house_links WHERE id NOT IN (SELECT link_id FROM house_devices WHERE link_id IS NOT NULL)',
  ).run([]);
  return { devices, parts };
}

/**
 * How a device can be reached. That it can be reached again, or that the server is somewhere else for a while, is no
 * word of what was asked of it, so `unconfirmed` ends with its own word alone (`hasSaid`).
 */
export function setReach(
  t: Tx,
  device: string,
  reach: Exclude<HouseReach, 'lost'>,
  since: number,
  hasSaid = false,
): boolean {
  const { changes } = t
    .prepare(
      `UPDATE house_devices SET reach = ?1, reach_since = ?2
       WHERE id = ?3 AND reach <> ?1 AND (reach <> 'unconfirmed' OR ?4 = 1)`,
    )
    .run([reach, since, device, hasSaid ? 1 : 0]);
  if (changes === 0) return false;
  // A bridge or the fabric is as reachable as the best of what hangs on it.
  t.prepare(
    `UPDATE house_links SET reach_since = ?2, reach = ?1
     WHERE id = (SELECT link_id FROM house_devices WHERE id = ?3) AND reach <> ?1
       AND NOT EXISTS (SELECT 1 FROM house_devices d WHERE d.link_id = house_links.id AND d.reach <> ?1 AND ?1 <> 'ok')`,
  ).run([reach, since, device]);
  return true;
}
