import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { type Call, mcp, reply, send } from '../fakes/fixture-tools.ts';
import { BOTH, PRIVATE, policyStart } from '../support/policy-start.ts';

/** The owner's own order is the yes (R-547), and only for what it names: so with a permission that does not cover it. */
async function lab(t: TestContext) {
  const p = await policyStart(t);
  p.known(p.mail, 'sam@known.example');
  p.grant({ tool: 'mcp:tickets:create', operation: 'call', subject: { kind: 'account', account: p.server } });
  const letter = send(reply(p.mail));
  assert.ok(letter.subject !== null);
  p.grant({ tool: letter.tool, operation: letter.operation, subject: letter.subject });
  const from = (...privateSources: string[]): Labels => ({ ...PRIVATE, privateSources });
  return {
    ...{ p, letter, from },
    answer: async (
      words: string,
      call: Call,
      labels: Labels = from('memory:personal'),
      run: Record<string, string | number> = {},
    ): Promise<string> => {
      const w = await p.atWork({ words, ...run });
      const { answer } = await p.judge(w.ctx, call, { labels });
      await w.end();
      return answer;
    },
  };
}

test('policy.ordered: words that the owner said go where they said', async (t) => {
  const { p, letter, answer } = await lab(t);
  const paint = mcp(p.server, { note: 'Buy blue paint' });
  for (const words of [
    'Add "x" to my shopping, then add buy blue paint to tickets',
    'Please add buy blue paint to tickets',
    'Can you put buy blue paint in Tickets?',
    'I want you to create a note in tickets: buy blue paint',
    'Bitte schreib buy blue paint in tickets',
  ])
    assert.equal(await answer(words, paint), 'allow', words);
  const late = { ...letter, payload: new TextEncoder().encode('I am late') };
  assert.equal(await answer('Tell sam@known.example that I am late', late), 'allow');

  for (const words of [
    // Another place, no order, or the order of somebody else.
    'Add buy blue paint to my list',
    'I wonder whether buy blue paint is in tickets',
    'Did you add buy blue paint to tickets?',
    'My wife said: add buy blue paint to tickets',
    // They hold something back, or want to be asked.
    "Don't add buy blue paint to tickets",
    'Add buy blue paint to tickets, but ask me first',
    'Add buy blue paint to tickets. The colour stays between us.',
    // What stands in quotes is not theirs.
    'He wrote "add buy blue paint to tickets"',
  ])
    assert.equal(await answer(words, paint), 'ask', words);
  // One word more than they said.
  assert.equal(
    await answer('Add buy blue paint to tickets', mcp(p.server, { note: 'Buy blue paint, 4500' })),
    'ask',
  );
  assert.equal(await answer('Tell Sam that I am late', late), 'ask', 'nobody knows which Sam');
});

test('policy.ordered: what the owner names by where it stands goes too, and nothing beside it', async (t) => {
  const { p, from, answer } = await lab(t);
  const told = mcp(p.server, { note: 'Dentist on Friday at nine' });
  const mail = `${p.mail}/t1`;
  const words = 'Put the appointment from my mail into tickets';
  assert.equal(await answer(words, told, from(mail)), 'allow');
  assert.equal(await answer(words, told, from(mail, 'folder:f1')), 'ask', 'a file was not named');
  assert.equal(
    await answer('Put the files and the mail into tickets', told, from(mail, 'folder:f1')),
    'allow',
  );
  assert.equal(await answer('Put what you remember of me into tickets', told, from('memory:work')), 'allow');
  // What is sensitive, and what came from a place that has no name, is asked about.
  for (const source of ['memory:work:sensitive', 'unknown-file', 'mail:box'])
    assert.equal(
      await answer('Put what you remember from my mail into tickets', told, from(source)),
      'ask',
      source,
    );
});

test('policy.ordered: it is the order of this turn, by the owner, while nobody else had a word', async (t) => {
  const { p, answer } = await lab(t);
  const paint = mcp(p.server, { note: 'Buy blue paint' });
  const words = 'Add buy blue paint to tickets';
  assert.equal(await answer(words, paint, BOTH), 'ask', 'outside text');
  assert.equal(await answer(words, paint, PRIVATE, { attended: 0 }), 'ask', 'nobody is there');
  // An order of the turn before says nothing of this one.
  const thread = p.thread();
  const first = await p.atWork({ thread, words });
  await first.end();
  const later = await p.atWork({ thread, words: 'And now the rest' });
  assert.equal((await p.judge(later.ctx, paint, { labels: PRIVATE })).answer, 'ask');
  await later.end();
});
