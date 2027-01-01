import type { JsonObject, Labels, Mode } from '@xinu/proto';
import { intentOrNone } from '../../engine/intent.ts';
import { cancelledBy } from '../../engine/fence.ts';
import { type Reader, findRun, isActive } from '../../engine/rows.ts';
import type { NewLinkedRun, Run, Tier } from '../../engine/types.ts';
import { ofTree, spent } from '../../engine/usage.ts';
import { XinuError } from '../../errors.ts';
import { toolsOf } from '../../policy/settings.ts';
import { facts, wordsOnly } from '../../tools/files/parts.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../../tools/types.ts';
import { labelsOfRun } from './answer.ts';
import { modeBelow, requireBot, requireRoom, requireSameAgent, requireTop } from './limits.ts';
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
import { type KnownOperation, childTools, research } from './rights.ts';
import { type Saying, leftOutOf } from './sensitive.ts';
import { sliceOf } from './slices.ts';
import type { Told } from './told.ts';

export interface SpawnArgs {
  title: string;
  instructions: string;
  /** Without them it can only look things up (`RESEARCH`). */
  tools?: string[];
  bot?: string;
  /** `strong` is a wish: for hard work, where the owner leaves the choice to Automatic (R-563). */
  tier?: Tier | 'strong';
  deadlineSeconds?: number;
  budgetMicro?: number;
}
type Added = { text: string };
const SECONDS = 900;
type Words = Pick<SpawnArgs, 'title' | 'instructions'>;
const textOf = (a: Words): string => `${a.title}\n\n${a.instructions}`;

/** A part of the work goes on in a run of its own, beside the talk (rules 5, 22 to 25, 40). */
export class Spawn {
  readonly #p: DelegationParts;
  readonly #told: Told;

  constructor(p: DelegationParts, told: Told) {
    this.#p = p;
    this.#told = told;
  }

