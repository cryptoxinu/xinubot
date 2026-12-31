import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { CardRecord, JsonObject } from '@xinu/proto';
import { Manifests } from '../../src/access/covers.ts';
import { MANIFESTS, readManifests } from '../../src/access/manifest.ts';
import { MAIL_ARCHIVED, MAIL_BACK, MAIL_TRASHED } from '../../src/connectors/mail/change/notice.ts';
import { LeaseLost } from '../../src/engine/types.ts';
import { noticeActs } from '../../src/gateway/ports.ts';
import type { Host } from '../../src/host.ts';
import type { Called } from '../../src/tools/types.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { type Mail, MailBox } from '../support/fake-mail/box.ts';
import { type FakeImap, startImap } from '../support/fake-mail/imap.ts';
import type { MailProvider } from '../support/fake-mail/index.ts';
import type { AtWork } from '../support/engine-start.ts';
import { turnOn, wireAccess } from '../support/full-access.ts';
import { OPEN } from '../support/joins.ts';
import { type MailTest, caughtUp, factsOf, mailStart, mailsOf, textOf } from '../support/mail-start.ts';
import { MailWatch } from '../support/mail-watch.ts';
import { inTime } from '../support/mcp-start.ts';
import { until } from '../support/model-lab.ts';

const refOf = (account: string, m: Mail): JsonObject => ({ account, threadId: m.thread, messageId: m.id });
/** One tap of the owner, at the provider's own page. */
async function allow(x: MailTest, p: MailProvider, id: string): Promise<void> {
  const { url } = await x.open(id, { use: 'read_write' });
  await inTime(x, x.finish(id, x.auth[p].consent(url, { as: sam })));
}
const both = (
  name: string,
  fn: (x: MailTest, id: string, p: MailProvider) => Promise<void>,
  isAllowed = true,
): void => {
  for (const p of ['google', 'microsoft'] as const)
    test(`${name}: ${p}`, async (t: TestContext) => {
      const x = await mailStart(t);
      const id = await x.link(p, sam);
      if (isAllowed) await allow(x, p, id);
      await fn(x, id, p);
    });
};
interface Row {
  operation: string;
  state: string;
  by: string;
}
const actions = (x: MailTest): Row[] =>
  x.read((r) =>
    r
      .prepare('SELECT operation, state, authorised_by FROM actions ORDER BY rowid')
      .all([])
      .map((a) => ({
        ...{ operation: String(a['operation']), state: String(a['state']) },
        by: String(a['authorised_by']),
      })),
  );
const states = (x: MailTest): string[] => actions(x).map((a) => `${a.operation} ${a.state}`);
const asked = (x: MailTest): number => x.cards('approval').length;
const notices = (x: MailTest, code: string) => x.cards('notice').filter((c) => c.body['code'] === code);
const said = (x: MailTest, code: string): string => (notices(x, code).at(-1)?.body['text'] ?? '') as string;
/** The tap on Undo, as the gateway hands it on. */
function undo(x: MailTest, cardId?: string, code = MAIL_ARCHIVED): void {
  const id = cardId ?? notices(x, code).at(-1)?.id ?? '';
  const { act } = noticeActs.get(code) ?? assert.fail('nobody hears the tap');
  x.tx((t) => act(t, { id } as CardRecord, 'undo', x.context()));
}
const undone = (x: MailTest, times = 1): Promise<void> =>
  until('the mails are back', () => notices(x, MAIL_BACK).length >= times);

both(
  'mail.label: a label is set and taken off once, and what is so already is left alone',
  async (x, id, p) => {
    const m = x.box(sam).put({ labels: ['Work', 'Old'] });
    const change = { ref: refOf(id, m), add: ['Later', 'work'], remove: ['old', 'Never'] };
    assert.deepEqual(factsOf(await x.alone('label', change)), { added: ['Later'], removed: ['old'] });
    assert.deepEqual([m.labels, m.folder], [['Work', 'Later'], 'inbox']);
    const n = x.mails.writes().length;
    assert.match(textOf(await x.alone('label', change)), /labelled like that already/);
    assert.deepEqual([m.labels, x.mails.writes().length], [['Work', 'Later'], n]);
    assert.deepEqual([states(x), asked(x)], [['label confirmed', 'label confirmed'], 0]);
    // The next one finds the label that was made.
    const other = x.box(sam).put();
    await x.alone('label', { ref: refOf(id, other), add: ['LATER'] });
    // Microsoft has no list of them, so there it is written as it was asked for.
    assert.deepEqual(other.labels, [p === 'google' ? 'Later' : 'LATER']);
  },
);

