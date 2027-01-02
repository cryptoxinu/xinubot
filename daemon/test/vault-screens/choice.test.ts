import assert from 'node:assert/strict';
import { type TestContext, describe, test } from 'node:test';
import type { JsonObject, VaultEnvelope, VaultItem, VaultWrap } from '@xinu/proto';
import { withoutBot } from '../../src/vault/choice.ts';
import { KINDS, type Kind } from '../../src/vault/kinds.ts';
import { live, rowsOf } from '../support/lived.ts';
import { textOf } from '../support/fake-vault.ts';
import { Refused, until } from '../support/scripted-client.ts';
import { type VaultLab, vaultLab } from '../support/vault-lab.ts';
import { vaultOwner } from '../support/vault-owner.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const WIFI = 'the wifi password at the cabin is quillmast7';
const ASK = { places: [], everyBot: true, bots: [] };

const listed = async (x: VaultLab): Promise<VaultItem[]> =>
  (await x.phone.call('GET', '/vault/items'))['items'] as unknown as VaultItem[];

/** A vault that is set up, with one item. */
async function ready(t: TestContext): Promise<{ x: VaultLab; id: string }> {
  const x = await vaultLab(t);
  await x.setUp();
  await x.say(x.g.thread(), WIFI);
  return { x, id: x.items()[0]?.id ?? '' };
}
const wrapIn = (x: VaultLab): unknown => x.g.rows('SELECT host_wrap FROM vault_versions')[0]?.['host_wrap'];

test('choice.starts_ask: every kind starts at "Ask me", and every kind can be on "Always"', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  for (const kind of Object.keys(KINDS) as Kind[]) {
    const { secret, plain } = KINDS[kind];
    const fields = [{ name: secret[0] ?? plain[0] ?? '', value: `made up ${kind} 4417` }];
    await x.phone.change('POST', '/secrets/vault', {
      item: { kind, title: `A ${kind}`, fields, space: 'personal' },
    });
  }
  const items = await listed(x);
  assert.deepEqual(new Set(items.map((i) => i.kind)), new Set(Object.keys(KINDS)));
  for (const i of items) {
    assert.deepEqual([i.kind, i.choice, i.everyBot, i.places], [i.kind, 'ask', true, []]);
    await x.choose(i.id, 'always');
  }
  assert.ok((await listed(x)).every((i) => i.choice === 'always'));
});

test('choice.always_signed: "Always" is what the owner signed for this item, and no row can say it', async (t) => {
  const { x, id } = await ready(t);
  await assert.rejects(x.choose(id, 'always', null), { code: 'needs_approval' });
  const signed = await x.signChoice(id, 'always');
  const post = (item: string, authority: object): Promise<JsonObject> =>
    x.phone.change('POST', `/vault/items/${item}/choice`, { authority: authority as JsonObject });
  await assert.rejects(
    post(id, { ...signed, body: signed.body.replace('"everyBot":true', '"everyBot":false') }),
    {
      code: 'bad_signature',
    },
  );
  await assert.rejects(x.choose(id, 'always', { version: 2 }), { code: 'conflict' });
  await x.say(x.g.thread(), 'the alarm code is 447182');
  const other = x.items().find((i) => i.id !== id)?.id ?? '';
  await assert.rejects(post(other, signed), { code: 'approval_mismatch' });
  assert.equal(x.mac.vault.chosen.size, 0);

  // The database is changed by hand: the daemon says "Ask me", and Xinu Host never heard of it.
  x.g.host.store.tx((tx) => tx.prepare("UPDATE vault_items SET choice = 'always' WHERE id = ?").run([id]));
  assert.equal((await listed(x)).find((i) => i.id === id)?.choice, 'ask');
  // The signature of another item does not carry over either.
  await x.choose(other, 'always', { places: [{ kind: 'command', prefix: ['gh'] }] });
  x.g.host.store.tx((tx) =>
    tx
      .prepare(
        `UPDATE vault_items SET (choice, choice_body, choice_key_id, choice_signature) =
           (SELECT choice, choice_body, choice_key_id, choice_signature FROM vault_items WHERE id = ?) WHERE id = ?`,
      )
      .run([other, id]),
  );
  const now = await listed(x);
  assert.equal(now.find((i) => i.id === id)?.choice, 'ask');
  const its = now.find((i) => i.id === other);
  assert.deepEqual([its?.choice, its?.places], ['always', [{ kind: 'command', prefix: ['gh'] }]]);
  assert.equal(x.mac.vault.chosen.get(id), undefined);
  // Nor is one taken in under another item's name, before Xinu Host even hears of it.
  const swapped = await x.signChoice(other, 'always');
  const calls = x.mac.calls.length;
  await assert.rejects(post(id, swapped), { code: 'approval_mismatch' });
  assert.equal(x.mac.calls.length, calls);

  // A signature counts once, so an old one brings nothing back.
  await x.choose(id, 'never', null);
  const again = await x.signChoice(id, 'ask');
  await post(id, again);
  await x.choose(id, 'never', null);
  await assert.rejects(post(id, again), { code: 'conflict' });
  assert.equal((await listed(x)).find((i) => i.id === id)?.choice, 'never');
});

