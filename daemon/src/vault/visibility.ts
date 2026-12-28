import type { VaultChip } from '@xinu/proto';
import type { SqlDriver, Tx } from '../store/index.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** A shared talk can also give this exact version. A pending value is not proof of that. */
const GIVEN_SHARED = `EXISTS (
  SELECT 1 FROM vault_takes k
  LEFT JOIN messages m ON m.id = k.source LEFT JOIN cards c ON c.id = k.source
  JOIN threads s ON s.id = ifnull(m.thread_id, c.thread_id)
  WHERE k.item_id = v.item_id AND k.version = v.version AND k.how = 'same' AND s.private_to IS NULL
)`;

/** For version v: the private talk, '' for all devices, NULL for an unknown or missing talk. */
export const VERSION_TALK = `CASE WHEN v.source_thread = '' THEN '' ELSE
  (SELECT iif(h.private_to IS NULL OR ${GIVEN_SHARED}, '', h.id)
   FROM threads h WHERE h.id = v.source_thread) END`;

export function vaultTalk(r: Reader, item: string, version?: number): string | null {
  const { talks } = evidence(r, item);
  const known = talks.get(version);
  if (known !== undefined) return known;
  const row = r
    .prepare(
      `SELECT ${VERSION_TALK} AS talk FROM vault_items i JOIN vault_versions v
       ON v.item_id = i.id AND v.version = ifnull(?, i.version) WHERE i.id = ? AND i.state <> 'removed'`,
    )
    .get([version ?? null, item]);
  const talk = typeof row?.['talk'] === 'string' ? row['talk'] : null;
  talks.set(version, talk);
  return talk;
}

export const showsVault = (talk: unknown, shows: (threadId: string) => boolean): boolean =>
  typeof talk === 'string' && (talk === '' || shows(talk));

/** The chip always shows the version in force, even for a pending direct save. Keep its talk on the event
 * itself, so that neither Undo nor a later shared copy can change who sees this chip on replay. */
export function vaultChanged(t: Tx, chip: VaultChip, version: number): void {
  const talk = vaultTalk(t, chip.item);
  if (talk === null) return;
  t.append({
    type: 'vault.changed',
    payload: { chip, version },
    vaultChipThread: talk,
    ...(talk === '' ? {} : { threadId: talk }),
  });
}

/** A message or card can be read by everyone in its talk, even if the device writing it sees more. */
export function chipFits(r: Reader, item: string, thread: string): boolean {
  const talk = vaultTalk(r, item);
  return talk === '' || talk === thread;
}

const SOURCE = "coalesce(json_extract(payload, '$.messageId'), json_extract(payload, '$.cardId'))";

function recorded(r: Reader, talk: string, shows: (thread: string) => boolean): boolean {
  if (talk === '') return true;
  return r.prepare('SELECT 1 FROM threads WHERE id = ?').get([talk]) !== undefined && shows(talk);
}

export function showsVaultEvent(
  r: Reader,
  seq: number,
  item: string,
  version: number,
  how: unknown,
  shows: (thread: string) => boolean,
): boolean {
  const saved = r
    .prepare(`SELECT vault_chip_thread, ${SOURCE} AS source FROM events WHERE seq = ?`)
    .get([seq]);
  if (saved === undefined) return false;
  const talk = saved['vault_chip_thread'];
  if (typeof talk === 'string') return recorded(r, talk, shows);
  const source = saved['source'];
  return showsHistoricalChip(r, item, version, how, typeof source === 'string' ? source : null, shows);
}

/** Put Back can turn either a pending take or a repeat into "new". Only the save remembers
 * which chip stood in the message or card. A later repeat has a different source. */
export function showsStandIn(
  r: Reader,
  source: string,
  item: string,
  shows: (thread: string) => boolean,
): boolean {
  const take = r
    .prepare(
      `SELECT k.version FROM vault_takes k JOIN vault_versions v
         ON v.item_id = k.item_id AND v.version = k.version
       WHERE k.source = ? AND k.item_id = ? AND (v.source_thread = '' OR
         EXISTS (SELECT 1 FROM threads WHERE id = v.source_thread))`,
    )
    .get([source, item]);
  if (take === undefined) return false;
  const version = Number(take['version']);
  const saves = r
    .prepare(
      `SELECT vault_chip_thread, json_extract(payload, '$.how') AS how FROM events
       WHERE type = 'vault.saved' AND ${SOURCE} = ? AND json_extract(payload, '$.chip.item') = ?
         AND json_extract(payload, '$.version') = ?`,
    )
    .all([source, item, version]);
  // A legacy card can have a take but no save. Its current "how" proves nothing about the old label.
  if (saves.length === 0) return showsHistoricalChip(r, item, version, 'pending', source, shows);
  return saves.every((save) => {
    const talk = save['vault_chip_thread'];
    return typeof talk === 'string'
      ? recorded(r, talk, shows)
      : showsHistoricalChip(r, item, version, save['how'], source, shows);
  });
}

