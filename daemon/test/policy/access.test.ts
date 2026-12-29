import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { digestOf } from '../../src/access/manifest.ts';
import { PRESENT } from '../../src/access/rows.ts';
import { wordsOfNever } from '../../src/access/words.ts';
import { ONLY_READS, noneSends } from '../../src/policy/access.ts';
import { registerAudience } from '../../src/policy/index.ts';
import { ofBot } from '../../src/policy/signed-words.ts';
import type { Audience } from '../../src/policy/types.ts';
import { type Call, mail, post, send } from '../fakes/fixture-tools.ts';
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
import { changesStart, confirm, itemOf, setting, stage, waiting } from '../support/policy-changes.ts';
import type { PolicyTest } from '../support/policy-start.ts';
import { other } from '../support/policy-table.ts';
import { reasonOf, settled } from '../support/race.ts';

const ON = { choice: 'on', manifest: digestOf(FIXTURES) };
const KNOWN = 'sam@known.example';
const start = async (t: TestContext, m = manifests(FIXTURES)): Promise<PolicyTest> =>
  (await changesStart(t, (h) => wireAccess(h, m))).p;
const draft = (p: PolicyTest, text = 'See you at noon'): Call =>
  send(mail(p.mail), text, { draftHolds: true });
const answerOf = async (p: PolicyTest, w: AtWork): Promise<string> => (await p.judge(w.ctx, draft(p))).answer;

test('access.setup: "Ask first" takes no signature, "Full access" and the kinds take one', async (t) => {
  await t.test('ask first', async (t) => {
    const p = await start(t);
    const a = await stage(p, setting('ask_first', 'full_access'));
    assert.equal(a.inForce, true);
    assert.equal(itemOf(p, 'full_access'), '"ask_first"');
    assert.equal(p.port('access').on('primary'), false);
    const [row] = p.auditRows('access');
    assert.deepEqual(row?.body['unsigned'], ['full_access']);
  });
  await t.test('full access, with the people the owner has written to at "send"', async (t) => {
    const p = await start(t);
    const w = await p.atWork();
    const a = await stage(p, setting(ON, 'full_access'), setting('send', 'send.known'));
    // The sheet says what it turns on, what stays off, and the accepted risks.
    for (const words of ['What this turns on:', 'What stays off:', 'risk 23', 'risk 25', 'risk 26'])
      assert.ok(a.diff.includes(words), words);
    assert.match(a.diff, /People you have written to: send without showing you first/);
    assert.equal(await answerOf(p, w), 'ask', 'nothing before the signature');
    await confirm(p, a);
    assert.equal(p.port('access').on('primary'), true);
    assert.equal(p.port('access').choice('known'), 'send');
    assert.equal(p.port('access').choice('new'), 'show');
    assert.equal(await answerOf(p, w), 'allow');
    assert.equal(p.auditRows('access').length, 1);
  });
});

/** The points that stand under a heading of the sheet. */
function under(sheet: string, heading: string): string[] {
  const lines = sheet.split('\n');
  const from = lines.indexOf(heading);
  assert.ok(from >= 0, heading);
  const rest = lines.slice(from + 1);
  const end = rest.findIndex((l) => !l.startsWith('• '));
  return rest.slice(0, end < 0 ? rest.length : end).map((l) => l.slice(2));
}

test('access.words: the sheet keeps apart what asks and what stays off, and leaves nothing out', async (t) => {
  const lists = manifests(PRESENT);
  const p = await start(t, lists);
  const { diff } = await stage(p, setting({ choice: 'on', manifest: digestOf(PRESENT) }, 'full_access'));
  const [asks, off] = [under(diff, 'What still asks you first:'), under(diff, 'What stays off:')];
  // No tool of a bot does these, or a block stops them, whatever the owner answers.
  const blocked = ['money', 'backup', 'vm', 'docs', 'files', 'media', 'house', 'near', 'house_guarded'];
  assert.deepEqual([...off].sort(), blocked.map((what) => wordsOfNever(what)).sort());
  assert.deepEqual([...asks, ...off].sort(), [...lists.sheet().off].sort());
  assert.ok(asks.some((l) => l.startsWith('Sending a message') && l.includes('from outside')));
});

