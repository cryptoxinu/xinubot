import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { NamedAccount } from '../../../src/browser/new-site.ts';
import { accountIn, withAccounts } from '../../../src/tasks/accounts/named.ts';
import { changeOf } from '../../../src/tasks/teach/change.ts';
import { joined } from '../../../src/tasks/teach/join.ts';
import type { Places, Proposal } from '../../../src/tasks/teach/proposal.ts';
import { lookupLab, pageOf } from '../../support/lookup-lab.ts';
import { made, typed } from '../words.ts';

// Which account of the owner a task uses at a site: the one that they named, by its id, and no other (L89 rules 75, 79, 80).

const LARKWING = 'https://larkwing.example';
const [WORK, HOME] = [`acc_${'1'.padStart(26, '0')}`, `acc_${'2'.padStart(26, '0')}`];
const THEIRS: NamedAccount[] = [
  { account: WORK, label: 'Work' },
  { account: HOME, label: 'Home' },
];
const places = (all: readonly NamedAccount[] = THEIRS): Places => ({
  siteOf: (name) => (/larkwing/i.test(name) ? { origin: LARKWING } : null),
  accountsAt: (origin) => (origin === LARKWING ? all : []),
});
const taught = (step: string, rules: string[] = []): [string, Proposal] => [
  `Whenever I ask for travel, ${step}. ${rules.join(' ')}`.trim(),
  {
    ...{ title: 'Trip search', when: 'Whenever I ask for travel', exact: false, inputs: [] },
    sources: [{ label: 'Larkwing' }],
    steps: [{ words: step, source: 'Larkwing' }],
    rules: rules.map((words) => ({ words })),
    result: { form: 'comparison', fields: [] },
  },
];
const task = (step: string, rules: string[] = [], all = THEIRS) => {
  const [words, p] = taught(step, rules);
  return made([typed(words)], p, places(all)).task;
};

test('named-account: the account that the words name stands at the place by its id, and its name is no part of it', () => {
  const [larkwing] = task('look for award seats at Larkwing with my Work login').sources;
  assert.equal(larkwing?.account, WORK);
  assert.equal(larkwing.origin, LARKWING);
});

test('named-account: words that name none, two, or the one that is not meant bind nothing', () => {
  for (const step of [
    'look for award seats at Larkwing for my Work trips',
    'compare my Work login and my Home login at Larkwing',
    'look at Larkwing, never with my Work login',
    'look at Larkwing with my login',
  ])
    assert.equal(task(step).sources[0]?.account, undefined, step);
  // The site's own name is the name of none of its accounts.
  const own = [{ account: WORK, label: 'Larkwing' }];
  assert.equal(task('sign in to my account at Larkwing', [], own).sources[0]?.account, undefined);
  assert.equal(
    accountIn('my Work login', {}, () => THEIRS),
    null,
    'no site, no account',
  );
});

test('named-account: a rule that names it is checked by its id, and a newer one takes its place', () => {
  const before = task('look for award seats at Larkwing', ['At Larkwing always use my Work login.']);
  assert.deepEqual(
    [before.sources[0]?.account, before.rules.at(-1)?.check],
    [WORK, { kind: 'account_at', origin: LARKWING, account: WORK }],
  );
  const words = 'At Larkwing always use my Home login.';
  const at = { messageId: 'msg_2', start: 0, end: words.length };
  const now = changeOf(before, [typed(words, 'msg_2')], at, places())?.task;
  assert.equal(now?.sources[0]?.account, HOME);
  assert.deepEqual(
    now.rules.flatMap((r) => (r.check?.kind === 'account_at' ? [r.check.account] : [])),
    [HOME],
  );
  assert.deepEqual(
    now.sources.map((s) => s.id),
    before.sources.map((s) => s.id),
    'the name of an account is no new place',
  );
});

test('named-account: another account that got the name later is not the one that they meant', () => {
  const before = task('look for award seats at Larkwing with my Work login');
  const later = [
    { account: HOME, label: 'Work' },
    { account: WORK, label: 'Old job' },
  ];
  assert.equal(withAccounts(before, () => later, before).sources[0]?.account, WORK);
});

test('named-account: the same site with two accounts is two places, and a second teaching keeps both', () => {
  const [a, b] = [WORK, HOME].map((account) => {
    const x = task('look for award seats at Larkwing');
    return { ...x, sources: x.sources.map((s) => ({ ...s, account })) };
  });
  assert.ok(a && b);
  assert.deepEqual(
    joined(a, b).sources.map((s) => s.account),
    [WORK, HOME],
  );
  assert.equal(joined(a, a).sources.length, 1);
});

const larkwing = (account: string, id = 'larkwing') => ({
  ...{ id, label: id === 'larkwing' ? 'Larkwing' : 'Larkwing at home', origin: LARKWING, account },
  route: 'browser' as const,
});
const READS = { kind: 'Flights', row: { role: 'listitem' }, cells: { total: { label: 'Total' } } };

test('named-account: the lookup signs in with it unasked, and with no other', async (t) => {
  const source = larkwing('');
  const d = lookupLab(t, { sources: [source], steps: [['larkwing', 'Fares at Larkwing']] });
  const [work] = [d.account('Work', LARKWING), d.account('Home', LARKWING)];
  source.account = work;
  d.sources([source]);
  d.members.set('larkwing.example', () => pageOf('Total 241 EUR'));
  d.guests.set('larkwing.example', () => pageOf('Total 300 EUR'));
  const run = d.run();
  await d.does(run, 'open', { source: 'Larkwing' });
  await d.does(run, 'read', { source: 'Larkwing', ...READS });
  assert.deepEqual(d.signedInWith, [work]);
  assert.match(d.said(run), /241 EUR/);
  // "Do not sign in" is still theirs to say.
  await d.does(run, 'open', { source: 'Larkwing', signIn: false });
  assert.equal(d.signedInWith.at(-1), 'guest');
});

test('named-account: when it is gone the owner is asked, and nobody else is signed in for it', async (t) => {
  const d = lookupLab(t, { sources: [larkwing(WORK)], steps: [['larkwing', 'Fares at Larkwing']] });
  d.account('Home', LARKWING);
  d.members.set('larkwing.example', () => pageOf('Total 241 EUR'));
  const run = d.run();
  await assert.rejects(d.does(run, 'open', { source: 'Larkwing' }), /ask them which one to use \(Home\)/);
  assert.deepEqual([d.signedInWith, d.visits], [[], []]);
  assert.equal(d.lines(run)['Larkwing'], 'Not checked: sign-in');
});

test('named-account: two accounts at one site go one after the other', async (t) => {
  const d = lookupLab(t, { sources: [], steps: [['larkwing', 'Fares at Larkwing']] });
  const [work, home] = [d.account('Work', LARKWING), d.account('Home', LARKWING)];
  d.sources([larkwing(work), larkwing(home, 'larkwing-2')]);
  d.members.set('larkwing.example', () => pageOf('Total 241 EUR'));
  const run = d.run();
  await d.does(run, 'open', { source: 'larkwing' });
  await assert.rejects(d.does(run, 'open', { source: 'larkwing-2' }), { code: 'lease_limit' });
  await d.does(run, 'read', { source: 'larkwing', ...READS });
  await d.does(run, 'open', { source: 'larkwing-2' });
  assert.deepEqual(d.signedInWith, [work, home]);
});
