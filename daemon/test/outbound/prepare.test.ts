import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CanSend, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../src/errors.ts';
import { waysOf } from '../../src/outbound/senders.ts';
import type { StoredDrafts } from '../../src/voices/drafts.ts';
import { retarget } from '../../src/voices/retarget.ts';
import type { Draft } from '../../src/voices/types.ts';
import { rest } from '../support/engine-start.ts';
import {
  type OutboundTest,
  MIRA,
  OTHER,
  UNDO_MS,
  codeOf,
  errorOf,
  outboundStart,
} from '../support/outbound-start.ts';
import { DEVICE } from '../support/temp-store.ts';

const MINE = 'My own words, typed on the Mac.';
const actions = (x: OutboundTest): number => x.count('SELECT count(*) AS n FROM actions');

test('prepare.refused: what cannot go now is said, the card leads on, and the words of the owner are kept', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const cases: [CanSend, string][] = [
    ['host_locked', 'host_locked'],
    ['permission_missing', 'permission_missing'],
    ['copy_only', 'unsupported'],
    ['reply_window', 'unsupported'],
    ['too_large', 'too_large'],
  ];
  for (const [n, [can, code]] of cases.entries()) {
    x.channel.can = can;
    const text = `${MINE} ${n}`;
    const e = await errorOf(x.prepare(d, { text }));
    assert.deepEqual([e.code, e.details], [code, { canSend: can }]);
    const { body } = x.card(d);
    assert.deepEqual([body.text, body.canSend, body.state], [text, can, 'open']);
  }
  assert.equal(actions(x), 0);
  x.channel.can = 'ok';
  await x.tap(d, { action: 'edit', rev: x.now(d).rev, text: MINE });
  assert.equal(x.card(d).body.canSend, undefined, 'an edit takes it away');

  x.tx((tx) => tx.prepare("UPDATE accounts SET state = 'needs_sign_in'").run());
  assert.equal(await codeOf(x.prepare(d)), 'needs_sign_in');
  x.tx((tx) => tx.prepare("UPDATE accounts SET state = 'ok'").run());
  assert.equal(await codeOf(x.prepare(d, { text: '  \n ' })), 'invalid_argument');
  await x.send(d);
  assert.deepEqual(x.service.texts(), [MINE]);
});

test('prepare.refused: that it was switched off is said no more once the owner has switched it on', async (t) => {
  const x = await outboundStart(t);
  const isOff = async (d: Draft): Promise<void> => {
    x.channel.can = 'switched_off';
    assert.equal(await codeOf(x.prepare(d)), 'policy_blocked');
    x.channel.can = 'ok';
  };
  // It was over when they switched it on, so nobody has told it.
  const d = await x.text();
  await isOff(d);
  assert.equal(x.card(d).body.canSend, 'switched_off');
  x.tx((tx) => {
    tx.prepare('UPDATE drafts SET edited_at = 0 WHERE id = ?').run([d.id]);
    (x.port('drafts') as unknown as StoredDrafts).expire(tx);
  });
  const again = await x.tap(d, { action: 'reopen', rev: x.now(d).rev });
  assert.deepEqual([x.card(again).body.state, x.card(again).body.canSend], ['open', undefined]);

  // The answer that it is off comes after they have switched it on: the sender says so in the transaction itself.
  let isOn = false;
  const ways = waysOf('apple_messages') ?? assert.fail('nobody sends it');
  ways.mayLeave = () => {
    if (!isOn) throw new XinuError('policy_blocked', 'it is switched off');
  };
  const late = await x.text({ brief: 'another thing' });
  await isOff(late);
  assert.equal(x.card(late).body.canSend, 'switched_off', 'it is off');
  await x.tap(late, { action: 'edit', rev: x.now(late).rev, text: MINE });
  isOn = true;
  x.channel.can = 'switched_off';
  assert.equal(await codeOf(x.prepare(late)), 'conflict');
  assert.equal(x.card(late).body.canSend, undefined);
  x.channel.can = 'ok';
  await x.send(x.now(late));
  assert.deepEqual(x.service.texts(), [MINE]);
});