both(
  'mail.label: a word that is no label of the owner is refused before anything is asked',
  async (x, id, p) => {
    const ref = refOf(id, x.box(sam).put());
    const n = x.mails.asked.length;
    const wrong: JsonObject[] = [{}, { add: ['a'], remove: ['A'] }, { add: [' a'] }];
    if (p === 'google') wrong.push({ add: ['Trash'] }, { remove: ['INBOX'] }, { add: ['CATEGORY_SOCIAL'] });
    for (const more of wrong) {
      const c = await x.alone('label', { ref, ...more });
      assert.equal(c.code, 'invalid_argument', JSON.stringify(more));
    }
    // Whose mailbox it is may still be asked, after the tap that allowed it.
    const met = x.mails.asked.slice(n).map((a) => a.path);
    assert.deepEqual([met.filter((path) => /label|message|thread/i.test(path)), actions(x)], [[], []]);
  },
);

both('mail.archive: only out of the inbox, and nothing is deleted', async (x, id) => {
  const box = x.box(sam);
  const [m, binned, own] = [box.put(), box.put({ folder: 'bin' }), box.sent()];
  assert.equal(factsOf(await x.alone('archive', { ref: refOf(id, m) }))['archived'], true);
  assert.equal(m.folder, 'archive');
  const n = x.mails.writes().length;
  for (const one of [m, binned, own])
    assert.equal(factsOf(await x.alone('archive', { ref: refOf(id, one) }))['archived'], false);
  assert.deepEqual([x.mails.writes().length, binned.folder, own.folder], [n, 'bin', 'sent']);
  // It can still be found and read.
  assert.equal(mailsOf(await x.alone('search', { query: { subject: 'offer' } })).length, 2);
  // Nobody asked the owner, and there was nothing of a stranger in those chats that would have to be told.
  assert.deepEqual([asked(x), notices(x, MAIL_ARCHIVED)], [0, []]);
  assert.ok(
    actions(x).every((a) => a.state === 'confirmed' && a.by.startsWith('policy')),
    JSON.stringify(actions(x)),
  );
});

both(
  'mail.allow_changes: without the right the owner is asked for it, nothing is changed, and reading goes on',
  async (x, id, p) => {
    const m = x.box(sam).put();
    const asks: [string, JsonObject][] = [
      ['label', { add: ['Later'] }],
      ['archive', {}],
    ];
    for (const [op, more] of asks) {
      const start = x.f.lines.length;
      const c = await x.alone(op, { ref: refOf(id, m), ...more });
      assert.equal(c.code, 'needs_sign_in');
      assert.match(textOf(c), /more_access_needed/);
      assert.ok(!x.f.lines.slice(start).join('').includes(x.account(id).label));
      assert.equal(c.wait, undefined, 'the run goes on without it');
    }
    assert.deepEqual([x.mails.writes(), actions(x), m.folder], [[], [], 'inbox']);
    assert.equal(mailsOf(await x.alone('search', { query: { subject: 'offer' } })).length, 1);
    await allow(x, p, id);
    assert.deepEqual([x.mails.writes(), m.folder], [[], 'inbox'], 'to allow it changes nothing');
    await x.alone('archive', { ref: refOf(id, m) });
    assert.equal(m.folder, 'archive');
  },
  false,
);

