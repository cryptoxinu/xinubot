import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ApprovalDecision, BotRecord, GrantBody, GrantRenewal, JsonObject, Subject } from '@xinu/proto';
import { validatePolicyConfirmRequest } from '@xinu/proto/validators';
import { actionContent } from '../../src/engine/freeze.ts';
import { jobs } from '../../src/engine/registry.ts';
import type { Host } from '../../src/host.ts';
import { registerGrantLimit, registerHelperGated } from '../../src/policy/registries.ts';
import { FakeHelper } from '../fakes/fake-helper-verifier.ts';
import { type Call, open, reply, mail as mailTo, send, subjectOfSend } from '../fakes/fixture-tools.ts';
import { waitingGrant } from '../support/policy-changes.ts';
import { FakeDevices } from '../support/devices.ts';
import { rest } from '../support/engine-start.ts';
import { type PolicyTest, policyStart } from '../support/policy-start.ts';
import { reasonOf, settled } from '../support/race.ts';

const DAY = 24 * 60 * 60_000;
const SAM = 'sam@known.example';
const LEE = 'lee@known.example';

async function start(t: TestContext, wire: (h: Host) => void = () => undefined, bots?: () => BotRecord[]) {
  const devices = new FakeDevices();
  const helper = new FakeHelper({ epoch: 1 });
  const p = devices.of(
    await policyStart(t, {
      ...(bots === undefined ? {} : { bots }),
      wire(h) {
        devices.wire(h);
        h.provide('hostTrust', helper.take);
        wire(h);
      },
    }),
  );
  helper.confirm(p.phone);
  p.thread(); // in which the engine's own cards stand
  p.known(p.mail, SAM, LEE);
  p.known(p.slack, 'C1');
  return { p, devices, helper };
}
const grantFor = (p: PolicyTest, call: Call, more: Partial<GrantBody> = {}): string => {
  const { tool, operation, subject } = call;
  assert.ok(subject !== null);
  return p.grant({ tool, operation, subject, ...more });
};
const renew = async (): Promise<void> => {
  await jobs.get('policy.renewal')?.fn();
  await rest();
};