test('access.words: the mode of the bot is named where it lets something go, and not where it lets nothing', () => {
  const byMode =
    /own mode is to work without asking .* Once it has read something from outside it asks before what you did not order/;
  // `manifest.never_real` has the policy say the same of each.
  for (const what of ['mcp:*.*', 'house.act', 'house.scene'])
    assert.match(wordsOfNever(what) ?? '', byMode, what);
  assert.match(wordsOfNever('mcp:*.*') ?? '', /unless you signed that it only reads/);
  // The setting of the tool itself comes before the mode, and one that writes to people begins as "Off".
  assert.match(wordsOfNever('mcp:*.*') ?? '', /set to "Ask each time" asks at every call/);
  assert.match(
    wordsOfNever('mcp:*.*') ?? '',
    /"Off" stays off\. A new one begins as "Off" when its name sounds like sending.* guess by the name alone and can miss one/,
  );
  // Whatever comes from a tab is text from outside, so no mode answers a press: `errand.full_access`.
  assert.doesNotMatch(wordsOfNever('browser.act') ?? '', /own mode/);
  const lookup = 'looking something up on a site where you told it to look or signed in for it';
  for (const what of ['browser.act', 'outside_text']) assert.ok(wordsOfNever(what)?.includes(lookup), what);
});

test('access.words: what a bot can set at home stands with what asks, and only the rest of it stays off', () => {
  const [asks, off] = [wordsOfNever('house.act') ?? '', wordsOfNever('house_guarded') ?? ''];
  assert.match(asks, /a thermostat within its limits/);
  assert.match(asks, /locking doors, closing .*arming alarms/);
  assert.match(off, /switching on heaters, ovens .*a thermostat outside its limits or to any mode but off/);
  assert.doesNotMatch(off, /turning on what heats/);
});

test('access.words: a choice to send says what it does in this version, and what still asks', async (t) => {
  const said = async (t: TestContext, m: typeof PRESENT, value: 'send' | 'show'): Promise<string> => {
    const p = await start(t, manifests(m));
    if (value === 'show') turnOn(p, ['known'], m);
    return (await stage(p, setting(value, 'send.known'))).diff;
  };
  // Nothing on the present list reaches anybody else, so the sheet promises no message.
  assert.equal(
    PRESENT.on.some((r) => r.kind === 'operation' && r.reach === 'others'),
    false,
  );
  const none = await said(t, PRESENT, 'send');
  // The apps know by the beginning of this line that nothing goes out by full access.
  assert.match(none, /^In this version full access lets no bot send by itself/m);
  assert.match(none, /each message that a bot writes waits for your Send/);
  // What a bot whose mode is to work without asking does get done outside: `BY_MODE` in access/words.ts.
  assert.match(none, /at home or through a tool of an outside service, .* can send something too/);
  assert.match(
    none,
    /own mode is to work without asking: then only .* while you are there, and once it has read/,
  );
  const sends = await said(t, FIXTURES, 'send');
  assert.doesNotMatch(sends, /lets no bot send/);
  assert.match(sends, /After a bot has read .* a message that you did not order still asks you first/);
  assert.match(await said(t, FIXTURES, 'show'), /People you have written to: show me first\.$/);
});

