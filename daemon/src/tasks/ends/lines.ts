import type { RuleRow } from '../plan-types.ts';
import type { TaskRule } from '../schema/types.ts';

const MOST = 160;
const quoted = (words: string): string => {
  const said = words
    .replace(/\s+/gu, ' ')
    .replace(/[\s.!]+$/u, '')
    .trim();
  return `"${said.length <= MOST ? said : `${said.slice(0, MOST - 1)}…`}"`;
};
export interface RuleLine {
  state: RuleRow['state'];
  text: string;
  /** The rules that the line stands for: a line of kept ones opens them. */
  rules: string[];
}
/** The lines on the rules at the end of a run (rule 32). Code alone writes them; no text of a model is in them. */
export function ruleLines(rules: readonly TaskRule[], rows: readonly RuleRow[]): RuleLine[] {
  const at = (state: RuleRow['state']): { rule: TaskRule; by?: string }[] =>
    rules.flatMap((rule) => {
      // A rule that nobody looked at is not checked, whatever the reason.
      const row = rows.find((r) => r.id === rule.id) ?? { id: rule.id, state: 'not_checked' as const };
      return row.state === state ? [{ rule, ...(row.by === undefined ? {} : { by: row.by }) }] : [];
    });
  const kept = at('kept').map(({ rule }) => rule.id);
  const [n, own] = [kept.length, kept.length === 1 ? 'rule' : `${kept.length} rules`];
  return [
    ...at('broken').map(({ rule, by }): RuleLine => ({
      ...{ state: 'broken', rules: [rule.id] },
      text: `Not kept: ${quoted(rule.words)}${by === undefined ? '' : `, by ${by}`}.`,
    })),
    ...at('not_checked').map(({ rule, by }): RuleLine => ({
      ...{ state: 'not_checked', rules: [rule.id] },
      text: `Not checked by code: ${quoted(rule.words)}${by === undefined ? '' : ` (${by})`}.`,
    })),
    ...(n === 0 ? [] : [{ state: 'kept' as const, text: `Your ${own} kept`, rules: kept }]),
  ];
}
