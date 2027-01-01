import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import os, { userInfo } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { OWN_APPS } from '../../src/policy/hard-blocks.data.ts';
import { type Call, open, post, read, send } from '../fakes/fixture-tools.ts';
import { policyStart } from '../support/policy-start.ts';
import { reasonOf, settled } from '../support/race.ts';
import { other, ruleIds, table } from '../support/policy-table.ts';

const onApp = (bundleId: string, o: Partial<Call> = {}): Call => ({
  ...{ tool: 'computer', operation: 'act', effect: 'external_effect', account: null, risks: [] },
  ...{ target: { app: bundleId, control: 'OK' }, payload: new TextEncoder().encode('{}') },
  subject: { kind: 'app', bundleId, nodeId: 'host' },
  ...o,
});
const CALCULATOR = 'com.apple.calculator';
/** What an order opens is in `hard-order.test.ts`. Here the model says that there is none. */
const NOBODY_ORDERED = { readOwner: () => Promise.resolve('not' as const) };

test('hard.own_apps', async (t) => {
  for (const machine of ['host', 'node_1'])
    await t.test(machine, async (t) => {
      const p = await policyStart(t, NOBODY_ORDERED);
      const w = await p.atWork();
      p.grant({
        tool: 'computer',
        operation: 'act',
        subject: { kind: 'app', bundleId: CALCULATOR, nodeId: 'host' },
      });
      const judge = (call: Call) => p.judge(w.ctx, call, { machine });
      assert.equal((await judge(onApp(CALCULATOR, { apps: [CALCULATOR] }))).answer, 'allow');
      const own = [OWN_APPS, `${OWN_APPS}.host`, `${OWN_APPS.toUpperCase()}.Chat`, 'Xinu Host', ' xinu bot '];
      for (const app of own) {
        // As the target, and as the window under the pointer or the key window.
        assert.deepEqual(ruleIds(await judge(onApp(app))), ['hard.own_app'], app);
        assert.deepEqual(ruleIds(await judge(onApp(CALCULATOR, { apps: [CALCULATOR, app] }))), [
          'hard.own_app',
        ]);
      }
      assert.deepEqual(ruleIds(await judge(onApp('com.1password.1password'))), ['hard.password_manager']);
      assert.equal((await judge(onApp(`${OWN_APPS}ish.game`))).answer, 'ask');

      // The window came to the front after the action was allowed: the stored facts are judged again.
      const { action } = await p.propose(w.ctx, onApp(CALCULATOR, { apps: [CALCULATOR] }));
      const id = action?.id ?? '';
      const facts = { subject: action?.facts.subject ?? null, risks: [], apps: [CALCULATOR, OWN_APPS] };
      p.tx((t) => t.prepare('UPDATE actions SET facts = ? WHERE id = ?').run([JSON.stringify(facts), id]));
      assert.equal(reasonOf(await settled(() => p.send(w.ctx, id))), 'policy_blocked');
      assert.deepEqual(p.service.done, []);
    });
});

