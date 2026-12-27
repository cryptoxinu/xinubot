import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Row, Tx } from '../store/index.ts';

/** The columns of `policy_items` or of `denials`. */
type RuleRow = Record<string, string | number | null>;
export interface RuleChange {
  kind: string;
  key: string;
  /** The row that it replaced. */
  before: RuleRow | null;
  after: Json | null;
  deviceId: string;
  loosens: boolean;
}
const TABLES = {
  policy_items: ['id', 'kind', 'key', 'value', 'state', 'confirmed_by', 'signature', 'seq', 'created_at'],
  denials: ['id', 'tool', 'operation', 'subject', 'bot', 'reason', 'created_at'],
} as const;
const tableOf = (kind: string): keyof typeof TABLES => (kind === 'denial' ? 'denials' : 'policy_items');

/** The whole row that stands for this rule now. */
export function ruleRow(r: Reader, kind: string, key: string): RuleRow | null {
  const row =
    kind === 'denial'
      ? r.prepare('SELECT * FROM denials WHERE id = ?').get([key])
      : r
          .prepare(
            `SELECT * FROM policy_items WHERE kind = ? AND key = ? AND state = 'in_force'
             ORDER BY created_at DESC, rowid DESC LIMIT 1`,
          )
          .get([kind, key]);
  if (row === undefined) return null;
  return Object.fromEntries(
    TABLES[tableOf(kind)].map((c) => [c, (row[c] ?? null) as string | number | null]),
  );
}

/**
 * Writes down a change of a rule, before the row is touched. Whoever puts a rule in force or takes one away calls it in
 * the same transaction, so that "This was not me" can put back the very row that was there, with its signature.
 */
export function noteRule(
  t: Tx,
  c: { kind: string; key: string; after: Json | null; deviceId: string; loosens: boolean; at: number },
): void {
  const before = ruleRow(t, c.kind, c.key);
  t.prepare(
    `INSERT INTO rule_changes (kind, key, before, after, device_id, loosens, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[c.kind, c.key, before === null ? null : JSON.stringify(before)],
    ...[c.after === null ? null : JSON.stringify(c.after), c.deviceId, c.loosens ? 1 : 0, c.at],
  ]);
}

const changeOf = (x: Row): RuleChange => ({
  ...{ kind: String(x['kind']), key: String(x['key']), deviceId: String(x['device_id']) },
  before: x['before'] === null ? null : (JSON.parse(String(x['before'])) as RuleRow),
  after: x['after'] === null ? null : (JSON.parse(String(x['after'])) as Json),
  loosens: x['loosens'] === 1,
});
/** Of each rule that one of these devices has changed, all its changes, the oldest first. */
export function changesBy(r: Reader, devices: readonly string[]): RuleChange[][] {
  const rows = r
    .prepare(
      `SELECT * FROM rule_changes c WHERE EXISTS (
         SELECT 1 FROM rule_changes x WHERE x.kind = c.kind AND x.key = c.key
           AND x.device_id IN (SELECT value FROM json_each(?))) ORDER BY kind, key, n`,
    )
    .all([JSON.stringify(devices)])
    .map(changeOf);
  return [...Map.groupBy(rows, (c) => `${c.kind} ${c.key}`).values()];
}

/** Puts this row in the place of the one that stands and of what waits to be told, or takes the rule away. */
export function putRuleRow(t: Tx, kind: string, key: string, row: RuleRow | null): void {
  if (kind === 'denial') t.prepare('DELETE FROM denials WHERE id = ?').run([key]);
  else
    t.prepare(
      `DELETE FROM policy_items WHERE kind = ? AND key = ? AND (state = 'in_force' OR signature IS NOT NULL)`,
    ).run([kind, key]);
  if (row === null) return;
  const table = tableOf(kind);
  const columns = TABLES[table];
  t.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(
    columns.map((c) => row[c] ?? null),
  );
}
