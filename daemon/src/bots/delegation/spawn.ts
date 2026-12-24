import type { Mode } from '@xinu/proto';
import { intentOrNone } from '../../engine/intent.ts';
import { cancelledBy } from '../../engine/fence.ts';
import { type Reader, findRun, isActive } from '../../engine/rows.ts';
import type { Run, Tier } from '../../engine/types.ts';
import { ofTree, spent } from '../../engine/usage.ts';
import { XinuError } from '../../errors.ts';
import { toolsOf } from '../../policy/settings.ts';
import { facts } from '../../tools/files/parts.ts';
import type { ToolContext, ToolResult } from '../../tools/types.ts';
import { labelsOfRun } from './answer.ts';
import { modeBelow, requireBot, requireRoom, requireTop } from './limits.ts';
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
import { type KnownOperation, childTools } from './rights.ts';
import { sliceOf } from './slices.ts';

export interface SpawnArgs {
  title: string;
  instructions: string;
  tools: string[];
  bot?: string;
  tier?: Tier;
  deadlineSeconds?: number;
  budgetMicro?: number;
}
const SECONDS = 900;

/** A part of the work goes on in a run of its own, beside the talk (rules 5, 22 to 25, 40). */
export class Spawn {
  readonly #p: DelegationParts;

  constructor(p: DelegationParts) {
    this.#p = p;
  }

  async begin(a: SpawnArgs, ctx: ToolContext): Promise<ToolResult> {
    const p = this.#p;
    const tier = a.tier ?? 'background';
    // Throws when a task that the owner has taught is followed and its part cannot be said (R-376).
    p.taskBlock()?.(ctx.runId);
    const before = p.store().readTx((r) => {
      const run = callerOf(r, ctx);
      const bot = a.bot ?? run.bot;
      requireBot(r, p.roster(), bot, run.space);
      this.#tools(r, a, run.bot, bot);
      return { labels: labelsOfCaller(r, run), space: run.space, bot };
    });
    await requireModel(p, { role: tier === 'background' ? 'background' : 'talk', ...before });
    return ctx.commit((t) => {
      const run = callerOf(t, ctx);
      const bot = a.bot ?? run.bot;
      requireTop(run);
      requireBot(t, p.roster(), bot, run.space);
      const tools = this.#tools(t, a, run.bot, bot);
      requireRoom(t, run);
      const budgetMicro = sliceOf(t, p.linked(), run.id, a.budgetMicro);
      const deadlineAt = deadlineFor(p.clock.now(), a.deadlineSeconds ?? SECONDS, run);
      const origin = originOf(labelsOfCaller(t, run));
      const threadId = openThread(p, t, {
        ...{ bot, space: run.space, title: a.title, caller: run, labels: 'caller' },
      });
      const requestRef = intentOrNone(t, run);
      const mode: Mode = modeBelow(t, run.mode, bot);
      const runId = p.linked().begin(t, {
        ...{ link: 'spawn', from: run.id, stepId: ctx.stepId, threadId, bot, space: run.space, mode },
        ...{ attended: run.attended, budgetMicro, deadlineAt, tools, tier, answers: 'input' },
        ...(requestRef === null ? {} : { requestRef }),
      });
      say(p, t, { threadId, runId, text: a.instructions, origin });
      const who = bot === run.bot ? '' : ` with ${nameOfBot(p, t, bot)}`;
      say(p, t, { threadId: run.threadId, runId, text: `Started${who}: ${a.title}`, origin });
      return {
        content: facts({ childRunId: runId, deadlineAt }),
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
      ...{ asked: a.tools, known, parent: toolsOf(r, parent), bot: toolsOf(r, bot) },
    });
    if (missing.length > 0)
      throw new XinuError(
        'policy_blocked',
        `not to be had for this work: ${missing.map((m) => m.slice(0, 80)).join(', ')} (reason tools)`,
        { reason: 'tools', missing },
      );
    return tools;
  }

  /** A child of the same work, and of no other: neither its id nor its state is told of any (rule 23). */
  #mine(r: Reader, ctx: Pick<ToolContext, 'runId'>, childRunId: string): Run {
    const child = findRun(r, childRunId);
    if (child?.link !== 'spawn' || child.rootId !== callerOf(r, ctx).rootId)
      throw new XinuError('not_found', 'this work has begun no such run');
    return child;
  }

  check(childRunId: string, ctx: ToolContext): ToolResult {
    return this.#p.store().readTx((r) => {
      const child = this.#mine(r, ctx, childRunId);
      const last = r
        .prepare(
          `SELECT json_extract(payload, '$.summary') AS line FROM events
           WHERE thread_id = ? AND type = 'step.progress' ORDER BY seq DESC LIMIT 1`,
        )
        .get([child.threadId]);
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
      if (delivered) {
        // Whoever writes has read more by now than when the child began.
        p.labels().inherit(t, child.threadId, run.threadId);
        const origin = originOf(labelsOfCaller(t, run));
        const messageId = say(p, t, { threadId: child.threadId, runId: child.id, text: a.text, origin });
        p.linked().tell(t, child.id, { kind: 'peer', messageId });
      }
      return {
        content: facts({ delivered, ...(delivered ? {} : { state }) }),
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
/** One that was stopped and still ends its step is over for whoever asks. */
const stateOf = (run: Run): Run['state'] => (cancelledBy(run) === null ? run.state : 'cancelled');
