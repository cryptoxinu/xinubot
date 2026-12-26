import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { awayAt } from '../../src/bots/put-away.ts';
import type { Updates } from '../../src/update/service.ts';
import type { TakeAgain } from '../../src/update/take-again.ts';
import { type BotsTest, botsStart } from '../support/bots-start.ts';
import { fakeModule } from '../support/fake-start.ts';

/** With what the build does with the bots that a way back brings to life again. */
async function withBots(t: TestContext): Promise<BotsTest & { again: (slugs: string[]) => Promise<void> }> {
  const kinds = new Map<string, TakeAgain>();
  const b = await botsStart(t, undefined, undefined, () => [
    fakeModule('update', {
      wire(h) {
        const onAgain = (kind: string, fn: TakeAgain): void => void kinds.set(kind, fn);
        h.provide('updates', { onAgain } as unknown as Updates);
      },
    }),
  ]);
  for (const slug of ['ada', 'cook']) await b.made(slug);
  return Object.assign(b, {
    again: async (slugs: string[]) => {
      await kinds.get('bots')?.(slugs, () => undefined);
    },
  });
}
const archive = (b: BotsTest, slug: string, archived: boolean) =>
  b.route('POST /bots/{slug}/archive', {
    ...{ params: { slug }, body: { archived, clientOpId: `${slug}-${String(archived)}` } },
  });
const stateOf = (b: BotsTest, slug: string) => b.read((r) => b.port('roster').find(r, slug))?.state;

test('R-542: a bot that was put away after the copy is put away again, and that alone changes', async (t) => {
  const b = await withBots(t);
  await archive(b, 'ada', true);
  assert.deepEqual(awayAt(b.root, b.commitOf('bots/ada/BOT.yaml')), ['ada']);
  await archive(b, 'ada', false);
  assert.deepEqual(awayAt(b.root, b.commitOf('bots/ada/BOT.yaml')), []);

  // As in the data of before, where it works. One that came later is not there, and a second time changes nothing.
  const commits = b.commits();
  await b.again(['ada', 'came-later']);
  await b.again(['ada']);
  assert.deepEqual([stateOf(b, 'ada'), stateOf(b, 'cook')], ['archived', 'active']);
  assert.equal(b.commits(), commits + 1);
  assert.match(b.onDisk('bots/ada/BOT.yaml') ?? '', /^archived: true$/m);
  // One tap brings it back, as after the owner's own word.
  await archive(b, 'ada', false);
  assert.equal(stateOf(b, 'ada'), 'active');
});

test('R-542: the first bot of the older data stays, and the owner hears why', async (t) => {
  const b = await withBots(t);
  // A notice stands in a conversation.
  b.thread();
  await b.again(['primary', 'cook']);
  assert.deepEqual([stateOf(b, 'primary'), stateOf(b, 'cook')], ['active', 'archived']);
  const told = b.cards('notice').map((c) => JSON.stringify(c.body));
  assert.equal(told.filter((c) => c.includes('bot_not_put_away')).length, 1);
});
