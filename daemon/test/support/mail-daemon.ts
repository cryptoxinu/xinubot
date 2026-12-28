import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type {
  AccountsAnswer,
  CardRecord,
  ConnectionView,
  DraftCard,
  JsonObject,
  OAuthStart,
  PrepareAnswer,
  SignInAnswer,
} from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { systemClock } from '../../src/clock.ts';
import { registerConnectGuard } from '../../src/connections/registry.ts';
import { type MailSwitch, mailKey } from '../../src/policy/mail-items.ts';
import { GOOGLE_CLIENT, MICROSOFT_CLIENT } from './connections-start.ts';
import { PROFILES, startAuth } from './fake-auth/profiles.ts';
import type { FakeAuth, Person } from './fake-auth/server.ts';
import { FakeMail, type MailProvider } from './fake-mail/index.ts';
import { PUBLIC } from './fake-network.ts';
import { type FixtureWeb, startFixtureWeb } from './fixture-web.ts';
import { until } from './model-lab.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

export const GOOGLE_SECRET = 'the-secret-of-the-program';

const REDIRECT = { kind: 'loopback', port: 49391 };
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
  const auth = signInsOf(web);
  return { auth, mails: new FakeMail(web, systemClock, auth) };
}
/** Where people sign in at Google and at Microsoft, with the owner's own program at each. */
export function signInsOf(web: FixtureWeb): Record<MailProvider, FakeAuth> {
  const auth = {
    google: startAuth(web, systemClock, PROFILES.google),
    microsoft: startAuth(web, systemClock, PROFILES.microsoft),
  };
  auth.google.clients.set(GOOGLE_CLIENT, GOOGLE_SECRET);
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
  const { suite, part: mail } = await connectPart(d, auth[provider], `${provider}_mail`, person, space, more);
  await knowsWhose(d, mail);
  return { suite, mail };
}
/** Until this part of a suite has asked its service whose it is. */
export function knowsWhose(d: Pick<WholeDaemon, 'rows'>, part: string): Promise<void> {
  const address = "SELECT 1 FROM accounts WHERE id = ? AND json_extract(config, '$.address') IS NOT NULL";
  return until('it knows whose it is', () => d.rows(address, part).length > 0);
}
/**
 * One part of a suite, from the guide to "Connected". Its other parts are left out unless `more` names them: nothing stands
 * in for them here.
 */
export async function connectPart(
  { phone }: Pick<WholeDaemon, 'phone'>,
  auth: FakeAuth,
  service: `${MailProvider}_${'mail' | 'files' | 'calendar' | 'contacts'}`,
  person: Person,
  space: string,
  more: string[] = [],
): Promise<{ suite: string; part: string }> {
  const provider = service.startsWith('google') ? 'google' : 'microsoft';
  const made = await phone.change('POST', '/accounts', {
    ...{ service: provider, space, parts: [service, ...more] },
  });
  const id = (made as unknown as AccountsAnswer).accounts[0]?.id ?? assert.fail('nothing was made');
  await setUp({ phone }, provider, id);
  await signIn({ phone }, auth, person, id);
  const part = (await viewOf({ phone }, id)).parts?.find((p) => p.service === service)?.id;
  return part === undefined ? assert.fail(`there is no ${service} in it`) : { suite: id, part };
}

const viewOf = async ({ phone }: Pick<WholeDaemon, 'phone'>, id: string): Promise<ConnectionView> => {
  const { accounts } = (await phone.call('GET', '/accounts')) as unknown as AccountsAnswer;
  return accounts.find((a) => a.id === id) ?? assert.fail('the list has no such account');
};
/** The steps before the first sign-in, as far as there are any: what the owner copies from the page of the provider. */
export async function setUp(
  { phone }: Pick<WholeDaemon, 'phone'>,
  provider: MailProvider,
  id: string,
): Promise<void> {
  for (let n = 0; n < 20 && (await viewOf({ phone }, id)).next === 'guide'; n += 1) {
    for (const [entry, value] of Object.entries(ENTRIES[provider]))
      await phone.change('POST', `/secrets/connector.${id}`, { entry, value });
    await phone.change('POST', `/accounts/${id}/reauth`, { mode: 'check' });
  }
}

