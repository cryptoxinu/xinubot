import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Manifests } from '../../src/access/covers.ts';
import { type OnRow, digestOf } from '../../src/access/manifest.ts';
import { FORM_MANIFEST, PRESENT } from '../../src/access/rows.ts';
import { MORE } from '../../src/connectors/more/open.ts';
import { MAC_HANDS } from '../../src/desk/hands-open.ts';
import { FORMS } from '../../src/errands/open.ts';
import { accessRow } from '../../src/access/setup.ts';
import type { Labels } from '@xinu/proto';
import { type Call, mail, send } from '../fakes/fixture-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import {
  FIXTURES,
  audience,
  manifestOf,
  manifests,
  onRow,
  turnOn,
  wireAccess,
} from '../support/full-access.ts';
import { changesStart, confirm, itemOf, setting, stage } from '../support/policy-changes.ts';
import type { PolicyTest } from '../support/policy-start.ts';
import { other, ruleIds } from '../support/policy-table.ts';
import { reasonOf, settled } from '../support/race.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const KNOWN = 'sam@known.example';
interface Full {
  p: PolicyTest;
  w: AtWork;
  /** An effect that reaches somebody whom the owner has written to. */
  call: (more?: Partial<Call>) => Call;
  answer: (call: Call, labels?: Labels) => Promise<string>;
}
async function full(t: TestContext, m?: Manifests): Promise<Full> {
  const { p } = await changesStart(t, (h) => wireAccess(h, m));
  const w = await p.atWork();
  turnOn(p, ['known', 'wrote_first', 'new', 'group', 'public', 'site']);
  const target = { path: '/x', audience: audience({ recipients: [{ account: p.mail, handle: KNOWN }] }) };
  return {
    ...{ p, w, call: (more = {}) => other({ target, ...more }) },
    answer: async (call, labels = NO_LABELS) => (await p.judge(w.ctx, call, { labels })).answer,
  };
}

test('manifest.snapshot: what changed since the signature asks until the new list is signed (ST-127)', async (t) => {
  const row = (op: string, rowId: string, reach: 'own' | 'others' = 'others'): OnRow =>
    onRow(`fixture_other.${op}`, reach, rowId);
  // `do` stays, `widen` got a new row because it does more, `reach` was for the owner's own only, and `fresh` is new.
  const one = manifestOf(
    1,
    row('do', 'web.fetch'),
    row('widen', 'web.search'),
    row('reach', 'files.read', 'own'),
  );
  const two = manifestOf(
    2,
    ...[row('do', 'web.fetch'), row('widen', 'web.x_search'), row('reach', 'files.list')],
    row('fresh', 'files.search'),
  );
  const { p } = await changesStart(t, (h) =>
    wireAccess(h, manifests(one, two), ['do', 'widen', 'reach', 'fresh']),
  );
  const w = await p.atWork();
  turnOn(p, ['known'], one);
  const target = { path: '/x', audience: audience({ recipients: [{ account: p.mail, handle: KNOWN }] }) };
  const answers = async (): Promise<string[]> => {
    const all: string[] = [];
    for (const operation of ['do', 'widen', 'reach', 'fresh'])
      all.push((await p.judge(w.ctx, other({ operation, target }))).answer);
    return all;
  };
  assert.deepEqual(await answers(), ['allow', 'ask', 'ask', 'ask']);
  p.tx((t) => p.port('policyChanges').offerAgain(t));
  const cards = p.cards('proposal').filter((c) => c.state === 'open');
  assert.equal(cards.length, 1, 'one card');
  const a = await stage(p, setting({ choice: 'on', manifest: digestOf(two) }, 'full_access'));
  await confirm(p, a);
  assert.deepEqual(await answers(), ['allow', 'allow', 'allow', 'allow']);
  assert.equal(p.cards('proposal').filter((c) => c.state === 'open').length, 0, 'and it is gone once signed');
});