test('choice.back_at_once: after "Ask me" Xinu Host holds no way in and the item has a new key', async (t) => {
  const { x, id } = await ready(t);
  assert.equal(wrapIn(x), null);
  await x.choose(id, 'always');
  const wrap = JSON.parse(String(wrapIn(x))) as VaultWrap;
  const [row] = x.g.rows('SELECT envelope FROM vault_versions');
  const before = JSON.parse(String(row?.['envelope'])) as VaultEnvelope;
  assert.equal(x.mac.vault.read(before, wrap)['password'], 'quillmast7');

  await x.phone.connect();
  const answer = await x.choose(id, 'ask', null);
  assert.equal((answer['item'] as unknown as VaultItem).choice, 'ask');
  assert.equal(wrapIn(x), null);
  const after = JSON.parse(
    String(x.g.rows('SELECT envelope FROM vault_versions')[0]?.['envelope']),
  ) as VaultEnvelope;
  assert.notEqual(textOf(after.owner), textOf(before.owner));
  assert.throws(() => x.mac.vault.read(after, wrap));
  assert.equal((await x.open(id))['password'], 'quillmast7');
  // The next version has no way in for the Mac.
  await x.say(x.g.thread(), 'the wifi password at the cabin is quillmast8');
  assert.deepEqual(
    new Set(x.g.rows('SELECT host_wrap FROM vault_versions').map((v) => v['host_wrap'])),
    new Set([null]),
  );
  assert.ok(x.g.rows("SELECT body FROM audit_log WHERE kind = 'vault'").length > 2);
});

test('choice.new_value: "Always" ends with the value that it was signed for, the list says so, and a new signature brings it back', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  // The site and the user name the item, so another password for them is its new value.
  const login = (password: string): string => `netflix.com sam@example.com / ${password}`;
  await x.say(x.g.thread(), login('Trout77!x'));
  const id = x.items()[0]?.id ?? '';
  const bots = { everyBot: false, bots: ['primary'] };
  await x.choose(id, 'always', bots);
  const old = JSON.parse(String(wrapIn(x))) as VaultWrap;
  const card = (): Record<string, unknown>[] =>
    x.g.rows("SELECT state, body FROM cards WHERE json_extract(body, '$.code') = 'vault_new_value'");
  // The same value again is no new one.
  await x.say(x.g.thread(), login('Trout77!x'));
  assert.deepEqual([(await itemOf(x, id))?.choice, card()], ['always', []]);

  await x.say(x.g.thread(), login('Salmon88!y'));
  const item = await itemOf(x, id);
  assert.deepEqual([item?.version, item?.choice, item?.everyBot, item?.bots], [2, 'ask', false, ['primary']]);
  const list = await x.phone.call('GET', '/vault/items');
  assert.deepEqual([list['wereAlways'], list['renewed']], [[id], [id]]);
  assert.deepEqual(
    card().map((c) => c['state']),
    ['open'],
  );
  // Xinu Host hears it by itself, and has a way into neither value.
  await x.g.clock.advance(3000);
  await until(() => x.mac.vault.chosen.get(id)?.choice === 'ask', '"Ask me" at Xinu Host');
  await until(
    () => x.g.rows('SELECT 1 FROM vault_versions WHERE host_wrap IS NOT NULL').length === 0,
    'no way in',
  );
  for (const v of x.g.rows('SELECT envelope FROM vault_versions'))
    assert.throws(() => x.mac.vault.read(JSON.parse(String(v['envelope'])) as VaultEnvelope, old));

  await x.choose(id, 'always', bots);
  const now = await x.phone.call('GET', '/vault/items');
  assert.deepEqual([now['wereAlways'], now['renewed']], [undefined, undefined]);
  assert.equal((await itemOf(x, id))?.choice, 'always');
  assert.deepEqual(
    card().map((c) => c['state']),
    ['resolved'],
  );
});