test('access.words: the sheet says whether a message can go, whatever was chosen for messages before', async (t) => {
  const NONE = /^In this version full access lets no bot send by itself/gm;
  for (const [m, sends] of [
    [PRESENT, false],
    [FIXTURES, true],
  ] as const) {
    const on = setting({ choice: 'on', manifest: digestOf(m) }, 'full_access');
    const p = await start(t, manifests(m));
    const w = await p.atWork();
    const said = async (...items: JsonObject[]): Promise<number> =>
      [...(await stage(p, ...items)).diff.matchAll(NONE)].length;
    const once = sends ? 0 : 1;
    assert.equal(await said(on, setting('send', 'send.known')), once, 'beside the first choice');
    turnOn(p, ['known'], m);
    assert.equal(await answerOf(p, w), sends ? 'allow' : 'ask', 'and so it is');
    p.item('thing_setting', 'full_access', 'ask_first');
    // The choice for messages stands already, so only full access is signed.
    assert.equal(await said(on), once, 'alone');
    // "Ask first" beside the choice for messages says nothing of it, so the choice does.
    const first = setting('ask_first', 'full_access');
    assert.equal(await said(first, setting('send', 'send.known')), once, 'beside "Ask first"');
  }
});

test('access.words: the apps have the same sentences, word for word', () => {
  // The tests of the apps read this file too, so neither side can change its sentence alone. What it says of messages is
  // held against what goes out in `test/outbound/said-of-sending.test.ts`.
  const file = new URL('../../../proto/fixtures/access-words.json', import.meta.url);
  const { onlyReads, noneSends: built } = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
  assert.equal(onlyReads, ONLY_READS);
  assert.notEqual(noneSends(), built, 'here is no part that sends without a tap, and the sheet says so');
});

test('access.words: a bot that only looks things up tells a server what it looks for, and the words say so', async (t) => {
  const p = await start(t);
  p.item('bot_permission', 'primary.mode', 'read_only');
  const { diff } = await stage(p, setting(ON, 'full_access'));
  assert.ok(diff.includes(ONLY_READS));
  assert.doesNotMatch(diff, /sends nothing/);
  for (const mode of ['read_only', 'run_everything']) {
    const words = ofBot('primary.mode', mode)?.join(' ') ?? '';
    assert.doesNotMatch(words, /sends nothing/, mode);
    assert.match(words, /tools? of (an )?outside services?/, mode);
  }
});

test('access.words: the sheet and the page tell a signed permission from a bot that only looks things up', async (t) => {
  const p = await start(t);
  const ONLY =
    /^Only looking things up is the mode of (.+)\. Whatever you sign here, such a bot changes nothing/m;
  const every = setting(ON, 'full_access');
  const alone = setting(ON, 'primary.full_access');
  const shown = async (item: JsonObject): Promise<string> => (await stage(p, item)).diff;
  /** The bots that the page says only look things up. */
  const page = async (): Promise<string[]> => {
    const { fullAccess } = await p.route<{ fullAccess: { bots: { bot: string; onlyReads?: boolean }[] } }>(
      'GET /policy',
      {},
    );
    return fullAccess.bots.filter((b) => b.onlyReads === true).map((b) => b.bot);
  };
  for (const mode of ['read_only', 'ask', 'run_everything']) {
    p.item('thing_setting', 'full_access', 'ask_first');
    p.item('bot_permission', 'primary.mode', mode);
    const reads = mode === 'read_only';
    assert.equal(ONLY.exec(await shown(every))?.[1], reads ? 'primary' : undefined, mode);
    const own = await shown(alone);
    assert.equal(ONLY.test(own), reads, mode);
    assert.equal(
      /It works without asking about your own things, also when you are away/.test(own),
      !reads,
      mode,
    );
    assert.deepEqual(await page(), reads ? ['primary'] : [], mode);

    turnOn(p, ['known']);
    for (const attended of [1, 0]) {
      const w = await p.atWork({ thread: p.thread(), mode, attended });
      const { answer, rules } = await p.judge(w.ctx, draft(p));
      assert.equal(answer, reads ? 'block' : 'allow', `${mode} ${String(attended)}`);
      if (reads)
        assert.deepEqual(
          rules.map((r) => r.ruleId),
          ['mode.read_only'],
        );
      await w.end();
    }
  }
});

