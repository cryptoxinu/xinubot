import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { filesIn, finds } from '../support/spellings.ts';
import { decidesBy, proposal, teachDay } from '../support/teach-day.ts';
import { blocks, made } from './words.ts';
import { saidIn } from '../../src/tasks/teach/said.ts';

const FARES: JsonObject = proposal({
  ...{ title: 'Award fares', when: 'Whenever I ask for award fares' },
  sources: [{ label: 'point.me', name: 'point.me', site: 'point.me' }],
  steps: [{ words: 'compare them', source: null }],
});

test('a password in a task is said as "your password", and a new one becomes the next version of the same item', async (t) => {
  const [OLD, NEW] = ['marmaladejar7', 'plumcustard9'];
  const d = await teachDay(t, { writes: () => FARES, chat: decidesBy(() => ({ as: 'task' })) });
  const thread = await d.thread();
  const tell = async (words: string): Promise<string> => {
    assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-6).join(''));
    return JSON.stringify(d.said(thread));
  };
  const told = [
    await tell(
      `Whenever I ask for award fares, log into point.me with the password ${OLD}, then compare them.`,
    ),
  ];
  const items = () =>
    d.rows("SELECT id, title, version FROM vault_items WHERE state <> 'removed'").map((x) => ({ ...x }));
  const [first, ...none] = items();
  assert.equal(none.length, 0);
  assert.deepEqual(d.task('award-fares')?.sources[0]?.items, [first?.['id']]);

  told.push(await tell(`Change Award fares: the password is ${NEW}.`));
  // One item, with its name, and what is in it now is the new one.
  assert.deepEqual(items(), [{ ...first, version: Number(first?.['version']) + 1 }]);
  assert.deepEqual(d.task('award-fares')?.sources[0]?.items, [first?.['id']]);
  assert.deepEqual(d.task('award-fares')?.rules, [], 'a password is no rule');
  assert.match(
    told[1] ?? '',
    /"Done\. \*\*Award fares\*\* uses your new password for point\.me from now on\."/,
  );
  assert.doesNotMatch(told.join(), /\[vault|Change Award fares/);

  // Whoever writes up the next task knows the names of what is there, and no value (R-371, point 3).
  await tell('Whenever I ask for a hotel, look at Innfinder.');
  const next = JSON.stringify(d.writers().at(-1));
  assert.match(next, /Items in the vault: [^]*Known sites: [^]*point\.me/);

  await d.stop();
  const all = new Map<string, Buffer | string>([
    ...filesIn(d.root),
    ['the log', d.lines.join('')],
    ['the models', JSON.stringify(d.script.seen)],
  ]);
  for (const secret of [OLD, NEW]) assert.deepEqual(finds(secret, all), []);
});

test('a stand-in is never cut, and where the vault doubts the end of a password the owner is shown to it', () => {
  const words = (stand: string): string =>
    `Whenever I ask for award fares, log into point.me with ${stand}, check award fares and then compare them.`;
  const kept = (stand: string) => {
    const text = words(stand);
    const start = text.indexOf('[vault');
    return made([
      saidIn(
        'msg_1',
        blocks({
          ...{ type: 'text', text, inputKind: 'typed' },
          ranges: [{ start, end: start + stand.length, kind: 'vault', item: 'itm_1' }],
        }),
      ),
    ]);
  };
  const plain = kept('[vault: Log, point.me]');
  const all = JSON.stringify([plain.task.steps, plain.task.sources]);
  assert.doesNotMatch(all.replaceAll('[vault: Log, point.me]', ''), /\[vault|point\.me\]/);
  assert.match(all, /check award fares/);
  assert.match(all, /compare them/);
  assert.deepEqual(plain.notSure, []);

  const { notSure } = kept('[vault: Log, point.me, may end sooner]');
  assert.equal(notSure.length, 1);
  assert.doesNotMatch(JSON.stringify(notSure), /may end sooner/);
  assert.equal(notSure[0]?.what, 'whether your password for point.me ends where I took it to');
  assert.equal(notSure[0]?.isVault, true);
});

test('a login of another sentence goes to a task only when it is of nothing else', async (t) => {
  const WINE = proposal({
    ...{ title: 'Wine', when: 'Whenever I ask for a wine' },
    sources: [{ label: 'Vinolog', name: null, site: null }],
  });
  const d = await teachDay(t, {
    writes: (said) => (said.includes('wine') ? WINE : { ...FARES, steps: [] }),
    chat: decidesBy((words) => (words.startsWith('Whenever') ? { as: 'task' } : null)),
  });
  const thread = await d.thread();
  await d.ask(thread, 'Whenever I ask for a wine, check Vinolog. The password for Books is marmaladejar7.');
  assert.deepEqual(
    d.task('wine')?.sources.map((s) => [s.label, s.items]),
    [['Vinolog', undefined]],
  );
  // Nor is the owner asked where in this task it belongs.
  assert.doesNotMatch(JSON.stringify(d.said(thread)), /Not sure/);

  const next = await d.thread();
  await d.ask(next, 'Whenever I ask for award fares, look at point.me. The password is plumcustard9.');
  const [item] = d.rows("SELECT id FROM vault_items WHERE state <> 'removed' ORDER BY id DESC LIMIT 1");
  assert.deepEqual(d.task('award-fares')?.sources[0]?.items, [item?.['id']]);
});
