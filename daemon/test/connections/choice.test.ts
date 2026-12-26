import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SignInAnswer } from '../../src/connections/types.ts';
import { reply, send } from '../fakes/fixture-tools.ts';
import { connectionsStart, over, refused } from '../support/connections-start.ts';
import { alex, sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { until } from '../support/model-lab.ts';

type Asked = Extract<SignInAnswer, { status: 'pending_identity' }>;
const asked = (a: SignInAnswer): Asked => {
  if (a.status !== 'pending_identity') assert.fail('nothing is asked');
  return a;
};

test('choice.space: an account of the firm in Personal is asked for once, and moves or stays', async (t) => {
  const x = await connectionsStart(t);
  await x.connect('google', x.auth.google, sam);
  for (const choice of ['move', 'keep'] as const) {
    const { id } = await x.add('google');
    const q = asked(await x.signIn(id, x.auth.google, samAtWork));
    assert.deepEqual(
      [q.why, q.shown, q.takenIn, q.choices],
      ['space', samAtWork.email, undefined, ['move', 'keep', 'cancel']],
    );
    const v = await x.view(id);
    assert.deepEqual(
      [v.words, v.next, v.deadlines.map((d) => d.kind)],
      ['not_finished', 'choose', ['choice']],
    );
    assert.equal((await x.finish(id, { choiceId: q.choiceId, choice })).status, 'connected');
    const after = await x.view(id);
    assert.deepEqual([after.words, after.space], ['working', choice === 'move' ? 'work' : 'personal']);
    assert.ok(x.read((r) => r.prepare('SELECT space FROM accounts').all()).length >= 4);
    await x.route('DELETE /accounts/{id}', { params: { id } });
    await until('it is gone', () => x.row(id)['id'] === undefined);
  }
});

test('choice.space: a cancel, ten minutes, a restart and another device change nothing', async (t) => {
  const x = await connectionsStart(t);
  await x.connect('google', x.auth.google, sam);
  const { id } = await x.add('google');
  const mac = x.device('The Mac');
  const begin = async (): Promise<Asked> => asked(await x.signIn(id, x.auth.google, samAtWork));
  const nothing = async (): Promise<void> => {
    await until('the access was given back', () => x.auth.google.alive(samAtWork).length === 0);
    const v = await x.view(id);
    assert.deepEqual([v.words, x.keychain.bundle(id)?.slots ?? {}], ['not_finished', {}]);
  };

  const first = await begin();
  await assert.rejects(x.finish(id, { choiceId: first.choiceId, choice: 'move' }, mac), over);
  await assert.rejects(
    x.finish(id, { choiceId: first.choiceId, choice: 'cancel' }),
    refused('denied_by_owner'),
  );
  await assert.rejects(x.finish(id, { choiceId: first.choiceId, choice: 'move' }), over);
  await nothing();

  const second = await begin();
  await x.clock.advance(11 * 60_000);
  await assert.rejects(x.finish(id, { choiceId: second.choiceId, choice: 'move' }), over);
  await nothing();

  const third = await begin();
  await x.restart();
  await assert.rejects(x.finish(id, { choiceId: third.choiceId, choice: 'move' }), over);
  assert.equal((await x.view(id)).words, 'not_finished');
});

test('choice.other_space: moving a connection keeps one of the two at work, and ends nothing at the service', async (t) => {
  const x = await connectionsStart(t);
  const old = await x.connect('google', x.auth.google, sam, { space: 'personal' });
  const { id } = await x.add('google', { space: 'work' });
  const kept = asked(await x.signIn(id, x.auth.google, sam));
  assert.deepEqual([kept.why, kept.takenIn], ['space', 'personal']);
  assert.deepEqual(await x.finish(id, { choiceId: kept.choiceId, choice: 'keep' }), { status: 'connected' });
  assert.equal(x.row(id)['id'], undefined);
  assert.equal((await x.view(old.id)).words, 'working');
  // To end that one would have ended the access of the other.
  assert.ok(x.auth.google.alive(sam).length > 0);

  const again = await x.add('google', { space: 'work' });
  const q = asked(await x.signIn(again.id, x.auth.google, sam));
  assert.equal((await x.finish(again.id, { choiceId: q.choiceId, choice: 'move' })).status, 'connected');
  await until('the old one is gone', () => x.row(old.id)['id'] === undefined);
  assert.equal((await x.view(again.id)).words, 'working');
  assert.equal(x.auth.google.count.revocations, 0);
  assert.equal(x.keychain.bundle(old.id), null);
  assert.equal((await x.check(again.id)).status, 'connected');
  assert.ok(!x.told.some((y) => y.what === 'forget'));
});

for (const point of ['slot_stored', 'transferred'])
  test(`choice.other_space: a kill at ${point} leaves one of the two at work, and nothing was ended`, async (t) => {
    const x = await connectionsStart(t);
    const old = await x.connect('google', x.auth.google, sam);
    const { id } = await x.add('google', { space: 'work' });
    const q = asked(await x.signIn(id, x.auth.google, sam));
    const kill = x.killAt(point);
    await assert.rejects(x.finish(id, { choiceId: q.choiceId, choice: 'move' }));
    await kill.restarted();
    const isNew = point === 'transferred';
    if (isNew) await until('the old one is gone', () => x.row(old.id)['id'] === undefined);
    const words = (await x.list()).accounts.map((a) => [a.id, a.words]);
    assert.deepEqual(
      words.filter(([, w]) => w === 'working').map(([a]) => a),
      [isNew ? id : old.id],
    );
    assert.equal((await x.check(isNew ? id : old.id)).status, 'connected');
    assert.equal(x.auth.google.count.revocations, 0);
  });

test('choice.other_space: when the old one is paused during the choice, the owner is asked again', async (t) => {
  const x = await connectionsStart(t);
  const old = await x.connect('google', x.auth.google, sam);
  const { id } = await x.add('google', { space: 'work' });
  const q = asked(await x.signIn(id, x.auth.google, sam));
  await x.route('POST /accounts/{id}/pause', { params: { id: old.id } });
  const second = asked(await x.finish(id, { choiceId: q.choiceId, choice: 'move' }));
  assert.notEqual(second.choiceId, q.choiceId);
  assert.equal((await x.view(old.id)).words, 'paused');
  assert.equal((await x.finish(id, { choiceId: second.choiceId, choice: 'move' })).status, 'connected');
  assert.equal((await x.view(id)).words, 'working');
});

for (const choice of ['move', 'keep', 'cancel'] as const)
  test(`choice.other_account: "Sign in again" as somebody else, and ${choice}, leaves the old one as it was`, async (t) => {
    const x = await connectionsStart(t);
    const old = await x.connect('google', x.auth.google, sam);
    const before = x.keychain.bundle(old.id);
    const q = asked(await x.signIn(old.id, x.auth.google, alex));
    assert.deepEqual([q.why, q.shown], ['other_account', alex.email]);
    assert.equal((await x.view(old.id)).words, 'working');
    const ended = x.finish(old.id, { choiceId: q.choiceId, choice });
    if (choice === 'cancel') await assert.rejects(ended, refused('denied_by_owner'));
    else assert.equal((await ended).status, 'connected');
    const all = (await x.list()).accounts;
    assert.deepEqual(
      all.map((a) => [a.label, a.words, a.space]),
      [
        [sam.email, 'working', 'personal'],
        ...(choice === 'move' ? [[alex.email, 'working', 'personal']] : []),
      ],
    );
    assert.deepEqual(x.keychain.bundle(old.id), before);
    if (choice !== 'move')
      await until('the other access has ended', () => x.auth.google.alive(alex).length === 0);
    assert.equal((await x.check(old.id)).status, 'connected');
  });

test('identity.claim: one account is connected once, in one space and in both', async (t) => {
  const x = await connectionsStart(t);
  const first = await x.connect('google', x.auth.google, sam);
  const second = await x.add('google');
  await assert.rejects(x.signIn(second.id, x.auth.google, sam), refused('already_connected'));
  assert.equal((await x.view(first.id)).words, 'working');
  // "Sign in again" of another connection as this person.
  const work = await x.connect('google', x.auth.google, samAtWork, { space: 'work' });
  await assert.rejects(x.signIn(work.id, x.auth.google, sam), refused('already_connected'));
  assert.equal((await x.view(work.id)).label, samAtWork.email);
  assert.equal((await x.check(work.id)).status, 'connected');
});

test('identity.claim: of two sign-ins at once one is in force', async (t) => {
  const x = await connectionsStart(t);
  const [a, b] = [await x.add('lists'), await x.add('lists', { space: 'work' })];
  x.keys.keys.set('one', sam);
  x.keys.keys.set('two', sam);
  await x.enter(a.id, { key: 'one' });
  await x.enter(b.id, { key: 'two' });
  const done = await Promise.all([x.check(a.id), x.check(b.id)]);
  assert.deepEqual(done.map((d) => d.status).sort(), ['connected', 'pending_identity']);
  const words = (await x.list()).accounts.map((v) => v.words);
  assert.deepEqual(words.sort(), ['not_finished', 'working']);
});

test('identity.claim: a renamed account stays the same connection, and one without a name raises its binding', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  await x.signIn(v.id, x.auth.google, { ...sam, email: 'samuel@home.example' });
  assert.equal((await x.view(v.id)).label, 'samuel@home.example');
  assert.equal(x.row(v.id)['binding'], 1);

  const notes = await x.connect('mcp_open', x.auth.mcpOpen, sam);
  const grant = x.grant({
    ...{ tool: 'fixture_send', operation: 'send', binding: 1, space: 'personal' },
    subject: { kind: 'contact', account: notes.id, handle: 'sam@known.example' },
  } as unknown as Parameters<typeof x.grant>[0]);
  assert.equal(x.grantRow(grant).state, 'in_force');
  await x.signIn(notes.id, x.auth.mcpOpen, alex);
  assert.equal(x.row(notes.id)['binding'], 2);
  assert.equal(x.grantRow(grant).state, 'suspended');
});

