import assert from 'node:assert/strict';
import { mkdirSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { foldersStart } from '../support/folders.ts';
import { codeIs } from '../support/temp-store.ts';

test('folders.confirmed', async (t) => {
  const { p, folders, guard, make, add } = await foldersStart(t);
  const path = make('papers');
  assert.deepEqual(folders.list(), []);
  const id = await add(path, 'write');
  assert.deepEqual(folders.list('work'), [{ id, space: 'work', label: 'Papers', path, access: 'write' }]);
  assert.deepEqual(folders.list('home'), []);
  const w = await p.atWork();
  assert.deepEqual(guard.resolve(join(path, 'a.txt'), w.run.id), {
    ...{ real: join(path, 'a.txt'), zone: 'folder_write', folderId: id },
  });
  p.tx((tx) => folders.revoke(tx, id));
  assert.equal(guard.resolve(join(path, 'a.txt'), w.run.id).zone, 'outside');
  assert.throws(() => p.tx((tx) => folders.revoke(tx, id)), codeIs('not_found'));
});

test('folders.retired_key', async (t) => {
  const { p, folders, make, add, devices } = await foldersStart(t);
  const second = p.device('Second');
  await add(make('one'));
  await add(make('two'), 'read', { by: second });
  assert.equal(folders.list().length, 2);
  devices.dropApproval(second.deviceId, second.keyId, second.deviceId);
  assert.deepEqual(
    folders.list().map((f) => f.path.split('/').at(-1)),
    ['one'],
  );
  await add(make('two'));
  assert.equal(folders.list().length, 2);
});

test('folders.forged', async (t) => {
  const { p, folders, make, add } = await foldersStart(t);
  const [path, other] = [make('papers'), make('other')];
  await add(path);
  const row = (set: string, ...values: string[]): void =>
    p.tx((tx) => void tx.prepare(`UPDATE folders SET ${set}`).run(values));
  const good = p.read((r) => r.prepare('SELECT * FROM folders').get());
  for (const [column, value] of [
    ['path', other],
    ['access', 'write'],
    ['signature', 'AAAA'],
    ['key_id', 'nobody'],
    ['id', 'fld_01JZ0000000000000000000000'],
    ['body', '{}'],
  ] as const) {
    row(`${column} = ?`, value);
    assert.deepEqual(folders.list(), [], column);
    row(`${column} = ?`, String(good?.[column]));
    assert.equal(folders.list().length, 1);
  }
});

test('folders.moved', async (t) => {
  const { p, folders, make, add } = await foldersStart(t);
  const path = make('papers');
  await add(path);
  p.tx((tx) => folders.tellMoved(tx));
  assert.equal(p.cards('notice').length, 0);
  renameSync(path, `${path}-old`);
  symlinkSync(make('trap'), path);
  assert.deepEqual(folders.list(), []);
  for (let n = 0; n < 2; n++) p.tx((tx) => folders.tellMoved(tx));
  const notices = p.cards('notice');
  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.body['code'], 'folder_moved');
});

test('folders.never', async (t) => {
  const { p, folders, owner, make, add } = await foldersStart(t);
  mkdirSync(join(p.f.dir.root, 'workspaces'), { recursive: true });
  symlinkSync(make('real'), join(owner, 'link'));
  for (const [path, code] of [
    ['/', 'policy_blocked'],
    [make('.ssh'), 'policy_blocked'],
    [make('.aws/inner'), 'policy_blocked'],
    [join(owner, 'link'), 'invalid_argument'],
    [join(owner, 'none'), 'invalid_argument'],
  ] as const)
    await assert.rejects(add(path), codeIs(code), path);
  await assert.rejects(add(join(p.f.dir.root, 'workspaces')));
  await assert.rejects(add(make('ok'), 'read', { space: 'No Space' }), codeIs('invalid_argument'));
  await assert.rejects(add(make('ok'), 'read', { label: ' ' }), codeIs('invalid_argument'));
  assert.deepEqual(folders.list(), []);
});

test('folders.restore: an older signed Documents row counts, with one way back when the disk refuses it', async (t) => {
  const { p, folders, make, add } = await foldersStart(t);
  const id = await add(make('papers'));
  const path = '/Users/example/Documents/Papers';
  const before = p.read((r) => r.prepare('SELECT body FROM folders WHERE id=?').get([id]));
  const signed = p.phone.sign({ ...(JSON.parse(String(before?.['body'])) as Record<string, unknown>), path });
  p.tx((tx) =>
    tx
      .prepare('UPDATE folders SET path=?,body=?,signature=?,file_no=NULL,host_choice=NULL WHERE id=?')
      .run([path, signed.body, signed.signature, id]),
  );
  assert.deepEqual(
    folders.away('work').map((f) => f.id),
    [id],
  );
  for (let n = 0; n < 2; n++) p.tx((tx) => folders.tellMoved(tx));
  assert.deepEqual(
    p.cards('notice').map((c) => c.body['actions']),
    [['open', 'ack']],
  );
});
