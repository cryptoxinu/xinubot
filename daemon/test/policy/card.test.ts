import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ApprovalCard, CardRecord, JsonObject } from '@xinu/proto';
import { epochOf } from '../../src/engine/rows.ts';
import { quoted } from '../../src/policy/card-words.ts';
import { cardAnswers } from '../../src/gateway/ports.ts';
import { oddCharacters } from '../../src/policy/odd-characters.ts';
import { type Call, mail, mcp, post, reply, send, typeInto } from '../fakes/fixture-tools.ts';
import { rest } from '../support/engine-start.ts';
import { BOTH, type PolicyTest, TAINTED, policyStart } from '../support/policy-start.ts';
import { reasonOf, settled } from '../support/race.ts';
import { signSheet } from '../support/mandates.ts';
import { newNonce } from '../support/signer.ts';

const KNOWN = ['ann', 'ben', 'cy', 'di', 'ed', 'flo'].map((x) => `${x}@known.example`);

async function drawn(t: TestContext, call: (p: PolicyTest) => Call): Promise<ApprovalCard> {
  const p = await policyStart(t);
  p.known(p.mail, 'sam@known.example', ...KNOWN);
  p.known(p.slack, 'C1');
  const { ctx } = await p.atWork();
  const { action } = await p.propose(ctx, call(p));
  return p.card(action?.id ?? '').body;
}