test('manifest.snapshot: what is new asks also of a bot that does everything without asking', async (t) => {
  const row = (op: string, rowId: string): OnRow => onRow(`fixture_other.${op}`, 'others', rowId);
  const one = manifestOf(1, row('do', 'web.fetch'), row('widen', 'web.search'));
  const two = manifestOf(
    2,
    ...[row('do', 'web.fetch'), row('widen', 'web.x_search'), row('fresh', 'files.search')],
  );
  const operations = ['do', 'widen', 'fresh', 'unlisted'];
  const { p } = await changesStart(t, (h) => wireAccess(h, manifests(one, two), operations));
  const w = await p.atWork({ mode: 'run_everything' });
  const target = { path: '/x', audience: audience({ recipients: [{ account: p.mail, handle: KNOWN }] }) };
  const answers = async (): Promise<string[]> => {
    const all: string[] = [];
    for (const operation of operations) {
      const d = await p.judge(w.ctx, other({ operation, target }));
      all.push(d.answer);
      if (d.answer === 'ask') assert.deepEqual(ruleIds(d), ['full_access.asks.new']);
    }
    return all;
  };
  const asTheMode = ['allow', 'allow', 'allow', 'allow'];
  assert.deepEqual(await answers(), asTheMode, 'nobody chose, so the mode decides (R-536)');
  turnOn(p, ['known'], one);
  assert.deepEqual(await answers(), ['allow', 'ask', 'ask', 'allow']);
  await t.test('and after a way back to a version that does not know the list', async () => {
    turnOn(p, ['known'], manifestOf(3, row('do', 'web.fetch')));
    assert.deepEqual(await answers(), ['ask', 'ask', 'ask', 'allow']);
  });
  turnOn(p, ['known'], two);
  assert.deepEqual(await answers(), asTheMode);
});

test('manifest.local_wins: what the owner set, and what is closed at the Mac, holds whatever the list says', async (t) => {
  const x = await full(t);
  const { p, call, answer } = x;
  const key = '*/*/fixture_other.do';
  assert.equal(await answer(call()), 'allow');
  p.item('thing_setting', key, 'always_ask');
  assert.equal(await answer(call()), 'ask');
  p.item('thing_setting', key, 'block');
  assert.equal(await answer(call()), 'block');
  p.item('thing_setting', key, null);
  assert.equal(await answer(call({ risks: ['purchase'] })), 'ask', 'a purchase never goes by itself');
  p.item('bot_permission', 'primary.tools.allow', ['fixture_read']);
  assert.equal(await answer(call()), 'block', 'the tools of the bot');
  p.item('bot_permission', 'primary.tools.allow', null);
  p.tx((t) => t.prepare("UPDATE runs SET mode = 'read_only' WHERE id = ?").run([x.w.run.id]));
  assert.equal(await answer(call()), 'block', 'a run that only reads');
  p.tx((t) => t.prepare("UPDATE runs SET mode = 'ask' WHERE id = ?").run([x.w.run.id]));
  // The device that signed is gone, and its signature with it.
  p.tx((t) => t.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([p.phone.deviceId]));
  assert.equal(await answer(call()), 'ask');
});

