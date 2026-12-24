import { XinuError } from '../../errors.ts';
import { wordsOnly } from '../files/parts.ts';
import type { Operation, Tool } from '../types.ts';
import { cardKinds } from './kinds.ts';

/**
 * Shows something in this conversation. The card is the bot's, in its thread and with its labels (rule 27). It is made
 * once every module has registered its kinds, and is the same for every bot.
 */
export function sendCardTool(): Tool {
  const all = new Map(cardKinds());
  const operations = [...all].map(([op, kind]): [string, Operation] => [
    op,
    {
      ...{ schema: kind.schema, effect: kind.effect ?? 'internal_write' },
      labels: { readsPrivate: false, returnsUntrusted: false },
      ...('notYet' in kind ? { notYet: op } : {}),
    },
  ]);
  return {
    name: 'send_card',
    description: [
      'Show a card in this conversation: a file you made, the progress of long work (give its cardId to update it), and so on.',
      ...[...all.values()].flatMap((k) => k.says ?? []),
    ].join(' '),
    load: 'always',
    operations: Object.fromEntries(operations),
    notYet: Object.fromEntries([...all].flatMap(([op, k]) => ('notYet' in k ? [[op, k.notYet]] : []))),
    run(op, args, ctx) {
      const kind = all.get(op);
      if (kind === undefined || 'notYet' in kind)
        return Promise.reject(new XinuError('unsupported', `there is no card ${op}`));
      // The executor has held them against the schema of this kind.
      return kind.run(args as never, ctx);
    },
    facts: (_, args) => Promise.resolve(wordsOnly(args)),
    summary: () => 'Showing you a card',
  };
}
