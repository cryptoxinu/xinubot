import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LegEnded } from '../../src/engine/types.ts';
import { type LoopTest, calls, loopLab, says, textOf } from '../support/loop-lab.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const PAGES = 5;
const page = (n: number) => ({ name: 'desk', args: { op: 'read', n } });
/** Reads five pages in turn, in a run whose leg has room for three steps. */
async function reading(t: Parameters<typeof loopLab>[0]): Promise<{ x: LoopTest; read: () => unknown[] }> {
  const desk = fakeTool('desk', { read: { does: () => words('a page') } });
  const all = Array.from({ length: PAGES }, (_, n) => calls(page(n)));
  const x = await loopLab(t, [...all, says('All five are read.')], {
    tools: [desk],
    extend: (h) => {
      h.extend('planner', (p) => {
        const plan = p.plan.bind(p);
        p.plan = (run) => ({ ...plan(run), stepLimit: 3, inLegs: true });
      });
    },
  });
  x.policy.allow('desk.read');
  return { x, read: () => desk.ran.map((r) => (r.args as { n: number }).n) };
}
const errors = (x: LoopTest): string[] => x.f.lines.filter((l) => l.includes('"level":"error"'));

test('legs.end: the end of a leg goes out of the worker as it is, and is no failure of the model or of a tool', async (t) => {
  const { x } = await reading(t);
  const thread = x.thread();
  const id = await x.ask(thread, 'Read all five.');
  assert.deepEqual([x.run(id).state, x.run(id).stateReason], ['failed', 'step_limit']);
  assert.deepEqual(
    x.messages(thread).map((m) => m.role),
    ['owner'],
    'nobody is told that the model did not answer',
  );
  assert.deepEqual(errors(x), []);

  // The next run reads what became of the call that found no room, and nobody has stopped it.
  await x.ask(thread, 'Go on.');
  assert.match(textOf(x.script.seen[2]), /not started/);
  assert.doesNotMatch(textOf(x.script.seen[2]), /stopped by the owner/);
});

test('legs.next: whoever begins the next leg gets the work on where it stood', async (t) => {
  const { x, read } = await reading(t);
  const execute = x.worker.usual;
  let legs = 1;
  x.worker.usual = async (ctx) => {
    for (;;)
      try {
        return await execute(ctx);
      } catch (e) {
        if (!(e instanceof LegEnded)) throw e;
        ctx.commit((tx) => (legs = x.e.signals.nextLeg(tx, ctx.run.id)));
      }
  };
  const thread = x.thread();
  const id = await x.ask(thread, 'Read all five.');
  assert.equal(x.run(id).state, 'succeeded', errors(x).join(''));
  assert.equal(legs, 3);
  // The second and the fourth call came as the last step of a leg. The model is told that they did not run.
  assert.deepEqual(read(), [0, 2, 4]);
  assert.deepEqual(
    x.script.seen.map((s) => textOf(s).split('not started').length - 1),
    [0, 0, 1, 1, 2, 2],
  );
  assert.deepEqual(
    x.messages(thread).map((m) => m.text),
    ['Read all five.', 'All five are read.'],
  );
  x.script.check();
});
