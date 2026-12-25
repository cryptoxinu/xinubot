import type { Consult, ConsultArgs } from '../../bots/delegation/consult.ts';
import type { Tool } from '../types.ts';

const TEXT = { type: 'string', pattern: '\\S' };

/** One bot asks another one and waits for its answer. The bot that is asked can only read. */
export function consultBotTool(consult: () => Consult): Tool {
  return {
    name: 'consult_bot',
    description:
      "Ask another bot and wait. It sees only question and disclose; sensitive things need the owner's yes. When dated facts differ, use the newer and say so.",
    load: 'always',
    operations: {
      consult: {
        schema: {
          type: 'object',
          properties: {
            bot: TEXT,
            question: { ...TEXT, maxLength: 2_000 },
            disclose: { type: 'array', maxItems: 5, items: { ...TEXT, maxLength: 1_000 } },
            timeoutSeconds: { type: 'integer', minimum: 10, maximum: 300 },
          },
          required: ['bot', 'question'],
          additionalProperties: false,
        },
        ...{ effect: 'read', labels: 'per_result', waits: true },
        // An answer has its own end; this only keeps the executor from cutting it a second time.
        maxChars: 20_000,
      },
    },
    facts: (_, args, ctx) => consult().facts(args as ConsultArgs, ctx),
    run: (_, args, ctx) => consult().begin(args as ConsultArgs, ctx),
    resume: (_, args, ctx, end) => consult().end(args as ConsultArgs, ctx, end),
    summary: () => 'Asking another bot',
  };
}
