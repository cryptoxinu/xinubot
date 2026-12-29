import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Before,
  NEAR_MS,
  PRECISION_MS,
  SLACK_MS,
  judged,
  listedFrom,
  namesOf,
  short,
} from '../../src/connectors/mail/news.ts';
import { refused } from '../support/connections-start.ts';
import type { Mail } from '../support/fake-mail/box.ts';
import { type Cloud, cloudTest } from '../support/mail-cloud.ts';
import { MailWatch, toldOf } from '../support/mail-watch.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** From when on a mail is news. No clock of a service stands at a whole second then. */
const BEGAN = 1_800_000_000_400;

cloudTest(
  'mail.watch: a filter sees the words around a hidden code in the subject and body',
  async ({ x, box }, id) => {
    const watch = (field: string, value: string) => new MailWatch(x, id, [{ field, op: 'contains', value }]);
    const watches = [
      watch('subject', '482913'),
      watch('subject', 'The parcel'),
      watch('text', '551204'),
      watch('text', 'Bring the key'),
    ];
    for (const w of watches) await w.look();
    box.put({
      at: x.clock.now(),
      subject: 'The parcel. Your login code is 482913.',
      text: 'Your login code is 551204. Bring the key.',
    });
    for (const w of watches) await w.look();
    assert.deepEqual(
      watches.map((w) => w.got.length),
      [0, 1, 0, 1],
    );
  },
);

type Given = Parameters<typeof judged>[0][number];
const mail = (more: Partial<Given> = {}): Given => ({
  ...{ date: BEGAN + MINUTE, sent: false, draft: false, away: false, ...more },
});
const before = (more: Partial<Before> = {}): Before => ({
  ...{ began: BEGAN, from: 0, now: BEGAN + 2 * MINUTE, isListed: false, seen: new Set<string>(), ...more },
});
/** What each of them is, in one word or two. */
const says = (mails: Given[], more: Partial<Before> = {}): string[] =>
  judged(mails, before(more)).map(({ verdict: v }) => (v.is === 'in_doubt' ? `${v.is}: ${v.why}` : v.is));

test('news.time: on which side of the moment from which mail counts', () => {
  const list = { isListed: true };
  const cases: [what: string, date: number, before: Partial<Before>, says: string][] = [
    ['well after it', BEGAN + MINUTE, {}, 'news'],
    ['well after it, in a list', BEGAN + MINUTE, list, 'news'],
    ['as near as two clocks can be apart', BEGAN + NEAR_MS, {}, 'news'],
    ['a little nearer', BEGAN + NEAR_MS - 1, {}, 'in_doubt: time'],
    ['a little nearer, in a list', BEGAN + NEAR_MS - 1, list, 'in_doubt: time'],
    ['the very moment', BEGAN, {}, 'in_doubt: time'],
    // 4.6 s behind, and the rest of the second is cut off.
    ['a clock that is behind and writes seconds', BEGAN - 5400, list, 'in_doubt: time'],
    ['before it by every clock', BEGAN - NEAR_MS - PRECISION_MS, list, 'old'],
    ['one that came late with an earlier time', BEGAN - 3 * MINUTE, {}, 'in_doubt: time'],
    ['the same in a list, where only its time speaks', BEGAN - 3 * MINUTE, list, 'old'],
    ['too old to have come late', BEGAN - SLACK_MS - PRECISION_MS, {}, 'old'],
    ['its clock is a little ahead', BEGAN + 2 * MINUTE + NEAR_MS, {}, 'news'],
    ['its clock is ahead, and nobody knows how far', BEGAN + 2 * MINUTE + NEAR_MS + 1, {}, 'in_doubt: time'],
    ['the same in a list', BEGAN + 2 * MINUTE + NEAR_MS + 1, list, 'in_doubt: time'],
    ['ahead, a day after it began', BEGAN + DAY + MINUTE, { now: BEGAN + DAY }, 'news'],
    ['one that nobody waited for any more', BEGAN + MINUTE, { from: BEGAN + 2 * MINUTE }, 'old'],
  ];
  for (const [what, date, more, wanted] of cases)
    assert.deepEqual(says([mail({ date })], more), [wanted], what);
});