/** From the tap to "Connected". `more`: what this sign-in is for, where that is more than reading. */
export async function signIn(
  { phone }: Pick<WholeDaemon, 'phone'>,
  auth: FakeAuth,
  as: Person,
  id: string,
  more: JsonObject = {},
): Promise<void> {
  const start = await phone.change('POST', `/accounts/${id}/oauth/start`, { redirect: REDIRECT, ...more });
  const back = auth.consent((start as unknown as OAuthStart).url, { as });
  const done = await phone.change('POST', `/accounts/${id}/oauth/finish`, back);
  assert.equal((done as unknown as SignInAnswer).status, 'connected', JSON.stringify(done));
}
/** What the owner is asked to sign. A switch of a mail account is there once its address is read, a moment after a sign-in. */
export async function askedOnceRead(phone: WholeDaemon['phone'], items: JsonObject[]): Promise<JsonObject> {
  for (const end = performance.now() + 30_000; ; await wait(50))
    try {
      return await phone.change('POST', '/policy/pending', { items });
    } catch (e) {
      if (!/is not read yet/.test(String(e)) || performance.now() > end) throw e;
    }
}
/** The owner signs that mail may leave from this account, or that new mail in it may start work, or takes that back. */
export async function switchMail(
  { phone }: Pick<WholeDaemon, 'phone'>,
  mail: string,
  of: MailSwitch,
  isOn = true,
): Promise<void> {
  const items = [{ kind: 'thing_setting', key: mailKey(mail, of), value: isOn ? true : null }];
  const { pendingId = '', diffDigest = '', policyVersion = 0 } = await askedOnceRead(phone, items);
  const authority = phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await phone.change('POST', '/policy/confirm', { authority: { ...authority } });
}
/** All that lets this mail account send and move: the one tap at the page of its provider, and the owner's switch. */
export async function allowMail(
  x: Pick<MailDaemon, 'd' | 'auth'>,
  provider: MailProvider,
  person: Person,
  mail: string,
): Promise<void> {
  await signIn(x.d, x.auth[provider], person, mail, { use: 'read_write' });
  await switchMail(x.d, mail, 'sends');
}

/** One tap on "Send": the phone prepares what stands in its editor, and signs what came back. */
export async function tapSend(
  d: WholeDaemon,
  { draftId, rev, target, text: shown }: Pick<DraftCard, 'draftId' | 'rev' | 'target' | 'text'>,
  text = shown,
): Promise<PrepareAnswer> {
  const answer = (await d.phone.change('POST', `/drafts/${draftId}/prepare`, {
    ...{ rev, text, target: target as unknown as JsonObject },
  })) as unknown as PrepareAnswer;
  const digestInput = canonicalJson({ ...answer.content });
  await d.approve({ ...answer, digestInput } as unknown as Parameters<WholeDaemon['approve']>[0]);
  return answer;
}
/** As the phone has it. A daemon in a process of its own holds the data, and nobody else can read them meanwhile. */
export async function draftOnPhone(
  { phone }: WholeDaemon,
  cardId: string,
  what: string,
  fits: (state: string) => boolean,
): Promise<void> {
  for (const end = performance.now() + 90_000; performance.now() < end; await wait(50)) {
    await phone.sync();
    const [card] = (phone.applied() as unknown as { payload: { card?: CardRecord } }[])
      .flatMap(({ payload: { card: c } }) => (c?.kind === 'draft' && c.id === cardId ? [c] : []))
      .slice(-1);
    if (card !== undefined && fits(card.body.state)) return;
  }
  assert.fail(`the phone never showed ${what}`);
}

const WAY = new URL('../isolation/support/way.ts', import.meta.url);
/** For `asProcess`: a daemon that is a program of its own has the same internet as the one of this test. `folder`: for a file. */
export function sameInternet(web: FixtureWeb, folder: string): NodeJS.ProcessEnv {
  const ca = join(folder, 'authority.pem');
  writeFileSync(ca, web.ca);
  const way = new URL(WAY);
  const beside = [...web.net.names].flatMap(([name, found]) => {
    const [address] = typeof found === 'function' ? found(1) : found;
    return [...web.net.places].flatMap(([place, here]) => {
      const [at, port] = place.split(':');
      // The names of the examples are known there. Every other one that lies at the site itself is told.
      const isTold = port !== undefined || !/(^|\.)example\.(com|org|net)$/.test(name);
      return at === address && isTold ? [[name, at, Number(port ?? 443), here]] : [];
    });
  });
  way.search = new URLSearchParams({
    ...{ port: String(web.net.places.get(PUBLIC.a)), address: PUBLIC.a, beside: JSON.stringify(beside) },
  }).toString();
  return { NODE_OPTIONS: `--import ${way.href}`, NODE_EXTRA_CA_CERTS: ca };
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
