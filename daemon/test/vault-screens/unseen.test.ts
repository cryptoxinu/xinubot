import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AuditPage, CardRecord, JsonObject, VaultItemsAnswer } from '@xinu/proto';
import type { Devices } from '../../src/gateway/devices.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { itIsMine, says, withPaired } from '../support/strangers.ts';
import { type VaultLab, vaultLab } from '../support/vault-lab.ts';
import { NOT_ME, cardOf, isTheirs, letIn } from '../support/newcomers.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

// What only one device could see is counted on the others, and shown on them once the owner signs for it (R-691).

const LOGIN = 'netflix.com sam@example.com / Trout77!x';
const list = async (d: ScriptedDevice): Promise<VaultItemsAnswer> =>
  (await d.call('GET', '/vault/items')) as unknown as VaultItemsAnswer;
const left = async (d: ScriptedDevice): Promise<unknown[]> => {
  const { items, elsewhere, unseen } = await list(d);
  return [items.length, elsewhere, unseen?.items];
};
const show = async (d: ScriptedDevice, change: JsonObject = {}): Promise<JsonObject> => {
  const { items = 1, digest = 'none' } = (await list(d)).unseen ?? {};
  const authority = d.own({ kind: 'vault_show', items, digest, ...change });
  return d.change('POST', '/vault/show', { authority: authority as unknown as JsonObject });
};
/** What a device left that was never the owner's. */
const strange = async (d: ScriptedDevice): Promise<number | undefined> => (await list(d)).notYours?.items;
const throwAway = async (d: ScriptedDevice, change: JsonObject = {}): Promise<JsonObject> => {
  const { items = 1, digest = 'none' } = (await list(d)).notYours ?? {};
  return d.change('POST', '/vault/throw-away', { items, digest, ...change });
};
const onlyThere = async (by: ScriptedDevice, about: ScriptedDevice): Promise<unknown> =>
  (await by.call('GET', `/devices/${about.id}/work`))['vault'];
const notices = async (d: ScriptedDevice): Promise<CardRecord[]> =>
  (await d.snapshot()).cards.filter(
    (c) => c.kind === 'notice' && c.state === 'open' && c.body.code === 'vault_unseen',
  );
const privateTo = (d: WholeDaemon, device: string, thread: string): void => {
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([device, thread]));
};

/** Puts another version of the item in force and does nothing else. */
const secondVersion = (x: VaultLab, id: string): void =>
  x.g.host.store.tx((tx) => {
    tx.prepare(
      `INSERT INTO vault_versions (item_id, version, envelope, fields, hint, plain, created_at, source_thread)
       SELECT item_id, 2, envelope, fields, hint, plain, created_at, source_thread FROM vault_versions WHERE item_id = ?`,
    ).run([id]);
    tx.prepare('UPDATE vault_items SET version = 2 WHERE id = ?').run([id]);
  });

test('daemon.vault_unseen: a thing that only a lost phone could see is told of, and shown once the owner signs', async (t) => {
  const { d, other, threadId } = await withPaired(t, [says('Kept.'), says('Kept.')]);
  await itIsMine(d, other);
  const own = await d.thread();
  privateTo(d, other.id, own);
  const sent = await other.send(own, LOGIN);
  await d.settled(sent['runId'] as string);
  const [row] = d.rows('SELECT id, title FROM vault_items');
  const title = String(row?.['title']);

  // Nobody has set the vault up here. It keeps things all the same, and all of this holds for them.
  assert.equal((await list(d.phone)).setUp, false);
  // While the phone is there, the other device learns how many and no more.
  assert.deepEqual(
    [await left(d.phone), await left(other)],
    [
      [0, 1, undefined],
      [1, undefined, undefined],
    ],
  );
  assert.deepEqual([await onlyThere(d.phone, other), await onlyThere(other, d.phone)], [1, 0]);
  await assert.rejects(show(d.phone), { code: 'conflict' }, 'not while its device is there');

  await d.phone.change('POST', `/devices/${other.id}/revoke`);
  assert.deepEqual(await left(d.phone), [0, undefined, 1]);
  assert.equal(await onlyThere(d.phone, other), 1, 'also afterwards');
  const [card] = await notices(d.phone);
  assert.ok(card?.kind === 'notice' && card.body.opens?.place === 'vault_unseen');
  const answers = [await d.phone.call('GET', '/vault/items'), await d.phone.snapshot(), card];
  for (const secret of [title, String(row?.['id']), own])
    assert.ok(!JSON.stringify(answers).includes(secret), 'nothing but the number is said');

  for (const change of [{ items: 2 }, { digest: 'another' }])
    await assert.rejects(show(d.phone, change), { code: 'conflict' });
  assert.deepEqual(await left(d.phone), [0, undefined, 1]);

  await d.phone.sync();
  await show(d.phone);
  await d.phone.sync();
  assert.ok(d.phone.applied().some((e) => e.type === 'vault.changed' && e.payload.chip.title === title));
  assert.deepEqual(await left(d.phone), [1, undefined, undefined]);
  assert.equal((await list(d.phone)).items[0]?.title, title);
  assert.deepEqual(await notices(d.phone), []);
  // What was said in that talk stays there.
  assert.ok(!(await d.phone.snapshot()).messages.some((m) => m.threadId === own));
  await assert.rejects(show(d.phone), { code: 'conflict' }, 'once');
  assert.ok((await d.phone.snapshot()).threads.some((x) => x.id === threadId));
});

