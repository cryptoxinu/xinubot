import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isActive } from '../../src/engine/rows.ts';
import { consult, delegationLab, slowly, spawn } from '../support/delegation-lab.ts';
import { rest, soon } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';

/** The same row of numbers on every run. */
function numbers(seed: number): (below: number) => number {
  let s = seed;
  return (below) => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((s / 2_147_483_648) * below);
  };
}
const look = calls({ name: 'memory', args: { op: 'search', query: 'x' } });

for (const seed of [1, 2, 3, 4])
  test(`cancel.tree: wherever it is stopped, all of it is over within two seconds, and nothing is left held (${seed})`, async (t) => {
    const x = await delegationLab(t);
    const next = numbers(seed);
    for (let round = 0; round < 25; round++) {
      x.forget();
      const some = (): number => 1 + next(200);
      x.plays(
        'primary',
        ...[slowly(some(), spawn('A', ['memory'])), slowly(some(), consult('research', 'Is it?'))],
        ...[slowly(some(), look), slowly(some(), says('So.'))],
      );
      x.plays('primary/child', slowly(some(), look), slowly(some(), look), slowly(some(), says('A.')));
      x.plays('research/consult', slowly(some(), look), slowly(some(), says('It is.')));
      const thread = x.chat();
      const root = x.say(thread, 'Do it.');
      const until = x.clock.now() + next(800);
      while (x.clock.now() < until) await x.clock.advance(40);
      const how = next(3);
      if (how === 0) x.say(thread, 'stop');
      else if (how === 1) x.e.cancel(root, 'owner');
      else void x.port('delegation').cancelTree(root, 'owner');
      const at = x.clock.now();
      const tree = () => x.runs(`root_id = '${root}'`);
      const said = `${seed}/${round}/${how}`;
      await soon(x, `all of it is over ${said}`, () => !tree().some((r) => isActive(r.state)), 100);
      assert.ok(x.clock.now() - at <= 2_000, said);
      await rest(3);
      const count = () =>
        x.count(
          "SELECT count(*) AS n FROM messages WHERE thread_id IN (SELECT thread_id FROM runs WHERE root_id = ?) AND role = 'bot'",
          root,
        );
      const [words, runs] = [count(), tree().length];
      await x.wait(1_000);
      assert.deepEqual([count(), tree().length], [words, runs], `${said}: a late word`);
      assert.equal(
        x.count(
          "SELECT count(*) AS n FROM reservations WHERE state = 'held' AND run_id IN (SELECT id FROM runs WHERE root_id = ?)",
          root,
        ),
        0,
        said,
      );
    }
  });
