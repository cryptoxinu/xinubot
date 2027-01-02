import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { digestOf } from '../../src/access/manifest.ts';
import { RIGHTS } from '../../src/bots/rights.ts';
import { worksByMode } from '../../src/policy/access.ts';
import { mailKey } from '../../src/policy/mail-items.ts';
import { sheetKey } from '../../src/policy/sheet-items.ts';
import { RECIPIENT_KINDS } from '../../src/policy/types.ts';
import { wordsOfItem } from '../../src/policy/signed-words.ts';
import { type Call, mail, send } from '../fakes/fixture-tools.ts';
import { botsStart } from '../support/bots-start.ts';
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
import { TAINTED } from '../support/policy-start.ts';
import { type Table, other, ruleIds, table } from '../support/policy-table.ts';
import { reasonOf, settled } from '../support/race.ts';
import { codeIs } from '../support/temp-store.ts';
import { account } from '../support/web-lab.ts';

const ON = { choice: 'on', manifest: digestOf(FIXTURES) };
const KNOWN = 'sam@known.example';
const FREE = { mode: 'run_everything' };
/** Something that a bot in the mode "run everything" does without a word. */
const act = (): Call => other({ target: { path: '/thing' } });
const start = (t: TestContext): Promise<Table> => table(t, { wire: (h) => wireAccess(h) });

test('access.held: "Ask first" and a choice that lapsed hold in every mode (R-536)', async (t) => {
  const cases: Record<string, { sets: (x: Table) => void; answer: string }> = {
    'no choice leaves the mode': { sets: () => undefined, answer: 'allow' },
    'Ask first for every bot': {
      sets: (x) => x.p.item('thing_setting', 'full_access', 'ask_first'),
      answer: 'ask',
    },
    'Ask first for this bot, and full access for the others': {
      sets(x) {
        turnOn(x.p);
        x.p.item('thing_setting', 'primary.full_access', 'ask_first');
      },
      answer: 'ask',
    },
    'Ask first for another bot': {
      sets: (x) => x.p.item('thing_setting', 'writer.full_access', 'ask_first'),
      answer: 'allow',
    },
    'an "on" whose signature counts no more': {
      sets(x) {
        turnOn(x.p);
        x.p.tx((t) =>
          t.prepare("UPDATE policy_items SET signature = NULL WHERE key = 'full_access'").run([]),
        );
      },
      answer: 'ask',
    },
  };
  for (const [name, { sets, answer }] of Object.entries(cases))
    await t.test(name, async (t) => {
      const x = await start(t);
      x.p.item('bot_permission', 'primary.mode', 'run_everything');
      sets(x);
      const d = await x.judge(act(), undefined, FREE);
      assert.equal(d.answer, answer, ruleIds(d).join());
      assert.equal(ruleIds(d).includes('ask_first'), answer === 'ask');
      // The house goes by the same.
      assert.equal(
        x.p.read((r) => worksByMode(r, { bot: 'primary' })),
        answer === 'allow',
      );
    });
});

test('access.above: a bot has full access only when each run above it has it (R-536)', async (t) => {
  const x = await start(t);
  const bots = async (parent: string, sets: () => void): Promise<string> => {
    const above = await x.p.atWork({ bot: parent });
    sets();
    x.p.tx((t) => t.prepare('UPDATE runs SET parent_id = ? WHERE id = ?').run([above.run.id, x.w.run.id]));
    const d = await x.judge(
      other({
        target: { path: '/x', audience: audience({ recipients: [{ account: x.p.mail, handle: KNOWN }] }) },
      }),
    );
    await above.end();
    return d.answer;
  };
  turnOn(x.p, ['known']);
  x.p.item('bot_permission', 'main.tools.allow', ['fixture_other']);
  assert.equal(await bots('main', () => undefined), 'allow', 'both have it');
  assert.equal(
    await bots('main', () => x.p.item('thing_setting', 'main.full_access', 'ask_first')),
    'ask',
    'the one above asks first',
  );
  x.p.item('thing_setting', 'main.full_access', null);
  assert.equal(
    await bots('main', () => {
      x.p.item('thing_setting', 'full_access', null);
      turnOn(x.p, [], FIXTURES, 'primary.full_access');
    }),
    'ask',
    'nobody chose for the one above',
  );
});

