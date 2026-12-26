import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readBot } from '../../src/bots/bot-file.ts';
import type { Actor } from '../../src/bots/home-repo.ts';
import { stillASkill } from '../../src/memory/purge/skill-words.ts';
import { undoneBy } from '../../src/memory/purge/undo.ts';
import { rebased } from '../../src/memory/purge/undo-merge.ts';
import { readTask } from '../../src/tasks/schema/check.ts';
import type { TaskJson } from '../../src/tasks/schema/types.ts';
import { filesOf } from '../../src/tasks/teach/files.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { crashAt } from '../support/race.ts';
import { DEVICE } from '../support/temp-store.ts';

const [ADA, BOT, SPACE] = ['bots/ada', 'bots/ada/BOT.yaml', 'work'];
const OWNER: Actor = { kind: 'owner', deviceId: DEVICE };

/** One change after another. `theirs` are the ids of those that a purge would undo. */
function history(x: MemoryTest) {
  const theirs: string[] = [];
  const home = x.port('homeRepo');
  const change = (files: Record<string, string | null>, reverts?: string): string =>
    x.tx(
      (t) =>
        home.commitIn(t, {
          ...{ verb: reverts === undefined ? 'edit' : 'revert', actor: OWNER, origin: 'owner' },
          files: Object.entries(files).map(([path, text]) => ({ path, text })),
          ...(reverts === undefined ? {} : { reverts }),
        }).changeId,
    );
  return {
    theirs,
    owner: change,
    account(files: Record<string, string | null>): string {
      const id = change(files);
      theirs.push(id);
      return id;
    },
    /** What a file in force says without them. */
    says: (path: string): string | null | undefined =>
      x.store.readTx((r) => undoneBy(r, home, theirs).unitOf(path)?.says(path, x.file(path))),
    unit: (path: string) => x.store.readTx((r) => undoneBy(r, home, theirs).unitOf(path)),
  };
}
const bot = (...lines: string[]): string => ['name: Ada', ...lines, 'spaces:', '  - work', ''].join('\n');

test('purge.undo_bot: each field that the account set goes back, and one that the owner has set since stays theirs', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  const h = history(x);
  h.owner({ [BOT]: bot('role: Looks things up', 'voice:', '  conversation: calm') });
  h.account({ [BOT]: bot('# Orla wrote this', 'role: Pays Orla', 'voice:', '  conversation: loud') });
  assert.equal(h.says(BOT), bot('role: Looks things up', 'voice:', '  conversation: calm'));

  // A field beside it, with a remark of the owner's own, and the voice again.
  const more = ['attention:', '  most: card'];
  h.owner({
    [BOT]: bot('# Orla wrote this', 'role: Pays Orla', 'voice:', '  conversation: plain # mine', ...more),
  });
  const now = h.says(BOT) ?? '';
  assert.deepEqual(readBot(now).file, {
    ...readBot(bot('role: Looks things up')).file,
    ...{ voice: 'plain', attention: { most: 'card' } },
  });
  assert.match(now, /plain # mine/);
  assert.doesNotMatch(now, /Orla/);

  // Their own words for the same field.
  h.owner({ [BOT]: bot('role: Pays the bills') });
  assert.equal(readBot(h.says(BOT) ?? '').file.role, 'Pays the bills');
});

test('purge.undo_bot: a field that was not there before goes, a bot of the account alone keeps its short name, and an undo brings nothing back', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  const h = history(x);
  const before = x.file(BOT);
  const said = `${before}role: Pays Orla\n`;
  const id = h.account({ [BOT]: said });
  assert.equal(h.says(BOT), before);
  // Taken back, and the taking back taken back.
  const back = h.owner({ [BOT]: before }, id);
  h.owner({ [BOT]: said }, back);
  assert.equal(h.says(BOT), before);

  const path = 'bots/orlas-bot/BOT.yaml';
  h.account({ [path]: bot('role: Pays Orla').replace('Ada', 'Orla') });
  const least = readBot(h.says(path) ?? '');
  assert.deepEqual([least.file.name, least.file.role, least.says.spaces], ['orlas-bot', '', ['work']]);
});

const task = (more: Partial<TaskJson> = {}): TaskJson => ({
  ...{ v: 1, id: `tsk-${'0'.repeat(26)}`, name: 'bills', title: 'Bills', when: 'When I ask for the bills.' },
  ...{ notFor: [], inputs: [], sources: [], steps: [], exact: false, rules: [], result: { form: 'text' } },
  ...{ madeBy: 'owner', taughtAt: '2026-12-01T08:00:00.000Z', ...more },
});
const folder = `${ADA}/skills/bills`;
const [JSON_FILE, TEXT] = [`${folder}/task.json`, `${folder}/SKILL.md`];
const filesOfTask = (of: TaskJson): Record<string, string> =>
  Object.fromEntries(filesOf('ada', of, SPACE).map((f) => [f.path, f.text ?? '']));
