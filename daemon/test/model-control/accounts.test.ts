/**
 * Several accounts at one company, through the whole daemon (R-148): what each has left and when it is full again, who
 * goes on when one is at its limit, with Manual and with Automatic, and everything that Automatic may never do.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ErrorBody, JsonObject } from '@xinu/proto';
import { behind } from '../../src/model-control/resolver.ts';
import type { ModelRef } from '../../src/models/types.ts';
import { forgetAccount, rememberAccount } from '../../src/runtime/claude-plan/billing.ts';
import { PlanLeaves } from '../../src/runtime/plan-leaves.ts';
import { readRun } from '../../src/engine/rows.ts';
import { until } from '../support/engine-start.ts';
import { saidIn, sends } from '../support/model-away.ts';
import {
  BACKUP,
  HOUR,
  MINUTE,
  PERSONAL,
  type PlanAccounts,
  SPARE,
  accountOf,
  accountsPage,
  allows,
  limitFrames,
  limited,
  planAccounts,
  slugOf,
  stateOf,
  switching,
  toldIn,
  useFirst,
} from '../support/plan-accounts.ts';
import { type Step, answers, callsTool, resultOk, say } from '../support/plan-daemon.ts';
import { type SignIn, accountId } from '../support/sign-in.ts';
import { notMe, pairAtHost, posting, told } from '../support/strangers.ts';
import { leftToAutomatic } from '../support/three-models.ts';
import { fixed, main, says, second } from '../support/two-models.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const pool = (d: PlanAccounts) => d.host.port('accountPool');
const states = (d: PlanAccounts): Record<string, string> =>
  d.store.readTx((r) =>
    Object.fromEntries(
      pool(d)
        .accounts(r)
        .map((a) => [a.label, a.status]),
    ),
  );
const picked = (d: PlanAccounts, profile?: string): string => {
  const ref = { ...main, ...(profile === undefined ? {} : { profile }) };
  const got = d.store.readTx((r) => pool(d).pick(r, ref, d.policy));
  return 'ref' in got ? (got.ref.profile ?? '') : got.no.why;
};
/** Which model would answer everywhere now, and the sentence that says why. */
const resolved = async (d: PlanAccounts): Promise<{ outcome: string; why: string; now?: unknown }> => {
  const answer = await d.phone.call('GET', '/models/choice?role=talk&scope=everyone');
  return (answer as unknown as { resolved: { outcome: string; why: string; now?: unknown } }).resolved;
};
/** A talk of its own with one message, until its run rests. */
async function asks(d: PlanAccounts, text = 'Hello'): Promise<{ run: string; state: string; said: string }> {
  const run = await sends(d, await d.thread(), text);
  const state = await d.settled(run);
  return { run, state, said: saidIn(d, run).join('\n') };
}
/** A paid key that no bot has been given, with the same model. */
const KEY: Omit<SignIn, 'baseUrl' | 'keyName'> = {
  id: 'K',
  label: 'A paid key',
  slug: 'keyed',
  wire: 'openai_compatible',
  model: 'main',
  role: 'writing',
};

test('accounts.automatic: at a limit the same message goes on with the other account, and the first one comes back at its reset', async (t) => {
  const d = await planAccounts(t, {
    [PERSONAL]: [limited(), answers('From Personal.')],
    [BACKUP]: [answers('From Backup.')],
  });
  await switching(d, 'automatic');
  const first = await asks(d);
  assert.deepEqual([first.state, first.said], ['succeeded', 'From Backup.'], d.lines.slice(-12).join(''));
  assert.deepEqual(d.asked(), [PERSONAL, BACKUP]);
  assert.deepEqual(states(d), { 'Claude Personal': 'exhausted', 'Claude Backup': 'available' });
  const page = await accountsPage(d);
  const [full, next] = [page.of(PERSONAL).account, page.of(BACKUP).account];
  assert.ok((full?.resetsAt ?? 0) > d.host.clock.now(), 'when it is full again');
  assert.match(full?.words ?? '', /^at its limit, back in (1 h|59 min|1 h 1 min), /);
  assert.deepEqual([full?.role, next?.role], ['backup', 'active']);
  assert.match(page.accounts.summary, /^Claude Personal: at its limit, .+; Claude Backup: ready$/);

  // While it is held it is not asked once more.
  assert.equal((await asks(d)).said, 'From Backup.');
  assert.deepEqual(d.asked(), [PERSONAL, BACKUP, BACKUP]);

  await d.waited(HOUR + MINUTE);
  assert.deepEqual(states(d), { 'Claude Personal': 'available', 'Claude Backup': 'available' });
  assert.equal((await asks(d)).said, 'From Personal.');
  assert.equal(d.asked().at(-1), PERSONAL, 'nobody had to switch back');
});

test('accounts.manual: without the word of the owner nothing moves, and with one tap it goes on', async (t) => {
  const d = await planAccounts(t, { [PERSONAL]: [limited()], [BACKUP]: [answers('From Backup.')] });
  const page = await accountsPage(d);
  assert.equal(page.accounts.switching, 'manual', 'until the owner chooses');
  const { run, state } = await asks(d);
  assert.equal(state, 'needs_owner');
  assert.deepEqual(d.asked(), [PERSONAL], 'the other account has not been asked');
  const { outcome, why } = await resolved(d);
  assert.equal(outcome, 'exhausted');
  assert.match(why, /Claude Backup still has room: put it first under your models\.$/);

  await useFirst(d, BACKUP);
  await until('what waited has gone on', () => stateOf(d, run) === 'succeeded', 20_000);
  assert.deepEqual(saidIn(d, run), ['From Backup.']);
  assert.deepEqual(d.asked(), [PERSONAL, BACKUP]);
  // It is the owner's choice from now on, and no stand-in until the other one is back.
  await d.waited(HOUR + MINUTE);
  assert.equal((await asks(d)).said, 'From Backup.');
});

