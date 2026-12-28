import { XinuError } from '../errors.ts';
import type { CatchInput, Caught } from '../gateway/late-words.ts';
import { isMarked } from '../redact/withheld.ts';
import type { Tool, ToolContext } from '../tools/types.ts';

export const CATCH_TOOL = 'vault_catch';
/** Fewer letters and digits than this open nothing, and stand in many other words. */
const LEAST = 3;
const MOST = 4_000;
/** Of plain words: a password is no longer, and more than these are what the owner wanted to say. */
const MOST_WORDS = 8;
/** A message holds few secrets, and a page that wants the conversation gone would ask for many. */
const MOST_IN_RUN = 3;
/** Words that stand in every conversation. A page could ask for them, to make it unreadable. */
const EVERYDAY =
  /^(?:the|and|for|you|are|was|with|this|that|have|from|not|but|can|your|der|die|das|und|ist|ich|nicht|que|los|las|por|una|con|para)$/i;

const isValue = (quote: string): boolean =>
  (quote.match(/[\p{L}\d]/gu) ?? []).length >= LEAST && !EVERYDAY.test(quote.trim());
const wordsIn = (text: string): number => text.trim().split(/\s+/).length;

const no = (message: string): XinuError => new XinuError('invalid_argument', message);
/** Why these words are not taken, or null. A page can make a model call this, so what the owner said is safe from it. */
function refusalOf(quote: string, o: { isUntrusted: boolean; before: number }): XinuError | null {
  if (!isValue(quote)) return no('this is no secret by itself');
  const isLong = wordsIn(quote) > MOST_WORDS;
  if (isLong && (!isMarked(quote) || wordsIn(quote) > 3 * MOST_WORDS))
    return no('this is more than a secret: give the secret alone, without the words around it');
  if (o.before >= MOST_IN_RUN)
    return no(
      'no more than three can be taken in one turn. Tell the owner what is left, and that "Save this" on their message puts it into the vault.',
    );
  if (o.isUntrusted && !isMarked(quote))
    return no(
      'this conversation holds text from outside, so an ordinary word is not taken out of what the owner said. Tell the owner that this looks like a secret, and that "Save this" on their message puts it into the vault.',
    );
  return null;
}

export interface CatchParts {
  late: () => { catch(c: CatchInput): Promise<Caught> };
  /** Whether text from outside has come into this conversation. */
  isUntrusted: (threadId: string) => boolean;
  /** How often this run has called the tool before this step. */
  before: (ctx: Pick<ToolContext, 'runId' | 'stepId'>) => number;
}

/** What the model that answers sees after all (R-312, step 5; rules 29 to 31). */
export function catchTool(o: CatchParts): Tool {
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
        deletes: false,
        labels: { readsPrivate: false, returnsUntrusted: false },
        holdsValue: true,
      },
    },
    async run(_, args, ctx) {
      const { quote, message } = args as { quote: string; message?: string };
      const refusal = refusalOf(quote, { isUntrusted: o.isUntrusted(ctx.threadId), before: o.before(ctx) });
      if (refusal !== null) throw refusal;
      const { standIns, left } = await o.late().catch({
        ...{ threadId: ctx.threadId, quote, op: ctx.stepId },
        ...(message === undefined ? {} : { messageId: message }),
      });
      const text = `It is in the vault now and stands as ${standIns.join(', ')} in the chat. Do not repeat it. Tell the owner in one or two short sentences that it is kept there, and that the company whose model you are has read it before, so they may want to change it.${left === 0 ? '' : ` The same words stand ${left} more ${left === 1 ? 'time' : 'times'} in this space, where nothing says that they are the secret, so they were left there. Tell the owner that too.`}`;
      return { content: [{ type: 'text', text }], origin: 'system' };
    },
    summary: () => 'Putting something into the vault',
  };
}