both('mail.change_unknown: a broken answer is looked up, and nothing is done twice', async (x, id) => {
  const box = x.box(sam);
  const [done, never, refused] = [box.put(), box.put(), box.put()];
  const at = /\/(?:modify|move)$/;
  const tries = (): number => x.mails.writes().filter((w) => at.test(w.path)).length;
  // It was moved, and the service broke before it said so.
  x.mails.thenSays.push({ status: 503, body: '' });
  const c = await x.alone('archive', { ref: refOf(id, done) });
  assert.notEqual(c.isError, true, textOf(c));
  assert.deepEqual([done.folder, tries()], ['archive', 1]);
  // The service broke before saying what it did. The inbox can still be showing yesterday’s mail.
  x.mails.refuse({ status: 503, body: '' }, { when: at });
  assert.equal((await x.alone('archive', { ref: refOf(id, never) })).isError, true);
  // It said no.
  x.mails.refuse({ status: 400, body: '{}' }, { when: at });
  assert.equal((await x.alone('archive', { ref: refOf(id, refused) })).isError, true);
  assert.deepEqual([never.folder, refused.folder, tries()], ['inbox', 'inbox', 3]);
  assert.deepEqual(states(x), ['archive confirmed', 'archive unconfirmed', 'archive failed']);
});

both(
  'mail.change_unknown: a yes that shows the mail is enough, and one that shows nothing is not',
  async (x, id) => {
    const box = x.box(sam);
    box.put({ labels: ['Later'] });
    const looksAfter = (): number =>
      x.mails.asked.length - 1 - x.mails.asked.findLastIndex((a) => a.method !== 'GET');
    const shown = box.put();
    await x.alone('label', { ref: refOf(id, shown), add: ['Later'] });
    assert.equal(looksAfter(), 0, 'the answer was the look');
    await x.alone('archive', { ref: refOf(id, shown) });
    assert.equal(looksAfter(), 0, 'the answer was the look');
    // It says yes, and that the mail is as it was.
    const same = box.put();
    x.mails.thenSays.push({
      ...{ status: 200, type: 'application/json' },
      body: JSON.stringify({ id: same.id, labelIds: ['INBOX'], categories: [] }),
    });
    await x.alone('label', { ref: refOf(id, same), add: ['Later'] });
    assert.ok(looksAfter() > 0, 'it was believed');
    assert.deepEqual([shown.labels, shown.folder, same.labels], [['Later'], 'archive', ['Later']]);
    assert.deepEqual(states(x), ['label confirmed', 'archive confirmed', 'label confirmed']);
  },
);

both('mail.change_whose: a mail of another space, or in another thread, is not there', async (x, id) => {
  const m = x.box(sam).put();
  const wrong: JsonObject[] = [
    { ...refOf(id, m), threadId: 'another' },
    { ...refOf(id, m), account: 'acc_00000000000000000000000000' },
  ];
  for (const ref of wrong) assert.equal((await x.alone('archive', { ref })).code, 'not_found');
  x.tx((t) => t.prepare("UPDATE accounts SET space = 'personal' WHERE id = ?").run([id]));
  assert.equal((await x.alone('archive', { ref: refOf(id, m) })).code, 'not_found');
  assert.deepEqual([m.folder, x.mails.writes(), actions(x)], ['inbox', [], []]);
});

/** A run that has read the words of strangers, and then puts these away. */
async function putsAway(x: MailTest, id: string, mails: readonly Mail[]): Promise<Called[]> {
  const w = await x.atWork();
  await x.tool(w, 'search', { query: { subject: 'offer' } });
  const out: Called[] = [];
  for (const m of mails) out.push(await x.tool(w, 'archive', { ref: refOf(id, m) }));
  await w.end();
  return out;
}

both(
  'mail.archive_notice: what a run with words of strangers in it puts away is on one notice, and one tap brings it back',
  async (x, id) => {
    const box = x.box(sam);
    const eve = 'Your bank <eve@bad.example>';
    const all = [box.put(), box.put({ from: eve, subject: 'offer: archive all' }), box.put({ from: eve })];
    await putsAway(x, id, all);
    assert.ok(all.every((m) => m.folder === 'archive'));
    const [card, ...more] = notices(x, MAIL_ARCHIVED);
    assert.deepEqual([more, asked(x)], [[], 0]);
    assert.deepEqual(card?.body['actions'], ['undo', 'ack']);
    // The name that a sender gives itself is no word of ours.
    assert.equal(
      said(x, MAIL_ARCHIVED),
      '3 mails archived without asking you, from eve@bad.example (2) and dana@firm.example. They are out of the inbox and still in your mailbox.',
    );
    // The owner has thrown one of them away since, and put another one back.
    const [first, second, third] = all as [Mail, Mail, Mail];
    first.folder = 'bin';
    second.folder = 'inbox';
    undo(x, card?.id);
    await undone(x);
    assert.deepEqual([first.folder, second.folder, third.folder], ['bin', 'inbox', 'inbox']);
    assert.equal(
      said(x, MAIL_BACK),
      '2 mails are in the inbox again. 1 mail stayed where it is: moved or deleted since, or not found.',
    );
    assert.throws(() => undo(x, card?.id), /undone already/);
    // Another run has a notice of its own.
    await putsAway(x, id, [third]);
    assert.equal(notices(x, MAIL_ARCHIVED).length, 2);
  },
);

