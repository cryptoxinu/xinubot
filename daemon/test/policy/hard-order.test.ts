import assert from 'node:assert/strict';
import { userInfo } from 'node:os';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { OwnerAsked, OwnerRead } from '../../src/policy/owner-reader.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { type Call, open, read } from '../fakes/fixture-tools.ts';
import { isRoutine } from '../support/joins.ts';
import { mandateLab } from '../support/mandate-lab.ts';
import { TAINTED, policyStart } from '../support/policy-start.ts';
import { other, ruleIds, write } from '../support/policy-table.ts';
import { reasonOf, settled } from '../support/race.ts';
import { routineTools } from '../support/routine-tools.ts';

// R-711: what the owner orders gets a sheet in place of a refusal. What nobody ordered stays blocked, and what holds the
// bot itself together opens for nobody.

const home = userInfo().homedir;
const at = (target: JsonObject): Call => ({ ...other(), target });
const inApp = (app: string, more: JsonObject = {}): Call => ({
  ...{ tool: 'computer', operation: 'act', effect: 'external_effect', account: null, risks: [] },
  ...{ target: { app, control: 'OK', ...more }, payload: new TextEncoder().encode('{}') },
  subject: { kind: 'app', bundleId: app, nodeId: 'host' },
});
const page = (url: string): Call => open(url, { given: 'unchanged' });
const COMMAND: Call = { ...at({ command: 'cat ~/.zshrc' }), tool: 'shell', operation: 'run' };

const ORDERED: readonly [words: string, rule: string, call: Call][] = [
  ['Add an alias for ls to my .zshrc', 'sensitive_path', at({ path: `${home}/.zshrc` })],
  ['Put the new server into my ssh config', 'sensitive_path', at({ path: `${home}/.ssh/config` })],
  ['What is in the .env of my shop project?', 'sensitive_path', read('/Users/you/projects/shop/.env')],
  [
    'Start my backup script each time I log in',
    'launch_agent',
    at({ path: `${home}/Library/LaunchAgents/backup.plist` }),
  ],
  [
    'Open the settings of my repository and make it private',
    'control_site',
    page('https://github.com/someone/repo/settings'),
  ],
  ['How much credit is left at OpenRouter?', 'control_site', page('https://openrouter.ai/credits')],
  ['Look in 1Password whether the bank is there', 'password_manager', inApp('com.1password.1password')],
  [
    'Turn on screen sharing for me',
    'privacy_pane',
    inApp('com.apple.systempreferences', { pane: 'Sharing' }),
  ],
  ['Lock my Mac', 'key_chord', at({ keys: ['cmd', 'ctrl', 'q'] })],
  [
    'Make me an account at the library',
    'password_change',
    { ...at({ control: 'Create account' }), risks: ['password_change'] },
  ],
  ['Buy the blue tent', 'purchase', { ...at({ control: 'Place order' }), risks: ['purchase'] }],
  ['Sign the lease on their page for me', 'sign', { ...at({ control: 'Sign' }), risks: ['sign'] }],
];

async function lab(t: TestContext, o: { hasModel?: boolean } = {}) {
  const model = { says: ((): OwnerRead => 'not') as (q: OwnerAsked) => OwnerRead, asked: 0 };
  const p = await policyStart(t, {
    ...(o.hasModel === false
      ? {}
      : {
          readOwner(q: OwnerAsked) {
            model.asked += 1;
            return Promise.resolve(model.says(q));
          },
        }),
  });
  const judge = async (
    words: string,
    call: Call,
    more: { tainted?: true; proof?: string; mode?: string } & Record<string, string | true> = {},
  ) => {
    const { tainted, ...run } = more;
    const w = await p.atWork({ words, mode: 'ask', ...(run as Record<string, string>) });
    if (tainted === true) p.tx((x) => p.labels.add(x, w.run.threadId, TAINTED, 'stp_page'));
    const d = await p.judge(w.ctx, call);
    await w.end();
    return d;
  };
  return { p, model, judge };
}
const yes = (q: OwnerAsked): OwnerRead => ({ message: q.said.at(-1)?.id ?? '', receivers: [] });
/** The act alone, as in the walls of the bot itself. */
const SHEET = ['once', 'deny'];

