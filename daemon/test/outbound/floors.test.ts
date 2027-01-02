import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { ProposedAction } from '../../src/policy/types.ts';
import { floorsOfSend } from '../../src/outbound/floors.ts';
import { NORA, outboundStart } from '../support/outbound-start.ts';

const mail = (to: string[], more: object = {}): JsonObject => ({
  ...{ channel: 'mail', account: 'acc_1', to, cc: [], bcc: [], subject: 's', attachments: [] },
  ...more,
});
const text = (...participants: string[]): JsonObject => ({
  ...{ channel: 'text', account: 'acc_1', chat: 'c', participants, membersDigest: 'm', attachments: [] },
});
const reply = { replyTo: { threadId: 't', messageId: 'm' } };
const [a, b, c] = ['a@holt.example', 'b@holt.example', 'c@holt.example'] as const;

test('floors.registered: which messages ask in every mode, and which only a signature on that one answers', () => {
  const known = new Set<string>([a, b, c]);
  const rule = floorsOfSend((_, handle) => !known.has(handle));
  const asks = (target: JsonObject, more: { attended?: boolean; threadPeople?: string[] } = {}): string[] => {
    const { attended = true, ...facts } = more;
    const p = { target, run: { attended }, ...facts } as unknown as ProposedAction;
    return rule(p).map((x) => (x.list === 'term' ? x.condition : x.reason));
  };
  assert.deepEqual(asks(mail([a])), []);
  assert.deepEqual(asks(mail([a, b])), ['several_people']);
  assert.deepEqual(asks(mail([a], { cc: [b] })), ['several_people']);
  assert.deepEqual(asks(text(a)), []);
  assert.deepEqual(asks(text(a, b)), ['group']);
  // A reply to exactly the people of its thread goes as the mode and the grants say, however many they are.
  assert.deepEqual(asks(mail([a, b], reply), { threadPeople: [b, a.toUpperCase()] }), []);
  assert.deepEqual(asks(mail([a], reply), { threadPeople: [a, b] }), ['other_people']);
  assert.deepEqual(asks(mail([a, c], reply), { threadPeople: [a, b] }), ['other_people']);
  assert.deepEqual(asks(mail([a], reply)), ['other_people'], 'nobody could say who is in it');
  const others = rule({ target: mail([a], reply), run: { attended: true } } as unknown as ProposedAction);
  assert.deepEqual(others, [{ list: 'signature', reason: 'other_people' }], 'no term answers it');
  // With nobody there, an address that the owner never wrote to.
  assert.deepEqual(asks(mail(['new@holt.example'])), []);
  assert.deepEqual(asks(mail(['new@holt.example']), { attended: false }), ['first_contact']);
  assert.deepEqual(asks(mail([a]), { attended: false }), []);
});

test('floors.on_the_card: a text to two people asks as one to a group, by the engine that judges', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text({ recipients: [{ handle: NORA }, { handle: '+12125550102' }] });
  const p = await x.prepare(d);
  const rules = p.rules as { ruleId: string }[];
  assert.ok(
    rules.some((r) => r.ruleId === 'floor.group'),
    JSON.stringify(rules),
  );
  // Only a term that names the group, or this one yes: never a word for the task.
  assert.deepEqual(p.choices.filter((c) => c !== 'always').sort(), ['deny', 'once']);
});

test('floors.one_card: a mail to a whole list is one card that names everybody, and one yes sends it once', async (t) => {
  const x = await outboundStart(t);
  const all = Array.from({ length: 12 }, (_, i) => `person${String(i)}@holt.example`);
  const d = await x.mail({ recipients: all.map((handle) => ({ handle, kind: 'to' })) });
  assert.equal(x.count("SELECT count(*) AS n FROM cards WHERE kind = 'draft'"), 1);
  const { target } = x.card(d).body as unknown as { target: { to: string[] } };
  assert.deepEqual([...target.to].sort(), [...all].sort());
  await x.send(d);
  assert.deepEqual([x.states(d)[0], x.service.done.length], ['sent', 1]);
  assert.equal(x.count("SELECT count(*) AS n FROM cards WHERE kind IN ('draft', 'approval')"), 1);
});
