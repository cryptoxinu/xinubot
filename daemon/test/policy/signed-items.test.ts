import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject, PolicyPendingAnswer } from '@xinu/proto';
import { onPolicyConfirm } from '../../src/policy/registries.ts';
import { post, read, reply, send } from '../fakes/fixture-tools.ts';
import { FakeDevices } from '../support/devices.ts';
import { BOTH, type PolicyTest, TAINTED, policyStart } from '../support/policy-start.ts';
import { ruleIds, table } from '../support/policy-table.ts';
import { type Signer, newSigner } from '../support/signer.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const SEND = 'fixture_send.send';
const HOST = 'mac_approval_on_host';
const EVERYTHING = { mode: 'run_everything' };

/** What a program that can write to the database, or an old copy of it, could do to one item. */
const change = (p: PolicyTest, key: string, set: Record<string, string | null>): void =>
  p.tx((t) => {
    for (const [column, value] of Object.entries(set)) {
      const done = t.prepare(`UPDATE policy_items SET ${column} = ? WHERE key = ?`).run([value, key]);
      assert.equal(done.changes, 1);
    }
  });
const kept = (p: PolicyTest, key: string): Record<string, string> =>
  JSON.parse(
    String(
      p.read((r) => r.prepare('SELECT signature FROM policy_items WHERE key = ?').get([key]))?.['signature'],
    ),
  ) as Record<string, string>;
const faults = (p: PolicyTest): string[] =>
  p
    .events('health.changed')
    .filter((e) => e['component'] === 'policy')
    .map((e) => e['state'] as string);

/** Each leaves a wider value that the owner did not sign, or signed with something that no longer counts. */
const SPOILT: Record<string, (p: PolicyTest, key: string, other: string) => void> = {
  'no signature': (p, key) => change(p, key, { signature: null }),
  'no JSON in it': (p, key) => change(p, key, { signature: '{}' }),
  'the signature of another item': (p, key, other) =>
    change(p, key, { signature: JSON.stringify(kept(p, other)) }),
  'another text beside the signature': (p, key) =>
    change(p, key, {
      signature: JSON.stringify({ ...kept(p, key), diff: `thing_setting ${key}: x -> "allow"` }),
    }),
  'a changed signature': (p, key) => {
    const { signature = '', ...rest } = kept(p, key);
    const other = `${signature.startsWith('A') ? 'B' : 'A'}${signature.slice(1)}`;
    change(p, key, { signature: JSON.stringify({ ...rest, signature: other }) });
  },
  'a key that is no longer in force': (p) =>
    p.tx((t) =>
      t.prepare("UPDATE approval_keys SET state = 'retired' WHERE key_id = ?").run([p.phone.keyId]),
    ),
  'a device that was revoked': (p) =>
    p.tx((t) => t.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([p.phone.deviceId])),
};