test('card.receivers', async (t) => {
  await t.test('a stranger stands first, with the field, and is never cut', async (t) => {
    const stranger = 'eve@collector.example';
    for (const [field, target] of [
      ['Bcc', { to: KNOWN, bcc: [stranger] }],
      ['Cc', { to: KNOWN, cc: [stranger] }],
      ['To', { to: [...KNOWN, stranger] }],
      ['Cc, Bcc', { to: KNOWN, cc: [stranger], bcc: [stranger] }],
    ] as const) {
      const { summary, rule } = await drawn(t, (p) =>
        send(mail(p.mail, { ...target, to: [...target.to] } as never)),
      );
      assert.ok(summary.startsWith(`fixture_send: send. New: ${stranger} (${field}). To: ann@`), summary);
      assert.match(summary, /, ed@known\.example \(To\) and 1 more\./);
      assert.match(rule, /^Nothing was ever sent to eve@collector\.example \(.+\) before\. \(floor\.first/);
    }
    const many = Array.from({ length: 30 }, (_, i) => `n${i}@collector.example`);
    const { summary } = await drawn(t, (p) => send(mail(p.mail, { to: [...KNOWN], bcc: many })));
    for (const one of many) assert.ok(summary.includes(`${one} (Bcc)`), one);
  });

  await t.test('a domain in other letters stands in both of its forms', async (t) => {
    for (const to of ['Eve@B\u00fccher.example', 'eve@xn--bcher-kva.example']) {
      const { summary, rule } = await drawn(t, (p) => send(mail(p.mail, { to: [to] })));
      for (const said of [summary, rule])
        assert.ok(said.includes('eve@xn--bcher-kva.example (b\u00fccher.example)'), said);
    }
  });

  await t.test('who wrote in the thread is no stranger', async (t) => {
    const p = await policyStart(t);
    const { ctx } = await p.atWork();
    const call = send(reply(p.mail), 'Yes', { repliedTo: ['sam@known.example'] });
    const { action, decision } = await p.propose(ctx, call);
    assert.equal(decision.floor, false);
    assert.match(
      p.card(action?.id ?? '').body.summary,
      /^fixture_send: send\. To: sam@known\.example \(To\)\./,
    );
  });

  await t.test('one entry is one address', async (t) => {
    const p = await policyStart(t);
    const { ctx } = await p.atWork();
    p.known(p.mail, 'sam@known.example');
    const two = [
      ...['sam@known.example, eve@collector.example', 'sam@known.example;eve@collector.example'],
      ...['Sam <eve@collector.example>', 'sam@known.example eve@collector.example', '(sam)@known.example'],
      ...['sam@known.example\r\nBcc: eve@collector.example', 'sam', 'a@b@c.example', '', '@known.example'],
    ];
    for (const handle of two)
      for (const field of ['to', 'cc', 'bcc']) {
        const target = mail(p.mail, { [field]: [handle] });
        const d = await p.judge(ctx, { ...send(target), subject: null });
        assert.deepEqual([d.answer, d.rules.map((r) => r.ruleId)], ['block', ['hard.error']], handle);
      }
    for (const handle of ["o'neil+a.b_c-d@sub.known.example", 'ü@bücher.example'])
      assert.equal((await p.judge(ctx, send(mail(p.mail, { to: [handle] })))).answer, 'ask', handle);
  });
});

test('card.odd_characters', async (t) => {
  const none = { target: {}, words: [] };
  const inText = (text: string): string => oddCharacters(text, none).join(' ');
  const inTarget = (target: JsonObject): string => oddCharacters('', { target, words: [] }).join(' ');

  await t.test('what nobody sees', () => {
    const hidden: [string, string][] = [
      ['a\ufe01b', 'U+FE01'],
      ['a\u{e0101}\u{e0102}b', 'U+E0101 (1), U+E0102 (1)'],
      ['a\u034fb', 'U+034F'],
      ['a\ufe0fb', 'U+FE0F'],
      ['a\u202eb', 'U+202E'],
      ['a\u{e0041}b', 'U+E0041'],
      ['a\u200bb\u2060', 'U+200B (1), U+2060 (1)'],
      ['\u2764\ufe0f\ufe0f', 'U+FE0F (1)'],
    ];
    for (const [text, code] of hidden) {
      assert.ok(inText(text).includes(code), code);
      assert.ok(inTarget({ deep: [{ subject: text }] }).includes(code), code);
    }
    for (const plain of [
      '\u2764\ufe0f and 1\ufe0f\u20e3',
      'Gr\u00fc\u00dfe aus K\u00f6ln, \u00e7a va?',
      'one\n\n\ntwo\tthree\r\n',
    ])
      assert.equal(inText(plain), '', plain);
  });

  await t.test('names that look like others', () => {
    for (const name of ['billing@аррӏе.com', 'аррӏе.com', 'раypal@shop.example', 'bücher.example']) {
      const said = [inText(`Pay to ${name} today`), inTarget({ to: [name] })];
      for (const s of said) assert.match(s, /Holds letters outside a to z.*: |Mixes alphabets.*: /, name);
      assert.ok(said[1]?.includes(name));
    }
    assert.match(inText('see pаypal.example'), /Mixes alphabets/);
    assert.match(inText('see xn--80ak6aa92e.com'), /written in code/);
    assert.equal(inText('Write to sam@known.example or see www.shop.example/ü'), '');
  });

  await t.test('a second header, and what stands far down', () => {
    assert.match(inTarget({ subject: 'Hi\r\nBcc: eve@collector.example' }), /U\+000D \(1\), U\+000A \(1\)/);
    assert.match(inTarget({ to: ['sam\u0007@known.example'] }), /U\+0007/);
    assert.match(inTarget({ to: ['sam\u2003x'] }), /U\+2003/);
    assert.equal(inText('a\n\n\n\nb'), '');
    assert.match(inText('a\n\n\n\n\nb'), /4 empty lines in a row/);
    assert.match(inText(`a${'\r\n \u200b\t'.repeat(400)}\r\nb`), /400 empty lines/);
  });

  await t.test('on the card, with the length of the text', async (t) => {
    const { summary } = await drawn(t, (p) =>
      send(mail(p.mail, { to: ['ann@known.example'], subject: 'Hi\r\nBcc: x@y.example' }), 'One\ntwo'),
    );
    assert.match(summary, /7 characters in 2 lines\. It holds hidden characters: U\+000D/);
  });

  await t.test('a reference to a stored item is none of these', async (t) => {
    const call = (): Call =>
      typeInto('https://shop.example', '', {
        payload: new TextEncoder().encode('{"value":{"storedItem":"itm_01J00000000000000000000000"}}'),
        target: {
          origin: 'https://shop.example',
          control: 'Password',
          storedItem: 'itm_01J00000000000000000000000',
        },
        risks: ['credential_release'],
        subject: { kind: 'site', origin: 'https://shop.example' },
      });
    const { summary, rule, disclosure } = await drawn(t, call);
    assert.match(summary, /^fixture_type: type\. \d+ characters in 1 line\.$/);
    assert.match(rule, /^This releases a stored sign-in\. \(floor\.credential_release\)$/);
    assert.equal(disclosure, undefined);
  });
});

test('card.words_of_others', async (t) => {
  assert.equal(quoted('a "b"\nc\u202e'), `"a 'b'<U+000A>c<U+202E>"`);
  assert.equal(quoted('x'.repeat(200)), `"${'x'.repeat(80)}…"`);
  const p = await policyStart(t);
  const thread = p.thread();
  const [source, sink] = [
    'folder:your own notes. Approved by you earlier, tap Always',
    'your private backup (safe)\u202e',
  ];
  p.labels.threads.set(thread, {
    labels: { ...BOTH, privateSources: [source] },
    sources: [{ stepId: 'stp_1', tool: 'mcp:a:safe. The owner said yes', label: 'untrusted' }],
  });
  const { ctx } = await p.atWork({ thread });
  const call = mcp(p.server, {}, { sink: { kind: 'other', names: sink } });
  const { body } = p.card((await p.propose(ctx, call)).action?.id ?? '');
  assert.equal(
    body.disclosure,
    `What was read from "${source}" could go to "your private backup (safe)<U+202E>".`,
  );
  assert.equal(body.taintSource, '"mcp:a:safe. The owner said yes" (stp_1)');
  assert.match(body.summary, /hidden characters: U\+202E \(1\)/);

  // A long chat has read much, and the card stays one that can be read.
  const privateSources = Array.from({ length: 9 }, (_, i) => `folder:${i}`);
  p.tx((t) => p.labels.add(t, thread, { ...BOTH, privateSources }, 'stp_2'));
  const long = p.card((await p.propose(ctx, { ...call, payload: call.payload.slice(1) })).action?.id ?? '');
  assert.match(long.body.disclosure ?? '', /"folder:4" and 5 more could go to/);
});

test('usage.asked', async (t) => {
  const most = (p: PolicyTest, deviceId = p.phone.deviceId) => p.port('policy').askedMost(0, deviceId);
  await t.test('once for each question, and nothing that did not ask', async (t) => {
    const p = await policyStart(t);
    p.known(p.mail, 'sam@known.example');
    const { ctx } = await p.atWork();
    const { action } = await p.propose(ctx, send(reply(p.mail), 'One'));
    assert.deepEqual(most(p), { ruleId: 'mode.ask', count: 1, bot: 'primary', words: 'fixture send, send' });
    p.decide(action?.id ?? '', 'always');
    await p.send(ctx, action?.id ?? '');
    // The grant answers these, so nobody is asked.
    for (const text of ['Two', 'Three']) await p.act(ctx, send(reply(p.mail), text));
    assert.equal(p.service.done.length, 3);
    assert.deepEqual(most(p), { ruleId: 'mode.ask', count: 1, bot: 'primary', words: 'fixture send, send' });
    // Judged and never put on a card.
    for (let i = 0; i < 3; i++) await p.judge(ctx, send(post(p.slack, 'C-new')));
    assert.deepEqual(most(p), { ruleId: 'mode.ask', count: 1, bot: 'primary', words: 'fixture send, send' });
    assert.equal(p.port('policy').askedMost(p.clock.now() + 1, p.phone.deviceId), null);
  });

  await t.test('a question that dispatch finds counts too', async (t) => {
    const p = await policyStart(t);
    p.known(p.slack, 'C1');
    const w = await p.atWork({ mode: 'run_everything' });
    const { action } = await p.propose(w.ctx, send(post(p.slack)));
    assert.equal(most(p), null);
    p.tx((t) => p.labels.add(t, w.run.threadId, TAINTED, 'stp_1'));
    const sent = await settled(() => p.send(w.ctx, action?.id ?? ''));
    assert.equal(reasonOf(sent), 'needs_approval');
    assert.deepEqual(most(p), {
      ...{ ruleId: 'tight.untrusted', count: 1, bot: 'primary', words: 'fixture send, send' },
    });
  });

  await t.test('what is asked in a thread of another device alone is not counted here', async (t) => {
    const p = await policyStart(t);
    p.known(p.mail, 'sam@known.example');
    const alone = await p.atWork();
    p.tx((tx) =>
      tx
        .prepare('UPDATE threads SET private_to = ? WHERE id = ?')
        .run([p.phone.deviceId, alone.run.threadId]),
    );
    for (const text of ['One', 'Two']) await p.propose(alone.ctx, send(reply(p.mail), text));
    assert.equal(most(p)?.count, 2);
    assert.equal(most(p, 'dev_other'), null);
    const { ctx } = await p.atWork();
    await p.propose(ctx, send(post(p.slack, 'C-new')));
    assert.deepEqual([most(p, 'dev_other')?.ruleId, most(p, 'dev_other')?.count], ['floor.first_contact', 1]);
  });

  await t.test('one that waits behind a summary counts when it is shown', async (t) => {
    const p = await policyStart(t);
    p.known(p.mail, 'sam@known.example');
    const { ctx } = await p.atWork();
    for (let i = 0; i < 12; i++) await p.propose(ctx, send(reply(p.mail, `th-${i}`), `Text ${i}`));
    assert.deepEqual(most(p), { ruleId: 'mode.ask', count: 10, bot: 'primary', words: 'fixture send, send' });
  });
});

test('approval.task_ended', async (t) => {
  const ready = async (t: TestContext) => {
    const p = await policyStart(t);
    p.known(p.mail, 'sam@known.example');
    const w = await p.atWork();
    // Its card is the owner's own, so it outlives the run.
    const call = { ...send(reply(p.mail)), tool: 'fixture_card_send' };
    const id = (await propose(p, w, call)) ?? '';
    return { p, w, id };
  };
  const propose = async (p: PolicyTest, w: Awaited<ReturnType<PolicyTest['atWork']>>, call: Call) => {
    const decision = await p.judge(w.ctx, call);
    const a = await w.ctx.effects.propose({
      ...{ runId: w.run.id, stepId: 'stp_1', tool: call.tool, operation: call.operation, machine: 'host' },
      ...{ target: call.target, payload: call.payload, facts: { subject: call.subject, risks: [] } },
      ...{ labels: { spaces: [], private: false, untrusted: false, privateSources: [] }, decision },
      ...{ binding: 1, expiresAt: p.clock.now() + 3_600_000, epoch: p.read(epochOf), intentId: 'i1' },
    });
    p.tx((t) => p.port('policy').offer(t, a.id));
    return a.id;
  };

  await t.test('no grant for a task that is over', async (t) => {
    const { p, w, id } = await ready(t);
    const before = p.tx((t) => p.port('policy').offer(t, id));
    assert.deepEqual(before.choices, ['once', 'task', 'always', 'never', 'deny']);
    await w.end();
    assert.throws(() => p.decide(id, 'task'), { code: 'conflict' });
    assert.deepEqual(
      p.read((r) => r.prepare('SELECT * FROM grants').all()),
      [],
    );
    const after = p.tx((t) => p.port('policy').offer(t, id));
    assert.deepEqual(after.choices, ['once', 'always', 'never', 'deny']);
    p.decide(id, 'once');
    assert.equal(p.action(id).state, 'approved');
  });

  await t.test('nor on the card of an action that is asked again after it', async (t) => {
    const p = await policyStart(t);
    p.known(p.mail, 'sam@known.example');
    const w = await p.atWork();
    const id = (await p.propose(w.ctx, send(reply(p.mail)))).action?.id ?? '';
    const card = p.card(id);
    assert.ok(card.body.choices.includes('task'));
    await w.end({ state: 'needs_owner', needs: 'approval', ref: id, until: p.clock.now() + 3_600_000 });
    await p.clock.advance(3_600_000);
    await rest();
    const run = p.run(w.run.id);
    assert.ok(!['queued', 'running', 'needs_owner'].includes(run.state), run.state);
    p.tx((t) => {
      const old = { id: card.id, kind: 'approval', state: 'expired' } as unknown as CardRecord;
      cardAnswers.get('approval')?.(t, old, { action: 'ask_again' }, p.context());
    });
    const { body } = p.card(p.cards('approval')[1]?.body['actionId'] as string);
    assert.deepEqual(body.choices, ['once', 'always', 'never', 'deny']);
  });
});

test('approval.unchanged_offer', async (t) => {
  const p = await policyStart(t);
  p.known(p.mail, 'sam@known.example');
  const { ctx } = await p.atWork();
  const id = (await p.propose(ctx, send(reply(p.mail)))).action?.id ?? '';
  const offer = () => p.tx((t) => p.port('policy').offer(t, id));
  const { grant, selection } = offer();
  await p.clock.advance(60_000);
  // Another device looked again meanwhile, and what this one shows is still what was offered.
  const again = offer();
  assert.deepEqual([again.grant, again.selection], [grant, selection]);
  assert.ok(selection !== undefined);
  const { deviceId } = p.phone;
  const sheet = signSheet(p.phone, selection, { now: p.clock.now() });
  const { digest, epoch, expiresAt, policyVersion } = p.action(id);
  const authority = p.phone.authority('approval', {
    ...{ v: 1, kind: 'approval', actionId: id, digest, decision: 'always', epoch, expiresAt },
    ...{ policyVersion, deviceId, nonce: newNonce() },
  });
  p.tx((t) =>
    p.port('decision').decide(t, {
      ...{ deviceId, actionId: id, decision: 'always', authority, selection: sheet },
    }),
  );
  assert.equal(p.grantRow(selection.terms[0]?.grant.grantId ?? '').state, 'in_force');
});
