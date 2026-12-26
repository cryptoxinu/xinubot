import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, MandateChangeAnswer, MandateOffer } from '@xinu/proto';
import type { Credentials } from '../../src/connections/types.ts';
import { AddressGroups } from '../../src/connectors/contacts/groups.ts';
import type { ContactsBackend, GroupBook } from '../../src/connectors/contacts/types.ts';
import { floorsOfSend } from '../../src/outbound/floors.ts';
import { GROUP_CHANGED } from '../../src/policy/mandates/groups.ts';
import { registerFloor } from '../../src/policy/registries.ts';
import { mail as letterTo, send } from '../fakes/fixture-tools.ts';
import { type CalendarTest, calendarStart } from '../support/calendar-start.ts';
import { ADDRESS, davStart } from '../support/dav-start.ts';
import type { AtWork } from '../support/engine-start.ts';
import { alex, sam, samAtWork } from '../support/fake-auth/profiles.ts';
import type { Person } from '../support/fake-auth/server.ts';
import type { Book } from '../support/fake-calendar/index.ts';
import { signSheet } from '../support/mandates.ts';
import { inTime } from '../support/mcp-start.ts';

const MINUTE = 60_000;
const LATER = 2 * MINUTE;
const [DANA, KIM, IVO] = ['dana@acorn.example', 'kim@firm.example', 'ivo@marsh.example'];
const TEAM = 'contactGroups/a1';

const group = (b: Book) => b.cardGroups[0] ?? assert.fail('there is no group');

let ops = 0;
/** What the owner and a bot do with a permission about a group of an account. */
function lab(x: CalendarTest, account: string) {
  const stage = (group: string, of = account): Promise<MandateOffer> =>
    inTime(
      x,
      x.route<MandateOffer>('POST /mandates/pending', {
        body: {
          clientOpId: `groups-${++ops}`,
          draft: {
            ...{ bot: 'primary', space: 'work', purpose: 'Writes to the team.' },
            balance: { modelDayMicro: 1_000_000, modelMonthMicro: 10_000_000 },
            add: [
              {
                ...{ tool: 'fixture_send', operation: 'send', covers: ['first_contact'] },
                subject: { kind: 'contacts_group', account: of, group },
              },
            ],
          },
        },
      }),
    );
  const sign = async (offer: MandateOffer): Promise<string> => {
    const { mandates } = await inTime(
      x,
      x.route<{ mandates: MandateChangeAnswer[] }>('POST /mandates/confirm', {
        body: {
          clientOpId: `groups-${++ops}`,
          selections: [signSheet(x.phone, offer, { now: x.clock.now() })],
        },
      }),
    );
    return mandates[0]?.mandateId ?? assert.fail('nothing was signed');
  };
  return {
    stage,
    sign,
    /** Signed as it is offered, and a run that works under it. */
    allowed: async (group: string): Promise<AtWork> => x.atWork({ mandate: await sign(await stage(group)) }),
    says: async (w: AtWork, ...to: string[]): Promise<string> =>
      (await inTime(x, x.judge(w.ctx, send(letterTo(account, { to }))))).answer,
    propose: (w: AtWork, ...to: string[]) =>
      inTime(x, x.propose(w.ctx, send(letterTo(account, { to }), `Hello ${++ops}`))),
    /** What the owner was told of the group. */
    told: (): string[] =>
      x
        .cards('notice')
        .map((c) => c.body as unknown as { code: string; text: string })
        .flatMap(({ code, text }) => (code === GROUP_CHANGED ? [text] : [])),
  };
}
/** A calendar and an address book of one sign-in. */
async function together(x: CalendarTest, provider: 'google' | 'microsoft', person: Person): Promise<string> {
  const parts = [`${provider}_calendar`, `${provider}_contacts`];
  const v = await inTime(
    x,
    x.connect(provider, x.auth[provider], person, { space: 'work', parts, keep: true }),
  );
  return v.parts?.find((p) => p.service === parts[0])?.id ?? assert.fail('there is no calendar');
}
/** Dana and Kim are of the team, and Ivo is only known. */
async function team(t: TestContext, wire: () => void = () => undefined) {
  const x = await calendarStart(t, { wire });
  const account = await together(x, 'google', sam);
  const book = x.book(sam);
  book.cardGroups.push({ id: TEAM, name: 'Team' });
  book.people.push(
    { name: 'Dana Reed', mails: [DANA], groups: [TEAM] },
    { name: 'Kim Vale', mails: [KIM], groups: [TEAM] },
    { name: 'Ivo Marsh', mails: [IVO] },
  );
  x.thread('work');
  return { x, account, book, ...lab(x, account) };
}

