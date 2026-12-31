import type { Json, JsonObject, Labels, QuestionCard } from '@xinu/proto';
import { IS_ASKED } from '../../engine/after-break.ts';
import { XinuError } from '../../errors.ts';
import { endQuestions } from '../../gateway/asked.ts';
import type { Store, Tx } from '../../store/index.ts';
import { facts, wordsOnly } from '../files/parts.ts';
import { cardOf } from '../outcome.ts';
import type { Tool, ToolContext, ToolResult, WaitEnd } from '../types.ts';
import { forAnswer, notAsked } from './answer-time.ts';
import { type HelpPort, afterHelp, askForHelp, screenHelp } from './screen-help.ts';

interface AskArgs {
  prompt: string;
  options?: string[];
  allowFreeText?: boolean;
  missing?: NonNullable<QuestionCard['missing']>;
  /** Not one of those that the answer `not_asked` has named. */
  another?: boolean;
}
export interface TaskAnswer {
  task: JsonObject;
  labels: Labels;
}
/** What a task that the owner taught makes of a question of its run (R-375, point 4). */
export interface QuestionPort {
  /** The words to ask with, with everything that is missing. Null: the run works on no such task. It throws for a second one. */
  question(runId: string, prompt: string): string | null;
  /** Reads the answer for what was missing, and says what is known now. */
  answered(ctx: ToolContext, answer: string): Promise<TaskAnswer | null>;
}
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
    description: 'Ask once. Answers never approve. List needs in missing. Use screen_help for computer help.',
    load: 'always',
    operations: {
      ask: {
        effect: 'internal_write',
        deletes: false,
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
            another: { type: 'boolean' },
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
      if (op === 'screen_help') {
        const { question, another } = args as { question: string; another?: boolean };
        return Promise.try(() =>
          askForHelp({ place: o.computers?.() ?? null, store: o.store() }, { question, another }, ctx),
        );
      }
      const { prompt: asked, options, allowFreeText: free = true, missing, another } = args as AskArgs;
      const whole = o.tasks?.()?.question(ctx.runId, asked) ?? null;
      // For what a task needs, the owner can always answer in a sentence, and a chip is only a guess.
      const [prompt, allowFreeText] = whole === null ? [asked, free] : [whole, true];
      if (!allowFreeText && options === undefined)
        throw new XinuError('invalid_argument', 'without options the owner needs allowFreeText to answer');
      const body = {
        ...{ prompt, allowFreeText },
        ...(options === undefined ? {} : { options }),
        ...(missing === undefined ? {} : { missing: missing as unknown as Json }),
      };
      const no = notAsked(o.store(), ctx, { kind: 'question', words: prompt, body, another });
      if (no !== null) return Promise.resolve(no);
      const cardId = ctx.cards.create('question', body);
      return Promise.resolve({
        ...{ origin: 'system', content: facts({ cardId, status: 'waiting' }) },
        wait: forAnswer(cardId),
      });
    },
    async resume(op, _, ctx, end: WaitEnd): Promise<ToolResult> {
      if (op === 'screen_help') return afterHelp(o.store(), end);
      const { answer, told } = questionEnded(o.store(), end);
      if (answer === null) return { origin: 'system', content: facts(told) };
      const result = await o.tasks?.()?.answered(ctx, answer);
      if (result == null) return { origin: 'owner', content: facts(told) };
      return { origin: 'owner', labels: result.labels, content: facts({ ...told, task: result.task }) };
    },
    facts: (_, args) => Promise.resolve(wordsOnly(args)),
    summary: (op) => (op === 'screen_help' ? 'Asking you for a hand' : 'Asking you a question'),
  };
}

/** How the wait for that question ended, and what the model is told of it. Without an answer `answer` is null. */
export function questionEnded(
  store: Store,
  { by, wait }: Pick<WaitEnd, 'by' | 'wait'>,
): { answer: string | null; told: JsonObject } {
  const card = store.tx((t) => {
    const row = t
      .prepare("SELECT id, state, body FROM cards WHERE id = ? AND kind = 'question'")
      .get([cardOf(wait) ?? '']);
    if (row === undefined) return null;
    const open = row['state'] === 'open';
    // A message to one helper need not have answered another.
    if (
      open &&
      t.prepare(`SELECT 1 AS n FROM runs WHERE ${WAITS_FOR} ?`).get([String(row['id'])]) === undefined
    )
      t.updateCard(String(row['id']), { state: by === 'expired' ? 'expired' : 'superseded' });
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

const WAITS_FOR = "state = 'needs_owner' AND needs = 'question' AND wait_ref =";

/**
 * Closes the questions and forms for which a run waited that is over: nobody would read an answer. What code has asked by
 * itself stands for as long as its own rule says (`gateway/asked.ts`), and so do the buttons at the end of a task from before
 * that rule.
 */
export function closeQuestions(t: Tx, stopping?: string, waitRef?: string): void {
  const which = stopping === undefined ? 'r.ended_at IS NOT NULL' : '(c.run_id = ? OR c.id = ?)';
  const left = t
    .prepare(
      `SELECT c.id FROM cards c JOIN runs r ON r.id = c.run_id
       WHERE (c.kind = 'question' AND c.created_by = 'bot' OR c.kind IN ('screen_help', 'secret_form')
           OR c.kind IN ('redact_review', 'file_handoff') AND NOT EXISTS (
             SELECT 1 FROM file_jobs j WHERE j.id = c.body ->> '$.jobId' AND j.ended_at IS NULL)
           OR c.kind = 'files' AND c.body ->> 'waits' = 1 OR ${IS_ASKED})
         AND c.state = 'open' AND ${which}
         AND NOT EXISTS (SELECT 1 FROM runs WHERE ${WAITS_FOR} c.id)
         AND NOT EXISTS (SELECT 1 FROM task_runs x WHERE x.plan ->> '$.card' = c.id)
         AND NOT EXISTS (SELECT 1 FROM taught a WHERE a.card_id = c.id AND a.state = 'asked')
         AND NOT EXISTS (
           SELECT 1 FROM cursors q WHERE q.stream = 'card:' || c.id AND q.account_id GLOB 'question:*')`,
    )
    .all(stopping === undefined ? [] : [stopping, waitRef ?? '']);
  for (const { id } of left) t.updateCard(String(id), { state: 'superseded' });
  endQuestions(t);
}
