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
  const row = r
    .prepare(
      `SELECT ${VERSION_TALK} AS talk FROM vault_items i JOIN vault_versions v
       ON v.item_id = i.id AND v.version = ifnull(?, i.version) WHERE i.id = ? AND i.state <> 'removed'`,
    )
    .get([version ?? null, item]);
  return typeof row?.['talk'] === 'string' ? row['talk'] : null;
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

/** Before the chip's own audience was recorded, a pending save could show any earlier version.
 * Require every possible origin, even if the same value was later repeated in a shared talk. */
export function showsVaultEvent(
  r: Reader,
  seq: number,
  item: string,
  version: number,
  how: unknown,
  shows: (thread: string) => boolean,
): boolean {
  const saved = r
    .prepare(
      `SELECT vault_chip_thread, coalesce(json_extract(payload, '$.messageId'),
         json_extract(payload, '$.cardId')) AS source FROM events WHERE seq = ?`,
    )
    .get([seq]);
  const talk = saved?.['vault_chip_thread'];
  if (typeof talk === 'string') {
    if (talk === '') return true;
    return r.prepare('SELECT 1 FROM threads WHERE id = ?').get([talk]) !== undefined && shows(talk);
  }
  const source = saved?.['source'];
  return showsHistoricalChip(r, item, version, how, typeof source === 'string' ? source : null, shows);
}

/** A stored stand-in may have been made for a pending take, before the value in force was shared. */
export function showsStandIn(
  r: Reader,
  source: string,
  item: string,
  shows: (thread: string) => boolean,
): boolean {
  const take = r
    .prepare(
      `SELECT k.version, k.how, v.offered FROM vault_takes k
       JOIN vault_versions v ON v.item_id = k.item_id AND v.version = k.version
       WHERE k.source = ? AND k.item_id = ?`,
    )
    .get([source, item]);
  if (take === undefined) return false;
  const how = take['offered'] === null ? take['how'] : 'offered';
  return showsHistoricalChip(r, item, Number(take['version']), how, source, shows);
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
  // A confirmed repeat remains evidence after a replacement. A copy of a pending take is not.
  if (how === 'same' && source !== null) {
    const confirmed = r
      .prepare(
        `SELECT 1 FROM vault_takes k JOIN vault_versions v ON v.item_id = k.item_id AND v.version = k.version
         JOIN vault_items i ON i.id = k.item_id
         WHERE k.source = ? AND k.item_id = ? AND k.version = ? AND k.how = 'same'
           AND v.version <= i.version AND v.offered IS NULL AND v.held_by IS NULL AND NOT EXISTS (
             SELECT 1 FROM vault_takes p WHERE p.item_id = k.item_id AND p.version = k.version
               AND p.how = 'pending')`,
      )
      .get([source, item, version]);
    if (confirmed !== undefined) return true;
  }
  // Put Back promotes a repeat and moves source_thread. The original save still names its own
  // talk. Check both, including every possible original if a version number was reused.
  const versions = r
    .prepare(
      `SELECT v.version, v.source_thread, h.id AS thread, e.seq, original.id AS original
       FROM vault_versions v LEFT JOIN threads h ON h.id = v.source_thread
       LEFT JOIN events e ON e.type = 'vault.saved' AND json_extract(e.payload, '$.chip.item') = v.item_id
         AND json_extract(e.payload, '$.version') = v.version AND json_extract(e.payload, '$.how') <> 'same'
       LEFT JOIN threads original ON original.id = e.thread_id
       WHERE v.item_id = ? AND v.version <= ? ORDER BY v.version`,
    )
    .all([item, version]);
  const named = versions.at(-1);
  if (named?.['version'] !== version) return false;
  const onlyNamed = how === undefined && named['source_thread'] !== '';
  if (!onlyNamed && new Set(versions.map((v) => v['version'])).size !== version) return false;
  return versions.every((v) => {
    if (onlyNamed && v['version'] !== version) return true;
    const thread = v['thread'];
    const original = v['original'];
    if (v['source_thread'] !== '' && !(typeof thread === 'string' && shows(thread))) return false;
    if (v['seq'] === null) return v['source_thread'] === '';
    return typeof original === 'string' && shows(original);
  });
}
