import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { AccountsAnswer, ConnectionView, JsonObject, OAuthStart, SignInAnswer } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { registerConnectGuard } from '../../src/connections/registry.ts';
import { PROFILES, sam, startAuth } from './fake-auth/profiles.ts';
import type { FakeAuth, Person } from './fake-auth/server.ts';
import { FakeX } from './fake-x/index.ts';
import { type FixtureWeb, startFixtureWeb } from './fixture-web.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

/** The app of a made-up owner at X. */
export const X_CLIENT = 'made-up-client-id-of-xinu-0001';
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
export const calls = (operation: string, args: JsonObject = {}): Turn => ({
  events: [
    { tool_call: { name: 'tool_call', args: { op: 'call', name: 'x', operation, args } } },
    { stop: 'tool_calls' },
  ],
});

export interface XWorld {
  web: FixtureWeb;
  auth: FakeAuth;
  x: FakeX;
}
export async function xWorld(t: TestContext, internet?: FixtureWeb): Promise<XWorld> {
  const web = internet ?? (await startFixtureWeb(t));
  const auth = startAuth(web, systemClock, PROFILES.x);
  auth.clients.set(X_CLIENT, null);
  return { web, auth, x: new FakeX(web, systemClock, auth) };
}

export interface XDaemon extends XWorld {
  d: WholeDaemon;
  /** From "Connect" to "Connected", as the owner does it on the phone. Gives the id of the account. */
  connect(as?: Person, o?: { use?: 'read' | 'read_write'; space?: string }): Promise<string>;
  /** Signs in once more, to let it write too. */
  letWrite(id: string, as?: Person): Promise<void>;
  view(id: string): Promise<ConnectionView>;
  /** The bot does this one call, in a talk of its own. Gives what the model read of it. */
  call(operation: string, args?: JsonObject): Promise<string>;
  /** The bot does these one after the other in a talk of its own, and then says that it is done. */
  talk(turns: Turn[], words?: string): Promise<Talk>;
  /** What was booked for X, the oldest first. */
  booked(): { units: JsonObject; micro: number; estimated: boolean }[];
}

export interface Talk {
  thread: string;
  /** How its run rests. */
  state: string;
  /** What the model read of its calls. */
  heard: string;
}

/** The daemon as it ships, with a made-up person whose account lies at a stand-in for X. */
export async function xDaemon(
  t: TestContext,
  answers?: (seen: Seen) => Turn | undefined,
  {
    internet,
    rules,
    ...o
  }: Omit<NonNullable<Parameters<typeof wholeDaemon>[2]>, 'web'> & {
    /** The one that is there already, for a Chrome that has to know its certificate. */
    internet?: FixtureWeb;
  } = {},
): Promise<XDaemon> {
  const world = await xWorld(t, internet);
  const next: Turn[] = [];
  const heard: string[] = [];
  const script = (seen: Seen): Turn | undefined => {
    const own = answers?.(seen);
    if (own !== undefined) return own;
    const last = seen.blocks.at(-1);
    if (last?.type === 'tool_result') heard.push(JSON.stringify(last));
    return next.shift() ?? says('Done.');
  };
  const d = await wholeDaemon(t, script, {
    ...o,
    web: world.web,
    rules: () => {
      registerConnectGuard('test', () => null);
      rules?.();
    },
  });
  assert.equal(await d.host.need('x'), 'ready', d.lines.slice(-8).join(''));
  const talk = async (turns: Turn[], words = 'Look at X for me.'): Promise<Talk> => {
    // What a run that waits for the owner has left is not for this one.
    next.splice(0, next.length, ...turns, says('Done.'));
    const [before, thread] = [heard.length, await d.thread()];
    const state = await d.ask(thread, words);
    return { thread, state, heard: heard.slice(before).join('\n') };
  };
  return {
    ...{ ...world, d, talk },
    connect: (as = sam, w = {}) => connectX(d, world, as, w),
    letWrite: (id, as = sam) => signInX(d, world, as, id, { use: 'read_write' }),
    view: (id) => viewOf(d, id),
    async call(operation, args = {}) {
      const { heard: got } = await talk([calls(operation, args)]);
      return got || assert.fail(`nothing came back\n${d.lines.slice(-8).join('')}`);
    },
    booked: () =>
      d
        .rows("SELECT units, cost_micro, estimated FROM usage WHERE provider = 'x' ORDER BY rowid")
        .map((r) => ({
          units: JSON.parse(String(r['units'])) as JsonObject,
          ...{ micro: Number(r['cost_micro']), estimated: r['estimated'] === 1 },
        })),
  };
}

/** The page with X's prices was read so long ago that nobody believes it, and the owner enters their own on the phone. */
export async function ownPrices({ d }: Pick<XDaemon, 'd'>, units: JsonObject): Promise<void> {
  d.store.tx((t) =>
    t.prepare("UPDATE prices SET checked_at = 0 WHERE provider = 'x' AND source = 'catalogue'").run([]),
  );
  await d.phone.change('POST', '/prices', { entry: { kind: 'price', provider: 'x', model: 'api', units } });
}

export async function viewOf({ phone }: Pick<WholeDaemon, 'phone'>, id: string): Promise<ConnectionView> {
  const { accounts } = (await phone.call('GET', '/accounts')) as unknown as AccountsAnswer;
  return accounts.find((a) => a.id === id) ?? assert.fail('the list has no such account');
}
export async function signInX(
  { phone }: Pick<WholeDaemon, 'phone'>,
  { auth }: Pick<XWorld, 'auth'>,
  as: Person,
  id: string,
  more: JsonObject = {},
): Promise<void> {
  const redirect = { kind: 'loopback', port: 49391 };
  const start = await phone.change('POST', `/accounts/${id}/oauth/start`, { redirect, ...more });
  const back = auth.consent((start as unknown as OAuthStart).url, { as });
  const done = await phone.change('POST', `/accounts/${id}/oauth/finish`, back);
  assert.equal((done as unknown as SignInAnswer).status, 'connected', JSON.stringify(done));
}
export async function connectX(
  d: Pick<WholeDaemon, 'phone'>,
  world: Pick<XWorld, 'auth'>,
  as: Person,
  { use = 'read', space = 'personal' }: { use?: 'read' | 'read_write'; space?: string } = {},
): Promise<string> {
  const made = await d.phone.change('POST', '/accounts', { service: 'x', space });
  const id = (made as unknown as AccountsAnswer).accounts[0]?.id ?? assert.fail('nothing was made');
  for (let n = 0; n < 20 && (await viewOf(d, id)).next === 'guide'; n += 1) {
    await d.phone.change('POST', `/secrets/connector.${id}`, { entry: 'client_id', value: X_CLIENT });
    await d.phone.change('POST', `/accounts/${id}/reauth`, { mode: 'check' });
  }
  await signInX(d, world, as, id);
  if (use === 'read_write') await signInX(d, world, as, id, { use });
  return id;
}