test('accounts.manual: Automatic that is taken back moves nothing any more', async (t) => {
  const d = await planAccounts(t, { [PERSONAL]: [limited()], [BACKUP]: [answers('From Backup.')] });
  await switching(d, 'automatic');
  await switching(d, 'manual');
  assert.equal((await asks(d)).state, 'needs_owner');
  assert.deepEqual(d.asked(), [PERSONAL]);
});

test('accounts.chosen: a model with its account that the owner picks later comes before the one that was put first', async (t) => {
  const d = await planAccounts(t, { [PERSONAL]: [answers('P.')], [BACKUP]: [answers('B.')] });
  await useFirst(d, BACKUP);
  assert.equal((await asks(d)).said, 'B.');
  const id = await d.thread();
  await d.waited(MINUTE);
  const choice = fixed({ ...main, profile: PERSONAL });
  await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice });
  const run = await sends(d, id, 'Hello');
  assert.equal(await d.settled(run), 'succeeded');
  assert.deepEqual(saidIn(d, run), ['P.']);
});

test('accounts.most_room: of several the one with the most left takes over, and one that is nearly full comes last', async (t) => {
  const warns = (pct: number, until: number, text: string) => () =>
    Promise.resolve([
      {
        type: 'rate_limit_event' as const,
        rate_limit_info: { status: 'allowed_warning' as const, resetsAt: until, utilization: pct },
      },
      say(text),
      resultOk(),
    ]);
  const d = await planAccounts(
    t,
    {
      [PERSONAL]: [limited()],
      [BACKUP]: [warns(95, Date.now() + 3 * HOUR, 'B.')],
      [SPARE]: [warns(40, Date.now() + 3 * HOUR, 'S.')],
    },
    { accounts: [PERSONAL, BACKUP, SPARE] },
  );
  // Each says once what it has left.
  for (const account of [BACKUP, SPARE]) {
    await useFirst(d, account);
    await asks(d);
  }
  const page = await accountsPage(d);
  assert.deepEqual(
    [BACKUP, SPARE].map((id) => [page.of(id).account?.leftPct, page.of(id).account?.status]),
    [
      [5, 'near_limit'],
      [60, 'available'],
    ],
  );
  await useFirst(d, PERSONAL);
  await switching(d, 'automatic');
  assert.equal((await asks(d)).said, 'S.');
  assert.equal(d.asked().at(-1), SPARE);
});

test('accounts.never: Automatic passes over what the owner has not let it use, whatever the reason', async (t) => {
  const d = await planAccounts(t, { [PERSONAL]: [answers('P.')] }, { keys: [KEY] });
  await switching(d, 'automatic');
  d.fills(PERSONAL, d.host.clock.now() + HOUR);
  const row = (sql: string) => () => d.store.tx((tx) => void tx.prepare(sql).run([BACKUP]));
  const barriers: [string, () => void, () => void, string | undefined][] = [
    [
      'another space or person (R-248)',
      () => allows(d, BACKUP, { mayUse: false }),
      () => allows(d, BACKUP),
      'available',
    ],
    [
      'something may be paid beside the plan',
      () => allows(d, BACKUP, { overage: true }),
      () => allows(d, BACKUP),
      'disabled',
    ],
    [
      'paused',
      row('UPDATE accounts SET paused = 1 WHERE id = ?'),
      row('UPDATE accounts SET paused = 0 WHERE id = ?'),
      'paused',
    ],
  ];
  for (const [name, put, take, status] of barriers) {
    assert.equal(picked(d), BACKUP, `before: ${name}`);
    put();
    assert.equal(states(d)['Claude Backup'], status, name);
    assert.equal(picked(d), 'limit', name);
    assert.equal(picked(d, PERSONAL), 'limit', name);
    const { outcome, now = null } = await resolved(d);
    assert.deepEqual([outcome, now], ['exhausted', null], name);
    take();
  }
  // Nobody is signed in there any more.
  d.store.tx((tx) => forgetAccount(tx, BACKUP));
  assert.equal(states(d)['Claude Backup'], 'signed_out');
  assert.equal(picked(d), 'limit');
  assert.deepEqual(d.asked(), []);
  assert.equal(d.script.seen.length, 0, 'the key that is paid by use was not asked either');
});

test('accounts.other_space: a run does not reach an account that its space may not use (R-248)', async (t) => {
  const d = await planAccounts(t, { [PERSONAL]: [limited()] });
  await switching(d, 'automatic');
  allows(d, BACKUP, { mayUse: false });
  const { run, state } = await asks(d);
  assert.equal(state, 'needs_owner', d.lines.slice(-12).join(''));
  assert.deepEqual(d.asked(), [PERSONAL]);
  assert.doesNotMatch(toldIn(d, run), /Claude Backup/, 'nor is its name said there');
});

