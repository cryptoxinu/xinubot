import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OtherMaker } from '../../src/model-control/other-maker.ts';
import type { ModelRef } from '../../src/models/types.ts';
import { NONE } from '../../src/tools/labels.ts';
import { ITS_ID, threeModels } from '../support/three-models.ts';
import { main, says } from '../support/two-models.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

function route(d: WholeDaemon, threadId: string, first: ModelRef = main, wanted = 500_000): OtherMaker {
  const where = { space: 'personal', threadId };
  return d.store.readTx((r) => d.host.port('modelChoice').otherMaker(r, where, { first, wanted }));
}

test('second.who: every fallback is from another maker and inside the owner’s bounds', async (t) => {
  const d = await threeModels(t, []);
  const id = await d.thread();
  const other = route(d, id);
  assert.ok(other.ok);
  assert.equal(other.name, 'Plain 1');
  assert.equal(other.leftMicro, 500_000);
  assert.ok(other.chain.length > 0 && other.chain.every((ref) => ref.provider === 'other'));
  const back = route(d, id, { provider: 'other', model: 'grand-1', profile: ITS_ID });
  assert.ok(back.ok);
  assert.deepEqual(
    back.chain.map((ref) => ref.provider),
    ['fake'],
  );

  await d.phone.change('POST', '/models/automatic', { off: ['other/plain-1', 'other/grand-1'] });
  const small = route(d, id);
  assert.ok(small.ok);
  assert.deepEqual(
    small.chain.map((ref) => ref.model),
    ['swift-1'],
  );
  await d.phone.change('POST', '/models/automatic', {
    off: ['other/swift-1', 'other/plain-1', 'other/grand-1'],
  });
  const alone = route(d, id);
  assert.ok(!alone.ok);
  assert.match(alone.why, /^Only models of /);
  assert.equal(d.script.seen.length, 0);
});

test('second.stays: the owner can move outside text but cannot override the spaces it belongs to', async (t) => {
  const d = await threeModels(t, []);
  const id = await d.thread();
  const label = (spaces: string[]): void =>
    void d.store.tx((tx) =>
      tx
        .prepare('UPDATE threads SET labels = ? WHERE id = ?')
        .run([JSON.stringify({ ...NONE, spaces, untrusted: true }), id]),
    );
  label(['personal']);
  assert.ok(route(d, id).ok);
  label(['personal', 'work']);
  const refused = route(d, id);
  assert.ok(!refused.ok);
  assert.match(refused.why, /may not go to another company/);
  assert.equal(d.script.seen.length, 0);
});

test('second.money: no paid fallback above small when careful, or any choice with nothing left', async (t) => {
  const d = await threeModels(t, [says('fake')]);
  const id = await d.thread();
  assert.equal(route(d, id, main, 0).ok, false);
  await d.ask(id, 'Where should we eat in Rome?');
  await d.phone.change('POST', '/models/automatic', { carefulFromMicro: 1 });
  const small = route(d, id);
  assert.ok(small.ok);
  assert.deepEqual(
    small.chain.map((ref) => ref.model),
    ['swift-1'],
  );
  await d.phone.change('POST', '/models/automatic', { off: ['other/swift-1'] });
  assert.equal(route(d, id).ok, false);
  d.script.check();
});

test('second.maker: a different provider slug is no proof of a different company', async (t) => {
  const d = await threeModels(t, []);
  const id = await d.thread();
  assert.equal(route(d, id, { provider: 'gone', model: 'unknown' }).ok, false);
  const facts = d.host.port('modelFacts');
  const known = facts.all();
  const vendor = known.find((k) => k.ref.provider === 'fake')?.vendor ?? assert.fail('missing first maker');
  t.mock.method(facts, 'all', () => known.map((k) => ({ ...k, vendor })));
  assert.equal(route(d, id).ok, false);
  assert.equal(d.script.seen.length, 0);
});
