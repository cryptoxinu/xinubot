import type {
  HouseAbility,
  HouseDevice,
  HouseGroup,
  HouseKind,
  HouseLimits,
  HouseLink,
  HouseLookable,
  HouseName,
  HousePart,
  HouseReach,
  HouseRoom,
  HouseState,
  Json,
  OwnerHouseChoice,
  OwnerSigned,
} from '@xinu/proto';
import { type ConnectionReason, mayPass } from '../connections/types.ts';
import type { Reader } from '../engine/rows.ts';
import { classOfPart } from './classes.ts';
import { TARGET_LIMITS, iconOf, isOfNow, isWordless, leadOf } from './model.ts';

type Row = Record<string, unknown>;
const parsed = <T>(v: unknown): T => JSON.parse(String(v)) as T;
const text = (v: unknown): string => String(v);
const all = (r: Reader, sql: string, args: (string | number | null)[] = []): Row[] =>
  r.prepare(sql).all(args);

/** What the module keeps of a part beside what the apps see. */
export interface PartRow extends HousePart {
  driver: string;
  tells: boolean;
  /** The account of its maker, for a thing that is reached through one. One of the home has none. */
  via?: Via;
  /** Of these its last word is that it does not know them. */
  unknown: readonly HouseAbility[];
  /** What the owner has signed for it until they take it back (R-478), as long as the key and the data are those of then. */
  standing?: OwnerSigned;
}

export interface Via {
  account: string;
  /** What its maker calls the device. */
  ref: string;
  maker: string;
  /** `silent`: it has not answered for long. That is no matter of its key, and it is asked again. */
  state: 'ok' | 'paused' | 'silent' | 'needs_sign_in';
  /** One thing at home that a connector of a bot speaks to (R-631): it is reached only from there. */
  isNear?: true;
}

/** The connector of a bot stands behind `described.` or `built.` in the driver, and what it is for in its `origin`. The others are ours. */
const IS_NEAR = `(d.driver IN ('described.sonos', 'described.hue', 'described.shelly', 'described.hass') OR EXISTS (SELECT 1 FROM meta m WHERE m.key = 'house_connector:' || substr(d.driver, instr(d.driver, '.') + 1)
    AND m.value ->> '$.origin' GLOB 'near:*'))`;
const PARTS = `SELECT p.*, d.driver, d.link_id, d.room_id, d.reach, d.reach_since, d.account_id, d.ref, d.maker,
    c.rev AS look_rev, c.picture, c.sound, a.state AS account_state, a.paused AS account_paused,
    a.config ->> '$.connection.reason' AS account_reason, ${IS_NEAR} AS is_near,
    EXISTS (SELECT 1 FROM approval_keys k JOIN devices o ON o.id = k.device_id
      WHERE k.key_id = p.choice_body ->> '$.keyId' AND k.state = 'active' AND o.state = 'enrolled' AND o.is_owners = 1
    ) AS choice_holds, (SELECT m.value FROM meta m WHERE m.key = 'epoch') AS epoch, l.home
  FROM house_parts p JOIN house_devices d ON d.id = p.device_id LEFT JOIN accounts a ON a.id = d.account_id
    LEFT JOIN house_cameras c ON c.part_id = p.id LEFT JOIN house_links l ON l.id = d.link_id`;
/** The house elsewhere in which something stands, by its Mac. Nothing for what is in the house of the server. */
const homeOf = (row: Row): { home?: string } => (row['home'] === null ? {} : { home: text(row['home']) });
function viaOf(row: Row): Via | undefined {
  if (row['account_id'] === null) return undefined;
  const [account, ref] = [text(row['account_id']), text(row['ref'] ?? '')];
  const isNear = row['is_near'] === 1 ? { isNear: true as const } : {};
  return { account, ref, maker: text(row['maker'] ?? 'its maker'), state: stateOfVia(row), ...isNear };
}
function stateOfVia(row: Row): Via['state'] {
  if (row['account_paused'] === 1) return 'paused';
  if (row['account_state'] === 'ok') return 'ok';
  return mayPass(row['account_reason'] as ConnectionReason | null) ? 'silent' : 'needs_sign_in';
}

