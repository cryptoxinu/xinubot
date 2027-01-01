import type { JsonObject, MessageBlock } from '@xinu/proto';
import { intentOrNone } from '../../engine/intent.ts';
import { DEADLINE, begunBy } from '../../engine/links.ts';
import { type Reader, isActive, readRun } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { facts, wordsOnly } from '../../tools/files/parts.ts';
import type { ActionFacts, ToolContext, ToolResult, WaitEnd } from '../../tools/types.ts';
import type { PeerAnswer } from './peer-block.ts';
import { answerOf, labelsOfRun, resultOfAnswer } from './answer.ts';
import { cycle, modeBelow, requireBot, requireRoom, requireTop } from './limits.ts';
import {
  callerOf,
  deadlineFor,
  labelsOfCaller,
  nameOfBot,
  openThread,
  originOf,
  requireModel,
  say,
} from './links.ts';
import type { DelegationParts } from './parts.ts';
import { type Saying, leftOutOf } from './sensitive.ts';
import { sentencesOf } from './sentences.ts';
import { sliceOf } from './slices.ts';
import type { Told } from './told.ts';

export interface ConsultArgs {
  bot: string;
  question: string;
  disclose?: string[];
  timeoutSeconds?: number;
}
type Words = Pick<ConsultArgs, 'question' | 'disclose'>;
const textOf = ({ question, disclose = [] }: Words): string =>
  disclose.length === 0
    ? question
    : `${question}\n\nWhat they tell you with it:\n${disclose.map((d) => `- ${d}`).join('\n')}`;
const SECONDS = 120;
/** The other run is ended first, and its end is what the caller waits for. This is for when nobody ended it. */
const GRACE_MS = 10_000;

/** One bot asks another one, waits without a worker, and goes on with the answer (rules 17 to 21). */
export class Consult {
  readonly #p: DelegationParts;
  readonly #told: Told;

  constructor(p: DelegationParts, told: Told) {
    this.#p = p;
    this.#told = told;
  }

  /** The owner is asked only when it tells the other bot something sensitive (R-543), and not of what could not be done. */
  async facts(a: ConsultArgs, ctx: ToolContext): Promise<ActionFacts> {
    const p = this.#p;
    const before = p.store().readTx((r) => {
      const run = callerOf(r, ctx);
      p.taskBlock()?.(r, run.id);
      const { tells, about, forOrder } = p.telling.said(r, this.#saying(a, run, ctx));
      if (!tells) return null;
      this.#check(r, a, run.bot, run.space);
      return { labels: labelsOfCaller(r, run), space: run.space, about, forOrder };
    });
    if (before === null) return wordsOnly(a);
    const { about, forOrder, ...of } = before;
    await requireModel(p, { role: 'talk', bot: a.bot, ...of, from: ctx });
    return p.telling.asks({ bot: a.bot, space: ctx.space }, textOf(a), { about, forOrder });
  }
  #saying(a: ConsultArgs, from: Run, { attended }: Pick<ToolContext, 'attended'>): Saying<Words> {
    const { question, disclose } = a;
    const parts = { question, ...(disclose === undefined ? {} : { disclose }) };
    return { from, to: { bot: a.bot, space: from.space }, attended, parts, textOf };
  }

