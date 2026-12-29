import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../../src/errors.ts';
import { lookupLab, pageOf } from '../../support/lookup-lab.ts';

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

test('member-prices: a place where the owner signs in gives no prices for guests in the place of theirs', async (t) => {
  const d = lookupLab(t, { sources: SOURCES, steps: MEMBER });
  d.guests.set('larkwing.example', () => DEAR);
  const first = d.run();
  await assert.rejects(d.does(first, 'open', { source: 'Larkwing' }), { code: 'needs_sign_in' });
  // Why there is no account stands in what the bot is told.
  const second = d.run();
  d.chooses(() => {
    throw new XinuError('unsupported', 'connections to sites are not open yet');
  });
  await assert.rejects(
    d.does(second, 'open', { source: 'Larkwing' }),
    /connections to sites are not open yet/,
  );
  for (const run of [first, second]) assert.equal(d.lines(run)['Larkwing'], 'Not checked: sign-in');
  assert.deepEqual(d.visits, []);
  // The bot can read in the owner's words that they want none, and then it says whose prices these are.
  const guest = await d.does(second, 'open', { source: 'Larkwing', signIn: false });
  assert.match(JSON.stringify(guest.content), /prices for everyone/);
  assert.deepEqual(d.visits, ['guest larkwing.example']);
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
  await d.does(run, 'open', { source: 'Farefinch' });
  await d.does(run, 'read', { source: 'Farefinch', ...READS });
  assert.match(d.said(run), /^Flights: Farefinch, 241 EUR/);
});

for (const needs of ['sign_in', 'challenge'] as const)
  test(`on-its-own: work that a clock began asks the owner for a ${needs}, does the rest, and goes on there`, async (t) => {
    const d = lookupLab(t, { sources: SOURCES, steps: needs === 'sign_in' ? MEMBER : PLAIN });
    const run = d.run(false);
    d.guests.set('farefinch.example', () => FARE);
    d.members.set('larkwing.example', () => DEAR);
    d.guests.set('larkwing.example', () => ({
      ...pageOf(),
      challenge: { kind: 'wall', solved: false } as never,
    }));
    d.chooses(() => ({ account: ACCOUNT }));
    await assert.rejects(d.does(run, 'open', { source: 'Larkwing' }), { code: 'needs_sign_in' });
    assert.deepEqual(
      d.cards.map((c) => c.is),
      [needs],
    );
    await d.does(run, 'open', { source: 'Farefinch' });
    await d.does(run, 'read', { source: 'Farefinch', ...READS });
    // Nothing else is left: the run waits as long as the card does, for the owner may be asleep.
    const { wait } = await d.does(run, 'open', { source: 'Larkwing' });
    assert.equal(wait?.needs, needs);
    assert.ok((wait?.expiresAt ?? 0) > d.clock.now() + 23 * 3_600_000);

    d.guests.set('larkwing.example', () => DEAR);
    d.ownerDid();
    await d.does(run, 'open', { source: 'Larkwing' });
    await d.does(run, 'read', { source: 'Larkwing', ...READS });
    assert.deepEqual(d.lines(run), { Farefinch: 'Done · 1 flight', Larkwing: 'Done · 1 flight' });
    assert.equal(d.said(run), 'Flights: Farefinch, 241 EUR.');
  });

test('signed-out: an account whose session is over asks the owner to sign in, and is not given up', async (t) => {
  const d = lookupLab(t, { sources: SOURCES, steps: MEMBER });
  d.chooses(() => ({ account: ACCOUNT }));
  d.isSignedIn(ACCOUNT);
  d.members.set('larkwing.example', () => new XinuError('needs_sign_in', 'nobody is signed in there'));
  const run = d.run();
  await assert.rejects(d.does(run, 'open', { source: 'Larkwing' }), /the owner has a card for Larkwing/);
  assert.deepEqual(d.cards, [{ is: 'sign_in', at: 'larkwing.example' }]);
});