test('grants.thread', async (t) => {
  await t.test('a reply names the account, the thread and exactly these people', async (t) => {
    const { p } = await start(t);
    const w = await p.atWork();
    const people = [SAM, LEE, 'kim@known.example'];
    p.known(p.mail, ...people, 'new@known.example');
    const { action } = await p.propose(w.ctx, send(reply(p.mail, 'th-1', people)));
    const id = action?.id ?? '';
    const { grant } = p.card(id).body;
    assert.deepEqual(grant?.subject, {
      ...{ kind: 'conversation', account: p.mail, conversation: 'th-1', recipients: [...people].sort() },
    });
    p.decide(id, 'always');
    await p.send(w.ctx, id);

    const text = 'Another text';
    const answer = async (call: Call): Promise<string> => (await p.judge(w.ctx, call)).answer;
    assert.equal(await answer(send(reply(p.mail, 'th-1', [...people].reverse()), text)), 'allow');
    for (const [why, call] of Object.entries({
      'a fourth person': send(reply(p.mail, 'th-1', [...people, 'new@known.example']), text),
      'one person less': send(reply(p.mail, 'th-1', people.slice(1)), text),
      'another thread with the same people': send(reply(p.mail, 'th-2', people), text),
      'a new thread with one of them': send(mailTo(p.mail, { to: [SAM] }), text),
      'one of them alone in thread B': send(reply(p.mail, 'th-b', [SAM]), text),
    }))
      assert.equal(await answer(call), 'ask', why);
  });

  await t.test('what a card offers, and what only Settings does', async (t) => {
    const { p } = await start(t);
    const w = await p.atWork();
    p.known(p.texts, '+15550100');
    const text = { channel: 'text' as const, account: p.texts, chat: 'c', membersDigest: 'm' };
    const all: ApprovalDecision[] = ['once', 'task', 'always', 'never', 'deny'];
    const one: ApprovalDecision[] = ['once', 'never', 'deny'];
    const calls: [string, Call, ApprovalDecision[]][] = [
      ['a mail contact', send(mailTo(p.mail)), one],
      ['a site', open('https://known.example/a', { effect: 'external_effect', given: 'unchanged' }), one],
      ['a texts contact', send({ ...text, participants: ['+15550100'], attachments: [] }), all],
      ['a mail thread', send(reply(p.mail)), all],
    ];
    for (const [what, call, choices] of calls) {
      const { action } = await p.propose(w.ctx, call);
      const { body } = p.card(action?.id ?? '');
      assert.deepEqual([...body.choices].sort(), [...choices].sort(), what);
      assert.equal(body.grant === undefined, choices === one, what);
    }

    // Settings: one subject at a time, and in force only by a signature on exactly that.
    const contact: Subject = { kind: 'contact', account: p.mail, handle: SAM };
    const site: Subject = { kind: 'site', origin: 'https://known.example' };
    const wanted = [
      { kind: 'grant', tool: 'fixture_send', operation: 'send', subject: contact },
      { kind: 'grant', tool: 'fixture_open', operation: 'open', subject: site },
    ].map((g) => ({ ...g, bot: 'primary', space: 'work' }));
    await assert.rejects(p.route('POST /policy/pending', { body: { items: wanted } }), {
      code: 'invalid_argument',
    });
    for (const item of wanted) {
      const pending = await p.route<{ diff: string }>('POST /policy/pending', { body: { items: [item] } });
      if (item.subject.kind === 'contact') assert.match(pending.diff, /every conversation with this person/);
      const body = waitingGrant(p);
      const signed = (o: Partial<GrantBody> = {}) =>
        p.phone.authority('grant', {
          ...{ ...body, deviceId: p.phone.deviceId, issuedAt: p.clock.now() },
          ...{ nonce: `nonce-in-settings-${body.grantId}`, ...o },
        });
      const confirm = (o?: Partial<GrantBody>) =>
        p.route('POST /policy/confirm', { body: { grants: [signed(o)] } });
      const other: Subject = { ...contact, handle: LEE };
      for (const wider of [
        { subject: other },
        { notAfter: body.notAfter + 1 },
        { coversTainted: true },
        { coversDisclosure: true },
        { space: 'home' },
        { issuedAt: p.clock.now() - 61_000 },
      ])
        await assert.rejects(confirm(wider), { code: 'approval_mismatch' });
      assert.equal(p.grantRow(body.grantId).state, 'undefined');
      await confirm();
      assert.equal(p.grantRow(body.grantId).state, 'in_force');
      await assert.rejects(confirm(), { code: 'not_found' });

      // Signed anew for the same thing, it takes the place of the one before.
      await p.route('POST /policy/pending', { body: { items: [{ ...item, coversTainted: true }] } });
      const wider = { ...waitingGrant(p), deviceId: p.phone.deviceId, issuedAt: p.clock.now() };
      const nonce = `nonce-of-the-change-${wider.grantId}`;
      const changed = p.phone.authority('grant', { ...wider, nonce, coversTainted: true });
      await p.route('POST /policy/confirm', { body: { grants: [changed] } });
      assert.deepEqual(
        [body.grantId, wider.grantId].map((id) => [p.grantRow(id).state, p.grantRow(id).reason]),
        [
          ['revoked', 'replaced'],
          ['in_force', null],
        ],
      );
    }
    const inAnyThread = await p.judge(w.ctx, send(reply(p.mail, 'th-9'), 'Yes'));
    assert.equal(inAnyThread.answer, 'allow');
    assert.equal((await p.judge(w.ctx, send(reply(p.mail, 'th-9', [LEE]), 'Yes'))).answer, 'ask');
  });
});

