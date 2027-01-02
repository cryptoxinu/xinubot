import type { RowPlace } from '../memory/purge/rows.ts';

const REFS = '(SELECT value FROM json_each(?1))';

/**
 * What the owner asked for, the names that were found and the one they chose. It goes with its conversation, its card or
 * the message that asked, also while this module is off (L47, rule 33).
 */
export const foundRows: RowPlace[] = [
  {
    ...{ name: 'find_picks.request find_picks.words find_picks.candidates find_picks.picked' },
    ...{
      table: 'find_picks',
      kind: 'search',
      ids: 'fpk_',
      key: 'x.id',
      at: 'x.created_at',
      says: 'x.request',
    },
    goes: `SELECT id AS ref FROM find_picks WHERE thread_id IN ${REFS} OR card_id IN ${REFS}
      OR run_id IN (SELECT run_id FROM messages WHERE id IN ${REFS})`,
    remove: 'DELETE FROM find_picks WHERE id = :key',
  },
];
