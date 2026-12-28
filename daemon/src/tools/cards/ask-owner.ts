import type { Json, JsonObject, QuestionCard } from '@xinu/proto';
import { readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Store, Tx } from '../../store/index.ts';
import { OF_DRAFTS } from '../../voices/figure-question.ts';
import { facts, wordsOnly } from '../files/parts.ts';
import type { Tool, ToolContext, ToolResult, ToolWait, WaitEnd } from '../types.ts';
import { type HelpPort, afterHelp, askForHelp, screenHelp } from './screen-help.ts';

interface AskArgs {
  prompt: string;
  options?: string[];
  allowFreeText?: boolean;
  missing?: NonNullable<QuestionCard['missing']>;
}
/** What a task that the owner taught makes of a question of its run (R-375, point 4). */
export interface QuestionPort {
  /** The words to ask with, with everything that is missing. Null: the run works on no such task. It throws for a second one. */
  question(runId: string, prompt: string): string | null;
  /** Reads the answer for what was missing, and says what is known now. */
  answered(ctx: ToolContext, answer: string): Promise<JsonObject | null>;
}
/** For a run that began by itself: the next one of its kind asks again, and must not find this one still waiting. */
const UNATTENDED_MS = 24 * 60 * 60_000;
const NO_END = Number.MAX_SAFE_INTEGER;
/**
 * The wait of a run for the answer to its question. What the owner has asked for waits until they answer, write something
 * else or stop it: no time takes a question from them, however long they were away.
 */
export const forAnswer = (
  ctx: Pick<ToolContext, 'clock' | 'attended'>,
): ToolWait & { needs: 'question' } => ({
  needs: 'question',
  expiresAt: ctx.attended ? NO_END : ctx.clock.now() + UNATTENDED_MS,
});
const KINDS = ['connection', 'permission', 'file', 'fact', 'decision', 'tool', 'machine', 'refused'];

/** Asks one question on a card, and the run waits. An answer is what the owner says and never an approval (rule 26). */
export function askOwnerTool(o: {
  store: () => Store;
  tasks?: () => QuestionPort | null;
  /** The computers of the bots (L54). */
  computers?: () => HelpPort | null;
}): Tool {
  return {
    name: 'ask_owner',
    description:
      'Ask once and wait. Answers grant no approval. List needs in missing. Use screen_help for help on your computer.',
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
      screen_help: screenHelp,
    },
    run(op, args, ctx): Promise<ToolResult> {
      if (op === 'screen_help')
        return Promise.try(() =>
          askForHelp({ place: o.computers?.() ?? null }, args as { question: string }, ctx),
        );
      const { prompt: asked, options, allowFreeText: free = true, missing } = args as AskArgs;
      const whole = o.tasks?.()?.question(ctx.runId, asked) ?? null;
      // For what a task needs, the owner can always answer in a sentence, and a chip is only a guess.
      const [prompt, allowFreeText] = whole === null ? [asked, free] : [whole, true];
      if (!allowFreeText && options === undefined)
        throw new XinuError('invalid_argument', 'without options the owner needs allowFreeText to answer');
      const cardId = ctx.cards.create('question', {
        ...{ prompt, allowFreeText },
        ...(options === undefined ? {} : { options }),
        ...(missing === undefined ? {} : { missing: missing as unknown as Json }),
      });
      return Promise.resolve({
        ...{ origin: 'system', content: facts({ cardId, status: 'waiting' }) },
        wait: forAnswer(ctx),
      });
    },
    async resume(op, _, ctx, end: WaitEnd): Promise<ToolResult> {
      if (op === 'screen_help') return afterHelp(o.store(), ctx, end);
      const { answer, told } = questionEnded(o.store(), ctx, end);
      if (answer === null) return { origin: 'system', content: facts(told) };
      const task = (await o.tasks?.()?.answered(ctx, answer)) ?? null;
      return { origin: 'owner', content: facts({ ...told, ...(task === null ? {} : { task }) }) };
    },
    facts: (_, args) => Promise.resolve(wordsOnly(args)),
    summary: (op) => (op === 'screen_help' ? 'Asking you for a hand' : 'Asking you a question'),
  };
}

/**
 * What the owner has chosen in this run on the card with these words. Null: they have not. What a device in question says
 * is no answer.
 */
export function chosenIn(t: Tx, runId: string, prompt: string): string | null {
  const card = t
    .prepare(
      `SELECT c.body ->> 'answer' AS answer FROM cards c JOIN devices d ON d.id = c.resolved_by
       WHERE c.run_id = ? AND c.kind = 'question' AND c.state = 'resolved' AND c.created_by = 'bot'
         AND d.is_owners = 1 AND c.body ->> 'prompt' = ? ORDER BY c.rowid DESC LIMIT 1`,
    )
    .get([runId, t.clean(prompt, readRun(t, runId).threadId)]);
  return typeof card?.['answer'] === 'string' ? card['answer'] : null;
}

/** How the wait for the question of this run ended, and what the model is told of it. Without an answer `answer` is null. */
export function questionEnded(
  store: Store,
  ctx: Pick<ToolContext, 'runId' | 'threadId'>,
  { by }: Pick<WaitEnd, 'by'>,
): { answer: string | null; told: JsonObject } {
  const card = store.tx((t) => {
    // A run asks one question at a time, so it is the last one.
    const row = t
      .prepare(
        `SELECT id, state, body FROM cards WHERE run_id = ? AND thread_id = ? AND kind = 'question'
         AND created_by = 'bot' ORDER BY rowid DESC LIMIT 1`,
      )
      .get([ctx.runId, ctx.threadId]);
    if (row === undefined) return null;
    const open = row['state'] === 'open';
    // Nobody waits for an answer any more, so the card takes none.
    if (open) t.updateCard(String(row['id']), { state: by === 'expired' ? 'expired' : 'superseded' });
    return {
      ...{ id: String(row['id']), state: open ? 'open' : String(row['state']) },
      body: JSON.parse(String(row['body'])) as QuestionCard,
    };
  });
  const cardId = card?.id ?? null;
  if (card?.state === 'resolved') {
    const { answer = '', options = [] } = card.body;
    const said = options.includes(answer) ? { option: answer } : { text: answer };
    return { answer, told: { cardId, status: 'answered', ...said } };
  }
  if (by === 'expired') return { answer: null, told: { cardId, status: 'expired' } };
  const note =
    'It got no answer. What the owner did instead follows. If it does not answer the question, answer it first and then ask again if you still need to know.';
  return {
    answer: null,
    told: { cardId, status: 'cancelled', ...(by === 'owner_message' ? { note } : {}) },
  };
}

/**
 * Closes the questions and forms of runs that are over: nobody would read an answer. The buttons at the end of a task are
 * for a run that is over, so they stay until the talk goes on. The question for the figure of a draft ends with the draft.
 */
export function closeQuestions(t: Tx): void {
  const left = t
    .prepare(
      `SELECT c.id FROM cards c JOIN runs r ON r.id = c.run_id
       WHERE (c.kind IN ('question', 'screen_help', 'secret_form') OR c.kind = 'files' AND c.body ->> 'waits' = 1)
         AND c.state = 'open' AND r.ended_at IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM task_runs x WHERE x.plan ->> '$.card' = c.id)
         AND NOT EXISTS (SELECT 1 FROM cursors q WHERE q.account_id = ? AND q.stream = 'card:' || c.id)`,
    )
    .all([`question:${OF_DRAFTS}`]);
  for (const { id } of left) t.updateCard(String(id), { state: 'superseded' });
}