test('accounts.never_paid: with every plan at its limit no key is asked, and the owner reads which account is back first', async (t) => {
  const d = await planAccounts(
    t,
    { [PERSONAL]: [limited(2 * HOUR)], [BACKUP]: [limited(HOUR), answers('From Backup.')] },
    { keys: [KEY] },
  );
  await switching(d, 'automatic');
  const { run, state } = await asks(d);
  assert.equal(state, 'needs_owner', d.lines.slice(-12).join(''));
  assert.deepEqual(d.asked(), [PERSONAL, BACKUP], 'each of them once');
  assert.equal(d.script.seen.length, 0, 'nothing was paid');
  const ALL = /All Claude accounts have hit their limit\. Claude Backup is back first, /;
  assert.match(toldIn(d, run), ALL);
  assert.match((await resolved(d)).why, ALL);
  const got = d.store.readTx((r) => pool(d).pick(r, main, d.policy));
  assert.ok('no' in got);
  assert.equal(got.no.earliest?.id, BACKUP);
  assert.match(got.no.message, ALL);

  await d.waited(HOUR + MINUTE);
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', 'it goes on by itself');
  assert.deepEqual(saidIn(d, run), ['From Backup.']);
});

test('accounts.key_in_list: a key goes on after the plans only where the owner has put it there', async (t) => {
  const behind: typeof KEY = { ...KEY, model: 'second', slug: 'other', role: 'primary' };
  const d = await planAccounts(
    t,
    { [PERSONAL]: [limited()], [BACKUP]: [limited()] },
    { keys: [behind], native: [says('other', 'From the key.')] },
  );
  const id = await d.thread();
  const choice = fixed({ ...main, profile: PERSONAL }, second);
  await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice });
  await switching(d, 'automatic');
  const run = await sends(d, id, 'Hello');
  assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-12).join(''));
  assert.deepEqual(d.asked(), [PERSONAL, BACKUP], 'the other plan stands before what is paid');
  assert.deepEqual(saidIn(d, run), ['From the key.']);
});

test('accounts.one_login: two sign-ins with the same account are one limit, also with Automatic', async (t) => {
  const d = await planAccounts(t, { [PERSONAL]: [limited()] }, { isOne: true });
  await switching(d, 'automatic');
  assert.equal((await asks(d)).state, 'needs_owner');
  assert.deepEqual(d.asked(), [PERSONAL]);
});

test('accounts.acted: after a tool has run the turn is not begun again with another account', async (t) => {
  const desk = fakeTool('desk', { write: {} });
  const d = await planAccounts(
    t,
    {
      [PERSONAL]: [callsTool('desk', 'write', { text: 'hi' }, limitFrames(Date.now() + HOUR))],
      [BACKUP]: [answers('From Backup.')],
    },
    { tools: [desk] },
  );
  await switching(d, 'automatic');
  const { state } = await asks(d, 'Write it down.');
  assert.notEqual(state, 'succeeded');
  assert.equal(desk.ran.length, 1);
  assert.deepEqual(d.asked(), [PERSONAL], 'what has acted goes on where it is');
});

/** The run waits for a limit, and not for the owner's yes. */
const waitsForLimit = (d: PlanAccounts, run: string): boolean =>
  d.rows("SELECT id FROM runs WHERE id = ? AND state = 'needs_owner' AND needs = 'limit'", run).length === 1;

test('accounts.sent_once: after something was sent outside the turn stays with its account, and it is sent once', async (t) => {
  const post = posting();
  const d = await planAccounts(
    t,
    {
      [PERSONAL]: [callsTool('post', 'send', { text: 'hi' }), limited(), answers('It is sent.')],
      [BACKUP]: [answers('From Backup.')],
    },
    { tools: [post] },
  );
  await switching(d, 'automatic');
  const { run, state } = await asks(d, 'Tell them.');
  assert.equal(state, 'needs_owner');
  assert.equal(post.ran.length, 0, 'nothing runs before the yes');
  // What was approved runs before the model is asked again, and then its account is at its limit.
  await d.approve();
  await until('it has come to rest at the limit', () => waitsForLimit(d, run) || d.asked().includes(BACKUP));
  assert.equal(post.ran.length, 1);
  assert.ok(!d.asked().includes(BACKUP), 'the other account does not take over what has acted');

  await d.waited(HOUR + MINUTE);
  await until('the run has ended', () => stateOf(d, run) === 'succeeded', 20_000);
  assert.ok(!d.asked().includes(BACKUP));
  assert.equal(post.ran.length, 1, 'the effect is there once');
  assert.deepEqual(
    d.rows('SELECT state FROM actions').map((a) => a['state']),
    ['confirmed'],
  );
  assert.match(saidIn(d, run).join('\n'), /It is sent\./);
});

/** As many calls as make work long, and then the limit of its account (LN-29). */
const MANY = 12;
const readsMany =
  (ms: number): Step =>
  async (opts) => {
    const def = opts.mcpServers['xinu']?.tools.find((x) => x.name === 'desk');
    for (let n = 0; n < MANY; n++) await def?.handler({ operation: 'read', args: { n } });
    return limitFrames(Date.now() + ms);
  };
const reading = () => fakeTool('desk', { read: { does: ({ n }) => words(`page ${JSON.stringify(n)}`) } });

test('accounts.long: long work that has acted stays with its account too, and moves only when the owner says so', async (t) => {
  const desk = reading();
  const d = await planAccounts(
    t,
    { [PERSONAL]: [readsMany(HOUR)], [BACKUP]: [answers('All twelve are read.')] },
    { tools: [desk] },
  );
  await switching(d, 'automatic');
  const { run, state } = await asks(d, 'Read all twelve.');
  assert.equal(state, 'needs_owner', d.lines.slice(-12).join(''));
  assert.equal(desk.ran.length, MANY);
  assert.deepEqual(d.asked(), [PERSONAL], 'the other account does not take over what has acted');
  assert.ok(waitsForLimit(d, run));

  await d.waited(MINUTE);
  await useFirst(d, BACKUP);
  await until('it has gone on where the owner has put it', () => stateOf(d, run) === 'succeeded', 20_000);
  assert.deepEqual(d.asked(), [PERSONAL, BACKUP]);
  assert.equal(desk.ran.length, MANY, 'nothing was done twice');
  assert.match(saidIn(d, run).join('\n'), /All twelve are read\./);
});

