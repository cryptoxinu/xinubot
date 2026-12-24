import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { isLocalOnly } from '../../src/policy/settings.ts';
import { countingValue, findItem } from '../../src/policy/signed-items.ts';
import { reply, send } from '../fakes/fixture-tools.ts';
import { botsStart } from '../support/bots-start.ts';
import { rest } from '../support/engine-start.ts';
import { foldersStart } from '../support/folders.ts';
import { hostBeside, putBack, rowsOf } from '../support/host-beside.ts';
import { changesStart, confirm, stage } from '../support/policy-changes.ts';
import type { PolicyTest } from '../support/policy-start.ts';

// What the owner takes away without a signature: Xinu Host hears of it all the same, and an old copy gives nothing back.

const rightsOf = (p: PolicyTest, slug: string) =>
  p.read((r) => p.port('roster').find(r, slug)?.rights) ?? { mode: '', spaces: [], primary: false };
const pendingRows = (p: PolicyTest): unknown[] => rowsOf(p).filter((r) => r['state'] === 'pending');

test('policy_closed.bot: a bot that was removed gets nothing back from an old copy', async (t) => {
  const { memory, wire, meets } = hostBeside();
  const b = await botsStart(t, wire);
  const { restart } = await meets(b);
  await b.made('ada');
  await b.made('ben');
  await b.right('ada.mode', 'run_everything');
  await b.right('ada.primary', true);
  const old = rowsOf(b);
  assert.deepEqual([rightsOf(b, 'ada').mode, rightsOf(b, 'ada').primary], ['run_everything', true]);

  await b.right('ben.primary', true);
  await b.route('DELETE /bots/{slug}', {
    params: { slug: 'ada' },
    body: { keepKnowledge: false, clientOpId: 'op' },
  });
  await rest();
  const ofAda = memory.known().rules.filter((x) => x.key.startsWith('ada.'));
  assert.ok(ofAda.length >= 3);
  for (const rule of ofAda) assert.deepEqual([rule.closed, rule.removed], ['bot', false], rule.key);
  assert.deepEqual(pendingRows(b), []);

  await restart(putBack(old));
  for (const { key } of ofAda) {
    assert.equal(b.read((r) => findItem(r, 'bot_permission', key))?.trust, 'old', key);
    assert.notDeepEqual(
      b.read((r) => countingValue(r, 'bot_permission', key)),
      'run_everything',
    );
  }
  assert.equal(rightsOf(b, 'ada').primary, false);
});

test('policy_closed.bot: one that is brought back has what is signed for it now, and misses nothing of before', async (t) => {
  const { wire, meets, memory } = hostBeside();
  const b = await botsStart(t, wire);
  const { ask, refused } = await meets(b);
  await b.made('ada');
  await b.right('ada.mode', 'run_everything');
  const { changeId } = await b.route<{ changeId: string }>('DELETE /bots/{slug}', {
    ...{ params: { slug: 'ada' }, body: { keepKnowledge: false, clientOpId: 'op' } },
  });
  const back = await b.route<{ pendingId: string }>('POST /home/revert', {
    body: { commit: changeId, clientOpId: 'op' },
  });
  // The owner gives it its space alone, and says nothing of a mode.
  await b.reject(back.pendingId).catch(() => undefined);
  await b.right('ada.spaces', ['work']);
  await ask();
  const { mode, spaces, primary } = rightsOf(b, 'ada');
  assert.deepEqual([mode, spaces, primary], ['ask', ['work'], false]);
  assert.deepEqual(refused(), []);
  await b.right('ada.mode', 'run_everything');
  assert.equal(rightsOf(b, 'ada').mode, 'run_everything');
  assert.equal(memory.known().rules.find((x) => x.key === 'ada.mode')?.closed, undefined);
});