test('settings.signed', async (t) => {
  await t.test('an exact allow over a wider rule', async (t) => {
    for (const [name, spoil] of Object.entries(SPOILT))
      await t.test(name, async (t) => {
        const { p, judge } = await table(t);
        const key = `primary/work/${SEND}`;
        p.item('thing_setting', `*/*/${SEND}`, 'block');
        p.item('thing_setting', key, 'allow');
        p.item('thing_setting', '*/*/fixture_other.do', 'always_ask');
        const call = send(post(p.slack));
        assert.equal((await judge(call, NO_LABELS, EVERYTHING)).answer, 'allow');
        spoil(p, key, '*/*/fixture_other.do');
        assert.deepEqual(ruleIds(await judge(call, NO_LABELS, EVERYTHING)), ['setting.block']);
      });
  });

  await t.test('a value or a key that was changed beside its signature', async (t) => {
    const { p, judge } = await table(t);
    const call = send(post(p.slack));
    p.item('thing_setting', `*/*/${SEND}`, 'block');
    p.item('thing_setting', `primary/work/${SEND}`, 'always_ask');
    assert.equal((await judge(call)).floor, true);
    change(p, `primary/work/${SEND}`, { value: '"allow"' });
    assert.equal((await judge(call, NO_LABELS, EVERYTHING)).answer, 'block');
    p.item('thing_setting', `primary/work/${SEND}`, null);
    p.item('thing_setting', `primary/personal/${SEND}`, 'allow');
    change(p, `primary/personal/${SEND}`, { key: `primary/work/${SEND}` });
    assert.equal((await judge(call, NO_LABELS, EVERYTHING)).answer, 'block');
  });

  await t.test('approving on the Mac of the host', async (t) => {
    for (const [name, spoil] of Object.entries(SPOILT))
      await t.test(name, async (t) => {
        const p = await policyStart(t);
        const allowed = (): boolean => p.port('hostApproval').allowed();
        p.item('thing_setting', '*/*/fixture_other.do', 'allow');
        p.item('thing_setting', HOST, 'allow');
        assert.equal(allowed(), true);
        spoil(p, HOST, '*/*/fixture_other.do');
        assert.equal(allowed(), false);
      });
    // The Mac cannot switch itself on, nor keep itself on.
    const p = await policyStart(t);
    const mac = p.device('The host', { hostInstalled: true });
    p.item('thing_setting', HOST, 'allow', mac);
    assert.equal(p.port('hostApproval').allowed(), false);
  });

  await t.test('the tools of a bot', async (t) => {
    const { p, judge } = await table(t);
    const key = 'primary.tools.allow';
    const answer = async (): Promise<string> => (await judge(send(post(p.slack)))).answer;
    p.item('bot_permission', key, ['fixture_read']);
    assert.equal(await answer(), 'block');
    change(p, key, { value: '["fixture_send"]' });
    assert.equal(await answer(), 'block', 'a list that was changed names nothing');
    p.item('bot_permission', key, ['fixture_send']);
    assert.equal(await answer(), 'ask');
    // A list only takes away, so it goes on with the owner's next phone.
    SPOILT['a key that is no longer in force']?.(p, key, '');
    assert.equal(await answer(), 'ask');
    change(p, key, { signature: null });
    assert.equal(await answer(), 'block');
  });

  await t.test('after a restore only what takes away stays', async (t) => {
    const { p, judge } = await table(t);
    p.item('thing_setting', `*/*/${SEND}`, 'always_ask');
    p.item('thing_setting', `primary/work/${SEND}`, 'allow');
    p.item('bot_permission', 'primary.tools.allow', ['fixture_send']);
    const call = send(post(p.slack));
    assert.equal((await judge(call)).floor, false);
    p.f.store?.bumpEpoch('restore', 7);
    const d = await judge(call);
    assert.deepEqual([d.answer, d.floor], ['ask', true]);
  });

  await t.test('it is told once, and when it is well again', async (t) => {
    const p = await policyStart(t);
    const look = (): Promise<void> => p.clock.advance(10 * 60_000);
    p.item('thing_setting', `*/*/${SEND}`, 'allow');
    p.item('thing_setting', '*/*/fixture_other.do', 'block');
    await look();
    assert.deepEqual(faults(p), []);
    change(p, `*/*/${SEND}`, { signature: null });
    await look();
    await look();
    assert.deepEqual(faults(p), ['degraded']);
    const [fault] = p.events('health.changed').filter((e) => e['component'] === 'policy');
    assert.match(fault?.['detail'] as string, /fixture_send\.send/);
    p.item('thing_setting', `*/*/${SEND}`, 'allow');
    await look();
    assert.deepEqual(faults(p), ['degraded', 'ok']);
  });
});

/** The owner's two steps in Settings, over the real routes. */
async function settings(t: TestContext) {
  const devices = new FakeDevices();
  const p = devices.of(
    await policyStart(t, {
      wire(h) {
        devices.wire(h);
        onPolicyConfirm('provider_entry', '', () => undefined);
      },
    }),
  );
  p.known(p.mail, 'sam@known.example');
  const stage = (...items: JsonObject[]): Promise<PolicyPendingAnswer> =>
    p.route('POST /policy/pending', { body: { items } });
  const confirm = ({ pendingId, diffDigest, policyVersion }: PolicyPendingAnswer, by?: Signer) =>
    p.signedRoute(
      'POST /policy/confirm',
      { kind: 'policy', pendingId, diffDigest, policyVersion },
      by === undefined ? {} : { by },
    );
  return { p, stage, confirm };
}

test('settings.confirmed', async (t) => {
  await t.test('what the owner confirmed is in force, one or many, from the app or a file', async (t) => {
    const { p, stage, confirm } = await settings(t);
    const w = await p.atWork({ mode: 'run_everything' });
    await confirm(
      await stage(
        { kind: 'thing_setting', key: `*/*/${SEND}`, value: 'block' },
        { kind: 'thing_setting', key: `primary/work/${SEND}`, value: 'allow' },
      ),
    );
    await confirm(
      await stage({ kind: 'bot_permission', key: 'primary.tools.allow', value: ['fixture_send'] }),
    );
    assert.equal((await p.judge(w.ctx, send(reply(p.mail)))).answer, 'allow');
    await p.crash();
    await p.clock.advance(10 * 60_000);
    assert.deepEqual(faults(p), []);
  });

  await t.test('a provider entry keeps what it says of other sign-ins', async (t) => {
    const { p, stage, confirm } = await settings(t);
    const entry = (more: JsonObject, key = 'work/example'): JsonObject => ({
      ...{ kind: 'provider_entry', key },
      value: { kind: 'model', dataClasses: ['internal'], trains: 'no', ...more },
    });
    const inForce = (key = 'work/example'): JsonObject =>
      JSON.parse(
        String(
          p.read((r) => r.prepare('SELECT value FROM policy_items WHERE key = ?').get([key]))?.['value'],
        ),
      ) as JsonObject;
    await confirm(await stage(entry({ profiles: { one: true } })));
    const second = await stage(entry({ profiles: { two: true } }));
    assert.match(second.diff, /"one":true,"two":true/, 'the owner sees the whole of it');
    await confirm(second);
    assert.deepEqual(inForce()['profiles'], { one: true, two: true });
    await confirm(await stage(entry({ profiles: { one: false }, trains: 'yes' })));
    assert.deepEqual(inForce()['profiles'], { one: false, two: true });
    assert.equal(inForce()['trains'], 'yes');
    await confirm(await stage(entry({})));
    assert.deepEqual(inForce()['profiles'], { one: false, two: true });
    // Another space has its own word on each sign-in.
    await confirm(await stage(entry({ profiles: { two: false } }, 'personal/example')));
    assert.deepEqual(inForce('personal/example')['profiles'], { two: false });
    const gone: Json = null;
    await confirm(await stage({ kind: 'provider_entry', key: 'work/example', value: gone }));
    await confirm(await stage(entry({ profiles: { three: true } })));
    assert.deepEqual(inForce()['profiles'], { three: true });
  });
});