test('accounts.stays: what has acted at the second account does not go back to the first one when that is free again', async (t) => {
  const desk = reading();
  const d = await planAccounts(
    t,
    {
      [PERSONAL]: [limited(HOUR), answers('From Personal.')],
      [BACKUP]: [readsMany(3 * HOUR), answers('From Backup.')],
    },
    { tools: [desk] },
  );
  await switching(d, 'automatic');
  const { run, state } = await asks(d, 'Read all twelve.');
  assert.equal(state, 'needs_owner', d.lines.slice(-12).join(''));
  assert.deepEqual(d.asked(), [PERSONAL, BACKUP], 'before anything was done it could still move');
  await d.waited(HOUR + MINUTE);
  assert.equal(states(d)['Claude Personal'], 'available');
  assert.equal(stateOf(d, run), 'needs_owner');
  await d.waited(2 * HOUR);
  await until('its own account is back', () => stateOf(d, run) === 'succeeded', 20_000);
  assert.deepEqual(d.asked(), [PERSONAL, BACKUP, BACKUP]);
  assert.equal(desk.ran.length, MANY);
});

/** Who its program says is signed in at an account. */
type Login = { email?: string; organization: string };
const isAt = (d: PlanAccounts, account: string, who: Login): void =>
  d.store.tx((tx) => rememberAccount(tx, account, who, d.host.clock.now()));
const named = (account: string): Login => ({
  email: `${slugOf(account)}@example.test`,
  organization: 'Acme',
});
/** Its program names the organisation alone, and no address. */
const UNNAMED: Login = { organization: 'Acme' };
const pauses = (d: PlanAccounts, account: string, is: number): void =>
  d.store.tx((tx) => void tx.prepare('UPDATE accounts SET paused = ? WHERE id = ?').run([is, account]));

test('accounts.unknown: nobody takes over by themselves while it is not known that they are somebody else', async (t) => {
  const d = await planAccounts(t, { [PERSONAL]: [answers('P.')] });
  await switching(d, 'automatic');
  /** Asked with the first account named, and that one cannot answer. `nobody`: what is said then. */
  const check = (when: string, nobody: string): void => {
    assert.equal(picked(d, PERSONAL), BACKUP, `${when}, two logins that are known`);
    isAt(d, BACKUP, UNNAMED);
    assert.equal(picked(d, PERSONAL), nobody, `${when}, who is at the next one is not known`);
    isAt(d, BACKUP, named(PERSONAL));
    assert.equal(picked(d, PERSONAL), nobody, `${when}, the same login twice`);
    isAt(d, BACKUP, named(BACKUP));
    isAt(d, PERSONAL, UNNAMED);
    assert.equal(picked(d, PERSONAL), nobody, `${when}, who was at the first one is not known`);
    isAt(d, PERSONAL, named(PERSONAL));
    assert.equal(picked(d, PERSONAL), BACKUP, `${when}, both are known again`);
  };
  pauses(d, PERSONAL, 1);
  check('out of reach', 'unusable');
  pauses(d, PERSONAL, 0);
  d.fills(PERSONAL, d.host.clock.now() + HOUR);
  check('at its limit', 'limit');
  assert.deepEqual(d.asked(), []);
});

const SONNET = 'claude-sonnet-5-6';
const OPUS = 'claude-opus-5-6';
const at = (account: string): ModelRef => ({ provider: slugOf(account), model: SONNET, profile: account });
/** Two accounts, the first one put first, with switching and the model of a talk both left to Xinu Bot. */
async function allAutomatic(t: TestContext) {
  const steps = { [PERSONAL]: [answers('From Personal.')], [BACKUP]: [answers('From Backup.')] };
  const d = await planAccounts(t, steps, { model: SONNET });
  await useFirst(d, PERSONAL);
  await switching(d, 'automatic');
  const threadId = await leftToAutomatic(d, null);
  /** What the picker and the resolver make of it: who answers now, who else may be asked, and the sentence for the owner. */
  const found = () => {
    const { now, chain, why, mode } = d.host
      .port('modelChoice')
      .resolve('talk', { space: 'personal', threadId });
    assert.equal(mode, 'automatic');
    return { now: now?.profile ?? null, chain: chain.map((ref) => ref.profile), why };
  };
  /** What the chain itself says of a list of both, whoever wrote that. */
  const listed = (): string | null => {
    const both = d.host.port('modelControl').choices([at(PERSONAL), at(BACKUP)], d.policy);
    return both.find((c) => c.skipped === undefined)?.ref.profile ?? null;
  };
  const answerTo = async (text: string): Promise<string> => {
    const run = await sends(d, threadId, text);
    await d.settled(run);
    return saidIn(d, run).join('\n');
  };
  // Without that the first account would be no candidate at all, and nothing below would say anything.
  assert.deepEqual([found().now, listed()], [PERSONAL, PERSONAL], 'the first account answers while it can');
  return { d, found, listed, answerTo };
}