test('policy_closed.primary: the bot that was the primary one before does not become it again', async (t) => {
  const { wire, meets } = hostBeside();
  const b = await botsStart(t, wire);
  const { restart } = await meets(b);
  await b.made('ada');
  await b.made('ben');
  await b.right('ada.primary', true);
  const old = rowsOf(b);
  await b.right('ben.primary', true);
  await restart(putBack(old));
  assert.equal(rightsOf(b, 'ada').primary, false);
});

test('policy_closed.local_only: a space that was kept on this Mac stays there', async (t) => {
  const { wire, meets, memory, mac } = hostBeside();
  const { p } = await changesStart(t, wire);
  const { restart, refused } = await meets(p);
  const local = (): boolean => p.read((r) => isLocalOnly(r, 'work'));
  const set = async (value: Json): Promise<void> => {
    const asked = await stage(p, { kind: 'thing_setting', key: 'local_only.work', value });
    if (asked.inForce !== true) await confirm(p, asked);
  };
  await set(true);
  await set(false);
  assert.equal(local(), false);
  const old = rowsOf(p);
  // It needs no signature, so a silent Xinu Host is no reason to wait. It hears of it after a kill too.
  mac.down = true;
  await set(true);
  assert.equal(local(), true);
  await p.crash();
  assert.equal(local(), true);
  mac.down = false;
  await restart();
  assert.equal(memory.known().rules.find((x) => x.key === 'local_only.work')?.closed, 'rule');
  assert.deepEqual(pendingRows(p), []);
  await restart(putBack(old));
  assert.equal(local(), true);
  // What the old copy holds of it is only that it was off, and that says nothing.
  assert.equal(refused()[0]?.['refused'], 'missing');
  await set(false);
  assert.equal(local(), false);
});

test('policy_closed.folder: a folder that was closed does not open again', async (t) => {
  const { wire, meets, memory } = hostBeside();
  const { p, folders, make, add } = await foldersStart(t, wire);
  const { restart, refused } = await meets(p);
  const [id, other] = [await add(make('papers'), 'write'), await add(make('more'))];
  p.tx((tx) => folders.revoke(tx, id));
  await rest();
  assert.deepEqual(memory.known().closed, [{ kind: 'folder', key: id }]);
  await restart((db) => db.exec('UPDATE folders SET revoked_at = NULL'));
  assert.deepEqual(
    folders.list().map((f) => f.id),
    [other],
  );
  assert.deepEqual(
    refused().map((b) => [b['refused'], b['kind'], b['key']]),
    [['old', 'folder', id]],
  );
});

test('policy_closed.never: a "Never" whose row is gone still refuses, until the owner takes it back', async (t) => {
  const { wire, meets, memory, mac } = hostBeside();
  const { p } = await changesStart(t, wire);
  const { restart, refused, ask } = await meets(p);
  const w = await p.atWork();
  const asked = await p.propose(w.ctx, send(reply(p.mail, 'th-1')));
  assert.ok(asked.action !== null && asked.outcome !== null, JSON.stringify(asked));
  // "Never" only closes, so it holds although Xinu Host is silent.
  mac.down = true;
  await ask();
  p.decide(asked.action.id, 'never');
  const [row] = rowsOf(p, 'denials');
  assert.ok(row !== undefined);
  mac.down = false;
  await ask();
  assert.deepEqual(
    memory.known().closed.map((c) => [c.kind, c.key, c.value?.tool]),
    [['denial', row['id'], 'fixture_send']],
  );

  await restart((db) => db.exec('DELETE FROM denials'));
  const { tool, subject, bot } = rowsOf(p, 'denials')[0] ?? {};
  assert.deepEqual([tool, subject, bot], [row['tool'], row['subject'], row['bot']]);
  assert.equal(refused()[0]?.['refused'], 'missing');

  await confirm(p, await stage(p, { kind: 'denial', key: row['id'] as string, value: null }));
  assert.deepEqual([rowsOf(p, 'denials'), memory.known().closed], [[], []]);
  await restart();
  assert.deepEqual(rowsOf(p, 'denials'), []);
});
