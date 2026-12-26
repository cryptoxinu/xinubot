import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { AccountsAnswer, ConnectionView, JsonObject, OAuthStart, SignInAnswer } from '@xinu/proto';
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

const SECRET = 'the-secret-of-the-program';

const ENTRIES = {
  google: { client_id: GOOGLE_CLIENT, client_secret: SECRET },
  microsoft: { client_id: MICROSOFT_CLIENT },
};

/** The sign-ins of Google and Microsoft and the mailboxes behind them, on the internet of a test. */
export interface MailWorld {
  auth: Record<MailProvider, FakeAuth>;
  mails: FakeMail;
}
export function mailWorld(web: FixtureWeb): MailWorld {
  const auth = signInsOf(web);
  return { auth, mails: new FakeMail(web, systemClock, auth) };
}
/** Where people sign in at Google and at Microsoft, with the owner's own program at each. */
export function signInsOf(web: FixtureWeb): Record<MailProvider, FakeAuth> {
  const auth = {
    google: startAuth(web, systemClock, PROFILES.google),
    microsoft: startAuth(web, systemClock, PROFILES.microsoft),
  };
  auth.google.clients.set(GOOGLE_CLIENT, SECRET);
  auth.microsoft.clients.set(MICROSOFT_CLIENT, null);
  return auth;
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
  { auth }: Pick<MailWorld, 'auth'>,
  provider: MailProvider,
  person: Person,
  space = 'personal',
  /** More parts of the suite, for a test in which something stands in for them. */
  more: string[] = [],
): Promise<{ suite: string; mail: string }> {
  const { suite, part } = await connectPart(d, auth, provider, person, { space, part: 'mail', more });
  return { suite, mail: part };
}
/** One part of a suite, as the owner connects it on the phone. `writes`: it may be changed from here too. */
export async function connectPart(
  d: Pick<WholeDaemon, 'phone' | 'rows'>,
  auth: Record<MailProvider, FakeAuth>,
  provider: MailProvider,
  person: Person,
  o: { space: string; part: 'mail' | 'calendar' | 'contacts'; writes?: true; more?: string[] },
): Promise<{ suite: string; part: string }> {
  const { phone } = d;
  const service = `${provider}_${o.part}`;
  const view = async (id: string): Promise<ConnectionView> => {
    const { accounts } = (await phone.call('GET', '/accounts')) as unknown as AccountsAnswer;
    return accounts.find((a) => a.id === id) ?? assert.fail('the list has no such account');
  };
  const consent = async (id: string, use: JsonObject): Promise<void> => {
    const redirect = { kind: 'loopback', port: 49391 };
    const start = await phone.change('POST', `/accounts/${id}/oauth/start`, { redirect, ...use });
    const back = auth[provider].consent((start as unknown as OAuthStart).url, { as: person });
    const done = await phone.change('POST', `/accounts/${id}/oauth/finish`, back);
    assert.equal((done as unknown as SignInAnswer).status, 'connected', JSON.stringify(done));
  };
  // The daemon as it ships has their files too, for which nothing stands in here.
  const made = await phone.change('POST', '/accounts', {
    ...{ service: provider, space: o.space, parts: [service, ...(o.more ?? [])] },
  });
  const id = (made as unknown as AccountsAnswer).accounts[0]?.id ?? assert.fail('nothing was made');
  for (let n = 0; n < 20 && (await view(id)).next === 'guide'; n += 1) {
    for (const [entry, value] of Object.entries(ENTRIES[provider]))
      await phone.change('POST', `/secrets/connector.${id}`, { entry, value });
    await phone.change('POST', `/accounts/${id}/reauth`, { mode: 'check' });
  }
  await consent(id, {});
  const part = (await view(id)).parts?.find((p) => p.service === service)?.id;
  if (part === undefined) return assert.fail(`there is no ${service} in it`);
  const address = "SELECT 1 FROM accounts WHERE id = ? AND json_extract(config, '$.address') IS NOT NULL";
  await until('it knows whose it is', () => d.rows(address, part).length > 0);
  if (o.writes === true) await consent(part, { use: 'read_write' });
  return { suite: id, part };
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
