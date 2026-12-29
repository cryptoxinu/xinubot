import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Engine } from '../../../src/engine/engine.ts';
import { readRun } from '../../../src/engine/rows.ts';
import { waitEnd } from '../../../src/engine/waits.ts';
import { XinuError } from '../../../src/errors.ts';
import { refOf } from '../../../src/tools/outcome.ts';
import { type Answer, lookupLab, pageOf } from '../../support/lookup-lab.ts';

// What a place gives when it is asked once more, when it wants the owner, and when they say "go on".

const place = (label: string) => ({
  ...{ id: label.toLowerCase(), label, origin: `https://${label.toLowerCase()}.example` },
  route: 'browser' as const,
});
const SOURCES = [place('Farefinch'), place('Larkwing')];
const PLAIN: [string, string][] = [
  ['farefinch', 'Fares on Farefinch'],
  ['larkwing', 'Fares on Larkwing too'],
];
const MEMBER: [string, string][] = [
  ['farefinch', 'Fares on Farefinch'],
  ['larkwing', 'Award seats at Larkwing with my points, I sign in there myself'],
];
const ACCOUNT = `acc_${'1'.padStart(26, '0')}`;
const [FARE, DEAR] = [pageOf('Total 241 EUR'), pageOf('Total 300 EUR')];
const READS = { kind: 'Flights', row: { role: 'listitem' }, cells: { total: { label: 'Total' } } };

test('again: a look that fails leaves no price of before, on the card and in the comparison', async (t) => {
  const d = lookupLab(t, { sources: SOURCES, steps: PLAIN });
  const run = d.run();
  d.guests.set('farefinch.example', () => FARE);
  d.guests.set('larkwing.example', () => DEAR);
  for (const source of ['Farefinch', 'Larkwing']) {
    await d.does(run, 'open', { source });
    await d.does(run, 'read', { source, ...READS });
  }
  assert.match(d.said(run), /^Flights: Farefinch, 241 EUR/);

  d.guests.set('farefinch.example', () => new XinuError('timeout', 'the page did not come'));
  await assert.rejects(d.does(run, 'open', { source: 'Farefinch', again: true }), { code: 'timeout' });
  assert.equal(d.lines(run)['Farefinch'], 'Not checked: it took too long');
  assert.equal(d.said(run), 'Flights: Larkwing, 300 EUR.\nNot checked: Farefinch, as it took too long.');
  // One that works gives its own price.
  d.guests.set('farefinch.example', () => pageOf('Total 260 EUR'));
  await d.does(run, 'open', { source: 'Farefinch' });
  await d.does(run, 'read', { source: 'Farefinch', ...READS });
  assert.match(d.said(run), /^Flights: Farefinch, 260 EUR/);
});

test('member-prices: whose prices these are is what the bot was told, and those of guests are called so', async (t) => {
  const d = lookupLab(t, { sources: SOURCES, steps: MEMBER });
  d.guests.set('larkwing.example', () => DEAR);
  d.members.set('larkwing.example', () => FARE);
  const reads = async (run: string): Promise<string | undefined> => {
    await d.does(run, 'read', { source: 'Larkwing', ...READS });
    return d.lines(run)['Larkwing'];
  };
  // They sign in there, and nobody knows with what: a guest's price is not what they asked for.
  const none = d.run();
  await assert.rejects(d.does(none, 'open', { source: 'Larkwing', signIn: true }), { code: 'needs_sign_in' });
  assert.equal(d.lines(none)['Larkwing'], 'Not checked: sign-in');
  assert.deepEqual(d.visits, []);

  // Nobody can sign in anywhere yet, so the open search is what there is, and it says so.
  const off = d.run();
  d.chooses(() => {
    throw new XinuError('unsupported', 'connections to sites are not open yet');
  });
  const open = d.does(off, 'open', { source: 'Larkwing', signIn: true });
  await assert.doesNotReject(open, 'when connections are off the guest search must still open');
  assert.match(JSON.stringify((await open).content), /not open yet.*prices for everyone/);
  assert.equal(await reads(off), 'Done · 1 flight, prices for everyone');

  // "Do not sign in there" holds although there is an account. Without a word of it the open search is enough.
  d.chooses(() => ({ account: ACCOUNT }));
  d.isSignedIn(ACCOUNT);
  for (const said of [{ signIn: false }, {}]) {
    const run = d.run();
    await d.does(run, 'open', { source: 'Larkwing', ...said });
    assert.equal(await reads(run), 'Done · 1 flight, prices for everyone');
  }
  assert.deepEqual([...new Set(d.visits)], ['guest larkwing.example']);
  assert.deepEqual(d.cards, []);

  const own = d.run();
  await d.does(own, 'open', { source: 'Larkwing', signIn: true });
  assert.equal(await reads(own), 'Done · 1 flight');
  assert.equal(d.visits.at(-1), 'member larkwing.example');
});

