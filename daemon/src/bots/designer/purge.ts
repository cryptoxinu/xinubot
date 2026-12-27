import type { RowPlace } from '../../memory/purge/rows.ts';

const REFS = '(SELECT value FROM json_each(?1))';
const IS_ONE = "key GLOB 'bot_interview:*'";

/**
 * What a model has made of the owner's words for a bot that is not there yet. The words themselves stand in the talk, and
 * the interview knows only where. It goes with the message or the answer that it was made of; the owner is asked again.
 */
export const interviewRows: RowPlace[] = [
  {
    name: 'meta.value',
    table: `(SELECT rowid, substr(key, 15) AS id, created_at, value -> '$.values' AS value FROM meta
             WHERE ${IS_ONE} AND ifnull(value -> '$.values', '{}') <> '{}')`,
    ...{ kind: 'setting', ids: 'biv:', key: 'x.id', at: 'x.created_at' },
    ...{ title: "'A bot that is being worked out with you'" },
    shows: "(SELECT group_concat(v.value, '; ') FROM json_each(x.value) v)",
    goes: `SELECT 'biv:' || substr(m.key, 15) AS ref FROM meta m WHERE m.${IS_ONE}
             AND EXISTS (SELECT 1 FROM json_tree(m.value) j WHERE j.atom IN ${REFS})`,
    remove:
      "UPDATE meta SET value = json_set(value, '$.values', json('{}')) WHERE key = 'bot_interview:' || :key",
  },
];