test('vault.unseen: a shared thing that was changed in a private talk is told of once, and again for another one', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  const shared = x.g.thread();
  const own = x.g.thread({ privateTo: x.phone.id });
  await x.say(shared, LOGIN);
  const id = x.items()[0]?.id ?? '';
  await x.choose(id, 'always');
  await x.say(own, 'netflix.com sam@example.com / Salmon88!y');
  await x.say(own, 'the alarm code is 9082');
  assert.equal(x.items().find((i) => i.id === id)?.version, 2);
  assert.deepEqual(await left(mac), [0, 2, undefined]);

  await mac.change('POST', `/devices/${x.phone.id}/revoke`);
  assert.deepEqual(await left(mac), [0, undefined, 2]);
  const [card] = await notices(mac);
  assert.ok(card !== undefined);
  await x.g.restart();
  assert.deepEqual(
    (await notices(mac)).map((c) => c.id),
    [card.id],
    'a start says it no second time',
  );
  await mac.answer(card.id, { action: 'ack' });
  await x.g.restart();
  assert.deepEqual(await notices(mac), [], 'the owner has read it');
  assert.deepEqual(await left(mac), [0, undefined, 2], 'and the vault goes on saying it');

  // One more whose talk is lost is news.
  await x.say(shared, 'the door code is 4471', mac);
  const third = x
    .items()
    .find((i) => i.title !== '' && i.hint !== null && i.versions.length === 1 && i.id !== id);
  assert.ok(third !== undefined);
  x.g.host.store.tx((tx) =>
    tx
      .prepare('UPDATE vault_versions SET source_thread = NULL WHERE source_thread = ? AND item_id <> ?')
      .run([shared, id]),
  );
  await x.g.restart();
  assert.equal((await notices(mac)).length, 1);
  assert.deepEqual(await left(mac), [0, undefined, 3]);
  await show(mac);
  assert.deepEqual(await left(mac), [3, undefined, undefined]);
  // The new value came while the item was on "Always", and that is still to be said.
  assert.deepEqual((await list(mac)).renewed, [id]);
});

test('vault.unseen: a device that only no longer approves keeps what it alone sees', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  await x.say(x.g.thread({ privateTo: x.phone.id }), LOGIN);
  await mac.change('POST', `/devices/${x.phone.id}/drop-approval`, { keyId: x.phone.approve?.keyId ?? '' });
  assert.deepEqual([await left(mac), await notices(mac)], [[0, 1, undefined], []]);
  assert.deepEqual(await left(x.phone), [1, undefined, undefined]);
});

