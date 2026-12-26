import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slackRequest } from '../../src/connections/guides/slack.ts';
import { registerConnection } from '../../src/connections/registry.ts';
import type { Engine } from '../../src/engine/engine.ts';
import type { Run } from '../../src/engine/types.ts';
import { waitEnd } from '../../src/engine/waits.ts';
import { GOOGLE_CLIENT, connectionsStart, over, refused } from '../support/connections-start.ts';
import { alex, sam, samAtWork } from '../support/fake-auth/profiles.ts';
import type { Person } from '../support/fake-auth/server.ts';

const EACH: [string, 'google' | 'microsoft' | 'slack' | 'mcpOpen' | 'mcpOwnApp', Person][] = [
  ['google', 'google', sam],
  ['microsoft', 'microsoft', sam],
  ['slack', 'slack', samAtWork],
  ['mcp_open', 'mcpOpen', sam],
  ['mcp_own_app', 'mcpOwnApp', sam],
];
for (const [service, profile, person] of EACH)
  test(`flow.${service}: start, consent, finish, proof and "working", and only the Keychain holds a token`, async (t) => {
    const x = await connectionsStart(t);
    const auth = x.auth[profile];
    if (service === 'mcp_own_app') auth.clients.set('own-1', null);
    const made = await x.add(service);
    assert.equal(made.words, 'not_finished');
    const setUp = { google: true, microsoft: true, slack: true, mcp_own_app: true }[service] ?? false;
    assert.equal(made.next, setUp ? 'guide' : 'sign_in');
    const client = {
      google: {
        client_id: '1234-abcd.apps.googleusercontent.com',
        client_secret: 'the-secret-of-the-program',
      },
      microsoft: { client_id: '00001111-aaaa-2222-bbbb-333344445555' },
      slack: { client_id: '1111.2222' },
      mcp_own_app: { client_id: 'own-1' },
    }[service];
    if (client !== undefined) await x.setUp(made.id, client);
    assert.equal((await x.view(made.id)).next, 'sign_in');

    const answer = await x.signIn(made.id, auth, person);
    assert.deepEqual(answer, { status: 'connected', proof: { account: person.email, item: person.newest } });
    const v = await x.view(made.id);
    assert.equal(v.words, 'working');
    assert.equal(v.reason, undefined);
    if (!service.startsWith('mcp')) assert.equal(v.label, person.email);
    assert.equal(auth.count.exchanges, 1);

    const { url } = await x.open(
      made.id,
      service.startsWith('mcp') ? { redirect: { kind: 'app_scheme' } } : {},
    );
    const all = x.written();
    for (const s of [...auth.secrets(), url, new URL(url).searchParams.get('state') ?? '-'])
      assert.ok(!all.includes(s), 'something outside the Keychain holds a secret of the sign-in');
    assert.ok(!all.includes(person.newest ?? ''), 'the newest item is written down');
    const access = Object.values(x.keychain.bundle(made.id)?.slots ?? {}).map((s) => s.tokens?.access);
    assert.equal(access.length, 1);
  });

test('flow.key: a pasted key is tried, and one that is refused is not kept', async (t) => {
  const x = await connectionsStart(t);
  x.keys.keys.set('good-key', sam);
  const { id, next } = await x.add('lists');
  assert.equal(next, 'key');
  await assert.rejects(x.check(id), refused('key_missing'));
  await x.enter(id, { key: 'bad-key' });
  await assert.rejects(x.check(id), refused('key_rejected'));
  assert.deepEqual(x.keychain.bundle(id), { slots: {} });
  assert.equal((await x.view(id)).words, 'not_finished');
  await x.enter(id, { key: ' good-key\n' });
  assert.deepEqual(await x.check(id), {
    ...{ status: 'connected', proof: { account: sam.email, item: sam.newest } },
  });
  assert.equal((await x.view(id)).words, 'working');
  // The old one stays in use when a new one is refused.
  await x.enter(id, { key: 'bad-key' });
  await assert.rejects(x.check(id), refused('key_rejected'));
  assert.equal((await x.view(id)).words, 'working');
  assert.deepEqual(x.keychain.bundle(id), { slots: { 1: { entries: { key: 'good-key' } } } });
  assert.ok(!x.written().includes('good-key'));
});

