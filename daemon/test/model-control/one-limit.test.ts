import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { goesOnAfter, looksAgain, sends, waitsForModel } from '../support/model-away.ts';
import { accountId } from '../support/sign-in.ts';
import { cards, fails, lines, main, says, twoModels } from '../support/two-models.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const [ONE, TWO, THREE] = [accountId(''), accountId('B'), accountId('C')] as const;
const another = (id: string, label: string) => ({
  ...({ id, label, slug: 'fake', wire: 'anthropic', model: 'main', role: 'primary' } as const),
});
const spent = () => fails({ code: 'provider_quota' });
const USED_UP = /used up\. This goes on by itself/;
/** Longer than an empty account rests. */
const HOUR_MS = 3_600_000;
/** What a vendor says with an answer when the limit is nearly reached. */
const NEARLY = {
  'anthropic-ratelimit-requests-limit': '100',
  'anthropic-ratelimit-requests-remaining': '5',
};

async function talkBalanced(d: WholeDaemon, keys: readonly string[]): Promise<string> {
  const id = await d.thread();
  const choice = { refs: keys.map((profile) => ({ ...main, profile })), mode: 'balanced', headroomPct: 10 };
  await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice });
  return id;
}
/** The sign-ins that have answered or failed, in their order. */
const asked = (d: WholeDaemon): unknown[] =>
  d.rows('SELECT profile FROM usage ORDER BY rowid').map((u) => u['profile']);
const resolved = async (d: WholeDaemon, id: string): Promise<JsonObject> =>
  (await d.phone.call('GET', `/models/choice?role=talk&scope=thread&id=${id}`))['resolved'] as JsonObject;
const nameLimits = (d: WholeDaemon, limits: Record<string, string>): void =>
  d.store.tx((tx) => {
    for (const [id, name] of Object.entries(limits))
      tx.prepare("UPDATE accounts SET config = json_set(config, '$.provider.allowance', ?) WHERE id = ?").run(
        [...[name, id]],
      );
  });
const two = (t: TestContext, turns: Parameters<typeof twoModels>[1]) =>
  twoModels(t, turns, [another('B', 'Key two')]);

for (const [name, first, then] of [
  ['key 1 before key 2', ONE, TWO],
  ['key 2 before key 1', TWO, ONE],
] as const)
  test(`one_limit: of keys that take turns none goes around the limit of the other, also a message later (${name})`, async (t) => {
    const d = await two(t, [says('fake'), spent(), says('fake')]);
    const id = await talkBalanced(d, [first, then]);
    d.server.headers = NEARLY;
    assert.equal(await d.ask(id, 'One'), 'succeeded');
    d.server.headers = {};
    const run = await sends(d, id, 'Two');
    await waitsForModel(d, run, USED_UP);
    await looksAgain(d, run, id, 'Three');
    assert.equal(d.script.seen.length, 2, 'the first key draws on the same limit');
    assert.deepEqual([...new Set(asked(d))], [first, then].slice(0, asked(d).length));
    const { outcome, skipped } = await resolved(d, id);
    assert.equal(outcome, 'exhausted');
    assert.deepEqual(
      (skipped as { ref: { profile: string }; why: string }[]).map((s) => [s.ref.profile, s.why]),
      [
        [then, 'quota'],
        [first, 'limit'],
      ],
    );
    await goesOnAfter(d, run, HOUR_MS);
    d.script.check();
  });

test('one_limit: of three keys that take turns only the one with a limit of its own takes over', async (t) => {
  const d = await twoModels(
    t,
    [says('fake'), spent(), says('fake'), says('fake'), spent(), says('fake')],
    [another('B', 'Key two'), another('C', 'Key three')],
  );
  nameLimits(d, { [ONE]: 'team', [TWO]: 'team', [THREE]: 'own' });
  const id = await talkBalanced(d, [ONE, TWO, THREE]);
  d.server.headers = NEARLY;
  await d.ask(id, 'One');
  d.server.headers = {};
  assert.equal(await d.ask(id, 'Two'), 'succeeded');
  assert.equal(await d.ask(id, 'Three'), 'succeeded');
  assert.equal((await resolved(d, id))['outcome'], 'ok');
  assert.deepEqual(((await resolved(d, id))['now'] as JsonObject)['profile'], THREE);
  const run = await sends(d, id, 'Four');
  await waitsForModel(d, run, USED_UP);
  await looksAgain(d, run, id, 'Five');
  assert.equal(d.script.seen.length, 5, 'two limits are reached, and key 1 draws on one of them');
  assert.equal((await resolved(d, id))['outcome'], 'exhausted');
  await goesOnAfter(d, run, HOUR_MS);
  d.script.check();
});

test('one_limit: the card that asks who may write names no other key of the limit that is reached', async (t) => {
  const d = await two(t, [spent()]);
  const id = await d.thread();
  await d.ask(id, 'Hello');
  const [run] = d.rows('SELECT id FROM runs WHERE thread_id = ?', id);
  const ask = () =>
    d.store.tx((tx) =>
      d.host.port('modelChoice').askForWriting(tx, {
        ...{ threadId: id, runId: String(run?.['id']), bot: 'primary', space: 'personal' },
      }),
    );
  ask();
  assert.equal(cards(d, 'model_picker', id).length, 0, 'there is nothing to choose');
  assert.match(lines(d, id).at(-1) ?? '', /No other model may write it now\.$/);
  nameLimits(d, { [ONE]: 'team', [TWO]: 'own' });
  ask();
  const [card] = cards(d, 'model_picker', id);
  assert.deepEqual(
    (card?.body['options'] as { ref: JsonObject }[]).map((o) => o.ref['profile']),
    [TWO],
  );
});