// -- Whom it reaches, at each service

for (const [name, provider, put] of [
  [
    'google',
    'google',
    (b: Book) => {
      b.cardGroups.push(
        { id: TEAM, name: 'Team' },
        { id: 'contactGroups/myContacts', name: 'Team', system: true },
      );
      return { groups: [TEAM] };
    },
  ],
  [
    'a folder at microsoft',
    'microsoft',
    (b: Book) => {
      b.cardGroups.push({ id: 'AAwork', name: 'Work' }, { id: 'AAteam', name: 'Team', within: 'AAwork' });
      return { folder: 'AAteam' };
    },
  ],
  ['a category at microsoft', 'microsoft', () => ({ groups: ['Team'] })],
] as const)
  test(`group.reach: a permission for a group reaches whoever is in it now, and nobody else: ${name}`, async (t) => {
    const x = await calendarStart(t);
    const account = await together(x, provider, sam);
    const there = put(x.book(sam));
    const in_ = 'groups' in there ? { groups: [...there.groups] } : there;
    const dana = { name: 'Dana Reed', mails: [DANA], ...in_ };
    x.book(sam).people.push(dana, { name: 'Kim Vale', mails: [KIM], ...in_ }, { name: 'Ivo', mails: [IVO] });
    const l = lab(x, account);
    const offer = await l.stage(' team ');
    // The card names the group as the owner writes it, and how many are in it.
    assert.deepEqual(
      [offer.terms[0]?.grant.subject, offer.terms[0]?.group],
      [{ kind: 'contacts_group', account, group: 'Team' }, { people: 2 }],
    );
    const w = await x.atWork({ mandate: await l.sign(offer) });
    assert.deepEqual([await l.says(w, DANA), await l.says(w, KIM)], ['allow', 'allow']);
    // Everybody whom a letter goes to has to be of the group.
    assert.deepEqual([await l.says(w, DANA, KIM), await l.says(w, DANA, IVO)], ['allow', 'ask']);
    assert.equal(await l.says(w, IVO), 'ask');

    // For a burst of messages the book is read once.
    const asked = x.calendars.asked.length;
    await l.says(w, KIM);
    assert.equal(x.calendars.asked.length, asked);
    // Whoever is taken out is out a minute later at the most.
    x.book(sam).people.splice(0, 1, { name: 'Dana Reed', mails: [DANA] });
    await x.clock.advance(MINUTE);
    assert.deepEqual([await l.says(w, DANA), await l.says(w, KIM)], ['ask', 'allow']);
    assert.deepEqual(l.told(), []);
    await w.end();
  });

test('group.reach: the lists and the words of a book at Apple are groups too', async (t) => {
  const { x, dav, connect } = await davStart(t);
  const account = await connect('dav');
  const cards = dav.book();
  dav.card(cards, 'dana.vcf', 'UID:u-dana', 'FN:Dana Reed', `EMAIL:${DANA}`, 'CATEGORIES:Club,Chess');
  dav.card(cards, 'kim.vcf', 'UID:u-kim', 'FN:Kim Vale', `EMAIL:${KIM}`);
  dav.card(
    cards,
    'team.vcf',
    ...['UID:u-team', 'FN:Team', 'N:Team;;;;', 'X-ADDRESSBOOKSERVER-KIND:group'],
    ...['X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:u-kim', 'X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:u-gone'],
  );
  await connect('dav_contacts');
  assert.equal(x.account(account).config['address'], ADDRESS);
  const l = lab(x, account);
  for (const [group, one, other] of [
    ['Team', KIM, DANA],
    ['Club', DANA, KIM],
  ] as const) {
    const w = await l.allowed(group);
    assert.deepEqual([await l.says(w, one), await l.says(w, other)], ['allow', 'ask'], group);
    await w.end();
  }
});

