import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, VaultItem } from '@xinu/proto';
import { filesIn, finds } from '../support/spellings.ts';
import { vaultOwner } from '../support/vault-owner.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/*
 * L84a, rules 9 and 10: the rows of another password manager's file, as the app sends them, one after the other. The app
 * reads the file (`LoginsFile.swift`). Here it is what becomes of them on the Mac.
 */

const ROWS = 300;
const password = (i: number): string => `Heron-${i * 7919}-lantern`;

test('import.same_item: 300 logins come in, a second time none is doubled, and no value lies about', async (t) => {
  const x = await wholeDaemon(t, []);
  const { phone } = x;
  const owner = vaultOwner(phone, x.mac.vault);
  await phone.sync();
  await phone.connect();
  await owner.setUp();
  const row = (i: number, value = password(i)): JsonObject => ({
    ...{ kind: 'login', space: 'personal', title: `Shop ${i}`, site: `https://shop-${i}.example` },
    fields: [
      { name: 'user', value: 'robin' },
      { name: 'password', value },
    ],
  });
  const add = async (item: JsonObject): Promise<string> => {
    const { chip } = await phone.change('POST', '/secrets/vault', { item });
    return (chip as { item: string }).item;
  };
  const listed = async (): Promise<VaultItem[]> =>
    ((await phone.call('GET', '/vault/items')) as unknown as { items: VaultItem[] }).items;

  const first: string[] = [];
  for (let i = 0; i < ROWS; i += 1) first.push(await add(row(i)));
  const items = await listed();
  assert.equal(new Set(first).size, ROWS);
  assert.equal(items.length, ROWS);
  assert.ok(items.every((i) => i.choice === 'ask'));
  assert.deepEqual(items.find((i) => i.id === first[7])?.places, [
    { kind: 'site', origin: 'https://shop-7.example' },
  ]);
  assert.equal((await owner.open(first[7] ?? ''))['password'], password(7));

  assert.equal(await add(row(7)), first[7]);
  assert.equal(await add(row(8, 'Another-1-lantern')), first[8], 'a new password is the same login');
  assert.equal((await listed()).length, ROWS);

  const lies = new Map<string, Buffer | string>([...filesIn(x.root), ['the log', x.lines.join('')]]);
  for (const i of [0, 7, 150, ROWS - 1]) assert.deepEqual(finds(password(i), lies), []);
});

test('import.a_row_that_fails: it says what is wrong with it, and the next one goes in', async (t) => {
  const x = await wholeDaemon(t, []);
  await x.phone.sync();
  const add = (value: string): Promise<JsonObject> =>
    x.phone.change('POST', '/secrets/vault', {
      item: { kind: 'note', space: 'personal', title: 'Shed', fields: [{ name: 'text', value }] },
    });
  // Four bytes each: short enough for a field, and too long for one thing of the vault.
  await assert.rejects(add('\u{1F511}'.repeat(17_000)), {
    code: 'invalid_argument',
    message: /at most 64 KB/,
  });
  assert.ok((await add('The key is under the third stone'))['chip'] !== undefined);
});