test('access.settings: only a signature turns it on, and each narrowing holds at once', async (t) => {
  await t.test('a row that nobody signed gives nothing (ST-99)', async (t) => {
    const p = await start(t);
    const w = await p.atWork();
    turnOn(p, ['known']);
    assert.equal(await answerOf(p, w), 'allow');
    for (const key of ['full_access', 'send.known']) {
      turnOn(p, ['known']);
      p.tx((t) => t.prepare('UPDATE policy_items SET signature = NULL WHERE key = ?').run([key]));
      assert.equal(await answerOf(p, w), 'ask', key);
    }
    // Nor does another list under the signature of this one.
    turnOn(p, ['known']);
    const other = JSON.stringify({ choice: 'on', manifest: '0'.repeat(64) });
    p.tx((t) => t.prepare("UPDATE policy_items SET value = ? WHERE key = 'full_access'").run([other]));
    assert.equal(p.port('access').on('primary'), false);
  });
  await t.test('what is no choice is refused', async (t) => {
    const p = await start(t);
    const bad: [string, Json][] = [
      ...(['on', true, { choice: 'on' }, { ...ON, more: 1 }] as Json[]).map((v): [string, Json] => [
        'full_access',
        v,
      ]),
      ['send.known', 'always'],
    ];
    for (const [key, value] of bad)
      assert.equal(reasonOf(await settled(() => stage(p, setting(value, key)))), 'invalid_argument', key);
    assert.equal(reasonOf(await settled(() => stage(p, setting('send', 'send.everybody')))), 'unsupported');
    const old = { choice: 'on', manifest: '1'.repeat(64) };
    assert.equal(reasonOf(await settled(() => stage(p, setting(old, 'full_access')))), 'conflict');
  });
  await t.test('one bot for itself, and back with one tap', async (t) => {
    const p = await start(t);
    turnOn(p, ['known']);
    const a = await stage(p, setting('ask_first', 'primary.full_access'));
    assert.equal(a.inForce, true);
    const on = (bot: string): boolean => p.port('access').on(bot);
    assert.deepEqual([on('primary'), on('writer')], [false, true]);
    // Without a choice of its own it goes by that of all, which is wider, so it is signed.
    const b = await stage(p, setting(null, 'primary.full_access'));
    assert.equal(b.inForce, undefined);
    assert.equal(on('primary'), false);
    await confirm(p, b);
    assert.equal(on('primary'), true);
    // The one tap for every bot.
    await stage(p, setting('ask_first', 'full_access'));
    assert.deepEqual([on('primary'), on('writer')], [false, false]);
  });
  await t.test('one bot alone has it', async (t) => {
    const p = await start(t);
    turnOn(p, [], FIXTURES, 'writer.full_access');
    assert.deepEqual(
      ['primary', 'writer'].map((b) => p.port('access').on(b)),
      [false, true],
    );
  });
  await t.test('narrower holds also for what waits in its undo time', async (t) => {
    for (const narrow of [
      setting('ask_first', 'full_access'),
      setting('show', 'send.known'),
      setting('ask_first', 'primary.full_access'),
    ]) {
      const p = await start(t);
      turnOn(p, ['known']);
      const w = await p.atWork();
      const { action } = await p.propose(w.ctx, draft(p));
      assert.equal(action?.state, 'approved');
      assert.equal((await stage(p, narrow)).inForce, true);
      const sent = await settled(() => p.send(w.ctx, action.id));
      assert.equal(reasonOf(sent), 'needs_approval');
      assert.deepEqual([p.service.done, p.action(action.id).state], [[], 'superseded']);
      assert.equal(p.cards('approval').length, 1);
    }
  });
});