test('prepare.refused: switched off while the outside is asked, nobody is asked for a yes that would not count', async (t) => {
  const x = await outboundStart(t);
  let isOn = true;
  const ways = waysOf('apple_messages') ?? assert.fail('nobody sends it');
  ways.mayLeave = () => {
    if (!isOn) throw new XinuError('policy_blocked', 'it is switched off');
  };
  const d = await x.text();
  // The sender had said that it can go, and this is the last question of all.
  x.channel.during = (what) => {
    if (what === 'writers') isOn = false;
  };
  const e = await errorOf(x.prepare(d, { text: MINE }));
  x.channel.during = null;
  assert.deepEqual([isOn, e.code, e.details], [false, 'policy_blocked', { canSend: 'switched_off' }]);
  const { canSend, state, text } = x.card(d).body;
  assert.deepEqual([actions(x), canSend, state, text], [0, 'switched_off', 'open', MINE]);
  isOn = true;
  await x.send(x.now(d));
  assert.deepEqual(x.service.texts(), [MINE]);
});

test('prepare.secret: a text that no card may show whole is signed by nobody', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const key = ['sk', 'ant', 'api03', 'x'.repeat(80)].join('-');
  assert.equal(await codeOf(x.prepare(d, { text: `The key is ${key}` })), 'policy_blocked');
  assert.deepEqual([actions(x), x.card(d).body.text.includes(key)], [0, false]);
});

test('prepare.live_target: who is in the chat has changed, so the owner sees that before they sign', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  // The look at the thread finds it, or the last question before the answer.
  x.channel.during = (what) => {
    if (what === 'liveTarget') x.channel.members = 'others';
  };
  const e = await errorOf(x.prepare(d, { text: MINE }));
  const { body } = x.card(d);
  assert.equal(e.code, 'conflict');
  assert.equal((e.details as JsonObject)['why'], undefined);
  assert.deepEqual([body.text, body.rev, body.state], [MINE, 3, 'open']);
  assert.equal((body.target as unknown as JsonObject)['membersDigest'], 'others');
  assert.deepEqual((e.details as JsonObject)['target'], body.target, 'and the answer brings it along');
  x.channel.during = null;
  // It changes once more after the owner has signed: the send looks again, and nothing goes.
  const p = await x.prepare(d);
  x.sign(p);
  x.channel.members = 'yet others';
  await x.wait(UNDO_MS);
  assert.deepEqual([x.service.texts(), x.states(d, p.actionId)], [[], ['open', 'superseded', 'open']]);
  assert.match(x.card(d).body.notSent ?? '', /has changed since/);
});

test('prepare.signature: another signature block than the card shows is shown first', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  x.channel.block = 'Sam Doe\nAcorn Works, Example Street 2';
  assert.equal(await codeOf(x.prepare(d)), 'conflict');
  const signature = (): unknown => (x.card(d).body.lint as JsonObject)['signature'];
  assert.equal(signature(), x.channel.block);
  await x.send(d);
  assert.deepEqual(x.service.texts(), [`${x.shown(d)}\n\n${x.channel.block}`]);
  const off = await x.mail({ brief: 'and one more thing' });
  await x.tap(off, { action: 'signature', rev: 1, on: false });
  await x.send(off, { text: 'And one more thing.' });
  assert.equal(x.service.texts().at(-1), 'And one more thing.');
});

test('prepare.signature: switched off, the block is still there for when it is wanted again, also after something has moved', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  await x.tap(d, { action: 'signature', rev: 1, on: false });
  x.channel.from = 'office@acorn.example';
  assert.equal(await codeOf(x.prepare(d)), 'conflict', 'nothing has moved');
  await x.tap(d, { action: 'signature', rev: x.now(d).rev, on: true });
  const p = await x.prepare(d);
  assert.equal(p.text, `${x.shown(d)}\n\n${x.channel.block}`);
  x.sign(p);
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.texts(), [p.text]);
});