  async begin(a: ConsultArgs, ctx: ToolContext): Promise<ToolResult> {
    const p = this.#p;
    const before = p.store().readTx((r) => {
      const run = callerOf(r, ctx);
      p.taskBlock()?.(r, run.id);
      this.#check(r, a, run.bot, run.space);
      return { labels: labelsOfCaller(r, run), space: run.space };
    });
    await requireModel(p, { role: 'talk', bot: a.bot, ...before, from: ctx });
    return ctx.commit((t) => {
      const run = callerOf(t, ctx);
      requireTop(run);
      this.#check(t, a, run.bot, run.space);
      const said = p.telling.toSay(t, ctx, this.#saying(a, run, ctx));
      const text = textOf(said.parts);
      requireRoom(t, run);
      const budgetMicro = sliceOf(t, p.linked(), run.id);
      const now = p.clock.now();
      const deadlineAt = deadlineFor(now, a.timeoutSeconds ?? SECONDS, run);
      const labels = labelsOfCaller(t, run);
      const origin = originOf(labels);
      const threadId = openThread(p, t, {
        ...{ bot: a.bot, space: run.space, caller: run, labels: 'caller' },
        title: `Asked by ${nameOfBot(p, t, run.bot)}`,
      });
      const requestRef = intentOrNone(t, run);
      const runId = p.linked().begin(t, {
        ...{ link: 'consult', from: run.id, stepId: ctx.stepId, threadId, bot: a.bot, space: run.space },
        ...{ mode: modeBelow(t, run.mode, a.bot), attended: run.attended, budgetMicro, deadlineAt },
        ...{ answers: 'call', ...(requestRef === null ? {} : { requestRef }) },
      });
      say(p, t, { threadId, runId, text, origin });
      const asked = `Asked ${nameOfBot(p, t, a.bot)}: ${text}`;
      say(p, t, { threadId: run.threadId, runId, text: asked, origin });
      this.#told.note(t, { from: run, runId, bot: a.bot, space: run.space, said, labels });
      return {
        content: facts({ status: 'waiting', runId }),
        ...{ origin: 'system', labels: labelsOfRun(t, run) },
        wait: { needs: 'child', expiresAt: deadlineAt + GRACE_MS },
      };
    });
  }
  #check(r: Reader, a: ConsultArgs, bot: string, space: string): void {
    if (a.bot === bot) throw cycle('a bot does not ask itself; you know what you know');
    requireBot(r, this.#p.roster(), a.bot, space);
  }

  /** The wait is over: with the answer, with a word of the owner before it, or with the time. */
  async end(a: ConsultArgs, ctx: ToolContext, { stepId, by }: WaitEnd): Promise<ToolResult> {
    const p = this.#p;
    const found = p.store().readTx((r) => begunBy(r, stepId));
    if (found === null) throw new XinuError('tool_failed', 'the question was not asked');
    const more = {
      ...(await this.#withheld(found.id, a.question)),
      ...p.store().readTx((r) => this.#leftOut(r, a, found)),
    };
    let stopped = false;
    const result = p.store().tx((t): ToolResult => {
      const now = readRun(t, found.id);
      if (!isActive(now.state)) return resultOfAnswer(t, this.answer(t, now.id), more);
      if (by === 'owner_message') {
        p.linked().answerLater(t, now.id);
        const note =
          'The owner wrote meanwhile. The other bot goes on, and its answer comes by itself: do not ask again.';
        return {
          content: facts({ status: 'still_working', runId: now.id, ...more, note }),
          ...{
            origin: 'system',
            labels: labelsOfRun(t, { id: ctx.runId, threadId: ctx.threadId, space: ctx.space }),
          },
        };
      }
      stopped = true;
      p.linked().cancelIn(t, now.id, DEADLINE);
      // It may still be ending its step, and what it says from now on nobody waits for.
      return resultOfAnswer(t, { ...this.answer(t, now.id), state: 'timeout' }, more);
    });
    if (stopped) p.engine().cancel(found.id, DEADLINE);
    return result;
  }

  /** What was asked is read from the thread of the other one, as more may be known by now than when it was asked. */
  #leftOut(r: Reader, a: ConsultArgs, { threadId, bot }: Pick<Run, 'threadId' | 'bot'>): JsonObject {
    const row = r
      .prepare('SELECT blocks FROM messages WHERE thread_id = ? ORDER BY n LIMIT 1')
      .get([threadId]);
    const [block] = JSON.parse(String(row?.['blocks'] ?? '[]')) as MessageBlock[];
    const asked = block?.type === 'text' ? block.text : '';
    const leftOut = [a.question, ...(a.disclose ?? [])]
      .flatMap(sentencesOf)
      .map((s) => s.trim())
      .filter((s) => s !== '' && !asked.includes(s));
    return leftOutOf({ leftOut }, nameOfBot(this.#p, r, bot));
  }

  /** That there is something, and never what: the owner can be asked then, and no bot goes round about it. */
  async #withheld(runId: string, question: string): Promise<JsonObject> {
    try {
      if (!(await this.#p.holdsBack(runId, question))) return {};
      return { withheld: 'It knows something about this that only the owner can have passed on to you.' };
    } catch (e) {
      // The bot may have been put away meanwhile. Its answer counts all the same.
      this.#p.log().error('delegation.withheld', e, { run: runId });
      return {};
    }
  }

  answer(r: Reader, runId: string): PeerAnswer {
    return answerOf(r, runId, this.#p.blob);
  }
}
