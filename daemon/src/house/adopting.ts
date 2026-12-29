import type { DeviceId, HouseKind, HouseLimits, HouseLink, HouseReach, PartId } from '@xinu/proto';
import type { Paired, PairedDevice, PairedPart } from '@xinu/proto/house';
import { XinuError } from '../errors.ts';
import type { NewId } from '../ids.ts';
import type { Row } from '../store/driver.ts';
import type { Tx } from '../store/index.ts';
import type { Thing } from './describe/run.ts';
import { shownText } from './model.ts';
import { asWords } from './grammar.ts';
import { movedBy } from './runs.ts';
import { OWNER, type PartRow, type RoomRow, readGroups, readParts, readRoomRows, readRooms } from './rows.ts';

export interface Adopted {
  link: { id: HouseLink['id']; kind: HouseLink['kind']; name: string };
  added: PartRow[];
  /** The parts that are gone, behind a bridge or of one device. */
  gone: string[];
}

/**
 * Makes the rows what the program says is ours. What the owner has set himself stays: a name, a room, an order. `home`: the
 * program is that of a house elsewhere, and speaks of the things of that house alone.
 */
export function adopt(
  t: Tx,
  { link, devices, isPart }: Paired,
  o: { now: number; newId: NewId; home?: string },
): Adopted {
  const { now, home } = o;
  if (home !== undefined) mustBeThere(t, { link, devices }, home);
  t.prepare(
    `INSERT INTO house_links (id, driver, kind, name, reach, reach_since, added_at, created_at, home)
     VALUES (?1, ?2, ?3, ?4, 'ok', ?5, ?5, ?5, ?6) ON CONFLICT (id) DO UPDATE SET name = excluded.name`,
  ).run([link.id, link.driver, link.kind, shownText(link.name), now, home ?? null]);
  const before = new Set(readParts(t).map((p) => p.id));
  for (const d of devices) putDevice(t, d, { link: link.id, driver: link.driver }, o);
  const parts = readParts(t);
  const own = new Set<string>(devices.map((d) => d.id));
  // A device of no parts is one that has not said yet what it is: it takes away nothing of what was known of it.
  const silent = new Set<string>(devices.filter((d) => d.parts.length === 0).map((d) => d.id));
  const named = new Set<string>(devices.flatMap((d) => d.parts.map((p) => p.id)));
  // A bridge says all that it has. The fabric is told of one device at a time, so it takes none of the others away.
  const missing = parts.filter((p) =>
    own.has(p.device)
      ? !named.has(p.id) && !silent.has(p.device)
      : link.kind === 'bridge' && p.link === link.id,
  );
  // What it has not described yet is still there: it keeps its name, its room and its place in every group.
  const gone = isPart === true ? [] : missing;
  if (isPart === true)
    for (const p of missing) if (!own.has(p.device)) setReach(t, p.device, 'no_answer', now);
  forgetParts(
    t,
    gone.map((p) => p.id),
  );
  if (link.kind === 'bridge' && isPart !== true)
    for (const row of t.prepare('SELECT id FROM house_devices WHERE link_id = ?').all([link.id]))
      if (!own.has(String(row['id'])))
        t.prepare('DELETE FROM house_devices WHERE id = ?').run([row['id'] as string]);
  if (home === undefined) noteFirst(t, now);
  const added = parts.filter((p) => !before.has(p.id));
  return { link, added, gone: gone.map((p) => p.id) };
}

/**
 * Another Mac says which things it has, and that is no word on a thing of any other house: one that names the id of such a
 * one is refused as a whole, before anything is written.
 */
function mustBeThere(t: Tx, { link, devices }: Pick<Paired, 'link' | 'devices'>, home: string): void {
  const isOther = (sql: string, id: string, own: string): boolean => {
    const row = t.prepare(sql).get([id]);
    return row !== undefined && row['own'] !== own;
  };
  const isForeign =
    isOther("SELECT ifnull(home, '') AS own FROM house_links WHERE id = ?", link.id, home) ||
    devices.some(
      (d) =>
        isOther("SELECT ifnull(link_id, '') AS own FROM house_devices WHERE id = ?", d.id, link.id) ||
        d.parts.some((p) => isOther('SELECT device_id AS own FROM house_parts WHERE id = ?', p.id, d.id)),
    );
  if (isForeign) throw new XinuError('conflict', 'a program named a thing of another house');
}

