import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { type Paired, paired } from '../support/paired.ts';

const head = (p: Paired): number => Number(p.g.rows('SELECT max(seq) AS n FROM events')[0]?.['n']);

test('cancel: a Stop that waited leaves a run alone that a newer question from another device joined', async (t) => {
  const p = await paired(t);
  const cli = await p.add('cli');
  const thread = p.g.thread();
  const runId = (await p.phone.send(thread, 'Plan the trip'))['runId'] as string;
  const knownSeq = head(p);
  assert.equal((await cli.send(thread, 'And the hotel?'))['runId'], runId);
  const clientOpId = randomUUID();
  const stop = (): Promise<unknown> =>
    p.phone.call('POST', `/runs/${runId}/cancel`, { clientOpId, knownSeq });
  const said = { runId, stopped: false, reason: 'newer_message' };
  assert.deepEqual(await stop(), said);
  assert.deepEqual(await stop(), said, 'the same Stop again');
  assert.ok(!p.g.engine.told.some((x) => x.startsWith('cancel')));
  // The owner has seen the question now, and taps again.
  assert.deepEqual(await p.phone.change('POST', `/runs/${runId}/cancel`, { knownSeq: head(p) }), {
    ...{ runId, stopped: true },
  });
  assert.equal(p.g.engine.told.at(-1), `cancel ${runId} ${p.phone.id}`);
});

test('cancel: a later message of the same device never keeps a run, and without a number it stops as before', async (t) => {
  const p = await paired(t);
  for (const more of [{ knownSeq: head(p) }, {}]) {
    const thread = p.g.thread();
    const runId = (await p.phone.send(thread, 'Plan the trip'))['runId'] as string;
    await p.phone.send(thread, 'And the hotel?');
    const said = await p.phone.change('POST', `/runs/${runId}/cancel`, more);
    assert.deepEqual(said, { runId, stopped: true });
    assert.equal(p.g.engine.told.at(-1), `cancel ${runId} ${p.phone.id}`);
  }
});