test('grants.renewal', async (t) => {
  /** The renewal card, and a signature on each of its bodies. */
  const card = (p: PolicyTest) => {
    const open = p.cards('grant_renewal').filter((c) => c.state === 'open');
    assert.ok(open.length <= 1, 'one card for all of them');
    return open[0] === undefined
      ? null
      : (open[0] as unknown as { id: string; body: { grants: GrantRenewal[]; dueAt: number } });
  };
  let n = 0;
  const sign = (p: PolicyTest, g: GrantRenewal, more: Partial<GrantBody> = {}) =>
    p.phone.authority('grant', {
      ...{ ...g.body, deviceId: p.phone.deviceId, issuedAt: p.clock.now() },
      ...{ nonce: `nonce-of-renewal-${++n}`, ...more },
    });

  await t.test('one card for all that end soon, and one confirmation', async (t) => {
    const { p, helper } = await start(t);
    const soon = p.clock.now() + 6 * DAY;
    const later = p.clock.now() + 60 * DAY;
    const a = grantFor(p, send(reply(p.mail, 'th-1')), { notAfter: soon, coversTainted: true });
    const b = grantFor(p, send(reply(p.mail, 'th-2')), { notAfter: soon + DAY });
    grantFor(p, send(reply(p.mail, 'th-3')), { notAfter: later });
    await renew();
    const shown = card(p);
    assert.deepEqual(
      shown?.body.grants.map((g) => [g.replaces, g.body.coversTainted]),
      [
        [a, true],
        [b, false],
      ],
    );
    assert.equal(shown?.body.dueAt, soon);
    await renew();
    assert.equal(card(p)?.id, shown?.id);
    assert.deepEqual(card(p)?.body, shown?.body, 'nothing changes while it waits');

    const [x, y] = shown?.body.grants ?? [];
    assert.ok(x !== undefined && y !== undefined);
    // One bad body, and none of the sheet counts.
    const bad = sign(p, y, { coversDisclosure: true });
    await assert.rejects(p.route('POST /policy/confirm', { body: { grants: [sign(p, x), bad] } }), {
      code: 'approval_mismatch',
    });
    assert.deepEqual([p.grantRow(a).state, p.grantRow(x.body.grantId).state], ['in_force', 'undefined']);

    await p.route('POST /policy/confirm', { body: { grants: [sign(p, x), sign(p, y)] } });
    await rest();
    for (const id of [a, b]) {
      assert.deepEqual([p.grantRow(id).state, p.grantRow(id).reason], ['revoked', 'renewed']);
      assert.ok(helper.knows(id), 'the helper has heard it');
    }
    for (const g of [x, y]) assert.equal(p.grantRow(g.body.grantId).state, 'in_force');
    assert.equal(card(p), null);
    const w = await p.atWork();
    assert.equal((await p.judge(w.ctx, send(reply(p.mail, 'th-1'), 'Yes'))).grantId, x.body.grantId);
  });

  await t.test('one that is not renewed ends, and its action asks', async (t) => {
    const { p } = await start(t);
    grantFor(p, send(reply(p.mail)), { notAfter: p.clock.now() + DAY });
    await renew();
    const { cardAnswers } = await import('../../src/gateway/ports.ts');
    const id = card(p)?.id ?? '';
    p.tx((t) => {
      const answer = cardAnswers.get('grant_renewal');
      const record = { id, kind: 'grant_renewal', state: 'open' };
      assert.throws(() => answer?.(t, record as never, { action: 'approve' }, p.context()), {
        code: 'invalid_argument',
      });
      assert.equal(answer?.(t, record as never, { action: 'dismiss' }, p.context()), 'final');
      t.updateCard(id, { state: 'resolved', resolvedBy: p.phone.deviceId });
    });
    await renew();
    assert.equal(card(p), null, 'what the owner put away does not come back');
    await p.clock.advance(DAY);
    const w = await p.atWork();
    assert.equal((await p.judge(w.ctx, send(reply(p.mail), 'Yes'))).answer, 'ask');
  });

  await t.test('a suspended one is offered under the account of now', async (t) => {
    const { p } = await start(t);
    const old = grantFor(p, send(reply(p.mail)), { notAfter: p.clock.now() + 60 * DAY });
    p.tx((t) => {
      t.prepare('UPDATE accounts SET binding = 2 WHERE id = ?').run([p.mail]);
      p.port('grants').suspendAccount(t, p.mail);
    });
    await rest();
    const [g] = card(p)?.body.grants ?? [];
    assert.ok(g !== undefined);
    assert.deepEqual([g.replaces, g.body.binding], [old, 2]);
    await assert.rejects(
      p.route('POST /policy/confirm', { body: { grants: [sign(p, g, { binding: 1 })] } }),
      { code: 'approval_mismatch' },
    );
    await p.route('POST /policy/confirm', { body: { grants: [sign(p, g)] } });
    const w = await p.atWork();
    // At a mailbox that was connected anew nobody is known by what the old one proved (R-163).
    assert.equal((await p.judge(w.ctx, send(reply(p.mail), 'Yes'))).answer, 'ask');
    p.known(p.mail, SAM);
    assert.equal((await p.judge(w.ctx, send(reply(p.mail), 'Yes'))).answer, 'allow');
  });
});