const noteFirst = (t: Tx, now: number): void =>
  void t.prepare('UPDATE house SET first_added_at = COALESCE(first_added_at, ?) WHERE id = 1').run([now]);

/** A thing that an account of a maker does not name any more is kept for so long: a list can be short by mistake. */
const MISSED_MS = 24 * 60 * 60_000;
export interface FromAccount {
  parts: PartRow[];
  added: PartRow[];
  gone: string[];
}
interface FromMaker {
  account: string;
  driver: string;
  maker: string;
  kind: HouseKind;
  limits: HouseLimits;
  /** Whether nobody but a bot says what kind of thing these are. Undefined: the description is one of ours. */
  unsaid?: boolean;
  /** One thing at home, which speaks of itself alone. */
  isNear: boolean;
}
/** What was settled for a part holds for as long as its kind is the same. Then the word of the owner counts, if there is one. */
function unsaidOf(
  row: Row | undefined,
  { kind, unsaid }: { kind: HouseKind; unsaid: boolean | undefined },
): boolean | undefined {
  if (unsaid === undefined || kind === 'sensor') return undefined;
  const was = typeof row?.['limits'] === 'string' ? limitsOf(row).unsaid : undefined;
  if (was !== undefined && row?.['kind'] === kind) return was;
  return unsaid && movedBy(kind, String(row?.['runs'] ?? '')) !== 'harmless';
}
const limitsOf = (row: Row): HouseLimits => JSON.parse(String(row['limits'])) as HouseLimits;
/**
 * Makes the rows what an account of a maker has. A device is one of its maker's and has one part; whichever account
 * named it first keeps it. What the owner has set himself stays, as with `adopt`.
 */
export function adoptFrom(
  t: Tx,
  from: FromMaker,
  things: readonly Thing[],
  o: { now: number; newId: NewId },
): FromAccount {
  const { account, driver, limits } = from;
  const before = new Set(readParts(t).map((p) => p.id));
  for (const x of things) {
    const row = t
      .prepare(
        `SELECT d.id, d.account_id, p.id AS part, p.kind, p.limits, p.runs FROM house_devices d LEFT JOIN house_parts p ON p.device_id = d.id
         WHERE d.driver = ? AND d.ref = ?`,
      )
      .get([driver, x.ref]);
    if (row !== undefined && row['account_id'] !== account) continue;
    const [id, part] = [row?.['id'] ?? o.newId('dev'), row?.['part'] ?? o.newId('prt')].map(String) as [
      DeviceId,
      PartId,
    ];
    const tellsOnly = limits.tellsOnly?.filter((a) => x.abilities.includes(a)) ?? [];
    const kind = x.kind ?? from.kind;
    const unsaid = unsaidOf(row, { kind, unsaid: x.unsaid ?? from.unsaid });
    const own: HouseLimits = {
      ...(tellsOnly.length === 0 ? {} : { ...limits, tellsOnly }),
      ...(unsaid === undefined ? {} : { unsaid }),
      ...(limits.plays === undefined ? {} : { plays: limits.plays }),
    };
    putDevice(
      t,
      {
        ...{ id, kind, maker: from.maker },
        ...(x.model === undefined ? {} : { model: x.model }),
        ...(x.room === undefined ? {} : { room: x.room }),
        parts: [
          {
            ...{ id: part, name: x.name, kind, abilities: x.abilities, tells: false },
            ...(Object.keys(own).length === 0 ? {} : { limits: own }),
          },
        ],
      },
      { account, driver, ref: x.ref },
      o,
    );
  }
  noteFirst(t, o.now);
  const parts = readParts(t).filter((p) => p.via?.account === account);
  const there = new Set(things.map((x) => x.ref));
  const missed = parts.filter((p) => !there.has(p.via?.ref ?? ''));
  // An answer without one thing in it is more likely a fault of the maker than an empty house.
  const gone = missed.filter((p) => things.length > 0 && isLongSilent(p, o.now));
  for (const p of missed) {
    setReach(t, p.device, 'no_answer', o.now);
    // One thing at home that names nothing of what it was is another one, however short its answer is.
    if (things.length > 0 || from.isNear) noteMissed(t, p);
  }
  forgetParts(
    t,
    gone.map((p) => p.id),
  );
  for (const p of gone) t.prepare('DELETE FROM house_devices WHERE id = ?').run([p.device]);
  const stay = parts.filter((p) => !gone.includes(p));
  return { parts: stay, added: stay.filter((p) => !before.has(p.id)), gone: gone.map((p) => p.id) };
}
/** `putPart` takes it back when the thing is named again. */
const noteMissed = (t: Tx, { id, limits }: PartRow): void =>
  void t
    .prepare('UPDATE house_parts SET limits = ? WHERE id = ?')
    .run([JSON.stringify({ ...limits, missed: true }), id]);