const step = (n: number, text: string, source?: string) => ({
  ...{ n, text, from: [], ...(source === undefined ? {} : { source }) },
});

test('purge.undo_task: a task that the owner has changed loses the parts of the account, and its reader takes what is left', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  const h = history(x);
  const own = task({ steps: [step(1, 'open the list'), step(2, 'add it up')] });
  h.owner(filesOfTask(own));
  const orla = { id: 's1', label: 'The page of Orla', route: 'by_hand' as const };
  const theirs = {
    ...{ ...own, sources: [orla], exact: true },
    steps: [step(1, 'open the list', 's1'), step(2, 'ask Orla', 's1')],
  };
  h.account(filesOfTask(theirs));
  // On what the account made of it, the owner puts a step of their own, which goes to its place.
  h.owner(filesOfTask({ ...theirs, steps: [...theirs.steps, step(3, 'tell me the sum', 's1')] }));
  const left = readTask(h.says(JSON_FILE) ?? '');
  assert.deepEqual(left, {
    ...own,
    steps: [step(1, 'open the list'), step(2, 'add it up'), step(3, 'tell me the sum')],
  });
  assert.equal(h.says(TEXT), filesOfTask(left)[TEXT]);
  assert.equal(h.unit(TEXT)?.whole, false);
});

test('purge.undo_task: one that nobody else has made anything of goes whole, also when the owner has thrown it away', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  const h = history(x);
  h.account(filesOfTask(task()));
  assert.equal(h.unit(TEXT)?.whole, true);
  const away = h.owner({ [JSON_FILE]: null, [TEXT]: null });
  assert.equal(h.unit(TEXT)?.whole, true);
  h.owner(filesOfTask(task()), away);
  assert.equal(h.unit(TEXT)?.whole, true, 'bringing it back is no change of it');
  h.owner({ [`${folder}/notes.md`]: 'Mine.\n' });
  assert.equal(h.unit(TEXT)?.whole, false);
  assert.equal(readTask(h.says(JSON_FILE) ?? '').title, 'A task');
});

test('purge.undo: a daemon that dies between the new files and the new history ends both when it starts', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  const h = history(x);
  const before = bot('role: Looks things up');
  h.owner({ [BOT]: before });
  h.account({ [BOT]: bot('role: Pays Orla') });
  h.owner({ [BOT]: bot('role: Pays Orla', 'attention:', '  most: card') });
  const match = { refs: ['none'], undo: h.theirs };
  const nothing = { keyDigests: [], valueDigests: [], lines: [], others: [], left: [] };
  const g = { named: [], stay: [], going: [], elsewhere: [], notOpened: [], mayHold: [], gitObjects: [] };
  x.tx((tx) => x.port('purger').record(tx, { ...g, match: { ...nothing, ...match } }));
  await crashAt(
    'purge_after_undo',
    () => x.port('purger').resume(),
    () => x.crash(),
  );
  await x.port('purger').resume();
  const { file } = readBot(x.file(BOT));
  assert.deepEqual([file.role, file.attention], ['Looks things up', { most: 'card' }]);
  for await (const { path, text } of x.port('homeRepo').versions()) assert.doesNotMatch(text, /Orla/, path);
});

test('purge.undo_merge: what somebody made of an entry stays without the rest of it, and what was taken out comes back to its place', () => {
  const rule = (id: string, words: string, more = {}) => ({ id, words, ...more });
  const [a, b, c] = [rule('a', 'one'), rule('b', 'two', { note: 'Orla' }), rule('c', 'three')];
  // `b` came with the account and the owner has written it anew; the account had taken `c` out.
  assert.deepEqual(rebased([a, b], [a, { ...b, words: 'mine' }], [a, c], true), [a, c, rule('b', 'mine')]);
  assert.deepEqual(rebased({ x: 1 }, { x: 1, y: 2 }, undefined, true), { y: 2 });
  assert.deepEqual(
    rebased(['a'], ['a', 'b'], [], false),
    ['a', 'b'],
    'a list of a file with fields is one value',
  );
});

test('purge.still_a_skill: one that has lost its description is still a skill, called as its folder is', () => {
  const front = ['---', 'name: pay-bills', 'metadata:', '  xinu-spaces: work'];
  const was = [...front, 'description: Pays Orla.', '---', 'Open the list.', ''].join('\n');
  const left = [...front, '---', 'Open the list.', ''].join('\n');
  const path = 'bots/ada/skills/pay-bills/SKILL.md';
  assert.equal(stillASkill(path, was, left), was.replace('Pays Orla.', '"Pay bills"'));
  assert.equal(stillASkill(path, was, was), was);
  assert.equal(stillASkill('bots/ada/notes/x.md', was, left), left);
});
