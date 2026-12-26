import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunWorkspaces } from '../../src/engine/workspace.ts';
import { builtinSkills } from '../../src/skills/disk-source.ts';
import { skillsModule } from '../../src/skills/module.ts';
import { fakeModule } from '../support/fake-start.ts';
import { memoryStart } from '../support/memory-start.ts';
import { skillText, tempFolder } from '../support/skills-start.ts';

/** The embedder of the tests holds a holiday and Lisbon for one meaning, and no list of words does. */
const WISH = 'What about Lisbon?';
const HINT = 'Perhaps meant: holiday';

test('similar: memory lends its model of meaning, and without it a message goes on by words alone', async (t) => {
  const x = await memoryStart(t, {
    modules: (dir) => [
      fakeModule('workspaces', {
        wire: (h) => {
          const parts = { blobs: () => h.port('blobs'), store: () => h.store };
          h.provide('workspace', new RunWorkspaces({ dataRoot: dir.root, ...parts }));
        },
      }),
      skillsModule({
        get folder() {
          return dir.root;
        },
        builtin: builtinSkills(tempFolder(t)),
      }),
    ],
  });
  assert.equal(await x.h.need('skills'), 'ready');
  x.put({ 'skills/holiday/SKILL.md': skillText('holiday', 'Our vacation.') });
  await x.wait(1);

  assert.ok(!(await x.tell(x.chat(), WISH)).includes(HINT), 'the model sleeps');
  x.woken();
  // Right after a message nothing is made, so that the next one never waits.
  await x.wait(3_000);
  assert.ok((await x.tell(x.chat(), WISH)).includes(HINT));
  assert.ok(!(await x.tell(x.chat(), 'Tell me a joke.')).includes(HINT));

  x.embedder.answer = () => Promise.reject(new Error('gone'));
  assert.ok(
    !(await x.tell(x.chat(), `${WISH} Again.`)).includes(HINT),
    'the model is gone, the answer is not',
  );
  assert.ok((await x.tell(x.chat(), 'Plan our holiday.')).includes(HINT), 'its words are still enough');
});