test('choice.new_value: a form ends "Always" as well, and one signature after it holds for the new value', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const add = async (value: string): Promise<string> => {
    const answer = await x.phone.change('POST', '/secrets/vault', {
      item: {
        ...{ kind: 'login', space: 'personal', title: 'Shop', site: 'https://shop.example' },
        fields: [
          { name: 'user', value: 'sam' },
          { name: 'password', value },
        ],
      },
    });
    return (answer['chip'] as unknown as { item: string }).item;
  };
  const id = await add('made up 4417');
  await x.choose(id, 'always');
  assert.equal(await add('made up 4418'), id);
  assert.equal((await itemOf(x, id))?.choice, 'ask');
  // At once, before Xinu Host has heard of it.
  await x.choose(id, 'always');
  assert.equal((await itemOf(x, id))?.choice, 'always');
  await x.g.clock.advance(3000);
  await x.g.host.port('vault').settle();
  assert.equal((await itemOf(x, id))?.choice, 'always');
  assert.equal(x.mac.vault.chosen.get(id)?.choice, 'always');
  const open = x.g.rows('SELECT version FROM vault_versions WHERE host_wrap IS NOT NULL');
  assert.ok(open.some((v) => v['version'] === 2));
});

test('choice.back_at_once: what is asked about or shut can be made narrower or wider in its places at once', async (t) => {
  const { x, id } = await ready(t);
  const change = (body: JsonObject): Promise<JsonObject> =>
    x.phone.change('POST', `/vault/items/${id}/choice`, body);
  const place = { kind: 'site', origin: 'https://shop.example' };
  await change({ choice: 'ask', places: [place], everyBot: false, bots: ['primary'] });
  const [item] = await listed(x);
  assert.deepEqual(
    [item?.choice, item?.places, item?.everyBot, item?.bots],
    ['ask', [place], false, ['primary']],
  );
  // "Always" for one bot, for fewer places at once, and for more only with a signature.
  await x.choose(id, 'always', { places: [place], everyBot: false, bots: ['primary'] });
  await change({ choice: 'never' });
  await assert.rejects(change({ choice: 'ask' }), { code: 'needs_approval' });
  await assert.rejects(change({ choice: 'ask', authority: {} }), { code: 'invalid_argument' });
});

const always = (x: VaultLab, id: string): Promise<JsonObject> => x.choose(id, 'always');
const itemOf = async (x: VaultLab, id: string): Promise<VaultItem | undefined> =>
  (await listed(x)).find((i) => i.id === id);

test('choice.last_word: "Ask me" wins against an "Always" that is under way, in either order', async (t) => {
  for (const order of ['the "Always" is held first', 'the "Ask me" is held first']) {
    const { x, id } = await ready(t);
    const authority = (await x.signChoice(id, 'always')) as unknown as JsonObject;
    const real = x.mac.vault.choose.bind(x.mac.vault);
    const ask = (): Promise<JsonObject> =>
      x.phone.change('POST', `/vault/items/${id}/choice`, { choice: 'ask' });
    let isFirst = true;
    x.mac.vault.choose = (p) => {
      if (!isFirst) return real(p);
      isFirst = false;
      // The answer to "Always" is on its way while "Ask me" goes all the way through.
      if (order.startsWith('the "Always"')) {
        const held = real(p);
        return ask().then(() => held) as never;
      }
      return ask().then(() => real(p)) as never;
    };
    await assert.rejects(
      x.phone.change('POST', `/vault/items/${id}/choice`, { authority }),
      { code: 'conflict' },
      order,
    );
    await x.g.host.port('vault').settle();
    const item = await itemOf(x, id);
    assert.deepEqual([item?.choice, item?.closing], ['ask', undefined], order);
    assert.equal(x.mac.vault.chosen.get(id)?.choice, 'ask', order);
    assert.equal(wrapIn(x), null, order);
    // And the next word of the owner counts again.
    x.mac.vault.choose = real;
    await always(x, id);
    assert.equal((await itemOf(x, id))?.choice, 'always');
  }
});

