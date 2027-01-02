import { googleGuide } from '../../src/connections/guides/google.ts';
import { microsoftGuide } from '../../src/connections/guides/microsoft.ts';
import { SLACK_LASTS_DAYS, slackGuide, slackRequest } from '../../src/connections/guides/slack.ts';
import { ConnectionError } from '../../src/connections/oauth.ts';
import * as registry from '../../src/connections/registry.ts';
import { googleSuite } from '../../src/connections/suites/google.ts';
import { microsoftSuite } from '../../src/connections/suites/microsoft.ts';
import type {
  Account,
  AskService,
  ConnectionDescriptor,
  Credentials,
  Suite,
  Use,
} from '../../src/connections/types.ts';
import { XinuError } from '../../src/errors.ts';
import { APP_CALLBACK, MCP } from './fake-auth/profiles.ts';

/** What the stand-ins of connectors were called for, in order. */
export interface Told {
  what: 'catch_up' | 'stop' | 'forget';
  service: string;
  account: string;
}

/** Held by a connector that ends something, catches up, or proves that it works. */
export interface Waits {
  stop: () => Promise<void>;
  catchUp: () => Promise<void>;
  proof: () => Promise<void>;
}

const reading = async (
  ask: AskService,
  c: Credentials,
  id: string,
  scope?: string,
): Promise<{ id: string; email: string; newest: string }> => {
  const { status, body } = await ask({
    url: `https://api.example.com/${id}${scope === undefined ? '' : `?scope=${scope}`}`,
    headers: { authorization: `Bearer ${await c.token()}` },
    ...(c.signal === undefined ? {} : { signal: c.signal }),
  });
  if (status === 401) throw new ConnectionError('expired');
  if (status === 403) throw new ConnectionError('more_access_needed');
  if (status !== 200) throw new ConnectionError('server_unreachable');
  return body as { id: string; email: string; newest: string };
};
const met = async (fn: () => Promise<unknown>): Promise<ConnectionError['reason'] | null> => {
  try {
    await fn();
    return null;
  } catch (e) {
    if (e instanceof ConnectionError) return e.reason;
    if (e instanceof XinuError) return 'server_unreachable';
    throw e;
  }
};
const slackScopes = (use: Use): string[] => [
  'channels:history',
  ...(use === 'read_write' ? ['chat:write'] : []),
];

/**
 * Services that nobody has, in every way in which one can be connected: both suites, one with a guide of its own, two of
 * a directory, and three that take a key. Each brings one descriptor and nothing else. `without`: those that this build
 * does not have. `mail: 'ships'`: the module that reads mail is there, and brings both suites and its own part of each.
 * `files: 'ships'` and `calendar: 'ships'`: the same for the files and for the calendars at both, and `slack: 'ships'` for Slack.
 */
