import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { orderFor } from '../../src/calls/names.ts';
import { ownMessages } from '../../src/compose/sources.ts';
import type { Workspace } from '../../src/engine/workspace.ts';
import { XinuError } from '../../src/errors.ts';
import { openTo } from '../../src/memory/pass/own-messages.ts';
import { resolveInputs } from '../../src/tasks/inputs/resolve.ts';
import { type Did, wentWell } from '../../src/tasks/teach/from-run.ts';
import { noteFiles } from '../../src/store/file-records.ts';
import { askedWith, saidBy } from '../../src/tasks/teach/said.ts';
import {
  heldFile,
  isReserved,
  placeAttachments,
  withheldDocuments,
} from '../../src/tools/files/attachments.ts';
import { filesHere } from '../../src/voices/chat-files.ts';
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

test('named.readers: a search has nothing of what stands in a file that came for another model, until the same file is sent for anybody', (t) => {
  const { s, threadId, says, begins, ends } = talk(t);
  const before = says(NAMED, 'Soup of the day');
  const id = s.newId('dfl');
  s.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO doc_files (id, space, kind, place, name, tag, labels, created_at)
         SELECT ?, 'personal', 'pdf', 'blob:' || sha256, 'menu.pdf', sha256, ?, ? FROM file_refs`,
      )
      .run([id, JSON.stringify(NO_LABELS), s.clock.now()]),
  );
  const withheldFrom = (runId: string): string[] =>
    s.store.readTx((r) => withheldDocuments(r, { runId, threadId, space: 'personal' }));
  begins(before, true);
  assert.deepEqual(withheldFrom(before.runId), [], 'its own model has it');
  ends(before);
  const now = says('Table search, please.');
  begins(now);
  assert.deepEqual(withheldFrom(now.runId), [id]);
  ends(now);
  const again = says('Keep this menu.', 'Soup of the day');
  begins(again);
  assert.deepEqual(withheldFrom(again.runId), []);
});

/** The digest that stands in the place of the file of a message. */
const digestOf = ({ s }: ReturnType<typeof talk>, { messageId }: Sent): string =>
  s.store.readTx((r) =>
    String(r.prepare('SELECT sha256 FROM file_refs WHERE message_id = ?').get([messageId])?.['sha256']),
  );
/**
 * Whether a run that names a file by its digest gets its bytes, and whether it may send them on. Both ways and a third one,
 * which takes a task out of a file, have to say the same.
 */
function gets({ s, threadId }: ReturnType<typeof talk>, runId: string, digest: string): boolean {
  const at = { runId, threadId };
  return s.store.readTx((r) => {
    const isHeld = heldFile(r, digest, at) !== null;
    let isSent = true;
    try {
      filesHere(r, [{ name: 'menu.pdf', sha256: digest }], at);
    } catch (e) {
      if (!(e instanceof XinuError && e.code === 'not_found')) throw e;
      isSent = false;
    }
    assert.deepEqual([isSent, !isReserved(r, digest, at)], [isHeld, isHeld]);
    return isHeld;
  });
}
for (const [what, words, isNamed, isAnswered] of BEFORE) {
  const isGiven = what !== 'never answered';
  test(`named.digest: a file from before, when the one it was for ${what}, is ${isGiven ? 'read by its digest as ever' : 'not had by its digest either'}`, (t) => {
    const x = talk(t);
    const before = x.says(words, 'Soup of the day');
    const digest = digestOf(x, before);
    x.begins(before, isNamed);
    assert.equal(gets(x, before.runId, digest), true, 'its own run');
    if (isAnswered) x.answers(before);
    x.ends(before);
    const now = x.says('Table search, please.');
    x.begins(now);
    assert.equal(gets(x, now.runId, digest), isGiven);
    // Code of the owner's own, which asks for no run, has it all the same.
    assert.ok(x.s.store.readTx((r) => heldFile(r, digest, { threadId: x.threadId })));
  });
}

test('named.digest: a file that waits with words for another model is not had by the run at work', (t) => {
  const x = talk(t);
  const first = x.says('Table search, please.');
  x.begins(first);
  const [named, plain] = [x.says(NAMED, 'Soup of the day'), x.says(TABLE, 'Cake of the day')];
  assert.deepEqual(
    [named, plain].map((m) => gets(x, first.runId, digestOf(x, m))),
    [false, true],
  );
});

const AGAIN: [string, (x: ReturnType<typeof talk>, digest: string) => unknown][] = [
  ['in a message for anybody', (x) => x.says('Keep this menu.', 'Soup of the day')],
  [
    'on a card',
    ({ s, threadId }, blob) =>
      s.store.tx((tx) =>
        tx.putCard({
          ...{ kind: 'file', threadId, createdBy: 'bot', labels: NO_LABELS },
          body: { blob, name: 'menu.pdf' },
        }),
      ),
  ],
];
for (const [where, comes] of AGAIN)
  test(`named.digest: once the same file has come ${where} too, it is read by its digest`, (t) => {
    const x = talk(t);
    const before = x.says(NAMED, 'Soup of the day');
    const digest = digestOf(x, before);
    x.begins(before, true);
    x.ends(before);
    const now = x.says('Table search, please.');
    x.begins(now);
    assert.equal(gets(x, now.runId, digest), false);
    comes(x, digest);
    assert.equal(gets(x, now.runId, digest), true);
  });

test('named.digest: a step of a bot that has made the same file makes it known, and another space does not', (t) => {
  const x = talk(t);
  const before = x.says(NAMED, 'Soup of the day');
  const digest = digestOf(x, before);
  x.begins(before, true);
  x.ends(before);
  const now = x.says('Table search, please.');
  x.begins(now);
  const heldNow = (): boolean =>
    x.s.store.readTx((r) => heldFile(r, digest, { runId: now.runId, threadId: x.threadId })) !== null;
  for (const [space, isHeld] of [
    ['work', false],
    ['personal', true],
  ] as const) {
    const threadId = x.s.thread({ space });
    x.s.store.tx((tx) =>
      noteFiles(tx, {
        ...{ holder: `a step in ${space}`, threadId, files: [digest], origin: 'agent', labels: NO_LABELS },
      }),
    );
    assert.equal(heldNow(), isHeld, space);
  }
});

/** Whether a run may teach with a message, as `skill.teach` asks it. */
const teaches = ({ s, threadId }: ReturnType<typeof talk>, runId: string, { messageId }: Sent): boolean =>
  s.store.readTx((r) => {
    try {
      return saidBy(r, { threadId, runId }, [messageId]).length === 1;
    } catch (e) {
      if (e instanceof XinuError && e.code === 'policy_blocked') return false;
      throw e;
    }
  });
/** The messages whose sentences stand in the notes of a run. `NAMED` alone says who is to answer it. */
const besides = ({ s, threadId }: ReturnType<typeof talk>, runId: string, named: readonly Sent[]): string[] =>
  s.store.readTx((r) =>
    askedWith(r, { runId, threadId }, (id) => named.some(({ messageId }) => messageId === id)),
  );

for (const [what, words, isNamed, isAnswered] of BEFORE) {
  const isGiven = what !== 'never answered';
  test(`named.teaching: a message from before, when the one it was for ${what}, ${isGiven ? 'teaches as ever' : 'is refused when another model is to teach with it'}`, (t) => {
    const x = talk(t);
    const before = x.says(words);
    x.begins(before, isNamed);
    assert.equal(teaches(x, before.runId, before), true, 'its own run');
    if (isAnswered) x.answers(before);
    x.ends(before);
    const now = x.says('Table search, please.');
    x.begins(now);
    assert.equal(teaches(x, now.runId, before), isGiven);
    assert.equal(teaches(x, now.runId, now), true);
  });
}

test('named.teaching: what waits for the one that was named is in no notes of the run at work, and teaches nothing there', (t) => {
  const x = talk(t);
  const first = x.says('Table search, please.');
  x.begins(first);
  const plain = x.says(TABLE);
  const named = x.says(NAMED);
  const last = x.says(TABLE);
  assert.deepEqual(
    [plain, named, last].map((m) => teaches(x, first.runId, m)),
    [true, false, true],
  );
  // What came after the one that was named waits behind it.
  const ids = [first, plain].map((m) => m.messageId);
  assert.deepEqual(besides(x, first.runId, [named]), ids);
  assert.deepEqual(besides(x, first.runId, []), [...ids, named.messageId, last.messageId]);
});

test('named.teaching: beside what was said for one model alone nothing else that waits is in its notes', (t) => {
  const x = talk(t);
  const own = x.says(NAMED);
  x.says(TABLE);
  // Its run has written down whom it is for, and is marked on the message with the first answer.
  const writes = (named: readonly string[]): void =>
    void x.s.store.tx((tx) =>
      tx
        .prepare("UPDATE runs SET state = 'running', named = ? WHERE id = ?")
        .run([JSON.stringify(named), own.runId]),
    );
  writes([own.messageId]);
  assert.deepEqual(besides(x, own.runId, [own]), [own.messageId]);
  x.begins(own, true);
  assert.deepEqual(besides(x, own.runId, [own]), [own.messageId], 'nor once it has read it');
});

test('named.teaching: thanks that were said for another model do not say that work went well', (t) => {
  for (const [words, isWell] of [
    ['Perfect. Use opus for this.', false],
    ['Perfect.', true],
  ] as const) {
    const x = talk(t);
    const asked = x.says('Find hotels in Porto under 120 euros.');
    x.begins(asked);
    x.answers(asked);
    x.ends(asked);
    x.says(words);
    const said = [{ messageId: asked.messageId, words: 'Find hotels in Porto under 120 euros.' }];
    const did: Did = {
      runId: asked.runId,
      said: said.map((m) => ({ ...m, items: [], masked: [] })),
      ...{ places: [], accounts: [], task: null },
    };
    const where = { threadId: x.threadId, bot: 'main', space: 'personal' };
    assert.equal(
      x.s.store.readTx((r) => wentWell(r, where, did)),
      isWell,
      words,
    );
  }
});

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