test('accounts.left_to_automatic: with the model left to Automatic too, an account that may be the same one is in no chain', async (t) => {
  const { d, found, listed } = await allAutomatic(t);
  const nobody = (when: string): void => {
    const { now, chain } = found();
    assert.equal(now, null, when);
    assert.ok(!chain.includes(BACKUP), `${when}: nor does it stand in the chain`);
    assert.equal(listed(), null, `${when}: nor does a chain with both lead there`);
  };
  const check = (when: string): void => {
    assert.deepEqual([found().now, listed()], [BACKUP, BACKUP], `${when}, two logins that are known`);
    isAt(d, BACKUP, UNNAMED);
    nobody(`${when}, who is at the next one is not known`);
    isAt(d, BACKUP, named(PERSONAL));
    nobody(`${when}, the same login twice`);
    isAt(d, BACKUP, named(BACKUP));
    isAt(d, PERSONAL, UNNAMED);
    nobody(`${when}, who was at the first one is not known`);
    isAt(d, PERSONAL, named(PERSONAL));
    assert.equal(found().now, BACKUP, `${when}, both are known again`);
  };
  pauses(d, PERSONAL, 1);
  check('paused');
  // Two sign-ins with one login are one account with Manual as well.
  isAt(d, BACKUP, named(PERSONAL));
  await switching(d, 'manual');
  nobody('Manual, paused, the same login twice');
  await switching(d, 'automatic');
  isAt(d, BACKUP, named(BACKUP));
  pauses(d, PERSONAL, 0);

  d.loses(PERSONAL);
  check('its sign-in is refused');
  d.finds(PERSONAL);
  assert.equal(found().now, PERSONAL);

  // The one that is out stands behind the other one, so the other one takes over from nobody.
  const control = d.host.port('modelControl');
  const why = (order: ModelRef[]) => behind(control, order, at(PERSONAL), d.policy)?.why;
  isAt(d, BACKUP, UNNAMED);
  d.loses(BACKUP);
  assert.equal(why([at(PERSONAL), at(BACKUP)]), undefined);
  assert.equal(why([at(BACKUP), at(PERSONAL)]), 'policy');
  d.finds(BACKUP);
  isAt(d, BACKUP, named(BACKUP));

  d.fills(PERSONAL, d.host.clock.now() + HOUR);
  check('at its limit');
  assert.deepEqual(d.asked(), []);
});

test('accounts.left_signed_out: a first account that is paused or signed out is still the one that another is compared with', async (t) => {
  const { d, found, listed, answerTo } = await allAutomatic(t);
  isAt(d, BACKUP, UNNAMED);
  pauses(d, PERSONAL, 1);
  assert.notEqual(await answerTo('Hello'), 'From Backup.');
  pauses(d, PERSONAL, 0);
  // With the login its name goes too, so nobody can say any more that the other one is somebody else.
  isAt(d, BACKUP, named(BACKUP));
  d.store.tx((tx) => forgetAccount(tx, PERSONAL));
  assert.equal(states(d)['Claude Personal'], 'signed_out');
  assert.notEqual(await answerTo('Hello again'), 'From Backup.');
  assert.ok(!d.asked().includes(BACKUP), 'its program was never started');
  assert.equal(listed(), null);
  const { now, chain, why } = found();
  assert.deepEqual([now, chain], [null, []]);
  assert.match(why, /Claude Backup\) may be the same account as one that cannot answer\. Put it first/);

  // The word of the owner settles it.
  await useFirst(d, BACKUP);
  assert.equal(found().now, BACKUP);
  assert.match(await answerTo('And now?'), /From Backup\./);
});

test('accounts.left_outage: when the first account cannot be reached a message goes on only with one that is known as another', async (t) => {
  const { d, answerTo } = await allAutomatic(t);
  const backup = (): number => d.asked().filter((account) => account === BACKUP).length;
  d.loses(PERSONAL);
  assert.equal(await answerTo('One'), 'From Backup.');
  assert.equal(backup(), 1);
  for (const who of [named(PERSONAL), UNNAMED]) {
    d.loses(PERSONAL);
    isAt(d, BACKUP, who);
    assert.doesNotMatch(await answerTo('Once more'), /From Backup\./);
    assert.equal(backup(), 1, 'it was not asked again');
  }
});

const keepsTo = (d: PlanAccounts, account: string | null): Promise<JsonObject> =>
  d.phone.change('POST', '/models/agent', {
    ...{ bot: 'primary', only: account === null ? null : { profile: account } },
  });
test('kept.account: a bot that is kept to one account is not taken on by another one of the company, with Automatic either', async (t) => {
  const d = await planAccounts(t, { [PERSONAL]: [limited()], [BACKUP]: [answers('From Backup.')] });
  await switching(d, 'automatic');
  await keepsTo(d, PERSONAL);
  assert.notEqual((await asks(d)).state, 'succeeded');
  assert.deepEqual(d.asked(), [PERSONAL], 'the other account is another agent');
  // The same with nothing to keep the bot.
  await keepsTo(d, null);
  assert.equal((await asks(d)).said, 'From Backup.');
});

test('kept.account: a bot that is kept to the second account takes over from nobody, so the limit of the first one bars it not', async (t) => {
  const { d, found, answerTo } = await allAutomatic(t);
  await switching(d, 'manual');
  d.fills(PERSONAL, d.host.clock.now() + HOUR);
  assert.equal(found().now, null, 'with Manual nobody takes over');
  await keepsTo(d, BACKUP);
  assert.equal(await answerTo('Hello'), 'From Backup.');
  assert.deepEqual(d.asked(), [BACKUP]);
});