test('news.time: whatever two clocks and a cut-off second do, nothing old is news and nothing new is old', () => {
  for (const isListed of [true, false])
    for (const precision of [1, PRECISION_MS])
      for (let off = -NEAR_MS; off <= NEAR_MS; off += 500)
        for (let after = -20_000; after <= 20_000; after += 100) {
          const date = Math.floor((BEGAN + after + off) / precision) * precision;
          const [said = ''] = says([mail({ date })], { isListed });
          const what = `came ${after} ms after, by a clock that is off by ${off}: ${date - BEGAN}`;
          assert.ok(said !== 'news' || after >= 0, `${what} is old`);
          assert.ok(said !== 'old' || after < 0, `${what} is new`);
          // Whatever is more than old is asked for as well.
          const since = listedFrom({ began: BEGAN, at: BEGAN, isFirst: true });
          assert.ok(said === 'old' || !isListed || date >= since, `${what} is not in the list`);
        }
});

test('news.identity: which mail it is', () => {
  const [one, same] = [{ sameAs: '<a> 1 500' }, { alike: 'abc 1 500' }];
  const seen = (...ids: string[]): Partial<Before> => ({ seen: new Set(ids.map(short)) });
  const cases: [what: string, mails: Partial<Given>[], before: Partial<Before>, says: string[]][] = [
    ['one that was looked at', [one], seen(one.sameAs), ['known']],
    ['twice in one look', [one, one], {}, ['news', 'known']],
    ['another one of the same sender', [one, { sameAs: '<b> 1 500' }], {}, ['news', 'news']],
    ['without a name of its own, seen before', [same], seen(same.alike), ['in_doubt: alike']],
    ['without a name of its own, twice in one look', [same, same], {}, ['news', 'in_doubt: alike']],
    ['a service whose ids last', [{}, {}], {}, ['news', 'news']],
    // An old one is no riddle, however often it is moved.
    ['old and seen', [{ ...same, date: BEGAN - DAY }], seen(same.alike), ['old']],
    ['in the bin first, and then the copy', [{ ...one, away: true }, one], {}, ['none', 'news']],
    ['what the owner sent or has begun', [{ sent: true }, { draft: true }], {}, ['none', 'none']],
  ];
  for (const [what, mails, more, wanted] of cases)
    assert.deepEqual(says(mails.map(mail), more), wanted, what);
  // What is kept of a look: every id, and no mark of one that lay in the bin.
  const read = [
    { ...mail({ ...one, away: true }), id: 'i-1' },
    { ...mail({ ...same, date: BEGAN + DAY }), id: 'i-2' },
  ];
  assert.deepEqual(namesOf(['i-1', 'i-2', 'gone'], judged(read, before()), BEGAN + 2 * MINUTE), [
    [short('i-1'), BEGAN + 2 * MINUTE],
    // Later than now, as it can come again as long as its time is not over.
    [short('i-2'), BEGAN + DAY],
    [short('gone'), BEGAN + 2 * MINUTE],
    [short(same.alike), BEGAN + DAY],
  ]);
});

/** What a mail of a program can lack. */
const NO_ID: [string, string][] = [['Message-ID', '']];
interface Case {
  what: string;
  /** What happens at the mailbox. Each `look` is one of the automation. */
  steps(c: Cloud, look: () => Promise<void>, w: MailWatch): Promise<void>;
  starts: number;
  told?: RegExp[];
}
const away = async (c: Cloud, m: Mail, look: () => Promise<void>): Promise<void> => {
  c.box.move(m, 'archive');
  await look();
  c.box.move(m, 'inbox');
  await look();
  await look();
};
const ALIKE =
  /^“The on-mail” started nothing for a mail that came into .*looks the same as one that came before/;
const TIME =
  /^“The on-mail” started nothing for a mail that came into .*about the time from which new mail counts/;
