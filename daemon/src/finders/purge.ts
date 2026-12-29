import type { RowPlace } from '../memory/purge/rows.ts';

const REFS = '(SELECT value FROM json_each(?1))';
/** The addresses of a person who goes, as `trackers/purge.ts` reads them. */
const ADDRESSES = `SELECT lower(iif(a.type = 'object', ifnull(a.value ->> 'value', a.value ->> 'handle'), a.value))
  FROM entities p, json_each(p.handles) a WHERE p.id IN ${REFS}`;

/** What was noticed goes with its card, with the person that it is about, and by itself. Its history goes with it. */
export const findRows: RowPlace[] = [
  {
    name: 'apple_lists.snapshot apple_lists.pending',
    table: 'apple_lists',
    kind: 'apple_list',
    ids: 'apple:',
    key: 'x.device_id',
    at: 'x.created_at',
    says: 'x.snapshot',
    title: "'Reminders on your Mac'",
    remove: 'DELETE FROM apple_lists WHERE device_id=:key',
  },
  {
    ...{ name: 'finds.title finds.why finds.quote finds.fields finds.evidence finds.prepared' },
    ...{ table: 'finds', kind: 'find', ids: 'fnd_', key: 'x.id', at: 'x.created_at', says: 'x.title' },
    title: "'Something a bot noticed'",
    goes: `SELECT f.id AS ref FROM finds f WHERE f.card_id IN ${REFS}
             OR lower(f.fields ->> 'handle') IN (${ADDRESSES} AND p.space = f.space)
             OR EXISTS (SELECT 1 FROM json_each(f.fields, '$.handles') h
               WHERE lower(h.value) IN (${ADDRESSES} AND p.space = f.space))`,
    remove: 'DELETE FROM finds WHERE id = :key',
  },
];
