import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConnectionView } from '@xinu/proto';
import { connectionsStart, refused } from '../support/connections-start.ts';
import { sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { until } from '../support/model-lab.ts';

const partOf = (v: ConnectionView, name: string) => {
  const p = v.parts?.find((x) => x.name === name);
  if (p === undefined) assert.fail(`${name} is not there`);
  return p;
};

test('suite.one_consent: one entry, one consent for the parts that are on, one bundle', async (t) => {
  const x = await connectionsStart(t);
  const { services } = await x.list();
  const google = services.filter((s) => /google|mail|calendar/i.test(s.name) && s.id !== 'imap');
  assert.deepEqual(
    google.map((s) => [s.id, s.name, s.setup, s.minutes, s.place]),
    [['google', 'Google', 'once', 15, 'Google’s developer console']],
  );
  assert.deepEqual(
    google[0]?.parts?.map((p) => p.name),
    ['Mail', 'Calendar', 'Files'],
  );
  assert.ok(google[0]?.can?.reads.includes('your mail'));
  const v = await x.connect('google', x.auth.google, sam, { parts: ['google_mail', 'google_calendar'] });
  assert.deepEqual(
    [v.words, v.parts?.map((p) => p.words), v.canAdd],
    ['working', ['working', 'working'], ['google_files']],
  );
  assert.equal(x.auth.google.count.exchanges, 1);
  assert.deepEqual([...x.keychain.secrets.keys()], [`connector.${v.id}`]);
});

test('suite.unticked: a box that the owner left out is that part alone', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam, { untick: ['calendar.read'] });
  const calendar = partOf(v, 'Calendar');
  assert.deepEqual([calendar.words, calendar.reason], ['needs_you', 'more_access_needed']);
  assert.deepEqual([v.words, partOf(v, 'Mail').words], ['working', 'working']);
  // Allowed after all.
  await x.signIn(calendar.id, x.auth.google, sam);
  assert.equal(partOf(await x.view(v.id), 'Calendar').words, 'working');
  const none = await x.add('google', { space: 'work' });
  await assert.rejects(
    x.signIn(none.id, x.auth.google, samAtWork, { untick: ['mail.read', 'calendar.read', 'files.read'] }),
    refused('denied_by_owner'),
  );
  assert.deepEqual(x.keychain.bundle(none.id)?.slots ?? {}, {});
});

test('suite.repair_part: one part that is repaired while all is lost brings back the others, and never in name alone', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam, { untick: ['calendar.read'] });
  const calendar = partOf(v, 'Calendar');
  const words = async () => (await x.view(v.id)).parts?.map((p) => p.words);
  x.auth.google.end(sam);
  await assert.rejects(x.check(v.id));
  assert.deepEqual(await words(), ['needs_you', 'needs_you', 'needs_you']);
  const { url } = await x.open(calendar.id);
  assert.equal(
    new URL(url).searchParams
      .get('scope')
      ?.split(' ')
      .filter((s) => s.endsWith('.read')).length,
    3,
  );
  // The owner leaves out what worked before: that part waits, whatever the others do.
  await x.finish(calendar.id, x.auth.google.consent(url, { as: sam, untick: ['mail.read'] }));
  assert.deepEqual(await words(), ['needs_you', 'working', 'working']);
  assert.equal((await x.check(v.id)).status, 'connected');
  assert.deepEqual(await words(), ['needs_you', 'working', 'working']);
});

test('suite.scopes_omitted: a service that does not say what it gave is asked with one cheap read', async (t) => {
  const x = await connectionsStart(t);
  Object.assign(x.auth.google.profile, { tellsScopes: false });
  t.after(() => Object.assign(x.auth.google.profile, { tellsScopes: true }));
  const empty = { id: sam.id, email: sam.email };
  const v = await x.connect('google', x.auth.google, empty, { untick: ['files.read'] });
  assert.deepEqual(
    v.parts?.map((p) => [p.name, p.words, p.reason]),
    [
      ['Mail', 'working', undefined],
      ['Calendar', 'working', undefined],
      ['Files', 'needs_you', 'more_access_needed'],
    ],
  );
});