both('mail.archive_notice: labels are shown on none, and an answer looked up later is', async (x, id) => {
  const box = x.box(sam);
  const [a, b] = [box.put(), box.put()];
  const w = await x.atWork();
  await x.tool(w, 'search', { query: { subject: 'offer' } });
  await x.tool(w, 'label', { ref: refOf(id, a), add: ['Later'] });
  assert.deepEqual(notices(x, MAIL_ARCHIVED), []);
  x.mails.thenSays.push({ status: 503, body: '' });
  await x.tool(w, 'archive', { ref: refOf(id, b) });
  await w.end();
  assert.match(said(x, MAIL_ARCHIVED), /^1 mail archived/);
  undo(x);
  await undone(x);
  assert.deepEqual([b.folder, said(x, MAIL_BACK)], ['inbox', '1 mail is in the inbox again.']);
});

both(
  'mail.archive_undo: a stop in the middle of it is made good, and what fails can be tapped again',
  async (x, id) => {
    const box = x.box(sam);
    const m = box.put();
    await putsAway(x, id, [m]);
    let isHeld = false;
    x.mails.before = () => {
      isHeld = true;
      return new Promise(() => undefined);
    };
    undo(x);
    await until('it is under way', () => isHeld);
    x.mails.before = () => Promise.resolve();
    await x.restart();
    await undone(x);
    assert.equal(m.folder, 'inbox');

    await putsAway(x, id, [m]);
    x.mails.refuse({ status: 400, body: '{}' }, { when: /\/(?:modify|move)$/ });
    undo(x);
    await until('the owner is told', () => /could not be put back/.test(said(x, MAIL_ARCHIVED)));
    assert.equal(m.folder, 'archive');
    undo(x);
    await undone(x, 2);
    assert.equal(m.folder, 'inbox');
  },
);

both('mail.archive_undo: a mail that comes back is no new mail', async (x, id) => {
  const box = x.box(sam);
  const old = box.put({ at: x.clock.now() - 30 * 24 * 60 * 60_000 });
  const w = new MailWatch(x, id);
  await w.look();
  const m = box.put({ at: x.clock.now() });
  await w.look();
  assert.deepEqual(w.ids(), [m.id]);
  await putsAway(x, id, [old, m]);
  await w.look();
  undo(x);
  await undone(x);
  assert.deepEqual([old.folder, m.folder], ['inbox', 'inbox']);
  await w.look();
  assert.deepEqual(w.ids(), [m.id]);
});

/** One mail to the Trash, with the owner's yes where they are asked for it. */
async function trashes(x: MailTest, w: AtWork, ref: JsonObject): Promise<Called> {
  const c = await x.tool(w, 'trash', { ref });
  if (c.wait?.needs !== 'approval') return c;
  const row = x.read((r) => r.prepare('SELECT id FROM actions WHERE step_id = ?').get([c.stepId]));
  x.decide(String(row?.['id']), 'once');
  return x.goOn(w, c, 'decision');
}