test('group.reach: where a letter to several people asks, as with a new mail, a group does not answer that', async (t) => {
  const rule = floorsOfSend(() => false);
  const { allowed, says } = await team(t, () => registerFloor('fixture_send', 'send', null, rule));
  const w = await allowed('Team');
  assert.deepEqual([await says(w, DANA), await says(w, DANA, KIM)], ['allow', 'ask']);
  await w.end();
});

test('group.reach: a reading that has lasted longer than it counts is done once more', async (t) => {
  const { x, account } = await team(t);
  const slow = Promise.withResolvers<void>();
  let read = 0;
  const book: GroupBook = {
    all: true,
    groups: [{ id: TEAM, name: 'Team', members: new Set(['c1']), ownersAlone: true }],
    cards: [{ id: 'c1', name: 'Dana Reed', emails: [DANA], phones: [] }],
  };
  const backend: Pick<ContactsBackend, 'stamp' | 'groups'> = {
    stamp: () => Promise.resolve(null),
    async groups() {
      read += 1;
      if (read === 1) await slow.promise;
      return book;
    },
  };
  const groups = new AddressGroups({
    ...{ clock: x.clock, store: () => x.f.host?.store ?? assert.fail('it does not run') },
    mask: (text) => ({ text, codes: 0, links: 0, all: 0 }),
    contacts: { at: (_, work) => work(backend as ContactsBackend, {} as Credentials) },
  });
  const first = groups.read(account);
  await x.clock.advance(LATER);
  const second = groups.read(account);
  slow.resolve();
  await Promise.all([first, second]);
  assert.equal(read, 2);
  const now = x.read((r) => groups.now(r, account, 'Team'));
  assert.equal(typeof now === 'string' ? now : now.people, 1);
});

// -- Whatever is not certain makes it nobody

for (const [what, change] of [
  [
    'the book cannot be read',
    (_, x) =>
      x.calendars.refuse({ status: 403, body: '{}' }, { times: 50, when: /contactGroups|connections/ }),
  ],
  [
    'a card of the book cannot be read',
    (_, x) => {
      x.calendars.spoils = (one, body) =>
        /connections$/.test(one.path)
          ? { ...body, connections: [...(body['connections'] as JsonObject[]), null] }
          : body;
    },
  ],
  ['the group has another name now', (b) => void (group(b).name = 'Old team')],
  [
    'a new group has its name',
    (b) => {
      b.cardGroups.splice(0, 1, { id: 'contactGroups/b2', name: 'Team' });
      for (const p of b.people) if (p.groups !== undefined) p.groups = ['contactGroups/b2'];
    },
  ],
  ['two groups have this name', (b) => void b.cardGroups.push({ id: 'contactGroups/b2', name: 'TEAM' })],
  ['the group is gone', (b) => void b.cardGroups.splice(0)],
  ['somebody else has the address too', (b) => void b.people.push({ name: 'Rex Holt', mails: [DANA] })],
  [
    'the owner has taken the address off the card, and Google adds it from a profile',
    (b) => {
      b.people.splice(0, 1, { name: 'Dana Reed', inProfile: [DANA], groups: [TEAM] });
    },
  ],
] as [string, (b: Book, x: CalendarTest) => void][])
  test(`group.closed: nobody is in it when ${what}`, async (t) => {
    const { x, book, allowed, says } = await team(t);
    const w = await allowed('Team');
    assert.equal(await says(w, DANA), 'allow');
    change(book, x);
    await x.clock.advance(LATER);
    assert.equal(await says(w, DANA), 'ask');
    await w.end();
  });

test('group.closed: a card that the server left out is asked for again, also when it says that nothing was changed', async (t) => {
  const { x, dav, connect } = await davStart(t);
  const account = await connect('dav');
  const cards = dav.book();
  dav.card(cards, 'dana.vcf', 'UID:u-dana', 'FN:Dana Reed', `EMAIL:${DANA}`, 'CATEGORIES:Club');
  dav.card(cards, 'kim.vcf', 'UID:u-kim', 'FN:Kim Vale', `EMAIL:${KIM}`);
  await connect('dav_contacts');
  const { allowed, says } = lab(x, account);
  const w = await allowed('Club');
  assert.equal(await says(w, DANA), 'allow');
  // It could be the second card with this address.
  const kim = cards.files.get('kim.vcf') ?? assert.fail();
  kim.odd = 'silent';
  cards.version += 1;
  await x.clock.advance(LATER);
  assert.equal(await says(w, DANA), 'ask');
  delete kim.odd;
  await x.clock.advance(MINUTE);
  assert.equal(await says(w, DANA), 'allow');
  await w.end();
});

