import type { RowPlace } from '../memory/purge/rows.ts';

const REFS = '(SELECT value FROM json_each(?1))';

/**
 * What a purge takes out of the meetings. The whole of one goes with its talk, or when the owner deletes it. The Mac that
 * still listens then finds it gone, and ends too.
 */
export const meetingRows: RowPlace[] = [
  {
    ...{ name: 'meetings.title meetings.notes', table: 'meetings', kind: 'meeting', ids: 'mtg_' },
    ...{ key: 'x.id', at: 'x.created_at', title: "'Meeting'" },
    ...{ says: "x.title || ' ' || ifnull(json_extract(x.notes, '$.summary'), '')" },
    goes: `SELECT id AS ref FROM meetings WHERE thread_id IN ${REFS}`,
    // Its lines go with it: they hang on its row.
    remove: 'DELETE FROM meetings WHERE id = :key',
  },
  {
    ...{ name: 'meeting_lines.text', table: 'meeting_lines', kind: 'meeting', ids: 'mtl:' },
    ...{
      key: "x.meeting_id || ':' || x.n",
      at: 'x.created_at',
      title: "'A line of a meeting'",
      says: 'x.text',
    },
    remove: "DELETE FROM meeting_lines WHERE meeting_id || ':' || n = :key",
  },
];
