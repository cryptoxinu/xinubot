import type { Json, JsonObject } from '@xinu/proto';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { NONE } from '../tools/labels.ts';
import type { CardBody, ToolContext } from '../tools/types.ts';
import { checkView } from './check.ts';
import { DRAWN } from './compose.ts';
import { type ViewRows, cardOf } from './store.ts';

declare module '../host.ts' {
  interface PortMap {
    /** For a tool that knows its answer as numbers and not as words. Optional: without it the answer is in words alone. */
    codeViews: CodeViews;
  }
}

/** A view that code makes for a call of a tool, in the place of the bot: the same checks, the same card. */
export interface CodeViews {
  /** `asOf`: when its data was read. `untrusted`: it holds words that a stranger wrote. Gives the id of the card. */
  show(view: JsonObject, ctx: ToolContext, o: { asOf: number; untrusted: boolean }): string;
}

export function codeViews(p: { host: () => Host; rows: () => ViewRows }): CodeViews {
  return {
    show(raw, ctx, { asOf, untrusted }) {
      const store = p.host().store;
      const zone = store.readTx(ownerZone);
      const now = ctx.clock.now();
      const { whole, faults } = checkView(raw as Json, {
        ...{ id: p.rows().newId(), rev: 1, by: 'engine', bot: { id: ctx.bot, name: ctx.bot } },
        ...{
          now: Math.min(now, asOf),
          today: dayOf(now, zone).name,
          zone,
          untrusted,
          drawn: DRAWN,
          last: false,
        },
        ...{ rows: () => null, picture: () => false },
      });
      const [fault] = faults;
      if (whole === undefined || fault !== undefined)
        throw new XinuError(
          'tool_failed',
          `this view is not in order: ${fault?.path ?? ''} ${fault?.code ?? ''}`,
        );
      const { body, fallback } = cardOf(whole, false);
      const make: CardBody = (t, labels) => ({
        ...{ body: { ...body }, fallback },
        then: (cardId) => {
          const { bot, space, threadId } = ctx;
          const row = { ...{ bot, space, threadId, cardId, whole }, untrusted: labels.untrusted };
          p.rows().add(t, row, { by: 'code', labels });
        },
      });
      return ctx.cards.create('view', make, untrusted ? { ...NONE, untrusted } : undefined);
    },
  };
}
