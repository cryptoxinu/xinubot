import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelPickerAnswer, PickerModel } from '@xinu/proto';
import { ITS_ID, THREE, picker, price, threeModels } from '../support/three-models.ts';
import { NONE } from '../../src/tools/labels.ts';
import { fails, fixed, main, sign } from '../support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const at = (a: ModelPickerAnswer, model: string): PickerModel =>
  a.groups.flatMap((g) => g.models).find((m) => m.ref.model === model) ?? assert.fail(model);
const allow = (d: WholeDaemon, more: Record<string, boolean | string[]>): Promise<Record<string, unknown>> =>
  d.phone.change('POST', '/models/allow', { profile: ITS_ID, spaces: ['personal'], ...more });

test('picker: every model of every sign-in in its group, what it costs, who answers now, and why one cannot', async (t) => {
  const d = await wholeDaemon(t, [], { signIns: [THREE] });
  await d.host.need('bots');
  const id = await d.thread();
  const before = await picker(d, `scope=thread&id=${id}`);
  assert.deepEqual(
    before.groups.map((g) => [g.vendor, g.paid, g.models.length]),
    [
      ['fake', ['use'], 1],
      ['other', ['use'], 3],
    ],
  );
  assert.deepEqual([before.space, before.automatic.isChosen], ['personal', false]);
  const { answersNow, isChosen, answerMicro, paid, not } = at(before, 'main');
  assert.deepEqual([answersNow, isChosen, answerMicro, paid, not], [true, true, 11_000, 'use', undefined]);
  assert.match(before.now, /^main, because /);
  assert.deepEqual(at(before, 'swift-1').not, undefined);
  assert.deepEqual(at(before, 'plain-1').not, { text: 'Personal may not use it yet', help: 'allow' });

  // One yes for all of them, and it still does not cover one whose price nobody knows.
  assert.ok((await allow(d, { every: true }))['pendingId']);
  const { pending } = (await d.phone.call('GET', '/policy')) as unknown as { pending: { diff: string }[] };
  assert.match(
    pending[0]?.diff ?? '',
    /Personal may use every model of 127\.0\.0\.1:\d+ \(you call it Other\) through this sign-in, also those that come later, up to 30 dollars for a million tokens, within your limit of 100 dollars a day\./,
  );
  await sign(d);
  assert.deepEqual(await allow(d, { every: true }), {}, 'nothing is left to sign');
  assert.deepEqual(at(await picker(d, `scope=thread&id=${id}`), 'plain-1').not, {
    ...{ text: 'Its price is not known', help: 'price' },
  });
  price(d, 'plain-1', 3, 15);
  price(d, 'grand-1', 10, 60);
  const after = await picker(d, `scope=thread&id=${id}`);
  assert.equal(at(after, 'plain-1').not, undefined);
  assert.deepEqual(at(after, 'grand-1').not, {
    ...{ text: 'It costs more than you allowed for every model', help: 'allow' },
  });
  assert.deepEqual(
    after.groups[1]?.models.map((m) => [m.ref.model, m.strength]),
    [
      ['grand-1', 'top'],
      ['plain-1', 'middle'],
      ['swift-1', 'small'],
    ],
  );
  // Back to the models that are named.
  await allow(d, { every: false, models: ['swift-1'] });
  await sign(d);
  assert.deepEqual(at(await picker(d, `scope=thread&id=${id}`), 'plain-1').not?.help, 'allow');
});

test('picker: one that is at its limit says until when, and the one that stands in is the one that answers now', async (t) => {
  const d = await threeModels(t, [fails()]);
  const id = await d.thread();
  const choice = fixed(main, { provider: 'other', model: 'plain-1' });
  await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice });
  d.script.add({ events: [{ text: 'All the same.' }, { stop: 'end' }] });
  await d.ask(id, 'Hello');
  const a = await picker(d, `scope=thread&id=${id}`);
  const { not, isChosen, answersNow } = at(a, 'main');
  assert.ok((not?.until ?? 0) > d.host.clock.now());
  assert.match(not?.text ?? '', /^(Is at its limit|Cannot answer) until /);
  assert.deepEqual([isChosen, answersNow, at(a, 'plain-1').answersNow], [true, false, true]);
  assert.equal(at(a, 'plain-1').isChosen, false, 'it stands in, and is not the choice');
});

test('picker: in a chat that holds something of another space each model says that this may not go to it', async (t) => {
  const d = await threeModels(t, []);
  const id = await d.thread();
  d.store.tx((tx) => d.host.port('labels').add(tx, id, { ...NONE, spaces: ['work'] }, ''));
  const a = await picker(d, `scope=thread&id=${id}`);
  for (const model of ['main', 'plain-1'])
    assert.deepEqual(at(a, model).not, { text: 'What is in this chat may not go to it' });
  assert.match(a.now, /^This space may use none of the models/);
  assert.equal(a.automatic.words, 'There is no model yet that it may take here.');
  const elsewhere = await picker(d, `scope=thread&id=${await d.thread()}`);
  assert.equal(at(elsewhere, 'plain-1').not, undefined);
});

test('picker: with no sign-in at all it says so, and what is asked wrongly is refused', async (t) => {
  const d = await wholeDaemon(t, []);
  await d.host.need('bots');
  d.store.tx((tx) => tx.prepare("DELETE FROM accounts WHERE kind = 'provider'").run([]));
  const a = await picker(d, 'scope=everyone&space=personal');
  assert.deepEqual(a.groups, []);
  assert.deepEqual(a.automatic.families, []);
  assert.equal(a.automatic.words, 'There is no model yet that it may take here.');
  assert.notEqual(a.now, '');
  await assert.rejects(picker(d, 'scope=thread&id=thr_none'), { code: 'not_found' });
  for (const body of [{ off: ['nobody/nothing'] }, { askFirst: 'nobody' }])
    await assert.rejects(d.phone.change('POST', '/models/automatic', body), { code: 'invalid_argument' });
  await assert.rejects(allow(d, { every: true }), { code: 'not_found' });
});
