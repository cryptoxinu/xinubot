import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endTurn, takeTurn } from '../../src/tasks/sites/pace.ts';
import { says } from '../support/loop-lab.ts';
import { memoryStart } from '../support/memory-start.ts';

const HOUR = 3_600_000;

test('purge.pace: a message that is deleted takes along which sites its run looked at, and nothing of another run', async (t) => {
  const x = await memoryStart(t);
  const look = (runId: string, origin: string): void =>
    x.tx((tx) => {
      const now = x.clock.now();
      assert.equal(takeTurn(tx, origin, { runId, now, entry: null }), null);
      endTurn(tx, origin, { runId, now });
      tx.prepare(
        `INSERT OR IGNORE INTO task_runs (id, run_id, bot, task, version, rev, plan, created_at)
         VALUES (?, ?, 'primary', 'tsk-one', '', 1, '{}', ?)`,
      ).run([x.e.newId('trn'), runId, now]);
    });
  const said = async (text: string, ...origins: string[]): Promise<string> => {
    await x.tell(x.chat(), text, says('Noted.'));
    const m = x.store.readTx((r) =>
      r.prepare("SELECT id, run_id FROM messages WHERE role = 'owner' ORDER BY id DESC LIMIT 1").get(),
    );
    for (const origin of origins) look(String(m?.['run_id']), origin);
    // The run lasts until the look is over.
    x.tx((tx) =>
      tx.prepare('UPDATE runs SET ended_at = ? WHERE id = ?').run([x.clock.now(), String(m?.['run_id'])]),
    );
    return String(m?.['id']);
  };
  await said('Find a train to Verona', 'https://rondo.example');
  await x.clock.advance(2 * HOUR);
  // Another talk is at work at the same time, at the same site and at one of its own.
  await said('Find a car in Turin', 'https://kestrel.example', 'https://wayline.example');
  await x.clock.advance(60_000);
  const flight = await said('Find a flight to Oslo', 'https://kestrel.example', 'https://larkwing.example');
  const sites = (): string[] =>
    x.store.readTx((r) =>
      r
        .prepare('SELECT origin FROM site_pace ORDER BY origin')
        .all()
        .map((s) => String(s['origin'])),
    );
  assert.equal(sites().length, 5);

  const p = x.port('purger');
  const g = await p.gather([flight]);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
  assert.deepEqual(sites(), ['https://kestrel.example', 'https://rondo.example', 'https://wayline.example']);
});