test('access.never: what is never free stays so with everything on', async (t) => {
  const p = await start(t);
  turnOn(p, ['known', 'wrote_first', 'new', 'group', 'public', 'site']);
  const w = await p.atWork();
  const to = (o: Partial<Audience>, more: Partial<Call> = {}): Call =>
    other({ target: { path: '/x', audience: audience(o) }, ...more });
  const someone = { recipients: [{ account: p.mail, handle: KNOWN }] };
  assert.equal((await p.judge(w.ctx, to(someone))).answer, 'allow');
  const risks = ['install_extension', 'permanent_delete', 'credential_release', 'lint_failed_twice'] as const;
  for (const risk of [...risks, 'something_new' as (typeof risks)[number]]) {
    const d = await p.judge(w.ctx, to(someone, { risks: [risk] }));
    assert.deepEqual([d.answer, d.floor], ['ask', true], risk);
  }
  assert.equal((await p.judge(w.ctx, to(someone, { risks: ['purchase'] }))).answer, 'block');
  const spaces = { labels: { spaces: ['personal'], private: true, untrusted: false, privateSources: [] } };
  assert.equal((await p.judge(w.ctx, to(someone), spaces)).answer, 'ask');
});

test('access.audience: it is taken again at dispatch, and another one is another question', async (t) => {
  for (const by of ['policy', 'owner'] as const)
    await t.test(by, async (t) => {
      const now: { audience: Audience } = { audience: { recipients: [], group: false, public: false } };
      const { p } = await changesStart(t, (h) => {
        wireAccess(h);
        registerAudience('fixture_card_send', 'send', () => now.audience);
        registerAudience('fixture_send', 'send', () => now.audience);
      });
      now.audience.recipients = [{ account: p.slack, handle: 'U1' }];
      p.known(p.slack, 'U1', 'C1', 'U2');
      turnOn(p, by === 'policy' ? ['known'] : []);
      const w = await p.atWork();
      const { action } = await p.propose(w.ctx, send(post(p.slack), 'Hello', { draftHolds: true }));
      assert.ok(action !== null);
      if (by === 'owner') p.decide(action.id, 'once');
      assert.deepEqual(p.action(action.id).facts.audience, now.audience);
      assert.equal('audience' in p.action(action.id).decision, false, 'who gets it is content');
      // Known as well, but not the one it was judged for.
      now.audience.recipients = [...now.audience.recipients, { account: p.slack, handle: 'U2' }];
      assert.equal(reasonOf(await settled(() => p.send(w.ctx, action.id))), 'needs_approval');
      assert.deepEqual(p.service.done, []);
      const [open] = p.cards('approval').filter((c) => c.state === 'open');
      const next = p.action(open?.body['actionId'] as string);
      assert.deepEqual(next.facts.audience, now.audience);
      p.decide(next.id, 'once');
      assert.equal((await p.send(w.ctx, next.id)).state, 'confirmed');
    });
});

test('access.new_version: one card asks for what is new, once', async (t) => {
  const newer = manifestOf(2, ...FIXTURES.on, onRow('fixture_open.open', 'others', 'web.search'));
  const p = await start(t, manifests(FIXTURES, newer));
  turnOn(p, ['known']);
  const w = await p.atWork();
  const offer = (): JsonObject[] =>
    p
      .cards('proposal')
      .filter((c) => c.state === 'open')
      .map((c) => c.body);
  p.tx((t) => p.port('policyChanges').offerAgain(t));
  p.tx((t) => p.port('policyChanges').offerAgain(t));
  const [card, ...more] = offer();
  assert.deepEqual([more.length, waiting(p).length], [0, 1]);
  assert.equal(card?.['fullAccess'], true);
  assert.match(card['oneLine'] as string, /can do more with full access/);
  assert.match(card?.['diff'] as string, /with what is new in this version:\n• Search the web/);
  assert.doesNotMatch(card?.['diff'] as string, /What stays off/);
  assert.equal(await answerOf(p, w), 'allow', 'what was signed before goes on');

  await t.test('"Not now" is kept', () => {
    const id = card?.['proposalId'] as string;
    p.tx((t) => p.port('policyChanges').decline(t, id, undefined, p.phone.deviceId));
    p.tx((t) => p.port('policyChanges').offerAgain(t));
    assert.deepEqual(offer(), []);
  });
});
