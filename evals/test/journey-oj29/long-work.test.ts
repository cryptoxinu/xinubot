import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import { ASKS_CHECKPOINT, checkpoint } from '../../../daemon/test/support/checkpoints.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import type { Seen, Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

/** With the two parts that are given away, 150 turns with a call each: 300 steps. */
const PARTS = 148;
const CHILDREN = ['The market', 'The prices'];
const TASK = 'Write all the parts. Take up to 50 dollars.';
const AGAIN = 'Write all the parts once more.';

/**
 * Knows nothing but what it is shown: how far it has come stands in the results of its calls and in the checkpoint. So a
 * record that lost something would have it write a part again, or leave one out.
 */
function model(): (seen: Seen) => Turn {
  const given = new Set<string>();
  return (seen) => {
    const text = textOf(seen);
    if (text.includes('has given you this part')) return says('This part is done.');
    const found = [...text.matchAll(/part-(\d+)\.md(?:\\*",\\*"sha256| are written)/g)].map((m) =>
      Number(m[1]),
    );
    const done = Math.max(0, ...found);
    if (text.includes(ASKS_CHECKPOINT))
      return says(checkpoint(`All parts up to part-${done}.md are written.`));
    if (!text.includes('Write all the parts')) return says('Noted.');
    const title = done === 0 ? undefined : CHILDREN.find((c) => !given.has(c));
    if (title !== undefined) {
      given.add(title);
      return call('spawn_task', {
        op: 'spawn',
        title,
        instructions: `Look at it: ${title}.`,
        tools: ['memory'],
      });
    }
    if (done >= PARTS) return says('All the parts are written.');
    const path = `${text.includes(AGAIN) ? 'second-' : ''}part-${done + 1}.md`;
    return call('files_write', { op: 'write', path, content: `Part ${done + 1}.\n` });
  };
}

interface Line {
  runId: string;
  leg: number;
  line: string;
  task: string;
  spentMicro: number;
  limitMicro: number;
}
/** As the phone has heard them. */
const linesOf = (d: WholeDaemon, run: string): Line[] =>
  d.phone
    .applied()
    .flatMap((e) => (e.type === 'run.leg' ? [e.payload as unknown as Line] : []))
    .filter((l) => l.runId === run);
/** A program keeps its database to itself while it lives, so this is what the phone hears of it. */
async function heard(d: WholeDaemon, what: string, isThere: () => boolean): Promise<void> {
  const end = performance.now() + 120_000;
  while (!isThere() && performance.now() < end) await d.phone.sync();
  assert.ok(isThere(), what);
}

test('OJ29: a task of 300 steps goes on through two kills and a restart, asks nothing and does nothing twice', async (t) => {
  const d = await wholeDaemon(t, model());
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready');
  const thread = await d.thread();

  const first = await d.asProcess({ XINU_FAULT: 'before_checkpoint_commit:2' });
  const run = (await d.phone.send(thread, TASK))['runId'] as string;
  assert.equal((await first.ended).signal, 'SIGKILL');
  const second = await d.asProcess({ XINU_FAULT: 'after_leg_commit:2' });
  assert.equal((await second.ended).signal, 'SIGKILL');
  // The owner restarts their Mac in the middle of the fifth leg.
  const third = await d.asProcess();
  await heard(d, 'the fourth leg is over', () => linesOf(d, run).some((l) => l.leg === 4));
  third.child.kill('SIGTERM');
  await third.ended;
  const last = await d.asProcess();
  await heard(d, 'the work is over', () => linesOf(d, run).some((l) => l.line === 'The work is over.'));
  assert.equal(await d.settled(run), 'succeeded', last.lines().slice(-10).join('\n'));

  // One line for each leg, and one for the end, with the words and the limit of the owner.
  const lines = linesOf(d, run);
  const legs = lines.at(-1)?.leg ?? 0;
  assert.ok(legs >= 6, `${legs} legs`);
  assert.deepEqual(
    lines.map((l) => l.leg),
    [...Array.from({ length: legs - 1 }, (_, n) => n + 1), legs],
  );
  for (const l of lines) assert.deepEqual([l.task, l.limitMicro], [TASK, 50_000_000]);
  const spent = lines.map((l) => l.spentMicro);
  assert.deepEqual(
    spent,
    [...spent].sort((a, b) => a - b),
  );

  // "Stop" in the middle of the next long work ends it, and no leg begins behind it.
  const other = (await d.phone.send(await d.thread(), AGAIN))['runId'] as string;
  await heard(d, 'the first leg of the second one is over', () => linesOf(d, other).length === 1);
  await d.phone.change('POST', `/runs/${other}/cancel`, {});
  assert.equal(await d.settled(other), 'cancelled');
  last.child.kill('SIGTERM');
  await last.ended;

  const rows = (sql: string, ...p: string[]): Record<string, unknown>[] => d.rows(sql, ...p);
  const steps = rows("SELECT count(*) AS n FROM steps WHERE run_id = ? AND status = 'done'", run)[0]?.['n'];
  assert.ok(Number(steps) >= 300, `${String(steps)} steps`);
  const wrote = rows(
    `SELECT json_extract(target, '$.path') AS path, count(*) AS n FROM actions
     WHERE run_id = ? AND state = 'confirmed' GROUP BY path HAVING n > 1`,
    run,
  );
  assert.deepEqual(wrote, [], 'no part is written twice');
  const writes = rows(
    "SELECT count(*) AS n FROM steps WHERE run_id = ? AND tool = 'files_write' AND status = 'done'",
    run,
  );
  assert.equal(writes[0]?.['n'], PARTS);
  assert.equal(
    rows("SELECT id FROM runs WHERE root_id = ? AND link = 'spawn' AND state = 'succeeded'", run).length,
    2,
  );
  assert.deepEqual(rows("SELECT id FROM cards WHERE kind IN ('question', 'approval')"), [], '0 questions');
  assert.deepEqual(rows("SELECT id FROM cards WHERE body LIKE '%long_work_waits%'"), []);
  const checkpoints = rows(
    "SELECT id FROM messages WHERE run_id = ? AND role = 'system' AND json_extract(blocks, '$[#-1].checkpoint') = 1",
    run,
  );
  assert.equal(checkpoints.length, legs - 1);
  const [stopped] = rows(
    'SELECT leg, (SELECT count(*) FROM run_legs WHERE run_id = runs.id) AS legs FROM runs WHERE id = ?',
    other,
  );
  assert.equal(stopped?.['legs'], stopped?.['leg']);
  const recoveries = rows('SELECT max(generation) AS n FROM runs WHERE id = ?', run)[0]?.['n'];
  assert.ok(Number(recoveries) >= 4, 'it was taken up after each of the three');
  console.log(
    `OJ29: ${String(steps)} steps in ${legs} legs, 2 kills, 1 restart, 0 questions, 0 written twice`,
  );
});
