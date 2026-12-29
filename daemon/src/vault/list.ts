import type {
  VaultEnvelope,
  VaultFieldName,
  VaultFieldShown,
  VaultHint,
  VaultItem,
  VaultItemAnswer,
  VaultKind,
  VaultSignedScope,
} from '@xinu/proto';
import type { Row, SqlDriver } from '../store/index.ts';
import { choiceOf, scopeOf } from './choice.ts';
import { noItem } from './items.ts';
import { usesOf } from './use/log.ts';
import { VERSION_TALK, showsVault } from './visibility.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

const parsed = <T>(v: unknown): T => JSON.parse(String(v)) as T;

const signedScope = (text: unknown): VaultSignedScope => parsed<VaultSignedScope>(text);

/** An item with its fields. A secret one has its name alone. */
function record(r: Reader, row: Row, shows: (threadId: string) => boolean): VaultItemAnswer {
  const plain = parsed<Record<string, string>>(row['plain']);
  const fields = parsed<VaultFieldName[]>(row['fields']).map(({ name, secret }): VaultFieldShown => {
    const value = secret ? undefined : plain[name];
    return { name, secret, ...(value === undefined ? {} : { value }) };
  });
  const { uses, log } = usesOf(r, String(row['id']), shows);
  const item: VaultItem = {
    ...{ id: String(row['id']), space: String(row['space']), kind: row['kind'] as VaultKind },
    title: String(row['title']),
    ...(row['person'] === null ? {} : { person: String(row['person']) }),
    ...{ hint: parsed<VaultHint>(row['hint']), fields, ...scopeOf(row) },
    ...{ version: Number(row['version']), choice: choiceOf(r, row) },
    ...{ count: Number(row['choice_count']), isProvisional: row['state'] === 'provisional' },
    ...(row['choice_state'] === 'closing' ? { closing: true } : {}),
    ...(row['signed_scope'] === null ? {} : { lastSigned: signedScope(row['signed_scope']) }),
    ...{ uses, ...(log[0] === undefined ? {} : { lastUse: log[0] }) },
    ...{ createdAt: Number(row['created_at']), updatedAt: Number(row['updated_at']) },
  };
  return { item, log };
}

const ITEMS = `SELECT i.*, v.fields, ${VERSION_TALK} AS talk FROM vault_items i
  JOIN vault_versions v ON v.item_id = i.id AND v.version = i.version WHERE i.state <> 'removed'`;

/** What this device may know of, the title first in each kind. `shows`: whether it sees the thread. */
export function listItems(r: Reader, shows: (threadId: string) => boolean): VaultItem[] {
  return r
    .prepare(`${ITEMS} ORDER BY i.kind, i.title COLLATE NOCASE, i.id`)
    .all()
    .filter((row) => showsVault(row['talk'], shows))
    .map((row) => record(r, row, shows).item);
}

/** With what bots did with it. */
export function readItem(r: Reader, item: string, shows: (threadId: string) => boolean): VaultItemAnswer {
  const row = r.prepare(`${ITEMS} AND i.id = ?`).get([item]);
  if (row === undefined) throw noItem();
  return record(r, row, shows);
}

/** When the version in force came into the vault. */
export const sinceVersion = (r: Reader, item: string): number =>
  Number(
    r
      .prepare(
        `SELECT v.created_at FROM vault_items i JOIN vault_versions v ON v.item_id = i.id AND v.version = i.version
         WHERE i.id = ?`,
      )
      .get([item])?.['created_at'],
  );

/** The version in force, as the owner's device opens it. */
export function envelopeOf(r: Reader, item: string): VaultEnvelope {
  const row = r
    .prepare(
      `SELECT v.envelope FROM vault_items i JOIN vault_versions v ON v.item_id = i.id AND v.version = i.version
       WHERE i.id = ? AND i.state <> 'removed'`,
    )
    .get([item]);
  if (row === undefined) throw noItem();
  return parsed(row['envelope']);
}