test('identity.binding: in a sign-in of several parts, what was allowed for a part ends with the one who allowed it', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const mail = v.parts?.[0]?.id ?? '';
  const bindings = (): unknown[] => [v.id, mail].map((id) => x.row(id)['binding']);
  const grant = x.grant({
    ...{ tool: 'fixture_send', operation: 'send', binding: 1, space: 'personal' },
    subject: { kind: 'contact', account: mail, handle: 'sam@known.example' },
  } as unknown as Parameters<typeof x.grant>[0]);
  const w = await x.atWork();
  const { action } = await x.propose(w.ctx, send(reply(mail)));
  const before = x.action(action?.id ?? '');
  // The same person signs in again, and nothing is over.
  await x.signIn(v.id, x.auth.google, sam);
  assert.deepEqual([bindings(), x.grantRow(grant).state], [[1, 1], 'in_force']);
  assert.equal(x.action(before.id).state, before.state);
  // Its service had never said whose it is, so nobody can tell whether this one is the same.
  x.tx((tx) => tx.prepare('UPDATE accounts SET identity_key = NULL WHERE id = ?').run([v.id]));
  await x.signIn(v.id, x.auth.google, alex);
  assert.deepEqual([bindings(), x.grantRow(grant).state], [[2, 2], 'suspended']);
  assert.equal(x.action(before.id).state, 'superseded');
});