const CASES: Case[] = [
  {
    what: 'moved away and back',
    async steps(c, look) {
      await look();
      const m = c.box.put({ at: c.x.clock.now() });
      await look();
      await away(c, m, look);
    },
    starts: 1,
  },
  {
    what: 'copied to the archive, marked as deleted in the inbox, and the copy put back',
    async steps(c, look) {
      await look();
      const m = c.box.put({ at: c.x.clock.now() });
      await look();
      const copy = c.box.copy(m, 'archive');
      await look();
      c.box.move(copy, 'inbox');
      await look();
      await look();
    },
    starts: 1,
  },
  {
    what: 'the same before anybody has looked',
    async steps(c, look) {
      await look();
      const m = c.box.put({ at: c.x.clock.now() });
      const copy = c.box.copy(m, 'archive');
      await look();
      c.box.move(copy, 'inbox');
      await look();
      await look();
    },
    starts: 1,
  },
  {
    what: 'without a Message-ID, moved away and back',
    async steps(c, look) {
      await look();
      const m = c.box.put({ at: c.x.clock.now(), headers: NO_ID });
      await look();
      await away(c, m, look);
      await away(c, m, look);
    },
    starts: 1,
    told: [ALIKE],
  },
  {
    what: 'all of them have new numbers, one without a Message-ID',
    async steps(c, look) {
      await look();
      c.box.put({ at: c.x.clock.now() });
      c.box.put({ at: c.x.clock.now(), headers: NO_ID });
      await look();
      c.imap.validity += 1;
      await look();
      await look();
    },
    starts: 2,
    told: [ALIKE],
  },
  {
    what: 'two without a Message-ID that differ in a word',
    async steps(c, look) {
      await look();
      for (const subject of ['Backup 1 done', 'Backup 2 done'])
        c.box.put({ at: c.x.clock.now(), subject, headers: NO_ID });
      await look();
      await look();
    },
    starts: 2,
  },
  {
    // The clock of the service is two seconds ahead: by ours it came a second before the owner has switched it on.
    what: 'put away before the first look, by a clock that is ahead, and put back',
    async steps(c, look) {
      const m = c.box.put({ at: c.x.clock.now() + 1000, folder: 'archive' });
      await look();
      c.box.move(m, 'inbox');
      await look();
      await look();
    },
    starts: 0,
    told: [TIME],
  },
  {
    what: 'from long before, moved here',
    async steps(c, look) {
      const m = c.box.put({ at: c.x.clock.now() - DAY, folder: 'archive', headers: NO_ID });
      await look();
      await away(c, m, look);
    },
    starts: 0,
  },
];
for (const one of CASES)
  cloudTest(`news.server: ${one.what}`, async (c, id) => {
    c.x.thread();
    const w = new MailWatch(c.x, id);
    await one.steps(c, () => w.look(), w);
    assert.equal(w.got.length, one.starts, 'so often it starts the work');
    const told = toldOf(c.x);
    const { told: wanted = [] } = one;
    assert.equal(told.length, wanted.length, told.join('\n'));
    for (const [n, words] of wanted.entries()) assert.match(told[n] ?? '', words);
  });