test('access.one_tap: "Ask first" for every bot takes back what single bots have of their own', async (t) => {
  const { p } = await changesStart(t, (h) => wireAccess(h));
  turnOn(p, ['known']);
  turnOn(p, [], FIXTURES, 'writer.full_access');
  p.item('thing_setting', 'other.full_access', 'ask_first');
  const a = await stage(p, setting('ask_first', 'full_access'));
  assert.equal(a.inForce, true, 'one tap, and no signature');
  assert.deepEqual(
    ['primary', 'writer', 'other'].map((b) => p.port('access').on(b)),
    [false, false, false],
  );
  assert.equal(itemOf(p, 'writer.full_access'), '"ask_first"');
  assert.match(a.diff, /Ask first, for every bot\./);
  assert.match(a.diff, /Ask first, for the bot writer\./);
  // Turned on again for all, the one bot stays as the tap left it.
  await confirm(p, await stage(p, setting(ON, 'full_access')));
  assert.deepEqual([p.port('access').on('primary'), p.port('access').on('writer')], [true, false]);
});

test('access.one_choice: nothing else stands on the sheet of full access', async (t) => {
  const { p } = await changesStart(t, (h) => wireAccess(h));
  const refused = async (...items: JsonObject[]): Promise<string | null> =>
    reasonOf(await settled(() => stage(p, ...items)));
  assert.equal(await refused(setting(ON, 'full_access'), setting('allow')), 'invalid_argument');
  assert.equal(await refused(setting('send', 'send.known'), setting(0, 'undo_seconds')), 'invalid_argument');
  await stage(p, setting(ON, 'full_access'), setting('send', 'send.known'));
});

