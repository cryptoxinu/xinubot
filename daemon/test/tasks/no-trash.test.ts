import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { signed } from '../support/engine-start.ts';
import { ownerRoot } from '../support/folders.ts';
import { onOneDisk, openFolder } from '../support/open-folder.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { calls, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';

// To the owner a thing in the Trash is deleted, so "never delete anything" keeps it out of there (R-606, point 9).

const NEVER = 'never delete anything';
const TEACHES = `Whenever I ask for tidying, look through my papers, and ${NEVER}.`;
const TIDYING = proposal({
  ...{ title: 'Tidying', when: 'Whenever I ask for tidying' },
  steps: [{ words: 'look through my papers', source: null }],
  rules: [{ words: NEVER, check: null }],
});
const files = (args: JsonObject): Turn => calls('files_write', args);

test('no-trash: under "never delete anything" nothing of the owner goes to the Trash, and the bot tidies its own files', async (t) => {
  const folder = join(ownerRoot(t), 'papers');
  mkdirSync(folder);
  const plan = join(folder, 'plan.md');
  writeFileSync(plan, 'The plan.\n');
  let turns: Turn[] = [];
  const heard: string[] = [];
  const d = await teachDay(t, {
    ...{ swap: onOneDisk, writes: () => TIDYING },
    chat: decidesBy(
      (words) => (words.startsWith('Whenever') ? { as: 'task' } : null),
      (seen) => {
        heard.push(seen.blocks.at(-1)?.body ?? '');
        return turns.shift() ?? says('All right.');
      },
    ),
  });
  const tail = (): string => d.lines.slice(-8).join('');
  assert.equal(await d.host.need('core-tools'), 'ready');
  // Nothing is asked here, so what is held back is held back by the rule alone.
  d.store.tx((tx) =>
    signed(tx, { kind: 'bot_permission', key: 'primary.mode', value: 'run_everything', at: Date.now() }),
  );
  await openFolder(d, folder);
  assert.equal(await d.ask(await d.thread(), TEACHES), 'succeeded', tail());
  assert.deepEqual(d.task('tidying')?.rules[0]?.check, { kind: 'never_act', act: ['delete'] });
  const inTrash = (): string[] => readdirSync(d.root).filter((name) => name.startsWith('trashed '));
  const trashing = (): unknown[] =>
    d
      .rows("SELECT status FROM steps WHERE tool = 'files_write' AND operation = 'trash' ORDER BY rowid")
      .map((s) => s['status']);

  turns = [
    files({ op: 'write', path: 'scratch.md', content: 'Notes.\n' }),
    files({ op: 'trash', paths: [plan] }),
    // One of the owner's among its own is enough.
    files({ op: 'trash', paths: ['scratch.md', plan] }),
    files({ op: 'trash', paths: ['scratch.md'] }),
    says('It is tidy.'),
  ];
  heard.length = 0;
  assert.equal(await d.ask(await d.thread(), 'Tidying, please.'), 'succeeded', tail());
  assert.equal(readFileSync(plan, 'utf8'), 'The plan.\n');
  assert.ok(!inTrash().includes('trashed plan.md'), inTrash().join());
  const refused = heard.filter((x) => /the owner's rule for this work forbids it: \\*"never delete/.test(x));
  assert.equal(refused.length, 2, heard.join('\n'));
  assert.equal(trashing().at(-1), 'done', trashing().join());
  assert.equal(trashing().filter((s) => s === 'done').length, 1);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);

  // In a talk that has nothing to do with the task the same call goes through.
  turns = [files({ op: 'trash', paths: [plan] }), says('It is in the Trash.')];
  assert.equal(await d.ask(await d.thread(), 'Put the old plan into the Trash.'), 'succeeded', tail());
  assert.deepEqual([existsSync(plan), inTrash().includes('trashed plan.md')], [false, true]);
});
