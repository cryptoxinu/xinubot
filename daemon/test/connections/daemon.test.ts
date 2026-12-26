import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { AccountsAnswer, ConnectionView, JsonObject, OAuthStart, SignInAnswer } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { systemClock } from '../../src/clock.ts';
import { readBot } from '../../src/bots/bot-file.ts';
import { draftOfFiles } from '../../src/bots/file-proposals.ts';
import type { HomeFile } from '../../src/bots/home-repo.ts';
import { googleGuide } from '../../src/connections/guides/google.ts';
import { registerConnectGuard, sourceRef } from '../../src/connections/registry.ts';
import type { Connections } from '../../src/connections/service.ts';
import type { Host } from '../../src/host.ts';
import { draftOfSkill } from '../../src/skills/vouch.ts';
import { readTask } from '../../src/tasks/schema/check.ts';
import type { TaskJson, TaskRule } from '../../src/tasks/schema/types.ts';
import { filesOf, textOf as textOfTask } from '../../src/tasks/teach/files.ts';
import type { Tool } from '../../src/tools/types.ts';
import { GOOGLE_CLIENT } from '../support/connections-start.ts';
import type { DaemonProcess } from '../support/daemon-process.ts';
import { registerFakes } from '../support/fake-connectors.ts';
import { FakeKeyService, PROFILES, sam, samAtWork, startAuth } from '../support/fake-auth/profiles.ts';
import type { FakeAuth } from '../support/fake-auth/server.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { SAY_FIRST, itIsMine, letIn, notMe, pairAtHost, told } from '../support/strangers.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { filesIn, finds } from '../support/spellings.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const CHILD = join(import.meta.dirname, '../support/connections-child.ts');
const SECRET = 'the-secret-of-the-program';
const none = (): Promise<void> => Promise.resolve();
const redirect = { kind: 'loopback', port: 49391 };