for (const isLost of [true, false])
  test(`choice.late_answer: the answer to "Ask me" comes after a newer "Always" ${isLost ? 'that lost its own' : 'that holds'}, and the list says what Xinu Host does`, async (t) => {
    const { x, id } = await ready(t);
    await always(x, id);
    const { vault } = x.mac;
    const real = vault.choose.bind(vault);
    let release = (): void => undefined;
    let isAsked = false;
    vault.choose = (p) => {
      const held = real(p);
      if (p.owner === undefined) {
        isAsked = true;
        return new Promise((ok) => {
          release = () => ok(held);
        }) as never;
      }
      if (isLost) throw new Error('the answer is lost');
      return held;
    };
    const ask = x.choose(id, 'ask', null);
    await until(() => isAsked, 'the "Ask me" at Xinu Host');
    if (isLost) await assert.rejects(always(x, id));
    else await always(x, id);
    release();
    await ask;
    vault.choose = real;

    if (isLost) {
      // Nobody says that it is closed while Xinu Host holds "Always".
      assert.equal(vault.chosen.get(id)?.choice, 'always');
      assert.equal((await itemOf(x, id))?.closing, true);
      await x.g.clock.advance(3000);
      await until(() => vault.chosen.get(id)?.choice === 'ask', '"Ask me" at Xinu Host');
      await until(
        () => x.g.rows("SELECT 1 FROM vault_items WHERE choice_state <> 'held'").length === 0,
        'the row',
      );
    }
    const item = await itemOf(x, id);
    assert.deepEqual([item?.choice, item?.closing], [isLost ? 'ask' : 'always', undefined]);
    assert.equal(vault.chosen.get(id)?.choice, item?.choice);
    // "Always" has its way in, and "Ask me" has none.
    assert.equal(wrapIn(x) !== null, !isLost);
    assert.equal((await x.open(id))['password'], 'quillmast7');
  });

test('choice.sealed_anew: a way in for an envelope that was sealed anew meanwhile is not written as "Always"', async (t) => {
  const { x, id } = await ready(t);
  await always(x, id);
  const { vault } = x.mac;
  const real = vault.choose.bind(vault);
  // Xinu Host does not hear "Ask me" yet, so its way in is there until the row is brought to it.
  vault.choose = () => {
    throw new Error('it does not answer');
  };
  await x.choose(id, 'ask', null);
  vault.choose = (p) => {
    const held = real(p);
    // While the answer is on its way, the versions that nobody chose "Always" for are closed.
    if (p.owner !== undefined)
      return x.g.host
        .port('vault')
        .settle()
        .then(() => held) as never;
    return held;
  };
  await assert.rejects(always(x, id), { code: 'conflict' });
  await x.g.clock.advance(3000);
  await until(() => vault.chosen.get(id)?.choice === 'ask', '"Ask me" at Xinu Host');
  const item = await itemOf(x, id);
  assert.equal(item?.choice, 'ask');
  assert.equal(wrapIn(x), null);
  assert.equal((await x.open(id))['password'], 'quillmast7');
});

test('choice.closing: while Xinu Host is away the list says that it is still closing, and the tap goes through', async (t) => {
  const { x, id } = await ready(t);
  await always(x, id);
  const real = x.mac.vault.choose.bind(x.mac.vault);
  x.mac.vault.choose = () => {
    throw new Error('it does not answer');
  };
  const answer = await x.choose(id, 'ask', null);
  const its = answer['item'] as unknown as VaultItem;
  assert.deepEqual([its.choice, its.closing], ['ask', true]);
  assert.equal(x.mac.vault.chosen.get(id)?.choice, 'always');
  // The same tap once more, and what lets bots do more is not taken meanwhile.
  assert.equal(((await x.choose(id, 'ask', null))['item'] as unknown as VaultItem).closing, true);
  await assert.rejects(always(x, id));
  await assert.rejects(x.g.host.port('vault').settle());
  assert.equal((await itemOf(x, id))?.choice, 'ask');

  x.mac.vault.choose = real;
  await x.g.host.port('vault').settle();
  const now = await itemOf(x, id);
  assert.deepEqual([now?.choice, now?.closing], ['ask', undefined]);
  assert.equal(x.mac.vault.chosen.get(id)?.choice, 'ask');
  assert.equal(wrapIn(x), null);
});