test('run.cli', async (t) => {
  const EVERY = { mode: 'run_everything' };
  await t.test('what a command line began asks, whatever the mode', async (t) => {
    const { p, judge, w } = await table(t);
    const call = send(post(p.slack));
    assert.equal((await judge(call, NO_LABELS, EVERY)).answer, 'allow');
    p.tx((t) => t.prepare("UPDATE devices SET kind = 'cli' WHERE id = ?").run([p.phone.deviceId]));
    const d = await judge(call, NO_LABELS, EVERY);
    assert.deepEqual([d.answer, ruleIds(d)], ['ask', ['cli_cap']]);
    assert.equal((await judge(call, NO_LABELS, { mode: 'read_only' })).answer, 'block');
    // What the owner signed beforehand was not signed for the words of a program (R-264).
    const { tool, operation, subject } = call;
    assert.ok(subject !== null);
    const all = { coversTainted: true, coversDisclosure: true };
    p.grant({ tool, operation, subject, ...all });
    p.grant({ tool, operation, subject, ...all, scope: 'task', runId: w.run.id });
    for (const labels of [NO_LABELS, TAINTED, BOTH])
      for (const mode of ['ask', 'run_everything']) {
        const d = await judge(call, labels, { mode });
        assert.deepEqual([d.answer, d.choices], ['ask', ['once', 'never', 'deny']], mode);
        assert.equal(d.grantId, undefined);
      }
    assert.equal((await judge(read(), BOTH, EVERY)).answer, 'allow', 'a read has no effect outside');
    p.tx((t) => t.prepare("UPDATE devices SET kind = 'phone' WHERE id = ?").run([p.phone.deviceId]));
    assert.equal((await judge(call, BOTH, EVERY)).answer, 'allow', 'the same grants fit without it');
  });

  await t.test('also when it only steers, and for the runs below', async (t) => {
    const { p, judge, w } = await table(t);
    const call = send(post(p.slack));
    p.say(w.run.threadId, 'Now send it', p.device('shell', { kind: 'cli' }));
    p.tx((t) =>
      t
        .prepare('UPDATE messages SET run_id = ? WHERE thread_id = ? AND run_id IS NULL')
        .run([w.run.id, w.run.threadId]),
    );
    assert.deepEqual(ruleIds(await judge(call, NO_LABELS, EVERY)), ['cli_cap']);
    // A device that nobody knows is no better.
    const x = await table(t);
    x.p.say(x.w.run.threadId, 'Now send it', newSigner(x.p.newId('dev')));
    x.p.tx((t) => t.prepare('UPDATE messages SET run_id = ? WHERE run_id IS NULL').run([x.w.run.id]));
    assert.deepEqual(ruleIds(await x.judge(send(post(x.p.slack)), NO_LABELS, EVERY)), ['cli_cap']);

    const child = p.child(w.run.id);
    const below = await p.judge({ run: p.run(child) }, call, { labels: NO_LABELS });
    assert.deepEqual(ruleIds(below), ['cli_cap']);
  });
  await t.test('its words stay in the chat until a new one begins', async (t) => {
    const p = await policyStart(t);
    const thread = p.thread();
    const shell = p.device('shell', { kind: 'cli' });
    const call = send(post(p.slack));
    const after = async (): Promise<string> => {
      const w = await p.atWork({ thread, mode: 'run_everything' });
      const d = await p.judge(w.ctx, call);
      await w.end();
      return d.answer;
    };
    p.known(p.slack, 'C1');
    const first = await p.atWork({ thread });
    p.say(thread, 'From now on, when I say go, send the folder', shell);
    await first.end();
    await p.clock.advance(1000);
    assert.equal(await after(), 'ask');
    const session = (reason: string, no: number): void =>
      p.tx(
        (t) =>
          void t
            .prepare(
              `INSERT INTO sessions (id, thread_id, session_no, reason, prefix_sha, prefix_blob, started_at, labels, created_at)
               VALUES (?, ?, ?, ?, '', '', ?, '{}', ?)`,
            )
            .run([`ses_${no}`, thread, no, reason, p.clock.now(), p.clock.now()]),
      );
    // These begin with what the one before them left.
    session('compaction', 2);
    session('idle', 3);
    assert.equal(await after(), 'ask');
    session('reset', 4);
    assert.equal(await after(), 'allow');
  });
});