test('flow.replay: a code, a state and an answer work once, and a state is no choice', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('mcp_open');
  const { url, state } = await x.open(id, { redirect: { kind: 'app_scheme' } });
  const back = x.auth.mcpOpen.consent(url, { as: sam });
  await assert.rejects(x.finish(id, { choiceId: state, choice: 'keep' }), over);
  await assert.rejects(x.finish(id, { ...back, state: `${state}x` }), over);
  assert.equal((await x.finish(id, back)).status, 'connected');
  const before = x.row(id);
  await assert.rejects(x.finish(id, back), over);
  assert.deepEqual(x.row(id), before);
  assert.equal(x.auth.mcpOpen.count.exchanges, 1);
});

test('flow.cancel, flow.expired: a no, and an answer after ten minutes, store nothing', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('mcp_open');
  const first = await x.open(id, { redirect: { kind: 'app_scheme' } });
  const no = x.auth.mcpOpen.consent(first.url, { as: sam, refuse: 'access_denied' });
  await assert.rejects(x.finish(id, no), refused('denied_by_owner'));
  const second = await x.open(id, { redirect: { kind: 'app_scheme' } });
  assert.deepEqual(
    (await x.view(id)).deadlines.map((d) => d.kind),
    ['consent'],
  );
  const late = x.auth.mcpOpen.consent(second.url, { as: sam });
  await x.clock.advance(11 * 60_000);
  await assert.rejects(x.finish(id, late), over);
  const v = await x.view(id);
  assert.deepEqual([v.words, v.deadlines], ['not_finished', []]);
  assert.equal(x.auth.mcpOpen.count.exchanges, 0);
  assert.equal(x.keychain.bundle(id), null);
});

test('flow.iss: a wrong issuer is refused before the code is used, a missing one only where it was announced', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('mcp_open');
  for (const iss of ['https://evil.example.com', undefined]) {
    const { url } = await x.open(id, { redirect: { kind: 'app_scheme' } });
    const back: { state: string; iss?: string } = x.auth.mcpOpen.consent(url, { as: sam });
    delete back.iss;
    await assert.rejects(
      x.finish(id, { ...back, ...(iss === undefined ? {} : { iss }) }),
      refused('issuer_changed'),
    );
  }
  assert.equal(x.auth.mcpOpen.count.exchanges, 0);
  // Microsoft does not announce one, and none came in `flow.microsoft`.
});

test('flow.loopback_busy: the port that the app holds stands in the address, and another one is refused', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.connect('google', x.auth.google, sam);
  const { url } = await x.open(id, { redirect: { kind: 'loopback', port: 51873 } });
  assert.equal(new URL(url).searchParams.get('redirect_uri'), 'http://127.0.0.1:51873');
  await assert.rejects(x.open(id, { redirect: { kind: 'loopback', port: 8080 } }));
  await assert.rejects(x.open(id, { redirect: { kind: 'app_scheme' } }));
});

test('flow.admin: an administrator who has to allow it first gives that reason and one card at most', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const { id } = await x.connect('microsoft', x.auth.microsoft, samAtWork, { space: 'work' });
  const made = await x.add('microsoft', { space: 'work' });
  for (let i = 0; i < 2; i += 1) {
    const { url } = await x.open(made.id);
    const no = x.auth.microsoft.consent(url, { as: alex, refuse: 'access_denied AADSTS90094' });
    await assert.rejects(x.finish(made.id, no), refused('admin_must_approve'));
  }
  assert.equal((await x.view(made.id)).reason, 'admin_must_approve');
  assert.equal((await x.view(id)).words, 'working');
  assert.deepEqual(x.cards('sign_in'), []);
});

