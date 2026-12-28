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
  t.append({ type: 'vault.changed', payload: { chip, version }, ...(talk === '' ? {} : { threadId: talk }) });
}