/**
 * An act of the owner's was confirmed, so the way to all that this account has now is one that works (R-468). What comes
 * later has to be tried by itself: it may be another kind of thing, or stand in the place of the one that he knows.
 */
export const noteTried = (t: Tx, account: string, now: number): string[] =>
  t
    .prepare(
      `UPDATE house_parts SET tried_at = ?2 WHERE tried_at IS NULL
         AND device_id IN (SELECT id FROM house_devices WHERE account_id = ?1) RETURNING id`,
    )
    .all([account, now])
    .map((r) => String(r['id']));
/** The way to these things is another one now, so what the owner has tried says nothing of it. */
export const noteUntried = (t: Tx, driver: string): string[] =>
  t
    .prepare(
      `UPDATE house_parts SET tried_at = NULL WHERE tried_at IS NOT NULL
         AND device_id IN (SELECT id FROM house_devices WHERE driver = ?) RETURNING id`,
    )
    .all([driver])
    .map((r) => String(r['id']));
/** What was read by tables is read by a program now, or the other way round. The things stay what they are. */
export const moveDriver = (t: Tx, from: string, to: string): void =>
  void t.prepare('UPDATE house_devices SET driver = ?2 WHERE driver = ?1').run([from, to]);
const isLongSilent = (p: PartRow, now: number): boolean =>
  p.reach === 'no_answer' && now - p.since >= MISSED_MS;

/** Where a device hangs: on a link of the home, or on the account of its maker. */
type From = { link: HouseLink['id']; driver: string } | { account: string; driver: string; ref: string };
function putDevice(
  t: Tx,
  d: PairedDevice,
  from: From,
  o: { now: number; newId: NewId; home?: string },
): void {
  const there = t.prepare('SELECT 1 AS n FROM house_devices WHERE id = ?').get([d.id]) !== undefined;
  const text = (s: string | undefined): string | null => (s === undefined ? null : shownText(s));
  if (there)
    t.prepare('UPDATE house_devices SET maker = ?, model = ?, kind = ? WHERE id = ?').run([
      ...[text(d.maker), text(d.model), d.kind, d.id],
    ]);
  else
    t.prepare(
      `INSERT INTO house_devices
         (id, link_id, driver, maker, model, room_id, kind, reach, reach_since, added_at, created_at, account_id, ref)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'ok', ?8, ?8, ?8, ?9, ?10)`,
    ).run([
      ...[d.id, 'link' in from ? from.link : null, from.driver, text(d.maker), text(d.model)],
      ...[roomFor(t, d, { ...o, by: 'link' in from ? from.link : from.account }), d.kind, o.now],
      ...('ref' in from ? [from.account, from.ref] : [null, null]),
    ]);
  for (const p of d.parts) putPart(t, d.id, p, o.now);
}