test('choice.left_behind: an "Always" that Xinu Host took and the daemon never wrote is closed again', async (t) => {
  const { x, id } = await ready(t);
  const authority = (await x.signChoice(id, 'always')) as unknown as JsonObject;
  const real = x.mac.vault.choose.bind(x.mac.vault);
  x.mac.vault.choose = (p) => {
    real(p);
    x.mac.vault.choose = real;
    throw new Error('the answer was lost');
  };
  await assert.rejects(x.phone.change('POST', `/vault/items/${id}/choice`, { authority }));
  assert.deepEqual([(await itemOf(x, id))?.choice, (await itemOf(x, id))?.closing], ['ask', undefined]);
  await x.g.host.port('vault').settle();
  assert.equal(x.mac.vault.chosen.get(id)?.choice, 'ask');
});

test('choice.removed: nothing is chosen any more for an item that was removed, also when Xinu Host was away', async (t) => {
  const { x, id } = await ready(t);
  await always(x, id);
  const real = x.mac.vault.forget.bind(x.mac.vault);
  x.mac.vault.forget = () => {
    throw new Error('it does not answer');
  };
  await x.phone.change('POST', `/vault/items/${id}/forget`);
  assert.equal(x.mac.vault.chosen.get(id)?.choice, 'always');
  x.mac.vault.forget = real;
  await x.g.host.port('vault').settle();
  assert.equal(x.mac.vault.chosen.get(id)?.isGone, true);
});

test('choice.places: only an address in the one form is signed or taken', async (t) => {
  const { x, id } = await ready(t);
  for (const origin of [
    'http://shop.example',
    'https://SHOP.example',
    'https://bücher.example',
    'shop.example',
  ]) {
    const places = [{ kind: 'site', origin }];
    await assert.rejects(x.choose(id, 'always', { places }), { code: 'invalid_argument' }, origin);
    await assert.rejects(
      x.phone.change('POST', `/vault/items/${id}/choice`, { choice: 'ask', places }),
      { code: 'invalid_argument' },
      origin,
    );
  }
  const places = [{ kind: 'site', origin: 'http://printer.example.local' }];
  await x.choose(id, 'always', { places });
  const signed = { places, everyBot: true, bots: [] };
  assert.deepEqual((await itemOf(x, id))?.lastSigned, signed);
  // What was slipped in since then can be told from it.
  await x.choose(id, 'ask', null);
  await x.phone.change('POST', `/vault/items/${id}/choice`, {
    ...{ choice: 'ask', places: [...places, { kind: 'site', origin: 'https://shop.example' }] },
  });
  const now = await itemOf(x, id);
  assert.deepEqual([now?.places.length, now?.lastSigned], [2, signed]);
});

test('choice.bot_removed: a bot that is gone is in no choice any more, and nothing stays open for it', async (t) => {
  const { x, id } = await ready(t);
  await x.say(x.g.thread(), 'my netflix login is sam@example.com / Trout77!x');
  const other = x.items().find((i) => i.id !== id)?.id ?? '';
  await x.choose(id, 'always', { everyBot: false, bots: ['ada'] });
  await x.choose(other, 'always', { everyBot: false, bots: ['ada', 'primary'] });
  x.g.host.store.tx((t) => withoutBot(t, 'ada', { clock: x.g.host.clock, audit: x.g.host.port('audit') }));
  await x.g.host.port('vault').settle();
  const [one, two] = [await itemOf(x, id), await itemOf(x, other)];
  assert.deepEqual([one?.choice, one?.everyBot, one?.bots, one?.closing], ['ask', true, [], undefined]);
  assert.deepEqual([two?.choice, two?.everyBot, two?.bots], ['always', false, ['primary']]);
  assert.deepEqual(
    [id, other].map((i) => x.mac.vault.chosen.get(i)?.choice),
    ['ask', 'always'],
  );
});

test('choice.bot_removed: in the started daemon, removing a bot takes back what it might open', async (t) => {
  const making = {
    ...{
      slug: 'ada',
      spaces: ['personal'],
      name: 'Ada',
      soul: 'Ada reads.',
      reason: 'You asked for a reader',
    },
  };
  const args = { op: 'call', name: 'bot_admin', operation: 'create', args: making };
  const x = await wholeDaemon(t, [
    { events: [{ tool_call: { name: 'tool_call', args } }, { stop: 'tool_calls' }] },
    { events: [{ text: 'Ada is there.' }, { stop: 'end' }] },
  ]);
  const { vault } = x.mac;
  const owner = vaultOwner(x.phone, vault);
  await x.phone.sync();
  await x.phone.connect();
  await owner.setUp();
  assert.equal(await x.ask(await x.thread(), 'Make me a reader.'), 'needs_owner');
  assert.equal(await x.settled(await x.approve(), 'needs_owner'), 'succeeded', x.lines.slice(-8).join(''));
  const { chip } = await x.phone.change('POST', '/secrets/vault', {
    item: { kind: 'code', title: 'Alarm', fields: [{ name: 'code', value: '447182' }], space: 'personal' },
  });
  const { item } = chip as { item: string };
  await owner.choose(item, 'always', { everyBot: false, bots: ['ada'] });
  assert.equal(vault.chosen.get(item)?.choice, 'always');
  await x.phone.change('DELETE', '/bots/ada', { keepKnowledge: false });
  await until(() => vault.chosen.get(item)?.choice === 'ask', 'the word to Xinu Host');
  const now = (await x.phone.call('GET', `/vault/items/${item}`))['item'] as unknown as VaultItem;
  assert.deepEqual([now.choice, now.bots], ['ask', []]);
});

