import assert from 'node:assert/strict';
import { test } from 'node:test';
import { googleGuide } from '../../src/connections/guides/google.ts';
import { microsoftGuide } from '../../src/connections/guides/microsoft.ts';
import { slackGuide, slackManifest } from '../../src/connections/guides/slack.ts';
import {
  type ConnectionsTest,
  GOOGLE_CLIENT,
  MICROSOFT_CLIENT,
  SLACK_CLIENT,
  connectionsStart,
  refused,
} from '../support/connections-start.ts';
import { sam, samAtWork } from '../support/fake-auth/profiles.ts';

const missing = async (x: ConnectionsTest, id: string): Promise<unknown> => (await x.check(id))['missing'];
const enteredOf = (x: ConnectionsTest, id: string): object => x.keychain.bundle(id)?.entered ?? {};

test('guide.google: each step is checked, and a kill between two of them goes on, also on the other device', async (t) => {
  const x = await connectionsStart(t);
  const mac = x.device('The Mac');
  const service = (await x.list()).services.find((s) => s.id === 'google');
  assert.deepEqual([service?.setup, service?.minutes], ['once', 15]);
  assert.match(service?.place ?? '', /Google/);
  assert.equal(service?.guide?.steps.length, 10);
  const { id, step, next } = await x.add('google');
  assert.deepEqual([step, next], [{ guide: 'google', n: 1, of: 10 }, 'guide']);
  for (let n = 1; n <= 8; n += 1) {
    const said = await x.check(id, n % 2 === 0 ? mac : x.phone);
    assert.deepEqual(said, { status: 'step', step: { guide: 'google', n: n + 1, of: 10 } });
    await x.restart();
    assert.equal((await x.view(id)).step?.n, n + 1);
  }
  // Without a file, with the file of something else, and with one that Google does not know.
  assert.match(String(await missing(x, id)), /Nothing was pasted/);
  await x.enter(id, { client_id: 'something else', client_secret: 'canary-secret' });
  assert.match(String(await missing(x, id)), /This is another file/);
  assert.deepEqual(enteredOf(x, id), {});
  await x.enter(id, { client_id: '99-gone.apps.googleusercontent.com', client_secret: 'canary-secret' });
  assert.match(String(await missing(x, id)), /does not know this file/);
  assert.deepEqual([(await x.view(id)).step?.n, enteredOf(x, id)], [9, {}]);
  await x.enter(id, { client_id: GOOGLE_CLIENT, client_secret: 'the-secret-of-the-program' });
  assert.deepEqual(await x.check(id, mac), { status: 'ready' });
  const v = await x.view(id);
  assert.deepEqual([v.step, v.next], [undefined, 'sign_in']);
  for (const secret of ['canary-secret', 'the-secret-of-the-program', GOOGLE_CLIENT])
    assert.ok(!x.written().includes(secret), secret);
  assert.equal((await x.signIn(id, x.auth.google, sam)).status, 'connected');
});

test('guide.microsoft: the ID is tried, and each refusal says what to change', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('microsoft');
  for (let n = 1; n <= 3; n += 1) await x.check(id);
  assert.equal((await x.view(id)).step?.n, 4);
  await x.enter(id, { client_id: 'Xinu Bot' });
  assert.match(String(await missing(x, id)), /five groups/);
  for (const [description, says] of [
    ['AADSTS700016: Application not found', /does not know this ID/],
    ['AADSTS7000218: The request body must contain client_secret', /Public client/],
    ['AADSTS50011: The redirect URI does not match', /http:\/\/localhost is missing/],
  ] as const) {
    x.auth.microsoft.refuses = { error: 'invalid_request', description };
    await x.enter(id, { client_id: MICROSOFT_CLIENT });
    assert.match(String(await missing(x, id)), says);
  }
  // Nobody answers: that is no fault of what was entered, and it stays.
  x.auth.microsoft.refuses = null;
  await x.enter(id, { client_id: MICROSOFT_CLIENT });
  x.auth.microsoft.down = true;
  await assert.rejects(x.check(id), refused('server_unreachable'));
  assert.notDeepEqual(enteredOf(x, id), {});
  x.auth.microsoft.down = false;
  assert.deepEqual(await x.check(id), { status: 'ready' });
});

test('guide.words: every step says what is seen, then what to press, by the names that stand on the page', () => {
  for (const { id, steps } of [googleGuide, microsoftGuide, slackGuide(['channels:history'])]) {
    // The first one brings the owner to a page, and one that names none goes on there.
    assert.equal(steps[0]?.kind === 'open' && steps[0].url !== undefined, true, id);
    for (const { kind, say } of steps) {
      if (kind !== 'enter' && kind !== 'check') assert.match(say, /\byou see\b/i, say);
      // The first thing to do comes after what is seen.
      const press = say.search(/\b(press|choose|write|copy|paste)\b/i);
      assert.ok(press > say.search(/\byou see\b|in your downloads|That was all/i), say);
      assert.ok((say.match(/\bpress\b/gi) ?? []).length <= 1, say);
      assert.doesNotMatch(say, /press (?!“)/i, say);
    }
  }
});

