import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Labels } from '@xinu/proto';
import type { TabLease } from '../../src/browser/types.ts';
import { SITES } from '../../src/connections/sites.ts';
import { XinuError } from '../../src/errors.ts';
import type { OrderAnswer, ProposedAction } from '../../src/policy/types.ts';
import { finds, says } from '../kept/talk.ts';
import { closeSites, openSites, watchedSites } from '../support/browser-lab.ts';
import { formCard, formState, goes, inOrder } from '../support/form-owner.ts';
import { FORMS, playedForms } from '../support/played-forms.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const rowId = (n: number): string => `ofr_${String(n).padStart(26, '0')}`;
const story = (d: WholeDaemon): string =>
  [
    ...d.rows('SELECT state, step, plan FROM errands').map((e) => JSON.stringify(e).slice(0, 1500)),
    ...d.script.seen.slice(-1).map((s) => JSON.stringify(s.blocks.slice(-2)).slice(0, 2000)),
    ...d.lines.slice(-8),
  ].join('\n');

const STANDS = says('That is how it stands.');
/** A turn before which something happens. */
const after = (what: () => void, turn: Turn): Turn => ({
  get events() {
    what();
    return turn.events;
  },
});

/** A conversation in which two offers were compared, and a bot that starts a form at one of them. */
async function rowDay(t: TestContext, from: string, ordered: boolean) {
  const now: { d?: WholeDaemon } = {};
  const late = (): WholeDaemon => now.d ?? assert.fail('it has not started');
  const compares = (): void => {
    const d = late();
    const run = d.rows('SELECT id FROM runs ORDER BY id DESC LIMIT 1')[0]?.['id'];
    const at = d.host.clock.now();
    d.store.tx((tx) => {
      for (const [n, name, link] of [
        [1, 'Rondo', `${FORMS}/one`],
        [2, 'Larkwing', `${FORMS}/two`],
        [3, 'Heron', null],
      ] as const)
        tx.prepare(
          `INSERT INTO task_offers (id, run_id, source, seen_at, kind, fields, code, link, fresh_until, created_at)
           VALUES (?, ?, ?, ?, 'rental car', ?, 'unknown', ?, ?, ?)`,
        ).run([
          ...[rowId(n), String(run), `place${n}`, at, JSON.stringify({ name }), link],
          ...[at + 3_600_000, at],
        ]);
    });
  };
  const d = await wholeDaemon(
    t,
    [
      after(compares, finds('errand', 'open', { from })),
      ...inOrder(late, [
        (seen) => (late().rows('SELECT id FROM errands').length === 0 ? STANDS : goes('ask')(seen)),
      ]),
      ...[STANDS, STANDS],
    ],
    { forms: true },
  );
  now.d = d;
  assert.equal(await d.host.need('errands'), 'ready');
  const browser = Object.assign(d.host.port('browser'), playedForms().browser);
  const opened = t.mock.method(browser, 'open');
  const judged: ProposedAction[] = [];
  t.mock.method(d.host.port('ownerOrder'), 'of', (act: ProposedAction): Promise<OrderAnswer> => {
    judged.push(act);
    const [row] = d.rows("SELECT id FROM messages WHERE run_id = ? AND role = 'owner'", act.runId);
    return Promise.resolve(ordered ? { answer: 'ordered', message: String(row?.['id']) } : { answer: 'not' });
  });
  const thread = await d.thread();
  const state = await d.ask(thread, 'Book the Rondo car from the comparison');
  return { d, thread, state, opened, judged };
}

test('from.row: a row that the owner chose opens at the address that its own source gave for it', async (t) => {
  const { d, thread, state, opened, judged } = await rowDay(t, 'the Rondo car', true);
  assert.equal(state, 'needs_owner', story(d));
  const { body } = formCard(d, thread);
  assert.deepEqual([body.step, body.address], ['sheet', `${FORMS}/one`], story(d));
  assert.match(body.record?.instruction.purpose ?? '', /^Rondo/);
  assert.equal(opened.mock.callCount(), 1);
  const { url, siteGiven, unchanged } = judged[0]?.address ?? {};
  assert.deepEqual([url, siteGiven, unchanged], [`${FORMS}/one`, true, true]);
});

test('from.not_ordered: a row that the owner did not ask for stays unopened until they say so on the card', async (t) => {
  const { d, thread, state, opened } = await rowDay(t, rowId(2), false);
  assert.equal(state, 'needs_owner', story(d));
  const { body } = formCard(d, thread);
  assert.deepEqual([body.step, body.address], ['proposed', `${FORMS}/two`]);
  assert.match(body.proposedBy ?? '', /^the row “Larkwing.*of your comparison$/);
  assert.equal(opened.mock.callCount(), 0);
});

for (const [what, from, answer] of [
  ['several rows fit', 'the rental car', /which row is meant: .*Rondo.*Larkwing.*Heron/],
  ['the row has no address', 'Heron', /this row has no address of its own/],
] as const)
  test(`from.unclear: nothing is opened when ${what}`, async (t) => {
    const { d, opened } = await rowDay(t, from, true);
    assert.match(JSON.stringify(d.script.seen.at(-1)?.blocks), answer, story(d));
    assert.deepEqual([d.rows('SELECT id FROM errands'), opened.mock.callCount()], [[], 0]);
  });

