import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { StoredAuditLog } from '../../src/audit/log.ts';
import { type Task, findTask, writeTask } from '../../src/bots/delegation/tasks.ts';
import { PictureRows } from '../../src/pictures/rows.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import type { Tx } from '../../src/store/index.ts';
import { saysWithheld, threadOfMessage, threadOfRun } from '../../src/store/talks.ts';
import { writeInputs } from '../../src/tasks/pick/runs.ts';
import { askedBy, markTaught } from '../../src/tasks/teach/taught.ts';
import { CARD, DEVICE, NO_LABELS, tempStore, typed } from '../support/temp-store.ts';

const STANDS = '[vault: Know]';

/** Two conversations with a run each. An ordinary word, which is also the name of a field, went out of the first one. */
function lab(t: Parameters<typeof tempStore>[0], words = 'summer') {
  const redactor = new PatternRedactor();
  const s = tempStore(t, { redactor });
  const talk = (n: number) => {
    const threadId = s.thread();
    const about = { deviceId: DEVICE, clientOpId: `op-${n}`, threadId, blocks: typed('Hello') };
    return { threadId, ...s.store.tx((tx) => tx.acceptOwnerMessage(about)) };
  };
  const [here, there] = [talk(1), talk(2)];
  redactor.withhold({ threads: [here.threadId], swaps: [{ words, standIn: STANDS, item: 'itm_1' }] });
  const both = [
    { ...here, stands: STANDS },
    { ...there, stands: words },
  ];
  const tx = <T>(fn: (t: Tx) => T): T => s.store.tx(fn);
  return { s, both, here, there, tx };
}

test('store.of_a_talk: what holds a value together stays, and its content is as the vault left the conversation', (t) => {
  const { both, here, tx } = lab(t, 'text');
  for (const { threadId, stands } of both) {
    assert.equal(
      tx((x) => x.clean('a text of them', threadId)),
      `a ${stands} of them`,
    );
    const block = { type: 'text', text: 'it is text' };
    assert.deepEqual(
      tx((x) => x.cleanJson(block, threadId)),
      { type: 'text', text: `it is ${stands}` },
    );
  }
  assert.equal(
    tx((x) => x.clean('a text of them', null)),
    'a text of them',
  );
  const says = (value: JsonObject, thread: string | null): boolean =>
    tx((x) => saysWithheld(x, value, thread));
  assert.ok(says({ text: 'it is text' }, here.threadId));
  assert.ok(!says({ text: 'it is text' }, null));
  assert.ok(!says({ text: 'it is another' }, here.threadId), 'the name of a field is no such word');
});

test('store.of_a_talk: a run and a message say of which conversation they are, and what is not there of none', (t) => {
  const { here, tx } = lab(t);
  assert.equal(
    tx((x) => threadOfRun(x, here.runId)),
    here.threadId,
  );
  assert.equal(
    tx((x) => threadOfMessage(x, here.messageId)),
    here.threadId,
  );
  for (const id of ['run_gone', undefined, null])
    assert.deepEqual(
      tx((x) => [threadOfRun(x, id), threadOfMessage(x, id)]),
      [null, null],
    );
});

test('store.of_a_talk: a task that another bot is given has the words of the talk that gives it', (t) => {
  const { s, both, tx } = lab(t);
  for (const { threadId, stands } of both) {
    const task: Task = {
      ...{ id: s.newId('tsk'), space: 'work', title: 'Plan the summer', state: 'open', origin: 'agent' },
      // It is worked on in a talk of its own, of which the vault knows nothing.
      ...{ labels: NO_LABELS, mode: 'ask', threadId: s.thread(), createdAt: 1 },
      body: {
        ...{ v: 1, text: 'Ask about summer', attempts: 0 },
        notes: [{ at: 1, bot: 'main', origin: 'agent', text: 'summer it is' }],
      },
    };
    tx((x) => {
      writeTask(x, task, threadId);
    });
    const kept = tx((x) => findTask(x, task.id));
    assert.deepEqual(
      [kept?.title, kept?.body.text, kept?.body.notes[0]?.text],
      [`Plan the ${stands}`, `Ask about ${stands}`, `${stands} it is`],
    );
  }
});

