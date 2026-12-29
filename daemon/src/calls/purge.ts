import type { RowPlace } from '../memory/purge/rows.ts';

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
    // Without it the next call asks again who is calling and where they are reached.
    ...{ name: 'call_callbacks.name call_callbacks.number', table: 'call_callbacks', kind: 'call' },
    ...{ ids: 'clb:', key: 'x.state', at: 'x.created_at', title: "'Your number for calls'" },
    ...{ says: "x.name || ' ' || x.number", isValue: true },
    remove: 'DELETE FROM call_callbacks WHERE state = :key',
  },
];