test('group.closed: a sheet about a group that nobody can speak for is not drawn, and says why', async (t) => {
  const { x, account, book, stage } = await team(t);
  const refused = (reason: string) => (e: { code?: string; details?: JsonObject }) =>
    e.code === 'unsupported' && e.details?.['reason'] === reason;
  await assert.rejects(stage('Family'), refused('group_not_there'));
  // The book of another account answers for nobody.
  const other = await x.link('google', alex);
  await assert.rejects(stage('Team', other), refused('group_no_book'));
  // In an organisation nobody can say here who else may change the book.
  const firm = await together(x, 'google', samAtWork);
  x.book(samAtWork).cardGroups.push({ id: TEAM, name: 'Team' });
  await assert.rejects(stage('Team', firm), refused('group_not_alone'));
  x.calendars.refuse({ status: 403, body: '{}' }, { times: 50, when: /contactGroups|connections/ });
  await x.clock.advance(LATER);
  await assert.rejects(stage('Team', account), refused('group_unread'));
  x.calendars.refusals.length = 0;
  book.cardGroups.push({ id: 'contactGroups/b2', name: 'team' });
  await x.clock.advance(LATER);
  await assert.rejects(stage('Team', account), refused('group_twice'));
});

test('group.count: people without an address of their own are counted, and named as not reached', async (t) => {
  const { book, stage } = await team(t);
  book.people.push(
    { name: 'Uma Bell', groups: [TEAM], phones: ['+1 202 555 0100'] },
    { name: 'Dana at home', mails: [DANA], groups: [TEAM] },
  );
  // Both cards with one address are nobody, whoever of the two is meant.
  assert.deepEqual((await stage('Team')).terms[0]?.group, { people: 4, unreached: 3 });
});

// -- Growing

test('group.grows: the owner hears of somebody new before a message can reach them', async (t) => {
  const { x, book, allowed, says, told } = await team(t);
  const w = await allowed('Team');
  book.people.push({ name: 'Rex Holt', mails: ['rex@holt.example'], groups: [TEAM] });
  await x.clock.advance(LATER);
  assert.equal(await says(w, 'rex@holt.example'), 'allow');
  const [text = '', ...more] = told();
  assert.deepEqual(more, []);
  assert.match(text, /“Team”.*Rex Holt \(rex@holt\.example\).*“primary” may now send to them too/);
  // Of the others nothing is said, and of the same person nothing more, also after the daemon was killed.
  await x.clock.advance(LATER);
  await says(w, 'rex@holt.example');
  await w.end();
  const mandate = w.run.mandate ?? assert.fail('it works under one');
  await inTime(x, x.restart());
  const next = await x.atWork({ mandate });
  assert.deepEqual([await says(next, 'rex@holt.example'), await says(next, IVO)], ['allow', 'ask']);
  assert.equal(told().length, 1);
  // Whoever comes back is told of again.
  const [rex] = book.people.splice(3, 1);
  await x.clock.advance(LATER);
  assert.equal(await says(next, 'rex@holt.example'), 'ask');
  book.people.push(rex ?? assert.fail('Rex was there'));
  await x.clock.advance(LATER);
  assert.equal(await says(next, 'rex@holt.example'), 'allow');
  assert.equal(told().length, 2);
  await next.end();
});

test('group.grows: it is looked at every hour too, and a group that is gone is said once', async (t) => {
  const { x, book, allowed, told } = await team(t);
  const w = await allowed('Team');
  await w.end();
  const upkeep = () => inTime(x, x.job('policy.upkeep'));
  await upkeep();
  book.people.push({ name: 'Rex Holt', mails: ['rex@holt.example'], groups: [TEAM] });
  await x.clock.advance(61 * MINUTE);
  await upkeep();
  assert.equal(told().length, 1, x.f.lines.slice(-6).join(''));
  book.cardGroups.splice(0);
  for (let n = 0; n < 2; n += 1) {
    await x.clock.advance(61 * MINUTE);
    await upkeep();
  }
  assert.equal(told().length, 2);
  assert.match(told()[1] ?? '', /no group “Team” any more.*“primary” asks again/);
});

