import type { Json } from '@xinu/proto';
import type { Store } from '../../store/index.ts';
import { facts } from '../files/parts.ts';
import { NONE } from '../labels.ts';
import type { Tool } from '../types.ts';
import { ownThreads } from '../session-search/index.ts';
import { wishesIn } from './rows.ts';

/** What was asked for and is not built yet. It shows this bot what its own conversations in this space asked for. */
export function wishTool(o: { store: () => Store; tools: () => readonly Tool[] }): Tool {
  return {
    name: 'wish',
    description: 'What the owner asked for that Xinu Bot cannot do yet, counted by tool and operation.',
    localSummary: 'What was asked for and cannot be done yet, with how often',
    load: 'deferred',
    operations: {
      list: {
        schema: { type: 'object', properties: {}, additionalProperties: false },
        ...{ effect: 'read', labels: { readsPrivate: false, returnsUntrusted: false } },
      },
    },
    run: (_op, _args, ctx) =>
      Promise.try(() => {
        const wishes = o.store().readTx((r) => {
          const threads = ownThreads(r, ctx);
          return wishesIn(r, o.tools(), (id) => threads.has(id));
        });
        return { content: facts({ wishes: wishes as unknown as Json }), origin: 'system', labels: NONE };
      }),
    summary: () => 'Looking at what was asked for',
  };
}
