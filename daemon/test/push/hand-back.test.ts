import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeRow } from '../../src/computers/rows.ts';
import { pushLab } from '../support/push-lab.ts';

const COMPUTER = 'cmp_scripted_work';

test('push.hand_back: one question for each time, and none once somebody has it or gave it back', async (t) => {
  const x = await pushLab(t);
  const { store } = x.g.host;
  const row = (gen: number, barred: boolean): void =>
    store.tx((tx) =>
      writeRow(
        ...([tx, COMPUTER] as const),
        { gen, since: 0, barred, closed: barred, runs: [], name: 'Work browser' },
        x.g.clock.now(),
      ),
    );
  const ask = (gen: number): void =>
    x.g.host.port('notify').askBack({ computer: COMPUTER, gen, space: 'work', bot: 'primary' });
  row(3, true);
  ask(3);
  ask(3);
  const [first, ...more] = await x.told(1);
  assert.deepEqual(more, []);
  assert.match(JSON.stringify(first), /Hand back/);
  assert.match(JSON.stringify(first), /xinubot:\/\/computer\/cmp_scripted_work/);
  const states = (): unknown[] =>
    x.g.rows('SELECT subject, state FROM pushes ORDER BY id').map((r) => ({ ...r }));
  assert.equal(states().length, 1);
  // It went back before the next one was due: nothing goes out for it.
  row(4, false);
  ask(4);
  await x.calm();
  assert.equal(x.apple.alerts.length, 1);
  store.tx((tx) =>
    tx.append({
      type: 'computer.changed',
      payload: { id: COMPUTER, state: 'awake', holder: 'agent', gen: 4 },
    }),
  );
  await x.calm();
  assert.deepEqual(x.g.rows("SELECT 1 FROM pushes WHERE state = 'waiting'"), []);
});
