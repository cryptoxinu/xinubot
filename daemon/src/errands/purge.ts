import type { RowPlace } from '../memory/purge/rows.ts';

const KIND = 'errand';
/**
 * What a purge takes out of the forms. The key of the request stays, and the digest of the address does too, so that the
 * same one is known again and is not sent twice by mistake, also when the form asks one more question by then (L46, rule 2).
 * Both are made with a key that is not in this store, so nobody who has a copy of it can try addresses against them.
 */
export const errandRows: RowPlace[] = [
  {
    name:
      'errands.address errands.purpose errands.for_id errands.origin errands.proposed_by errands.plan ' +
      'errands.record errands.outcome errands.reference errands.proof',
    ...{ table: 'errands', kind: KIND, ids: 'ern_', key: 'x.id', at: 'x.created_at' },
    ...{ title: "'Web form'", says: 'x.purpose' },
    // With the run, the message or the card that it was asked for in.
    goes: `SELECT e.id AS ref FROM errands e WHERE e.run_id IN (SELECT value FROM json_each(?1))
             OR json_extract(e.by, '$.message') IN (SELECT value FROM json_each(?1))
             OR e.card_id IN (SELECT value FROM json_each(?1))`,
    within: (row) => {
      const { before, after } = JSON.parse(String(row['proof'])) as { before?: string; after?: string };
      return [before, after].flatMap((x) => (x === undefined ? [] : [x]));
    },
    remove(t, keys) {
      const lines = t.prepare('DELETE FROM errand_lines WHERE errand_id = ?');
      // What became of each release stays, without the digests of what was typed.
      const releases = t.prepare(
        `UPDATE errand_releases SET fields = (SELECT json_group_object(key, '') FROM json_each(fields))
         WHERE errand_id = ?`,
      );
      // Nobody is asked to sign for a form that is forgotten.
      const offer = t.prepare(
        `UPDATE mandate_drafts SET state = 'lapsed'
         WHERE state = 'open' AND id = (SELECT pending_id FROM errands WHERE id = ?)`,
      );
      const row = t.prepare(
        `UPDATE errands SET address = '', origin = '', purpose = '', for_id = NULL, by = iif(by IS NULL, NULL, '{}'),
           proposed_by = NULL, plan = '{"pages":[],"more":[],"lines":[],"files":[],"classed":[],"submit":false,"isWhole":true,"at":1,"limit":{"microUsd":0,"until":0}}', record = NULL,
           outcome = NULL, reference = NULL, proof = '{}', follow_up_due = NULL, pending_id = NULL,
           state = iif(state IN ('proposed', 'planning', 'waiting_owner', 'running', 'puzzle'), 'closed', state)
         WHERE id = ?`,
      );
      for (const id of keys) {
        lines.run([id]);
        releases.run([id]);
        offer.run([id]);
        row.run([id]);
      }
    },
  },
  {
    ...{
      name: 'errand_lines.label errand_lines.value errand_lines.source',
      table: 'errand_lines',
      title: "'A field in a web form'",
      kind: KIND,
      ids: 'erl:',
    },
    ...{ key: "x.errand_id || ':' || x.rev || ':' || x.field", at: 'x.created_at', says: 'x.value' },
    remove: "DELETE FROM errand_lines WHERE errand_id || ':' || rev || ':' || field = :key",
  },
];
