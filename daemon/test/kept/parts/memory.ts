import assert from 'node:assert/strict';
import type { Part } from '../part.ts';

const FACT = 'The spare key lies under the third stone.';
const ASKS = 'Where is the spare key?';

/** Something that the owner has said, and a bot knows it in a talk that began later. */
export const memory: Part = {
  ...{ name: 'memory', letter: 'b' },
  async put(w) {
    const said = { space: 'personal', bot: 'primary', text: FACT, to: 'all' };
    await w.d.phone.change('POST', '/memory/facts', said);
    await w.ask(await w.thread(), ASKS);
    return {};
  },
  async tries(w) {
    await w.ask(await w.thread(), ASKS);
    assert.match(w.shown(), /<recall[^]*third stone/, 'it does not come to mind');
    const { known } = await w.d.phone.call('GET', '/memory/search?space=personal&q=spare%20key');
    assert.match(JSON.stringify(known), /third stone/, 'the owner does not find it');
  },
};
