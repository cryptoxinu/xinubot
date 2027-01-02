import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isActive } from '../../src/engine/rows.ts';
import { storedInputs } from '../../src/engine/run-states.ts';
import { delegationLab, slowly, spawn } from '../support/delegation-lab.ts';
import { rest } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';

/** The same row of numbers on every run. */
function numbers(seed: number): (below: number) => number {
  let s = seed;
  return (below) => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((s / 2_147_483_648) * below);
  };
}
const look = (n: number) => calls({ name: 'memory', args: { op: 'search', query: `number ${n}` } });
const looked = (text: string): number => [...text.matchAll(/items\\*":/g)].length;
const KILLS = 25;

for (const seed of [1, 2, 3, 4])
  test(`spawn.reentry_once: wherever the daemon is killed, a child is there once and what it brings arrives once (${seed})`, async (t) => {
    const x = await delegationLab(t);
    const next = numbers(seed);
    // Each goes on with what is left to do, as nothing of it lives through a kill but what is stored.
    x.always('primary', (text) => {
      if (text.includes('A is ready.')) return says('Got it.');
      if (!text.includes('childRunId')) return spawn('A', ['memory']);
      const n = looked(text);
      return text.includes('stay with it') && n < 4 ? slowly(100, look(n)) : says('Started.');
    });
    x.always('primary/child', (text) =>
      looked(text) > 0 ? slowly(50, says('A is ready.')) : slowly(50, look(0)),
    );
    let kills = 0;
    for (let round = 0; kills < KILLS; round++) {
      assert.ok(round < 3 * KILLS, 'most rounds end before they are killed');
      const stays = round % 2 === 0;
      const at = 1 + next(stays ? 45 : 35);
      let commits = 0;
      let dead = false;
      const said = `${seed}/${round}: ${stays ? 'the parent works on' : 'the parent has ended'}, killed after commit ${at}`;
      const thread = x.chat();
      const store = x.store;
      const unfollow = store.onCommit(() => {
        if (++commits !== at || dead) return;
        // Nothing of this daemon reaches the disk from here on.
        dead = true;
        x.e.stopping = true;
        store.close();
        store.close = () => undefined;
      });
      const root = x.say(thread, stays ? 'Split it and stay with it.' : 'Split it.');
      const isOver = (): boolean => !x.runs("state IN ('queued', 'running')").some((r) => isActive(r.state));
      for (let calm = 0; !dead && calm < 3;) {
        await x.clock.advance(20);
        await rest(2);
        calm = !dead && isOver() ? calm + 1 : 0;
      }
      unfollow();
      if (dead) {
        kills += 1;
        await x.crash();
        await x.quiet();
      }
      const here = x.runs(`thread_id = '${thread}'`);
      const children = x.runs(`parent_id = '${root}' AND link = 'spawn'`);
      assert.deepEqual(
        children.map((c) => c.state),
        ['succeeded'],
        `${said}: ${children[0]?.stateReason ?? ''}\n${x.f.lines.slice(-14).join('')}`,
      );
      assert.ok(
        here.every((r) => r.state === 'succeeded'),
        `${said}: ${JSON.stringify(here.map((r) => [r.link, r.state, r.stateReason]))}`,
      );
      // The whole talk as the model read it last holds the answer of the child in one place.
      const read = x.requests('primary').at(-1) ?? '';
      assert.equal(
        read.split(`run=\\"${children[0]?.id}`).length + read.split(`run="${children[0]?.id}`).length,
        3,
        `${said}: ${read}`,
      );
      const waiting = x.store.readTx((r) => here.flatMap((run) => storedInputs(r, run.id)));
      assert.deepEqual(waiting, [], said);
      const words = x.messages(thread).map((m) => m.text);
      assert.equal(words.filter((w) => w.endsWith('answered: A is ready.')).length, 1, said);
      assert.equal(words.filter((w) => w === 'Got it.').length, 1, `${said}: ${words.join(' | ')}`);
      assert.equal(x.count("SELECT count(*) AS n FROM reservations WHERE state = 'held'"), 0, said);
      const orphans =
        'SELECT count(*) AS n FROM runs c WHERE c.parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM runs p WHERE p.id = c.parent_id)';
      assert.equal(x.count(orphans), 0, said);
    }
  });