test('grants.renewal_sheet', async (t) => {
  const { p } = await start(t);
  const { tool, operation } = send(reply(p.mail));
  const soon = p.clock.now() + DAY;
  const ids = Array.from({ length: 101 }, (_, i) =>
    p.grant({
      ...{ tool, operation, notAfter: soon + i },
      subject: { kind: 'conversation', account: p.mail, conversation: `th-${i}`, recipients: [SAM] },
    }),
  );
  await renew();
  let n = 0;
  const replaced: string[] = [];
  for (const size of [50, 50, 1]) {
    const open = p.cards('grant_renewal').filter((c) => c.state === 'open');
    assert.equal(open.length, 1, 'one sheet at a time');
    const { grants } = open[0]?.body as unknown as { grants: GrantRenewal[] };
    assert.equal(grants.length, size);
    replaced.push(...grants.map((g) => g.replaces));
    const body = {
      clientOpId: 'op-of-a-sheet-1',
      grants: grants.map((g) =>
        p.phone.authority('grant', {
          ...{ ...g.body, deviceId: p.phone.deviceId, issuedAt: p.clock.now() },
          nonce: `nonce-of-a-sheet-${++n}`,
        }),
      ),
    };
    // The whole sheet fits into the request that answers it.
    assert.ok(validatePolicyConfirmRequest(body), JSON.stringify(validatePolicyConfirmRequest.faults));
    await p.route('POST /policy/confirm', { body });
    await rest();
  }
  assert.deepEqual(replaced, ids, 'those that end first come first, and each of them once');
  assert.equal(p.cards('grant_renewal').filter((c) => c.state === 'open').length, 0);
});