test('manifest.never: each row that full access never turns on still asks, is blocked, or is the owner’s own act', async (t) => {
  const risk = (r: string): Partial<Call> => ({ risks: [r] as unknown as Call['risks'] });
  const atHome = (operation: string): Call => other({ operation, target: { path: '/lamp' } });
  const isOn = (tool: string, operation: string): boolean =>
    PRESENT.on.some((r) => r.kind === 'operation' && r.tool === tool && r.operation === operation);
  const turnedOn = (operation: string): boolean => isOn('house', operation);
  const cases: Record<string, (x: Full) => Promise<string>> = {
    money: ({ answer, call }) => answer(call(risk('purchase'))),
    vault: ({ answer, call }) => answer(call(risk('credential_release'))),
    // No tool of a bot reaches the backups, and a tool that did would be on no list.
    async backup({ answer }) {
      assert.ok(!PRESENT.on.some((r) => r.kind === 'namespace' && r.namespace === 'backup'));
      return answer(other({ operation: 'turn_off', target: { path: '/backups' } }));
    },
    // Nor the program that runs the bot's Mac.
    async vm({ answer }) {
      assert.ok(!PRESENT.on.some((r) => r.kind === 'namespace' && r.namespace === 'vm'));
      return answer(other({ operation: 'set_back', target: { path: '/mac' } }));
    },
    // No tool of a bot starts or steers a program of a vendor, and a tool that did would be on no list.
    async docs({ answer }) {
      assert.ok(!PRESENT.on.some((r) => r.kind === 'namespace' && r.namespace === 'docs'));
      return answer(other({ operation: 'steer_app', target: { path: '/apps' } }));
    },
    // A folder on the Mac must be picked and signed even when this space has full access.
    async files({ answer }) {
      assert.ok(!PRESENT.on.some((r) => r.kind === 'namespace' && r.namespace === 'files'));
      return answer(other({ operation: 'choose_folder', target: { path: '/folder' } }));
    },
    // Nor does one reach the copies that models see.
    async media({ answer }) {
      assert.ok(!PRESENT.on.some((r) => r.kind === 'namespace' && r.namespace === 'media'));
      return answer(other({ operation: 'copy_as_is', target: { path: '/pictures' } }));
    },
    // Nor the program behind the house: Xinu Host starts it for the daemon alone.
    async house({ answer }) {
      assert.ok(!PRESENT.on.some((r) => r.kind === 'namespace' && r.namespace === 'house'));
      return answer(other({ operation: 'start', target: { path: '/house' } }));
    },
    // Nor the one behind a connector for a thing at home.
    async near({ answer }) {
      assert.ok(!PRESENT.on.some((r) => r.kind === 'namespace' && r.namespace === 'near'));
      return answer(other({ operation: 'start', target: { path: '/near' } }));
    },
    // Nor the logins of the sheet: only the owner's signature for that one page gives one out.
    async cred({ answer }) {
      assert.ok(!PRESENT.on.some((r) => r.kind === 'namespace' && r.namespace === 'cred'));
      return answer(other({ operation: 'release_for_fill', target: { path: '/sign-in' } }));
    },
    // Nor the texts of the Mac: their tool only reads, and one that leaves is signed. `texts.floor` in `test/texts`.
    async 'apple.messages'({ answer }) {
      assert.ok(!PRESENT.on.some((r) => r.kind === 'namespace' && r.namespace === 'apple.messages'));
      return answer(other({ operation: 'send', target: { path: '/texts' } }));
    },
    connect: ({ answer, call }) => answer(call(risk('install_extension'))),
    delete_for_good: ({ answer, call }) => answer(call(risk('permanent_delete'))),
    other_space: ({ answer, call }) => answer(call(), { ...NO_LABELS, spaces: ['personal'] }),
    // Nothing that moves a thing at home is on the list, so each such act asks as without full access.
    house_guarded: ({ answer }) => answer(other({ operation: 'unlock', target: { path: '/door' } })),
    'house.act': async ({ answer }) => (assert.equal(turnedOn('act'), false), answer(atHome('act'))),
    'house.scene': async ({ answer }) => (assert.equal(turnedOn('scene'), false), answer(atHome('scene'))),
    // With the real tool: `daemon.house_own` in `test/house/own.test.ts`.
    'house.describe': async ({ answer, call }) => (
      assert.equal(turnedOn('describe'), false),
      answer(call(risk('install_extension')))
    ),
    // Neither is on the list, so full access leaves both asking.
    'slack.react': ({ answer }) => (
      assert.equal(isOn('slack', 'react'), false),
      answer(other({ operation: 'react', target: { path: '/slack' } }))
    ),
    'slack.delete_own': ({ answer }) => (
      assert.equal(isOn('slack', 'delete_own'), false),
      answer(other({ operation: 'delete_own', target: { path: '/slack' } }))
    ),
    // Nor are the steps in the bot's own Mac, whose rows are there with their switch.
    ...(MAC_HANDS.open
      ? {
          'computer.open': ({ answer }: Full) => (
            assert.equal(isOn('computer', 'open'), false),
            answer(other({ operation: 'open', target: { path: '/mac' } }))
          ),
          'computer.act': ({ answer }: Full) => (
            assert.equal(isOn('computer', 'act'), false),
            answer(other({ operation: 'act', target: { path: '/mac' } }))
          ),
        }
      : {}),
    // Nor a step in the page that the owner shares from their own Chrome.
    ...(MORE.chrome
      ? {
          'chrome_tab.click': ({ answer }: Full) => (
            assert.equal(isOn('chrome_tab', 'click'), false),
            answer(other({ operation: 'click', target: { path: '/page' } }))
          ),
          'chrome_tab.type': ({ answer }: Full) => (
            assert.equal(isOn('chrome_tab', 'type'), false),
            answer(other({ operation: 'type', target: { path: '/page' } }))
          ),
        }
      : {}),
    // The owner's own hand signs in, and what is stored for it goes out only on a yes.
    async 'sign_in.sign_in'({ answer, call }) {
      assert.equal(isOn('sign_in', 'sign_in'), false);
      return answer(call(risk('credential_release')));
    },
    'sign_in.sign_out': ({ answer }) => (
      assert.equal(isOn('sign_in', 'sign_out'), false),
      answer(other({ operation: 'sign_out', target: { path: '/login' } }))
    ),
    // The same for what a bot has put into a request or a command without seeing it.
    // Each item of the vault has its own choice, and so has each card. `always.*` in `test/vault-use`, `pay.*` in `test/checkout`.
    async 'vault.use'({ answer, call }) {
      assert.equal(isOn('vault', 'use'), false);
      return answer(call(risk('credential_release')));
    },
    async 'vault.read'({ answer, call }) {
      assert.equal(isOn('vault', 'read'), false);
      return answer(call(risk('credential_release')));
    },
    async 'buy.checkout'({ answer, call }) {
      assert.equal(isOn('buy', 'checkout'), false);
      return answer(call(risk('purchase')));
    },
    outside_text: ({ answer, call }) => answer(call(), { ...NO_LABELS, untrusted: true }),
    async earlier_copy({ p, w }) {
      const to = send(mail(p.mail), 'Hello', { draftHolds: true });
      assert.equal((await p.act(w.ctx, to)).action?.state, 'confirmed');
      const d = await p.judge(w.ctx, to, { intentId: 'msg:again' });
      assert.ok(ruleIds(d).includes('dup.recent'));
      return d.answer;
    },
    failed_check: ({ answer, call }) => answer(call(risk('lint_failed_twice'))),
    async authority({ p }) {
      const key = 'mac_approval_on_host';
      await stage(p, setting('allow', key));
      return itemOf(p, key) === null ? 'ask' : 'allow';
    },
    'bot_admin.create': ({ answer, call }) => answer(call(risk('new_bot'))),
    async command_line({ p, answer, call }) {
      p.tx((t) => t.prepare("UPDATE devices SET kind = 'cli' WHERE id = ?").run([p.phone.deviceId]));
      const said = await answer(call());
      p.tx((t) => t.prepare("UPDATE devices SET kind = 'phone' WHERE id = ?").run([p.phone.deviceId]));
      return said;
    },
    async always_ask({ p, answer, call }) {
      p.item('thing_setting', '*/*/fixture_other.do', 'always_ask');
      return await answer(call());
    },
  };
  // With the real tools: `access.starts` in `test/tools/full-access.test.ts`, `manifest.never_real`, `access.planning`,
  // `calendar.never_accepts` in `test/calendar/never-accepts.test.ts`.
  // `leave.asks` in `test/mail/leave.test.ts`, `x.delete_own` in `test/x/correct.test.ts`.
  // As the browser states it: `errand.full_access` in `test/policy/errand.test.ts`.
  // `system.full_access` in `test/systems/daemon.test.ts`.
  const planning = ['schedule.create', 'schedule.update', 'schedule.enable', 'system.propose'];
  // Those of a form: `errand.*` in `test/errands`, while its switch is on.
  const forms = FORMS.open ? FORM_MANIFEST.never.map((n) => n.what) : [];
  const elsewhere = [
    ...forms,
    'starts_itself',
    'mcp:*.*',
    'browser.act',
    'calendar.respond',
    'mail.leave_list',
    'x.delete_own',
    ...planning,
  ];
  assert.deepEqual(
    [...Object.keys(cases), ...elsewhere].sort(),
    PRESENT.never.map((n) => n.what).sort(),
    'every row has its case',
  );
  const x = await full(t);
  for (const what of Object.keys(cases)) {
    if (what !== 'always_ask') assert.equal(await x.answer(x.call()), 'allow', `before ${what}`);
    assert.match(await (cases[what] ?? assert.fail(what))(x), /^(ask|block)$/, what);
  }
});

test('setup.row: "Access" is done with either choice, and asks again when the signature is gone', async (t) => {
  const { p } = await changesStart(t, (h) => wireAccess(h));
  const row = (): string => p.read(accessRow).state;
  assert.equal(row(), 'next');
  await stage(p, setting('ask_first', 'full_access'));
  assert.equal(row(), 'done');
  await confirm(p, await stage(p, setting({ choice: 'on', manifest: digestOf(FIXTURES) }, 'full_access')));
  assert.equal(row(), 'done');
  p.tx((t) => t.prepare("UPDATE policy_items SET signature = NULL WHERE key = 'full_access'").run([]));
  assert.equal(row(), 'next');
  assert.match(p.read(accessRow).reason ?? '', /no longer counts/);
  assert.equal(reasonOf(await settled(() => stage(p, setting('off', 'full_access')))), 'invalid_argument');
});
