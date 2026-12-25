import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OAuthStart } from '../../src/connections/types.ts';
import { type ConnectionsTest, connectionsStart, over } from '../support/connections-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';

const START = 'POST /accounts/{id}/oauth/start';
const FINISH = 'POST /accounts/{id}/oauth/finish';
const redirect = { kind: 'loopback', port: 49391 };
const person = { ...sam, email: 'canary-name@home.example', newest: 'canary-item' };

/** Nothing of a sign-in is written down but the name that the owner reads on the row. */
function nothingOf(x: ConnectionsTest, url: string, back: { state: string; code?: string }): void {
  const all = x.written();
  const q = new URL(url).searchParams;
  for (const secret of [
    ...[url, back.state, back.code ?? 'no-code', person.newest, q.get('code_challenge') ?? 'none'],
    ...x.auth.google.secrets(),
  ])
    assert.ok(!all.includes(secret), secret);
  const kept = x.read((r) => r.prepare("SELECT response FROM client_ops WHERE route LIKE '%oauth%'").all());
  assert.ok(!JSON.stringify(kept).includes('canary'));
}

test('transient.canaries: every request is repeated, and nothing of it is kept or done twice', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('google');
  await x.setUp(id, {
    client_id: '1234-abcd.apps.googleusercontent.com',
    client_secret: 'the-secret-of-the-program',
  });
  const start = await x.transient<OAuthStart>(START, id, { redirect }, { op: 'op-start-1' });
  const again = await x.transient<OAuthStart>(START, id, { redirect }, { op: 'op-start-1' });
  assert.deepEqual(again, start);
  const back = x.auth.google.consent(start.url, { as: person });
  const done = await x.transient<Record<string, unknown>>(FINISH, id, back, { op: 'op-finish-1' });
  assert.equal(done['status'], 'connected');
  assert.match(JSON.stringify(done), /canary-item/);
  const repeated = await x.transient<Record<string, unknown>>(FINISH, id, back, { op: 'op-finish-1' });
  assert.equal(repeated['status'], 'connected');
  assert.equal(x.auth.google.count.exchanges, 1);
  nothingOf(x, start.url, back);
  // Under a new operation the same code is refused, and what works goes on.
  await assert.rejects(x.finish(id, back), over);
  assert.equal(x.auth.google.count.exchanges, 1);
  assert.equal((await x.view(id)).words, 'working');
});

for (const point of ['exchanged', 'proved', 'slot_stored', 'in_force'])
  test(`transient.canaries: after a kill at ${point} the same request exchanges nothing again`, async (t) => {
    const x = await connectionsStart(t);
    const { id } = await x.add('google');
    await x.setUp(id, {
      client_id: '1234-abcd.apps.googleusercontent.com',
      client_secret: 'the-secret-of-the-program',
    });
    const { url } = await x.open(id);
    const back = x.auth.google.consent(url, { as: person });
    const kill = x.killAt(point);
    await assert.rejects(x.transient(FINISH, id, back, { op: 'op-finish-1' }));
    await kill.restarted();
    const said = await x
      .transient<{ status: string }>(FINISH, id, back, { op: 'op-finish-1' })
      .catch(() => ({ status: 'refused' }));
    assert.equal(said.status, point === 'in_force' ? 'connected' : 'refused');
    assert.equal(x.auth.google.count.exchanges, 1);
    assert.equal((await x.view(id)).words, point === 'in_force' ? 'working' : 'not_finished');
    nothingOf(x, url, back);
    if (point !== 'in_force') {
      assert.deepEqual(x.keychain.bundle(id)?.slots, {});
      assert.equal((await x.signIn(id, x.auth.google, sam)).status, 'connected');
    }
  });
