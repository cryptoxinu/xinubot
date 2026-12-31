import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { OrderAnswer, ProposedAction } from '../../src/policy/types.ts';
import { finds } from '../kept/talk.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { formCard, turnsFor } from '../support/form-owner.ts';
import { textOf } from '../support/loop-lab.ts';
import { mailDaemon } from '../support/mail-daemon.ts';
import { FORMS, playedForms } from '../support/played-forms.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

const ADDRESS = `${FORMS}/one`;
const SENDER = 'office@school.example';

async function offered(t: TestContext, words: string, ordered: boolean) {
  const turns: Turn[] = [];
  const x = await mailDaemon(t, () => turns.shift(), { forms: true });
  const { d } = x;
  x.mails.box(sam).put({
    id: 'enrol-1',
    thread: 'enrol',
    at: Date.now() - 1000,
    from: `School <${SENDER}>`,
    subject: 'Enrolment',
    text: `Fill in the form at ${ADDRESS}.`,
  });
  const { mail: account } = await x.connect('google', sam);
  assert.equal(await d.host.need('errands'), 'ready');
  const browser = Object.assign(d.host.port('browser'), playedForms().browser);
  const opened = t.mock.method(browser, 'open');
  const thread = await d.thread();
  const judged: ProposedAction[] = [];
  t.mock.method(d.host.port('ownerOrder'), 'of', (act: ProposedAction): Promise<OrderAnswer> => {
    judged.push(act);
    const [row] = d.rows("SELECT id FROM messages WHERE run_id = ? AND role = 'owner'", act.runId);
    return Promise.resolve(ordered ? { answer: 'ordered', message: String(row?.['id']) } : { answer: 'not' });
  });
  turns.push(
    finds('mail', 'thread', { ref: { channel: 'mail', account, threadId: 'enrol', messageId: 'enrol-1' } }),
    ...turnsFor(() => d, ADDRESS).slice(0, 2),
  );
  assert.equal(await d.ask(thread, words), 'needs_owner', textOf(d.script.seen.at(-1)).slice(-1500));
  return { opened, judged, card: formCard(d, thread).body };
}

test('mail-order: a request for a summary leaves the form in the mail unopened', async (t) => {
  const { opened, judged, card } = await offered(t, 'Summarize the mail from the school.', false);
  assert.equal(opened.mock.callCount(), 0, 'a summary must not open the form');
  assert.equal(judged.length, 1);
  assert.equal(card.step, 'proposed');
  assert.equal(card.address, ADDRESS);
  assert.equal(card.proposedBy, SENDER);
});

test('mail-order: the owner ordered this form by naming the mail, so it goes straight to the sheet', async (t) => {
  const { opened, judged, card } = await offered(t, 'Fill in the form from the school.', true);
  assert.equal(judged.length, 1, 'the order must come from the judge');
  assert.equal(judged[0]?.target['sender'], 'school.example');
  assert.equal(judged[0]?.address?.learnedFrom, 'mail:enrol-1');
  assert.equal(judged[0]?.address?.unchanged, true);
  assert.equal(judged[0]?.target['url'], ADDRESS);
  assert.equal(opened.mock.callCount(), 1);
  assert.equal(card.step, 'sheet');
  assert.equal(card.proposedBy, undefined);
});