test('guide.slack: the workspace makes the app from one link that has everything in it', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('slack', { space: 'work' });
  const guide = (await x.list()).services.find((s) => s.id === 'slack')?.guide;
  const url = new URL(guide?.steps[0]?.url ?? '');
  assert.equal(url.searchParams.get('manifest_json'), slackManifest(['channels:history']));
  const manifest = JSON.parse(slackManifest([])) as { oauth_config: { redirect_urls: string[] } };
  assert.ok(manifest.oauth_config.redirect_urls.every((u) => new URL(u).hostname === 'localhost'));
  await x.check(id);
  await x.check(id);
  await x.enter(id, { client_id: '9999.9999' });
  assert.match(String(await missing(x, id)), /does not know this ID/);
  await x.enter(id, { client_id: SLACK_CLIENT });
  assert.deepEqual(await x.check(id), { status: 'ready' });
});

test('guide.slack_older: an app that was made before is told which addresses it needs', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('slack', { space: 'work' });
  const { redirect_urls: all } = (
    JSON.parse(slackManifest([])) as { oauth_config: { redirect_urls: string[] } }
  ).oauth_config;
  const says = slackGuide([]).steps.find((s) => s.kind === 'enter')?.say ?? '';
  assert.match(says, /made before.*“Redirect URLs”/);
  await x.check(id);
  await x.check(id);
  x.auth.slack.refuses = { error: 'bad_redirect_uri' };
  await x.enter(id, { client_id: SLACK_CLIENT });
  const wrong = String(await missing(x, id));
  for (const url of all) assert.ok(says.includes(url) && wrong.includes(url), url);
});

test('guide.tried_first: a sign-in that Slack would turn away on its own page is not begun, and the app says what to change', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('slack', { space: 'work' });
  await x.check(id);
  await x.check(id);
  await x.enter(id, { client_id: SLACK_CLIENT });
  assert.deepEqual(await x.check(id), { status: 'ready' });

  // Its addresses were taken out at Slack, or it is an app of the first versions.
  x.auth.slack.refuses = { error: 'bad_redirect_uri' };
  await assert.rejects(x.open(id), refused('client_not_accepted'));
  const v = await x.view(id);
  assert.deepEqual([v.next, v.step?.n, v.reason], ['guide', 3, 'client_not_accepted']);
  const { steps = [] } = (await x.list()).services.find((s) => s.id === 'slack')?.guide ?? {};
  assert.match(steps[2]?.say ?? '', /“Redirect URLs” must have http:\/\/localhost/);
  await x.enter(id, { client_id: SLACK_CLIENT });
  assert.match(String(await missing(x, id)), /does not lead back to Xinu Bot yet/);

  x.auth.slack.refuses = null;
  await x.enter(id, { client_id: SLACK_CLIENT });
  assert.deepEqual(await x.check(id), { status: 'ready' });
  // When nobody answers that question, the sign-in goes on.
  x.auth.slack.down = true;
  const { url } = await x.open(id);
  x.auth.slack.down = false;
  assert.match(url, /^https:\/\/slack\.com\/oauth/);
  assert.equal((await x.signIn(id, x.auth.slack, samAtWork)).status, 'connected');
});

test('guide.one_registration: a second account needs no guide, and a program that is gone starts one', async (t) => {
  const x = await connectionsStart(t);
  await x.connect('google', x.auth.google, sam);
  assert.equal((await x.list()).services.find((s) => s.id === 'google')?.setup, 'done');
  const work = await x.add('google', { space: 'work' });
  assert.deepEqual([work.next, work.step], ['sign_in', undefined]);
  assert.equal((await x.signIn(work.id, x.auth.google, samAtWork)).status, 'connected');
  // A workspace of Slack makes its own app each time.
  await x.connect('slack', x.auth.slack, samAtWork, { space: 'work' });
  assert.equal((await x.add('slack', { space: 'work' })).next, 'guide');

  for (const [error, reason] of [
    ['org_internal', 'setup_incomplete'],
    ['invalid_client', 'client_not_accepted'],
  ] as const) {
    x.auth.google.refuses = null;
    const { id } = await x.add('google');
    const { url } = await x.open(id);
    const back = x.auth.google.consent(url, { as: { ...sam, id: 'another', email: 'other@home.example' } });
    x.auth.google.refuses = { error };
    await assert.rejects(x.finish(id, back), refused(reason));
    const v = await x.view(id);
    assert.deepEqual([v.next, v.step?.n, v.reason], ['guide', 1, reason]);
    await x.route('DELETE /accounts/{id}', { params: { id } });
  }
});