const [DOOR, INSIDE] = [`${FORMS}/members`, `${FORMS}/inside`];
/**
 * A form behind a sign-in, and an owner who signs in when the bot has said that they have to. `sites`: whether the build has
 * sites to sign in to at all, whatever its switch says.
 */
async function signInDay(
  t: TestContext,
  /** `left`: an account at the site that a build with sites has made. */
  o: { sites: boolean; comesIn: boolean; turns: Turn[]; left?: true },
) {
  (o.sites ? openSites : closeSites)(t);
  const at = { isIn: false };
  const opens = (): Turn => finds('errand', 'open', { address: DOOR, purpose: 'Change my address' });
  const now: { d?: WholeDaemon } = {};
  const late = (): WholeDaemon => now.d ?? assert.fail('it has not started');
  const again = after(() => void (at.isIn = o.comesIn), opens());
  const d = await wholeDaemon(
    t,
    [opens(), ...(o.sites ? [again] : []), ...inOrder(late, o.comesIn ? [goes('ask')] : []), ...o.turns],
    { forms: true },
  );
  now.d = d;
  assert.equal(await d.host.need('errands'), 'ready');
  const door = {
    text: 'Members only',
    fields: [
      { ref: 'e1', label: 'Email', type: 'email' },
      { ref: 'e2', label: 'Password', type: 'password', token: 'current-password' },
    ],
    controls: [{ ref: 'e3', name: 'Sign in', class: 'write' as const, submits: true, to: `POST ${DOOR}/in` }],
  };
  const played = playedForms({
    [DOOR]: { pages: [door], press: () => assert.fail('the sign-in was pressed') },
  });
  const leases: TabLease['as'][] = [];
  Object.assign(d.host.port('browser'), played.browser, {
    open(lease: TabLease, url: string) {
      leases.push(lease.as);
      const isTheirs = typeof lease.as === 'object';
      if (isTheirs && !at.isIn)
        return Promise.reject(new XinuError('needs_sign_in', 'nobody is signed in there'));
      return played.browser.open(lease, isTheirs ? INSIDE : url);
    },
  });
  const thread = await d.thread();
  if (o.left === true) {
    SITES.open = true;
    d.store.tx((tx) =>
      watchedSites(d.host).add(tx, { space: 'personal', origin: FORMS, namedTo: ['primary'] }),
    );
    SITES.open = false;
  }
  const state = await d.ask(thread, `Fill in the form at ${DOOR} for me: my address has changed.`);
  return { d, thread, state, leases, played };
}
const toldAbout = (d: WholeDaemon): string => JSON.stringify(d.script.seen.map((s) => s.blocks.at(-1)));

test('sign_in.first: a form behind a sign-in is opened anew in the account of the owner, who alone signs in', async (t) => {
  const { d, thread, state, leases, played } = await signInDay(t, {
    ...{ sites: true, comesIn: true },
    turns: [says('It waits.')],
  });
  assert.equal(state, 'needs_owner', story(d));
  const [site] = d.rows("SELECT id, state FROM accounts WHERE kind = 'site'");
  const account = String(site?.['id']);
  assert.deepEqual(leases, ['public', { account }, { account }], story(d));
  assert.match(toldAbout(d), /call `sign_in` with this account/);
  assert.equal(formCard(d, thread).body.step, 'sheet');
  assert.deepEqual(
    formCard(d, thread).body.gaps.map((g) => g.label),
    ['Full name', 'Why do you write?'],
  );
  assert.deepEqual(played.sent, []);
  // What such a page shows is the owner's, so it is told as private from here on.
  const labels = JSON.parse(String(d.rows('SELECT labels FROM errands')[0]?.['labels'])) as Labels;
  assert.deepEqual([labels.private, labels.untrusted], [true, true]);
});

test('sign_in.again: a site that wants a sign-in again and again leaves the form to the owner', async (t) => {
  const more = finds('errand', 'open', { address: DOOR, purpose: 'Change my address' });
  const { d } = await signInDay(t, {
    ...{ sites: true, comesIn: false },
    turns: [more, says('That is yours to do.')],
  });
  const [row] = d.rows('SELECT id FROM errands');
  assert.equal(formState(d, String(row?.['id'])), 'handed_over', story(d));
});

test('sign_in.not_there: where no site can be signed in to yet, a form behind a sign-in is the owner’s at once', async (t) => {
  const { d, state, leases, played } = await signInDay(t, {
    ...{ sites: false, comesIn: false },
    turns: [says('That is yours to do.')],
  });
  assert.equal(state, 'succeeded', story(d));
  const rows = d.rows('SELECT state FROM errands').map((e) => e['state']);
  assert.deepEqual([rows, leases, played.sent], [['handed_over'], ['public'], []], story(d));
  assert.deepEqual(d.rows("SELECT id FROM accounts WHERE kind = 'site'"), []);
});

test('sign_in.left: without sites an account that an earlier build has left is not chosen, and nobody is asked to sign in', async (t) => {
  const { d, state, leases, played } = await signInDay(t, {
    ...{ sites: false, comesIn: false, left: true },
    turns: [says('That is yours to do.')],
  });
  assert.equal(d.rows("SELECT id FROM accounts WHERE kind = 'site'").length, 1);
  assert.equal(state, 'succeeded', story(d));
  const rows = d.rows('SELECT state FROM errands').map((e) => e['state']);
  assert.deepEqual([rows, leases, played.sent], [['handed_over'], ['public'], []], story(d));
});