test('grants.bots', async (t) => {
  const bot = (slug: string, state: BotRecord['state'], spaces: string[]): BotRecord => ({
    ...{ slug, name: slug, state, primary: slug === 'primary', spaces },
  });
  const wanted = (p: PolicyTest, name: string, space = 'work', conversation = 'th-1'): JsonObject => ({
    ...{ kind: 'grant', tool: 'fixture_send', operation: 'send', bot: name, space },
    subject: { kind: 'conversation', account: p.mail, conversation, recipients: [SAM] },
  });
  const stage = (p: PolicyTest, item: JsonObject) =>
    p.route<{ pendingId: string }>('POST /policy/pending', { body: { items: [item] } });
  const signed = (p: PolicyTest, body: GrantBody) =>
    p.phone.authority('grant', {
      ...{ ...body, deviceId: p.phone.deviceId, issuedAt: p.clock.now(), nonce: `nonce-${body.grantId}` },
    });
  const waits = (p: PolicyTest): number =>
    Number(p.read((r) => r.prepare("SELECT count(*) AS n FROM proposals WHERE state = 'open'").get())?.['n']);

  await t.test('nobody but a bot that is listed gets one', async (t) => {
    const { p } = await start(t);
    await stage(p, wanted(p, 'primary'));
    await assert.rejects(stage(p, wanted(p, 'stranger')), { code: 'not_found' });
    p.tx((t) => t.prepare("UPDATE accounts SET space = 'elsewhere' WHERE id = ?").run([p.mail]));
    await assert.rejects(stage(p, wanted(p, 'primary', 'elsewhere')), { code: 'not_found' });
  });

  await t.test(
    'a grant is for a bot that is there, when it is asked for and when it is signed',
    async (t) => {
      let bots = [bot('primary', 'active', ['work']), bot('writer', 'active', ['work'])];
      const { p } = await start(t, undefined, () => bots);
      await stage(p, wanted(p, 'writer'));
      const minted = waitingGrant(p);
      const confirm = () => p.route('POST /policy/confirm', { body: { grants: [signed(p, minted)] } });
      for (const now of [
        [],
        [bot('writer', 'archived', ['work'])],
        [bot('writer', 'invalid', ['work'])],
        [bot('writer', 'active', ['personal'])],
      ]) {
        bots = now;
        await assert.rejects(confirm(), { code: 'not_found' });
        await assert.rejects(stage(p, wanted(p, 'writer')), { code: 'not_found' });
      }
      assert.equal(p.grantRow(minted.grantId).state, 'undefined');
      bots = [bot('writer', 'active', ['work'])];
      await confirm();
      assert.equal(p.grantRow(minted.grantId).state, 'in_force');
    },
  );

  await t.test('and when it is renewed', async (t) => {
    let bots = [bot('primary', 'active', ['work']), bot('writer', 'active', ['work'])];
    const { p } = await start(t, undefined, () => bots);
    const notAfter = p.clock.now() + DAY;
    const ours = grantFor(p, send(reply(p.mail, 'th-1')), { notAfter });
    const theirs = grantFor(p, send(reply(p.mail, 'th-2')), { notAfter, bot: 'writer' });
    await renew();
    const offered = (): GrantRenewal[] =>
      (
        p.cards('grant_renewal').find((c) => c.state === 'open')?.body as unknown as {
          grants: GrantRenewal[];
        }
      ).grants;
    const sheet = offered();
    assert.deepEqual(
      sheet.map((g) => g.replaces),
      [ours, theirs],
    );
    bots = bots.slice(0, 1);
    await assert.rejects(
      p.route('POST /policy/confirm', { body: { grants: sheet.map((g) => signed(p, g.body)) } }),
      { code: 'not_found' },
    );
    await renew();
    assert.deepEqual(
      offered().map((g) => g.replaces),
      [ours],
    );
  });

  await t.test('a bot that is removed takes along what waits for it', async (t) => {
    const bots = [bot('primary', 'active', ['work']), bot('writer', 'active', ['work'])];
    const { p, helper } = await start(t, undefined, () => bots);
    const ours = grantFor(p, send(reply(p.mail, 'th-1')));
    const theirs = grantFor(p, send(reply(p.mail, 'th-1')), { bot: 'writer' });
    const item = (kind: string, key: string, value: string | string[]): JsonObject => ({ kind, key, value });
    await stage(p, wanted(p, 'writer', 'work', 'th-2'));
    await stage(p, item('thing_setting', 'writer/work/fixture_send.send', 'allow'));
    await stage(p, item('bot_permission', 'writer.tools.allow', ['fixture_send']));
    await stage(p, wanted(p, 'primary', 'work', 'th-3'));
    await stage(p, item('thing_setting', 'writer-two/work/fixture_send.send', 'allow'));
    p.tx((t) => p.port('grants').endBot(t, 'writer'));
    await rest();
    assert.deepEqual([p.grantRow(theirs).state, p.grantRow(theirs).reason], ['revoked', 'bot_removed']);
    assert.deepEqual([p.grantRow(ours).state, waits(p), helper.knows(theirs)], ['in_force', 2, true]);
  });
});

test('grants.helper', async (t) => {
  const { p, helper } = await start(t, () => registerHelperGated('fixture_send', 'send', null));
  const op = {
    ...{ tool: 'fixture_send', operation: 'send', acceptsGrant: true },
    subject: (c: { target: JsonObject }) => subjectOfSend(c.target)[0] ?? null,
  };
  const text = new TextEncoder().encode('See you at noon');
  const call = send(reply(p.mail));
  /** What the daemon and the helper each say of an action that stands under this grant. */
  const both = async (id: string, change?: () => void): Promise<[string | null, string | null]> => {
    const w = await p.atWork();
    const { action } = await p.propose(w.ctx, call);
    const a = p.action(action?.id ?? '');
    p.tx((t) =>
      t
        .prepare(
          `UPDATE actions SET state = 'approved', authorised_by = ?, decision = json_set(decision, '$.answer', 'allow')
           WHERE id = ?`,
        )
        .run([`grant:${id}`, a.id]),
    );
    change?.();
    const authority = p.port('policy').authority(a.id);
    const theirs = await settled(() =>
      helper.verify({ content: actionContent(a), payload: text, authority }, op, p.clock.now()),
    );
    const ours = await settled(() => p.tx((t) => p.port('gate').verifyAndConsume(t, a.id)));
    p.tx((t) => t.prepare("UPDATE actions SET state = 'superseded' WHERE id = ?").run([a.id]));
    await w.end();
    return [reasonOf(ours), reasonOf(theirs)];
  };
  const now = p.clock.now();
  const long = { notAfter: now + 80 * DAY };
  assert.deepEqual(await both(grantFor(p, call, { ...long, issuedAt: now - 29 * DAY })), [null, null]);
  p.tx((t) => t.prepare("UPDATE grants SET state = 'revoked'").run([]));
  const cases: [string, Partial<GrantBody>][] = [
    ['31 days old', { ...long, issuedAt: now - 31 * DAY }],
    ['of an earlier epoch', { epoch: 0 }],
    ['of another sign-in', { binding: 2 }],
    ['for another thread', { subject: { kind: 'conversation', account: p.mail, conversation: 'th-7' } }],
  ];
  for (const [what, more] of cases) {
    const [ours, theirs] = await both(grantFor(p, call, more));
    assert.notEqual(ours, null, `${what}: the daemon`);
    assert.notEqual(theirs, null, `${what}: the helper`);
    p.tx((t) => t.prepare("UPDATE grants SET state = 'revoked'").run([]));
  }
  // The helper keeps its own list, and does not ask the daemon whether a grant still counts.
  const last = grantFor(p, call);
  p.tx((t) => p.port('grants').revoke(t, last, 'owner'));
  await rest();
  assert.ok((await both(last)).every((x) => x !== null));
});