const TO_SONNET = 'Use sonnet for this: what is a good name for a boat?';
test('named.account: a model that is named goes on with the other account where the owner lets that take over', async (t) => {
  const steps = { [PERSONAL]: [limited()], [BACKUP]: [answers('From Backup.')] };
  const d = await planAccounts(t, steps, { model: SONNET });
  await switching(d, 'automatic');
  const { state, said } = await asks(d, TO_SONNET);
  assert.deepEqual([state, said], ['succeeded', 'From Backup.'], d.lines.slice(-12).join(''));
  assert.deepEqual(d.asked(), [PERSONAL, BACKUP]);
});

test('named.account: with Manual a model that is named is asked at no other account', async (t) => {
  const steps = { [PERSONAL]: [limited()], [BACKUP]: [answers('From Backup.')] };
  const d = await planAccounts(t, steps, { model: SONNET });
  assert.notEqual((await asks(d, TO_SONNET)).state, 'succeeded');
  assert.deepEqual(d.asked(), [PERSONAL]);
});

/** All were allowed in the same moment. The owner allowed this one later, so it stands behind the first. */
const standsSecond = (d: PlanAccounts, account: string): void =>
  d.store.tx(
    (tx) =>
      void tx
        .prepare('UPDATE policy_items SET created_at = created_at + 1 WHERE key = ?')
        .run([`personal/${slugOf(account)}`]),
  );

test('accounts.left_all_full: with Manual and nobody put first, two accounts at their limits leave the reset of the first to wait for', async (t) => {
  const steps = { [PERSONAL]: [answers('From Personal.')], [BACKUP]: [answers('From Backup.')] };
  const d = await planAccounts(t, steps, { model: SONNET });
  standsSecond(d, BACKUP);
  const threadId = await leftToAutomatic(d, null);
  const found = () => d.host.port('modelChoice').resolve('talk', { space: 'personal', threadId });
  assert.equal(found().now?.profile, PERSONAL);
  const back = d.host.clock.now() + 2 * HOUR;
  d.fills(PERSONAL, back);
  // The other one is back sooner, and with Manual that is still no reason to go there.
  d.fills(BACKUP, d.host.clock.now() + HOUR);
  const { outcome, chain, skipped } = found();
  assert.equal(outcome, 'exhausted');
  assert.deepEqual(
    chain.map((ref) => ref.profile),
    [PERSONAL],
  );
  assert.deepEqual(
    skipped.map((s) => [s.ref.profile, s.until]),
    [[PERSONAL, back]],
  );

  const run = await sends(d, threadId, 'Hello');
  assert.equal(await d.settled(run), 'needs_owner', d.lines.slice(-12).join(''));
  assert.ok(waitsForLimit(d, run));
  await d.waited(HOUR + MINUTE);
  assert.ok(!d.asked().includes(BACKUP));
  await d.waited(HOUR);
  await until('the first account has gone on', () => stateOf(d, run) === 'succeeded', 20_000);
  assert.deepEqual(saidIn(d, run), ['From Personal.']);
  assert.ok(!d.asked().includes(BACKUP));
});

/**
 * Hard work, with the model left to Automatic: only the second account has the strong model, so that one is asked first,
 * and it is at its limit, or with `hangs` its program does not become ready the first time. The run rests then, or the
 * first account has answered.
 */
async function strongerSecond(
  t: TestContext,
  mode: 'manual' | 'automatic',
  { hangs = false, ...o }: { isOne?: true; hangs?: boolean } = {},
) {
  const steps = {
    [PERSONAL]: [answers('From Personal.')],
    [BACKUP]: [...(hangs ? [] : [limited(HOUR)]), answers('From Backup.')],
  };
  const d = await planAccounts(t, steps, {
    ...{ ...o, model: { [PERSONAL]: SONNET, [BACKUP]: OPUS } },
    ...(hangs ? { startupMs: 2_000 } : {}),
  });
  const isFirstStart = (account: string): boolean => d.asked().filter((a) => a === account).length === 1;
  if (hangs) d.probe.hangsAt = (opts) => accountOf(opts) === BACKUP && isFirstStart(BACKUP);
  standsSecond(d, BACKUP);
  await switching(d, mode);
  const threadId = await leftToAutomatic(d, null);
  const begins = async () => {
    const run = await sends(d, threadId, 'Compare these two offers for me');
    return { run, state: await d.settled(run) };
  };
  /** Whom the run would ask now, and all that stand in its chain. */
  const next = (run: string) => {
    const where = { space: 'personal', threadId, runId: run };
    const { now, chain } = d.host.port('modelChoice').resolve('talk', where);
    return [now?.profile ?? null, chain.map((ref) => ref.profile)];
  };
  return { d, begins, next };
}
const STAYS = [
  { what: 'with Manual', mode: 'manual' },
  { what: 'with one login twice', mode: 'automatic', isOne: true },
  { what: 'with a login that nobody knows', mode: 'automatic', isUnnamed: true },
] as const;
const ENDS = [
  { name: 'left_stronger', how: 'is at its limit', hangs: false },
  { name: 'left_hung', how: 'its program does not become ready', hangs: true },
] as const;
for (const { what, mode, name, how, hangs, ...as } of ENDS.flatMap((e) => STAYS.map((s) => ({ ...e, ...s }))))
  test(`accounts.${name}: the second account was asked first and ${how}; ${what} the run waits for it`, async (t) => {
    const { d, begins, next } = await strongerSecond(t, mode, {
      hangs,
      ...('isOne' in as ? { isOne: true } : {}),
    });
    if ('isUnnamed' in as) isAt(d, PERSONAL, UNNAMED);
    // What the owner had put first before the run has no say in what may follow the one that it has asked.
    await useFirst(d, PERSONAL);
    const { run, state } = await begins();
    assert.deepEqual(d.asked(), [BACKUP], 'the first account has not taken over');
    assert.equal(state, 'needs_owner', d.lines.slice(-12).join(''));
    assert.ok(waitsForLimit(d, run));
    assert.deepEqual(next(run), [null, [BACKUP]]);
    assert.equal(states(d)['Claude Personal'], 'available', 'it would have had room');

    await d.waited(HOUR + MINUTE);
    await until('the second account has gone on', () => stateOf(d, run) === 'succeeded', 20_000);
    assert.deepEqual(d.asked(), [BACKUP, BACKUP]);
    assert.deepEqual(saidIn(d, run), ['From Backup.']);
    assert.deepEqual(
      d.rows("SELECT key FROM meta WHERE key GLOB 'plans_asked:*'"),
      [],
      'the note went with the run',
    );
  });

