import type { JsonObject } from '@xinu/proto';
import {
  FIELDS,
  type Field,
  type Fields,
  beginInterview,
  type Filled,
  askedBy,
  dropInterview,
  fillIn,
  interviewsIn,
  noteAsked,
  requireMayAsk,
} from '../../bots/designer/interview.ts';
import type { JSONSchema } from '../../models/types.ts';
import type { Clock, Redactor } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { questionEnded } from '../cards/ask-owner.ts';
import { forAnswer } from '../cards/for-answer.ts';
import { facts } from '../files/parts.ts';
import type { ToolContext, ToolResult, WaitEnd } from '../types.ts';

const text = (maxLength: number, description?: string): JsonObject => ({
  ...{ type: 'string', minLength: 1, maxLength },
  ...(description === undefined ? {} : { description }),
});
const MEANS: Record<Field, string> = {
  outcome: 'What it is for: the job, or what should be better in a month. It has no default',
  space:
    'work, personal or both. It works in the space of this chat unless they say another. Never ask for it',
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
        value: text(300, 'What you make of it, in your words. The draft shows it beside theirs'),
        words: text(
          300,
          'The exact words of the owner that say it, copied from their message or answer: enough of them to be read alone, with any no that belongs to them',
        ),
      },
    },
    default: text(300, 'Your guess, where they said nothing of it'),
    open: {
      type: 'boolean',
      description:
        'True: no guess is good enough, so it has to be asked. It also takes back what was filled in as said and is wrong',
    },
  },
});
export const DESIGN: JSONSchema = {
  type: 'object',
  properties: {
    interview: text(64, 'The id that the first call for this bot gave'),
    wish: text(
      1000,
      'Begins one for a bot: the words of the owner that ask for it, copied exactly. The same wish again gives back its interview',
    ),
    another: { type: 'boolean', description: 'True, with wish: the same words ask for one more bot' },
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
  another?: boolean;
  fields?: Fields;
  ask?: { prompt: string; fields: Field[]; options?: string[] };
  drop?: boolean;
}

const DRAFT =
  'Write the draft with this interview in it, say in plain words what you took as a default, and let the owner correct it';
function nextOf({ open, questionsLeft }: Filled): string {
  if (open.includes('outcome'))
    return questionsLeft > 0
      ? 'Ask what it is for, in one question.'
      : 'No question is left, and no bot can be made before the owner says what it is for. Look for it in all that they wrote here since the wish, and fill it in with those words; if it is not there, end your turn and say plainly that this is missing.';
  if (open.length === 0 || questionsLeft === 0) return `Ask nothing. ${DRAFT}.`;
  return `Ask only for what is open, or give it a default. ${DRAFT}.`;
}
function noteOf(filled: Filled, isThere: boolean): string {
  const { notSaid, tooLittle } = filled;
  return [
    ...(isThere
      ? [
          'This wish has an interview already, and here it is. If the same words ask for one more bot, begin that one with another: true.',
        ]
      : []),
    ...(notSaid.length === 0
      ? []
      : [
          `The owner did not type or answer these words in this interview, so it is not said: ${notSaid.join(', ')}.`,
        ]),
    ...(tooLittle.length === 0
      ? []
      : [`These words are too few to say anything, so quote more of them: ${tooLittle.join(', ')}.`]),
    nextOf(filled),
  ].join(' ');
}

/** The interview on a new bot: a model fills it, and code holds it to what the owner has really said (rules 23 and 36). */
export function designing(o: { store: () => Store; clock: Clock; redactor: () => Redactor }) {
  const here = (ctx: ToolContext) => ({ threadId: ctx.threadId, now: o.clock.now() });

  /** What a model writes is kept until the bot is made, so no secret stays in it. */
  const clean = (fields: Fields, ctx: ToolContext): Fields => {
    // Below this name every field is content, whatever it is called.
    const all = { fields } as unknown as JsonObject;
    const { value } = o.redactor().redactJson(all, 'store', { thread: ctx.threadId });
    return (value as unknown as { fields: Fields }).fields;
  };

  function run(args: DesignArgs, ctx: ToolContext): ToolResult {
    const { wish, another, ask } = args;
    const at = here(ctx);
    if (args.interview === undefined && wish === undefined) {
      const interviews = o.store().readTx((r) => interviewsIn(r, at));
      return { origin: 'system', content: facts({ interviews: interviews as unknown as JsonObject[] }) };
    }
    if (args.drop === true && args.interview !== undefined) {
      const id = args.interview;
      o.store().tx((t) => {
        dropInterview(t, id, at);
      });
      return { origin: 'system', content: facts({ interview: id, status: 'dropped' }) };
    }
    const { isThere, filled } = o.store().tx((t) => {
      const begun =
        args.interview === undefined
          ? beginInterview(
              t,
              ctx.stepId,
              { wish: wish ?? '', ...(another === undefined ? {} : { another }) },
              at,
            )
          : { id: args.interview, isThere: false };
      return { isThere: begun.isThere, filled: fillIn(t, begun.id, clean(args.fields ?? {}, ctx), at) };
    });
    const id = filled.interview;
    const told = { ...filled, note: noteOf(filled, isThere) } as unknown as JsonObject;
    if (ask === undefined) return { origin: 'system', content: facts(told) };
    // What was filled in is kept, whatever becomes of the question.
    o.store().readTx((r) => {
      requireMayAsk(r, id, ask.fields, at);
    });
    const { prompt, options } = ask;
    const cardId = ctx.cards.create('question', (t) => ({
      body: { prompt, allowFreeText: true, ...(options === undefined ? {} : { options }) },
      then: (card) => {
        noteAsked(t, id, { card, about: ask.fields }, at);
      },
    }));
    return {
      ...{ origin: 'system', content: facts({ interview: id, cardId, status: 'waiting' }) },
      wait: forAnswer(ctx, cardId),
    };
  }

  /** The answer belongs to the interview, and the model reads out of it what it says. */
  function resume(ctx: ToolContext, end: WaitEnd): ToolResult {
    const { answer, told } = questionEnded(o.store(), end);
    const { cardId } = told;
    const asked =
      typeof cardId === 'string' ? o.store().readTx((r) => askedBy(r, cardId, here(ctx))) : undefined;
    if (asked === undefined) return { origin: 'system', content: facts(told) };
    const { interview, about } = asked;
    if (answer === null) return { origin: 'system', content: facts({ interview, ...told }) };
    const note = `Fill in what this says with its exact words, for this interview. It counts only for what the question was about: ${about.join(', ')}. If nothing is open then: ${DRAFT}.`;
    return { origin: 'owner', content: facts({ interview, ...told, note }) };
  }
  return { run, resume };
}