test('suite.add_part: one tap adds a part, the others go on, and a no changes nothing', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam, { parts: ['google_mail'] });
  const mail = partOf(v, 'Mail');
  await x.add('google_calendar', { suite: v.id });
  const calendar = partOf(await x.view(v.id), 'Calendar');
  assert.equal(partOf(await x.view(v.id), 'Mail').words, 'working');
  const { url } = await x.open(calendar.id);
  assert.match(new URL(url).searchParams.get('scope') ?? '', /mail\.read.*calendar\.read/);
  const no = x.auth.google.consent(url, { as: sam, refuse: 'access_denied' });
  await assert.rejects(x.finish(calendar.id, no), refused('denied_by_owner'));
  assert.deepEqual(
    [(await x.view(v.id)).words, partOf(await x.view(v.id), 'Mail').words],
    ['working', 'working'],
  );
  await x.route('POST /accounts/{id}/pause', { params: { id: mail.id } });
  await x.signIn(calendar.id, x.auth.google, sam);
  const after = await x.view(v.id);
  assert.deepEqual([partOf(after, 'Calendar').words, partOf(after, 'Mail').words], ['working', 'paused']);
});

test('suite.renew_once: three parts under load ask for one renewal', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  await x.clock.jump(2 * 60 * 60_000);
  const before = x.auth.google.count.renewals;
  const c = x.port('connections');
  const tokens = await Promise.all(
    [1, 2, 3].flatMap(() => (v.parts ?? []).map((p) => c.use(p.id, 'personal', (y) => y.token()))),
  );
  assert.equal(new Set(tokens).size, 1);
  assert.ok(x.auth.google.count.renewals - before <= 1);
});

test('suite.remove_part, suite.remove_last: a part goes alone, and the last one ends the access', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam, { parts: ['google_mail', 'google_calendar'] });
  const [mail, calendar] = [partOf(v, 'Mail'), partOf(v, 'Calendar')];
  await x.route('DELETE /accounts/{id}', { params: { id: calendar.id } });
  await until('the part is gone', () => x.row(calendar.id)['id'] === undefined);
  assert.equal(x.auth.google.count.revocations, 0);
  assert.notEqual(x.keychain.bundle(v.id), null);
  assert.deepEqual(
    [(await x.view(v.id)).words, (await x.view(v.id)).canAdd],
    ['working', ['google_calendar', 'google_files']],
  );
  await x.route('DELETE /accounts/{id}', { params: { id: mail.id } });
  await until('the suite is gone', () => x.row(v.id)['id'] === undefined);
  assert.equal(x.auth.google.alive(sam).length, 0);
  assert.equal(x.keychain.bundle(v.id), null);
  assert.deepEqual((await x.list()).accounts, []);
});

test('suite.pause: one part is paused while the others are read', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const [mail, calendar] = [partOf(v, 'Mail'), partOf(v, 'Calendar')];
  const c = x.port('connections');
  await x.route('POST /accounts/{id}/pause', { params: { id: mail.id } });
  await assert.rejects(c.use(mail.id, 'personal', (y) => y.token()));
  assert.ok(await c.use(calendar.id, 'personal', (y) => y.token()));
  await x.route('POST /accounts/{id}/pause', { params: { id: v.id } });
  await assert.rejects(c.use(calendar.id, 'personal', (y) => y.token()));
  await x.resume(v.id);
  const after = await x.view(v.id);
  assert.deepEqual(
    [after.words, partOf(after, 'Mail').words, partOf(after, 'Calendar').words],
    ['working', 'paused', 'working'],
  );
});

test('suite.notes: what only the first account of a service meets is said before that one', async (t) => {
  const x = await connectionsStart(t);
  const notes = async (id: string) => {
    const s = (await x.list()).services.find((one) => one.id === id);
    return [s?.note !== undefined, s?.workNote !== undefined];
  };
  assert.deepEqual(await notes('google'), [true, false]);
  assert.deepEqual(await notes('microsoft'), [false, true]);
  await x.connect('google', x.auth.google, sam);
  await x.connect('microsoft', x.auth.microsoft, sam);
  assert.deepEqual(await notes('google'), [false, false]);
  // An account at home says nothing about the administrator of a firm.
  assert.deepEqual(await notes('microsoft'), [false, true]);
  await x.connect('microsoft', x.auth.microsoft, samAtWork, { space: 'work' });
  assert.deepEqual(await notes('microsoft'), [false, false]);
});
