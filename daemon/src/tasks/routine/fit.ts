import type { HomeView } from '../../bots/home-repo.ts';
import { type Audience, audienceOfAutomation } from '../../engine/automation-visibility.ts';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { dayIn } from '../../memory/dates.ts';
import type { TaskAutomation } from '../../scheduler/forms.ts';
import type { Tool } from '../../tools/types.ts';
import type { InputValue } from '../inputs/resolve.ts';
import type { TaskJson } from '../schema/types.ts';
import { spaceOf, taskAt } from '../teach/files.ts';
import { type Class, classOf } from './class.ts';
import { givenInputs } from './given.ts';
import { requireRights } from './rights.ts';

/** A task as a routine of its bot may run it now. */
export interface Fits extends Class {
  task: TaskJson;
  space: string;
  inputs: InputValue[];
}
/**
 * Whether this automation may run the task that it names as `view` has it, and in which form. It is asked when it is made,
 * when it is put in force and at each firing. Null: the bot has no such task. It throws where the automation asks for
 * something that the task does not have. `audience`: who will read its cards, where a talk is about to change that.
 */
export function fits(
  r: Reader,
  o: {
    view: HomeView | null;
    bot: string;
    now: number;
    tools: readonly Tool[];
    audience?: Audience | undefined;
  },
  a: TaskAutomation,
): Fits | null {
  const task = taskAt(o.view, o.bot, a.task.name);
  if (task === null) return null;
  const space = spaceOf(o.view, o.bot, a.task.name);
  if (space !== a.delivery.space)
    throw new XinuError('invalid_argument', 'this task is of another space', {
      ...{ field: 'delivery.space', changed: 'It is in your other space now.' },
    });
  requireRights(task, a.tools, o.tools);
  const inputs = givenInputs(task, a.task.inputs, dayIn(o.now, ownerZone(r)));
  const has = { hasInputs: inputs.length > 0, hasTools: a.tools.length > 0 };
  const audience = o.audience ?? audienceOfAutomation(r, { bot: o.bot, slug: a.slug });
  return { task, space, inputs, ...classOf(r, task, { bot: o.bot, space, audience, ...has }) };
}