const HOLDS: { what: string; at: (c: Cloud, m: Mail) => void; stays: boolean; told: number }[] = [
  { what: 'it lies where it was', at: () => undefined, stays: true, told: 0 },
  {
    what: 'a copy lies in the archive, and the first one is marked as deleted',
    at: (c, m) => void c.box.copy(m, 'archive'),
    ...{ stays: true, told: 0 },
  },
  {
    what: 'it lies in the last of forty folders',
    at: (c, m) => c.box.move(m, 'archive', 'Folder 40'),
    ...{ stays: true, told: 0 },
  },
  { what: 'it lies in the bin', at: (c, m) => c.box.move(m, 'bin'), stays: false, told: 0 },
  {
    what: 'it is marked as deleted, and its copy lies in the bin',
    at: (c, m) => void c.box.copy(m, 'bin'),
    ...{ stays: false, told: 0 },
  },
  { what: 'it is gone', at: (c, m) => c.box.remove(m.id), stays: false, told: 0 },
  {
    what: 'it is gone, or lies in a folder that the server does not show',
    at(c, m) {
      c.imap.shut.add('Folder 7');
      c.box.move(m, 'archive', 'Folder 7');
    },
    ...{ stays: false, told: 1 },
  },
  {
    what: 'it lies in the bin, and one folder is not shown',
    at(c, m) {
      c.imap.shut.add('Folder 7');
      c.box.move(m, 'bin');
    },
    ...{ stays: false, told: 1 },
  },
  {
    what: 'the bin is visible but the live copy is in a closed folder',
    at(c, m) {
      c.imap.shut.add('Folder 7');
      c.box.copy(m, 'archive', 'Folder 7');
      c.box.move(m, 'bin');
    },
    ...{ stays: false, told: 1 },
  },
];
for (const { what, at, stays, told } of HOLDS)
  for (const headers of [[], NO_ID])
    cloudTest(`news.waiting: ${what}${headers.length > 0 ? ', without a Message-ID' : ''}`, async (c, id) => {
      const { x, box, imap } = c;
      x.thread();
      imap.made.push(...Array.from({ length: 40 }, (_, n) => `Folder ${n + 1}`));
      const w = new MailWatch(x, id);
      await w.look();
      const m = box.put({ at: x.clock.now(), headers });
      await w.look();
      assert.equal(w.got.length, 1);
      at(c, m);
      const { keys } = await w.confirm();
      assert.equal(keys.length, stays ? 1 : 0);
      const said = toldOf(x);
      assert.equal(said.length, told, said.join('\n'));
      for (const text of said)
        assert.match(text, /not where it was, and not every folder could be looked through/);
    });

cloudTest('news.search: the folders are gone through once, however many mails are missing', async (c, id) => {
  const { x, box, imap } = c;
  const w = new MailWatch(x, id);
  await w.look();
  const [one, two, three, four] = [0, 1, 2, 3].map((n) => box.put({ at: x.clock.now() + n * 1000 }));
  assert.ok(one !== undefined && two !== undefined && three !== undefined && four !== undefined);
  await w.look();
  box.move(one, 'archive');
  box.move(three, 'archive');
  box.remove(four.id);
  const before = imap.said.length;
  const { keys } = await w.confirm();
  const all = w.got.map((f) => f.key);
  assert.deepEqual(keys, all.slice(0, 3), 'in the order in which they came');
  const opened = imap.said.slice(before).filter((s) => s === 'EXAMINE Junk');
  assert.equal(opened.length, 1);
});

cloudTest('news.search: one that does not end keeps no other mail waiting, and is told of', async (c, id) => {
  const { x, box, imap } = c;
  x.thread();
  const w = new MailWatch(x, id);
  await w.look();
  const [gone, stays] = [0, 1].map(() => box.put({ at: x.clock.now() }));
  assert.ok(gone !== undefined && stays !== undefined);
  await w.look();
  box.remove(gone.id);
  // The server says nothing more once it is asked for the bin.
  const hangs = (): void => void imap.instead.push({ when: /^EXAMINE Deleted/, say: '' });
  hangs();
  const start = x.clock.now();
  const [, key = ''] = w.got.map((f) => f.key);
  assert.deepEqual((await w.confirm()).keys, [key]);
  assert.ok(x.clock.now() - start < 30_000, 'so long the scheduler waits');
  assert.equal(toldOf(x).length, 1);

  // Who has asked wants to know nothing more: the search ends with them, and says nothing.
  hangs();
  const over = new AbortController();
  const asked = w.confirm([w.got[0]?.key ?? ''], over.signal);
  x.clock.setTimer(3000, () => over.abort());
  await assert.rejects(asked);
  for (let n = 0; n < 100 && imap.open > 0; n += 1) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([imap.open, toldOf(x).length], [0, 1]);
});

cloudTest('news.confirm: an initial outage leaves the firing for retry', async ({ x, box, imap }, id) => {
  x.thread();
  const w = new MailWatch(x, id);
  await w.look();
  box.put({ at: x.clock.now() });
  await w.look();
  const key = w.got[0]?.key ?? assert.fail('no firing');
  imap.instead.push({ when: /^UID FETCH/, say: '* BYE unavailable\r\n' });
  await assert.rejects(w.confirm(), refused('server_unreachable'));
  assert.deepEqual(toldOf(x), []);
  assert.deepEqual((await w.confirm()).keys, [key]);
});