const LISBON = [{ input: 'place', text: 'Lisbon' }];
const KEYS: { name: string; now?: JsonObject; place?: string; typed?: typeof LISBON; later?: number }[] = [
  { name: 'the account is asked for', now: { signIn: true } },
  { name: 'another place is looked for', place: 'Porto' },
  { name: 'nobody knows what was typed', typed: [] },
  { name: 'the prices are too old', later: 31 * 60_000 },
  { name: 'they want it looked up anew', now: { again: true } },
];
for (const { name, now = {}, place = 'Lisbon', typed = LISBON, later = 0 } of KEYS)
  test(`one-key: a page read before is not used when ${name}, and its price is gone when the new look fails`, async (t) => {
    const d = lookupLab(t, { sources: SOURCES, steps: PLAIN });
    d.guests.set('larkwing.example', () => DEAR);
    d.chooses(() => ({ account: ACCOUNT }));
    d.isSignedIn(ACCOUNT);
    const first = d.run({ place: 'Lisbon' });
    await d.does(first, 'open', { source: 'Larkwing' });
    await d.does(first, 'read', { source: 'Larkwing', ...READS });
    d.typed(first, 'larkwing', LISBON);
    // The same question once more, in the same run and in the next one of the talk: nothing is opened.
    await d.does(first, 'open', { source: 'Larkwing' });
    const same = d.run({ place: 'Lisbon', after: first });
    await d.does(same, 'open', { source: 'Larkwing', signIn: false });
    assert.equal(d.visits.length, 1);
    assert.match(d.said(same), /300 EUR/);

    d.typed(same, 'larkwing', typed);
    const run = place === 'Lisbon' ? same : d.run({ place, after: same });
    if (later > 0) await d.clock.advance(later);
    const fails = () => new XinuError('timeout', 'the page did not come');
    d.guests.set('larkwing.example', fails);
    d.members.set('larkwing.example', fails);
    await assert.rejects(d.does(run, 'open', { source: 'Larkwing', ...now }), { code: 'timeout' });
    assert.equal(d.visits.length, 2);
    assert.doesNotMatch(d.said(run), /300 EUR/);
    assert.equal(d.lines(run)['Larkwing'], 'Not checked: it took too long');
  });

test('again: a page that is read a second time keeps its proof, also when it has not changed', async (t) => {
  const d = lookupLab(t, { sources: SOURCES, steps: PLAIN });
  const run = d.run();
  d.guests.set('farefinch.example', () => FARE);
  await d.does(run, 'open', { source: 'Farefinch' });
  for (let i = 0; i < 2; i++) await d.does(run, 'read', { source: 'Farefinch', ...READS, more: true });
  const kept = d.store.readTx((r) =>
    r.prepare('SELECT o.capture, b.refs FROM task_offers o JOIN blobs b ON b.sha256 = o.capture').all(),
  );
  assert.deepEqual(
    kept.map((x) => x['refs']),
    [1],
  );
  assert.notEqual(d.blobs.readNow(String(kept[0]?.['capture'])), null);
});

test('one-key: a page that stands open is held to it too', async (t) => {
  const d = lookupLab(t, { sources: SOURCES, steps: PLAIN });
  d.guests.set('larkwing.example', () => DEAR);
  d.members.set('larkwing.example', () => FARE);
  d.chooses(() => ({ account: ACCOUNT }));
  d.isSignedIn(ACCOUNT);
  const run = d.run();
  await d.does(run, 'open', { source: 'Larkwing' });
  // It is the same page as long as the same is asked.
  await d.does(run, 'open', { source: 'Larkwing' });
  assert.deepEqual(d.visits, ['guest larkwing.example']);
  await d.does(run, 'read', { source: 'Larkwing', ...READS, more: true });
  // The first page of results is read, and now they want it with their account.
  await d.does(run, 'open', { source: 'Larkwing', signIn: true });
  assert.equal(d.visits.at(-1), 'member larkwing.example');
  assert.equal(d.said(run), '');
  await d.does(run, 'read', { source: 'Larkwing', ...READS, more: true });
  assert.match(d.said(run), /^Flights: Larkwing, 241 EUR/);
  assert.doesNotMatch(d.said(run), /300/);
  // Anew, with the page of before still open.
  d.members.set('larkwing.example', () => new XinuError('timeout', 'the page did not come'));
  await assert.rejects(d.does(run, 'open', { source: 'Larkwing', signIn: true, again: true }), {
    code: 'timeout',
  });
  assert.doesNotMatch(d.said(run), /241/);
});