  /** Of work for another bot: the owner is asked only when it tells that one something sensitive (R-543). */
  async facts(a: SpawnArgs, ctx: ToolContext): Promise<ActionFacts> {
    const p = this.#p;
    const before = p.store().readTx((r) => {
      const run = callerOf(r, ctx);
      p.taskBlock()?.(r, run.id);
      const bot = a.bot ?? run.bot;
      const { tells, about, forOrder } = p.telling.said(r, this.#saying(a, run, ctx));
      if (!tells) return null;
      requireBot(r, p.roster(), bot, run.space);
      requireSameAgent(r, p.roster(), run.bot, bot);
      this.#tools(r, a, run.bot, bot);
      return { labels: labelsOfCaller(r, run), space: run.space, bot, about, forOrder };
    });
    if (before === null) return wordsOnly(a);
    const { about, forOrder, ...of } = before;
    await requireModel(p, { role: roleFor(a.tier), ...of, from: ctx });
    return p.telling.asks(of, textOf(a), { about, forOrder });
  }
  #saying(a: SpawnArgs, from: Run, { attended }: Pick<ToolContext, 'attended'>): Saying<Words> {
    const { title, instructions } = a;
    const to = { bot: a.bot ?? from.bot, space: from.space };
    return { from, to, attended, parts: { title, instructions }, textOf };
  }
  #adding(text: string, from: Run, to: Run, { attended }: Pick<ToolContext, 'attended'>): Saying<Added> {
    return { from, to, attended, parts: { text }, textOf: (x) => x.text };
  }
  messageFacts(a: { childRunId: string; text: string }, ctx: ToolContext): ActionFacts {
    const { telling } = this.#p;
    return this.#p.store().readTx((r) => {
      const child = this.#mine(r, ctx, a.childRunId);
      const isOver = !isActive(stateOf(child));
      const said = isOver ? null : telling.said(r, this.#adding(a.text, callerOf(r, ctx), child, ctx));
      return said?.tells === true ? telling.asks(child, a.text, said) : wordsOnly(a);
    });
  }

  async begin(a: SpawnArgs, ctx: ToolContext): Promise<ToolResult> {
    const p = this.#p;
    const role = roleFor(a.tier);
    const before = p.store().readTx((r) => {
      const run = callerOf(r, ctx);
      p.taskBlock()?.(r, run.id);
      const bot = a.bot ?? run.bot;
      requireBot(r, p.roster(), bot, run.space);
      requireSameAgent(r, p.roster(), run.bot, bot);
      this.#tools(r, a, run.bot, bot);
      return { labels: labelsOfCaller(r, run), space: run.space, bot };
    });
    await requireModel(p, { role, ...before, from: ctx });
    return ctx.commit((t) => {
      const run = callerOf(t, ctx);
      const bot = a.bot ?? run.bot;
      requireTop(run);
      requireBot(t, p.roster(), bot, run.space);
      requireSameAgent(t, p.roster(), run.bot, bot);
      const tools = this.#tools(t, a, run.bot, bot);
      const said = p.telling.toSay(t, ctx, this.#saying(a, run, ctx));
      const { title, instructions } = said.parts;
      requireRoom(t, run);
      const budgetMicro = sliceOf(t, p.linked(), run.id, a.budgetMicro);
      const deadlineAt = deadlineFor(p.clock.now(), a.deadlineSeconds ?? SECONDS, run);
      const labels = labelsOfCaller(t, run);
      const origin = originOf(labels);
      const threadId = openThread(p, t, {
        ...{ bot, space: run.space, title, caller: run, labels: 'caller' },
      });
      const requestRef = intentOrNone(t, run);
      const mode: Mode = modeBelow(t, run.mode, bot);
      const runId = p.linked().begin(t, {
        ...{ link: 'spawn', from: run.id, stepId: ctx.stepId, threadId, bot, space: run.space, mode },
        ...{ attended: run.attended, budgetMicro, deadlineAt, tools, answers: 'input' },
        ...wished(a.tier, labels),
        ...(requestRef === null ? {} : { requestRef }),
      });
      say(p, t, { threadId, runId, text: instructions, origin });
      const who = bot === run.bot ? '' : ` with ${nameOfBot(p, t, bot)}`;
      say(p, t, { threadId: run.threadId, runId, text: `Started${who}: ${title}`, origin });
      this.#told.note(t, { from: run, runId, bot, space: run.space, said, labels });
      return {
        content: facts({ childRunId: runId, deadlineAt, ...leftOutOf(said, nameOfBot(p, t, bot)) }),
        ...{ origin: 'system', labels: labelsOfRun(t, { threadId, space: run.space }) },
      };
    });
  }

  #tools(r: Reader, a: SpawnArgs, parent: string, bot: string): string[] {
    const known = this.#p
      .tools()
      .flatMap((tool) =>
        Object.entries(tool.operations).flatMap(([operation, o]): KnownOperation[] =>
          o.engineOnly === true || o.notYet !== undefined
            ? []
            : [{ tool: tool.name, operation, effect: typeof o.effect === 'string' ? o.effect : 'by_call' }],
        ),
      );
    const { tools, missing } = childTools({
      ...{ asked: a.tools ?? research(known), known, parent: toolsOf(r, parent), bot: toolsOf(r, bot) },
    });
    if (missing.length > 0)
      throw new XinuError(
        'policy_blocked',
        `not to be had for this work: ${missing.map((m) => m.slice(0, 80)).join(', ')} (reason tools)`,
        { reason: 'tools', missing },
      );
    return tools;
  }

  /**
   * What the same bot has begun in the same chat, now or in an earlier turn (R-524), and nothing else: neither the id nor
   * the state is told of any other (rule 23).
   */
  #mine(r: Reader, ctx: Pick<ToolContext, 'runId'>, childRunId: string): Run {
    const [child, run] = [findRun(r, childRunId), callerOf(r, ctx)];
    const by = child?.link === 'spawn' && child.parentId !== undefined ? findRun(r, child.parentId) : null;
    if (child === null || by?.threadId !== run.threadId || by.bot !== run.bot)
      throw new XinuError('not_found', 'this chat has begun no such run');
    return child;
  }

  check(childRunId: string, ctx: ToolContext): ToolResult {
    return this.#p.store().readTx((r) => {
      const child = this.#mine(r, ctx, childRunId);
      const last = r
        .prepare(
          `SELECT json_extract(payload, '$.summary') AS line FROM events
           WHERE thread_id = ? AND type = 'step.progress' AND payload ->> 'runId' = ?
           ORDER BY seq DESC LIMIT 1`,
        )
        .get([child.threadId, child.id]);
      return {
        content: facts({
          state: stateOf(child),
          ...(typeof last?.['line'] === 'string' && last['line'] !== '' ? { progress: last['line'] } : {}),
          ...{ spentMicro: spent(r, ofTree(child.id)), deadlineAt: child.deadlineAt ?? null },
        }),
        ...{ origin: 'system', labels: labelsOfRun(r, child) },
      };
    });
  }

  message(a: { childRunId: string; text: string }, ctx: ToolContext): ToolResult {
    const p = this.#p;
    return ctx.commit((t) => {
      const child = this.#mine(t, ctx, a.childRunId);
      const run = callerOf(t, ctx);
      const state = stateOf(child);
      const delivered = isActive(state);
      let more: JsonObject = delivered ? {} : { state };
      if (delivered) {
        const said = p.telling.toSay(t, ctx, this.#adding(a.text, run, child, ctx));
        const { text } = said.parts;
        more = leftOutOf(said, nameOfBot(p, t, child.bot));
        // Whoever writes has read more by now than when the child began.
        p.labels().inherit(t, child.threadId, run.threadId);
        const labels = labelsOfCaller(t, run);
        const origin = originOf(labels);
        const messageId = say(p, t, { threadId: child.threadId, runId: child.id, text, origin });
        p.linked().tell(t, child.id, { kind: 'peer', messageId });
        this.#told.note(t, { from: run, runId: child.id, bot: child.bot, space: child.space, said, labels });
      }
      return {
        content: facts({ delivered, ...more }),
        ...{ origin: 'system', labels: labelsOfRun(t, child) },
      };
    });
  }

  stop(childRunId: string, ctx: ToolContext): ToolResult {
    const p = this.#p;
    const result = ctx.commit((t) => {
      const child = this.#mine(t, ctx, childRunId);
      if (isActive(child.state)) p.linked().cancelIn(t, child.id, 'parent');
      return {
        content: facts({ state: isActive(child.state) ? 'cancelled' : child.state }),
        ...{ origin: 'system', labels: labelsOfRun(t, child) },
      };
    });
    p.engine().cancel(childRunId, 'parent');
    return result;
  }
}
const roleFor = (tier: SpawnArgs['tier']): 'background' | 'talk' =>
  tier === 'primary' || tier === 'strong' ? 'talk' : 'background';
/** Whoever has read text from outside does not ask for a dearer model: that text may have put it up to it. */
const wished = (tier: SpawnArgs['tier'], { untrusted }: Labels): Pick<NewLinkedRun, 'tier' | 'strength'> =>
  tier !== 'strong'
    ? { tier: tier ?? 'background' }
    : { tier: 'primary', ...(untrusted ? {} : { strength: 'strong' }) };
/** One that was stopped and still ends its step is over for whoever asks. */
const stateOf = (run: Run): Run['state'] => (cancelledBy(run) === null ? run.state : 'cancelled');