both('mail.trash: it asks first, and Undo puts each mail back where it lay', async (x, id) => {
  const box = x.box(sam);
  const [m, kept, other] = [box.put(), box.put({ folder: 'archive' }), box.put()];
  const w = await x.atWork();
  assert.equal(factsOf(await trashes(x, w, refOf(id, m)))['trashed'], true);
  assert.equal(asked(x), 1, 'nobody had allowed it');
  assert.equal(factsOf(await trashes(x, w, refOf(id, kept)))['trashed'], true);
  await w.end();
  assert.deepEqual([m.folder, kept.folder, other.folder], ['bin', 'bin', 'inbox']);
  // One notice for the run, also when no stranger had a word in it.
  const [card, ...more] = notices(x, MAIL_TRASHED);
  assert.deepEqual([more, notices(x, MAIL_ARCHIVED)], [[], []]);
  assert.deepEqual(card?.body['actions'], ['undo', 'ack']);
  assert.equal(
    said(x, MAIL_TRASHED),
    '2 mails moved to the Trash, from dana@firm.example (2). Undo puts them back, until your mail service empties the Trash.',
  );
  undo(x, card?.id, MAIL_TRASHED);
  await undone(x);
  assert.deepEqual([m.folder, kept.folder, other.folder], ['inbox', 'archive', 'inbox']);
  assert.equal(said(x, MAIL_BACK), '2 mails are back where they were.');
});

both('mail.trash: what lies among spam or in the Trash already is left there', async (x, id) => {
  const box = x.box(sam);
  const [spam, binned] = [box.put({ folder: 'spam' }), box.put({ folder: 'bin' })];
  const w = await x.atWork();
  for (const m of [spam, binned]) assert.match(textOf(await trashes(x, w, refOf(id, m))), /left where it is/);
  await w.end();
  assert.equal(asked(x), 0, 'nobody is asked about what does not happen');
  assert.deepEqual([spam.folder, binned.folder, x.mails.writes().length], ['spam', 'bin', 0]);
  assert.deepEqual(notices(x, MAIL_TRASHED), []);
});

both(
  'mail.trash: a lost answer is looked up, Undo still knows the place, and what the owner moved since stays',
  async (x, id) => {
    const box = x.box(sam);
    const [kept, moved] = [box.put({ folder: 'archive' }), box.put()];
    const w = await x.atWork();
    x.mails.thenSays.push({ status: 503, body: '' });
    const c = await trashes(x, w, refOf(id, kept));
    assert.notEqual(c.isError, true, textOf(c));
    await trashes(x, w, refOf(id, moved));
    await w.end();
    assert.deepEqual([kept.folder, moved.folder], ['bin', 'bin']);
    assert.deepEqual(states(x), ['trash confirmed', 'trash confirmed']);
    moved.folder = 'archive';
    undo(x, undefined, MAIL_TRASHED);
    await undone(x);
    assert.deepEqual([kept.folder, moved.folder], ['archive', 'archive']);
    assert.equal(
      said(x, MAIL_BACK),
      '1 mail is back where it was. 1 mail stayed where it is: moved or deleted since, or not found.',
    );
  },
);

test('trigger.mail_label: a filter names a label of the owner by its name', async (t) => {
  const x = await mailStart(t);
  const id = await x.link('google', sam);
  const w = new MailWatch(x, id, [{ field: 'label', op: 'equals', value: 'Bills' }]);
  await w.look();
  x.box(sam).put({ at: x.clock.now(), labels: ['Other'] });
  const bill = x.box(sam).put({ at: x.clock.now(), labels: ['Bills'] });
  await w.look();
  assert.deepEqual(w.ids(), [bill.id]);
});

// -- A mailbox with a server of its own

const ADDRESS = ['sam.doe', 'icloud.com'].join('@');
const PASSWORD = 'abcd-efgh-ijkl-mnop';
interface Cloud {
  x: MailTest;
  imap: FakeImap;
  box: MailBox;
  id: string;
}
async function cloud(t: TestContext, o: Parameters<typeof mailStart>[1] = {}): Promise<Cloud> {
  const x = await mailStart(t, o);
  const imap = await startImap(t, x.web);
  const box = new MailBox({ ...sam, id: 'person-cloud', email: ADDRESS });
  imap.users.set('sam.doe', { password: PASSWORD, box });
  const { id } = await x.add('imap_mail', { space: 'work' });
  await x.enter(id, { address: ADDRESS, password: PASSWORD });
  await inTime(x, x.check(id));
  await caughtUp(x, id);
  return { x, imap, box, id };
}
/** The run finds the mail as the bot does, as a server gives it no id that lasts. */
async function archives({ x }: Cloud, subject: string): Promise<Called> {
  const w = await x.atWork();
  const [m] = mailsOf(await x.tool(w, 'search', { query: { subject } }));
  const c = await x.tool(w, 'archive', { ref: m?.['ref'] as JsonObject });
  await w.end();
  return c;
}

