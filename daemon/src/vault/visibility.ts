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

/**
 * The talks of the items that were removed, as their last row in the audit log says it: nothing else is left of them. One
 * of which nobody knew the talk is not among them.
 */
export const removedTalks = (r: Reader): ReadonlyMap<string, string> =>
  new Map(
    r
      .prepare(
        `SELECT json_extract(body, '$.item') AS item, json_extract(body, '$.talk') AS talk FROM audit_log
         WHERE kind IN ('vault', 'purge') AND json_type(body, '$.talk') = 'text' ORDER BY n`,
      )
      .all()
      .map((x) => [String(x['item']), String(x['talk'])]),
  );
/** For the row of its removal. */
export const asRemoved = (talk: string | null): { talk?: string } => (talk === null ? {} : { talk });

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

/** A talk that was written down earlier. One that is gone since shows nothing. */
export const showsNoted = (r: Reader, talk: string, shows: (thread: string) => boolean): boolean =>
  talk === '' || (r.prepare('SELECT 1 FROM threads WHERE id = ?').get([talk]) !== undefined && shows(talk));

const SOURCE = "coalesce(json_extract(payload, '$.messageId'), json_extract(payload, '$.cardId'))";

/** Whether the chip of this event may be shown. One that does not say for whom its chip was is shown to nobody. */
export function showsVaultEvent(r: Reader, seq: number, shows: (thread: string) => boolean): boolean {
  const talk = r.prepare('SELECT vault_chip_thread FROM events WHERE seq = ?').get([seq])?.[
    'vault_chip_thread'
  ];
  return typeof talk === 'string' && showsNoted(r, talk, shows);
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
  const saves = r
    .prepare(
      `SELECT vault_chip_thread FROM events
       WHERE type = 'vault.saved' AND ${SOURCE} = ? AND json_extract(payload, '$.chip.item') = ?
         AND json_extract(payload, '$.version') = ?`,
    )
    .all([source, item, Number(take['version'])]);
  return (
    saves.length > 0 &&
    saves.every(({ vault_chip_thread: talk }) => typeof talk === 'string' && showsNoted(r, talk, shows))
  );
}
