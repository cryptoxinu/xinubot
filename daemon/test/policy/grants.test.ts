import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ApprovalDecision, BotRecord, GrantBody, JsonObject } from '@xinu/proto';
import { actionContent } from '../../src/engine/freeze.ts';
import type { Host } from '../../src/host.ts';
import { registerGrantLimit, registerHelperGated } from '../../src/policy/registries.ts';
import { FakeHelper } from '../fakes/fake-helper-verifier.ts';
import { type Call, open, reply, mail as mailTo, send, subjectOfSend } from '../fakes/fixture-tools.ts';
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

  await t.test('what a card offers', async (t) => {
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
      assert.equal(body.selection === undefined, choices === one, what);
    }
  });

  await t.test('no grant is made beside a mandate', async (t) => {
    const { p } = await start(t);
    const { tool, operation, subject } = send(reply(p.mail));
    const item = { kind: 'grant', tool, operation, subject, bot: 'primary', space: 'work' };
    await assert.rejects(p.route('POST /policy/pending', { body: { items: [item] } }), {
      code: 'unsupported',
    });
    await assert.rejects(p.route('POST /policy/confirm', { body: { grants: [] } }), {
      code: 'needs_approval',
    });
    // What a former version left open can be signed no more.
    p.tx((t) =>
      t
        .prepare(
          `INSERT INTO proposals (id, kind, target, diff, origin, source, tainted, wanted_count, state, created_at)
           VALUES (?, 'rule', 'grant:grt_1', 'd', 'owner', '{"of":"grant"}', 0, 0, 'open', 0)`,
        )
        .run([p.newId('prp')]),
    );
    await p.crash();
    const row = p.read((r) => r.prepare("SELECT state FROM proposals WHERE target = 'grant:grt_1'").get());
    assert.equal(row?.['state'], 'lapsed');
  });
});

test('grants.bot_removed', async (t) => {
  const { p, helper } = await start(t);
  const ours = grantFor(p, send(reply(p.mail, 'th-1')));
  const theirs = grantFor(p, send(reply(p.mail, 'th-1')), { bot: 'writer' });
  const stage = (...items: JsonObject[]) => p.route('POST /policy/pending', { body: { items } });
  const item = (kind: string, key: string, value: string | string[]): JsonObject => ({ kind, key, value });
  await stage(item('thing_setting', 'writer/work/fixture_send.send', 'allow'));
  await stage(item('bot_permission', 'writer.tools.allow', ['fixture_send']));
  await stage(item('thing_setting', 'writer-two/work/fixture_send.send', 'allow'));
  p.tx((t) => p.port('grants').endBot(t, 'writer'));
  await rest();
  const waits = p.read((r) => r.prepare("SELECT count(*) AS n FROM proposals WHERE state = 'open'").get());
  const { state, reason } = p.grantRow(theirs);
  assert.deepEqual([state, reason], ['revoked', 'mandate_stopped']);
  assert.deepEqual([p.grantRow(ours).state, waits?.['n'], helper.knows(theirs)], ['in_force', 1, true]);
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
  assert.equal(words, 'A permission for work of a talk that is only on another device.');
  // Neither how often it was used nor until when it counts: both tell of that talk (R-127).
  assert.deepEqual(rest, { id: own, state: 'in_force', counts: true });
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
