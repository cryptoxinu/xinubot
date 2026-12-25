import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RUNS_OF } from '../../src/gateway/devices.ts';
import { DEVICE, tempStore, typed } from '../support/temp-store.ts';

test('disowned.runs_of: the runs of a stranger with a long talk are found in one pass over its events', async (t) => {
  const s = tempStore(t);
  const thread = s.thread();
  const COUNT = 400;
  s.store.tx((tx) => {
    for (let n = 0; n < COUNT; n++)
      tx.acceptOwnerMessage({
        ...{ deviceId: DEVICE, clientOpId: `op-${n}`, threadId: thread, blocks: typed(`Line ${n}`) },
      });
  });
  s.raw((db) => {
    db.exec('PRAGMA foreign_keys = OFF');
    // Each message is given to the same run later, as the engine does it.
    db.prepare("UPDATE messages SET run_id = 'run_of_the_test'").run();
    const events = Number(db.prepare('SELECT count(*) AS n FROM events').get()?.['n']);
    assert.ok(events >= COUNT);
    // What the query reads of an event it reads with this, so its calls are the events that it visits.
    let read = 0;
    db.function('json_extract', { deterministic: true }, (json, path) => {
      read++;
      const at = (path as string).slice(2).split('.');
      const v = at.reduce<unknown>(
        (o, k) => (o as Record<string, unknown> | null)?.[k],
        JSON.parse(json as string),
      );
      return v === undefined ? null : (v as string | null);
    });
    const runs = db.prepare(RUNS_OF).all(JSON.stringify([DEVICE]));
    assert.deepEqual(
      runs.map((r) => r['id']),
      ['run_of_the_test'],
    );
    assert.ok(read > 0 && read <= 2 * events, `${read} reads of ${events} events`);
  });
});