test('prepare.notes: the sheet has beside each warning what the card says of it', async (t) => {
  const x = await outboundStart(t);
  const office = 'office@holt.example';
  const thread = asked(x);
  x.channel.answers = [office];
  const how = { said: `Answer them at ${office}.` };
  const d = await x.mail({ thread, recipients: [{ handle: office }] }, how);
  const p = await x.prepare(d);
  const { flags, notes } = x.card(d).body;
  assert.ok(
    notes?.some((n) => n.flag === 'answers_elsewhere'),
    flags.join(),
  );
  assert.deepEqual([p.flags, p.notes], [flags, notes]);
});

test('prepare.exact_text: the answer has the very text that is signed and sent, without outer blanks and with the block', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const p = await x.prepare(d, { text: `  \n${MINE}\n\n ` });
  assert.equal(p.text, `${MINE}\n\n${x.channel.block}`);
  assert.equal(sha256Hex(p.text), p.content.payloadSha256);
  x.sign(p);
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.texts(), [p.text]);
  const off = await x.mail({ brief: 'and one more thing' });
  await x.tap(off, { action: 'signature', rev: 1, on: false });
  const q = await x.prepare(off, { text: `${MINE}\n` });
  assert.deepEqual([q.text, sha256Hex(q.text)], [MINE, q.content.payloadSha256]);
});

test('prepare.approved: a second Send cannot take back an approval, but Undo still can', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const p = await x.prepare(d);
  x.sign(p);
  const before = x.card(d).body;
  const asked = x.channel.asked.length;
  const e = await errorOf(x.prepare(d, { rev: d.rev }));
  assert.equal(e.code, 'conflict');
  assert.equal((e.details as JsonObject)['why'], 'already_approved');
  assert.equal(x.channel.asked.length, asked);
  assert.equal(actions(x), 1);
  assert.deepEqual(x.states(d, p.actionId), ['prepared', 'approved', 'open']);
  assert.deepEqual(x.card(d).body, before);

  await x.tap(d, { action: 'undo', actionId: p.actionId });
  assert.deepEqual(x.states(d, p.actionId), ['open', 'superseded', 'open']);
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.texts(), []);
});

test('prepare.approved: a device still showing an older draft also hears about the approval', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const p = await x.prepare(d, { text: MINE });
  x.sign(p);
  assert.ok(x.now(d).rev > d.rev);
  const e = await errorOf(x.prepare(d, { rev: d.rev, text: x.shown(d), device: OTHER }));
  assert.equal(e.code, 'conflict');
  assert.equal((e.details as JsonObject)['why'], 'already_approved');
  assert.equal((e.details as JsonObject)['text'], MINE);
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.texts(), [MINE]);
});

test('prepare.approved_during_prepare: another device approves while Send waits', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const p = await x.prepare(d);
  const { rev, actionId, state } = x.now(d);
  x.channel.during = (what) => {
    if (what !== 'writers') return;
    x.channel.during = null;
    x.sign(p);
  };
  const e = await errorOf(x.prepare(d, { rev, text: MINE, device: OTHER }));
  assert.equal(e.code, 'conflict');
  assert.equal((e.details as JsonObject)['why'], 'already_approved');
  assert.equal((e.details as JsonObject)['text'], x.shown(d));
  assert.equal(actions(x), 1);
  const body = x.card(d).body;
  assert.deepEqual([body.rev, body.actionId, body.state, body.text], [rev, actionId, state, x.shown(d)]);
  assert.deepEqual(x.states(d, p.actionId), ['prepared', 'approved', 'open']);
  assert.equal(body.undoUntil, x.clock.now() + UNDO_MS);

  await x.tap(d, { action: 'edit', rev, text: MINE }, OTHER);
  assert.deepEqual(x.states(d, p.actionId), ['open', 'superseded', 'open']);
  assert.equal(x.card(d).body.text, MINE);
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.texts(), []);
});

