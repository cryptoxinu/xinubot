import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConnectionError } from '../../src/connections/oauth.ts';
import { type ConnectionsTest, connectionsStart, refused } from '../support/connections-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import type { FakeAuth } from '../support/fake-auth/server.ts';
import { until } from '../support/model-lab.ts';

// A sign-in that failed gives its access back. Many services end every access of a person at once then, and with it a
// connection that works.

/** Holds the next exchange of a code, and only that one. */
function holdExchange(at: FakeAuth): { isAsked: () => boolean; go: () => void } {
  const held = Promise.withResolvers<void>();
  let isAsked = false;
  at.beforeExchange = () => {
    at.beforeExchange = () => Promise.resolve();
    isAsked = true;
    return held.promise;
  };
  return { isAsked: () => isAsked, go: () => held.resolve() };
}
/** The connection works at the service, and its page says what may be left there. The log has a line and no secret. */
async function stillWorks(x: ConnectionsTest, id: string, at: FakeAuth, note: RegExp): Promise<void> {
  assert.equal((await x.check(id)).status, 'connected');
  const v = await x.view(id);
  assert.equal(v.words, 'working');
  assert.match([v.note, v.noteWhere].join('\n'), note);
  assert.equal(at.count.revocations, 0);
  const lines = x.f.lines.filter((l) => l.includes('connections.left_at_service'));
  assert.equal(lines.length, 1);
  const all = x.written();
  for (const s of at.secrets()) assert.ok(!all.includes(s), 'a secret of the sign-in is written down');
}
const AT_GOOGLE =
  /^An unfinished sign-in may still be listed at Google\. Ending it there can end this connection too\.\nOpen myaccount\.google\.com, .*\.$/;

test('give_back: a new try that is removed during the exchange leaves the other connection alone', async (t) => {
  const x = await connectionsStart(t);
  const at = x.auth.google;
  const mine = await x.connect('google', at, sam);
  assert.equal(mine.note, undefined);
  const late = await x.add('google', { space: 'work' });
  const held = holdExchange(at);
  const done = assert.rejects(x.signIn(late.id, at, sam));
  await until('the code is exchanged', held.isAsked);
  await x.route('DELETE /accounts/{id}', { params: { id: late.id } });
  await until('the row is gone', () => x.row(late.id)['id'] === undefined);
  held.go();
  await done;
  await stillWorks(x, mine.id, at, AT_GOOGLE);
  // It is said until a sign-in that was lost is repaired: by then the owner has ended it there.
  at.end(sam);
  await assert.rejects(x.check(mine.id));
  await x.signIn(mine.id, at, sam);
  assert.equal((await x.view(mine.id)).note, undefined);
});

test('give_back: a repair that ends after its account has moved leaves the moved connection alone', async (t) => {
  const x = await connectionsStart(t);
  const at = x.auth.google;
  const old = await x.connect('google', at, sam);
  const held = holdExchange(at);
  const done = assert.rejects(x.signIn(old.id, at, sam));
  await until('the code is exchanged', held.isAsked);
  const work = await x.add('google', { space: 'work' });
  const asked = await x.signIn(work.id, at, sam);
  assert.equal(asked.status, 'pending_identity');
  const { choiceId } = asked as { choiceId: string };
  assert.equal((await x.finish(work.id, { choiceId, choice: 'move' })).status, 'connected');
  held.go();
  await done;
  await stillWorks(x, work.id, at, AT_GOOGLE);
});

test('give_back: a service that does not say who it is keeps what it gave while a connection to it works', async (t) => {
  const x = await connectionsStart(t);
  const at = x.auth.slack;
  const mine = await x.connect('slack', at, sam);
  const second = await x.add('slack', { space: 'work' });
  await x.setUp(second.id, { client_id: '1111.2222' });
  at.silent = true;
  await assert.rejects(x.signIn(second.id, at, sam), refused('server_unreachable'));
  at.silent = false;
  await stillWorks(x, mine.id, at, /at Slack\. .*\nOpen your apps in Slack\.$/);
});

test('give_back: a service without names keeps it as well, and ends it when nothing there works', async (t) => {
  const x = await connectionsStart(t);
  const at = x.auth.mcpOpen;
  const { endsAll } = at.profile;
  at.profile.endsAll = true;
  t.after(() => void (at.profile.endsAll = endsAll));
  const no = (): Promise<void> => Promise.reject(new ConnectionError('server_unreachable'));
  const { id } = await x.add('mcp_open');
  const yes = x.waits.proof;
  x.waits.proof = no;
  await assert.rejects(x.signIn(id, at, sam), refused('server_unreachable'));
  assert.deepEqual([at.alive(sam).length, at.count.revocations], [0, 1]);
  at.count.revocations = 0;
  x.waits.proof = yes;
  await x.signIn(id, at, sam);
  x.waits.proof = no;
  await assert.rejects(x.signIn(id, at, sam), refused('server_unreachable'));
  x.waits.proof = yes;
  await stillWorks(x, id, at, /at Notes\. .*\nOpen its settings\.$/);
});

test('give_back: what may be left at the service is said for thirty days', async (t) => {
  const x = await connectionsStart(t);
  const at = x.auth.slack;
  const mine = await x.connect('slack', at, sam);
  at.silent = true;
  await assert.rejects(x.signIn(mine.id, at, sam));
  at.silent = false;
  x.clock.set(29 * 24 * 60 * 60_000);
  assert.notEqual((await x.view(mine.id)).note, undefined);
  x.clock.set(2 * 24 * 60 * 60_000);
  assert.equal((await x.view(mine.id)).note, undefined);
});
