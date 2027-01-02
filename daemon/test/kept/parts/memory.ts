import assert from 'node:assert/strict';
import { until } from '../../support/model-lab.ts';
import type { Part } from '../part.ts';
import { SAID_TWICE } from '../talk.ts';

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

const WHICH = 'What does Omar Dell do?';
/** Two things of one person that may not both hold. A bot is told both, until the owner says which. */
export const rivals: Part = {
  ...{ name: 'rivals', letter: 'b' },
  async put(w) {
    for (const [n, words] of SAID_TWICE.entries()) {
      await w.ask(await w.thread(), words);
      const kept = "SELECT 1 FROM facts WHERE subject = 'Omar Dell'";
      await until('the memory', () => w.d.rows(kept).length > n);
    }
    return {};
  },
  async tries(w) {
    await w.ask(await w.thread(), WHICH);
    assert.match(w.shown(), /not settled: "diving instructor" said on [^|]* or "harbour pilot" said on /);
  },
};