test('access.words: every item that the owner can sign is said in a sentence', async (t) => {
  const { p } = await changesStart(t, (h) => wireAccess(h));
  const login = `acc_${'7'.repeat(26)}`;
  account(p, login, 'site');
  const mail = `acc_${'8'.repeat(26)}`;
  account(p, mail, 'mail');
  const says = (kind: string, key: string, value: Json): string[] =>
    p.read((r) => wordsOfItem(r, kind, key, value));
  const rights: Record<keyof typeof RIGHTS, Json[]> = {
    spaces: [['work'], [], null],
    primary: [true, false, null],
    mode: ['read_only', 'ask', 'run_everything', null],
    allow: [['mail'], [], null],
    pinned: [['mail'], [], null],
    peers: [['ada'], [], null],
  };
  const all: [string, string, Json][] = [
    ...(Object.keys(RIGHTS) as (keyof typeof RIGHTS)[]).flatMap((right) =>
      rights[right].map((v): [string, string, Json] => ['bot_permission', `ada.${RIGHTS[right]}`, v]),
    ),
    ...(['allow', 'always_ask', 'block', null] as Json[]).map((v): [string, string, Json] => [
      'thing_setting',
      'ada/work/mail.send',
      v,
    ]),
    ...RECIPIENT_KINDS.flatMap((k) =>
      ['send', 'show', null].map((v): [string, string, Json] => ['thing_setting', `send.${k}`, v]),
    ),
    ...[ON, 'ask_first', null].flatMap((v): [string, string, Json][] => [
      ['thing_setting', 'full_access', v],
      ['thing_setting', 'ada.full_access', v],
    ]),
    ...(
      [
        ['undo_seconds', 0],
        ['undo_seconds', 20],
        ['send.replies_per_day', 0],
        ['send.replies_per_day', 5],
        ['send.replies_per_day', null],
        ['mac_approval_on_host', 'allow'],
        ['mac_approval_on_host', null],
        ['mac:licence_confirmed', { at: 1, text: 'You run one copy of macOS.' }],
        ['mac:work:enabled', true],
        ['mac:work:enabled', false],
        ['mac:work:always_ready', { memoryMb: 8192, quietHour: 4 }],
        ['mac:work:always_ready', false],
        ['mac:kept_places', ['bank.example']],
        ['mac:kept_places', null],
        [mailKey(mail, 'sends'), true],
        [mailKey(mail, 'sends'), null],
        [mailKey(mail, 'starts_work'), true],
        [mailKey(mail, 'starts_work'), null],
        [mailKey(`acc_${'9'.repeat(26)}`, 'sends'), null],
        [sheetKey({ account: mail, fileId: 'orchard' }), ['dana@example.com', 'eve@example.com']],
        [sheetKey({ account: mail, fileId: 'orchard' }), null],
        ['local_only.personal', true],
        ['local_only.personal', null],
        ['skill:shared:notes', { enabled: true, bots: null, scripts: { 'a.sh': 'x' } }],
        ['skill:bot/ada:notes', { enabled: false }],
        ['skill:shared:notes', null],
        [`browser.account.${login}`, ['ada']],
        [`browser.account.${login}`, []],
        [`browser.account.${login}`, null],
        ['browser.site.https://shop.example.com', { alwaysAsk: true }],
        ['browser.site.https://shop.example.com', { allow: ['Show more'], ads: true }],
        ['browser.site.https://shop.example.com', {}],
        ['browser.site.https://shop.example.com', null],
        ['browser.control_site.bank.example.com', true],
        ['browser.control_site.bank.example.com', null],
      ] as [string, Json][]
    ).map(([k, v]): [string, string, Json] => ['thing_setting', k, v]),
    ['provider_entry', 'work/fake', { kind: 'model', trains: 'no', models: ['a'] }],
    ['provider_entry', 'work/fake', { kind: 'search' }],
    ['provider_entry', 'work/fake', null],
  ];
  for (const [kind, key, value] of all) {
    const words = says(kind, key, value);
    const at = `${key} ${JSON.stringify(value)}`;
    assert.ok(words.length > 0, at);
    for (const line of words) {
      assert.ok(line.trim() !== '' && !line.includes('undefined') && !line.includes('\n'), `${at}: ${line}`);
      assert.doesNotMatch(
        line,
        /thing_setting|bot_permission|provider_entry|tools\.allow|run_everything|browser\.|alwaysAsk/,
      );
    }
  }
  await t.test('what the owner vouches for a provider is said', () => {
    const entry = (trains: string): string =>
      says('provider_entry', 'work/fake', { kind: 'model', trains, models: ['a'] }).join(' ');
    assert.match(entry('no'), /You confirm that fake does not learn from what it gets\./);
    assert.match(entry('unknown'), /Nobody has said that it does not learn/);
  });
  await t.test('a list of who may use a login says that it counts in every run', () => {
    const list = (value: Json): string => says('thing_setting', `browser.account.${login}`, value).join(' ');
    assert.match(list(['ada']), /also in runs that begin by themselves: "ada"\./);
    assert.match(list([]), /^No bot may use your login/);
    assert.match(list(null), /only in what you begin yourself/);
  });
  await t.test('one that nobody put into words is not shown to be signed', () => {
    for (const [kind, key] of [
      ['thing_setting', 'something.new'],
      ['bot_permission', 'ada.something_new'],
      ['something_new', 'ada'],
    ] as const)
      assert.throws(() => says(kind, key, true), codeIs('unsupported'), key);
  });
});

test('access.group: a yes for groups means a group, and capitals make nobody new', async (t) => {
  const x = await start(t);
  turnOn(x.p, ['known']);
  const answer = async (call: Call, labels = undefined as Parameters<Table['judge']>[1]) =>
    (await x.judge(call, labels)).answer;
  const to = (handle: string): Call =>
    other({ target: { path: '/x', audience: audience({ recipients: [{ account: x.p.mail, handle }] }) } });
  assert.equal(await answer(to('Sam@Known.Example')), 'allow');
  assert.equal(await answer(to('SAM@known.example')), 'allow');
  // What was read in the folders of the owner counts for files alone.
  assert.equal(await answer(to(KNOWN), { ...TAINTED, ownFiles: true }), 'ask');
  const written = { ...send(mail(x.p.mail, { to: ['Sam@KNOWN.example'] }), 'Hello', { draftHolds: true }) };
  assert.equal(await answer(written), 'allow');
});

