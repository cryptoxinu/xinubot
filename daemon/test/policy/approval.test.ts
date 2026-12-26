import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ApprovalBody, GrantBody } from '@xinu/proto';
import type { Tx } from '../../src/store/index.ts';
import { type Call, mail, post, reply, send } from '../fakes/fixture-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { BOTH, type PolicyTest, policyStart } from '../support/policy-start.ts';
import { reasonOf, settled } from '../support/race.ts';
import { ruleIds } from '../support/policy-table.ts';
import { signSheet } from '../support/mandates.ts';
import { type Signer, newNonce, newSigner } from '../support/signer.ts';

const HOUR = 60 * 60_000;

interface Asked {
  p: PolicyTest;
  w: AtWork;
  id: string;
}
/** One mail that waits for the owner. */
async function asked(t: Parameters<typeof policyStart>[0], call?: (p: PolicyTest) => Call): Promise<Asked> {
  const p = await policyStart(t);
  p.known(p.mail, 'sam@known.example');
  p.known(p.slack, 'C1');
  const w = await p.atWork();
  const { action } = await p.propose(w.ctx, call?.(p) ?? send(reply(p.mail)));
  return { p, w, id: action?.id ?? '' };
}
const change = (p: PolicyTest, id: string, column: string, value: string): void =>
  p.tx((t) => void t.prepare(`UPDATE actions SET ${column} = ? WHERE id = ?`).run([value, id]));
const refused = async (x: Asked): Promise<string | null> =>
  reasonOf(await settled(() => x.p.send(x.w.ctx, x.id)));

