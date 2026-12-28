import type { RowPlace } from '../memory/purge/rows.ts';

const REFS = '(SELECT value FROM json_each(?1))';

/** What waited for the owner goes with the message that it came from, and so does the line about it on "Who tried". */
export const lockRows: readonly RowPlace[] = [
  {
    ...{ name: 'held_requests.who held_requests.address held_requests.blocks', table: 'held_requests' },
    ...{ kind: 'message', ids: 'hld_', key: 'x.id', at: 'x.created_at', title: "'What waited for you'" },
    says: "(SELECT group_concat(j.value ->> 'text', char(10)) FROM json_each(x.blocks) j)",
    goes: `SELECT id AS ref FROM held_requests WHERE source_message IN ${REFS}`,
    remove: 'DELETE FROM held_requests WHERE id = :key',
  },
  {
    ...{ name: 'owner_attempts.who owner_attempts.address owner_attempts.asked', table: 'owner_attempts' },
    ...{ kind: 'log', ids: 'try_', key: 'x.id', at: 'x.created_at', title: "'A line of “Who tried”'" },
    says: 'x.asked',
    goes: `SELECT a.id AS ref FROM owner_attempts a JOIN held_requests h ON h.id = a.held_id
             WHERE h.source_message IN ${REFS} OR h.id IN ${REFS}`,
    remove: 'DELETE FROM owner_attempts WHERE id = :key',
  },
];