test('store.of_a_talk: a button of a card does what it says after its words were cleaned as those of the card', (t) => {
  const { both, tx } = lab(t);
  for (const { messageId, threadId, stands } of both) {
    const label = 'Call it summer';
    const options = { [label]: { do: 'rename' as const, task: 'tsk_1', to: 'summer' } };
    const id = tx((x) => {
      const body = { prompt: 'Which?', options: [label], allowFreeText: false };
      const card = x.putCard({ threadId, createdBy: 'bot', labels: NO_LABELS, kind: 'question', body });
      const row = { messageId, start: 0, end: 5, home: 'task', state: 'asked' } as const;
      markTaught(x, { ...row, card: { id: card, options } }, 1);
      return card;
    });
    const stored = tx((x) => x.prepare('SELECT body FROM cards WHERE id = ?').get([id]))?.['body'];
    const [shown = ''] = (JSON.parse(String(stored)) as { options: string[] }).options;
    assert.equal(shown, `Call it ${stands}`);
    const wish = tx((x) => askedBy(x, id))?.options[shown];
    assert.deepEqual(wish, { do: 'rename', task: 'tsk_1', to: stands });
  }
  assert.equal(
    tx((x) => askedBy(x, CARD)),
    null,
  );
});

test('store.of_a_talk: the inputs of a task and a row of the audit log are of the talk of their run', (t) => {
  const { s, both, tx } = lab(t);
  const audit = new StoredAuditLog({ store: () => s.store, clock: s.clock });
  for (const { runId, stands } of both) {
    const id = s.newId('trn');
    const row = {
      ...{ id, runId, bot: 'main', task: 'tsk_1', version: 'v', rev: 1, told: 1 },
      inputs: [],
      missing: [],
    };
    tx((x) => {
      x.prepare(
        `INSERT INTO task_runs (id, run_id, bot, task, version, rev, plan, created_at)
         VALUES (?, ?, 'main', 'tsk_1', 'v', 1, '{}', 1)`,
      ).run([id, runId]);
      const inputs = [{ name: 'when', value: 'in summer', from: 'answer' as const }];
      writeInputs(x, row, { inputs, missing: [], asked: true });
      audit.append(x, { kind: 'search', body: { runId, query: 'a house for the summer' } });
    });
    const plan = tx((x) => x.prepare('SELECT plan FROM task_runs WHERE id = ?').get([id]))?.['plan'];
    assert.deepEqual(JSON.parse(String(plan)), {
      ...{ inputs: [{ name: 'when', value: `in ${stands}`, from: 'answer' }], missing: [], asked: true },
    });
    const body = tx((x) => x.prepare('SELECT body FROM audit_log ORDER BY n DESC LIMIT 1').get())?.['body'];
    assert.equal((JSON.parse(String(body)) as JsonObject)['query'], `a house for the ${stands}`);
  }
  assert.ok(audit.verify().ok);
});

test('store.of_a_talk: the name of a picture and what a model said of it are of the talk that shows it', (t) => {
  const { s, both, tx } = lab(t);
  const nobody = (): never => assert.fail('nothing of a file is asked for here');
  const rows = new PictureRows({
    ...{ store: () => s.store, clock: s.clock, newId: s.newId },
    ...{ blobs: nobody, judge: nobody },
  });
  both.forEach(({ threadId, runId, stands }, i) => {
    const at = { threadId, runId, space: 'work' };
    const { id, name } = rows.refer({ blob: `${i}`.repeat(64), labels: NO_LABELS, name: 'summer.png' }, at);
    assert.equal(name, `${stands}.png`);
    rows.mark(id, { state: 'described', text: 'A beach in summer', runId });
    const row = tx((x) => x.prepare('SELECT description FROM picture_refs WHERE id = ?').get([id]));
    assert.equal(row?.['description'], `A beach in ${stands}`);
  });
});