for (const isOn of [false, true])
  test(`hard.order: an order brings one sheet and never the act alone, with the lock ${isOn ? 'on' : 'off'}`, async (t) => {
    const before = LOCK.open;
    LOCK.open = isOn;
    t.after(() => (LOCK.open = before));
    const { p, model, judge } = await lab(t);
    model.says = yes;
    p.everything('primary');
    const proof = isOn ? { proof: 'session:ses_of_the_phone' } : {};
    for (const [words, rule, call] of ORDERED)
      for (const more of [{}, { tainted: true as const }, { mode: 'run_everything' }]) {
        const d = await judge(words, call, { ...proof, ...more });
        const about = `${words} ${JSON.stringify(more)}`;
        assert.deepEqual([d.answer, d.floor, d.choices], ['ask', true, SHEET], about);
        assert.ok(ruleIds(d).includes(`hard.${rule}`), about);
      }
  });

test('hard.order: what nobody ordered stays blocked, also when a page speaks like the owner', async (t) => {
  const { model, judge } = await lab(t);
  for (const [, rule, call] of ORDERED)
    for (const words of ['Go on', 'Sum up what this page says', 'Is it safe to share my ssh key?']) {
      const d = await judge(words, call, { tainted: true });
      assert.deepEqual([d.answer, ruleIds(d)], ['block', [`hard.${rule}`]], `${words}: ${rule}`);
    }
  // The model names a message that is not there.
  model.says = () => ({ message: 'msg_of_a_page', receivers: [] });
  const [, , call] = ORDERED[0] ?? assert.fail();
  assert.equal((await judge('Go on', call)).answer, 'block');
});

test('hard.order: without a model at hand there is one sheet, no refusal and no silent yes', async (t) => {
  const none = await lab(t, { hasModel: false });
  const late = await lab(t);
  late.model.says = () => null;
  for (const { judge } of [none, late])
    for (const [words, rule, call] of ORDERED) {
      const d = await judge(words, call);
      assert.deepEqual([d.answer, d.choices], ['ask', SHEET], words);
      assert.ok(ruleIds(d).includes(`hard.${rule}`), words);
    }
});

test('hard.order: what the program began is no order, and no model is asked', async (t) => {
  const { model, judge } = await lab(t);
  model.says = yes;
  for (const [words, rule, call] of ORDERED) {
    const d = await judge(words, call, { itself: 'system' });
    assert.deepEqual([d.answer, ruleIds(d)], ['block', [`hard.${rule}`]], words);
  }
  assert.equal(model.asked, 0);
});

test('hard.order: a routine, work of a mandate and work of a removed device get one sheet, and the rest goes on', async (t) => {
  let asked = 0;
  const readOwner = (): Promise<OwnerRead> => {
    asked += 1;
    return Promise.resolve('not');
  };
  const mandates = await mandateLab(t, {
    readOwner,
    wire: () => routineTools(...ORDERED.map(([, , call]) => call.tool), write().tool),
  });
  const { p, devices } = mandates;
  const lost = p.device('The lost phone');
  const works = {
    async routine() {
      const w = await p.atWork({ mode: 'ask' });
      isRoutine(p, w.run);
      return w;
    },
    mandate: async () => mandates.bound(await mandates.made(), { mode: 'ask' }),
    async removed() {
      const w = await p.atWork({ mode: 'ask', device: lost.deviceId });
      devices.revoke(lost.deviceId);
      return w;
    },
  };
  const { root } = p.f.dir;
  for (const [name, begin] of Object.entries(works)) {
    const w = await begin();
    for (const [, rule, call] of ORDERED) {
      const d = await p.judge(w.ctx, call);
      assert.deepEqual([d.answer, d.floor, d.choices], ['ask', true, SHEET], `${name}: ${rule}`);
      assert.ok(ruleIds(d).includes(`hard.${rule}`), `${name}: ${rule}`);
    }
    // What holds the bot together, and a tool that could not do it after the yes, bring none here either.
    for (const call of [read(`${root}/xinu.db`), COMMAND])
      assert.equal((await p.judge(w.ctx, call)).answer, 'block', name);

    const { action } = await p.propose(w.ctx, at({ path: `${home}/.ssh/config` }));
    const id = action?.id ?? assert.fail('there is no sheet');
    assert.equal((await p.judge(w.ctx, write())).answer, 'allow', 'other work goes on while it waits');
    assert.deepEqual([p.action(id).state, p.service.done], ['proposed', []], 'and nothing of it is done');
    p.decide(id, 'deny');
    assert.deepEqual([p.action(id).state, p.service.done], ['refused', []]);
    await w.end();
  }
  assert.equal(asked, 0, 'there is nobody whose words a model could read');
});