const between: Record<string, (x: OutboundTest, id: string) => unknown> = {
  edit: (x, id) => x.tap(id, { action: 'edit', rev: 1, text: 'From the phone.' }, OTHER),
  discard: (x, id) => x.tap(id, { action: 'discard', rev: 1 }, OTHER),
  prepare: (x, id) => x.prepare(x.port('drafts').get(id), { text: 'From the phone.', device: OTHER }),
  binding: (x) => x.tx((tx) => tx.prepare('UPDATE accounts SET binding = binding + 1').run()),
  // The same person once more, who can have given less this time.
  sign_in: (x) =>
    x.tx((tx) => {
      const state = JSON.stringify({ service: 'mail', since: 0, deadlines: [] });
      const n = "ifnull(json_extract(config, '$.connection.inForce'), 1) + 1";
      return tx
        .prepare(
          `UPDATE accounts SET config = json_set(config, '$.connection', json_set(?, '$.inForce', ${n}))`,
        )
        .run([state]);
    }),
};
for (const [what, act] of Object.entries(between))
  test(`edit_during_prepare: the phone does "${what}" while the Mac waits for the outside`, async (t) => {
    const x = await outboundStart(t);
    for (const place of ['canSend', 'liveTarget', 'signature', 'writers']) {
      const d = await x.mail({ brief: `the plan ${place}` });
      let isOn = true;
      x.channel.during = async (asked) => {
        if (asked !== place || !isOn) return;
        isOn = false;
        await act(x, d.id);
      };
      const before = actions(x);
      const e = await errorOf(x.prepare(d, { text: MINE }));
      x.channel.during = null;
      assert.equal(isOn, false, `nobody asked for ${place}`);
      const isOther = what === 'binding' || what === 'sign_in';
      assert.equal(e.code, isOther ? 'superseded' : 'conflict', place);
      assert.equal(actions(x) - before, what === 'prepare' ? 1 : 0, place);
      const { text, state } = x.card(d).body;
      const theirs = {
        ...{ edit: ['From the phone.', 'open'], prepare: ['From the phone.', 'prepared'] },
        ...{ discard: [x.shown(d), 'discarded'], binding: [x.shown(d), 'open'] },
        sign_in: [x.shown(d), 'open'],
      }[what];
      assert.deepEqual([text, state], theirs, place);
      assert.ok(!x.f.lines.join('').includes(MINE));
    }
  });

/** A mail of Mira that the owner answers. */
const asked = (x: OutboundTest): object =>
  x.channel.thread('mail', 'work', {
    ...{ conversation: 't-1', subject: 'The plan', people: [MIRA] },
    messages: [{ id: 'm-1', from: MIRA, at: x.clock.now(), text: 'When does the plan come?' }],
  });
test('prepare.same_account: whoever signs in while the thread is read gets nothing of what the owner sent before', async (t) => {
  const x = await outboundStart(t);
  const thread = asked(x);
  const changes: [what: string, change: () => unknown][] = [
    ['another sign-in', () => x.tx((tx) => tx.prepare('UPDATE accounts SET binding = binding + 1').run())],
    ['a restore', () => x.store.bumpEpoch('restore', 0)],
  ];
  for (const [what, change] of changes) {
    const d = await x.mail({ thread });
    let isOn = true;
    x.channel.during = (asked) => {
      if (asked !== 'excerpt' || !isOn) return;
      isOn = false;
      change();
    };
    assert.equal(await codeOf(x.prepare(d, { text: MINE })), 'superseded', what);
    x.channel.during = null;
    assert.equal(isOn, false, 'the thread was read');
    const { text, state } = x.card(d).body;
    assert.deepEqual([actions(x), text, state], [0, x.shown(d), 'open'], what);
  }
});