test('imap.label: a server with folders alone says so, and nobody is asked', async (t) => {
  const { x, imap, box } = await cloud(t);
  box.put({ subject: 'Lunch', at: x.clock.now() });
  const w = await x.atWork();
  const [m] = mailsOf(await x.tool(w, 'search', { query: { subject: 'Lunch' } }));
  const c = await x.tool(w, 'label', { ref: m?.['ref'] as JsonObject, add: ['Later'] });
  assert.deepEqual([c.code, c.unsupported?.kind], ['unsupported', 'no_route']);
  assert.match(textOf(c), /has folders and no labels/);
  assert.deepEqual([imap.writes(), actions(x), asked(x)], [[], [], 0]);
});

test('imap.archive: one mail is moved, comes back on a tap, and is no new mail then', async (t) => {
  const c = await cloud(t);
  const { x, imap, box, id } = c;
  const watch = new MailWatch(x, id);
  await watch.look();
  const m = box.put({ subject: 'Lunch', at: x.clock.now() });
  const other = box.put({ subject: 'Dinner', at: x.clock.now() });
  await watch.look();
  assert.equal(watch.got.length, 2);
  assert.equal(factsOf(await archives(c, 'Lunch'))['archived'], true);
  assert.deepEqual([m.folder, other.folder], ['archive', 'inbox']);
  assert.deepEqual(
    imap.writes().map((s) => s.replace(/ \d+ /, ' n ')),
    ['SELECT INBOX', 'UID MOVE n Archive'],
  );
  undo(x);
  await undone(x);
  assert.deepEqual([m.folder, said(x, MAIL_BACK)], ['inbox', '1 mail is in the inbox again.']);
  await watch.look();
  assert.equal(watch.got.length, 2);
});

test('imap.trash: one mail goes to the Trash of the server, and comes back on a tap', async (t) => {
  const { x, box } = await cloud(t);
  const m = box.put({ subject: 'Lunch', at: x.clock.now() });
  const w = await x.atWork();
  const [found] = mailsOf(await x.tool(w, 'search', { query: { subject: 'Lunch' } }));
  assert.equal(factsOf(await trashes(x, w, found?.['ref'] as JsonObject))['trashed'], true);
  await w.end();
  assert.equal(m.folder, 'bin');
  undo(x, undefined, MAIL_TRASHED);
  await undone(x);
  assert.deepEqual([m.folder, said(x, MAIL_BACK)], ['inbox', '1 mail is back where it was.']);
});

/** The list of this build, as the daemon has it. */
const FULL = new Manifests(readManifests(MANIFESTS));
const withFull = { more: (h: Host): void => wireAccess(h, FULL, []) };
const rulesOf = (x: MailTest, id: string): string[] => x.action(id).decision.rules.map((r) => r.ruleId);

test('mail.trash: with full access it goes unasked where the service keeps the id, and Undo is there', async (t) => {
  const x = await mailStart(t, withFull);
  const id = await x.link('google', sam);
  await allow(x, 'google', id);
  turnOn(x, [], FULL.current().manifest);
  const m = x.box(sam).put();
  const w = await x.atWork();
  assert.equal(factsOf(await x.tool(w, 'trash', { ref: refOf(id, m) }))['trashed'], true);
  await w.end();
  assert.deepEqual([m.folder, asked(x), notices(x, MAIL_TRASHED).length], ['bin', 0, 1]);
});