test('grants.private: one for a task of a talk that is private to another device says only that it is there', async (t) => {
  const { p } = await start(t);
  const [mac, thread] = [p.device('mac'), p.thread()];
  p.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([p.phone.deviceId, thread]));
  const { run } = await p.atWork({ thread });
  const call = send(reply(p.mail, SAM));
  const own = grantFor(p, call, { scope: 'task', runId: run.id });
  const standing = grantFor(p, call);
  interface Shown {
    id: string;
    words?: string;
    body?: JsonObject;
    place?: string;
  }
  const shown = async (by = p.phone): Promise<Record<string, Shown>> => {
    const { grants } = await p.route<{ grants: Shown[] }>('GET /policy', {}, p.context(by));
    return Object.fromEntries(grants.map((g) => [g.id, g]));
  };
  const [here, there] = [await shown(), await shown(mac)];
  assert.ok(here[own]?.body && here[standing]?.body && there[standing]?.body);
  // The list on the phone says the owner's name for the account, never its id.
  const { label } = p.tx((tx) => tx.prepare('SELECT label FROM accounts WHERE id = ?').get([p.mail])) ?? {};
  assert.ok(typeof label === 'string' && here[standing].place === label && here[own].place === label);
  const { words = '', ...rest } = there[own] ?? { id: own };
  assert.match(words, /^A permission for one task/);
  assert.deepEqual(Object.keys(rest).sort(), ['counts', 'id', 'notAfter', 'state', 'uses']);
  await p.route('POST /grants/{id}/revoke', { params: { id: own }, body: {} }, p.context(mac));
  assert.equal(p.grantRow(own).state, 'revoked');
});

