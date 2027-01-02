import type { RowPlace } from '../memory/purge/rows.ts';
import type { Tx } from '../store/index.ts';
import { changed } from './values.ts';

const KIND = 'house';
/** Does it to each row, and tells the apps to read the house again. */
const each =
  (sql: string, ...what: ('parts' | 'rooms' | 'groups' | 'links' | 'candidates')[]): RowPlace['remove'] =>
  (t: Tx, keys) => {
    const statement = t.prepare(sql);
    for (const key of keys) statement.run([key]);
    changed(t, Object.fromEntries(what.map((w) => [w, keys])));
  };

/**
 * What a purge takes out of the house. A thing that is still there keeps its place, its kind and what guards it, and is
 * called by its kind: his controller stays on the device, and nothing that needed his signature goes without it now.
 * What is in the folder `house/` goes with "Remove the house" alone, as without it no device would obey him.
 */
export const houseRows: RowPlace[] = [
  {
    ...{ name: 'house.name house.place_label house.lat_tenths house.lon_tenths house.tz', table: 'house' },
    ...{ kind: KIND, ids: 'hse:', key: 'x.id', at: 'x.created_at' },
    remove: `UPDATE house SET name = '', place_label = NULL, lat_tenths = NULL, lon_tenths = NULL, tz = NULL
             WHERE id = :key`,
  },
  {
    ...{ name: 'house_homes.name', table: 'house_homes', kind: KIND, ids: 'hhm:', key: 'x.id' },
    ...{ at: 'x.created_at', remove: "UPDATE house_homes SET name = 'Another house' WHERE id = :key" },
  },
  {
    ...{ name: 'house_waiting.value', table: 'house_waiting', kind: KIND, ids: 'hwt:', key: 'x.id' },
    ...{ at: 'x.created_at', remove: 'DELETE FROM house_waiting WHERE id = :key' },
  },
  {
    ...{ name: 'house_rooms.name', table: 'house_rooms', kind: KIND, ids: 'rm_', key: 'x.id' },
    ...{ at: 'x.created_at', remove: each('DELETE FROM house_rooms WHERE id = ?', 'rooms') },
  },
  {
    ...{ name: 'house_links.name', table: 'house_links', kind: KIND, ids: 'hl_', key: 'x.id' },
    ...{ at: 'x.created_at', remove: each('UPDATE house_links SET name = kind WHERE id = ?', 'links') },
  },
  {
    // Not by their ids alone: a phone of his has one of the same form.
    ...{ name: 'house_devices.maker house_devices.model', table: 'house_devices', kind: KIND, ids: 'hdv:' },
    ...{ key: 'x.id', at: 'x.created_at' },
    remove: 'UPDATE house_devices SET maker = NULL, model = NULL WHERE id = :key',
  },
  {
    ...{ name: 'house_parts.name house_parts.runs house_parts.choice_body', table: 'house_parts' },
    ...{ kind: KIND, ids: 'prt_', key: 'x.id', at: 'x.created_at' },
    // As if he had named it, so that the device does not bring its old name back. A choice of his without its words is none.
    remove: each(
      `UPDATE house_parts SET name = upper(substr(kind, 1, 1)) || substr(kind, 2), name_by = 'owner', runs = NULL,
         choice = iif(choice_body IS NULL, choice, 'ask'), choice_body = NULL WHERE id = ?`,
      'parts',
    ),
  },
  {
    ...{ name: 'house_groups.name house_groups.members', table: 'house_groups', kind: KIND, ids: 'grp_' },
    ...{ key: 'x.id', at: 'x.created_at' },
    remove: each('DELETE FROM house_groups WHERE id = ?', 'groups'),
  },
  {
    ...{ name: 'house_names.alias', table: 'house_names', kind: KIND, ids: 'hnm:', at: 'x.created_at' },
    key: (row, digest) => digest(String(row['alias'])),
    remove: (t, _, __, rows) =>
      rows.forEach((r) => t.prepare('DELETE FROM house_names WHERE alias = ?').run([String(r['alias'])])),
  },
  {
    ...{ name: 'house_seen.key', table: 'house_seen', kind: KIND, ids: 'hsn:', at: 'x.created_at' },
    key: (row, digest) => digest(String(row['key'])),
    remove: (t, _, __, rows) =>
      rows.forEach((r) => t.prepare('DELETE FROM house_seen WHERE key = ?').run([String(r['key'])])),
  },
  {
    ...{ name: 'house_state.value', table: 'house_state', kind: KIND, ids: 'hst:', at: 'x.at' },
    key: "x.part_id || ':' || x.ability",
    remove: "DELETE FROM house_state WHERE part_id || ':' || ability = :key",
  },
  {
    ...{ name: 'house_log.value_from house_log.value_to house_log.cause', table: 'house_log', kind: KIND },
    ...{ ids: 'hlg:', key: 'x.id', at: 'x.at' },
    goes: `SELECT 'hlg:' || id AS ref FROM house_log WHERE card_id IN (SELECT value FROM json_each(?1))`,
    remove: 'DELETE FROM house_log WHERE id = :key',
  },
  {
    ...{ name: 'house_days.counts house_days.meter_sum', table: 'house_days', kind: KIND, ids: 'hdy:' },
    ...{ key: "x.part_id || ':' || x.day", at: 'x.created_at' },
    remove: "DELETE FROM house_days WHERE part_id || ':' || day = :key",
  },
];
