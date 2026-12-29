import type { Spawn, SpawnArgs } from '../../bots/delegation/spawn.ts';
import { wordsOnly } from '../files/parts.ts';
import type { Tool } from '../types.ts';

const TEXT = { type: 'string', pattern: '\\S' };
const CHILD = { childRunId: { type: 'string' } };
const object = (properties: Record<string, object>, required: string[]) => ({
  ...{ type: 'object', properties: properties as never, required, additionalProperties: false },
});
const SUMMARY: Readonly<Record<string, string>> = {
  spawn: 'Starting work on the side',
  check: 'Looking at work on the side',
  message: 'Adding something to work on the side',
  stop: 'Stopping work on the side',
};

/** Work goes on in a run of its own, so that the talk is free for the next question. */
export function spawnTaskTool(spawn: () => Spawn): Tool {
  return {
    name: 'spawn_task',
    description:
      'Delegate longer work or use task.handoff. Only instructions are shared. Sensitive data needs consent. Limit tools by name or tool.operation. Announce and end. Results arrive automatically.',
    load: 'always',
    operations: {
      spawn: {
        schema: object(
          {
            title: { ...TEXT, maxLength: 120 },
            instructions: { ...TEXT, maxLength: 4_000 },
            tools: { type: 'array', minItems: 1, maxItems: 40, items: { ...TEXT, maxLength: 120 } },
            bot: TEXT,
            tier: { type: 'string', enum: ['background', 'primary', 'strong'] },
            deadlineSeconds: { type: 'integer', minimum: 30, maximum: 3_600 },
          },
          ['title', 'instructions', 'tools'],
        ),
        ...{ effect: 'internal_write', deletes: false, labels: 'per_result' },
      },
      check: { schema: object(CHILD, ['childRunId']), effect: 'read', labels: 'per_result' },
      message: {
        schema: object({ ...CHILD, text: { ...TEXT, maxLength: 2_000 } }, ['childRunId', 'text']),
        ...{ effect: 'internal_write', deletes: false, labels: 'per_result' },
      },
      stop: {
        schema: object(CHILD, ['childRunId']),
        effect: 'internal_write',
        deletes: false,
        labels: 'per_result',
      },
    },
    async facts(op, args, ctx) {
      if (op === 'spawn') return spawn().facts(args as SpawnArgs, ctx);
      if (op === 'message') return spawn().messageFacts(args as { childRunId: string; text: string }, ctx);
      return wordsOnly(args);
    },
    async run(op, args, ctx) {
      if (op === 'spawn') return spawn().begin(args as SpawnArgs, ctx);
      const a = args as { childRunId: string; text: string };
      if (op === 'message') return spawn().message(a, ctx);
      return op === 'stop' ? spawn().stop(a.childRunId, ctx) : spawn().check(a.childRunId, ctx);
    },
    summary: (op) => SUMMARY[op] ?? 'Working on the side',
  };
}
