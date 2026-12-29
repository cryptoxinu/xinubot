import type { RowPlace } from '../memory/purge/rows.ts';

const REFS = '(SELECT value FROM json_each(?1))';

/** A line of "Who tried" goes with the message that it is about. */
export const triedRows: readonly RowPlace[] = [
  {
    ...{ name: 'owner_attempts.who owner_attempts.address owner_attempts.asked', table: 'owner_attempts' },
    ...{ kind: 'log', ids: 'try_', key: 'x.id', at: 'x.created_at', title: "'A line of “Who tried”'" },
    says: 'x.asked',
    goes: `SELECT id AS ref FROM owner_attempts WHERE message_id IN ${REFS}`,
    remove: 'DELETE FROM owner_attempts WHERE id = :key',
  },
];
