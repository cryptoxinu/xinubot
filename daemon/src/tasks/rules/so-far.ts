import { type StepRow, WHY_NOT } from '../plan-types.ts';
import type { TaskJson } from '../schema/types.ts';
import { stepIds } from '../teach/keep-parts.ts';
import { isSeen } from './order.ts';
import type { Reached } from './progress.ts';

/** So many numbers and rows of numbers stand in one place. What is left out is said. */
const MOST_PARTS = 12;
/** "1 to 4, 6": three and more that follow each other are said as one. */
export function numbersOf(ns: readonly number[]): string {
  const rows: number[][] = [];
  for (const n of ns) {
    const last = rows.at(-1);
    if (last?.at(-1) === n - 1) last.push(n);
    else rows.push([n]);
  }
  const parts = rows.flatMap((x) => (x.length > 2 ? [`${x[0] ?? ''} to ${x.at(-1) ?? ''}`] : x.map(String)));
  const more = parts.length - MOST_PARTS;
  return more > 0 ? `${parts.slice(0, MOST_PARTS).join(', ')} and ${more} more` : parts.join(', ');
}

/** The steps that are over, by the record and not by what a model wrote down. */
function overIn({ steps }: Pick<TaskJson, 'steps'>, { steps: over }: Reached): string[] {
  const ids = stepIds(steps);
  const at = (state: StepRow['state']): string => {
    const found = steps.flatMap(({ n }, i) => {
      const row = over.find((x) => x.id === ids[i] && x.state === state);
      return row === undefined ? [] : [{ n, why: row.why }];
    });
    return [...Map.groupBy(found, (x) => x.why)]
      .map(([why, of]) => {
        const ns = numbersOf(of.map((x) => x.n));
        return why === undefined ? ns : `${ns} (${WHY_NOT[why]})`;
      })
      .join(', ');
  };
  const parts = [
    ['done', at('done')],
    ['tried and not possible', at('closed')],
    ['perhaps done, nobody knows', at('unknown')],
  ] as const;
  return parts.flatMap(([what, ns]) => (ns === '' ? [] : [`${what}: ${ns}`]));
}
/** Where the steps are when a later stretch of the work begins. Null: none is over. */
export function soFar(task: Pick<TaskJson, 'steps'>, reached: Reached): string | null {
  const said = overIn(task, reached);
  return said.length === 0 ? null : `Steps so far, by the record: ${said.join('; ')}.`;
}
/**
 * Where the work stands after a call, which code puts behind its result (R-376, point 2): numbers of steps and reasons
 * of the closed list, and no word of anybody. Null: no step is over yet.
 */
export function standing(
  task: Pick<TaskJson, 'steps' | 'sources' | 'exact' | 'rules'>,
  reached: Reached,
): string | null {
  const said = overIn(task, reached);
  if (said.length === 0) return null;
  const ids = stepIds(task.steps);
  const open = task.steps.filter((s, i) => isSeen(task, s) && !reached.steps.some((x) => x.id === ids[i]));
  return `${[...said, ...(open.length === 0 ? [] : [`still open: ${numbersOf(open.map((s) => s.n))}`])].join('; ')}.`;
}