test('go-on: a site that refused is asked again when the owner wants it, and not before', async (t) => {
  const d = lookupLab(t, { sources: SOURCES, steps: PLAIN });
  const run = d.run();
  const refusal = { status: 403, why: 'status' } as never;
  d.guests.set('farefinch.example', () => ({ ...pageOf(), refusal }));
  await assert.rejects(d.does(run, 'open', { source: 'Farefinch' }), { code: 'policy_blocked' });
  await assert.rejects(d.does(run, 'open', { source: 'Farefinch' }), /over for this run/);
  assert.equal(d.visits.length, 1);
  d.guests.set('farefinch.example', () => FARE);
  d.goesOn(run);
  await assert.doesNotReject(d.does(run, 'open', { source: 'Farefinch' }), 'the owner asked to try again');
  await d.does(run, 'read', { source: 'Farefinch', ...READS });
  assert.match(d.said(run), /^Flights: Farefinch, 241 EUR/);
});

const WALL = { ...pageOf(), challenge: { kind: 'wall', solved: false } as never };
/** Both places want the owner, and nothing else is left to do. */
async function bothWait(t: TestContext) {
  const d = lookupLab(t, { sources: SOURCES, steps: MEMBER });
  const run = d.run({ attended: false });
  d.guests.set('farefinch.example', () => WALL);
  d.members.set('larkwing.example', () => DEAR);
  d.chooses(() => ({ account: ACCOUNT }));
  await assert.rejects(d.does(run, 'open', { source: 'Larkwing', signIn: true }), { code: 'needs_sign_in' });
  await assert.rejects(d.does(run, 'open', { source: 'Farefinch' }), { code: 'needs_sign_in' });
  const { wait } = await d.does(run, 'open', { source: 'Larkwing', signIn: true });
  if (wait?.needs !== 'sign_in') throw new Error(`it waits for ${wait?.needs ?? 'nothing'}`);
  /** What the engine itself says of this wait, from the rows. */
  const ends = () =>
    d.store.readTx((r) =>
      waitEnd({ clock: d.clock } as unknown as Engine, r, readRun(r, run), {
        ...{ needs: wait.needs, ref: refOf('stp_1', wait), until: wait.expiresAt },
      }),
    );
  d.guests.set('farefinch.example', () => FARE);
  return { ...d, id: run, wait, ends };
}
const ASKED = { source: 'Larkwing', signIn: true };

for (const [first, second] of [
  ['farefinch', 'larkwing'],
  ['larkwing', 'farefinch'],
] as const)
  test(`first-settled: the run goes on at ${first} when the owner is done there first, and then at ${second}`, async (t) => {
    const d = await bothWait(t);
    assert.equal('cards' in d.wait ? d.wait.cards.length : 0, 2);
    assert.equal(d.ends(), null);
    d.ownerDid('solved', `${first}.example`);
    assert.equal(d.ends(), 'answer');
    const page = await d.resumes(d.id, ASKED, d.wait);
    assert.match(JSON.stringify(page.content), new RegExp(`${first}\\.example`));
    await d.does(d.id, 'read', { source: first, ...READS });

    // The other card still waits, and the run rests on that one alone.
    const { wait } = await d.does(d.id, 'open', { source: second });
    assert.equal(wait !== undefined && 'cards' in wait ? wait.cards.length : 0, 1);
    d.ownerDid();
    await d.resumes(d.id, { source: second }, wait ?? assert.fail());
    await d.does(d.id, 'read', { source: second, ...READS });
    assert.deepEqual(d.lines(d.id), {
      Farefinch: 'Done · 1 flight, prices for everyone',
      Larkwing: 'Done · 1 flight',
    });
  });

test('first-settled: a card that ran out does not hide the one that was solved, and a word of the owner ends neither', async (t) => {
  const d = await bothWait(t);
  const heard = await d.resumes(d.id, ASKED, d.wait, 'owner_message');
  assert.match(JSON.stringify(heard.content), /the owner has written/);
  assert.equal(d.lines(d.id)['Larkwing'], 'Needs you: sign in');
  d.ownerDid('expired', 'larkwing.example');
  d.ownerDid('solved', 'farefinch.example');
  await d.resumes(d.id, ASKED, d.wait, 'expired');
  await d.does(d.id, 'read', { source: 'Farefinch', ...READS });
  assert.match(d.said(d.id), /^Flights: Farefinch, 241 EUR/);
  await assert.rejects(d.does(d.id, 'open', ASKED), { code: 'needs_sign_in' });
  assert.equal(d.lines(d.id)['Larkwing'], 'Not checked: sign-in');
});