test('vault.unseen: what is typed over a thing of another device is saved, and the answer says so without its chip', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  await x.say(x.g.thread({ privateTo: x.phone.id }), LOGIN);
  const id = x.items()[0]?.id ?? '';
  const item = {
    ...{ kind: 'login', space: 'work', site: 'https://netflix.com' },
    fields: [
      { name: 'user', value: 'sam@example.com' },
      { name: 'password', value: 'Salmon88!y' },
    ],
  };
  const clientOpId = 'typed-on-the-mac';
  const answer = await mac.change('POST', '/secrets/vault', { clientOpId, item });
  assert.deepEqual([x.items()[0]?.id, x.items()[0]?.versions], [id, [1, 2]], 'it was saved');
  assert.deepEqual(answer, { version: 2 }, 'another device shows it');
  assert.deepEqual(await mac.change('POST', '/secrets/vault', { clientOpId, item }), answer);
  await x.phone.change('POST', `/vault/items/${id}/forget`);
  await assert.rejects(mac.change('POST', '/secrets/vault', { clientOpId, item }), { code: 'not_found' });
});

test('choice.outdated: “Always” for a version that no longer holds is told of once at a start', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  await x.say(x.g.thread(), LOGIN);
  const id = x.items()[0]?.id ?? '';
  await x.choose(id, 'always');
  const renewed = async () => (await list(x.phone)).renewed;
  const cards = () =>
    x.g.rows("SELECT id, state FROM cards WHERE json_extract(body, '$.code') = 'vault_new_value'");
  await x.g.restart();
  assert.deepEqual(
    [(await list(x.phone)).items[0]?.choice, await renewed(), cards()],
    ['always', undefined, []],
  );

  // An older daemon put another version in force and left the choice as it was.
  secondVersion(x, id);
  await x.g.restart();
  assert.deepEqual([(await list(x.phone)).items[0]?.choice, await renewed()], ['ask', [id]]);
  assert.equal(cards().length, 1);
  await x.phone.answer(String(cards()[0]?.['id']), { action: 'ack' });
  await x.g.restart();
  assert.deepEqual([cards().map((c) => c['state']), await renewed()], [['resolved'], undefined]);
});

test('vault.unseen: signed for version 1 while version 2 is in force shows nothing', async (t) => {
  const x = await vaultLab(t);
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  await x.say(x.g.thread({ privateTo: x.phone.id }), LOGIN);
  await mac.change('POST', `/devices/${x.phone.id}/revoke`);
  const { items = 0, digest = '' } = (await list(mac)).unseen ?? {};
  secondVersion(x, x.items()[0]?.id ?? '');
  assert.deepEqual(await left(mac), [0, undefined, 1], 'as many as before');
  await assert.rejects(show(mac, { items, digest }), { code: 'conflict' });
  assert.deepEqual(await left(mac), [0, undefined, 1]);
  await show(mac);
  assert.deepEqual(await left(mac), [1, undefined, undefined]);
});

for (const how of ['removed', 'set up again'] as const)
  test(`choice.device_gone: “Always” that was signed on a device since ${how} is told of once`, async (t) => {
    const x = await vaultLab(t);
    await x.setUp();
    const mac = await x.add('mac');
    await isTheirs(x, mac);
    const thread = x.g.thread();
    await x.say(thread, LOGIN);
    await x.say(thread, 'shop.example sam@example.com / Heron#Mast78');
    const both = x.items().map((i) => i.id);
    assert.equal(both.length, 2);
    for (const id of both) await x.choose(id, 'always');
    const now = async (): Promise<unknown[]> => {
      const { items, wereAlways, renewed, deviceGone } = await list(mac);
      return [new Set(items.map((i) => i.choice)), wereAlways?.toSorted(), renewed, deviceGone?.toSorted()];
    };
    const [always, ask] = [new Set(['always']), new Set(['ask'])];
    const cards = () =>
      x.g.rows(
        "SELECT id, state, json_extract(body, '$.text') AS text FROM cards WHERE json_extract(body, '$.code') = 'vault_device_gone'",
      );
    await x.g.restart();
    assert.deepEqual([await now(), cards()], [[always, undefined, undefined, undefined], []]);

    const devices = x.g.host.port('devices');
    if (how === 'removed') await mac.change('POST', `/devices/${x.phone.id}/revoke`);
    else devices.dropApproval(x.phone.id, x.phone.approve?.keyId ?? '', x.phone.id);
    assert.deepEqual(await now(), [ask, both, undefined, both]);
    assert.equal(cards().length, 1, 'one card for all that ended at once');
    assert.match(
      String(cards()[0]?.['text']),
      /^These were on “Always”, approved on a device that has since been removed/,
    );
    await x.g.restart();
    assert.deepEqual([await now(), cards().length], [[ask, both, undefined, both], 1]);
    await mac.answer(String(cards()[0]?.['id']), { action: 'ack' });
    await x.g.restart();
    assert.deepEqual(
      [await now(), cards().map((c) => c['state'])],
      [[ask, undefined, undefined, undefined], ['resolved']],
    );
  });