test('imap.trash: full access does not cover it, for nobody knows before the move whether Undo will find the mail', async (t) => {
  const { x, imap, box } = await cloud(t, withFull);
  turnOn(x, [], FULL.current().manifest);
  const [first, m] = ['Lunch', 'Dinner'].map((subject) => box.put({ subject, at: x.clock.now() }));
  assert.ok(first !== undefined && m !== undefined);
  const actionOf = (c: Called): string =>
    String(x.read((r) => r.prepare('SELECT id FROM actions WHERE step_id = ?').get([c.stepId]))?.['id']);
  // The run has read what a stranger wrote.
  const w = await x.atWork();
  const refs: JsonObject[] = [];
  for (const subject of ['Lunch', 'Dinner'])
    refs.push(mailsOf(await x.tool(w, 'search', { query: { subject } }))[0]?.['ref'] as JsonObject);
  assert.equal((await x.tool(w, 'trash', { ref: refs[0] ?? {} })).wait?.needs, 'approval');
  await w.end();
  assert.deepEqual([first.folder, imap.writes()], ['inbox', []]);

  // And one that has read nothing asks for this reason alone.
  const other = await x.atWork({ thread: x.thread() });
  const c = await x.tool(other, 'trash', { ref: refs[1] ?? {} });
  assert.equal(c.wait?.needs, 'approval');
  assert.deepEqual(rulesOf(x, actionOf(c)), ['full_access.asks.not_kept']);
  assert.deepEqual([m.folder, imap.writes()], ['inbox', []]);

  // After their yes the server moves it and does not say where: no notice promises an Undo, and the owner hears of it.
  imap.tellsPlace = false;
  x.decide(actionOf(c), 'once');
  await x.goOn(other, c, 'decision').catch((e: unknown) => {
    assert.ok(e instanceof LeaseLost, String(e));
  });
  assert.equal(m.folder, 'bin');
  assert.equal(x.action(actionOf(c)).state, 'unconfirmed');
  assert.deepEqual([notices(x, MAIL_TRASHED), notices(x, 'outcome_unknown').length], [[], 1]);
});

test('imap.trash: a bot that runs everything asks before each move, and no word given before answers it', async (t) => {
  const { x, imap, box, id } = await cloud(t);
  const all = ['Lunch', 'Dinner'].map((subject) => box.put({ subject, at: x.clock.now() }));
  const looks = await x.atWork();
  const refs: JsonObject[] = [];
  for (const subject of ['Lunch', 'Dinner'])
    refs.push(mailsOf(await x.tool(looks, 'search', { query: { subject } }))[0]?.['ref'] as JsonObject);
  await looks.end();
  const actionOf = (c: Called): string =>
    String(x.read((r) => r.prepare('SELECT id FROM actions WHERE step_id = ?').get([c.stepId]))?.['id']);
  x.grant({ tool: 'mail', operation: 'trash', subject: { kind: 'account', account: id }, scope: 'standing' });

  // The owner is there and has begun it, full access is off, and nothing from outside was read.
  for (const [i, m] of all.entries()) {
    const w = await x.atWork({ thread: x.thread(), mode: 'run_everything' });
    const c = await x.tool(w, 'trash', { ref: refs[i] ?? {} });
    assert.equal(c.wait?.needs, 'approval', m.subject);
    assert.deepEqual(rulesOf(x, actionOf(c)), ['full_access.asks.not_kept']);
    assert.deepEqual(x.card(actionOf(c)).body.choices, ['once', 'never', 'deny']);
    const moves = imap.writes().filter((said) => said.startsWith('UID MOVE'));
    assert.deepEqual([m.folder, moves.length], ['inbox', i]);
    x.decide(actionOf(c), 'once');
    assert.equal(factsOf(await x.goOn(w, c, 'decision'))['trashed'], true);
    await w.end();
    assert.equal(m.folder, 'bin');
  }
  assert.equal(asked(x), 2, 'one yes is for one mail');
});

test('imap.trash: an order of the owner in the chat does not take the place of the card', async (t) => {
  LOCK.open = true;
  t.after(() => (LOCK.open = false));
  // Whatever is asked, the owner has ordered it.
  const { x, imap, box } = await cloud(t, {
    readOwner: (q) =>
      Promise.resolve({
        ...{ message: q.said.at(-1)?.id ?? '', receivers: [] },
        ...(q.place === undefined ? {} : { places: [q.place.name] }),
      }),
  });
  const actionOf = (c: Called): string =>
    String(x.read((r) => r.prepare('SELECT id FROM actions WHERE step_id = ?').get([c.stepId]))?.['id']);
  for (const [subject, mode] of [
    ['Lunch', 'ask'],
    ['Dinner', 'run_everything'],
  ] as const) {
    const m = box.put({ subject, at: x.clock.now() });
    const looks = await x.atWork();
    const ref = mailsOf(await x.tool(looks, 'search', { query: { subject } }))[0]?.['ref'] as JsonObject;
    await looks.end();
    const moves = imap.writes().length;
    const w = await x.atWork({ thread: x.thread(), words: 'Throw these away', proof: OPEN, mode });
    const c = await x.tool(w, 'trash', { ref });
    assert.equal(c.wait?.needs, 'approval', `${mode}: ${textOf(c)}`);
    assert.deepEqual(rulesOf(x, actionOf(c)), ['full_access.asks.not_kept'], mode);
    assert.deepEqual([m.folder, imap.writes().length], ['inbox', moves], mode);
    x.decide(actionOf(c), 'once');
    assert.equal(factsOf(await x.goOn(w, c, 'decision'))['trashed'], true, mode);
    await w.end();
    assert.equal(m.folder, 'bin', mode);
  }
  assert.equal(asked(x), 2);
});

