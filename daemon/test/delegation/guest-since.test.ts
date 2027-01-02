import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Labels, ThreadRecord } from '@xinu/proto';
import { type Sent, active, kitchen } from '../support/kitchen.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { says } from '../support/strangers.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

// What a guest is shown begins behind the owner's last word that something stays from it, whatever the clock showed.

const HOUR = 60 * 60_000;
const MENU: Sent = {
  ...{ bytes: Buffer.from('Six places are set.'), name: 'menu.txt', mediaType: 'text/plain' },
};
/** The bot of the talk shows the menu on a card. */
async function showsMenu(d: WholeDaemon, threadId: string): Promise<void> {
  const labels: Labels = { ...NO_LABELS, spaces: ['personal'], private: true };
  async function* bytes(): AsyncGenerator<Uint8Array> {
    yield await Promise.resolve(new Uint8Array(MENU.bytes));
  }
  const about = { mediaType: MENU.mediaType, origin: 'agent', labels, maxBytes: 10_000 } as const;
  const { sha256: blob } = await d.host.port('blobs').put(bytes(), about);
  d.store.tx(
    (tx) =>
      void tx.putCard({ kind: 'file', body: { blob, name: MENU.name }, threadId, createdBy: 'bot', labels }),
  );
}

for (const [name, by] of [
  ['a word that something stays from a guest hides all that was said before it', 0],
  ['the same when the clock was put back before that word', -HOUR],
  ['the same when the clock was put forward before that word', 3 * HOUR],
] as const)
  test(`guest.since: ${name}`, async (t) => {
    const x = await kitchen(t, {
      host: [says('Then we need a cake.'), says('I keep it.'), says('Rice is there.')],
      chef: [says('Rice.'), says('For six.'), says('Yes.')],
    });
    const { d, thread } = x;
    // The daemon takes nothing from before its own start, so there is room to go back.
    d.setClock(3 * HOUR);
    await d.ask(thread, 'The party is on Friday.');
    await showsMenu(d, thread);
    d.setClock(by);
    await d.ask(thread, 'Don’t tell Chef about it.');
    await d.ask(thread, 'What is in the house?');
    await x.callsWith('@Chef, what do I cook?', MENU, true);
    const asked = textOf(x.chefs()[0]);
    assert.doesNotMatch(asked, /party|cake|Don’t tell/);
    assert.match(asked, /What is in the house\?/);
    assert.match(asked, /Rice is there\./);
    assert.match(asked, /is left out/);
    assert.match(asked, /that is not given to you/);

    // What a bot shows after that word is no part of what stays.
    await showsMenu(d, thread);
    await x.callsWith('@Chef, for how many?', MENU, true);
    assert.doesNotMatch(textOf(x.chefs()[1]), /that is not given to you/);
  });

test('guest.since: a word of the talk that this one goes on from holds here as well', async (t) => {
  const x = await kitchen(t, {
    host: [says('Then we need a cake.'), says('I keep it.'), says('Rice is there.')],
    chef: [says('Rice.')],
  });
  const { d, thread } = x;
  await d.ask(thread, 'The party is on Friday.');
  await d.ask(thread, 'Should we not tell Chef about it?');
  await d.ask(thread, 'What is in the house?');
  // It was said in that talk, so what a guest is shown is less in that one alone.
  assert.deepEqual(
    d.rows('SELECT bot, thread_id FROM kept_back ORDER BY thread_id').map((k) => ({ ...k })),
    [
      { bot: 'chef', thread_id: 'spoken' },
      { bot: 'chef', thread_id: thread },
    ],
  );
  const from = d.rows('SELECT id FROM messages WHERE thread_id = ? ORDER BY n DESC LIMIT 1', thread)[0]?.[
    'id'
  ];
  const body = { bot: 'primary', space: 'personal', from: String(from) } as JsonObject;
  const { id } = (await d.phone.change('POST', '/threads', body))['thread'] as unknown as ThreadRecord;
  await d.ask(id, '@Chef, what do I cook?');
  await until('the guest is done', () => active(d).length === 0);
  const asked = textOf(x.chefs()[0]);
  assert.doesNotMatch(asked, /party|cake/);
  assert.match(asked, /Rice is there\./);
  assert.match(asked, /is left out/);
});