test('accounts.left_stronger_moves: to another login that is known the run goes on, with Automatic', async (t) => {
  const { d, begins } = await strongerSecond(t, 'automatic');
  const { run, state } = await begins();
  assert.equal(state, 'succeeded', d.lines.slice(-12).join(''));
  assert.deepEqual(d.asked(), [BACKUP, PERSONAL]);
  assert.deepEqual(saidIn(d, run), ['From Personal.']);
});

test('accounts.left_stronger_tap: only what the owner puts first after the limit moves the run, and no question beside it', async (t) => {
  const { d, begins, next } = await strongerSecond(t, 'manual');
  const { run } = await begins();
  assert.ok(waitsForLimit(d, run));
  // A question beside the turn is answered by the first account, and later than the tap. That is no turn of the run.
  d.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO reservations (id, run_id, step_id, attempt, limits, amount_micro, price_version, provider, model,
           profile, state, created_at)
         SELECT 'rsv_beside', run_id, 'quiet:beside', 0, '[]', 0, 0, ?, model, ?, 'released', created_at + 120000
         FROM reservations WHERE run_id = ? LIMIT 1`,
      )
      .run([slugOf(PERSONAL), PERSONAL, run]),
  );
  assert.deepEqual(next(run), [null, [BACKUP]]);

  await d.waited(MINUTE);
  await useFirst(d, PERSONAL);
  await until('it has gone on where the owner has put it', () => stateOf(d, run) === 'succeeded', 20_000);
  assert.deepEqual(d.asked(), [BACKUP, PERSONAL]);
  assert.deepEqual(saidIn(d, run), ['From Personal.']);
});

test('accounts.leave: work that nobody attends takes the other account only with a leave for that one (R-637)', async (t) => {
  const d = await planAccounts(t, { [PERSONAL]: [answers('P.')], [BACKUP]: [answers('B.')] });
  await switching(d, 'automatic');
  const { run } = await asks(d);
  const row = { ...d.store.readTx((r) => readRun(r, run)), attended: false };
  const leaves = new PlanLeaves({ store: () => d.store, clock: d.host.clock });
  const plan = () => d.host.port('planner').plan(row);
  leaves.grant({ account: PERSONAL, work: 'all', turnsPerDay: 5 });
  assert.equal(plan().planAccount, PERSONAL);
  d.fills(PERSONAL, d.host.clock.now() + HOUR);
  assert.notEqual(plan().planAccount, BACKUP, 'a leave for one account is none for the other');
  leaves.grant({ account: BACKUP, work: 'all', turnsPerDay: 5 });
  assert.equal(plan().planAccount, BACKUP);
});

test('accounts.apart: each account has a folder of its own, and taking one away leaves the other as it was', async (t) => {
  const d = await planAccounts(t, { [PERSONAL]: [answers('P.')], [BACKUP]: [answers('B.')] });
  for (const account of [PERSONAL, BACKUP]) {
    await useFirst(d, account);
    await asks(d);
  }
  const folders = d.probe.sessions.map((s) => s.opts.env['CLAUDE_CONFIG_DIR']);
  assert.deepEqual(folders, [d.folderOf(PERSONAL), d.folderOf(BACKUP)]);
  for (const account of [PERSONAL, BACKUP]) {
    mkdirSync(d.folderOf(account), { recursive: true });
    writeFileSync(join(d.folderOf(account), 'who'), account);
  }
  d.fills(BACKUP, d.host.clock.now() + HOUR);
  await d.phone.change('DELETE', `/models/sign-ins/${BACKUP}`, {});
  await until('its folder is gone', () => !existsSync(d.folderOf(BACKUP)), 20_000);
  assert.ok(existsSync(join(d.folderOf(PERSONAL), 'who')), 'the other keeps its login');
  // The note that it is leaving outlasts the folder, so that a daemon that stops in between goes on with it.
  const kept = ['plan_account', 'plan_leaving', 'claude_known'].map((name) => `${name}:${BACKUP}`);
  const left = (): number => d.rows('SELECT key FROM meta WHERE key IN (?, ?, ?)', ...kept).length;
  await until('nothing is kept of who was signed in there', () => left() === 0, 20_000);
  await until('it is gone from the list', () => Object.keys(states(d)).length === 1, 20_000);
  assert.deepEqual(states(d), { 'Claude Personal': 'available' });
  // What was put first and is gone stands in nobody's way.
  assert.equal((await asks(d)).said, 'P.');
});

test('accounts.names: an account gets another name, and never one that stands for another already', async (t) => {
  const d = await planAccounts(t, {});
  const rename = (id: string, label: string): Promise<JsonObject> =>
    d.phone.change('POST', `/models/sign-ins/${id}`, { act: 'rename', label });
  await rename(BACKUP, '  Claude Work  ');
  assert.deepEqual(Object.keys(states(d)), ['Claude Personal', 'Claude Work']);
  const refusals = [
    ['', 'invalid_argument'],
    ['claude personal', 'conflict'],
  ] as const;
  for (const [label, code] of refusals) await assert.rejects(rename(BACKUP, label), { code });
  assert.deepEqual(Object.keys(states(d)), ['Claude Personal', 'Claude Work']);
  await rename(BACKUP, 'Claude Work');
});

test('accounts.first_refused: only a plan that can be used is put first, and never one of Google (R-714)', async (t) => {
  const d = await planAccounts(t, {}, { keys: [KEY], accounts: [PERSONAL, BACKUP, SPARE] });
  const refused = (account: string, code: ErrorBody['code']): Promise<void> =>
    assert.rejects(useFirst(d, account), { code });
  await refused(accountId('9'), 'invalid_argument');
  await refused(accountId('K'), 'invalid_argument');
  const set = (sql: string, account: string): void => d.store.tx((tx) => void tx.prepare(sql).run([account]));
  set(
    "UPDATE accounts SET config = json_set(config, '$.provider.runtime', 'antigravity') WHERE id = ?",
    SPARE,
  );
  await refused(SPARE, 'unsupported');
  set('UPDATE accounts SET paused = 1 WHERE id = ?', BACKUP);
  await refused(BACKUP, 'conflict');
  const google = (await accountsPage(d)).accounts.groups.find((g) => g.accounts.includes(SPARE));
  assert.equal(google?.maySwitch, false);
  assert.match(google?.not ?? '', /Google allows one plan/);
});

test('accounts.stranger: what a device that was never yours chose for the accounts is taken back', async (t) => {
  const d = await planAccounts(t, {});
  await d.thread();
  const bounds = (): unknown => d.rows('SELECT switching, first_plans FROM model_bounds')[0];
  await useFirst(d, PERSONAL);
  const before = bounds();
  const other = await pairAtHost(d);
  await other.change('POST', '/models/automatic', { switching: 'automatic', firstAccount: BACKUP });
  await other.change('POST', `/models/sign-ins/${BACKUP}`, { act: 'rename', label: 'Mine now' });
  assert.notDeepEqual(bounds(), before);
  await notMe(d, other);
  assert.deepEqual(bounds(), before);
  assert.ok(
    told(d).some((line) => line.startsWith('It gave a sign-in at Claude another name.')),
    told(d).join('\n'),
  );
});

test('accounts.news: a bot is told what its accounts have left once one is near its end, and nothing before', async (t) => {
  const d = await planAccounts(t, { [PERSONAL]: [answers('P.')], [BACKUP]: [answers('B.')] });
  const TITLE = 'What the accounts of your models have left';
  const handed = (): string => JSON.stringify(d.probe.sessions.at(-1)?.pushed);
  await asks(d);
  assert.ok(!handed().includes(TITLE));
  await switching(d, 'automatic');
  d.fills(PERSONAL, d.host.clock.now() + HOUR);
  await asks(d);
  assert.ok(handed().includes(TITLE), handed());
  assert.match(handed(), /- Claude Personal: at its limit, back in /);
  assert.match(handed(), /- Claude Backup: ready/);
});

test('accounts.ends: a sign-in that ends within days is said before, and one whose date moves with its use is not', async (t) => {
  const ends = (at: number) => () =>
    Promise.resolve([say('P.'), resultOk({ credential_expires_at: new Date(at).toISOString() })]);
  const start = Date.now();
  const DAY = 24 * HOUR;
  const d = await planAccounts(t, { [PERSONAL]: [ends(start + 5 * DAY)], [BACKUP]: [answers('B.')] });
  const soon = (): boolean =>
    d.store.readTx((r) => pool(d).accounts(r)).some((a) => a.id === PERSONAL && a.endsSoon === true);
  await asks(d);
  const { account } = (await accountsPage(d)).of(PERSONAL);
  assert.ok(Math.abs((account?.authExpiresAt ?? 0) - (start + 5 * DAY)) < MINUTE);
  assert.equal(soon(), false, 'nobody knows yet whether it stands still');
  await d.waited(DAY + MINUTE);
  await asks(d);
  assert.equal(soon(), true);
  assert.match((await accountsPage(d)).of(PERSONAL).account?.words ?? '', /its sign-in ends /);
  await d.waited(4 * DAY);
  assert.deepEqual(states(d), { 'Claude Personal': 'expired', 'Claude Backup': 'available' });
});

test('accounts.used: what each account was used for this month stands beside it', async (t) => {
  const d = await planAccounts(t, { [PERSONAL]: [answers('P.')], [BACKUP]: [answers('B.')] });
  await asks(d);
  await asks(d);
  const { of } = await accountsPage(d);
  const [mine, other] = [of(PERSONAL).account, of(BACKUP).account];
  assert.deepEqual([mine?.requests, mine?.inputTokens, mine?.outputTokens, mine?.costMicro], [2, 20, 10, 0]);
  assert.deepEqual([other?.requests, other?.costMicro], [0, 0]);
});
