import assert from 'node:assert/strict';
import type { Part } from '../part.ts';

const OWN = 'morning-walk';
const LINE = 'Finds a walk that ends at a bakery.';
const TEXT = `---\nname: ${OWN}\ndescription: ${LINE}\n---\nLook at the weather first.\n`;
const BUILT_IN = 'designing-a-bot';

/** A skill that the owner wrote, and those that come with the program: a bot is shown both. */
export const skills: Part = {
  ...{ name: 'skills', letter: 'b' },
  async put({ d }) {
    const path = `skills/${OWN}/SKILL.md`;
    await d.phone.change('POST', '/bots/primary/files', { path, text: TEXT, baseCommit: '' });
    return {};
  },
  async tries(w) {
    await w.ask(await w.thread(), 'What can you do?');
    assert.ok(w.shown().includes(LINE), 'a skill of the owner is gone');
    assert.ok(w.shown().includes(BUILT_IN), 'the skills that ship are gone');
  },
};