test('grants.revoke', async (t) => {
  await t.test('a key that ends takes its grants and approvals along, and no others', async (t) => {
    const { p, devices, helper } = await start(t);
    const old = devices.enrol(p.phone, 'Laptop');
    devices.signIn(old);
    const next = devices.enrol(p.phone, 'Laptop', { for: old });
    const w = await p.atWork();
    const by = (s: typeof old, thread: string, more: Partial<GrantBody> = {}): string => {
      const { tool, operation, subject } = send(reply(p.mail, thread));
      assert.ok(subject !== null);
      return p.grant({ tool, operation, subject, ...more }, s);
    };
    const standing = by(old, 'th-1');
    const task = by(old, 'th-2', { scope: 'task', runId: w.run.id });
    const { action } = await p.propose(w.ctx, send(reply(p.mail, 'th-4')));
    const id = action?.id ?? '';
    p.decide(id, 'once', { by: old });
    const phones = by(p.phone as typeof old, 'th-5');
    devices.signIn(next);
    const newer = by(next, 'th-3');
    await rest();
    const state = (g: string): unknown[] => [p.grantRow(g).state, p.grantRow(g).reason];
    assert.deepEqual(state(standing), ['suspended', 'signer_revoked']);
    assert.deepEqual(state(task), ['revoked', 'signer_revoked']);
    assert.deepEqual([state(newer)[0], state(phones)[0]], ['in_force', 'in_force']);
    assert.equal(p.action(id).state, 'superseded');
    assert.deepEqual([helper.knows(standing), helper.knows(task), helper.knows(newer)], [true, true, false]);
    const told = p.events('grant.changed').map((e) => [e['grantId'], e['state']]);
    assert.ok(told.some((x) => x[0] === standing && x[1] === 'suspended'));
    assert.equal(p.auditRows('revoke').length, 2);
  });

  await t.test('by the owner, with the key of the device alone', async (t) => {
    const { p, helper } = await start(t);
    const id = grantFor(p, send(reply(p.mail)));
    await p.route('POST /grants/{id}/revoke', { params: { id }, body: {} });
    await p.route('POST /grants/{id}/revoke', { params: { id }, body: {} });
    await rest();
    assert.deepEqual([p.grantRow(id).state, helper.knows(id)], ['revoked', true]);
    assert.equal(p.auditRows('revoke').length, 1);
    await assert.rejects(p.route('POST /grants/{id}/revoke', { params: { id: 'grt_x' }, body: {} }), {
      code: 'not_found',
    });
  });

  await t.test('a task grant ends with its run', async (t) => {
    const { p } = await start(t);
    const w = await p.atWork();
    const { action } = await p.propose(w.ctx, send(reply(p.mail)));
    p.decide(action?.id ?? '', 'task');
    await p.send(w.ctx, action?.id ?? '');
    assert.equal((await p.judge(w.ctx, send(reply(p.mail), 'Yes'))).answer, 'allow');
    const next = await p.atWork();
    assert.equal((await p.judge(next.ctx, send(reply(p.mail), 'Yes'))).answer, 'ask');
    await w.end();
    const row = p.read((r) => r.prepare("SELECT state, state_reason FROM grants WHERE scope = 'task'").get());
    assert.deepEqual([row?.['state'], row?.['state_reason']], ['revoked', 'run_ended']);
  });

  await t.test('a row that says more than was signed is no grant', async (t) => {
    const { p } = await start(t);
    const w = await p.atWork();
    const id = grantFor(p, send(reply(p.mail)), { maxUses: 1 });
    const answer = async (thread = 'th-1', labels = {}) =>
      (await p.judge(w.ctx, send(reply(p.mail, thread), 'Yes'), labels)).answer;
    assert.equal(await answer(), 'allow');
    const wider: [string, string | number][] = [
      ['max_uses', 100],
      ['covers_tainted', 1],
      ['not_after', p.clock.now() + 900 * DAY],
      ['bot', 'other'],
      ['key_id', 'key-0'],
      ['body', '{}'],
    ];
    const row = p.read((r) => r.prepare('SELECT * FROM grants WHERE id = ?').get([id])) ?? {};
    for (const [column, value] of wider) {
      p.tx((t) => t.prepare(`UPDATE grants SET ${column} = ? WHERE id = ?`).run([value, id]));
      assert.equal(await answer(), 'ask', column);
      p.tx((t) => t.prepare(`UPDATE grants SET ${column} = ? WHERE id = ?`).run([row[column] ?? null, id]));
    }
    p.tx((t) =>
      t
        .prepare("UPDATE grants SET subject = json_set(subject, '$.conversation', 'th-2') WHERE id = ?")
        .run([id]),
    );
    assert.deepEqual([await answer('th-1'), await answer('th-2')], ['ask', 'ask']);
  });

  await t.test('a registered limit leaves the ask, with one notice', async (t) => {
    let reached = false;
    const { p } = await start(t, () =>
      registerGrantLimit('fixture_send', 'send', () =>
        reached ? { limit: 'texts_per_day', retryAt: 0 } : null,
      ),
    );
    const w = await p.atWork();
    const id = grantFor(p, send(reply(p.mail)));
    const one = await p.propose(w.ctx, send(reply(p.mail), 'One'));
    assert.equal(one.decision.answer, 'allow');
    reached = true;
    const two = await p.propose(w.ctx, send(reply(p.mail), 'Two'));
    assert.equal(two.decision.answer, 'ask');
    assert.equal(
      reasonOf(await settled(() => p.send(w.ctx, one.action?.id ?? ''))),
      'needs_approval',
      'the limit counts at the dispatch too',
    );
    assert.equal(p.grantRow(id).uses, 0);
    const codes = p.cards('notice').map((c) => c.body['code']);
    assert.equal(codes.filter((c) => c === 'grant_limit').length, 1);
  });
});