test('access.of_a_bot: its own choice goes with the bot, and nobody chooses for one that is not there', async (t) => {
  const b = await botsStart(t, (h) => wireAccess(h));
  const keys = (): string[] =>
    b.read((r) =>
      r
        .prepare(
          "SELECT key, value FROM policy_items WHERE key LIKE '%full_access' AND state = 'in_force' ORDER BY key",
        )
        .all()
        .map((x) => `${String(x['key'])} ${String(x['value']).includes('on') ? 'on' : 'ask'}`),
    );
  await b.made('ada');
  await b.made('ben');
  await confirm(b, await stage(b, setting(ON, 'ada.full_access')));
  await stage(b, setting('ask_first', 'ben.full_access'));
  assert.deepEqual(
    [keys(), b.port('access').on('ada')],
    [['ada.full_access on', 'ben.full_access ask'], true],
  );
  const remove = (slug: string) =>
    b.route<{ changeId: string }>('DELETE /bots/{slug}', {
      ...{ params: { slug }, body: { keepKnowledge: false, clientOpId: 'op' } },
    });
  const { changeId } = await remove('ada');
  await remove('ben');
  assert.deepEqual(
    keys(),
    ['ada.full_access ask', 'ben.full_access ask'],
    'the next bot of the name asks first, whatever every bot has',
  );
  const back = await b.route<{ pendingId: string }>('POST /home/revert', {
    body: { commit: changeId, clientOpId: 'op' },
  });
  await b.sign(back.pendingId);
  assert.equal(b.port('access').on('ada'), false, 'a bot that is back does not have it again');
  for (const value of [ON, 'ask_first'])
    assert.equal(
      reasonOf(await settled(() => stage(b, setting(value, 'nobodyelse.full_access')))),
      'not_found',
    );
});

test('access.said: the daemon says what a choice comes to, so that no app has to guess', async (t) => {
  const older = manifestOf(0, onRow('fixture_other.do', 'others', 'web.search'));
  const { p } = await changesStart(t, (h) => wireAccess(h, manifests(older, FIXTURES)));
  const said = async () => {
    const { fullAccess } = await p.route<{
      fullAccess: { manifest: string; reaches: boolean; every: Json; bots: { bot: string }[] };
    }>('GET /policy', {});
    const of = (bot: string) => fullAccess.bots.find((b) => b.bot === bot);
    return { ...fullAccess, primary: of('primary'), writer: of('writer'), of };
  };
  const none = await said();
  assert.deepEqual([none.manifest, none.reaches], [digestOf(FIXTURES), true]);
  assert.deepEqual(none.every, { holds: 'none', news: false });
  assert.deepEqual(none.writer, { bot: 'writer', own: false, holds: 'none', news: false });
  turnOn(p, [], older);
  p.item('thing_setting', 'writer.full_access', 'ask_first');
  p.item('thing_setting', 'gone.full_access', 'ask_first');
  const mixed = await said();
  assert.deepEqual(mixed.every, { holds: 'full', news: true });
  assert.deepEqual(mixed.primary, { bot: 'primary', own: false, holds: 'full', news: true });
  assert.deepEqual(mixed.writer, { bot: 'writer', own: true, holds: 'ask_first', news: false });
  assert.equal(mixed.of('gone'), undefined, 'a bot that is not there is not named');
  // After a step back to a build that does not have the list that was signed.
  turnOn(p, [], manifestOf(9, onRow('fixture_other.do')));
  assert.deepEqual((await said()).every, { holds: 'other_version', news: false });
  p.tx((t) => t.prepare("UPDATE policy_items SET signature = NULL WHERE key = 'full_access'").run([]));
  assert.deepEqual((await said()).every, { holds: 'ask_first', news: false });
});