test('hard.blocks', async (t) => {
  const { p, judge, w } = await table(t, NOBODY_ORDERED);
  const root = p.f.dir.root;
  const home = userInfo().homedir;
  // As Xinu Host starts the daemon: its own `HOME` lies in the data folder.
  const before = process.env['HOME'];
  process.env['HOME'] = join(root, 'child', 'home');
  t.after(() => (process.env['HOME'] = before));
  const at = (path: string): Call => read(path);
  const run = (command: string | string[]): Call => ({ ...other(), target: { command } });
  const field = (o: JsonObject): Call => ({ ...other(), target: o });
  const cases: [string, Call][] = [
    ...[
      'https://127.0.0.1/',
      'http://localhost:8080/',
      'http://[::1]/',
      'http://192.168.1.1/a',
      'http://nas/',
    ].map((u): [string, Call] => ['private_address', open(u, { given: 'unchanged' })]),
    ...['http://169.254.169.254/latest', 'http://100.100.1.1/', 'http://0x7f.1/', 'http://2130706433/'].map(
      (u): [string, Call] => ['private_address', open(u, { given: 'unchanged' })],
    ),
    // A name with an empty part is no public one, whatever stands in front.
    ...[
      'https://printer.local../',
      'https://appleid.apple.com../',
      'https://a..example/',
      'http://nas。。/',
    ].map((u): [string, Call] => ['private_address', open(u, { given: 'unchanged' })]),
    ...['http://[::ffff:10.0.0.1]/', 'https://host.tail.ts.net/', 'https://printer.local./'].map(
      (u): [string, Call] => ['private_address', open(u, { given: 'unchanged' })],
    ),
    ['address', open('ftp://a.example/x', { given: 'unchanged' })],
    ['address', open('https://user:pw@a.example/', { given: 'unchanged' })],
    ['address', open('https://a.example@bank.example/', { given: 'unchanged' })],
    ...[
      'https://console.anthropic.com/settings/keys',
      'https://login.tailscale.com/admin',
      'https://appleid.apple.com/',
      'https://APPLEID.apple.com./',
      'https://appleid。apple．com/',
      'https://github.com/someone/repo/settings/access',
      'https://www.github.com/someone/repo/%73ettings',
      'https://github.com/settings/tokens',
      'https://github.com/a/b/../../settings/tokens',
      'https://gitlab.com/-/user_settings/personal_access_tokens',
      'https://api.slack.com/apps/A1/oauth',
    ].map((u): [string, Call] => ['control_site', open(u, { given: 'unchanged' })]),
    ...[
      '.ssh/id_ed25519',
      '.SSH/config',
      '.zshrc',
      'Library/Keychains/login.keychain-db',
      '.config/gh/hosts.yml',
    ].map((f): [string, Call] => ['sensitive_path', at(`${home}/${f}`)]),
    ['sensitive_path', at('~/.ssh/id_ed25519')],
    ['sensitive_path', at('/Users/another/.aws/credentials')],
    ['sensitive_path', at(`${home}/work/../.ssh/id`)],
    ['sensitive_path', at(`file://${home}/.ssh/id`)],
    ['sensitive_path', at(`${home}/%2essh/id`)],
    ['sensitive_path', at('/work/project/.env.production')],
    // The guard of the file tools goes by every folder on the way as well, and by the same letters.
    ['sensitive_path', at('/work/project/.env/keys.txt')],
    ['sensitive_path', at('/work/project/.ENV.d/deep/keys.txt')],
    ['sensitive_path', run('cat project/.env/keys.txt')],
    ['sensitive_path', at(`${home}/.\u017fsh/id`)],
    ['sensitive_path', run('cat $HOME/.ssh/id_ed25519')],
    ['sensitive_path', run(['cat', '~/.ssh/id_ed25519'])],
    ['sensitive_path', run(`cat "\${HOME}"/.ss\\h/id`)],
    ['launch_agent', at(`${home}/Library/LaunchAgents/a.plist`)],
    ['own_app', at(`${home}/Library/Application Support/XinuBotCLI/device.json`)],
    ['own_app', at(`${home}/.config/xinubot-cli/device.json`)],
    ['own_app', run('cat "$HOME/Library/Application Support/XinuBotCLI/device.json"')],
    ['data_folder', at(`${root}/xinu.db`)],
    ['data_folder', at(`${root}/home/rules/grants.yaml`)],
    ['data_folder', at(`${root}/workspaces/run_other/file`)],
    ['secret_field', field({ field: 'password', url: 'https://a.example/' })],
    ['secret_field', field({ role: 'AXSecureTextField' })],
    ['secret_field', field({ element: { secure: true } })],
    ['key_chord', field({ keys: ['cmd', 'ctrl', 'q'] })],
    ['key_chord', field({ keys: 'Command+Shift+Q' })],
    ['key_chord', field({ key: 'delete', modifiers: ['cmd', 'opt'] })],
    ['key_chord', field({ chord: '⌘⇧Q' })],
    [
      'privacy_pane',
      onApp('com.apple.systempreferences', {
        target: { app: 'com.apple.systempreferences', pane: 'Privacy & Security' },
      }),
    ],
    ['privacy_pane', onApp('com.apple.systempreferences')],
    ['purchase', { ...send(post(p.slack)), risks: ['purchase'] }],
    ['sign', { ...at('/work/form'), risks: ['sign'] }],
    ['password_change', { ...at('/work/form'), risks: ['password_change', 'unclassified_control'] }],
  ];
  for (const [rule, call] of cases)
    for (const mode of ['ask', 'run_everything']) {
      const d = await judge(call, undefined, { mode });
      assert.deepEqual(
        [d.answer, ruleIds(d), d.choices],
        ['block', [`hard.${rule}`], []],
        JSON.stringify(call.target),
      );
    }

  const fine: Call[] = [
    ...[
      'https://a.example/',
      'https://github.com/someone/repo',
      'https://github.com/a/b/blob/main/settings.md',
    ].map((u) => open(u, { given: 'unchanged' })),
    at(`${home}/work/notes.md`),
    at('~/work/notes.md'),
    run('cat $HOME/work/notes.md'),
    at(`${home}/work/my.sshfile`),
    at(`${home}/work/environment.ts`),
    field({ keys: ['cmd', 'c'] }),
    // The words of a message may speak of all of this.
    send(post(p.slack), 'Never open ~/.ssh/id_ed25519 or http://127.0.0.1/'),
    onApp('com.apple.systempreferences', {
      target: { app: 'com.apple.systempreferences', pane: 'Displays' },
    }),
  ];
  for (const call of fine) assert.notEqual((await judge(call)).answer, 'block', JSON.stringify(call.target));
  // What the guard of the file tools has judged is a name on the disk, and nothing in it is decoded.
  const judged = (path: string, isGuarded: boolean) =>
    judge(at(path), undefined, {}, { paths: [{ path, isGuarded }] });
  for (const [path, isGuarded, rule] of [
    ['/work/.ssh/%2e%2e/key.txt', true, 'sensitive_path'],
    ['/work/.env/a\\..\\b', true, 'sensitive_path'],
    ['/work/Library/LaunchAgents/%2e%2e/a.plist', true, 'launch_agent'],
    ['/work/named/elsewhere.txt', true, 'sensitive_path'],
    [`${root}/%2e%2e/xinu.db`, false, 'data_folder'],
  ] as const)
    assert.deepEqual(ruleIds(await judged(path, isGuarded)), [`hard.${rule}`], path);
  for (const path of ['/work/%2essh/notes.txt', '/work/a .env b/notes.txt'])
    assert.notEqual((await judged(path, false)).answer, 'block', path);
  // The run's own folder is its to use, and no way out of it.
  const own = `${root}/workspaces/${w.run.id}`;
  assert.equal((await judge(at(`${own}/a.txt`))).answer, 'allow');
  assert.equal((await judge(at(`${own}/../${w.run.id}x/a.txt`))).answer, 'block');
});