test('choice.device_gone: what a device signed that was never the owner’s is not offered as their choice', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  await x.say(x.g.thread(), LOGIN);
  await x.choose(x.items()[0]?.id ?? '', 'always');
  const signed = async (): Promise<unknown> => (await list(mac)).items[0]?.lastSigned?.everyBot;
  assert.equal(await signed(), true);
  const devices = x.g.host.port('devices') as Devices;
  x.g.host.store.tx((tx) => devices.disownIn(tx, [x.phone.id], mac.id, []));
  const { items, deviceGone } = await list(mac);
  assert.deepEqual([items[0]?.choice, deviceGone, await signed()], ['ask', [items[0]?.id], undefined]);
});

/** Types the login of these tests into "Add to the vault". */
const type = (d: ScriptedDevice): Promise<JsonObject> =>
  d.change('POST', '/secrets/vault', {
    item: {
      ...{ kind: 'login', space: 'work', site: 'https://netflix.com' },
      fields: [
        { name: 'user', value: 'sam@example.com' },
        { name: 'password', value: 'Trout77!x' },
      ],
    },
  });

test('vault.unseen: what is typed over a thing that no device sees any more is saved, and the answer says that none does', async (t) => {
  const x = await vaultLab(t);
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  await x.say(x.g.thread({ privateTo: x.phone.id }), LOGIN);
  await mac.change('POST', `/devices/${x.phone.id}/revoke`);
  // The same value again. The item stays in the talk that it came from.
  const { version, unseen, chip } = await type(mac);
  assert.deepEqual([version, unseen, chip], [1, true, undefined]);
  await show(mac);
  const after = await type(mac);
  assert.deepEqual([after['unseen'], (after['chip'] as JsonObject)['item']], [undefined, x.items()[0]?.id]);
});

/** A Mac that came in through the phone gave things in a talk of its own, and the owner says that it was not theirs. */
async function stranger(t: TestContext, words: readonly string[]) {
  const x = await vaultLab(t);
  const shared = x.g.thread();
  const mac = await letIn(x, x.phone, 'mac');
  const own = x.g.thread({ privateTo: mac.id });
  for (const said of words) await x.say(own, said, mac);
  const disown = () => x.phone.answer(cardOf(x, mac), NOT_ME);
  return { x, mac, shared, disown };
}
const removed = (x: VaultLab): number => x.items().filter((i) => i.state === 'removed').length;

test('vault.not_yours: what a device left that was not the owner’s is told of as that, and thrown away unseen', async (t) => {
  const { x, mac, shared, disown } = await stranger(t, [LOGIN, 'the alarm code is 9082']);
  await x.say(shared, 'the door code is 4471');
  assert.equal(await strange(x.phone), undefined, 'not while the question is open');
  assert.equal(await onlyThere(mac, x.phone), undefined, 'a device in question is not told');
  await disown();
  assert.deepEqual([await left(x.phone), await strange(x.phone)], [[1, undefined, undefined], 2]);
  const [card, ...more] = await notices(x.phone);
  assert.equal(more.length, 0);
  assert.match(
    card?.kind === 'notice' ? card.body.text : '',
    /^2 things in your vault came from a device that you said was not yours\..*Throw them away/,
  );

  for (const change of [{ items: 1 }, { digest: 'another' }])
    await assert.rejects(throwAway(x.phone, change), { code: 'conflict' });
  await throwAway(x.phone);
  assert.deepEqual([await left(x.phone), await strange(x.phone)], [[1, undefined, undefined], undefined]);
  assert.deepEqual([removed(x), await notices(x.phone)], [2, []]);
  await assert.rejects(throwAway(x.phone), { code: 'conflict' }, 'once');
});