test('first-settled: when nobody comes, both places are named as not checked', async (t) => {
  const d = await bothWait(t);
  const over = await d.resumes(d.id, ASKED, d.wait, 'expired');
  assert.equal(over.isError, true);
  assert.match(JSON.stringify(over.content), /Larkwing and Farefinch: over for this run/);
  assert.deepEqual(d.lines(d.id), { Farefinch: 'Blocked', Larkwing: 'Not checked: sign-in' });
});

for (const needs of ['sign_in', 'challenge'] as const)
  test(`on-its-own: work that a clock began asks the owner for a ${needs}, does the rest, and goes on there`, async (t) => {
    const d = lookupLab(t, { sources: SOURCES, steps: needs === 'sign_in' ? MEMBER : PLAIN });
    const run = d.run({ attended: false });
    const asked = { source: 'Larkwing', ...(needs === 'sign_in' ? { signIn: true } : {}) };
    d.guests.set('farefinch.example', () => FARE);
    d.members.set('larkwing.example', () => DEAR);
    d.guests.set('larkwing.example', () => WALL);
    d.chooses(() => ({ account: ACCOUNT }));
    await assert.rejects(d.does(run, 'open', asked), { code: 'needs_sign_in' });
    assert.deepEqual(
      d.cards.map((c) => c.is),
      [needs],
    );
    await d.does(run, 'open', { source: 'Farefinch' });
    await d.does(run, 'read', { source: 'Farefinch', ...READS });
    // Nothing else is left: the run waits as long as the card does, for the owner may be asleep.
    const { wait } = await d.does(run, 'open', asked);
    assert.equal(wait?.needs, needs);
    assert.ok((wait?.expiresAt ?? 0) > d.clock.now() + 23 * 3_600_000);

    d.guests.set('larkwing.example', () => DEAR);
    d.ownerDid();
    await d.resumes(run, asked, wait ?? assert.fail());
    await d.does(run, 'read', { source: 'Larkwing', ...READS });
    assert.deepEqual(d.lines(run), {
      Farefinch: 'Done · 1 flight, prices for everyone',
      Larkwing: needs === 'sign_in' ? 'Done · 1 flight' : 'Done · 1 flight, prices for everyone',
    });
    assert.equal(d.said(run), 'Flights: Farefinch, 241 EUR.');
  });

test('answer-kept: the pick of code stands above what the bot wrote, once, and its words stay as they are', async (t) => {
  const d = lookupLab(t, { sources: SOURCES, steps: PLAIN });
  const run = d.run();
  const reads = async (source: string, page: Answer): Promise<void> => {
    d.guests.set(`${source.toLowerCase()}.example`, () => page);
    await d.does(run, 'open', { source, again: true });
    await d.does(run, 'read', { source, ...READS });
  };
  await reads('Farefinch', FARE);
  await reads('Larkwing', DEAR);
  const words = 'Larkwing for 777 EUR is the best of them. Its seat can be given back until Friday.';
  const said = d.answers(run, words);
  assert.ok(said.startsWith('Flights: Farefinch, 241 EUR'), said);
  assert.ok(said.includes(`\n\n${words}`), said);
  // It was said already, so the next answer is the bot's alone.
  assert.equal(d.answers(run, 'Shall I look at the trains too?'), 'Shall I look at the trains too?');
  await reads('Farefinch', pageOf('Total 310 EUR'));
  assert.match(d.answers(run, 'I looked again.'), /^Flights: Larkwing, 300 EUR[\s\S]*I looked again\.$/);
});

test('signed-out: an account whose session is over asks the owner to sign in, and is not given up', async (t) => {
  const d = lookupLab(t, { sources: SOURCES, steps: MEMBER });
  d.chooses(() => ({ account: ACCOUNT }));
  d.isSignedIn(ACCOUNT);
  d.members.set('larkwing.example', () => new XinuError('needs_sign_in', 'nobody is signed in there'));
  const run = d.run();
  await assert.rejects(d.does(run, 'open', ASKED), /the owner has a card for Larkwing/);
  assert.deepEqual(d.cards, [{ is: 'sign_in', at: 'larkwing.example' }]);
});
