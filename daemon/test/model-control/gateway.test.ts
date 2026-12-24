import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wholeDaemon } from '../support/whole-daemon.ts';

const MAIN = { refs: [{ provider: 'fake', model: 'main' }], mode: 'fixed' };

test('gateway.choice: what the phone chose for a talk is there when it asks, and clearing it takes it away', async (t) => {
  const x = await wholeDaemon(t, []);
  const { phone } = x;
  const id = await x.thread();
  const path = `/models/choice?role=talk&scope=thread&id=${id}&space=personal`;
  assert.equal((await phone.call('GET', path))['current'], null);
  await phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice: MAIN });
  const set = await phone.call('GET', path);
  assert.deepEqual(set['current'], MAIN);
  const resolved = set['resolved'] as { outcome: string; from: string; chain: { model: string }[] };
  assert.deepEqual([resolved.outcome, resolved.from, resolved.chain[0]?.model], ['ok', 'thread', 'main']);
  await phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id });
  assert.equal((await phone.call('GET', path))['current'], null);
});

test('gateway.everyone: preview names the bots, apply changes them in one act, undo takes it back', async (t) => {
  const { phone } = await wholeDaemon(t, []);
  const want = { role: 'talk', choice: MAIN, keepPerBot: false };
  const path = '/models/choice?role=talk&scope=everyone&space=personal';
  const { revision, changes } = await phone.change('POST', '/models/everyone/preview', want);
  assert.deepEqual(
    (changes as { bot: string }[]).map((c) => c.bot),
    ['primary'],
  );
  const done = await phone.change('POST', '/models/everyone/apply', { ...want, revision: revision ?? 0 });
  assert.deepEqual((await phone.call('GET', path))['current'], MAIN);
  const writes = (done['inverse'] as { key: object; choice: object | null }[]).map(({ key, choice }) => ({
    ...{ key },
    ...(choice === null ? {} : { choice }),
  }));
  await phone.change('POST', '/models/everyone/undo', { revision: done['revision'] ?? 0, writes } as never);
  assert.equal((await phone.call('GET', path))['current'], null);
});

test('gateway.usage: every sign-in is listed with its state', async (t) => {
  const { phone } = await wholeDaemon(t, []);
  const { profiles } = await phone.call('GET', '/models/usage');
  assert.deepEqual(
    (profiles as { provider: string; state: string }[]).map((p) => [p.provider, p.state]),
    [['fake', 'ok']],
  );
});
