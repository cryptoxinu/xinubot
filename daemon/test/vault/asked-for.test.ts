import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { calls, everywhere, items, requests, says, textsOf } from './catch-lab.ts';
import { finds } from '../support/spellings.ts';

/*
 * The bot asks for a secret, and no reader is there: the answer says by nothing in it what it is, and the question does.
 */

const QUESTION = 'What is the password of your wifi?';

test('an answer on a card to a question for a secret: no model gets it, and the run goes on (LC-22)', async (t) => {
  const d = await wholeDaemon(t, [calls('ask_owner', { op: 'ask', prompt: QUESTION }), says('Thanks.')]);
  const threadId = await d.thread();
  const { runId } = await d.phone.send(threadId, 'set up the new printer');
  assert.equal(await d.settled(runId as string), 'needs_owner');
  const card = String(d.rows("SELECT id FROM cards WHERE kind = 'question'")[0]?.['id']);
  await d.phone.answer(card, { text: 'marmalade' });
  assert.equal(await d.settled(runId as string, 'needs_owner'), 'succeeded', d.lines.slice(-5).join(''));
  assert.match(requests(d, 1), /\[vault: Held back\]/);
  assert.deepEqual(finds('marmalade', await everywhere(d)), []);
  assert.doesNotMatch(requests(d, 0), /marmalade/);
});

for (const question of [QUESTION, 'Do you have the PIN of the printer?'])
  test(`the same in the chat: ${question} It is held, and Undo gives it to the next run (LC-22, LC-32)`, async (t) => {
    const d = await wholeDaemon(t, [says(question), says('Thanks.'), says('Then I use it.')]);
    const threadId = await d.thread();
    await d.ask(threadId, 'set up the new printer');
    assert.equal(await d.ask(threadId, 'marmalade'), 'succeeded', d.lines.slice(-5).join(''));
    assert.deepEqual(textsOf(d, threadId, 'owner'), ['set up the new printer', '[vault: Held back]']);
    assert.doesNotMatch(requests(d, 0), /marmalade/);
    const [take] = d.rows('SELECT source, item_id FROM vault_takes');
    await d.phone.change('POST', `/vault/items/${String(items(d)[0]?.['id'])}/put-back`, {
      messageId: String(take?.['source']),
    });
    assert.equal(textsOf(d, threadId, 'owner')[1], 'marmalade');
  });