for (const point of ['exchanged', 'proved', 'slot_stored', 'in_force'])
  test(`slot.crash: a kill at ${point} leaves the old or the new access in force`, async (t) => {
    const x = await connectionsStart(t);
    const v = await x.connect('google', x.auth.google, sam);
    const kill = x.killAt(point);
    await assert.rejects(x.signIn(v.id, x.auth.google, sam));
    await kill.restarted();
    await until('one slot is left', () => Object.keys(x.keychain.bundle(v.id)?.slots ?? {}).length === 1);
    assert.deepEqual(Object.keys(x.keychain.bundle(v.id)?.slots ?? {}), [point === 'in_force' ? '2' : '1']);
    assert.equal((await x.view(v.id)).words, 'working');
    assert.equal((await x.check(v.id)).status, 'connected');
  });

test('slot.fewer_rights: a sign-in that would take away what works changes nothing', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const before = x.keychain.bundle(v.id);
  await assert.rejects(
    x.signIn(v.id, x.auth.google, sam, { untick: ['calendar.read'] }),
    refused('more_access_needed'),
  );
  assert.deepEqual(x.keychain.bundle(v.id), before);
  assert.equal((await x.view(v.id)).words, 'working');
  assert.equal((await x.check(v.id)).status, 'connected');
});