function showsHistoricalChip(
  r: Reader,
  item: string,
  version: number,
  how: unknown,
  source: string | null,
  shows: (thread: string) => boolean,
): boolean {
  if (how === 'new' || how === 'version') return true;
  const origin = history(r, item).get(version);
  if (origin === undefined) return false;
  // A confirmed repeat can inherit the original take's role. A copy made while pending cannot
  // establish its own audience even if the value is in force by now.
  if (how === 'same' && source !== null && origin.confirmed) {
    // One range check per version. Each repeat then needs just its own (source, item) key.
    const pending = "SELECT 1 FROM vault_takes WHERE item_id = ? AND version = ? AND how = 'pending'";
    origin.noPending ??= r.prepare(pending).get([item, version]) === undefined;
    const take = 'SELECT 1 FROM vault_takes WHERE source = ? AND item_id = ? AND version = ?';
    if (origin.noPending && r.prepare(take).get([source, item, version]) !== undefined) return true;
  }
  const audience = how === undefined && !origin.direct ? origin.named : origin.through;
  return audience !== null && (audience === '' || shows(audience.thread));
}

// Each private talk belongs to exactly one device. Two different devices have no common reader.
// Keep a representative thread for the caller's visibility check, never a device's decision.
type Audience = '' | { thread: string; device: string } | null;
type Origin = {
  named: Audience;
  through: Audience;
  direct: boolean;
  confirmed: boolean;
  noPending?: boolean;
};

function audience(thread: unknown, device: unknown): Audience {
  if (typeof thread !== 'string') return null;
  return typeof device === 'string' ? { thread, device } : '';
}

function both(a: Audience, b: Audience): Audience {
  if (a === '') return b;
  if (b === '') return a;
  return a !== null && b !== null && a.device === b.device ? a : null;
}

type History = {
  changes: number;
  talks: Map<number | undefined, string | null>;
  origins?: Map<number, Origin>;
};
const histories = new WeakMap<Reader, Map<string, History>>();

// Replaying many saves can otherwise search the same takes for a shared source on every event.
function evidence(r: Reader, item: string): History {
  const changes = Number(r.prepare('SELECT total_changes() AS n').get()?.['n']);
  const items = histories.get(r) ?? new Map<string, History>();
  const known = items.get(item);
  if (known?.changes === changes) return known;
  const fresh: History = { changes, talks: new Map() };
  items.set(item, fresh);
  histories.set(r, items);
  return fresh;
}

/** Before the chip's audience was recorded, a pending save could show any earlier version.
 * Fold the surviving and original talks once per item and transaction, including reused numbers.
 * A gap defeats a prefix but not a change known to name just its own version. */
function history(r: Reader, item: string): Map<number, Origin> {
  const known = evidence(r, item);
  if (known.origins !== undefined) return known.origins;
  const versions = r
    .prepare(
      `SELECT v.version, v.source_thread, h.id AS thread, h.private_to, e.seq,
         v.version <= i.version AND v.offered IS NULL AND v.held_by IS NULL AS eligible,
         original.id AS original, original.private_to AS owner, json_extract(e.payload, '$.how') AS how
       FROM vault_versions v JOIN vault_items i ON i.id = v.item_id
       LEFT JOIN threads h ON h.id = v.source_thread
       LEFT JOIN events e ON e.type = 'vault.saved' AND json_extract(e.payload, '$.chip.item') = ?1
         AND json_extract(e.payload, '$.version') = +v.version AND json_extract(e.payload, '$.how') <> 'same'
       LEFT JOIN threads original ON original.id = e.thread_id
       WHERE v.item_id = ?1 ORDER BY v.version`,
    )
    .all([item]);
  const origins = new Map<number, Origin>();
  let through: Audience = '';
  for (const v of versions) {
    const version = Number(v['version']);
    const previous = origins.get(version);
    if (previous === undefined && version !== origins.size + 1) through = null;
    const direct = v['source_thread'] === '';
    const current = direct ? '' : audience(v['thread'], v['private_to']);
    const original = direct && v['seq'] === null ? '' : audience(v['original'], v['owner']);
    const named = both(previous === undefined ? current : previous.named, original);
    through = both(through, named);
    const inForce = v['how'] === 'new' || v['how'] === 'version' || (direct && v['seq'] === null);
    // Two known private origins may have no common reader. Only a missing origin defeats
    // the evidence for a confirmed repeat in its own talk.
    const knownTalks = current !== null && original !== null;
    const confirmed = knownTalks && previous?.confirmed !== false && inForce && v['eligible'] === 1;
    origins.set(version, { named, through, direct, confirmed });
  }
  known.origins = origins;
  return origins;
}
