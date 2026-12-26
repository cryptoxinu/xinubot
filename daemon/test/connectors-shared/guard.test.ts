import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, SendTarget } from '@xinu/proto';
import {
  PER_DAY,
  PER_RECIPIENT_HOUR,
  grantLimit,
  sendFacts,
} from '../../src/connectors/shared/send-guard.ts';
import { policyStart } from '../support/policy-start.ts';

const ACCOUNT = 'acc_1';
const mail = (to: string[], more: JsonObject = {}): SendTarget =>
  ({
    channel: 'mail',
    account: ACCOUNT,
    to,
    cc: [],
    bcc: [],
    subject: 's',
    ...more,
  }) as unknown as SendTarget;
const nobody = (): null => null;

test('guard.facts: a new mail to one, and to several', () => {
  const one = sendFacts(mail(['Dana@Firm.example']), null, (h) => (h.startsWith('Dana') ? 'ent_1' : null));
  assert.deepEqual(one, {
    subject: { kind: 'contact', account: ACCOUNT, handle: 'Dana@firm.example' },
    recipients: [{ account: ACCOUNT, handle: 'Dana@firm.example' }],
    ...{ risks: [], repliedTo: [], destination: null, ownRecords: ['contact:ent_1'] },
  });
  const several = sendFacts(
    mail(['b@x.example'], { cc: ['a@x.example'], bcc: ['c@x.example'] }),
    null,
    nobody,
  );
  assert.equal(several.subject, null);
  assert.deepEqual(
    several.recipients?.map((r) => r.handle),
    ['b@x.example', 'a@x.example', 'c@x.example'],
  );
  // The same person twice is one.
  const twice = sendFacts(mail(['a@x.example'], { cc: ['a@X.example'] }), null, nobody);
  assert.equal(twice.subject?.kind, 'contact');
});

test('guard.facts: a reply names its thread, exactly who gets it, and whom the thread knows', () => {
  const thread = {
    conversation: 't-1',
    repliedTo: ['dana@firm.example'],
    people: ['dana@firm.example', 'kim@x.example'],
  };
  const reply = sendFacts(mail(['kim@x.example', 'dana@firm.example']), thread, nobody);
  assert.deepEqual(reply.subject, {
    ...{ kind: 'conversation', account: ACCOUNT, conversation: 't-1' },
    recipients: ['dana@firm.example', 'kim@x.example'],
  });
  assert.deepEqual([reply.threadPeople, reply.repliedTo], [thread.people, thread.repliedTo]);
  assert.equal(reply.destination, `${ACCOUNT}/t-1`);
  // An address that somebody added, such as that of a hostile Reply-To, is a recipient that the thread does not know.
  const added = sendFacts(mail(['dana@firm.example', 'dana@firm-mail.example']), thread, nobody);
  const handles = added.recipients?.map((r) => r.handle) ?? [];
  assert.ok(handles.includes('dana@firm-mail.example'));
  assert.ok(!added.threadPeople?.includes('dana@firm-mail.example'));
  assert.ok(!added.repliedTo?.includes('dana@firm-mail.example'));
  assert.notDeepEqual(added.subject, reply.subject);
  // Whoever forged an earlier mail of the thread has not been written to: only a proved sender is in the list.
  const forged = sendFacts(mail(['dana@firm.example']), { ...thread, repliedTo: [] }, nobody);
  assert.deepEqual(forged.repliedTo, []);
});

test('guard.facts: an entry that a mail program could read as two people is refused', () => {
  for (const bad of [
    'a@x.example, b@y.example',
    'Ann <a@x.example>',
    'a@x.example\nBcc: b@y.example',
    'a b@x.example',
  ])
    assert.throws(() => sendFacts(mail([bad]), null, nobody), { code: 'invalid_argument' }, bad);
});

test('guard.limits: what went out by a grant alone is counted over all channels', async (t) => {
  const p = await policyStart(t);
  const now = p.clock.now();
  const HOUR = 60 * 60_000;
  const went = (ago: number, target: SendTarget | JsonObject, by = 'grant:g1', state = 'confirmed'): void =>
    p.tx((x) => {
      x.prepare(
        `INSERT INTO actions (id, run_id, step_id, bot, space, tool, operation, binding, target, machine, payload_blob,
           digest, labels, facts, policy_version, decision, epoch, state, authorised_by, dispatched_at, expires_at,
           created_at)
         VALUES (?, 'run', 'stp', 'primary', 'work', 'draft_message', 'send', 1, ?, 'host', 'b', 'd', '{}', '{}', 1, '{}', 1,
           ?, ?, ?, 0, ?)`,
      ).run([p.newId('act'), JSON.stringify(target), state, by, now - ago, now - ago - 1]);
    });
  const ask = (to: string[]) =>
    p.read((r) => grantLimit(r, { target: mail(to) as unknown as JsonObject, recipients: [] }, now));
  const dana = ['dana@firm.example'];
  for (let n = 0; n < PER_RECIPIENT_HOUR - 1; n += 1) went(n * 60_000, mail(dana));
  // These do not count: one that the owner approved, one that never went out, and one of two hours ago.
  went(1, mail(dana), 'approval:a1');
  went(1, mail(dana), 'grant:g1', 'failed');
  went(2 * HOUR, mail(dana));
  assert.equal(ask(dana), null);
  // The fifth of this hour went out in another channel's words to the same person, among others.
  went(50 * 60_000, mail(['kim@x.example'], { cc: ['dana@FIRM.example'] }), 'grant:g2', 'unconfirmed');
  assert.deepEqual(ask(dana), { limit: 'sends_to_one_an_hour', retryAt: now + 10 * 60_000 });
  assert.equal(ask(['ann@x.example']), null);
  // Of one whose names a purge has taken nobody knows whether it was this person.
  for (let n = 0; n < PER_RECIPIENT_HOUR; n += 1) went(60_000, { purged: true });
  assert.equal(ask(['ann@x.example'])?.limit, 'sends_to_one_an_hour');
  for (let n = 0; n < PER_DAY; n += 1) went(3 * HOUR, mail([`p${n}@x.example`]));
  assert.equal(ask(['new@x.example'])?.limit, 'sends_a_day');
});
