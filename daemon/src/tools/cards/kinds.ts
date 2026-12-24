import type { CardKind, Json } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { onCardAnswer } from '../../gateway/mount.ts';
import type { CardAnswer } from '../../gateway/ports.ts';
import type { JSONSchema } from '../../models/types.ts';
import { Registry } from '../../registry.ts';
import { registerBotCard } from '../bot-cards.ts';
import { facts } from '../files/parts.ts';
import type { ToolContext, ToolResult, Unsupported } from '../types.ts';

/** One operation of `send_card`: what it takes, what makes the card, and what an answer of the owner to it does. */
export type SendKind<A> = {
  schema: JSONSchema;
  /** `read` for one that makes no card and only tells the bot something. */
  effect?: 'read';
  /** One short sentence for the description of the tool, when the name alone does not tell when to use it. */
  says?: string;
} & (
  | {
      /** Makes the card through `ctx.cards`, which gives it the thread, the labels and `createdBy: bot` (rule 27). */
      run(args: A, ctx: ToolContext): Promise<ToolResult>;
      /** A kind of card that is new with this operation. */
      card?: { kind: CardKind; check: (body: unknown) => boolean; answered?: CardAnswer };
    }
  | { notYet: Unsupported }
);

/** What code alone says of a card. No bot may give it, in any kind (rule 27). */
const OURS = ['kind', 'threadId', 'runId', 'createdBy', 'labels', 'state', 'resolvedBy'];

const kinds = new Registry<string, SendKind<never>>('kind of send_card');

/** In `wire`. The tool and its text in the prefix are made of this list, in the order of the modules. */
export function registerCardKind<A>(name: string, kind: SendKind<A>): void {
  const { schema } = kind;
  const fields = Object.keys((schema['properties'] ?? {}) as object);
  const wrong = OURS.find((f) => fields.includes(f));
  if (wrong !== undefined)
    throw new XinuError('invalid_argument', `${name}: no bot says the ${wrong} of a card`);
  if (schema['additionalProperties'] !== false)
    throw new XinuError('invalid_argument', `${name}: its schema must refuse a field that it does not name`);
  kinds.add(name, kind);
  const card = 'card' in kind ? kind.card : undefined;
  if (card === undefined) return;
  registerBotCard(card.kind, card.check);
  if (card.answered !== undefined) onCardAnswer(card.kind, card.answered);
}

export const cardKinds = (): [string, SendKind<never>][] =>
  kinds.keys().flatMap((name) => {
    const kind = kinds.get(name);
    return kind === undefined ? [] : [[name, kind]];
  });

/** The answer to the bot: the id by which it changes the card later. */
export const made = (cardId: string, more: Record<string, Json> = {}): ToolResult => ({
  ...{ origin: 'system', content: facts({ cardId, ...more }) },
});