test('prepare.odd_characters: what a reader does not see for what it is stands on the card and in the answer', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  assert.equal(x.card(d).body.warnings, undefined);
  // A sign without a width, words in tags that only a program reads, and a link with a letter of another alphabet.
  const tags = [...'pay'].map((c) => String.fromCodePoint(0xe0000 + (c.codePointAt(0) ?? 0))).join('');
  const text = `The pl\u200ban${tags} is at https://\u0430corn.example/plan now.`;
  const p = await x.prepare(d, { text });
  const { warnings = [] } = x.card(d).body;
  assert.deepEqual(p.warnings, warnings);
  assert.match(warnings.join('\n'), /hidden characters: .*200B.*E0070[\s\S]*Mixes alphabets/i);
});

/** The same with its fields in another order, all the way down, as an app writes them. */
const turned = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(turned)
    : typeof v === 'object' && v !== null
      ? Object.fromEntries(
          Object.entries(v)
            .toReversed()
            .map(([k, w]) => [k, turned(w)]),
        )
      : v;
test('prepare.field_order: an answer goes out in whatever order an app writes its fields', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail({ thread: asked(x) });
  const target = turned(x.card(d).body.target) as JsonObject;
  assert.ok(target['replyTo'] !== undefined);
  assert.notEqual(JSON.stringify(target), JSON.stringify(x.card(d).body.target));
  // One reader more, who is taken off again: what may not change is compared field by field then.
  const more = { ...target, cc: ['kim@other.example'] };
  const e = await x.tap(d, { action: 'edit', rev: 1, text: MINE, target: more });
  assert.deepEqual((x.card(e).body.target as unknown as JsonObject)['cc'], more.cc);
  const f = await x.tap(e, { action: 'edit', rev: e.rev, text: MINE, target });
  await x.send(f, { target });
  assert.deepEqual(x.service.texts(), [`${MINE}\n\n${x.channel.block}`]);
});

test('prepare.files: a file can be left out or moved, and none goes twice', () => {
  const file = (name: string): JsonObject => ({ name, sha256: 'a'.repeat(64), size: 1 });
  const [a, b] = [file('a.txt'), file('b.txt')];
  const of = (...attachments: JsonObject[]): JsonObject => ({
    ...{ channel: 'mail', account: 'acc_01JZ0000000000000000000000', to: [MIRA], cc: [], bcc: [] },
    ...{ subject: 'The plan', attachments },
  });
  // The same bytes under two names are two files, and the same file is there as often as the draft has it.
  for (const [now, wanted] of [
    [of(a, b), of(b, a)],
    [of(a, b), of(b)],
    [of(a, a), of(a, a)],
    [of(a), of()],
  ] as const)
    assert.deepEqual(retarget(now, wanted, undefined), wanted);
  for (const [now, wanted] of [
    [of(a), of(a, a)],
    [of(a, b), of(a, a)],
    [of(a), of(b)],
  ] as const)
    assert.throws(() => retarget(now, wanted, undefined), /added by asking/);
  // A room keeps its place, and loses a file as well.
  const room = (conversation: string, ...attachments: JsonObject[]): JsonObject => ({
    ...{
      channel: 'slack',
      account: 'acc_01JZ0000000000000000000000',
      conversation,
      audienceDigest: 'aud',
      attachments,
    },
  });
  assert.deepEqual(retarget(room('C1', a, b), room('C1', b), undefined), room('C1', b));
  assert.throws(() => retarget(room('C1', a), room('C2', a), undefined), /ask for a new draft/);
});