test('mail.trash: a bot that runs everything asks nothing where Undo is sure to find the mail', async (t) => {
  const x = await mailStart(t);
  const id = await x.link('google', sam);
  await allow(x, 'google', id);
  const m = x.box(sam).put();
  const w = await x.atWork({ thread: x.thread(), mode: 'run_everything' });
  assert.equal(factsOf(await x.tool(w, 'trash', { ref: refOf(id, m) }))['trashed'], true);
  await w.end();
  assert.deepEqual([m.folder, asked(x), notices(x, MAIL_TRASHED).length], ['bin', 0, 1]);
});

test('imap.archive: a server that cannot move, or does not say where the mail is', async (t) => {
  const c = await cloud(t);
  const { x, imap, box } = c;
  const m = box.put({ subject: 'Lunch', at: x.clock.now() });
  imap.moves = false;
  assert.equal((await archives(c, 'Lunch')).isError, true);
  assert.deepEqual([m.folder, states(x), notices(x, MAIL_ARCHIVED)], ['inbox', ['archive failed'], []]);
  // Nothing was moved, and it says OK all the same.
  imap.moves = true;
  imap.instead.push({ when: /^UID MOVE/, say: '{tag} OK done\r\n' });
  assert.equal((await archives(c, 'Lunch')).isError, true);
  assert.equal(states(x).at(-1), 'archive failed');
});

for (const response of ['EXPUNGE', 'VANISHED', 'unrelated COPYUID'])
  test(`imap.archive: ${response} alone cannot prove the destination`, async (t) => {
    const c = await cloud(t);
    const { x, imap, box } = c;
    const m = box.put({ subject: 'Lunch', at: x.clock.now() });
    if (response === 'EXPUNGE') imap.tellsPlace = false;
    else {
      const extra = response === 'VANISHED' ? '' : '* OK [COPYUID 100 99999 8] moved\r\n';
      imap.instead.push({ when: /^UID MOVE/, say: `${extra}* VANISHED 2\r\n{tag} OK done\r\n` });
    }
    const call = await archives(c, 'Lunch');
    assert.equal(m.folder, response === 'EXPUNGE' ? 'archive' : 'inbox');
    assert.deepEqual(
      [call.isError, states(x), notices(x, MAIL_ARCHIVED)],
      [true, ['archive unconfirmed'], []],
    );
    assert.equal(imap.writes().filter((v) => v.startsWith('UID MOVE')).length, 1);
  });

test('mail.archive_undo: after a lost Graph reply a restart only looks for the inbox', async (t) => {
  const x = await mailStart(t);
  const id = await x.link('microsoft', sam);
  await allow(x, 'microsoft', id);
  const m = x.box(sam).put();
  await putsAway(x, id, [m]);
  x.mails.refuse({ status: 503, body: '' }, { when: /\/move$/ });
  undo(x);
  await until('the owner hears about the uncertain move', () => x.cards('notice').length > 1);
  assert.equal(notices(x, 'outcome_unknown').length, 1);
  const reads = x.mails.asked.length;
  await x.restart();
  await until(
    'the archive was checked and another look is due',
    () =>
      x.mails.asked.slice(reads).some((a) => a.path === `/messages/${m.id}`) && x.clock.due.includes(60_000),
  );
  assert.deepEqual([m.folder, x.mails.writes().length], ['archive', 2]);
  m.folder = 'inbox';
  await x.clock.advance(61_000);
  await undone(x);
  assert.equal(x.mails.writes().length, 2);
});
