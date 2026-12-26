import type { TestContext } from 'node:test';
import type { CardRecord, JsonObject } from '@xinu/proto';
import { LONG_WORK } from '../../src/engine/go-on.ts';
import { type Leg, legsOf } from '../../src/engine/legs.ts';
import {
  type LongWorkNews,
  type MandateGate,
  setLongWorkNews,
  setMandateGate,
} from '../../src/engine/registry.ts';
import {
  type LegEnd,
  LegEnded,
  type RunContext,
  type RunOutcome,
  type RunPlan,
} from '../../src/engine/types.ts';
import { Planner } from '../../src/runtime/planner.ts';
import { cardRecord } from '../../src/store/index.ts';
import { type EngineTest, engineStart, phone, until } from './engine-start.ts';
import { enrol, newSigner } from './signer.ts';
import { DEVICE } from './temp-store.ts';

export const HOUR = 60 * 60_000;
export const DOLLAR = 1_000_000;

/** The engine with the planner that ships, and a worker of the test that goes from leg to leg by hand. */
export interface LegsTest extends EngineTest {
  /** One tool step; without a digest it is like no other. */
  step(ctx: RunContext, argsDigest?: string, status?: 'done' | 'failed'): void;
  /** Steps until the leg is over, and what has ended it. */
  toEnd(ctx: RunContext): LegEnd;
  spend(ctx: RunContext, micro: number): void;
  /** The checkpoint of the leg that is over. Like no other, unless it is given a digest. */
  write(ctx: RunContext, digest?: string, line?: string): void;
  /** A whole leg, its checkpoint and the way to the next one. */
  leg(ctx: RunContext, o?: { micro?: number; digest?: string; line?: string }): RunOutcome | null;
  legs(runId: string): Leg[];
  /** The lines of the owner's for this run. */
  lines(runId: string): JsonObject[];
  /** The cards with which this run waits or waited. */
  holds(runId: string): CardRecord[];
  /** A button of the one that is open. */
  tap(runId: string, action: 'go_on' | 'stop_here'): void;
  /** What the one place that speaks was told. */
  news: LongWorkNews[];
  /** What the standing orders say of a run; null for one with none. */
  mandate: { deadlineAt?: number; stands: ReturnType<MandateGate['stands']> } | null;
}

let made = 0;
export function legsOfRun(ctx: RunContext): NonNullable<RunContext['legs']> {
  if (ctx.legs === undefined) throw new Error('this run works in no legs');
  return ctx.legs;
}

export async function legsLab(t: TestContext, more: Partial<RunPlan> = {}): Promise<LegsTest> {
  const news: LongWorkNews[] = [];
  let x: LegsTest | null = null;
  x = (await engineStart(t, {
    wire(h) {
      const planner = new Planner({ store: () => h.store, clock: h.clock });
      h.provide('planner', {
        plan: (run) => ({ ...planner.plan(run), ...more }),
        words: (r, id) => planner.words(r, id),
      });
      setMandateGate({ of: () => x?.mandate ?? null, stands: () => x?.mandate?.stands ?? null });
      setLongWorkNews((_, n) => void news.push(n));
    },
    prepare: (tx) => {
      enrol(tx, newSigner(DEVICE), { at: 0 });
    },
  })) as LegsTest;
  const y = x;
  phone(y, 'UTC');
  for (const [key, dollars] of [
    ['day', 100],
    ['month', 1000],
  ] as const)
    y.limit(key, dollars);
  Object.assign(y, { news, mandate: null });
  y.step = (ctx, argsDigest = `d${++made}`, status = 'done') => {
    const s = ctx.beginStep({ kind: 'tool', tool: 'x', operation: 'y', argsDigest });
    ctx.endStep(s.id, { status });
  };
  y.toEnd = (ctx) => {
    for (;;)
      try {
        y.step(ctx);
      } catch (e) {
        if (e instanceof LegEnded) return e.by;
        throw e;
      }
  };
  y.spend = (ctx, amountMicro) => {
    const q = { runId: ctx.run.id, stepId: 'stp_1', attempt: 1, amountMicro, priceVersion: 1 };
    const got = ctx.budget.reserve(q);
    if (!got.ok) throw new Error(`refused: ${JSON.stringify(got)}`);
    ctx.budget.settle(got.id, {
      ...{ provider: 'p', model: 'm', input: 10, cachedRead: 0, cacheWrite: 0, output: 1, units: {} },
      ...{ requestBytes: 40, costMicro: amountMicro, estimated: false },
    });
  };
  y.write = (ctx, digest = `c${++made}`, line = 'Three of the nine papers are read.') => {
    legsOfRun(ctx).checkpoint({ digest, line }, () => undefined);
  };
  y.leg = (ctx, { micro = 0, digest, line } = {}) => {
    if (micro > 0) y.spend(ctx, micro);
    y.toEnd(ctx);
    y.write(ctx, digest, line);
    return legsOfRun(ctx).next(() => undefined);
  };
  y.legs = (id) => y.store.readTx((r) => legsOf(r, id));
  y.lines = (id) => y.events('run.leg').filter((e) => e['runId'] === id);
  y.holds = (id) =>
    y.store
      .readTx((r) =>
        r
          .prepare(
            `SELECT * FROM cards WHERE run_id = ? AND kind = 'notice' AND json_extract(body, '$.code') = ? ORDER BY id`,
          )
          .all([id, LONG_WORK]),
      )
      .map(cardRecord);
  y.tap = (id, action) => {
    const open = y.holds(id).filter((c) => c.state === 'open');
    const [card] = open;
    if (card === undefined || open.length > 1) throw new Error(`${open.length} cards are open`);
    y.tx((tx) => y.e.signals.answerHold(tx, card, action, DEVICE));
  };
  return y;
}

/** Waits until this run waits for the owner. */
export const waits = (x: EngineTest, id: string): Promise<void> =>
  until('the work waits', () => x.run(id).state === 'needs_owner');