cloudTest('news.confirm: a slow original leaves completed answers in order', async ({ x, box, imap }, id) => {
  x.thread();
  const w = new MailWatch(x, id);
  await w.look();
  box.put({ at: x.clock.now() });
  const slow = box.put({ at: x.clock.now() });
  await w.look();
  assert.equal(w.got.length, 2);
  const before = imap.said.length;
  const start = x.clock.now();
  imap.instead.push({ when: new RegExp(`^UID FETCH ${imap.uidOf(box, slow)} `), say: '' });
  assert.deepEqual(
    (await w.confirm()).keys,
    w.got.slice(0, 1).map((f) => f.key),
  );
  assert.ok(x.clock.now() - start < 30_000);
  assert.equal(toldOf(x).length, 1);
  assert.equal(imap.said.slice(before).filter((s) => s === 'LOGIN').length, 1);
});

for (const bodies of [['FAIL'], ['PASS', 'PASS'], ['FAIL', 'PASS']])
  cloudTest(
    `news.confirm: without an id, copies say ${bodies.join(' and ')}`,
    async ({ x, box, imap }, id) => {
      x.thread();
      const w = new MailWatch(x, id);
      await w.look();
      const at = x.clock.now();
      const original = box.put({ at, headers: NO_ID, text: 'PASS' });
      await w.look();
      assert.equal(w.got.length, 1);
      box.remove(original.id);
      const copies = bodies.map((text) => box.put({ at, headers: NO_ID, text, folder: 'archive' }));
      const answer = await w.confirm();
      const [key = ''] = w.got.map((f) => f.key);
      if (bodies.filter((b) => b === 'PASS').length === 1) {
        assert.deepEqual(answer.keys, [key]);
        const chosen = copies.find((m) => m.text === 'PASS');
        const uid = imap.uidOf(box, chosen);
        assert.ok(imap.said.some((s) => s.startsWith(`UID FETCH ${uid} `) && s.includes('BODY.PEEK[1]')));
        assert.equal(
          answer.as?.[key]?.['itemId'],
          `${Buffer.from('Archive').toString('base64url')}.${imap.validity}.${uid}`,
        );
        assert.equal(toldOf(x).length, 0);
      } else {
        assert.deepEqual(answer.keys, []);
        assert.equal(toldOf(x).length, 1);
      }
    },
  );

cloudTest(
  'news.confirm: a legacy key without a body cannot identify a moved report',
  async ({ x, box }, id) => {
    x.thread();
    const w = new MailWatch(x, id);
    await w.look();
    const original = box.put({ at: x.clock.now(), headers: NO_ID });
    await w.look();
    box.move(original, 'archive');
    const key = w.got[0]?.key ?? assert.fail('no firing');
    const legacy = key.replace(/\.[\w-]{16}:/, ':');
    assert.deepEqual((await w.confirm([legacy])).keys, []);
    assert.equal(toldOf(x).length, 1);
  },
);

cloudTest('news.confirm: matching text cannot identify a moved attachment', async ({ x, box }, id) => {
  x.thread();
  const w = new MailWatch(x, id);
  await w.look();
  const report = { at: x.clock.now(), headers: NO_ID, text: 'See attached.' };
  const files = (data: string) => [{ name: 'report.txt', type: 'text/plain', data: Buffer.from(data) }];
  const original = box.put({ ...report, files: files('PASS') });
  await w.look();
  const key = w.got[0]?.key ?? assert.fail('no firing');
  assert.deepEqual((await w.confirm()).keys, [key]);
  box.remove(original.id);
  box.put({ ...report, files: files('FAIL'), folder: 'archive' });
  const answer = await w.confirm();
  assert.deepEqual(answer.keys, []);
  assert.equal(answer.as?.[key], undefined);
  assert.match(toldOf(x)[0] ?? '', /could not be confirmed as the same mail/);
});
