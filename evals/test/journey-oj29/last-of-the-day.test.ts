import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, NoticeCard } from '../../../proto/gen/ts/index.ts';
import type { UsageReport } from '../../../daemon/src/engine/types.ts';
import { asksCheckpoint, checkpoint, withShortLegs } from '../../../daemon/test/support/checkpoints.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import type { ScriptEvent, Seen, Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { type FakeTool, fakeTool, words } from '../../../daemon/test/support/tool-start.ts';
import { type WholeDaemon, wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';

const TASK = 'Do the long work.';
const DOLLAR = 1_000_000;
type Usage = Pick<UsageReport, 'limits'>;
/** One dollar at the price of the test's model, and a little for what was sent. */
const DEAR: ScriptEvent = { usage: { input: 1000, output: 200_000 } };

const desk = (op: string, ...more: ScriptEvent[]): Turn => ({
  events: [{ tool_call: { name: 'desk', args: { op } } }, ...more, { stop: 'tool_calls' }],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

/** A first leg of one dollar, and a second one that is held until the test lets it go. */
function model(seen: Seen): Turn {
  const text = textOf(seen);
  if (asksCheckpoint(seen)) return says(checkpoint('The first half is written.'));
  if (!text.includes(TASK)) return says('Noted.');
  if (text.includes('The first half is written.'))
    return text.includes('desk-let-go') ? says('All of it is written.') : desk('hold');
  return text.includes('desk-has-worked') ? desk('meet') : desk('work', DEAR);
}

async function soon(d: WholeDaemon, what: string, isSo: () => boolean): Promise<void> {
  const end = performance.now() + 60_000;
  while (!isSo() && performance.now() < end) await d.phone.sync();
  assert.ok(isSo(), `${what} ${d.lines.slice(-8).join('')}`);
}

type Row = Record<string, unknown>;
interface Two {
  d: WholeDaemon;
  tool: FakeTool;
  runs: string[];
  /** The rows of the two, the one that waits first. */
  all: () => Row[];
  /** Lets the one that works end without having used what its leg keeps. */
  letGo: () => void;
}
/** Two tasks that have spent a dollar each on a day of 3.50. One is in its second leg, and the other waits for money. */
async function two(t: TestContext, prepare: (d: WholeDaemon) => void = () => undefined): Promise<Two> {
  const [met, free] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let there = 0;
  const after = async (gate: Promise<void>, said: string) => {
    await gate;
    return words(said);
  };
  const tool = fakeTool('desk', {
    work: { does: () => words('desk-has-worked') },
    // Both have spent their dollar before either of them asks for more.
    meet: {
      does: () => {
        there += 1;
        if (there === 2) met.resolve();
        return after(met.promise, 'met');
      },
    },
    hold: { does: () => after(free.promise, 'desk-let-go') },
  });
  const d = await wholeDaemon(t, model, {
    ...{ tools: [tool], ceilingMicro: 3.5 * DOLLAR },
    swap: (m) => (m.name === 'agent-loop' ? withShortLegs(m, 4) : m),
  });
  t.after(() => {
    met.resolve();
    free.resolve();
  });
  prepare(d);
  const send = async (): Promise<string> => (await d.phone.send(await d.thread(), TASK))['runId'] as string;
  const runs = [await send(), await send()];
  const all = (): Row[] =>
    d.rows(
      'SELECT id, state, needs, wait_ref, leg, budget_micro FROM runs WHERE id IN (?, ?) ORDER BY leg',
      ...runs,
    );
  await soon(d, 'one of them waits', () => all().some((r) => r['state'] === 'needs_owner'));
  await soon(d, 'the other one is in its second leg', () => tool.ran.some((r) => r.op === 'hold'));
  return { d, tool, runs, all, letGo: () => free.resolve() };
}

test('OJ29: two long tasks and money for one more leg: one goes on, the other waits and goes on after it', async (t) => {
  const { d, tool, runs, all, letGo } = await two(t);
  const [waits, works] = all();
  assert.deepEqual([waits?.['needs'], waits?.['wait_ref'], waits?.['leg']], ['limit', 'budget', 1]);
  assert.deepEqual([works?.['state'], works?.['leg']], ['running', 2]);
  assert.equal(tool.ran.filter((r) => r.op === 'hold').length, 1);
  const cards = d.rows(
    "SELECT body, run_id FROM cards WHERE state = 'open' AND body ->> '$.code' = 'long_work_waits'",
  );
  assert.deepEqual(
    cards.map((c) => c['run_id']),
    [waits?.['id']],
  );
  assert.equal((JSON.parse(String(cards[0]?.['body'])) as NoticeCard).raise?.limit, 'day');

  /** What the owner reads of the day: with what the leg keeps for itself. */
  const held = async (): Promise<number> => {
    const { limits } = (await d.phone.call('GET', '/usage')) as unknown as Usage;
    return limits.find((l) => l.limit === 'day')?.heldMicro ?? -1;
  };
  const kept = await held();
  assert.ok(kept > 0.9 * DOLLAR && kept < 1.1 * DOLLAR, `${kept}`);

  // The first one ends without having used it, and nobody has to do anything for the other one.
  letGo();
  for (const run of runs)
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(await held(), 0);
  assert.deepEqual(
    all().map((r) => r['leg']),
    [2, 2],
  );
  assert.deepEqual(
    d.rows("SELECT id FROM cards WHERE state = 'open' AND kind IN ('question', 'approval')"),
    [],
  );
});

test('OJ29: a limit signed for every run stands as it was signed, and the phone reads what the day leaves of it', async (t) => {
  const signs = (d: WholeDaemon): void =>
    d.store.tx((tx) =>
      signed(tx, { kind: 'limit', key: 'run', value: { ceilingMicro: 3 * DOLLAR }, at: d.host.clock.now() }),
    );
  const { d, runs, all, letGo } = await two(t, signs);
  assert.deepEqual(
    all().map((r) => r['budget_micro']),
    [3 * DOLLAR, 3 * DOLLAR],
  );
  const limitOf = (run: unknown): number =>
    d.phone
      .applied()
      .flatMap((e) => (e.type === 'run.leg' && e.payload.runId === run ? [e.payload] : []))
      .at(-1)?.limitMicro ?? -1;
  // Of the day 3.50: a dollar is spent by each, and the other one keeps one more.
  const [waits] = all();
  const near = (micro: number, dollars: number): void =>
    assert.ok(Math.abs(micro - dollars * DOLLAR) < 0.1 * DOLLAR, `${micro} is not about ${dollars} dollars`);
  const [card] = d.rows(
    "SELECT body FROM cards WHERE state = 'open' AND body ->> '$.code' = 'long_work_waits'",
  );
  const { text, raise } = JSON.parse(String(card?.['body'])) as NoticeCard;
  near(Number(/ of \$([\d.]+)\. /.exec(text)?.[1]) * DOLLAR, 1.5);
  assert.equal(raise?.limit, 'day', 'the limit of the run is not what holds it');

  // One that begins now, with half a dollar left of the day, has the whole limit as well.
  const late = (await d.phone.send(await d.thread(), 'What is new?'))['runId'] as string;
  const row = (): Row | undefined => d.rows('SELECT state, budget_micro FROM runs WHERE id = ?', late)[0];
  await soon(d, 'the late one has begun', () => !['queued', undefined].includes(row()?.['state'] as string));
  assert.equal(row()?.['budget_micro'], 3 * DOLLAR, 'begun beside the others, and with the limit as signed');

  letGo();
  for (const run of [...runs, late])
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  // The dollar that was kept is free again, and nobody has signed anything for that.
  await soon(d, 'its last line is here', () => limitOf(waits?.['id']) > 2 * DOLLAR);
  near(limitOf(waits?.['id']), 2.5);
  assert.deepEqual(d.rows("SELECT key FROM policy_items WHERE kind = 'limit' AND key LIKE 'run:%'"), []);
});

test('OJ29: a lower word of the owner counts after a limit that they signed for the same task', async (t) => {
  const { d, runs, all, letGo } = await two(t);
  const works = all().find((r) => r['state'] === 'running')?.['id'] as string;
  const thread = d.rows('SELECT thread_id FROM runs WHERE id = ?', works)[0]?.['thread_id'] as string;
  const raise = { kind: 'limit' as const, limit: 'run', runId: works, ceilingMicro: 9 * DOLLAR };
  await d.phone.change('POST', '/limits/raise', {
    authority: d.phone.own(raise) as unknown as JsonObject,
  });
  await d.phone.send(thread, 'Take up to 2 dollars.');
  letGo();
  for (const run of runs)
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  const last = (): number | undefined =>
    d.phone
      .applied()
      .flatMap((e) => (e.type === 'run.leg' && e.payload.runId === works ? [e.payload] : []))
      .findLast((l) => l.line === 'The work is over.')?.limitMicro;
  await soon(d, 'its last line is here', () => last() !== undefined);
  // The day alone would leave it half a dollar more.
  assert.equal(last(), 2 * DOLLAR);
});