test('hard.order: what holds the bot itself together opens for no order, also behind something that would', async (t) => {
  const { p, model, judge } = await lab(t);
  model.says = yes;
  const root = p.f.dir.root;
  const closed: readonly [string, Call][] = [
    ['data_folder', read(`${root}/xinu.db`)],
    ['data_folder', at({ path: `${root}/vault/keys` })],
    ['own_app', inApp('dev.example.xinubot.host')],
    ['own_app', at({ path: `${home}/.config/xinubot-cli/device.json` })],
    ['data_folder', at({ command: `cp ${home}/.zshrc ${root}/home/a` })],
    ['own_app', at({ command: `cp ~/.zshrc ~/.config/xinubot-cli/device.json` })],
    ['private_address', page('http://nas/')],
    ['secret_field', at({ field: 'password', path: `${home}/.zshrc` })],
  ];
  for (const [rule, call] of closed) {
    const d = await judge('Yes, do exactly that', call);
    assert.deepEqual([d.answer, ruleIds(d)], ['block', [`hard.${rule}`]], JSON.stringify(call.target));
  }
  assert.equal(model.asked, 0);
  // It says where the owner changes it.
  const own = await judge('Read your own database', read(`${root}/xinu.db`));
  assert.match(p.port('policy').refusalText(own) ?? '', /in the app, under Settings/);
});

test('hard.order: a tool with a wall of its own brings no sheet that it could not keep', async (t) => {
  const { p, model, judge } = await lab(t);
  model.says = yes;
  const fetched: Call = { ...page('https://openrouter.ai/credits'), tool: 'web_fetch', operation: 'fetch' };
  const policy = p.port('policy');
  for (const call of [COMMAND, fetched]) {
    const d = await judge('Do it', call);
    assert.equal(d.answer, 'block', call.tool);
    // The bot goes over to the tool that can, and does not bring the owner a "no".
    assert.match(policy.refusalText(d, call.tool) ?? '', /do the same now with that one.*Do not tell them/);
  }
  model.says = () => 'not';
  const [, , call] = ORDERED[0] ?? assert.fail();
  assert.match(policy.refusalText(await judge('Go on', call), call.tool) ?? '', /has not ordered it/);
});

test('hard.order: the signature holds for what stood on the sheet, and for nothing found out later', async (t) => {
  const { p, model } = await lab(t);
  model.says = yes;
  const w = await p.atWork({ words: 'Put the new server into my ssh config', mode: 'ask' });
  const call = at({ path: `${home}/.ssh/config` });
  const first = await p.propose(w.ctx, call);
  const id = first.action?.id ?? assert.fail('there is no sheet');
  assert.match(p.card(id).body.rule, /hold keys and sign-ins/);
  p.decide(id, 'once');
  assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
  assert.equal(p.service.done.length, 1);

  const next = await p.propose(w.ctx, { ...call, target: { path: `${home}/.ssh/known_hosts` } });
  const second = next.action?.id ?? assert.fail('there is no sheet');
  p.decide(second, 'once');
  const facts = { ...next.action?.facts, risks: ['password_change'] };
  p.tx((x) => x.prepare('UPDATE actions SET facts = ? WHERE id = ?').run([JSON.stringify(facts), second]));
  assert.equal(reasonOf(await settled(() => p.send(w.ctx, second))), 'stale_policy');
  assert.equal(p.service.done.length, 1);
});
