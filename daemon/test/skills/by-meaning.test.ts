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

  /** What the message seems to ask for, and that no guess stands beside it: the line of the skill is in the index. */
  const finds = async (said: string): Promise<string[]> => {
    const asked = await x.tell(x.chat(), said);
    assert.doesNotMatch(asked, /Perhaps meant/);
    return (await x.port('skills').find('primary', 'work', said)).map((f) => f.name);
  };

  assert.deepEqual(await finds(WISH), [], 'the model sleeps');
  x.woken();
  // Right after a message nothing is made, so that the next one never waits.
  await x.wait(3_000);
  assert.deepEqual(await finds(WISH), ['holiday']);
  assert.deepEqual(await finds('Tell me a joke.'), []);

  x.embedder.answer = () => Promise.reject(new Error('gone'));
  assert.deepEqual(await finds(`${WISH} Again.`), [], 'the model is gone, the answer is not');
  assert.deepEqual(await finds('Plan our holiday.'), ['holiday'], 'its words are still enough');
});