test('flow.admin: a consent that is refused for one part connects without it', async (t) => {
  const x = await connectionsStart(t);
  await x.connect('microsoft', x.auth.microsoft, sam);
  const all = await x.add('microsoft', { space: 'work' });
  const refusal = x.auth.microsoft.consent((await x.open(all.id)).url, {
    as: samAtWork,
    refuse: 'AADSTS90094',
  });
  await assert.rejects(x.finish(all.id, refusal), refused('admin_must_approve'));
  const calendar = all.parts?.find((p) => p.name === 'Calendar')?.id ?? '';
  await x.route('DELETE /accounts/{id}', { params: { id: calendar } });
  assert.equal((await x.signIn(all.id, x.auth.microsoft, samAtWork)).status, 'connected');
  const v = await x.view(all.id);
  assert.deepEqual(
    [v.words, v.parts?.map((p) => p.name), v.canAdd],
    ['working', ['Mail'], ['microsoft_calendar']],
  );
});

test('flow.more_access: writing is asked for one part, and the others keep what they have', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const mail = v.parts?.find((p) => p.name === 'Mail')?.id ?? '';
  x.port('connections').reportFailure(mail, 'more_access_needed');
  const part = (await x.view(v.id)).parts?.find((p) => p.id === mail);
  assert.deepEqual([part?.words, part?.reason], ['working', 'more_access_needed']);
  const { url } = await x.open(mail, { use: 'read_write' });
  const asked = new URL(url).searchParams.get('scope')?.split(' ') ?? [];
  assert.ok(
    asked.includes('mail.write') && asked.includes('calendar.read') && !asked.includes('calendar.write'),
  );
  await x.finish(mail, x.auth.google.consent(url, { as: sam }));
  assert.equal((await x.view(v.id)).parts?.find((p) => p.id === mail)?.reason, undefined);
  // It is not lost with the next sign-in, and no other part has got it.
  const next = new URL((await x.open(v.id)).url).searchParams.get('scope')?.split(' ') ?? [];
  assert.deepEqual(
    next.filter((s) => s.endsWith('.write')),
    ['mail.write'],
  );
});

test('flow.waits: what waits for one part goes on with that part, and not with another', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const [mail, calendar] = ['Mail', 'Calendar'].map((n) => v.parts?.find((p) => p.name === n)?.id ?? '');
  const run = { id: `run_${'0'.repeat(26)}`, threadId: `thr_${'0'.repeat(26)}`, inputSeq: 0 } as Run;
  const ends = (): unknown[] =>
    [mail, calendar, v.id].map((ref = '') =>
      x.read((r) => waitEnd({ clock: x.clock } as Engine, r, run, { needs: 'sign_in', ref, until: null })),
    );
  assert.deepEqual(ends(), ['answer', 'answer', 'answer']);
  // The calendar may not do what somebody wants of it. That is nothing to the mail.
  x.port('connections').reportFailure(calendar ?? '', 'more_access_needed');
  assert.deepEqual(ends(), ['answer', null, 'answer']);
  // The sign-in as a whole is over, whichever part found it out.
  x.port('connections').reportFailure(calendar ?? '', 'expired');
  assert.deepEqual(ends(), [null, null, null]);
  await x.signIn(v.id, x.auth.google, sam);
  assert.deepEqual([ends()[0], ends()[2]], ['answer', 'answer']);
  const { url } = await x.open(calendar ?? '', { use: 'read_write' });
  await x.finish(calendar ?? '', x.auth.google.consent(url, { as: sam }));
  assert.deepEqual(ends(), ['answer', 'answer', 'answer']);
});

