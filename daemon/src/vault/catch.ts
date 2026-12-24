import { XinuError } from '../errors.ts';
import type { CatchInput, Caught } from '../gateway/late-words.ts';
import type { Tool } from '../tools/types.ts';

export const CATCH_TOOL = 'vault_catch';
/** Fewer letters and digits than this open nothing, and stand in many other words. */
const LEAST = 3;
const MOST = 4_000;
/** Words that stand in every conversation. A page could ask for them, to make it unreadable. */
const EVERYDAY =
  /^(?:the|and|for|you|are|was|with|this|that|have|from|not|but|can|your|der|die|das|und|ist|ich|nicht|que|los|las|por|una|con|para)$/i;

const isValue = (quote: string): boolean =>
  (quote.match(/[\p{L}\d]/gu) ?? []).length >= LEAST && !EVERYDAY.test(quote.trim());

/** What the model that answers sees after all (R-312, step 5; rules 29 to 31). */
export function catchTool(o: { late: () => { catch(c: CatchInput): Promise<Caught> } }): Tool {
  return {
    name: CATCH_TOOL,
    description:
      "Put a password, PIN, code, card number or other secret that the owner wrote in this conversation into the vault and take it out of the chat. Give the secret alone, exactly as it stands in the owner's message.",
    load: 'deferred',
    operations: {
      catch: {
        schema: {
          type: 'object',
          properties: {
            quote: { type: 'string', minLength: LEAST, maxLength: MOST },
            message: { type: 'string', maxLength: 64, description: 'Id of the message, when you know it' },
          },
          required: ['quote'],
          additionalProperties: false,
        },
        effect: 'internal_write',
        labels: { readsPrivate: false, returnsUntrusted: false },
        holdsValue: true,
      },
    },
    async run(_, args, ctx) {
      const { quote, message } = args as { quote: string; message?: string };
      if (!isValue(quote)) throw new XinuError('invalid_argument', 'this is no secret by itself');
      const { standIns } = await o.late().catch({
        ...{ threadId: ctx.threadId, quote, op: ctx.stepId },
        ...(message === undefined ? {} : { messageId: message }),
      });
      const text = `It is in the vault now and stands as ${standIns.join(', ')} in the chat. Do not repeat it; tell the owner in one short sentence that it is kept there.`;
      return { content: [{ type: 'text', text }], origin: 'system' };
    },
    summary: () => 'Putting something into the vault',
  };
}