test('approval.binding', async (t) => {
  const target = (more: object) => (x: Asked) => {
    const now = x.p.action(x.id).target;
    change(x.p, x.id, 'target', JSON.stringify({ ...now, ...more }));
  };
  const cases: Record<string, (x: Asked) => unknown> = {
    'one character of the text': async (x) => {
      const other = await x.p.propose(x.w.ctx, send(reply(x.p.mail), 'See you at Noon'));
      change(x.p, x.id, 'payload_blob', other.action?.payloadBlob ?? '');
    },
    'a recipient': target({ to: ['sam@known.example', 'eve@else.example'] }),
    'a hidden recipient': target({ bcc: ['eve@else.example'] }),
    'an attachment': target({ attachments: [{ name: 'a.pdf', sha256: 'f'.repeat(64), size: 1 }] }),
    'the thread': target({ replyTo: { threadId: 'th-2', messageId: 'm' } }),
    'the account of the target': (x) => target({ account: x.p.slack })(x),
    'the machine': (x) => change(x.p, x.id, 'machine', 'node_1'),
    'the operation': (x) => change(x.p, x.id, 'operation', 'forward'),
    'the bot': (x) => change(x.p, x.id, 'bot', 'other'),
    'the space': (x) => change(x.p, x.id, 'space', 'personal'),
  };
  for (const [name, fn] of Object.entries(cases))
    await t.test(name, async (t) => {
      const x = await asked(t);
      x.p.decide(x.id, 'once');
      await fn(x);
      const code = (await refused(x)) ?? '';
      assert.match(code, /^(approval_mismatch|unsupported)$/);
      assert.deepEqual(x.p.service.done, []);
      // The gate itself says so too, whatever was looked at before it.
      assert.throws(() => x.p.tx((t) => x.p.port('gate').verifyAndConsume(t, x.id)));
    });

  await t.test('the audience and the members', async (t) => {
    for (const [field, call] of [
      ['audienceDigest', (p: PolicyTest) => send(post(p.slack))],
      ['membersDigest', textTo],
    ] as const) {
      const x = await asked(t, call);
      x.p.decide(x.id, 'once');
      target({ [field]: 'another' })(x);
      assert.equal(await refused(x), 'approval_mismatch', field);
    }
  });

  await t.test('the account behind the id', async (t) => {
    const x = await asked(t);
    x.p.decide(x.id, 'once');
    x.p.tx((t) => t.prepare('UPDATE accounts SET binding = binding + 1 WHERE id = ?').run([x.p.mail]));
    assert.equal(await refused(x), 'superseded');
    assert.deepEqual([x.p.service.done, x.p.action(x.id).state], [[], 'superseded']);
  });

  await t.test('the bytes on the disk', async (t) => {
    const x = await asked(t);
    x.p.decide(x.id, 'once');
    const { payloadBlob } = x.p.action(x.id);
    const file = join(x.p.f.dir.blobs, payloadBlob);
    assert.equal(readFileSync(file, 'utf8'), 'See you at noon');
    writeFileSync(file, 'See you at Noon');
    assert.notEqual(await refused(x), null);
    assert.throws(() => x.p.tx((t) => x.p.port('gate').verifyAndConsume(t, x.id)), {
      code: 'approval_mismatch',
    });
    assert.deepEqual(x.p.service.done, []);
  });

  await t.test('at the decision', async (t) => {
    const x = await asked(t);
    const other = await x.p.propose(x.w.ctx, send(reply(x.p.mail, 'th-2')));
    const theirs = x.p.action(other.action?.id ?? '');
    const wrong: Partial<ApprovalBody>[] = [
      { digest: theirs.digest },
      { actionId: theirs.id },
      { epoch: 99 },
      { policyVersion: 99 },
      { expiresAt: x.p.action(x.id).expiresAt + 1 },
      { decision: 'always' },
      { decision: 'never' },
      { despite: ['act_x'] },
      { nonce: 'short' },
      { deviceId: 'dev_other' },
    ];
    for (const body of wrong)
      assert.throws(() => x.p.decide(x.id, 'once', { body }), { name: 'XinuError' }, JSON.stringify(body));
    assert.throws(() => x.p.decide(x.id, 'once', { body: { expiresAt: x.p.clock.now() } }), {
      code: 'approval_expired',
    });
    assert.equal(x.p.action(x.id).state, 'proposed');
    // Another kind of signature, a changed text and a signature of nothing.
    const { phone } = x.p;
    const give = (authority: ReturnType<Signer['authority']>) => () =>
      x.p.tx((t) =>
        x.p.port('decision').decide(t, {
          ...{ deviceId: phone.deviceId, actionId: x.id, decision: 'once', authority },
        }),
      );
    const a = x.p.action(x.id);
    const good = {
      ...{ v: 1, kind: 'approval', actionId: a.id, digest: a.digest, decision: 'once', epoch: a.epoch },
      ...{ expiresAt: a.expiresAt, policyVersion: a.policyVersion, deviceId: phone.deviceId },
      nonce: newNonce(),
    };
    const signed = phone.authority('approval', good);
    assert.throws(give({ ...signed, body: signed.body.replace('"once"', '"always"') }), {
      name: 'XinuError',
    });
    assert.throws(give({ ...signed, body: ` ${signed.body}` }), { name: 'XinuError' });
    assert.throws(give({ ...signed, signature: '' }), { code: 'bad_signature' });
    assert.throws(give({ ...signed, kind: 'grant' }), { code: 'approval_mismatch' });
    assert.throws(give(phone.authority('approval', { ...good, kind: 'owner' })), { name: 'XinuError' });
    assert.throws(give(phone.authority('approval', { ...good, more: 1 })), { name: 'XinuError' });
    assert.equal(x.p.action(x.id).state, 'proposed');
    give(signed)();
    assert.equal(x.p.action(x.id).state, 'approved');
    // The first answer stands.
    assert.throws(() => x.p.decide(x.id, 'deny'), { code: 'conflict' });
  });
});

/** A text to one known contact. */
const textTo = (p: PolicyTest): Call => {
  p.known(p.texts, '+15550100');
  return send({
    ...{ channel: 'text', account: p.texts, chat: 'chat-1', participants: ['+15550100'] },
    ...{ membersDigest: 'm', attachments: [] },
  });
};

