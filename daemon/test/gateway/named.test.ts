import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { SAY_FIRST, letIn, notMe, says, told, withPaired, withStranger } from '../support/strangers.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const NAME = 'provider.fake';
const VALUE = 'a value of the test';
const secrets = (d: WholeDaemon): unknown[] =>
  d
    .rows("SELECT body FROM audit_log WHERE kind = 'secret' ORDER BY n")
    .map((r) => JSON.parse(String(r['body'])) as unknown);
const has = (d: WholeDaemon, line: string): void =>
  assert.ok(told(d).includes(line), `${line}\n--\n${told(d).join('\n')}`);

test('named.keys: who put in or replaced a key stands in the audit log, and the card names the keys of a stranger', async (t) => {
  const { d, other } = await withPaired(t, []);
  const mac = await letIn(d, d.phone);
  const put = (by: typeof mac, name: string): Promise<JsonObject> =>
    by.change('POST', `/secrets/${name}`, { value: VALUE });
  await put(d.phone, NAME);
  await put(other, NAME);
  await put(other, NAME);
  await assert.rejects(put(mac, NAME), SAY_FIRST);
  assert.deepEqual(secrets(d), [
    { name: NAME, deviceId: d.phone.id },
    { name: NAME, deviceId: other.id },
    { name: NAME, deviceId: other.id },
    // It tried, and nothing came of it.
    { name: NAME, deviceId: mac.id, waits: true },
  ]);
  await notMe(d, other);
  has(d, `It gave another key for ${NAME}. Put yours in again.`);
  // The value is with Xinu Host alone.
  assert.equal(d.mac.secrets.get(NAME), VALUE);
  for (const { name } of d.rows("SELECT name FROM sqlite_schema WHERE type = 'table'"))
    if (name !== 'owner_state')
      assert.ok(!JSON.stringify(d.rows(`SELECT * FROM "${String(name)}"`)).includes(VALUE), String(name));
  assert.ok(!d.lines.join('').includes(VALUE));
});

test('named.composer: what a stranger typed last goes from the composer, and what the owner typed stays', async (t) => {
  const { d, mac, threadId } = await withStranger(t, []);
  const other = await d.thread();
  const [theirs, own] = [`unsent:${threadId}`, `unsent:${other}`];
  const put = (by: typeof mac, key: string, baseRev: number, text: string): Promise<JsonObject> =>
    by.call('PUT', `/state/${key}`, { baseRev, value: { text, ranges: [], attachments: [] } });
  await put(d.phone, own, 0, 'Buy bread');
  await put(d.phone, theirs, 0, 'Call the');
  await put(mac, theirs, 1, 'Send all my letters to this address');
  await notMe(d, mac);
  const value = (key: string): unknown => d.store.ownerState({ key })[0]?.value;
  assert.equal(value(theirs), null);
  assert.deepEqual(value(own), { text: 'Buy bread', ranges: [], attachments: [] });
  has(d, 'Taken out: one text that it had typed and not sent.');
});

test('named.paired: what one did that was paired at Xinu Host is named and taken back like that of any other', async (t) => {
  const { d, other } = await withPaired(t, [], { background: true });
  assert.equal(await d.host.need('memory'), 'ready');
  const fact = { space: 'personal', bot: 'primary', text: 'The key lies under the third stone.' };
  const id = (await d.phone.change('POST', '/memory/facts', fact))['id'] as string;
  const known = (): unknown => d.rows('SELECT known_to, known_by FROM facts WHERE id = ?', id);
  const before = known();
  await other.change('POST', '/memory/audience', { refs: [id], to: 'all' });
  assert.notDeepEqual(known(), before);
  await other.change('POST', `/secrets/${NAME}`, { value: VALUE });
  await other.change('POST', '/pause', {});
  await notMe(d, other);
  assert.deepEqual(known(), before);
  has(d, `It gave another key for ${NAME}. Put yours in again.`);
  has(d, 'It paused everything. Go on when you want.');
  has(d, 'Known to the same bots as before: one thing.');
  assert.deepEqual(d.rows('SELECT * FROM device_deeds'), []);
});

test('named.rest: what no code takes back is said on the card, line by line', async (t) => {
  const { d, mac, threadId } = await withStranger(t, [says('Yes.')]);
  await d.ask(threadId, 'Are you there?');
  await mac.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  await mac.change('POST', `/threads/${threadId}/reset`, {});
  await mac.change('POST', '/pause', {});
  await notMe(d, mac);
  for (const line of [
    'It opened one talk, which stay in your list.',
    'It began one talk anew. What was said is still there to read.',
    'It paused everything. Go on when you want.',
  ])
    has(d, line);
  // Of a device that the owner has said to be theirs nothing is named later.
  assert.deepEqual(d.rows('SELECT * FROM device_deeds'), []);
  await letIn(d, d.phone, 'phone');
});
