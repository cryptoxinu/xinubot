import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { orderFor } from '../../src/calls/names.ts';
import { ownMessages } from '../../src/compose/sources.ts';
import type { Workspace } from '../../src/engine/workspace.ts';
import { openTo } from '../../src/memory/pass/own-messages.ts';
import { resolveInputs } from '../../src/tasks/inputs/resolve.ts';
import { placeAttachments } from '../../src/tools/files/attachments.ts';
import { enrol, newSigner } from '../support/signer.ts';
import { DEVICE, NO_LABELS, tempStore, typed } from '../support/temp-store.ts';

// Who reads the earlier messages of a talk and gives something of them to the model at work (R-736): the values of a task
// or a skill, the words of a call, what a document is filled with, the files at hand. What the owner said for one model
// alone that never answered is in none of it. Beside it stands each time what is given on as ever.

const TABLE = 'a table at Rosina for 900 euros.';
const NAMED = `Use opus for this: ${TABLE}`;
const PDF = 'application/pdf';
const TASK = {
  title: 'Table search',
  inputs: [{ name: 'budget', type: 'money' as const, required: true }],
};
interface Sent {
  messageId: string;
  runId: string;
}

/** A talk on the phone of the owner, in which a test says what became of each message. */
function talk(t: TestContext) {
  const s = tempStore(t);
  const threadId = s.thread({ space: 'personal' });
  s.store.tx((tx) => enrol(tx, newSigner(DEVICE), { at: s.clock.now(), kind: 'phone' }));
  let n = 0;
  /** `menu`: what is in the file that comes with these words. */
  const says = (words: string, menu?: string): Sent =>
    s.store.tx((tx) => {
      const files = (menu === undefined ? [] : [menu]).map((text): MessageBlock => {
        const about = { mediaType: PDF, origin: 'owner' as const, labels: NO_LABELS };
        const { sha256, size } = s.blobs.putIn(tx, new TextEncoder().encode(text), about);
        return {
          type: 'attachment',
          blob: sha256,
          name: 'menu.pdf',
          mediaType: PDF,
          size,
          inputKind: 'attached',
        };
      });
      return tx.acceptOwnerMessage({
        ...{ deviceId: DEVICE, clientOpId: `op_${++n}`, threadId, blocks: [...typed(words), ...files] },
        proof: 'session:ses_of_the_phone',
      });
    });
  /** The run has taken the message, and has written down whom it is for when that is one model alone. */
  const begins = ({ messageId, runId }: Sent, isNamed = false): void =>
    s.store.tx((tx) => {
      tx.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([runId, messageId]);
      tx.prepare("UPDATE runs SET state = 'running', named = ? WHERE id = ?").run([
        ...[JSON.stringify(isNamed ? [messageId] : []), runId],
      ]);
    });
  const ends = ({ runId }: Sent): void =>
    void s.store.tx((tx) =>
      tx
        .prepare("UPDATE runs SET state = 'failed', state_reason = 'provider_not_allowed' WHERE id = ?")
        .run([runId]),
    );
  const answers = ({ runId }: Sent): void =>
    void s.store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO steps (id, run_id, n, kind, labels, status, started_at, ended_at, created_at, session_id)
           VALUES (?1, ?2, 1, 'model', ?3, 'done', ?4, ?4, ?4, 'ses_of_the_talk')`,
        )
        .run([s.newId('stp'), runId, JSON.stringify(NO_LABELS), s.clock.now()]),
    );
  /** What a task finds for its one value, and where. */
  const budget = (runId: string): unknown =>
    s.store
      .readTx((r) =>
        resolveInputs(r, TASK, { bot: 'main', space: 'personal', threadId, runId, at: s.clock.now() }),
      )
      .inputs.map((i) => [i.value, i.from]);
  return { s, threadId, says, begins, ends, answers, budget };
}

const BEFORE = [
  ['never answered', NAMED, true, false],
  ['has answered', NAMED, true, true],
  ['was not named', TABLE, false, false],
] as const;
for (const [what, words, isNamed, isAnswered] of BEFORE) {
  test(`named.readers: what was said before, when the one it was for ${what}, is ${what === 'never answered' ? 'given to no tool of another model' : 'there for the tools as ever'}`, (t) => {
    const { s, threadId, says, begins, ends, answers, budget } = talk(t);
    const before = says(words);
    begins(before, isNamed);
    if (isAnswered) answers(before);
    ends(before);
    const now = says('Table search, please.');
    begins(now);
    const isGiven = what !== 'never answered';

    assert.deepEqual(budget(now.runId), isGiven ? [['900 EUR', 'thread']] : [], 'the value of a task');
    const [order, said, open] = s.store.readTx((r) => [
      orderFor(r, now.runId, 'Rosina'),
      ownMessages(r, { threadId, space: 'personal', runId: now.runId }),
      openTo(r, [now.runId], [before.messageId, now.messageId]),
    ]);
    assert.equal(order, isGiven ? words : null, 'the words that a call is made by');
    assert.deepEqual(
      said.map((m) => m.words),
      ['Table search, please.', ...(isGiven ? [words] : [])],
      'the words that a document may quote',
    );
    assert.deepEqual([...open], [...(isGiven ? [before.messageId] : []), now.messageId]);
  });

  test(`named.readers: the file that came with it, when the one it was for ${what}, is ${what === 'never answered' ? 'not at hand for another model' : 'at hand as ever'}`, async (t) => {
    const { s, threadId, says, begins, ends, answers } = talk(t);
    const before = says(words, 'Soup of the day');
    begins(before, isNamed);
    if (isAnswered) answers(before);
    ends(before);
    const now = says('Table search, please.');
    begins(now);
    const placed: string[] = [];
    const workspaces = {
      open: () => Promise.resolve(''),
      placeOnce: (_: string, from: { blob: string }) => Promise.resolve(void placed.push(from.blob)),
    } as unknown as Workspace;
    await placeAttachments({ store: () => s.store, workspaces }, { runId: now.runId, threadId });
    assert.equal(placed.length, what === 'never answered' ? 0 : 1, placed.join());
  });
}

test('named.readers: a run has the words that were said for its own model, before it has answered too', (t) => {
  const { says, begins, budget } = talk(t);
  const own = says(NAMED);
  assert.deepEqual(budget(own.runId), [['900 EUR', 'message']], 'while it waits for its run');
  begins(own, true);
  assert.deepEqual(budget(own.runId), [['900 EUR', 'message']], 'and once that is at work');
});

test('named.readers: what waits for the one that was named is nothing for the run that is at work', (t) => {
  for (const [words, found] of [
    [NAMED, []],
    [TABLE, [['900 EUR', 'message']]],
  ] as const) {
    const { says, begins, budget } = talk(t);
    const first = says('Table search, please.');
    begins(first);
    says(words);
    assert.deepEqual(budget(first.runId), found, words);
  }
});
