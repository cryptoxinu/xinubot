import { XinuError } from '../../errors.ts';
import type { Day } from '../../memory/dates.ts';
import { TASK_OVER } from '../../scheduler/forms.ts';
import { airportIn } from '../inputs/airports.ts';
import type { InputValue } from '../inputs/resolve.ts';
import { valueIn } from '../inputs/values.ts';
import type { TaskInput, TaskJson } from '../schema/types.ts';

/** `changed`: the same for the owner of a routine that worked until its task was changed. */
const refuse = (what: string, field: string, more: { reason?: string; changed?: string } = {}): never => {
  throw new XinuError('invalid_argument', what, { field, ...more });
};
/** Words that are the value themselves, as nobody can say of a name that it is none. */
const AS_SAID: ReadonlySet<TaskInput['type']> = new Set(['text', 'place', 'person']);

function valueOf(i: TaskInput, words: string, today: Day): string {
  const field = `task.inputs.${i.name}`;
  const said = words.trim();
  if (said === '') return refuse(`nothing is said for "${i.name}"`, field);
  if (AS_SAID.has(i.type)) return said;
  const value = valueIn(i, said, today) ?? (i.type === 'airport' ? airportIn(said) : null);
  if (value === null)
    return refuse(`what is said for "${i.name}" gives no ${i.type}`, field, {
      changed: `“${i.name}” is asked for in another way now.`,
    });
  const last = i.type === 'date' || i.type === 'days' ? /(\d{4}-\d\d-\d\d)$/u.exec(value)?.[1] : undefined;
  return last !== undefined && last < today
    ? refuse(`"${i.name}" is over`, field, { reason: TASK_OVER })
    : value;
}

/**
 * What a routine says for the inputs of its task, read as the owner's own words would be (rule 41). `today`: the day of
 * this firing, so that "next weekend" is the next one each time. It throws for an input that the task does not have, for
 * words that give no value, and when something is left open that nobody will be there to ask for.
 */
export function givenInputs(
  task: Pick<TaskJson, 'inputs'>,
  given: Readonly<Record<string, string>>,
  today: Day,
): InputValue[] {
  const strange = Object.keys(given).find((name) => !task.inputs.some((i) => i.name === name));
  if (strange !== undefined)
    refuse(`this task has no input "${strange}"`, `task.inputs.${strange}`, {
      changed: `It does not ask for “${strange}” any more.`,
    });
  return task.inputs.flatMap((i): InputValue[] => {
    const words = Object.hasOwn(given, i.name) ? given[i.name] : undefined;
    if (words !== undefined) return [{ name: i.name, value: valueOf(i, words, today), from: 'answer' }];
    if (i.required && i.assume === undefined)
      refuse(`say what "${i.name}" is each time, for nobody is there to be asked`, `task.inputs.${i.name}`, {
        changed: `It asks for “${i.name}” now, and this routine says nothing for it.`,
      });
    return [];
  });
}