test('vault.not_yours: the owner can look at it first, and what was theirs is counted apart', async (t) => {
  const { x, disown } = await stranger(t, [LOGIN]);
  const old = await x.add('mac');
  await isTheirs(x, old);
  await x.say(x.g.thread({ privateTo: old.id }), 'the alarm code is 9082', old);
  await x.phone.change('POST', `/devices/${old.id}/revoke`);
  await disown();
  assert.deepEqual([await left(x.phone), await strange(x.phone)], [[0, undefined, 1], 1]);
  const [card] = await notices(x.phone);
  const text = card?.kind === 'notice' ? card.body.text : '';
  assert.match(
    text,
    /^One thing in your vault came from a device.*\n\nOne thing in your vault can’t be seen/,
  );

  const { items = 0, digest = '' } = (await list(x.phone)).notYours ?? {};
  await show(x.phone, { items, digest });
  assert.deepEqual([await left(x.phone), await strange(x.phone)], [[1, undefined, 1], undefined]);
  await assert.rejects(
    throwAway(x.phone, { items, digest }),
    { code: 'conflict' },
    'it is one of the owner’s now',
  );
  assert.equal(removed(x), 0);
});

test('vault.not_yours: a thing that the owner gave too is never offered for throwing away', async (t) => {
  const { x, disown } = await stranger(t, [LOGIN]);
  const old = await x.add('mac');
  await isTheirs(x, old);
  await x.say(x.g.thread({ privateTo: old.id }), LOGIN, old);
  await x.phone.change('POST', `/devices/${old.id}/revoke`);
  await disown();
  assert.equal(x.items().length, 1);
  assert.deepEqual([await left(x.phone), await strange(x.phone)], [[0, undefined, 1], undefined]);
});

test('vault.not_yours: what the owner types in themselves is theirs, also when such a device had left just that', async (t) => {
  const { x, disown } = await stranger(t, [LOGIN]);
  await disown();
  assert.equal(await strange(x.phone), 1);
  const { chip, unseen } = await type(x.phone);
  assert.deepEqual([(chip as JsonObject)['item'], unseen], [x.items()[0]?.id, undefined]);
  assert.deepEqual([await left(x.phone), await strange(x.phone)], [[1, undefined, undefined], undefined]);
  assert.deepEqual(await notices(x.phone), []);
});

test('devices.work: only a device that may remove others is told how much one alone can see', async (t) => {
  const x = await vaultLab(t);
  await x.say(x.g.thread({ privateTo: x.phone.id }), LOGIN);
  const mac = await letIn(x, x.phone, 'mac');
  const cli = await x.add('cli');
  assert.deepEqual(
    [await onlyThere(mac, x.phone), await onlyThere(cli, x.phone), await onlyThere(mac, mac)],
    [undefined, undefined, 0],
  );
  await isTheirs(x, mac);
  assert.deepEqual([await onlyThere(mac, x.phone), await onlyThere(x.phone, x.phone)], [1, 1]);
});

test('audit.hidden: the log says nothing to another device of a thing that only one sees, also after it is removed', async (t) => {
  const { d, other, threadId } = await withPaired(t, [says('Kept.'), says('Kept.'), says('Kept.')]);
  await itIsMine(d, other);
  const own = await d.thread();
  privateTo(d, other.id, own);
  const say = async (by: ScriptedDevice, thread: string, words: string): Promise<string> => {
    await d.settled((await by.send(thread, words))['runId'] as string);
    return String(d.rows('SELECT id FROM vault_items ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
  };
  const [hidden, shared] = [
    await say(other, own, LOGIN),
    await say(d.phone, threadId, 'the alarm code is 9082'),
  ];
  assert.notEqual(hidden, shared);
  const told = async (by: ScriptedDevice, item: string): Promise<string[]> => {
    const { entries } = (await by.call('GET', '/audit?after=0')) as unknown as AuditPage;
    return entries.filter((e) => JSON.stringify(e.body).includes(item)).map((e) => e.kind);
  };
  assert.deepEqual([await told(d.phone, hidden), await told(other, hidden)], [[], ['vault']]);
  assert.deepEqual([await told(d.phone, shared), await told(other, shared)], [['vault'], ['vault']]);

  for (const item of [hidden, shared]) await other.change('POST', `/vault/items/${item}/forget`);
  assert.deepEqual([await told(d.phone, hidden), await told(other, hidden)], [[], ['vault', 'purge']]);
  const both = ['vault', 'purge'];
  assert.deepEqual([await told(d.phone, shared), await told(other, shared)], [both, both]);
});
