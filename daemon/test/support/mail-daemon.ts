import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { AccountsAnswer, ConnectionView, OAuthStart, SignInAnswer } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { registerConnectGuard } from '../../src/connections/registry.ts';
import { GOOGLE_CLIENT, MICROSOFT_CLIENT } from './connections-start.ts';
import { PROFILES, startAuth } from './fake-auth/profiles.ts';
import type { FakeAuth, Person } from './fake-auth/server.ts';
import { FakeMail, type MailProvider } from './fake-mail/index.ts';
import { type FixtureWeb, startFixtureWeb } from './fixture-web.ts';
import { until } from './model-lab.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

export const GOOGLE_SECRET = 'the-secret-of-the-program';

const ENTRIES = {
  google: { client_id: GOOGLE_CLIENT, client_secret: GOOGLE_SECRET },
  microsoft: { client_id: MICROSOFT_CLIENT },
};

/** The sign-ins of Google and Microsoft and the mailboxes behind them, on the internet of a test. */
export interface MailWorld {
  auth: Record<MailProvider, FakeAuth>;
  mails: FakeMail;
}
export function mailWorld(web: FixtureWeb): MailWorld {
  const auth = {
    google: startAuth(web, systemClock, PROFILES.google),
    microsoft: startAuth(web, systemClock, PROFILES.microsoft),
  };
  auth.google.clients.set(GOOGLE_CLIENT, GOOGLE_SECRET);
  auth.microsoft.clients.set(MICROSOFT_CLIENT, null);
  return { auth, mails: new FakeMail(web, systemClock, auth) };
}
/** For the `rules` of a daemon: that a backup was proven is a matter of other tests. */
export const mayConnect = (): void => registerConnectGuard('test', () => null);

/** What the owner does on the phone to connect their mail. Gives the ids of the suite and of its mail. */
export async function connectMail(
  d: WholeDaemon,
  world: MailWorld,
  provider: MailProvider,
  person: Person,
  space = 'personal',
  more: string[] = [],
): Promise<{ suite: string; mail: string }> {
  for (const name of ['connections', 'mail'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  return connectOn(d, world, provider, person, space, more);
}
/** The same at a daemon that is a program of its own, of which only the phone and the rows are seen. */
export async function connectOn(
  d: Pick<WholeDaemon, 'phone' | 'rows'>,
  { auth }: MailWorld,
  provider: MailProvider,
  person: Person,
  space = 'personal',
  /** More parts of the suite, for a test in which something stands in for them. */
  more: string[] = [],
): Promise<{ suite: string; mail: string }> {
  const { suite, part: mail } = await connectPart(d, auth[provider], `${provider}_mail`, person, space, more);
  const address = "SELECT 1 FROM accounts WHERE id = ? AND json_extract(config, '$.address') IS NOT NULL";
  await until('it knows whose mail it is', () => d.rows(address, mail).length > 0);
  return { suite, mail };
}
/** One part of a suite, from the guide to "Connected". Its other parts are left out unless `more` names them: nothing stands in for them here. */
export async function connectPart(
  { phone }: Pick<WholeDaemon, 'phone'>,
  auth: FakeAuth,
  service: `${MailProvider}_${'mail' | 'files'}`,
  person: Person,
  space: string,
  more: string[] = [],
): Promise<{ suite: string; part: string }> {
  const provider = service.startsWith('google') ? 'google' : 'microsoft';
  const view = async (id: string): Promise<ConnectionView> => {
    const { accounts } = (await phone.call('GET', '/accounts')) as unknown as AccountsAnswer;
    return accounts.find((a) => a.id === id) ?? assert.fail('the list has no such account');
  };
  const made = await phone.change('POST', '/accounts', {
    ...{ service: provider, space, parts: [service, ...more] },
  });
  const id = (made as unknown as AccountsAnswer).accounts[0]?.id ?? assert.fail('nothing was made');
  for (let n = 0; n < 20 && (await view(id)).next === 'guide'; n += 1) {
    for (const [entry, value] of Object.entries(ENTRIES[provider]))
      await phone.change('POST', `/secrets/connector.${id}`, { entry, value });
    await phone.change('POST', `/accounts/${id}/reauth`, { mode: 'check' });
  }
  await signInOn({ phone }, auth, id, person);
  const part = (await view(id)).parts?.find((p) => p.service === service)?.id;
  return part === undefined ? assert.fail(`there is no ${service} in it`) : { suite: id, part };
}
/** From the tap to "Connected". `more`: what this sign-in is for, where that is more than reading. */
export async function signInOn(
  { phone }: Pick<WholeDaemon, 'phone'>,
  auth: FakeAuth,
  id: string,
  person: Person,
  more: { use?: 'read_write' } = {},
): Promise<void> {
  const redirect = { kind: 'loopback', port: 49391 };
  const start = await phone.change('POST', `/accounts/${id}/oauth/start`, { redirect, ...more });
  const back = auth.consent((start as unknown as OAuthStart).url, { as: person });
  const done = await phone.change('POST', `/accounts/${id}/oauth/finish`, back);
  assert.equal((done as unknown as SignInAnswer).status, 'connected', JSON.stringify(done));
}

export interface MailDaemon extends MailWorld {
  d: WholeDaemon;
  web: FixtureWeb;
  connect(
    provider: MailProvider,
    person: Person,
    space?: string,
    more?: string[],
  ): Promise<{ suite: string; mail: string }>;
}
/** The daemon as it ships, with made-up people whose mail lies at a stand-in for Google and Microsoft. */
export async function mailDaemon(
  t: TestContext,
  turns: Turn[] | ((seen: Seen) => Turn | undefined),
  o: Omit<NonNullable<Parameters<typeof wholeDaemon>[2]>, 'web' | 'rules'> = {},
): Promise<MailDaemon> {
  const web = await startFixtureWeb(t);
  const world = mailWorld(web);
  const d = await wholeDaemon(t, turns, { ...o, web, rules: mayConnect });
  return { ...{ d, web, ...world }, connect: (...a) => connectMail(d, world, ...a) };
}
