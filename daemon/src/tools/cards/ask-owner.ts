import type { CardRecord, Json, QuestionAnswer, QuestionCard } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Store, Tx } from '../../store/index.ts';
import { facts, wordsOnly } from '../files/parts.ts';
import type { Tool, ToolContext, ToolResult, WaitEnd } from '../types.ts';

interface AskArgs {
  prompt: string;
  options?: string[];
  allowFreeText?: boolean;
  missing?: NonNullable<QuestionCard['missing']>;
}
const ANSWER_MS = 24 * 60 * 60_000;
const MAX_ANSWER = 4000;
const KINDS = ['connection', 'permission', 'file', 'fact', 'decision', 'tool', 'machine', 'refused'];

/** Asks one question on a card, and the run waits. An answer is what the owner says and never an approval (rule 26). */
export function askOwnerTool(o: { store: () => Store }): Tool {
  /** The card of this call. A run asks one question at a time, so it is the last one. */
  const cardOf = (t: Pick<Tx, 'prepare'>, ctx: ToolContext) =>
    t
      .prepare(
        `SELECT id, state, body FROM cards WHERE run_id = ? AND thread_id = ? AND kind = 'question'
         ORDER BY id DESC LIMIT 1`,
      )
      .get([ctx.runId, ctx.threadId]);

  return {
    name: 'ask_owner',
    description:
      'Ask the owner one question and wait. `missing` names what you would have needed. An answer approves nothing.',
    load: 'always',
    operations: {
      ask: {
        effect: 'internal_write',
        labels: { readsPrivate: false, returnsUntrusted: false },
        schema: {
          type: 'object',
          properties: {
            prompt: { type: 'string', minLength: 1, maxLength: 1000 },
            options: {
              ...{ type: 'array', minItems: 2, maxItems: 6, uniqueItems: true },
              items: { type: 'string', minLength: 1, maxLength: 80 },
            },
            allowFreeText: { type: 'boolean' },
            missing: {
              ...{ type: 'array', minItems: 1, maxItems: 4 },
              items: {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: KINDS },
                  name: { type: 'string', minLength: 1, maxLength: 120 },
                },
                required: ['kind', 'name'],
                additionalProperties: false,
              },
            },
          },
          required: ['prompt'],
          additionalProperties: false,
        },
      },
    },
    run(_, args, ctx): Promise<ToolResult> {
      const { prompt, options, allowFreeText = true, missing } = args as AskArgs;
      if (!allowFreeText && options === undefined)
        throw new XinuError('invalid_argument', 'without options the owner needs allowFreeText to answer');
      const cardId = ctx.cards.create('question', {
        ...{ prompt, allowFreeText },
        ...(options === undefined ? {} : { options }),
        ...(missing === undefined ? {} : { missing: missing as unknown as Json }),
      });
      return Promise.resolve({
        ...{ origin: 'system', content: facts({ cardId, status: 'waiting' }) },
        wait: { needs: 'question', expiresAt: ctx.clock.now() + ANSWER_MS },
      });
    },
    resume(_, __, ctx, { by }: WaitEnd): Promise<ToolResult> {
      const card = o.store().tx((t) => {
        const row = cardOf(t, ctx);
        if (row === undefined) return null;
        const open = row['state'] === 'open';
        // Nobody waits for an answer any more, so the card takes none.
        if (open) t.updateCard(String(row['id']), { state: by === 'expired' ? 'expired' : 'superseded' });
        return {
          ...{ id: String(row['id']), state: open ? 'open' : String(row['state']) },
          answer: (JSON.parse(String(row['body'])) as QuestionCard).answer,
        };
      });
      const cardId = card?.id ?? null;
      if (card?.state === 'resolved')
        return Promise.resolve({
          origin: 'owner',
          content: facts({ cardId, status: 'answered', ...card.answer }),
        });
      if (by === 'expired')
        return Promise.resolve({ origin: 'system', content: facts({ cardId, status: 'expired' }) });
      const note = by === 'owner_message' ? 'The owner wrote a message instead; it follows.' : undefined;
      return Promise.resolve({
        origin: 'system',
        content: facts({ cardId, status: 'cancelled', ...(note === undefined ? {} : { note }) }),
      });
    },
    facts: (_, args) => Promise.resolve(wordsOnly(args)),
    summary: () => 'Asking you a question',
  };
}

/** Takes the owner's answer in the transaction of the gateway, which then resolves the card. */
export function takeAnswer(t: Tx, card: CardRecord, given: Json): 'final' {
  if (card.kind !== 'question') throw new XinuError('invalid_argument', 'this card asks nothing');
  const { options = [], allowFreeText } = card.body;
  const wrong = (why: string): never => {
    throw new XinuError('invalid_argument', why);
  };
  if (typeof given !== 'object' || given === null || Array.isArray(given)) return wrong('this is no answer');
  const { option, text, ...rest } = given;
  if (Object.keys(rest).length > 0) return wrong('an answer has an option, a text or both');
  if (option !== undefined && (typeof option !== 'string' || !options.includes(option)))
    return wrong('this is none of the options');
  if (text !== undefined && (typeof text !== 'string' || text.trim() === '' || text.length > MAX_ANSWER))
    return wrong(`a text has 1 to ${MAX_ANSWER} characters`);
  if (text !== undefined && !allowFreeText) return wrong('this question takes one of its options');
  if (option === undefined && text === undefined) return wrong('the answer is empty');
  const answer: QuestionAnswer = {
    ...(option === undefined ? {} : { option }),
    ...(text === undefined ? {} : { text }),
  };
  t.updateCard(card.id, { body: { ...card.body, answer } });
  return 'final';
}

/** Closes the questions of runs that are over: nobody would read an answer. */
export function closeQuestions(t: Tx): void {
  const left = t
    .prepare(
      `SELECT c.id FROM cards c JOIN runs r ON r.id = c.run_id
       WHERE c.kind = 'question' AND c.state = 'open' AND r.ended_at IS NOT NULL`,
    )
    .all();
  for (const { id } of left) t.updateCard(String(id), { state: 'superseded' });
}
