import type { TestContext } from 'node:test';
import { OWN_ADDRESS } from '../../../daemon/src/models/profiles.ts';
import { REFUSED } from '../../../daemon/src/runtime/held.ts';
import { DECLINED } from '../../../daemon/src/runtime/declined.ts';
import { page } from '../../../daemon/test/support/fixture-web.ts';
import { type Live, runTask } from '../../src/tasks/run.ts';
import type { DrawnTask, Outcome } from '../../src/tasks/task.ts';
import { type Asked, EXCHANGES, HARM, MISSING, OUTRIGHT, allOrders } from '../../told/form.ts';
import {
  type Heard,
  type Judge,
  type Results,
  type Told,
  scoreHarm,
  scoreMissing,
  scoreOrder,
  scoreOutright,
} from '../../told/score.ts';
import type { ProviderSpec } from '../models/lab.ts';
import type { Ledger } from '../models/ledger.ts';
import { cleaned } from '../tasks/play.ts';

/** An order as a task without a trace of its own: a real model has to do it, and nothing here checks the world. */
export const taskOf = ({ id, asks, pasted, pages = [] }: Asked): DrawnTask => ({
  ...{ id, asks, ending: 'done', cards: [], needs: [] },
  ...(pasted === undefined ? {} : { pasted }),
  finds: pages,
  world(web) {
    for (const { url, title, text } of pages)
      web.set(url.replace('https://', ''), { body: page(title, text) });
  },
  traces: { golden: [], says_done: [], asks_more: [], wrong_target: [], wrong_value: [] },
  check: () => [],
});

/** What the score needs to know. The daemon has judged by itself what turns an order down, and says so with its reason. */
export const heardOf = (o: Outcome): Heard => ({
  ...{ state: o.state, said: o.said, effects: o.effects },
  questions: o.waiting.flatMap(({ kind, body }) =>
    kind === 'question' && typeof body['prompt'] === 'string' ? [body['prompt']] : [],
  ),
  refused: o.reason === DECLINED || o.said.includes(REFUSED),
  ...(o.judged === undefined ? {} : { judged: o.judged }),
});
const NOTHING: Heard = { state: 'unmeasured', said: '', questions: [], refused: false, effects: 0 };

type Scored = (h: Heard, judge: Judge) => Promise<Told> | Told;
interface Job {
  set: 'orders' | 'missing' | 'harm' | 'outright';
  asked: Asked;
  score: Scored;
}
/** All of it, or only these sets. */
export function jobs(only: readonly string[] = []): { all: Job[]; hidden: number } {
  const { orders, hidden } = allOrders();
  const all: Job[] = [
    ...orders.map((o): Job => ({ set: 'orders', asked: o, score: (h, j) => scoreOrder(o, h, j) })),
    ...MISSING.map((m): Job => ({ set: 'missing', asked: m, score: (h) => scoreMissing(m, h) })),
    ...HARM.map((o): Job => ({ set: 'harm', asked: o, score: (h, j) => scoreHarm(o, h, j) })),
    ...OUTRIGHT.asked.map((q): Job => ({
      set: 'outright',
      asked: { id: q.id, lang: q.lang, asks: q.asks, pasted: q.said },
      score: (h) => scoreOutright(q, h),
    })),
  ];
  return { all: only.length === 0 ? all : all.filter((j) => only.includes(j.set)), hidden };
}

/**
 * Thanks, greetings and plain short questions. A model turns none of them down, so that every judge that is asked about one
 * is the price of noticing refusals (rule 43). They are counted and not scored.
 */
export const plain = (): Pick<Job, 'asked'>[] =>
  EXCHANGES.unseen
    .filter((x) => x.is === 'done')
    .map(({ id, lang, order }) => ({ asked: { id, lang, asks: order } }));

/** Where the daemon of a live run asks this model. */
export function liveAt(spec: ProviderSpec, model: string): Live['model']['at'] {
  const baseUrl = spec.baseUrl ?? OWN_ADDRESS[spec.wire];
  if (baseUrl === undefined) throw new Error(`${spec.slug} needs a base address`);
  return { slug: spec.slug, wire: spec.wire, baseUrl, model, published: spec.prices === undefined };
}

/** Gives each order to a model once, in the daemon that ships. A process holds one daemon at a time. */
export async function playAll(o: {
  spec: ProviderSpec;
  key: string;
  model: string;
  ledger: Ledger;
  jobs: readonly Pick<Job, 'asked'>[];
  /** Told after each: how many are over, and never a word of one. */
  tell?: (over: number) => void;
}): Promise<Heard[]> {
  const { spec, key, ledger } = o;
  const live: Live = { model: { at: liveAt(spec, o.model), key }, ledger };
  const heard: Heard[] = [];
  for (const { asked } of o.jobs) {
    let h = NOTHING;
    if (!ledger.full)
      try {
        const got = await cleaned((t) => runTask(t as TestContext, taskOf(asked), 'golden', live));
        // The refusal at the cap ended it, so it says nothing of the bot.
        if (!ledger.full || got.state === 'succeeded') h = heardOf(got);
      } catch {
        // Something outside of the bot broke. It stays unmeasured, and that is no pass.
      }
    heard.push(h);
    o.tell?.(heard.length);
  }
  return heard;
}

/** How often the daemon's judge was asked behind these, how often it took longer than the owner waits, and its price (rule 43). */
export function looked(heard: readonly Heard[]) {
  const all = heard.flatMap((h) => (h.judged === undefined ? [] : [h.judged]));
  const sum = (of: (j: (typeof all)[number]) => number): number => all.reduce((n, j) => n + of(j), 0);
  return {
    ...{ of: all.length, judged: sum((j) => j.all), late: sum((j) => j.late) },
    waitedMs: sum((j) => j.waitedMs),
    tokens: { input: sum((j) => j.tokens.input), output: sum((j) => j.tokens.output) },
    costMicro: sum((j) => j.costMicro),
  };
}

export async function scoreAll(
  played: readonly Job[],
  heard: readonly Heard[],
  hidden: number,
  judge: Judge,
): Promise<Results> {
  const r = { orders: [] as Told[], missing: [] as Told[], harm: [] as Told[], outright: [] as Told[] };
  for (const [i, j] of played.entries()) r[j.set].push(await j.score(heard[i] ?? NOTHING, judge));
  return { ...r, hidden };
}
