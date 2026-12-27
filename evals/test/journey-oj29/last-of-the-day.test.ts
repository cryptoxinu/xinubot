import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { NoticeCard } from '../../../proto/gen/ts/index.ts';
import type { UsageReport } from '../../../daemon/src/engine/types.ts';
import { asksCheckpoint, checkpoint, withShortLegs } from '../../../daemon/test/support/checkpoints.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import type { ScriptEvent, Seen, Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { fakeTool, words } from '../../../daemon/test/support/tool-start.ts';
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

test('OJ29: two long tasks and money for one more leg: one goes on, the other waits and goes on after it', async (t) => {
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
  const send = async (): Promise<string> => (await d.phone.send(await d.thread(), TASK))['runId'] as string;
  const runs = [await send(), await send()];
  const all = (): Record<string, unknown>[] =>
    d.rows('SELECT id, state, needs, wait_ref, leg FROM runs WHERE id IN (?, ?) ORDER BY leg', ...runs);
  await soon(d, 'one of them waits', () => all().some((r) => r['state'] === 'needs_owner'));
  await soon(d, 'the other one is in its second leg', () => tool.ran.some((r) => r.op === 'hold'));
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
  free.resolve();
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