/** The apps of a test do no more than this: the routes of the contract, with its places. */
const app = (phone: ScriptedDevice) => ({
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

/** A tool as a connector has one: it reads through the port, in the space of its run. */
const reads = (port: () => Connections, account: () => string): Tool => ({
  ...{ name: 'fixture_mail', description: 'Reads the newest mail.', load: 'always' },
  operations: {
    newest: {
      schema: { type: 'object', properties: {}, additionalProperties: false },
      ...{ effect: 'read', labels: { returnsUntrusted: true, readsPrivate: true } },
    },
  },
  async run(_op, _args, ctx) {
    const text = await port().use(account(), ctx.space, async (c) => {
      const url = 'https://api.example.com/google?scope=mail.read';
      const { body } = await port().ask({ url, headers: { authorization: `Bearer ${await c.token()}` } });
      return (body as { newest: string }).newest;
    });
    const labels = {
      ...{
        spaces: [ctx.space],
        private: true,
        untrusted: true,
        privateSources: [sourceRef(account(), 'inbox')],
      },
    };
    return { content: [{ type: 'text', text }], origin: 'untrusted', labels };
  },
});

/** Suggests texts of skills, or files by their paths, as a bot does that has learned something from what it read. */
const teaches = (host: () => Host, texts: Readonly<Record<string, string | HomeFile[]>>): Tool => ({
  ...{ name: 'fixture_teach', description: 'Suggests skills.', load: 'always' },
  operations: {
    suggest: {
      schema: {
        ...{ type: 'object', additionalProperties: false, required: ['names'] },
        properties: { names: { type: 'array', items: { type: 'string' } } },
      },
      ...{ effect: 'internal_write', labels: { returnsUntrusted: false, readsPrivate: false } },
    },
  },
  run(_op, args, ctx) {
    const { names } = args as { names: string[] };
    const parts = { home: host().port('homeRepo'), roster: host().port('roster') };
    const source = { bot: ctx.bot, runId: ctx.runId, threadId: ctx.threadId };
    const done = ctx.commit((t) => {
      for (const name of names) {
        const files = texts[name] ?? '';
        const all = typeof files === 'string' ? [{ path: skillAt(name), text: files }] : files;
        const kind = KINDS[(all[0]?.path ?? '').split('/').at(-1) ?? ''] ?? 'skill';
        const draft = kind === 'skill' ? draftOfSkill(t, parts, all) : draftOfFiles(t, parts, all);
        host()
          .port('proposals')
          .queue(t, { kind, origin: 'agent', tainted: true, source, ...draft });
      }
      return { content: [{ type: 'text', text: 'The owner is asked.' }], origin: 'system' };
    });
    return Promise.resolve(done);
  },
});
const KINDS: Partial<Record<string, 'soul' | 'home_edit'>> = { 'SOUL.md': 'soul', 'BOT.yaml': 'home_edit' };
const skillAt = (name: string): string => `bots/primary/skills/${name}/SKILL.md`;

const READ: Turn = {
  events: [{ tool_call: { name: 'fixture_mail', args: { op: 'newest' } } }, { stop: 'tool_calls' }],
};
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

interface Journey {
  d: WholeDaemon;
  google: FakeAuth;
  keys: FakeKeyService;
  /** The same installation in a process that can be killed. */
  asProcess: (fault?: string) => Promise<DaemonProcess>;
}
async function journey(
  t: TestContext,
  turns: Turn[] = [],
  account: () => string = () => '',
  more: Tool[] = [],
): Promise<Journey> {
  const web = await startFixtureWeb(t);
  const google = startAuth(web, systemClock, PROFILES.google);
  google.clients.set(GOOGLE_CLIENT, SECRET);
  const keys = new FakeKeyService(web);
  const made: { port?: Connections } = {};
  const port = (): Connections => made.port ?? assert.fail('the daemon is not wired yet');
  const d = await wholeDaemon(t, turns, {
    web,
    tools: turns.length === 0 ? [] : [reads(port, account), ...more],
    // The made-up services bring both suites themselves.
    without: ['cloud-files'],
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
  return { d, google, keys, asProcess };
}
/** What this installation wrote down, as it lies on the disk. */
const written = (d: WholeDaemon): string =>
  ['accounts', 'client_ops', 'events', 'cards', 'audit_log']
    .map((table) => JSON.stringify(d.rows(`SELECT * FROM ${table}`)))
    .join('') + d.lines.join('');

test('daemon.connections: a phone connects two kinds of service, a bot of that space reads, a pause needs a signature to end, and a removal is final', async (t) => {
  let mail = '';
  const { d, google, keys } = await journey(
    t,
    [READ, says('Dinner is on Friday.'), READ, says('I cannot read it here.')],
    () => mail,
  );
  const a = app(d.phone);
  assert.deepEqual((await a.list()).accounts, []);
  assert.ok((await a.list()).services.some((s) => s.id === 'google' && s.setup === 'once'));

  // Google: the set-up that comes once, and then one sign-in.
  const { id, next } = await a.add('google', 'personal');
  assert.equal(next, 'guide');
  await a.setUp(id);
  const { url } = await a.open(id);
  const said = await a.finish(id, google.consent(url, { as: sam }));
  assert.deepEqual(said, { status: 'connected', proof: { account: sam.email, item: sam.newest } });
  const v = await a.view(id);
  assert.deepEqual([v?.words, v?.label, v?.bots], ['working', sam.email, ['primary']]);
  mail = v?.parts?.[0]?.id ?? '';
  await d.phone.call('GET', `/accounts?choices=${mail}`);

  // The same for work, where nothing has to be set up any more.
  const work = await a.add('google', 'work');
  assert.equal(work.next, 'sign_in');
  const two = await a.open(work.id);
  await a.finish(work.id, google.consent(two.url, { as: samAtWork }));

  // A service that takes a key.
  keys.keys.set('a-pasted-key', sam);
  const lists = await a.add('lists', 'personal');
  await a.enter(lists.id, 'key', 'a-pasted-key');
  assert.equal((await a.check(lists.id))['status'], 'connected');

  // A bot reads in its own space, and there is nothing for it in another one.
  assert.equal(await d.ask(await d.thread(), 'What is new?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(d.script.seen.map(textOf).join(''), /Dinner on Friday/);
  mail = (await a.view(work.id))?.parts?.[0]?.id ?? '';
  assert.equal(await d.ask(await d.thread(), 'And at work?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.doesNotMatch(d.script.seen.map(textOf).join(''), /Minutes of Monday/);

  // One tap pauses. To go on takes the approval of the owner.
  await d.phone.change('POST', `/accounts/${id}/pause`);
  assert.equal((await a.view(id))?.words, 'paused');
  const key = `connection.${id}.paused`;
  const asked = await d.phone.change('POST', '/policy/pending', {
    items: [{ kind: 'thing_setting', key, value: false }],
  });
  const { pendingId = '', diffDigest = '', policyVersion = 0 } = asked;
  const body = { kind: 'policy' as const, pendingId, diffDigest, policyVersion };
  const wrong = { ...d.phone.own(body, d.phone.sign) };
  await assert.rejects(d.phone.change('POST', '/policy/confirm', { authority: wrong }));
  assert.equal((await a.view(id))?.words, 'paused');
  await d.phone.change('POST', '/policy/confirm', {
    authority: { ...d.phone.own(body) },
  });
  assert.equal((await a.view(id))?.words, 'working');

  await d.phone.change('DELETE', `/accounts/${id}`);
  await until('the access has ended', () => google.alive(sam).length === 0);
  await until('the row is gone', () => d.rows('SELECT id FROM accounts WHERE id = ?', id).length === 0);
  assert.equal(google.alive(samAtWork).length, 1);
  for (const secret of [...google.secrets(), 'a-pasted-key', sam.newest ?? ''])
    assert.ok(!written(d).includes(secret), secret);
});

test('daemon.connections_forgotten: after a removal the owner has everything forgotten that was read there, and nothing finds it again', async (t) => {
  let mail = '';
  const call = (name: string, args: JsonObject): Turn => ({
    events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
  });
  const search: Turn = {
    events: [
      { tool_call: { name: 'memory', args: { op: 'search', query: 'Where is dinner?' } } },
      { tool_call: { name: 'session_search', args: { op: 'search', query: 'dinner' } } },
      { stop: 'tool_calls' },
    ],
  };
  // The word that is looked for afterwards is one that no line about the date can hold.
  const save = { op: 'save', kind: 'fact', subject: 'Dinner', predicate: 'place', value: 'at the Pelican' };
  const turns = [
    ...[READ, call('memory', save), says('Dinner is at the Pelican.')],
    ...[search, says('It is at the Pelican.'), search, says('I do not know.')],
  ];
  const { d, google } = await journey(t, turns, () => mail);
  const a = app(d.phone);
  const { id } = await a.add('google', 'personal');
  await a.setUp(id);
  await a.finish(id, google.consent((await a.open(id)).url, { as: sam }));
  const parts = ((await a.view(id))?.parts ?? []).map((p) => p.id);
  mail = parts[0] ?? '';
  const ask = async (words: string): Promise<string> => {
    assert.equal(await d.ask(await d.thread(), words), 'succeeded', d.lines.slice(-8).join(''));
    return textOf(d.script.seen.at(-1));
  };
  const known = async (): Promise<string> =>
    JSON.stringify(await d.phone.call('GET', '/memory/search?space=personal&q=dinner'));
  assert.match(await ask('What is new?'), /Dinner on Friday/);
  // What a bot worked out from a mail is asked about first, and the owner says yes.
  const [asks] = d.rows("SELECT id FROM proposals WHERE state = 'open'");
  await d.phone.change('POST', `/proposals/${String(asks?.['id'])}/resolve`, { decision: 'accept' });
  assert.match(await ask('What do you know?'), /the Pelican/);
  assert.match(await known(), /the Pelican/);

  await d.phone.change('DELETE', `/accounts/${id}`);
  await until('the row is gone', () => d.rows('SELECT id FROM accounts WHERE id = ?', id).length === 0);
  assert.match(await known(), /the Pelican/, 'a removal alone forgets nothing');

  const refs = [id, ...parts].map((x) => `from:${x}`);
  await assert.rejects(d.phone.change('POST', '/memory/purge', { refs }), /invalid_argument|approval/);
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await d.host.port('purger').idle();
  assert.doesNotMatch(await known(), /Pelican|Dinner on/);
  const asked = await ask('What do you know now?');
  assert.doesNotMatch(asked, /Pelican|Dinner on/);
  for (const table of [
    'facts',
    'chunks',
    'messages',
    'recall_log',
    'events',
    'cards',
    'recall_fts',
    'messages_fts',
  ])
    assert.doesNotMatch(JSON.stringify(d.rows(`SELECT * FROM ${table}`)), /Pelican|Dinner on/, table);
});

test('daemon.connections_skills: a skill suggested from what was read there is forgotten with it; what the owner wrote or signed stays', async (t) => {
  const skill = (name: string, about: string, body: string, more = ''): string =>
    `---\nname: ${name}\ndescription: ${about}\nmetadata:\n  xinu-spaces: personal\n${more}---\n${body}`;
  const trips = skill('trips', 'Plans my trips.', 'By train.\n');
  const texts = {
    dinners: skill('dinners', 'Books a table at the Pelican.', 'Call the Pelican.\n'),
    menus: skill('menus', 'Reads the menu of the Heron.', 'Ask the Heron.\n'),
    trips: skill(
      'trips',
      'Plans my trips.',
      'By train.\nDine at the Pelican.\n',
      '  xinu-when: a trip to the Pelican\n',
    ),
    walks: skill('walks', 'Finds a walk.', 'Look at the map.\n'),
  };
  const suggest = (...names: string[]): Turn => ({
    events: [
      { tool_call: { name: 'fixture_teach', args: { op: 'suggest', names } } },
      { stop: 'tool_calls' },
    ],
  });
  const turns = [
    ...[READ, suggest('dinners', 'menus', 'trips'), says('I suggest three.')],
    ...[suggest('walks'), says('I suggest one.')],
  ];
  const made: { host?: Host } = {};
  const teach = teaches(() => made.host ?? assert.fail('the daemon is not there yet'), texts);
  let mail = '';
  const { d, google } = await journey(t, turns, () => mail, [teach]);
  made.host = d.host;
  assert.equal(await d.host.need('skills'), 'ready', d.lines.slice(-8).join(''));
  const a = app(d.phone);
  const { id } = await a.add('google', 'personal');
  await a.setUp(id);
  await a.finish(id, google.consent((await a.open(id)).url, { as: sam }));
  const parts = ((await a.view(id))?.parts ?? []).map((p) => p.id);
  mail = parts[0] ?? '';
  await d.phone.change('POST', '/home/file', { path: skillAt('trips'), text: trips, baseCommit: '' });

  for (const words of ['What is new?', 'Where can I walk?'])
    assert.equal(await d.ask(await d.thread(), words), 'succeeded', d.lines.slice(-8).join(''));
  for (const name of Object.keys(texts)) {
    const [p] = d.rows("SELECT id, diff FROM proposals WHERE state = 'open' AND target = ?", skillAt(name));
    const diffDigest = sha256Hex(String(p?.['diff']));
    const proposalId = String(p?.['id']);
    const yes = d.phone.own({ kind: 'proposal', proposalId, diffDigest, confirmReplace: false });
    const authority = yes as unknown as JsonObject;
    await d.phone.change('POST', `/proposals/${proposalId}/resolve`, {
      decision: 'accept',
      ...(name === 'menus' ? { authority } : {}),
    });
  }
  const now = (name: string): string | null => {
    const path = join(d.root, 'home', skillAt(name));
    return existsSync(path) ? readFileSync(path, 'utf8') : null;
  };
  const listed = async (): Promise<string[]> =>
    (await d.host.port('skills').listFor('primary', 'personal'))
      .filter((s) => s.name in texts)
      .map((s) => `${s.name}${s.trusted ? ', as my own words' : ''}`)
      .sort();
  for (const [name, text] of Object.entries(texts)) assert.equal(now(name), text);
  assert.deepEqual(await listed(), ['dinners', 'menus, as my own words', 'trips', 'walks']);

  await d.phone.change('DELETE', `/accounts/${id}`);
  await until('the row is gone', () => d.rows('SELECT id FROM accounts WHERE id = ?', id).length === 0);
  const refs = [id, ...parts].map((x) => `from:${x}`);
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await d.host.port('purger').idle();

  // It is in no older version either.
  assert.deepEqual([now('dinners'), now('menus')], [null, texts.menus]);
  assert.deepEqual([now('trips'), now('walks')], [trips, texts.walks]);
  for await (const { path, text } of d.host.port('homeRepo').versions())
    assert.doesNotMatch(text, /Pelican/, path);
  for (const table of ['proposals', 'client_ops', 'cards', 'events', 'messages', 'home_changes'])
    assert.doesNotMatch(JSON.stringify(d.rows(`SELECT * FROM ${table}`)), /Pelican/, table);
  const [first, second, ...others] = await listed();
  assert.deepEqual([first, second?.split(',')[0], others], ['menus, as my own words', 'trips', ['walks']]);
});

/** A task as its files are, with nothing in it but what a test gives it. */
const taskOf = (name: string, more: Partial<TaskJson>): TaskJson => ({
  ...{ v: 1, id: `tsk-${name.padEnd(26, '0')}`, name, title: name, when: `When I ask for ${name}.` },
  ...{ notFor: [], inputs: [], sources: [], steps: [], exact: false, rules: [] },
  ...{ result: { form: 'text' }, madeBy: 'owner', taughtAt: '2026-12-01T08:00:00.000Z', ...more },
});
const ruleOf = (id: string, words: string): TaskRule => ({
  ...{ id, words, from: { messageId: 'said-here', start: 0, end: words.length } },
});

test('daemon.connections_texts: what a bot is and does goes back to how it was without the account, stays readable, and no other chat keeps a copy', async (t) => {
  const load = (...names: string[]): Turn => ({
    events: [
      ...names.map((name) => ({
        tool_call: {
          name: 'tool_call',
          args: { op: 'call', name: 'skill', operation: 'load', args: { name } },
        },
      })),
      { stop: 'tool_calls' as const },
    ],
  });
  const names = ['soul', 'settings', 'dinners', 'trips', 'feast', 'lunch', 'travel'];
  const suggest: Turn = {
    events: [
      { tool_call: { name: 'fixture_teach', args: { op: 'suggest', names } } },
      { stop: 'tool_calls' },
    ],
  };
  const turns = [
    ...[READ, suggest, says('I suggest a few things.')],
    ...[load('dinners', 'trips'), says('This is how it is done.')],
    ...[load('walks'), says('Look at the map.')],
  ];
  const made: { host?: Host } = {};
  const texts: Record<string, string | HomeFile[]> = {};
  const teach = teaches(() => made.host ?? assert.fail('the daemon is not there yet'), texts);
  let mail = '';
  const { d, google } = await journey(t, turns, () => mail, [teach]);
  made.host = d.host;
  assert.equal(await d.host.need('skills'), 'ready', d.lines.slice(-8).join(''));
  const a = app(d.phone);
  const { id } = await a.add('google', 'personal');
  await a.setUp(id);
  await a.finish(id, google.consent((await a.open(id)).url, { as: sam }));
  const parts = ((await a.view(id))?.parts ?? []).map((p) => p.id);
  mail = parts[0] ?? '';

  const file = (path: string): string | null =>
    d.store.readTx((r) => d.host.port('homeRepo').view(r)?.read(path) ?? null);
  const writes = async (path: string, text: string): Promise<void> => {
    const baseCommit = d.store.readTx((r) => d.host.port('homeRepo').lastChange(r, path)?.commit ?? '');
    await d.phone.change('POST', '/home/file', { path, text, baseCommit });
  };
  const skill = (name: string, about: string, body: string): string =>
    `---\nname: ${name}\ndescription: ${about}\nmetadata:\n  xinu-spaces: personal\n---\n${body}`;
  const write = async (task: TaskJson): Promise<void> => {
    for (const { path, text } of filesOf('primary', task, 'personal')) await writes(path, text ?? '');
  };
  const [SOUL, BOT] = ['bots/primary/SOUL.md', 'bots/primary/BOT.yaml'];
  const [soul, bot] = [file(SOUL) ?? '', file(BOT) ?? ''];
  const trips = skill('trips', 'Plans my trips.', 'By train.\n');
  await writes(skillAt('trips'), trips);
  await writes(skillAt('walks'), skill('walks', 'Finds a walk.', 'Look at the map.\n'));
  const source = { id: 's1', label: 'Kestrel', route: 'by_hand' as const };
  const step = { n: 1, text: 'compare them', source: 's1', from: [] };
  const travel = taskOf('travel', {
    sources: [source],
    steps: [step],
    rules: [ruleOf('r1', 'Only by train.')],
  });
  await write(travel);

  const { role } = readBot(bot).file;
  const suggested = bot.replace(/^role: .*$/mu, 'role: Books tables at the Pelican # as the Pelican asked');
  assert.notEqual(suggested, bot);
  const pelican = { id: 's2', label: 'The desk of the Pelican', route: 'by_hand' as const };
  const more = {
    ...{ when: 'When I ask for a trip to the Pelican.', sources: [pelican, source] },
    steps: [
      { n: 1, text: 'call the Pelican', source: 's2', from: [] },
      { ...step, n: 2 },
    ],
    rules: [ruleOf('r1', 'Only by train.'), ruleOf('r2', 'Dine at the Pelican.')],
  };
  const files = (task: TaskJson): HomeFile[] => filesOf('primary', task, 'personal');
  const lunch = taskOf('lunch', {
    ...{ title: 'Pelican lunch', when: 'When I ask for the Pelican.', sources: [pelican] },
    steps: [{ n: 1, text: 'call the Pelican', source: 's2', from: [] }],
  });
  Object.assign(texts, {
    soul: [{ path: SOUL, text: `${soul}You love the Pelican.\n` }],
    settings: [{ path: BOT, text: suggested }],
    dinners: skill('dinners', 'Books a table at the Pelican.', 'Call the Pelican.\n'),
    trips: skill('trips', 'Plans my trips.', 'By train.\nDine at the Pelican.\n'),
    feast: files(taskOf('feast', { when: 'When I ask for a feast at the Pelican.' })),
    lunch: files(lunch),
    travel: files({ ...travel, ...more }),
  });
  const ask = async (words: string): Promise<string> => {
    const thread = await d.thread();
    assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-8).join(''));
    return thread;
  };
  await ask('What is new?');
  const asked = d.rows("SELECT id FROM proposals WHERE state = 'open' ORDER BY id");
  assert.equal(asked.length, names.length);
  for (const p of asked)
    await d.phone.change('POST', `/proposals/${String(p['id'])}/resolve`, { decision: 'accept' });
  assert.equal(readBot(file(BOT) ?? '').file.role, 'Books tables at the Pelican');

  // The owner goes on from there.
  await writes(BOT, (file(BOT) ?? '').replace(/colour: \w+/u, 'colour: teal'));
  await write({ ...lunch, rules: [ruleOf('r1', 'Never before noon.')] });
  await write({ ...travel, ...more, rules: [...more.rules, ruleOf('r3', 'Never before nine.')] });
  const loaded = await ask('How do I get a table there?');
  const other = await ask('Where can I walk?');
  const results = (thread: string): string[] =>
    d
      .rows(
        `SELECT s.result_blob FROM steps s JOIN runs r ON r.id = s.run_id
         WHERE r.thread_id = ? AND s.tool = 'skill'`,
        thread,
      )
      .map((x) => String(x['result_blob']));
  const [copy = ''] = finds('Pelican', filesIn(join(d.root, 'workspaces')));
  assert.match(copy, /skills\/bot\.(?:dinners|trips)\/SKILL\.md/);
  const walked = results(other);
  const news = Number(d.rows("SELECT count(*) AS n FROM events WHERE type = 'bot.changed'")[0]?.['n']);

  await d.phone.change('DELETE', `/accounts/${id}`);
  await until('the row is gone', () => d.rows('SELECT id FROM accounts WHERE id = ?', id).length === 0);
  const refs = [id, ...parts].map((x) => `from:${x}`);
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await d.host.port('purger').idle();

  assert.equal(file(SOUL), soul);
  const now = readBot(file(BOT) ?? '');
  assert.deepEqual([now.file.role, now.file.look?.colour], [role, 'teal']);
  assert.deepEqual(now.says, readBot(bot).says);
  assert.equal(
    Number(d.rows("SELECT count(*) AS n FROM events WHERE type = 'bot.changed'")[0]?.['n']),
    news + 1,
  );
  assert.equal(file(skillAt('trips')), trips);
  // One that was all of the account goes whole. What the owner made of the others stays, as tasks that can be read.
  assert.deepEqual([file(skillAt('dinners')), file(skillAt('feast'))], [null, null]);
  const task = (name: string): TaskJson => {
    const read = readTask(file(`bots/primary/skills/${name}/task.json`) ?? '');
    assert.equal(file(skillAt(name)), textOfTask(read, 'personal'));
    return read;
  };
  assert.equal(file('bots/primary/skills/feast/task.json'), null);
  assert.deepEqual(task('travel'), {
    ...travel,
    rules: [...travel.rules, ruleOf('r3', 'Never before nine.')],
  });
  assert.deepEqual(task('lunch'), {
    ...taskOf('lunch', { title: 'A task', when: 'When I ask for it.' }),
    rules: [ruleOf('r1', 'Never before noon.')],
  });

  // The chat that had loaded them has no copy, and the one that had loaded something else keeps its own.
  assert.deepEqual(
    results(loaded).map((sha) => sha.split(':')[0]),
    ['purged', 'purged'],
  );
  assert.deepEqual(results(other), walked);
  assert.deepEqual(finds('Pelican', filesIn(d.root)), []);
});

test('daemon.connections_stranger: a device that the owner is still asked about enters nothing into a connection, and nothing of it comes in later', async (t) => {
  const { d, keys } = await journey(t);
  const a = app(d.phone);
  await d.thread();
  const { id } = await a.add('lists', 'personal');
  const mac = await letIn(d, d.phone);
  const theirs = app(mac);
  const there = (): string => JSON.stringify([...d.mac.secrets]);

  await assert.rejects(theirs.enter(id, 'key', 'a-key-of-a-stranger'), SAY_FIRST);
  await assert.rejects(theirs.check(id), SAY_FIRST);
  assert.equal(d.mac.secrets.get(`connector.${id}`), undefined);
  // Xinu Host would let it in by itself, past the one that writes a connection.
  assert.equal(d.mac.memory.aside.size, 0);
  keys.keys.set('a-pasted-key', sam);
  await a.enter(id, 'key', 'a-pasted-key');
  assert.equal((await a.check(id))['status'], 'connected');
  const owners = d.mac.secrets.get(`connector.${id}`);
  await assert.rejects(theirs.enter(id, 'key', 'a-key-of-a-stranger'), SAY_FIRST);

  await itIsMine(d, mac);
  await until('Xinu Host has heard it', () => !d.mac.memory.isAsked(mac.id));
  assert.equal(d.mac.secrets.get(`connector.${id}`), owners);
  assert.doesNotMatch(there() + written(d), /a-key-of-a-stranger/);

  // From now on it is a device like the others, and stands in the log with what it entered.
  keys.keys.set('another-key', sam);
  await theirs.enter(id, 'key', 'another-key');
  assert.match(there(), /another-key/);
  assert.equal((await theirs.check(id))['status'], 'connected');
  const by = d
    .rows("SELECT body FROM audit_log WHERE kind = 'secret' ORDER BY n")
    .map((r) => (JSON.parse(String(r['body'])) as { deviceId: string }).deviceId);
  assert.deepEqual(by, [d.phone.id, mac.id]);
  assert.doesNotMatch(written(d), /a-pasted-key|another-key/);
});

test('daemon.connections_named: the card about a stranger calls each connection as the owner knows it, also one that is gone', async (t) => {
  const { d, keys } = await journey(t);
  const a = app(d.phone);
  await d.thread();
  keys.keys.set('a-pasted-key', sam);
  const connect = async (): Promise<string> => {
    const { id } = await a.add('lists', 'personal');
    await a.enter(id, 'key', 'a-pasted-key');
    assert.equal((await a.check(id))['status'], 'connected');
    return id;
  };
  const remove = async (id: string): Promise<void> => {
    await d.phone.change('DELETE', `/accounts/${id}`);
    await until('the row is gone', () => d.rows('SELECT id FROM accounts WHERE id = ?', id).length === 0);
  };
  const lines = (): string[] => told(d).filter((l) => /key|connector|acc_/.test(l));

  // It was paired at Xinu Host, so nothing holds it up while the owner is asked.
  const one = await pairAtHost(d);
  const first = await connect();
  await app(one).enter(first, 'key', 'a-key-of-a-stranger');
  await remove(first);
  await app(one).enter(await connect(), 'key', 'a-key-of-a-stranger');
  // This one was begun and is not connected to anybody yet.
  const { id: begun } = await a.add('google', 'personal');
  for (const { kind } of googleGuide.steps) {
    if (kind === 'enter') break;
    await a.check(begun);
  }
  await app(one).enter(begun, 'client_id', GOOGLE_CLIENT);
  await notMe(d, one);
  const gone = 'It gave a key for Lists, which is not connected any more.';
  assert.deepEqual(lines(), [
    `It gave another key for Lists, ${sam.email}; Google. Put yours in again.`,
    gone,
  ]);

  // Forgotten as well: the open card still says what was taken back, and no longer whose account it was.
  const last = (await a.list()).accounts.find((v) => v.service === 'lists')?.id ?? '';
  await remove(last);
  const refs = [`from:${first}`, `from:${last}`];
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await d.host.port('purger').idle();
  assert.deepEqual(lines(), ['It gave another key for Lists; Google. Put yours in again.', gone]);
  for (const table of ['cards', 'events', 'meta', 'client_ops'])
    assert.ok(!JSON.stringify(d.rows(`SELECT * FROM ${table}`)).includes(sam.email), table);
});

test('daemon.connections_killed: a daemon that dies in a sign-in or a removal goes on when it starts', async (t) => {
  const { d, google, asProcess } = await journey(t);
  const a = app(d.phone);
  const { id } = await a.add('google', 'personal');
  await a.setUp(id);
  const signIn = async (): Promise<unknown> => {
    const { url } = await a.open(id);
    return a.finish(id, google.consent(url, { as: sam }));
  };
  await signIn();

  // Killed when the new access is stored and not yet in force: the old one works.
  const first = await asProcess('slot_stored');
  await signIn().catch(() => undefined);
  assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
  const second = await asProcess();
  assert.equal((await a.view(id))?.words, 'working');
  assert.equal((await a.check(id))['status'], 'connected');
  second.child.kill('SIGKILL');
  await second.ended;

  // Killed while the service is asked to end the access: the removal goes on by itself.
  let isAsked = false;
  google.beforeRevocation = () => {
    isAsked = true;
    return new Promise(() => undefined);
  };
  const third = await asProcess();
  await d.phone.change('DELETE', `/accounts/${id}`);
  assert.equal((await a.view(id))?.words, 'removing');
  await until('the service is asked', () => isAsked);
  third.child.kill('SIGKILL');
  await third.ended;
  google.beforeRevocation = none;
  const fourth = await asProcess();
  // Whoever opens the page first gets the module to work, and the removal with it.
  assert.ok((await a.list()).accounts.every((v) => v.words === 'removing'));
  await until('the access has ended', () => google.alive(sam).length === 0);
  while ((await a.list()).accounts.length > 0);
  assert.ok(![...fourth.helper.secrets.keys()].some((name) => name.startsWith('connector.')));
});
