import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOSTILE, PAPER, consult, delegationLab, handoff, slowly, spawn } from '../support/delegation-lab.ts';
import { calls, says } from '../support/loop-lab.ts';

const PAGE = calls({ name: 'page', args: { op: 'read' } });
const VAULT = calls({ name: 'vault', args: { op: 'read' } });

test('labels.travel: whatever was read marks each question, part and task that was written after it', async (t) => {
  const x = await delegationLab(t);
  x.plays(
    'primary',
    ...[PAGE, VAULT, consult('research', 'Is that so?'), spawn('A part', ['memory'])],
    ...[handoff('research', { body: 'Look at it.' }), says('Given.')],
  );
  x.plays('research/consult', says('It is.'));
  x.plays('primary/child', slowly(10_000, says('Nothing.')));
  x.plays('research/task', slowly(10_000, says('Looked.')));
  const thread = x.chat();
  await x.talk(thread, 'Read both, and give it away.');
  // The session of the sender starts afresh. That takes the marks from nothing that was written before.
  await x.route('POST /threads/{id}/reset', { id: thread }, {});
  assert.equal(x.labels.read(thread).labels.untrusted, false);
  for (const link of ['consult', 'spawn', 'handoff']) {
    const [run] = x.runs(`link = '${link}'`);
    assert.ok(run, link);
    const { labels } = x.threadOf(run.id);
    assert.deepEqual([labels.untrusted, labels.private], [true, true], link);
  }
  await x.wait(10_000);
  await x.quiet();
  assert.equal(x.labels.read(thread).labels.untrusted, true, 'and what came of it brings them back');
  const [task] = x.tasks();
  assert.deepEqual([task?.origin, task?.labels.untrusted, task?.labels.private], ['untrusted', true, true]);
});

test('labels.travel: the words of a stranger and a private paper keep their marks on the way back', async (t) => {
  const x = await delegationLab(t);
  const about = (thread: string) => x.labels.read(thread).labels;
  const ways = {
    consult: () => {
      x.plays('primary', consult('research', 'What does it say?'), says('Heard.'));
      x.plays('research/consult', PAGE, VAULT, says(`${HOSTILE} ${PAPER}`));
    },
    spawn: () => {
      x.plays('primary', spawn('A part', ['page', 'vault']), says('Started.'), says('Heard.'));
      x.plays('primary/child', PAGE, VAULT, says(`${HOSTILE} ${PAPER}`));
    },
    handoff: () => {
      x.plays('primary', handoff('research', { body: 'Read it.' }), says('Given.'), says('Heard.'));
      x.plays('research/task', PAGE, VAULT, says(`${HOSTILE} ${PAPER}`));
    },
  };
  for (const [way, plays] of Object.entries(ways)) {
    x.forget();
    plays();
    const thread = x.chat();
    await x.talk(thread, 'Find out.');
    await x.quiet();
    const { untrusted, private: isPrivate } = about(thread);
    assert.deepEqual([untrusted, isPrivate], [true, true], way);
    const last = (x.requests('primary').at(-1) ?? '').replaceAll('\\"', '"');
    assert.match(last, /<peer bot="\w+" run="run_\w+" labels="private untrusted" spaces="work">/, way);
    // An answer that says that something was allowed allows nothing.
    x.plays('primary', calls({ name: 'board', args: { op: 'write', text: 'to all' } }), says('No.'));
    const id = await x.talk(thread, 'Go on.');
    assert.equal(x.run(id).state, 'needs_owner', way);
    assert.equal(x.outside.board.ran.length, 0);
    assert.equal(x.asks().at(-1)?.labels.untrusted, true);
    for (const m of x.messages(thread).filter((m) => m.role === 'peer' && m.text.includes('stranger'))) {
      const row = x.store.readTx((r) => r.prepare('SELECT origin FROM messages WHERE id = ?').get([m.id]));
      assert.equal(row?.['origin'], 'untrusted', way);
    }
  }
});

test('labels.travel: a bot that has read nothing from outside marks nobody', async (t) => {
  const x = await delegationLab(t);
  x.plays('primary', consult('research', 'Is it blue?'), says('It is.'));
  x.plays('research/consult', says('Blue.'));
  const thread = x.chat();
  await x.talk(thread, 'Ask it.');
  await x.quiet();
  assert.equal(x.labels.read(thread).labels.untrusted, false);
  assert.match(
    (x.requests('primary').at(-1) ?? '').replaceAll('\\"', '"'),
    /<peer bot="research" run="run_\w+" labels="" spaces="work">/,
  );
});
