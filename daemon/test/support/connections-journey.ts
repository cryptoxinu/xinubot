import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { AccountsAnswer, ConnectionView, JsonObject, OAuthStart, SignInAnswer } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { googleGuide } from '../../src/connections/guides/google.ts';
import { registerConnectGuard } from '../../src/connections/registry.ts';
import type { Connections } from '../../src/connections/service.ts';
import type { Tool } from '../../src/tools/types.ts';
import { GOOGLE_CLIENT } from './connections-start.ts';
import type { DaemonProcess } from './daemon-process.ts';
import { registerFakes } from './fake-connectors.ts';
import { FakeKeyService, PROFILES, startAuth } from './fake-auth/profiles.ts';
import type { FakeAuth } from './fake-auth/server.ts';
import { type FixtureWeb, startFixtureWeb } from './fixture-web.ts';
import type { ScriptedDevice } from './scripted-client.ts';
import type { Turn } from './scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

const CHILD = join(import.meta.dirname, 'connections-child.ts');
const SECRET = 'the-secret-of-the-program';
export const none = (): Promise<void> => Promise.resolve();
const redirect = { kind: 'loopback', port: 49391 };

/** The apps of a test do no more than this: the routes of the contract, with its places. */
export const app = (phone: ScriptedDevice) => ({
  list: async (query = '') =>
    (await phone.call('GET', `/accounts${query}`)) as unknown as AccountsAnswer & { choices?: unknown[] },
  async view(id: string): Promise<ConnectionView | undefined> {
    return (await this.list()).accounts.find((a) => a.id === id);
  },
  async add(service: string, space: string): Promise<ConnectionView> {
    const { accounts } = await phone.change('POST', '/accounts', { service, space });
    const [made] = accounts as unknown as ConnectionView[];
    if (made === undefined) throw new Error('nothing was made');
    return made;
  },
  check: (id: string) => phone.change('POST', `/accounts/${id}/reauth`, { mode: 'check' }),
  enter: (id: string, entry: string, value: string) =>
    phone.change('POST', `/secrets/connector.${id}`, { entry, value }),
  async setUp(id: string): Promise<void> {
    // Up to the step that asks for the file.
    for (const { kind } of googleGuide.steps) {
      if (kind === 'enter') break;
      await this.check(id);
    }
    await this.enter(id, 'client_id', GOOGLE_CLIENT);
    await this.enter(id, 'client_secret', SECRET);
    assert.deepEqual(await this.check(id), { status: 'ready' });
  },
  open: async (id: string) =>
    (await phone.change('POST', `/accounts/${id}/oauth/start`, { redirect })) as unknown as OAuthStart,
  finish: async (id: string, back: JsonObject) =>
    (await phone.change('POST', `/accounts/${id}/oauth/finish`, back)) as unknown as SignInAnswer,
});

export interface Journey {
  d: WholeDaemon;
  google: FakeAuth;
  keys: FakeKeyService;
  web: FixtureWeb;
  /** The same installation in a process that can be killed. */
  asProcess: (fault?: string) => Promise<DaemonProcess>;
}
/** The daemon as it ships, with the made-up services on an internet that the test plays. */
export async function journey(
  t: TestContext,
  turns: Turn[] = [],
  o: {
    tools?: (port: () => Connections) => Tool[];
    spaces?: string[];
    swap?: NonNullable<Parameters<typeof wholeDaemon>[2]>['swap'];
  } = {},
): Promise<Journey> {
  const web = await startFixtureWeb(t);
  const google = startAuth(web, systemClock, PROFILES.google);
  google.clients.set(GOOGLE_CLIENT, SECRET);
  const keys = new FakeKeyService(web);
  const made: { port?: Connections } = {};
  const port = (): Connections => made.port ?? assert.fail('the daemon is not wired yet');
  const d = await wholeDaemon(t, turns, {
    web,
    // The made-up services bring both suites, and a mail of their own.
    without: ['cloud-files', 'mail', 'calendar-contacts', 'slack'],
    tools: o.tools?.(port) ?? [],
    ...(o.spaces === undefined ? {} : { spaces: o.spaces }),
    ...(o.swap === undefined ? {} : { swap: o.swap }),
    rules() {
      registerFakes((q) => port().ask(q), { told: [], waits: { stop: none, catchUp: none, proof: none } });
      registerConnectGuard('test', () => null);
    },
  });
  made.port = d.host.port('connections');
  assert.equal(await d.host.need('connections'), 'ready', d.lines.slice(-8).join(''));
  const { names, places } = web.net;
  const XINU_WEB = JSON.stringify({ names: [...names], places: [...places], ca: web.ca });
  const asProcess = (fault?: string): Promise<DaemonProcess> => {
    d.phone.drop();
    return d.asProcess({ XINU_WEB, ...(fault === undefined ? {} : { XINU_FAULT: `${fault}:1` }) }, CHILD);
  };
  return { d, google, keys, web, asProcess };
}