function partOf(row: Row, states: readonly HouseState[]): PartRow {
  const kind = text(row['kind']) as HouseKind;
  const abilities = parsed<HouseAbility[]>(row['abilities']);
  const state = states.filter((s) => s.value !== null);
  const unknown = states.filter((s) => s.value === null);
  const { standing, choice, limits } = allowedOf(row);
  const runs = row['runs'] === null ? undefined : text(row['runs']);
  const via = viaOf(row);
  return {
    ...{ id: text(row['id']), device: text(row['device_id']) },
    ...{ name: text(row['name']), nameBy: row['name_by'] as HousePart['nameBy'], kind },
    ...{ icon: iconOf(kind, runs), abilities, state, unknown: unknown.map((s) => s.ability) },
    ...certaintyOf(row, { kind, abilities, state }, unknown),
    ...{ class: row['class_floor'] === 'guarded' ? 'guarded' : classOfPart(kind, limits) },
    ...{ choice, limits, leaveAlone: row['leave_alone'] === 1 },
    ...{ order: Number(row['ord']), driver: text(row['driver']), tells: row['tells'] === 1 },
    ...(row['room_id'] === null ? {} : { room: text(row['room_id']) }),
    ...(row['link_id'] === null ? {} : { link: text(row['link_id']) }),
    ...homeOf(row),
    ...(runs === undefined ? {} : { runs }),
    ...(standing === undefined ? {} : { standing }),
    ...(via === undefined ? {} : { via, ofAccount: true }),
    ...(text(row['driver']).startsWith('built.') ? { built: true } : {}),
    ...(abilities.includes('camera') ? { look: lookOf(row, via !== undefined) } : {}),
    ...(via !== undefined && row['tried_at'] === null && canBeMoved(abilities, limits)
      ? { untried: true }
      : {}),
  };
}
/**
 * What bots and rules may do with it. What was signed with a key that is no longer in force, or before a restore, lets
 * nobody do anything: then it is "Ask me", and a heating has the limits that everybody has.
 */
function allowedOf(row: Row): { standing?: OwnerSigned; choice: HousePart['choice']; limits: HouseLimits } {
  const limits = parsed<HouseLimits>(row['limits']);
  const choice = row['choice'] as HousePart['choice'];
  const kept = row['choice_body'] === null ? undefined : parsed<OwnerSigned>(row['choice_body']);
  const isInForce =
    kept !== undefined &&
    row['choice_holds'] === 1 &&
    parsed<OwnerHouseChoice>(kept.body).epoch === Number(row['epoch']);
  if (isInForce) return { standing: kept, choice, limits };
  const { min, max } = limits;
  return {
    choice: choice === 'always' ? 'ask' : choice,
    limits: {
      ...limits,
      ...(min === undefined ? {} : { min: Math.max(min, TARGET_LIMITS.min) }),
      ...(max === undefined ? {} : { max: Math.min(max, TARGET_LIMITS.max) }),
    },
  };
}
/** A camera that the owner has never switched on has no row. Through the account of a maker one still follows the other. */
const lookOf = (row: Row, isSilent: boolean): HouseLookable => ({
  ...{ rev: Number(row['look_rev'] ?? 0), picture: row['picture'] === 1, sound: row['sound'] === 1 },
  ...(isSilent ? { silent: true } : {}),
});
const canBeMoved = (abilities: readonly HouseAbility[], { tellsOnly = [] }: HouseLimits): boolean =>
  abilities.some((a) => !['sensor', 'energy', 'camera'].includes(a) && !tellsOnly.includes(a));
/**
 * A thing that answers and has no word on how it is, or not one any more, is as little known as one that is silent. One
 * without a lead is not known only when it says so: a button has nothing to tell before it is pressed.
 */
function certaintyOf(
  row: Row,
  p: Pick<HousePart, 'kind' | 'abilities' | 'state'>,
  unknown: readonly HouseState[],
): Pick<HousePart, 'reach' | 'since'> {
  const [reach, since] = [row['reach'] as HouseReach, Number(row['reach_since'])];
  const lead = leadOf(p);
  const isBlank = isWordless(p) && (lead !== undefined || unknown.length > 0);
  if (!isBlank || !isOfNow(reach)) return { reach, since };
  const said = lead === undefined ? unknown[0] : unknown.find((s) => s.ability === lead);
  return { reach: 'unconfirmed', since: said?.at ?? since };
}
const stateOfRow = (row: Row): HouseState => ({
  ...{ ability: row['ability'] as HouseAbility, value: parsed<Json>(row['value']) },
  ...{ at: Number(row['at']), source: row['source'] as HouseState['source'] },
});

export function readParts(r: Reader): PartRow[] {
  const states = new Map<string, HouseState[]>();
  for (const row of all(r, 'SELECT * FROM house_state ORDER BY part_id, ability'))
    states.set(text(row['part_id']), [...(states.get(text(row['part_id'])) ?? []), stateOfRow(row)]);
  return all(r, `${PARTS} ORDER BY p.ord, p.id`).map((row) => partOf(row, states.get(text(row['id'])) ?? []));
}
export function readPart(r: Reader, id: string): PartRow | null {
  const row = r.prepare(`${PARTS} WHERE p.id = ?`).get([id]);
  if (row === undefined) return null;
  return partOf(
    row,
    all(r, 'SELECT * FROM house_state WHERE part_id = ? ORDER BY ability', [id]).map(stateOfRow),
  );
}
/** For an app: without what is only the module's. */
export function shownPart(row: PartRow): HousePart {
  const part: HousePart & Partial<PartRow> = { ...row };
  delete part.driver;
  delete part.tells;
  delete part.unknown;
  delete part.standing;
  delete part.via;
  return part;
}