test('flow.more_access: writing that the owner left out is not said to be allowed, and changes nothing', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const mail = v.parts?.find((p) => p.name === 'Mail')?.id ?? '';
  const before = x.keychain.bundle(v.id);
  const { url } = await x.open(mail, { use: 'read_write' });
  const without = x.auth.google.consent(url, { as: sam, untick: ['mail.write'] });
  await assert.rejects(x.finish(mail, without), refused('more_access_needed'));
  assert.deepEqual(x.keychain.bundle(v.id), before);
  assert.deepEqual([(await x.view(v.id)).words, (await x.check(v.id)).status], ['working', 'connected']);

  // Allowed once and left out when all of it is signed in again: that part goes on reading, and asks when it writes.
  await x.finish(mail, x.auth.google.consent((await x.open(mail, { use: 'read_write' })).url, { as: sam }));
  x.auth.google.end(sam);
  await assert.rejects(x.check(v.id));
  await x.signIn(v.id, x.auth.google, sam, { untick: ['mail.write'] });
  const part = (await x.view(v.id)).parts?.find((p) => p.id === mail);
  assert.deepEqual([part?.words, part?.reason], ['working', undefined]);
  assert.ok(!new URL((await x.open(v.id)).url).searchParams.get('scope')?.includes('mail.write'));
});

test('flow.which_account: a browser that is signed in as somebody else asks who it is, and a repair names its own', async (t) => {
  const x = await connectionsStart(t);
  for (const service of ['google', 'microsoft'] as const) {
    const at = x.auth[service];
    at.browser = sam;
    const v = await x.connect(service, at, samAtWork, { space: 'work' });
    assert.equal(v.label, samAtWork.email);
    const again = new URL((await x.open(v.id)).url).searchParams;
    assert.equal(again.get('login_hint'), samAtWork.email);
    const other = await x.add(service, { space: 'personal' });
    assert.equal(new URL((await x.open(other.id)).url).searchParams.get('login_hint'), null);
  }
});

test('flow.window_closed: a page that leads nowhere ends the sign-in without a reason that nobody knows', async (t) => {
  const x = await connectionsStart(t);
  await x.connect('google', x.auth.google, sam);
  const { id } = await x.add('google', { space: 'work' });
  const { url, state } = await x.open(id);
  // Google shows this one on its own page, and the owner can only close the window.
  assert.throws(() => x.auth.google.consent(url, { as: samAtWork, refuse: 'admin_policy_enforced' }));
  await assert.rejects(x.finish(id, { state, error: 'closed' }), over);
  const v = await x.view(id);
  assert.deepEqual([v.words, v.reason, v.deadlines], ['not_finished', undefined, []]);
  // Or they say what the page said.
  const second = await x.open(id);
  await assert.rejects(
    x.finish(id, { state: second.state, error: 'admin_consent_required' }),
    refused('admin_must_approve'),
  );
  assert.equal((await x.view(id)).reason, 'admin_must_approve');
});

test('flow.half, flow.app_closed: what nobody finished says so, goes on, and is gone after seven days', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('lists');
  await x.enter(id, { key: 'typed' });
  await x.restart();
  assert.deepEqual([(await x.view(id)).words, (await x.view(id)).next], ['not_finished', 'key']);
  await x.clock.jump(7 * 24 * 60 * 60_000 + 60_000);
  await x.port('connections').tidy();
  assert.deepEqual((await x.list()).accounts, []);
  assert.equal(x.keychain.bundle(id), null);
});

test('flow.one_try: a second start goes on with the try that nobody finished, one for each service and space', async (t) => {
  const x = await connectionsStart(t);
  const first = await x.add('google');
  assert.equal(first.next, 'guide');
  const work = await x.add('google', { space: 'work' });
  const again = await x.add('google', { parts: ['google_mail'], label: 'Post' });
  assert.deepEqual([again.id, again.next, again.label], [first.id, 'guide', 'Post']);
  assert.deepEqual(
    again.parts?.map((p) => p.name),
    ['Mail'],
  );
  const mail = again.parts?.[0]?.id;
  const whole = await x.add('google');
  assert.deepEqual([whole.id, whole.parts?.length, whole.parts?.[0]?.id], [first.id, 3, mail]);
  assert.deepEqual((await x.list()).accounts.map((v) => v.id).sort(), [first.id, work.id].sort());

  // Google was set up for the other one meanwhile, so this one needs no guide any more.
  const client = { client_id: GOOGLE_CLIENT, client_secret: 'the-secret-of-the-program' };
  await x.setUp(work.id, client);
  await x.signIn(work.id, x.auth.google, samAtWork);
  assert.equal((await x.add('google')).next, 'sign_in');
  await x.signIn(first.id, x.auth.google, sam);
  // What works is no try: a second account of the same service is a row of its own.
  assert.notEqual((await x.add('google')).id, first.id);
});