test('approval.replay', async (t) => {
  await t.test('used twice', async (t) => {
    const x = await asked(t);
    x.p.decide(x.id, 'once');
    const gate = x.p.port('gate');
    x.p.tx((t) => gate.verifyAndConsume(t, x.id));
    assert.throws(() => x.p.tx((t) => gate.verifyAndConsume(t, x.id)), { code: 'approval_mismatch' });
  });
  await t.test('used for another action, or its nonce again', async (t) => {
    const x = await asked(t);
    const nonce = newNonce();
    x.p.decide(x.id, 'once', { body: { nonce } });
    const next = (await x.p.propose(x.w.ctx, send(reply(x.p.mail, 'th-2')))).action?.id ?? '';
    assert.throws(() => x.p.decide(next, 'once', { body: { nonce } }), { code: 'conflict' });
    change(x.p, next, 'authorised_by', x.p.action(x.id).authorisedBy ?? '');
    change(x.p, next, 'state', 'approved');
    assert.throws(() => x.p.tx((t) => x.p.port('gate').verifyAndConsume(t, next)), {
      code: 'approval_mismatch',
    });
  });
  await t.test('after its end', async (t) => {
    const x = await asked(t);
    x.p.decide(x.id, 'once', { body: { expiresAt: x.p.clock.now() + 60_000 } });
    await x.p.clock.advance(60_000);
    assert.equal(await refused(x), 'approval_expired');
    const late = await asked(t);
    const wait = { state: 'needs_owner', needs: 'approval', ref: late.id } as const;
    await late.w.end({ ...wait, until: late.p.clock.now() + HOUR });
    await late.p.clock.advance(HOUR);
    assert.throws(() => late.p.decide(late.id, 'once'), { code: 'approval_expired' });
  });
  await t.test('after an epoch change', async (t) => {
    const x = await asked(t);
    x.p.decide(x.id, 'once');
    x.p.f.store?.bumpEpoch('restore', 0);
    // A restore also pauses, which the engine sees first. The signature is dead without that too.
    assert.throws(() => x.p.tx((t) => x.p.port('gate').verifyAndConsume(t, x.id)), { code: 'stale_epoch' });
    assert.equal(await refused(x), 'paused');
    assert.deepEqual(x.p.service.done, []);
  });
  await t.test('by a key that does not count', async (t) => {
    const x = await asked(t);
    const { p } = x;
    const nobody = newSigner(p.phone.deviceId);
    const pending = p.device('Pending', { state: 'pending' });
    const retired = p.device('Retired', { state: 'retired' });
    const gone = p.device('Gone');
    p.tx((t) => t.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([gone.deviceId]));
    for (const by of [nobody, pending, retired])
      assert.throws(() => p.decide(x.id, 'once', { by }), { code: 'bad_signature' });
    assert.throws(() => p.decide(x.id, 'once', { by: gone }), { code: 'device_revoked' });
    // One device cannot hand in what another has signed, nor sign in its name.
    const second = p.device('Second');
    assert.throws(() => p.decide(x.id, 'once', { by: second, deviceId: p.phone.deviceId }), {
      code: 'bad_signature',
    });
    assert.throws(() => p.decide(x.id, 'once', { by: second, body: { deviceId: p.phone.deviceId } }), {
      code: 'approval_mismatch',
    });
    assert.equal(p.action(x.id).state, 'proposed');
  });
  await t.test('by a key that stopped counting since', async (t) => {
    for (const [sql, code] of [
      ["UPDATE approval_keys SET state = 'retired'", 'bad_signature'],
      ["UPDATE devices SET state = 'revoked'", 'device_revoked'],
    ] as const) {
      const x = await asked(t);
      x.p.decide(x.id, 'once');
      x.p.tx((t) => t.prepare(sql).run([]));
      assert.equal(await refused(x), code);
      assert.deepEqual([x.p.service.done, x.p.action(x.id).state], [[], 'superseded']);
    }
  });
  await t.test('after a change of the rules', async (t) => {
    const x = await asked(t);
    x.p.decide(x.id, 'once');
    x.p.item('thing_setting', '*/*/fixture_other.do', 'block');
    x.p.item('thing_setting', '*/*/fixture_send.send', 'always_ask');
    x.p.tx((t) =>
      t
        .prepare("INSERT OR REPLACE INTO meta (key, value, created_at) VALUES ('policy_version', '7', 0)")
        .run([]),
    );
    assert.equal((await x.p.send(x.w.ctx, x.id)).state, 'confirmed');
    const y = await asked(t);
    y.p.decide(y.id, 'once');
    y.p.item('thing_setting', '*/*/fixture_send.send', 'block');
    assert.equal(await refused(y), 'stale_policy');
    assert.deepEqual([y.p.service.done, y.p.action(y.id).state], [[], 'superseded']);
  });
});