export const OWNER = 'owner';
/** A room with who named it: the owner, or the account or the link that it came with. Null: nobody knows any more. */
export interface RoomRow extends HouseRoom {
  by: string | null;
}
export const readRoomRows = (r: Reader): RoomRow[] =>
  all(r, 'SELECT * FROM house_rooms ORDER BY ord, id').map((row) => ({
    ...{ id: text(row['id']), name: text(row['name']), order: Number(row['ord']) },
    ...homeOf(row),
    by: row['name_by'] === null ? null : text(row['name_by']),
  }));
export const readRooms = (r: Reader): HouseRoom[] =>
  readRoomRows(r).map(({ id, name, order, home }) => ({
    ...{ id, name, order },
    ...(home === undefined ? {} : { home }),
  }));
export const readGroups = (r: Reader): HouseGroup[] =>
  all(r, 'SELECT * FROM house_groups ORDER BY name, id').map((row) => ({
    ...{ id: text(row['id']), name: text(row['name']) },
    ...{ kind: row['kind'] as HouseGroup['kind'], members: parsed<HouseGroup['members']>(row['members']) },
  }));
export const readLinks = (r: Reader): HouseLink[] =>
  all(
    r,
    `SELECT l.*, (SELECT count(*) FROM house_devices d WHERE d.link_id = l.id) AS devices
     FROM house_links l ORDER BY l.added_at, l.id`,
  ).map((row) => ({
    ...{ id: text(row['id']), driver: text(row['driver']) },
    ...{ kind: row['kind'] as HouseLink['kind'], name: text(row['name']) },
    ...{
      reach: row['reach'] as HouseReach,
      since: Number(row['reach_since']),
      devices: Number(row['devices']),
    },
    ...homeOf(row),
  }));
export const readNames = (r: Reader): HouseName[] =>
  all(r, 'SELECT alias, part_id, group_id FROM house_names ORDER BY alias').map((row) => ({
    alias: text(row['alias']),
    ...(row['part_id'] === null ? {} : { part: text(row['part_id']) }),
    ...(row['group_id'] === null ? {} : { group: text(row['group_id']) }),
  }));
/**
 * How many devices the program of one house speaks to itself. What hangs on a bridge is spoken to through it, so a bridge
 * is one. `home`: of a house elsewhere.
 */
export const countSpokenTo = (r: Reader, home?: string): number =>
  readLinks(r)
    .filter((l) => l.home === home)
    .reduce((n, l) => n + (l.kind === 'bridge' ? 1 : l.devices), 0);
/**
 * Whether we control anything in the home itself: a device, or a bridge, also one with nothing behind it. `but`: beside
 * this device or link. What an account of a maker brought needs no program. `home`: in a house elsewhere.
 */
export const hasDevices = (r: Reader, but = '', home: string | null = null): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM house_devices d LEFT JOIN house_links l ON l.id = d.link_id
         WHERE d.account_id IS NULL AND d.id <> ?1 AND d.link_id IS NOT ?1 AND l.home IS ?2
       UNION ALL SELECT 1 FROM house_links WHERE kind <> 'fabric' AND id <> ?1 AND home IS ?2 LIMIT 1`,
    )
    .get([but, home]) !== undefined;
/** Where one of these is now, only the program of the house can hear. */
export const hasNearDevices = (r: Reader): boolean =>
  r
    .prepare(`SELECT 1 AS n FROM house_devices d WHERE d.account_id IS NOT NULL AND ${IS_NEAR} LIMIT 1`)
    .get([]) !== undefined;

/**
 * Devices that were added and have not said yet what they are. Without a part they stand on no page, so this is the way
 * to see and to remove them. What hangs on a bridge goes with the bridge.
 */
export const readBare = (r: Reader): HouseDevice[] =>
  all(
    r,
    `SELECT d.*, l.home FROM house_devices d LEFT JOIN house_links l ON l.id = d.link_id
     WHERE COALESCE(l.kind, '') <> 'bridge'
       AND NOT EXISTS (SELECT 1 FROM house_parts p WHERE p.device_id = d.id)
     ORDER BY d.added_at, d.id`,
  ).map((row) => ({
    ...{ id: text(row['id']), kind: row['kind'] as HouseKind },
    name: text(row['model'] ?? row['maker'] ?? 'Device'),
    ...{ reach: row['reach'] as HouseReach, since: Number(row['reach_since']) },
    ...(row['room_id'] === null ? {} : { room: text(row['room_id']) }),
    ...homeOf(row),
  }));

export interface HouseRow {
  marks: string[];
  firstAddedAt: number | null;
}
export function readHouse(r: Reader): HouseRow | null {
  const row = r.prepare('SELECT marks, first_added_at FROM house WHERE id = 1').get([]);
  if (row === undefined) return null;
  const first = row['first_added_at'];
  return { marks: parsed<string[]>(row['marks']), firstAddedAt: first === null ? null : Number(first) };
}