export function registerFakes(
  ask: AskService,
  {
    told,
    waits,
    without = [],
    mail = 'made_up',
    files = 'made_up',
    calendar = 'made_up',
    slack = 'made_up',
  }: { told: Told[]; waits: Waits; without?: readonly string[] } & Partial<
    Record<'mail' | 'files' | 'calendar' | 'slack', 'made_up' | 'ships'>
  >,
): void {
  const { registerGuide } = registry;
  const registerConnection = (d: ConnectionDescriptor): void => {
    if (!without.includes(d.suite ?? d.id)) registry.registerConnection(d);
  };
  const registerSuite = (s: Suite): void => {
    if (!without.includes(s.id)) registry.registerSuite(s);
  };
  /** The parts that every descriptor of this test shares. */
  const common = (id: string, service: string, ask: AskService, scope?: string) =>
    ({
      route: 'built_in',
      proof: async (_a: Account, c: Credentials) => {
        await waits.proof();
        const { email, newest } = await reading(ask, c, id, scope);
        return { account: email, item: newest };
      },
      health: (_a: Account, c: Credentials) => met(() => reading(ask, c, id, scope)),
      async catchUp(a: Account) {
        told.push({ what: 'catch_up', service, account: a.id });
        await waits.catchUp();
      },
      async stop(a: Account) {
        told.push({ what: 'stop', service, account: a.id });
        await waits.stop();
      },
      forget(a: Account) {
        told.push({ what: 'forget', service, account: a.id });
        return Promise.resolve();
      },
    }) as const;
  const part = (
    suite: 'google' | 'microsoft',
    name: string,
    kind: string,
    ask: AskService,
  ): ConnectionDescriptor => {
    const [id, scope] = [`${suite}_${name.toLowerCase()}`, `${name.toLowerCase()}.read`];
    return {
      ...common(suite, id, ask, scope),
      ...{ id, name, suite, group: 'mail', accountKind: kind, signIn: 'oauth', redirect: 'loopback' },
      can: { reads: [`your ${name.toLowerCase()}`], asks: [`changes your ${name.toLowerCase()}`] },
      oauth: (_a, use) => ({
        scopes: [scope, ...(use === 'read_write' ? [`${name.toLowerCase()}.write`] : [])],
      }),
      async granted(_a, c, scopes, use) {
        const wanted = [scope, ...(use === 'read_write' ? [`${name.toLowerCase()}.write`] : [])];
        if (scopes !== null) return wanted.every((x) => scopes.includes(x)) ? 'yes' : 'no';
        const said = await met(() => reading(ask, c, suite, scope));
        return said === null ? 'yes' : said === 'more_access_needed' ? 'no' : 'unknown';
      },
    };
  };
  const ofMcp = (
    id: string,
    name: string,
    own: boolean,
    ask: AskService,
    at = own ? MCP.own : MCP.open,
  ): ConnectionDescriptor => ({
    ...common(id, id.replaceAll('-', '_'), ask),
    ...{
      id: id.replaceAll('-', '_'),
      name,
      group: 'files',
      accountKind: 'mcp',
      route: 'mcp',
      signIn: 'oauth',
    },
    ...{ redirect: 'app_scheme', can: { reads: ['your notes'], asks: ['changes a note'] } },
    ...{ removeBy: 'open its settings.', ...(own ? { registration: 'own_app' } : {}) },
    oauth: () => ({
      ...{ issuer: at, issAdvertised: true, appCallback: APP_CALLBACK, scopes: ['notes'] },
      ...{
        client: { kind: own ? ('own_app' as const) : ('dynamic' as const) },
        resource: 'https://notes.example.com',
      },
    }),
    // It has one scope for everything, and does not say which it gave.
    granted: (_a, _c, scopes) => Promise.resolve(scopes === null || scopes.includes('notes') ? 'yes' : 'no'),
    identity: () => Promise.resolve(null),
    async revoke(_a, c) {
      await ask({ url: `${at}/revoke`, form: { token: await c.token() } });
    },
  });
  const byKey = (
    ask: AskService,
    more: Partial<ConnectionDescriptor> & { id: string; name: string },
  ): ConnectionDescriptor => {
    const me = async (c: Credentials): Promise<{ id: string; email: string; newest: string }> => {
      const { status, body } = await ask({
        url: 'https://key.example.com/me',
        headers: {
          authorization: `Bearer ${c.entry(more.entries === undefined ? 'key' : 'password') ?? ''}`,
        },
        ...(c.signal === undefined ? {} : { signal: c.signal }),
      });
      if (status === 401) throw new ConnectionError('expired');
      if (status !== 200) throw new ConnectionError('server_unreachable');
      return body as { id: string; email: string; newest: string };
    };
    return {
      ...common('key', more.id, ask),
      ...{ group: 'chat', accountKind: 'mcp', signIn: 'key', keyPage: 'https://key.example.com/keys' },
      ...{ can: { reads: ['your lists'], asks: ['adds to a list'] }, removeBy: 'delete the key there.' },
      async identity(_a, c) {
        const { id, email } = await me(c);
        return { service: more.id, principal: id, shown: email };
      },
      proof: async (_a, c) => {
        const { email, newest } = await me(c);
        return { account: email, item: newest };
      },
      health: (_a, c) => met(() => me(c)),
      ...more,
    };
  };

  if (mail === 'made_up') {
    registerSuite(googleSuite(() => ask));
    registerSuite(microsoftSuite());
    registerGuide(googleGuide);
    registerGuide(microsoftGuide);
  }
  if (slack === 'made_up') registerGuide(slackGuide(['channels:history']));
  registerGuide({
    ...{ id: 'own_app', name: 'Own notes', ownedBy: 'organisation', serves: 'one_account' },
    ...{ minutes: 3, place: 'its settings' },
    steps: [
      { kind: 'enter', entry: 'client_id', secret: false, say: 'Paste the ID.' },
      { kind: 'check', run: 'registration', say: 'Looking.' },
    ],
  });
  for (const [suite, names] of [
    ['google', ['Mail', 'Calendar', 'Files']],
    ['microsoft', ['Mail', 'Calendar']],
  ] as const)
    for (const name of names)
      if ({ Mail: mail, Files: files, Calendar: calendar }[name] === 'made_up')
        registerConnection(part(suite, name, name === 'Mail' ? 'mail' : 'calendar', ask));
  if (slack === 'made_up')
    registerConnection({
      ...common('slack', 'slack', ask),
      ...{ id: 'slack', name: 'Slack', group: 'chat', accountKind: 'slack', signIn: 'oauth' },
      ...{ redirect: 'loopback', registration: 'slack', removeBy: 'open your apps in Slack.' },
      signInLasts: { days: SLACK_LASTS_DAYS, counted: 'from_last_renewal' },
      can: { reads: ['your channels'], asks: ['posts a message'] },
      oauth: (_a, use) => slackRequest(slackScopes(use)),
      granted: (_a, _c, scopes, use) =>
        Promise.resolve(slackScopes(use).every((s) => scopes?.includes(s) === true) ? 'yes' : 'no'),
      async identity(_a, c) {
        const { id, email } = await reading(ask, c, 'slack');
        return { service: 'slack', principal: id, shown: email };
      },
      async revoke(_a, c) {
        await ask({
          ...{ url: 'https://slack.com/api/auth.revoke', method: 'POST' },
          headers: { authorization: `Bearer ${await c.token()}` },
        });
      },
    });
  registerConnection(ofMcp('mcp-open', 'Notes', false, ask));
  registerConnection(ofMcp('mcp-own-app', 'Own notes', true, ask));
  registerConnection(byKey(ask, { id: 'lists', name: 'Lists' }));
  registerConnection(byKey(ask, { id: 'maker', name: 'A maker of models', group: 'models' }));
  registerConnection(
    byKey(ask, {
      ...{ id: 'imap', name: 'Other mail', group: 'mail', accountKind: 'mail' },
      entries: [
        { name: 'address', label: 'Address', secret: false },
        { name: 'password', label: 'App password', secret: true },
        { name: 'server', label: 'Server', secret: false, default: 'imap.example.com' },
      ],
      async identity(_a, c) {
        const login = c.entry('address') ?? '';
        await Promise.resolve();
        return { service: 'imap', tenant: c.entry('server') ?? '', principal: login, shown: login };
      },
    }),
  );
}