describe('the started daemon', { concurrency: 2 }, () => {
  for (const point of ['vault.choice_noted:1', 'vault.choice_held:1', 'before_accept_commit:1']) {
    void test(`choice.back_at_once: killed at ${point}, the item is never left open`, async (t) => {
      const x = await live(t);
      const owner = vaultOwner(x.phone, x.vault());
      const first = await x.start();
      await owner.setUp();
      await x.phone.send(x.threadId, WIFI);
      const item = async (): Promise<VaultItem> => {
        const { items } = await x.phone.call('GET', '/vault/items');
        return (items as unknown as VaultItem[])[0] as VaultItem;
      };
      const { id } = await item();
      await owner.choose(id, 'always', ASK);
      await x.end(first);

      const killed = await x.start(point);
      const clientOpId = 'op-of-the-choice';
      const choose = (): Promise<JsonObject> =>
        x.phone.call('POST', `/vault/items/${id}/choice`, { clientOpId, choice: 'ask' });
      await assert.rejects(choose());
      assert.equal((await killed.ended).signal, 'SIGKILL');

      // The app has not sent it again yet, and the item says "Ask me" and is closed.
      const last = await x.start();
      assert.equal((await item()).choice, 'ask');
      await choose();
      assert.equal((await owner.open(id))['password'], 'quillmast7');
      assert.notEqual(x.vault().chosen.get(id)?.choice, 'always');
      await x.end(last);
      assert.deepEqual(rowsOf(x.data, 'SELECT choice, choice_body FROM vault_items'), [
        { choice: 'ask', choice_body: null },
      ]);
      assert.deepEqual(rowsOf(x.data, 'SELECT host_wrap FROM vault_versions'), [{ host_wrap: null }]);
    });

    void test(`choice.always_signed: killed at ${point}, "Always" holds once the app has sent it again, or the owner has signed again`, async (t) => {
      const x = await live(t);
      const owner = vaultOwner(x.phone, x.vault());
      const first = await x.start();
      await owner.setUp();
      await x.phone.send(x.threadId, WIFI);
      const { items } = await x.phone.call('GET', '/vault/items');
      const id = (items as { id: string }[])[0]?.id ?? '';
      const authority = (await owner.signChoice(id, 'always')) as unknown as JsonObject;
      await x.end(first);

      const killed = await x.start(point);
      const body = { clientOpId: 'op-of-the-choice', authority };
      await assert.rejects(x.phone.call('POST', `/vault/items/${id}/choice`, body));
      assert.equal((await killed.ended).signal, 'SIGKILL');
      const last = await x.start();
      // The start tells Xinu Host what the row says. Where that comes first, the app hears that the item has changed, and
      // the owner signs once more, for the number after it.
      const isTaken = (e: unknown): false => {
        if (e instanceof Refused && e.code === 'conflict') return false;
        throw e;
      };
      let holds = await x.phone.call('POST', `/vault/items/${id}/choice`, body).then(() => true, isTaken);
      for (let n = 0; !holds && n < 100; n++)
        holds = await owner.choose(id, 'always').then(() => true, isTaken);
      await x.end(last);
      const [row] = rowsOf(
        x.data,
        'SELECT i.choice, v.envelope, v.host_wrap FROM vault_items i JOIN vault_versions v ON v.item_id = i.id',
      );
      assert.equal(row?.['choice'], 'always');
      const read = x
        .vault()
        .read(
          JSON.parse(String(row['envelope'])) as VaultEnvelope,
          JSON.parse(String(row['host_wrap'])) as VaultWrap,
        );
      assert.equal(read['password'], 'quillmast7');
    });
  }
});
