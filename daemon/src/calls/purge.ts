import type { RowPlace } from '../memory/purge/rows.ts';

const REFS = '(SELECT value FROM json_each(?1))';
/**
 * The rows of a call go with its sheet or its card, and with the chat that they stand in. They go with what was promised in
 * it too: the time of an appointment stands in the text, on the card and in the note to the owner as well.
 */
const withCall = (table: string, key: string, ids: string): string =>
  `SELECT '${ids}' || ${key} AS ref FROM ${table} WHERE call_id IN (
     SELECT call_id FROM call_talks WHERE 'cll:' || call_id IN ${REFS} OR 'clt:' || call_id IN ${REFS}
       OR 'cli:' || call_id IN ${REFS} OR run_id IN ${REFS}
       OR call_id IN (SELECT body ->> 'callId' FROM cards WHERE kind = 'call' AND id IN ${REFS})
       OR call_id IN (SELECT call_id FROM call_promises WHERE 'clp:' || id IN ${REFS}))`;

/**
 * What a purge takes out of the calls. That there was one, when and what it cost stays, and so does the wish of a number
 * not to be called again: it is kept as a digest and says nothing of whom the owner called.
 */
export const callRows: RowPlace[] = [
  {
    name: 'calls.request calls.sheet calls.authority calls.looked calls.note',
    ...{ table: 'calls', kind: 'call', ids: 'cll:', key: 'x.action_id', at: 'x.created_at' },
    ...{ title: "'Call to a business'", says: "json_extract(x.request, '$.asks')" },
    goes: `SELECT 'cll:' || c.action_id AS ref FROM calls c WHERE c.run_id IN (SELECT value FROM json_each(?1))
             OR c.card_id IN (SELECT value FROM json_each(?1))
             OR c.run_id IN (SELECT m.run_id FROM messages m WHERE m.id IN (SELECT value FROM json_each(?1)))`,
    remove(t, keys) {
      // What was not dialled yet never is. One that runs is ended by the dialler, which finds its words gone.
      const row = t.prepare(
        `UPDATE calls SET request = '{}', sheet = NULL, authority = NULL, looked = '[]', note = NULL,
           outcome = iif(state IN ('preparing', 'offered'), 'closed', outcome),
           state = iif(state IN ('preparing', 'offered'), 'closed', state)
         WHERE action_id = ?`,
      );
      for (const id of keys) row.run([id]);
    },
  },
  {
    ...{ name: 'call_talks.agreed call_talks.left_open', table: 'call_talks', kind: 'call', ids: 'clt:' },
    ...{ key: 'x.call_id', at: 'x.created_at', title: "'What was said in a call'" },
    goes: withCall('call_talks', 'call_id', 'clt:'),
    // With them goes the text, also of a call that runs. What is said in it afterwards is written nowhere.
    remove(t, keys) {
      for (const id of keys) {
        for (const table of ['call_lines', 'call_lines_now'])
          t.prepare(`DELETE FROM ${table} WHERE call_id = ?`).run([id]);
        t.prepare(
          `UPDATE call_talks SET agreed = '[]', left_open = '[]', is_kept = 0, owner = NULL, owner_by = NULL,
             needs = NULL, needs_until = NULL, waits = 0, ended_at = coalesce(ended_at, since, created_at)
           WHERE call_id = ?`,
        ).run([id]);
      }
    },
  },
  {
    ...{ name: 'call_lines.text', table: 'call_lines', kind: 'call', ids: 'cln:' },
    ...{ key: "x.call_id || ':' || x.n", at: 'x.at', title: "'A line of a call'", says: 'x.text' },
    goes: withCall('call_lines', "call_id || ':' || n", 'cln:'),
    remove: "DELETE FROM call_lines WHERE call_id || ':' || n = :key",
  },
  {
    ...{ name: 'call_lines_now.text', table: 'call_lines_now', kind: 'call', ids: 'clw:' },
    ...{ key: "x.call_id || ':' || x.n", at: 'x.at', title: "'A line of a call'", says: 'x.text' },
    goes: withCall('call_lines_now', "call_id || ':' || n", 'clw:'),
    remove: "DELETE FROM call_lines_now WHERE call_id || ':' || n = :key",
  },
  {
    ...{ name: 'call_ins.number call_ins.caller call_ins.note', table: 'call_ins', kind: 'call' },
    ...{ ids: 'cli:', key: 'x.call_id', at: 'x.created_at', title: "'Somebody called you'" },
    says: "coalesce(x.caller ->> '$.wants', x.note, '')",
    goes: withCall('call_ins', 'call_id', 'cli:'),
    remove: "UPDATE call_ins SET number = NULL, caller = '{}', note = NULL WHERE call_id = :key",
  },
  {
    // The appointment itself stands in the calendar. What it takes to undo it goes with the words.
    ...{ name: 'call_promises.what call_promises.event', table: 'call_promises', kind: 'call' },
    ...{
      ids: 'clp:',
      key: 'x.id',
      at: 'x.created_at',
      title:
        "iif(x.event IS NULL, 'Promised in a call', 'Promised in a call. The calendar keeps the appointment')",
      says: 'x.what',
    },
    goes: withCall('call_promises', 'id', 'clp:'),
    remove: 'DELETE FROM call_promises WHERE id = :key',
  },
  {
    // The number, the name and the limits of the phone service. Without them nothing is dialled and nobody is answered.
    ...{ name: 'call_sheets.sheet call_sheets.authority', table: 'call_sheets', kind: 'call' },
    ...{ ids: 'cls:', key: "x.kind || ':' || x.state", at: 'x.created_at' },
    ...{
      title: "'What you signed for calls'",
      says: "coalesce(x.sheet ->> '$.number', x.sheet ->> '$.name')",
    },
    remove: "DELETE FROM call_sheets WHERE kind || ':' || state = :key",
  },
  {
    // Without it the next call asks again who is calling and where they are reached.
    ...{ name: 'call_callbacks.name call_callbacks.number', table: 'call_callbacks', kind: 'call' },
    ...{ ids: 'clb:', key: 'x.state', at: 'x.created_at', title: "'Your number for calls'" },
    ...{ says: "x.name || ' ' || x.number", isValue: true },
    remove: 'DELETE FROM call_callbacks WHERE state = :key',
  },
];
