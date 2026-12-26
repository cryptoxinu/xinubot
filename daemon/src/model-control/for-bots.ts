import type { Json } from '@xinu/proto';
import * as validators from '@xinu/proto/validators';
import { type Reader, readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';
import { made, registerCardKind } from '../tools/cards/kinds.ts';
import type { ToolContext, ToolResult } from '../tools/types.ts';
import { labelsOf } from './check.ts';
import type { ModelTalk } from './talk.ts';

/**
 * `send_card.model`: with it a bot can help an owner whose wish has reached it. It chooses nothing, and what the owner
 * reads on the card is written by code. In `wire`.
 */
export function registerModelCard(o: { store: () => Store; talk: ModelTalk }): void {
  function show({ wish }: { wish: string }, ctx: ToolContext): ToolResult {
    const { threadId, bot, space, runId } = ctx;
    const { body, marked, isKnown } = o.store().tx((t) => {
      mayShow(t, ctx);
      const found = o.talk.wished(t, { threadId, bot, space, runId }, wish);
      const open = t
        .prepare("SELECT id FROM cards WHERE thread_id = ? AND kind = 'model_picker' AND state = 'open'")
        .all([threadId]);
      // A talk has one such card open: that of the last wish.
      for (const { id } of open) t.updateCard(String(id), { state: 'superseded' });
      return found;
    });
    const cardId = ctx.cards.create('model_picker', body as unknown as Json);
    const about = isKnown
      ? ''
      : 'This space may use no model of this name; the card shows those that it may. ';
    return made(cardId, {
      ...(marked === undefined ? {} : { marked }),
      note: `${about}Nothing has changed yet. The owner chooses on the card.`,
    });
  }

  registerCardKind<{ wish: string }>('model', {
    schema: {
      type: 'object',
      properties: {
        wish: {
          ...{ type: 'string', minLength: 1, maxLength: 200 },
          description: 'Which AI model the owner wants, as `use Opus for everyone`. They choose on the card.',
        },
      },
      required: ['wish'],
      additionalProperties: false,
    },
    run: (args, ctx) => Promise.try(() => show(args, ctx)),
    card: { kind: 'model_picker', check: validators.validateModelPickerCard },
  });
}

/** Only for an owner who is there and has asked for it, and never when somebody else could have put the wish in. */
function mayShow(r: Reader, { runId, threadId }: ToolContext): void {
  const { source, attended, parentId } = readRun(r, runId);
  if (source !== 'owner' || !attended || parentId !== undefined)
    throw new XinuError('policy_blocked', 'only in a talk that the owner has begun and watches');
  if (labelsOf(r, threadId).untrusted)
    throw new XinuError(
      'policy_blocked',
      'this talk holds input from outside. The owner can choose the model by writing /model',
    );
}