function putPart(t: Tx, device: string, p: PairedPart, now: number): void {
  const row = t.prepare('SELECT name, name_by, limits FROM house_parts WHERE id = ?').get([p.id]);
  const own: HouseLimits = row === undefined ? {} : (JSON.parse(String(row['limits'])) as HouseLimits);
  // What its driver cannot do yet is the driver's word alone, and may be over.
  delete own.tellsOnly;
  delete own.missed;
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
function roomFor(t: Tx, d: PairedDevice, o: Naming): string | null {
  const said = shownText(d.room ?? '');
  if (said !== '') return roomNamed(t, said, o).id;
  const names = d.parts.map((p) => ` ${asWords(p.name)} `);
  const fits = readRooms(t).filter(
    (r) => r.home === o.home && names.some((n) => n.includes(` ${asWords(r.name)} `)),
  );
  return fits.sort((a, b) => b.name.length - a.name.length)[0]?.id ?? null;
}
/** `by`: the owner, or the account or the link whose word it is. */
interface Naming {
  now: number;
  newId: NewId;
  by: string;
  /** The house elsewhere in which the room is. Two houses can each have a kitchen. */
  home?: string;
}
export function roomNamed(t: Tx, name: string, { by, newId, now, home }: Naming): RoomRow {
  const rooms = readRoomRows(t);
  const there = rooms.find((r) => r.home === home && asWords(r.name) === asWords(name));
  if (there !== undefined && (by !== OWNER || there.by === OWNER)) return there;
  if (there !== undefined) {
    // Once they have said the name it is theirs, as they write it.
    nameRoom(t, there.id, name);
    return { ...there, name, by };
  }
  const room = {
    ...{ id: newId('rm'), name, order: Math.max(0, ...rooms.map((r) => r.order)) + 1, by },
    ...(home === undefined ? {} : { home }),
  };
  t.prepare(
    'INSERT INTO house_rooms (id, name, ord, created_at, name_by, home) VALUES (?, ?, ?, ?, ?, ?)',
  ).run([...[room.id, room.name, room.order, now, by, home ?? null]]);
  return room;
}
export const nameRoom = (t: Tx, id: string, name: string): void =>
  void t.prepare('UPDATE house_rooms SET name = ?, name_by = ? WHERE id = ?').run([name, OWNER, id]);
/**
 * A room that is older than `name_by` and was made in the same moment as a thing is that of the maker or the link which
 * brought the thing: the owner makes one with a request of their own, for a thing that is there. Of any other nobody knows.
 */
export const knowOldRooms = (t: Tx): void =>
  void t
    .prepare(
      `UPDATE house_rooms SET name_by = (SELECT COALESCE(d.account_id, d.link_id) FROM house_devices d
         WHERE d.added_at = house_rooms.created_at LIMIT 1)
       WHERE name_by IS NULL AND created_at IN (SELECT added_at FROM house_devices)`,
    )
    .run([]);
/** The things of a bot's description that came before anybody asked what they move. */
export function askOldThings(t: Tx): void {
  const rows = t
    .prepare(
      `SELECT p.id, p.kind, p.limits, p.runs FROM house_parts p JOIN house_devices d ON d.id = p.device_id
       WHERE (d.driver GLOB 'described.own_*' OR d.driver GLOB 'built.own_*') AND p.kind <> 'sensor' AND p.limits ->> '$.unsaid' IS NULL`,
    )
    .all([]);
  for (const row of rows) {
    const unsaid = movedBy(String(row['kind']) as HouseKind, String(row['runs'] ?? '')) !== 'harmless';
    const limits = JSON.stringify({ ...limitsOf(row), unsaid });
    t.prepare('UPDATE house_parts SET limits = ? WHERE id = ?').run([limits, String(row['id'])]);
  }
}
/** An empty room goes with the account or the link that had named it. One that the owner named stays theirs. */
const forgetRooms = (t: Tx, ref: string): string[] =>
  t
    .prepare(
      `DELETE FROM house_rooms WHERE name_by <> ?1
         AND (name_by = ?2 OR name_by NOT IN (SELECT id FROM house_links UNION ALL SELECT id FROM accounts))
         AND NOT EXISTS (SELECT 1 FROM house_devices d WHERE d.room_id = house_rooms.id) RETURNING id`,
    )
    .all([OWNER, ref])
    .map((r) => String(r['id']));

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

/** A device, a link or an account with all that hangs on it. Returns what went. */
export function forget(t: Tx, ref: string): { devices: string[]; parts: string[]; rooms: string[] } {
  const devices = t
    .prepare('SELECT id FROM house_devices WHERE id = ?1 OR link_id = ?1 OR account_id = ?1')
    .all([ref])
    .map((r) => String(r['id']));
  const parts = readParts(t)
    .filter((p) => devices.includes(p.device))
    .map((p) => p.id);
  forgetParts(t, parts);
  for (const id of devices) t.prepare('DELETE FROM house_devices WHERE id = ?').run([id]);
  // Our own fabric is nothing without a device. A bridge without one is still a bridge that we control.
  t.prepare(
    `DELETE FROM house_links WHERE id = ?1
       OR (kind = 'fabric' AND id NOT IN (SELECT link_id FROM house_devices WHERE link_id IS NOT NULL))`,
  ).run([ref]);
  return { devices, parts, rooms: forgetRooms(t, ref) };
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