test('prepare.files: how large a file is the store says, and no call of a model', async (t) => {
  const x = await outboundStart(t);
  const labels = { spaces: ['work'], private: true, untrusted: false, privateSources: [] };
  const { sha256, size } = await x.port('blobs').put(
    // eslint-disable-next-line @typescript-eslint/require-await -- one piece, and nothing to wait for
    (async function* () {
      yield Buffer.from('ten a month');
    })(),
    { mediaType: 'text/plain', origin: 'owner', maxBytes: 100, labels },
  );
  const thread = x.chat();
  const body = { blob: sha256, name: 'plan.txt' };
  x.tx((tx) => void tx.putCard({ kind: 'file', body, threadId: thread, createdBy: 'bot', labels }));
  for (const said of [{}, { size: 1 }, { size: 90_000_000 }]) {
    const d = await x.mail({ attachments: [{ name: 'plan.txt', sha256, ...said }] }, { thread });
    const { attachments } = x.card(d).body.target as unknown as { attachments: unknown };
    assert.deepEqual(attachments, [{ name: 'plan.txt', sha256, size }], JSON.stringify(said));
    await x.tap(d, { action: 'discard', rev: x.now(d).rev });
  }
  // One that this chat has never shown is refused by its place: a name can be a stranger's word, and this is logged.
  const strange = { name: 'the diagnosis.pdf', sha256: 'b'.repeat(64) };
  const attachments = [{ name: 'plan.txt', sha256 }, strange];
  await assert.rejects(x.mail({ attachments }, { thread }), /no such file as attachments\[1\]/);
  const logged = x.f.lines.join('');
  assert.deepEqual([logged.includes('attachments[1]'), logged.includes('diagnosis')], [true, false]);
});

test('prepare.address_form: capitals and other letters are put right as they are saved, and "Send" asks nothing more', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const { target } = x.now(d) as unknown as { target: JsonObject };
  const plain = 'mira@xn--bcher-kva.example';
  const shown = (): unknown => [x.card(d).body.target].map((y) => (y as unknown as JsonObject)['to'])[0];
  await x.tap(d, {
    ...{ action: 'edit', rev: x.now(d).rev, text: x.shown(d) },
    target: { ...target, to: ['Mira@B\u00fccher.example'] },
  });
  assert.deepEqual(shown(), [plain]);
  // And typed right before "Send", in both ways at once: it is one person.
  const p = await x.prepare(x.now(d), {
    target: { ...target, to: ['Mira@B\u00fccher.example', 'MIRA@xn--bcher-kva.example'] },
  });
  assert.deepEqual([shown(), p.content.target['to']], [[plain], [plain]]);
  x.sign(p);
  await x.wait(UNDO_MS);
  assert.equal(x.states(d)[0], 'sent');
});

test('edit_during_prepare: a deleted draft keeps nothing of what was typed meanwhile', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  x.channel.during = async (what) => {
    if (what !== 'liveTarget') return;
    x.channel.during = null;
    x.tx((tx) => x.port('drafts').purge(tx, d.id, 'tmb_1'));
    await rest(1);
  };
  assert.equal(await codeOf(x.prepare(d, { text: MINE })), 'conflict');
  assert.equal(actions(x), 0);
  const kept = x.store.readTx((r) =>
    r.prepare("SELECT 1 FROM client_ops WHERE response LIKE '%own words%'").all(),
  );
  assert.deepEqual(kept, []);
});

test('prepare.slow: a service that does not answer ends the wait, and the words are kept', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  x.channel.during = (what) => (what === 'canSend' ? new Promise(() => undefined) : undefined);
  const said: (string | null)[] = [];
  void codeOf(x.prepare(d, { text: MINE })).then((code) => said.push(code));
  await rest();
  await x.wait(10_000);
  await rest();
  assert.deepEqual(said, ['timeout'], 'the owner is not left waiting');
  assert.deepEqual([x.card(d).body.text, actions(x)], [MINE, 0]);
});

test('prepare.private: a draft of a chat that is private to another device is none', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text({}, { thread: x.chat({ privateTo: DEVICE }) });
  assert.equal(await codeOf(x.prepare(d, { device: OTHER })), 'not_found');
  assert.equal(actions(x), 0);
});
