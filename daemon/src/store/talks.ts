import type { Json } from '@xinu/proto';
import type { SqlDriver } from './driver.ts';
import type { Tx } from './index.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/*
 * Of which conversation something is, for whoever cleans its words (`Tx.clean`). Null: it is of none, or that is gone.
 */
const threadIn = (r: Reader, table: 'runs' | 'messages', id: string | null | undefined): string | null => {
  if (id === null || id === undefined) return null;
  const row = r.prepare(`SELECT thread_id FROM ${table} WHERE id = ?`).get([id]);
  return typeof row?.['thread_id'] === 'string' ? row['thread_id'] : null;
};
export const threadOfRun = (r: Reader, id: string | null | undefined): string | null =>
  threadIn(r, 'runs', id);
export const threadOfMessage = (r: Reader, id: string | null | undefined): string | null =>
  threadIn(r, 'messages', id);
/** Whether a value says what the vault has taken out of this conversation, beside what goes out of any text. */
export const saysWithheld = (t: Pick<Tx, 'cleanJson'>, value: Json, thread: string | null): boolean =>
  thread !== null && JSON.stringify(t.cleanJson(value, thread)) !== JSON.stringify(t.cleanJson(value, null));
