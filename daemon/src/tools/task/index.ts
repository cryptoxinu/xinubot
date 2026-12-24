import type { Handoff, HandoffArgs } from '../../bots/delegation/handoff.ts';
import type { OwnTasks, TaskChange, TaskFilter } from '../../bots/delegation/own-tasks.ts';
import { wordsOnly } from '../files/parts.ts';
import type { Tool } from '../types.ts';

const TEXT = { type: 'string', pattern: '\\S' };
const TITLE = { ...TEXT, maxLength: 120 };
const BODY = { ...TEXT, maxLength: 4_000 };
/** One list for both uses, as each request pays for it. That nobody can write `claimed` is checked in code. */
const STATE = { type: 'string', enum: ['open', 'claimed', 'done', 'cancelled'] };
const object = (properties: Record<string, object>, required: string[]) => ({
  ...{ type: 'object', properties: properties as never, required, additionalProperties: false },
});
const SUMMARY: Readonly<Record<string, string>> = {
  list: 'Looking at the open tasks',
  create: 'Noting a task',
  update: 'Updating a task',
  handoff: 'Handing work to another bot',
};

export interface TaskToolParts {
  own: () => OwnTasks;
  handoff: () => Handoff;
  /** Whether a run was begun for this step. */
  isDone: (stepId: string) => boolean;
}

/** What is still to be done, and work that another bot goes on with. */
export function taskTool(o: TaskToolParts): Tool {
  return {
    name: 'task',
    description:
      'Things to do. handoff: another bot does it and reports. forwardMessageId (or "last"): the owner\'s own message, which may change space unasked.',
    load: 'always',
    operations: {
      list: {
        schema: object(
          {
            state: STATE,
            mine: { type: 'boolean' },
            limit: { type: 'integer', minimum: 1, maximum: 50 },
          },
          [],
        ),
        ...{ effect: 'read', labels: 'per_result' },
      },
      create: {
        schema: object({ title: TITLE, body: BODY }, ['title', 'body']),
        ...{ effect: 'internal_write', labels: 'per_result' },
      },
      update: {
        schema: object(
          {
            taskId: TEXT,
            state: STATE,
            note: { ...TEXT, maxLength: 1_000 },
          },
          ['taskId'],
        ),
        ...{ effect: 'internal_write', labels: 'per_result' },
      },
      handoff: {
        schema: object(
          {
            ...{ bot: TEXT, title: TITLE, body: BODY, taskId: TEXT, forwardMessageId: TEXT, space: TEXT },
            budgetMicro: { type: 'integer', minimum: 1 },
          },
          ['bot'],
        ),
        ...{ effect: 'internal_write', labels: 'per_result' },
      },
    },
    facts: (op, args, ctx) =>
      Promise.try(() => (op === 'handoff' ? o.handoff().facts(args as HandoffArgs, ctx) : wordsOnly(args))),
    async run(op, args, ctx) {
      if (op === 'handoff') return o.handoff().run(args as HandoffArgs, ctx);
      if (op === 'create') return o.own().create(args as { title: string; body: string }, ctx);
      if (op === 'update') return o.own().update(args as TaskChange, ctx);
      return o.own().list(args as TaskFilter, ctx);
    },
    lookup: (op, action) =>
      Promise.resolve(op === 'handoff' && o.isDone(action.stepId) ? 'applied' : 'not_applied'),
    summary: (op) => SUMMARY[op] ?? 'Looking at the tasks',
  };
}