test('approval.one_signature', async (t) => {
  await t.test('the next such action does not ask', async (t) => {
    for (const decision of ['always', 'task'] as const) {
      const x = await asked(t);
      const { p, w } = x;
      p.decide(x.id, decision);
      await p.send(w.ctx, x.id);
      const next = await p.act(w.ctx, send(reply(p.mail), 'On my way'));
      assert.deepEqual([next.decision.answer, next.action?.state], ['allow', 'confirmed']);
      const grantId = next.decision.grantId ?? '';
      assert.deepEqual(p.grantRow(grantId), { state: 'in_force', reason: null, uses: 1 });
      assert.equal(p.events('approval.requested').length, 1);
      await w.end();
      const task = decision === 'task';
      assert.equal(p.grantRow(grantId).state, task ? 'revoked' : 'in_force');
      const later = await p.atWork();
      assert.equal((await p.judge(later.ctx, send(reply(p.mail), 'Here'))).answer, task ? 'ask' : 'allow');
    }
  });

  await t.test('all of it or nothing, wherever it breaks', async (t) => {
    const x = await asked(t);
    const { p, id } = x;
    const offer = p.card(id).body;
    const a = p.action(id);
    const { selection } = offer;
    assert.ok(selection !== undefined);
    const mine = { deviceId: p.phone.deviceId };
    const decide = (t: Tx): void =>
      void p.port('decision').decide(t, {
        ...{ deviceId: p.phone.deviceId, actionId: id, decision: 'always' },
        authority: p.phone.authority('approval', {
          ...{ v: 1, kind: 'approval', actionId: id, digest: a.digest, decision: 'always', epoch: a.epoch },
          ...{ expiresAt: a.expiresAt, policyVersion: a.policyVersion, deviceId: mine.deviceId },
          nonce: newNonce(),
        }),
        selection: signSheet(p.phone, selection, { now: p.clock.now() }),
      });
    const rows = (): number[] =>
      ['approvals', 'grants', 'mandates', 'audit_log', 'events'].map((n) =>
        Number(p.read((r) => r.prepare(`SELECT count(*) AS n FROM ${n}`).get())?.['n']),
      );
    const before = rows();
    let breaks = 0;
    for (let at = 1; at < 1000; at++) {
      let writes = 0;
      const failing = (t: Tx): Tx =>
        new Proxy(t, {
          get(from, key) {
            const value: unknown = Reflect.get(from, key);
            if (typeof value !== 'function') return value;
            return (...args: unknown[]): unknown => {
              const isRead = key === 'prepare' && /^\s*SELECT/i.test(String(args[0]));
              if (!isRead && ++writes === at) throw new Error('killed');
              return (value as (...a: unknown[]) => unknown).apply(from, args);
            };
          },
        });
      const r = await settled(() => p.tx((t) => decide(failing(t))));
      if (r.status === 'fulfilled') break;
      breaks += 1;
      assert.deepEqual(rows(), before, `write ${at}`);
      assert.equal(p.action(id).state, 'proposed');
    }
    assert.ok(breaks >= 6, String(breaks));
    assert.deepEqual(rows().slice(0, 3), [1, 1, 1]);
    assert.equal(p.action(id).state, 'approved');
  });

  await t.test('a grant that is not the one shown', async (t) => {
    const x = await asked(t);
    const { p } = x;
    const { grant } = p.card(x.id).body.selection?.terms[0] ?? {};
    assert.ok(grant?.subject.kind === 'conversation');
    const now = p.clock.now();
    const wrong: Record<string, Partial<GrantBody>> = {
      'another id': { grantId: p.newId('grt') },
      'another tool': { tool: 'fixture_card_send' },
      'every operation': { operation: '*' },
      'a wider subject': { subject: { ...grant.subject, recipients: [] } },
      'another thread': { subject: { ...grant.subject, conversation: 'th-2' } },
      'a contact in place of a thread': {
        subject: { kind: 'contact', account: p.mail, handle: 'sam@known.example' },
      },
      'another bot': { bot: 'other' },
      'another space': { space: 'personal' },
      'another binding': { binding: 2 },
      'another epoch': { epoch: 99 },
      'a later end': { notAfter: grant.notAfter + 1 },
      'an end that is past': { notAfter: now },
      'no uses': { maxUses: 0 },
      'a task under always': { scope: 'task', runId: x.w.run.id },
      'a switch that was not shown': { coversTainted: true },
      'the other switch': { coversDisclosure: true },
      'signed long ago': { issuedAt: now - HOUR },
      'signed later': { issuedAt: now + HOUR },
      'a short nonce': { nonce: 'short' },
      'another source of code': { codeSource: p.mail },
      'another device': { deviceId: 'dev_other' },
    };
    for (const [why, body] of Object.entries(wrong))
      assert.throws(() => p.decide(x.id, 'always', { grant: body }), { name: 'XinuError' }, why);
    assert.throws(() => p.decide(x.id, 'always', { grant: null }), { code: 'approval_mismatch' });
    // The run of a task grant is this one.
    assert.throws(() => p.decide(x.id, 'task', { grant: { runId: 'run_x' } }), { name: 'XinuError' });
    const count = (n: string): unknown =>
      p.read((r) => r.prepare(`SELECT count(*) AS n FROM ${n}`).get())?.['n'];
    assert.deepEqual([count('approvals'), count('grants'), p.action(x.id).state], [0, 0, 'proposed']);
    // Narrower is the owner's right.
    p.decide(x.id, 'always', { grant: { maxUses: 1, notAfter: now + HOUR } });
    await p.send(x.w.ctx, x.id);
    assert.equal((await p.act(x.w.ctx, send(reply(p.mail), 'Two'))).action?.state, 'confirmed');
    assert.equal((await p.judge(x.w.ctx, send(reply(p.mail), 'Three'))).answer, 'ask');
  });

  await t.test('each switch covers its own case', async (t) => {
    const p = await policyStart(t);
    p.known(p.slack, 'C1');
    const thread = p.thread();
    p.labels.threads.set(thread, { labels: BOTH, sources: [] });
    const w = await p.atWork({ thread });
    const call = (text: string): Call => send(post(p.slack), text);
    const covers = async (): Promise<string[]> => {
      const d = await p.judge(w.ctx, call('Next'));
      return d.answer === 'allow' ? ['allowed'] : d.covers;
    };
    const all = ['tainted', 'disclosure'];
    const steps: [Partial<GrantBody>, string[]][] = [
      [{}, all],
      [{ coversTainted: true }, all],
      [{ coversDisclosure: true }, all],
      [{ coversTainted: true, coversDisclosure: true }, ['allowed']],
    ];
    for (const [i, [switches, left]] of steps.entries()) {
      const { action } = await p.propose(w.ctx, call(`Text ${i}`));
      const id = action?.id ?? '';
      const { body } = p.card(id);
      assert.deepEqual(body.covers, all);
      // No term may tell something private beside outside content, so this is for the task alone.
      assert.ok(!body.choices.includes('always'));
      p.decide(id, 'task', { grant: switches });
      const { grantId = '' } = body.grant ?? {};
      assert.deepEqual(await covers(), left, JSON.stringify(switches));
      const fired = ruleIds(await p.judge(w.ctx, call('Next'))).filter((r) => r.startsWith('tight'));
      const open = [
        ...(switches.coversTainted === true ? [] : ['tight.untrusted']),
        ...(switches.coversDisclosure === true ? [] : ['tight.disclosure']),
      ];
      assert.deepEqual(fired, open);
      p.tx((t) => {
        p.port('grants').revoke(t, grantId, 'test');
        p.port('actionStates').supersede(t, id, 'test');
      });
    }
  });
});

test('approval.no_grant_on_the_card', async (t) => {
  // A whole mail contact, a site and an action that names nothing are granted in Settings or not at all.
  const x = await asked(t, (p) => send(mail(p.mail)));
  const { body } = x.p.card(x.id);
  assert.deepEqual([body.choices, body.grant], [['once', 'never', 'deny'], undefined]);
  const text = await x.p.propose(x.w.ctx, textTo(x.p));
  const card = x.p.card(text.action?.id ?? '').body;
  assert.deepEqual(card.grant?.subject, { kind: 'contact', account: x.p.texts, handle: '+15550100' });
  // "Never" is remembered, and holds in every mode.
  x.p.decide(x.id, 'never');
  assert.equal(x.p.action(x.id).state, 'refused');
  const again = await x.p.judge(x.w.ctx, send(mail(x.p.mail), 'Other words'));
  assert.deepEqual([again.answer, ruleIds(again)], ['block', [`denial.${x.id}`]]);
  x.p.decide(text.action?.id ?? '', 'deny');
  assert.equal((await x.p.judge(x.w.ctx, textTo(x.p))).answer, 'ask');
});
