import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import type { ScriptedDevice } from '../../../daemon/test/support/scripted-client.ts';
import { posting } from '../../src/world/story.ts';
import { Refused, newWorld } from '../../src/world/world.ts';

type Say = 'once' | 'deny';

async function race(t: TestContext, first: 'phone' | 'mac', says: [Say, Say]): Promise<void> {
  const w = await newWorld(t, { turns: posting() });
  const run = await w.ask('Tell them when lunch is.');
  await w.runIs(run, 'needs_owner');
  const action = await w.actionOf(run);
  const both = first === 'phone' ? [w.phone, w.mac] : [w.mac, w.phone];
  // Signed before, so that nothing lies between the two requests.
  const bodies: JsonObject[] = [];
  for (const [i, by] of both.entries())
    bodies.push(says[i] === 'once' ? await w.approval(by, action) : { decision: 'deny' });
  const sent = both.map((by, i) => by.change('POST', `/actions/${action}/decision`, bodies[i] ?? {}));
  const answers = await Promise.allSettled(sent);

  const taken = answers.findIndex((a) => a.status === 'fulfilled');
  const lost = answers.find((a) => a.status === 'rejected');
  assert.equal(answers.filter((a) => a.status === 'fulfilled').length, 1);
  const winner = both[taken] as ScriptedDevice;
  assert.ok(lost?.reason instanceof Refused, String(lost?.reason));
  assert.equal(lost.reason.code, 'conflict');
  const { resolvedBy, resolvedAt } = (lost.reason.answer.body['details'] ??
    lost.reason.answer.body) as JsonObject;
  assert.equal(resolvedBy, winner.id);
  assert.equal(typeof resolvedAt, 'number');

  await w.runIs(run, 'succeeded');
  assert.equal(w.outside.done.length, says[taken] === 'once' ? 1 : 0);
  assert.equal((await w.action(action))['state'], says[taken] === 'once' ? 'confirmed' : 'refused');
  const card = String((await w.cardOf(action))['id']);
  for (const by of both) {
    await by.sync();
    const shown = by
      .applied()
      .filter((e) => e.type === 'card.updated')
      .map((e) => e.payload as unknown as { id?: string; card?: JsonObject } & JsonObject)
      .map((p) => p.card ?? p)
      .findLast((c) => c['id'] === card);
    assert.deepEqual(
      [shown?.['state'], shown?.['resolvedBy'], shown?.['resolvedAt']],
      ['resolved', winner.id, resolvedAt],
      by.kind,
    );
  }
  assert.deepEqual(await w.faults(), []);
}

for (const says of [
  ['once', 'once'],
  ['once', 'deny'],
  ['deny', 'once'],
] as [Say, Say][])
  for (const first of ['phone', 'mac'] as const)
    test(`composition.first_answer_wins: ${first} first, ${says.join(' against ')}`, (t) =>
      race(t, first, says));