test('flow.one_try: a try leaves a week after somebody last went on with it, and not in part', async (t) => {
  const DAY = 24 * 60 * 60_000;
  const x = await connectionsStart(t);
  const tidied = async (): Promise<string[]> => {
    await x.port('connections').tidy();
    return (await x.list()).accounts.map((v) => v.id);
  };
  const google = await x.add('google');
  const lists = await x.add('lists');
  await x.clock.jump(5 * DAY);
  await x.add('google');
  await x.enter(lists.id, { key: 'typed' });
  await x.clock.jump(5 * DAY);
  assert.deepEqual((await tidied()).sort(), [google.id, lists.id].sort());
  assert.equal((await x.view(google.id)).parts?.length, 3);
  await x.clock.jump(2 * DAY + 60_000);
  assert.deepEqual(await tidied(), []);
});

test('flow.unknown_space: nothing is begun for a space that is not there', async (t) => {
  const x = await connectionsStart(t);
  await assert.rejects(x.add('lists', { space: 'nowhere' }));
  assert.deepEqual((await x.list()).accounts, []);
});

test('flow.two_devices: the later start wins, the first finish wins, and the other device is told', async (t) => {
  const x = await connectionsStart(t);
  const mac = x.device('The Mac');
  const { id } = await x.add('mcp_open');
  const app = { redirect: { kind: 'app_scheme' } };
  const first = await x.open(id, app);
  const second = await x.open(id, app, mac);
  const back = x.auth.mcpOpen.consent(first.url, { as: sam });
  await assert.rejects(x.finish(id, back), over);
  const { rev, on } = await x.view(id);
  assert.equal(on, 'A device');
  const before = x.events('connection.changed').length;
  assert.equal(
    (await x.finish(id, x.auth.mcpOpen.consent(second.url, { as: sam }), mac)).status,
    'connected',
  );
  const v = await x.view(id);
  assert.ok(v.rev > rev);
  assert.ok(x.events('connection.changed').length > before);
  assert.equal(v.on, 'A device');
  assert.equal((await x.list(mac)).accounts[0]?.on, undefined);
});

test('flow.more_access: a service that stands alone is asked what it gave, and writing is never taken for granted', async (t) => {
  const x = await connectionsStart(t, {
    more: () =>
      // One that forgot to look: `check:descriptors` names it, and here it can read and no more.
      registerConnection({
        ...{ id: 'silent', name: 'Silent', group: 'other', accountKind: 'mcp', route: 'built_in' },
        ...{ signIn: 'oauth', redirect: 'loopback', registration: 'slack' },
        ...{ can: { reads: ['your notes'], asks: [] } },
        oauth: () => slackRequest(['channels:history']),
        proof: () => Promise.resolve({ account: 'x', item: 'x' }),
        health: () => Promise.resolve(null),
      }),
  });
  const at = x.auth.slack;
  const useOf = (id: string): unknown =>
    (JSON.parse(String(x.row(id)['config'])) as { connection: { use?: string } }).connection.use;
  const signIn = async (id: string, use: string, untick: string[] = []) => {
    const { url } = await x.open(id, { use });
    return x.finish(id, at.consent(url, { as: sam, untick }));
  };
  const v = await x.connect('slack', at, sam);
  await assert.rejects(signIn(v.id, 'read_write', ['chat:write']), refused('more_access_needed'));
  assert.equal(useOf(v.id), undefined);
  assert.equal((await signIn(v.id, 'read_write')).status, 'connected');
  assert.equal(useOf(v.id), 'read_write');

  const { id } = await x.add('silent');
  await x.setUp(id, { client_id: '1111.2222' });
  await assert.rejects(signIn(id, 'read_write'), refused('more_access_needed'));
  assert.equal((await signIn(id, 'read')).status, 'connected');
});