test('group.grows: where the owner cannot be told, nobody new is reached', async (t) => {
  const { x, book, allowed, says, told } = await team(t);
  const w = await allowed('Team');
  const archive = (at: number | null) =>
    x.tx((tx) => void tx.prepare('UPDATE threads SET archived_at = ?').run([at]));
  archive(x.clock.now());
  book.people.push({ name: 'Rex Holt', mails: ['rex@holt.example'], groups: [TEAM] });
  await x.clock.advance(LATER);
  assert.deepEqual([await says(w, 'rex@holt.example'), await says(w, DANA), told()], ['ask', 'allow', []]);
  archive(null);
  await x.clock.advance(LATER);
  assert.deepEqual([await says(w, 'rex@holt.example'), told().length], ['allow', 1]);
  await w.end();
});

test('group.grows: a book that does not answer is asked again at the next round, and not an hour later', async (t) => {
  const { x, book, allowed, told } = await team(t);
  await (await allowed('Team')).end();
  const upkeep = () => inTime(x, x.job('policy.upkeep'));
  await upkeep();
  book.people.push({ name: 'Rex Holt', mails: ['rex@holt.example'], groups: [TEAM] });
  x.calendars.refuse({ status: 503 }, { times: 200, when: /contactGroups|connections/ });
  await x.clock.advance(61 * MINUTE);
  await upkeep();
  assert.deepEqual(told(), []);
  x.calendars.refusals.length = 0;
  await x.clock.advance(10 * MINUTE);
  await upkeep();
  assert.equal(told().length, 1, x.f.lines.slice(-6).join(''));
});

test('group.sheet: whoever came between the sheet and the signature is told of, whatever the sheet says by then', async (t) => {
  const { x, book, stage, sign, told } = await team(t);
  const offer = await stage('Team');
  book.people.push({ name: 'Rex Holt', mails: ['rex@holt.example'], groups: [TEAM] });
  await x.clock.advance(LATER);
  await sign(offer);
  assert.equal(told().length, 1);
  assert.match(told()[0] ?? '', /Rex Holt/);
});

// -- Until the act itself

test('group.dispatch: whoever is taken out after the yes of the permission gets nothing', async (t) => {
  const { x, book, allowed, propose } = await team(t);
  const w = await allowed('Team');
  const [one, two] = [await propose(w, DANA), await propose(w, KIM)];
  assert.deepEqual([one.action?.state, two.action?.state], ['approved', 'approved']);
  book.people.splice(0, 1, { name: 'Dana Reed', mails: [DANA] });
  await x.clock.advance(LATER);
  const sent = async (id = ''): Promise<string> =>
    inTime(x, x.send(w.ctx, id)).then(
      (a) => a.state,
      () => x.action(id).state,
    );
  assert.notEqual(await sent(one.action?.id), 'confirmed');
  assert.equal(await sent(two.action?.id), 'confirmed');
  assert.equal(x.service.done.length, 1);
  await w.end();
});

test('group.forget: what stands beside a term goes with the term and with the account', async (t) => {
  const { x, account, stage, sign } = await team(t);
  const rows = (): number =>
    x.read((r) => r.prepare("SELECT count(*) AS n FROM cursors WHERE stream GLOB 'group:*'").get([]))?.[
      'n'
    ] as number;
  const id = await sign(await stage('Team'));
  await stage('Team');
  assert.equal(rows(), 2);
  await x.route('POST /mandates/{id}/stop', { params: { id }, body: { clientOpId: `groups-${++ops}` } });
  await inTime(x, x.job('policy.upkeep'));
  assert.equal(rows(), 1, 'the sheet that waits still counts');
  // No address stands there, only digests.
  const kept = x.read((r) => r.prepare('SELECT position FROM cursors WHERE account_id = ?').all([account]));
  assert.doesNotMatch(JSON.stringify(kept), /@/);
});
