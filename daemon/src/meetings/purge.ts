import type { RowPlace } from '../memory/purge/rows.ts';

/** In SQL: what a bot has said in the runs that read these meetings or wrote their notes. It repeats what was decided. */
export const SAID_OF_MEETINGS = `SELECT m.id AS ref FROM meeting_runs o JOIN messages m ON m.run_id = o.run_id
  WHERE o.meeting_id IN (SELECT value FROM json_each(?1)) AND m.role = 'bot'`;

const REFS = '(SELECT value FROM json_each(?1))';

/**
 * What a purge takes out of the meetings. The whole of one goes with its talk, or when the owner deletes it. The Mac that
 * still listens then finds it gone, and ends too.
 */
export const meetingRows: RowPlace[] = [
  {
    ...{ name: 'meetings.title meetings.notes', table: 'meetings', kind: 'meeting', ids: 'mtg_' },
    ...{ key: 'x.id', at: 'x.created_at', title: "'Meeting'" },
    // Each on a line of its own, as each is looked for elsewhere.
    says: `x.title || char(10) || ifnull(json_extract(x.notes, '$.summary'), '') || char(10) || ifnull((SELECT
      group_concat(j.atom, char(10)) FROM json_tree(x.notes) j WHERE j.key = 'text'), '')`,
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
    // Gather the words before the cascade, so that the card can offer copies in files and other rows too.
    goes: `SELECT 'mtl:' || meeting_id || ':' || n AS ref FROM meeting_lines WHERE meeting_id IN ${REFS}`,
    remove: "DELETE FROM meeting_lines WHERE meeting_id || ':' || n = :key",
  },
];
