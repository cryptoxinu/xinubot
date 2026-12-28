import type { JsonObject } from '@xinu/proto';
import {
  FIELDS,
  type Field,
  type Fields,
  type Known,
  beginInterview,
  dropInterview,
  fillIn,
  interviewsIn,
  noteAsked,
  requireMayAsk,
} from '../../bots/designer/interview.ts';
import type { JSONSchema } from '../../models/types.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { forAnswer } from '../cards/answer-time.ts';
import { questionEnded } from '../cards/ask-owner.ts';
import { facts } from '../files/parts.ts';
import type { ToolContext, ToolResult, WaitEnd } from '../types.ts';

const text = (maxLength: number, description?: string): JsonObject => ({
  ...{ type: 'string', minLength: 1, maxLength },
  ...(description === undefined ? {} : { description }),
});
const MEANS: Record<Field, string> = {
  outcome: 'What it is for: the job, or what should be better in a month. It has no default',
  space: 'work, personal or both',
  people: 'Whom it writes to',
  tools: 'What it needs to look at or change',
  never: 'What it must never do',
  unasked: 'What it does without being asked, and when',
};
const fieldOf = (description: string): JsonObject => ({
  ...{ type: 'object', description, additionalProperties: false },
  properties: {
    said: {
      ...{ type: 'object', required: ['value', 'words'], additionalProperties: false },
      properties: {
        value: text(300),
        words: text(300, 'The exact words of the owner that say it, copied from their message or answer'),
      },
    },
    default: text(300, 'Your guess, where they said nothing of it'),
    open: { type: 'boolean', description: 'True: no guess is good enough, so it has to be asked' },
  },
});
export const DESIGN: JSONSchema = {
  type: 'object',
  properties: {
    interview: text(64, 'The id that the first call for this bot gave'),
    wish: text(1000, 'Begins one for another bot: the words of the owner that ask for it, copied exactly'),
    fields: {
      ...{ type: 'object', additionalProperties: false },
      properties: Object.fromEntries(FIELDS.map((f) => [f, fieldOf(MEANS[f])])),
    },
    ask: {
      ...{ type: 'object', required: ['prompt', 'fields'], additionalProperties: false },
      description: 'One question to the owner. The run waits for the answer',
      properties: {
        prompt: text(1000),
        fields: {
          ...{ type: 'array', minItems: 1, items: { type: 'string', enum: [...FIELDS] } },
          description: 'All that the question is about',
        },
        options: { type: 'array', minItems: 2, maxItems: 6, uniqueItems: true, items: text(80) },
      },
    },
    drop: { type: 'boolean', description: 'True: the owner wants this bot no more' },
  },
  additionalProperties: false,
};
export interface DesignArgs {
  interview?: string;
  wish?: string;
  fields?: Fields;
  ask?: { prompt: string; fields: Field[]; options?: string[] };
  drop?: boolean;
}

const DRAFT = 'Write the draft, say in plain words what you took as a default, and let the owner correct it';
function noteOf({ open, questionsLeft }: Known, notSaid: readonly Field[]): string {
  const next =
    open.length === 0 || questionsLeft === 0
      ? `Ask nothing. ${DRAFT}.`
      : open.includes('outcome')
        ? 'Ask what it is for, in one question.'
        : `Ask only for what is open, or give it a default. ${DRAFT}.`;
  if (notSaid.length === 0) return next;
  return `The owner did not type or answer these words in this interview, so it is not said: ${notSaid.join(', ')}. ${next}`;
}

/** The interview on a new bot: a model fills it, and code holds it to what the owner has really said (rules 23 and 36). */
export function designing(o: { store: () => Store; clock: Clock }) {
  const here = (ctx: ToolContext) => ({ threadId: ctx.threadId, now: o.clock.now() });

  function run(args: DesignArgs, ctx: ToolContext): ToolResult {
    const { wish, fields = {}, ask } = args;
    const at = here(ctx);
    const id = args.interview ?? (wish === undefined ? undefined : ctx.stepId);
    if (id === undefined) {
      const interviews = o.store().readTx((r) => interviewsIn(r, at));
      return { origin: 'system', content: facts({ interviews: interviews as unknown as JsonObject[] }) };
    }
    if (args.drop === true) {
      o.store().tx((t) => {
        dropInterview(t, id, at);
      });
      return { origin: 'system', content: facts({ interview: id, status: 'dropped' }) };
    }
    const { notSaid, ...known } = o.store().tx((t) => {
      if (args.interview === undefined) beginInterview(t, id, wish ?? '', at);
      return fillIn(t, id, fields, at);
    });
    const told = { ...known, note: noteOf(known, notSaid) } as unknown as JsonObject;
    if (ask === undefined) return { origin: 'system', content: facts(told) };
    // What was filled in is kept, whatever becomes of the question.
    requireMayAsk(known, ask.fields);
    const { prompt, options } = ask;
    const cardId = ctx.cards.create('question', (t) => ({
      body: { prompt, allowFreeText: true, ...(options === undefined ? {} : { options }) },
      then: (card) => {
        noteAsked(t, id, card, at);
      },
    }));
    return {
      ...{ origin: 'system', content: facts({ interview: id, cardId, status: 'waiting' }) },
      wait: forAnswer(ctx),
    };
  }

  /** The answer belongs to the interview, and the model reads out of it what it says. */
  function resume(args: DesignArgs, ctx: ToolContext, end: WaitEnd): ToolResult {
    const { answer, told } = questionEnded(o.store(), ctx, end);
    const interview = args.interview ?? end.stepId;
    if (answer === null) return { origin: 'system', content: facts({ interview, ...told }) };
    const note = `Fill in what this says with its exact words, for this interview. If nothing is open then: ${DRAFT}.`;
    return { origin: 'owner', content: facts({ interview, ...told, note }) };
  }
  return { run, resume };
}