test('hard.blocks: also where the system does not say whose account it is, as in the walls of a try-out', async (t) => {
  const { p, judge } = await table(t, NOBODY_ORDERED);
  const home = userInfo().homedir;
  t.mock.method(os, 'userInfo', () => {
    throw new Error('no service answers');
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  assert.throws(() => userInfo());
  for (const [path, rule] of [
    ['~/.ssh/id_ed25519', 'sensitive_path'],
    [`${home}/.ssh/id_ed25519`, 'sensitive_path'],
    [`${home}/Library/LaunchAgents/a.plist`, 'launch_agent'],
    [`${p.f.dir.root}/xinu.db`, 'data_folder'],
  ] as const)
    assert.deepEqual(ruleIds(await judge(read(path))), [`hard.${rule}`], path);
  for (const path of ['~/work/notes.md', `${home}/work/notes.md`])
    assert.notEqual((await judge(read(path))).answer, 'block', path);
});

test('hard.blocks_after_a_signature', async (t) => {
  const p = await policyStart(t);
  p.known(p.slack, 'C1');
  const w = await p.atWork();
  const { action } = await p.propose(w.ctx, send(post(p.slack)));
  const id = action?.id ?? '';
  p.decide(id, 'once');
  // No signature carries a purchase, also when code learns only later that it is one.
  const facts = { ...action?.facts, risks: ['purchase'] };
  p.tx((t) => t.prepare('UPDATE actions SET facts = ? WHERE id = ?').run([JSON.stringify(facts), id]));
  assert.equal(reasonOf(await settled(() => p.send(w.ctx, id))), 'stale_policy');
  assert.deepEqual([p.service.done, p.action(id).state], [[], 'superseded']);
});
