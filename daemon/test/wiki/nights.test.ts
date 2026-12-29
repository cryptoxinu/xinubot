import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WikiAnswer, WikiSourceView } from '@xinu/proto';
import type { AttemptGate, Bill } from '../../src/models/types.ts';
import { giveBack } from '../../src/wiki/night.ts';
import { NightGate, nightOf } from '../../src/wiki/night-gate.ts';
import { publish } from '../../src/wiki/publish.ts';
import { link, linesOf, putSource, readPage } from '../../src/wiki/rows.ts';
import { insertPage } from '../../src/wiki/start.ts';
import { MOST_LINES, NIGHT_CALLS, NIGHT_MICRO } from '../../src/wiki/types.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { memoryStart } from '../support/memory-start.ts';
import { putFact } from '../support/put-bot.ts';
import { NO_LABELS, tempStore } from '../support/temp-store.ts';
import { signWiki, wikiDesk, wikiLab } from '../support/wiki-desk.ts';

const DAY = 24 * 60 * 60_000;
const bill = (costMicro: number): Bill => ({ costMicro }) as Bill;
/** What a request can cost at most. */
const worst = (micro: number): Parameters<AttemptGate['before']>[0] => ({
  ...{ ref: { provider: 'fake', model: 'main' }, attempt: 1, requestBytes: 1 },
  ...{ worstCaseMicro: micro, priceVersion: 1 },
});

test('night.ceiling: one date has one share of calls and cost, a retry counts, and a stop leaves the most it can have cost', async (t) => {
  const x = tempStore(t);
  let n = 0;
  const settled: string[] = [];
  const behind: AttemptGate = {
    ratio: () => 1,
    before: () => Promise.resolve(`t${++n}`),
    after: (ticket) => Promise.resolve(void settled.push(ticket)),
  };
  let now = Date.parse('2027-01-15T02:30:00Z');
  const gate = () => new NightGate({ store: () => x.store, now: () => now, zone: () => 'UTC', behind });
  const night = () => x.store.readTx((r) => nightOf(r, new Date(now).toISOString().slice(0, 10)));

  const first = gate();
  for (let i = 0; i < NIGHT_CALLS - 1; i += 1)
    await first.after(await first.before(worst(1000)), i === 0 ? null : bill(200));
  // One that never went out counts for nothing, so there is room for two more.
  assert.deepEqual(night(), { calls: NIGHT_CALLS - 2, micro: (NIGHT_CALLS - 2) * 200 });

  // The daemon stopped between the two halves: another object knows it by what stands in the store.
  await first.before(worst(1000));
  const second = gate();
  const before = night();
  await assert.rejects(second.before(worst(NIGHT_MICRO - before.micro + 1)), { code: 'out_of_budget' });
  assert.deepEqual([night(), second.why], [before, { is: 'dear' }]);
  const third = gate();
  await third.before(worst(1000));
  await assert.rejects(third.before(worst(1)), { code: 'out_of_budget' });
  assert.deepEqual(third.why, { is: 'spent' });
  assert.equal(night().calls, NIGHT_CALLS);
  assert.equal(n, NIGHT_CALLS + 1, 'a request went out that the night had no share for');

  now += DAY;
  await gate().before(worst(1000));
  assert.equal(night().calls, 1);

  // What the budget behind it refuses was no call.
  const shut = new NightGate({
    ...{ store: () => x.store, now: () => now, zone: () => 'UTC' },
    behind: { ...behind, before: () => Promise.reject(new Error('the month is spent')) },
  });
  await assert.rejects(shut.before(worst(1000)), /the month is spent/);
  assert.equal(night().calls, 1);
  assert.deepEqual(shut.why, { is: 'budget', limit: null });
});

test('publish.once: of two writers of one page one writes, and what a stop held waits again', async (t) => {
  const x = await memoryStart(t);
  const now = x.clock.now();
  const newId = (k: 'wkp' | 'wks' | 'wkl'): string => x.e.newId(k);
  const page = x.tx((tx) =>
    insertPage({ newId, now: () => now }, tx, 'work', {
      ...{ kind: 'project', title: 'Harbour', aliases: [], state: 'live' },
    }),
  );
  const source = x.tx((tx) => {
    const id = putSource(
      tx,
      'work',
      {
        ...{ kind: 'mail' as const, account: null, item: 'mail:one', ref: { item: 'one' }, at: now },
        ...{ byOwner: false, labels: { ...NO_LABELS, spaces: ['work'], private: true } },
      },
      { newId, now },
    );
    link(tx, page, id ?? assert.fail(), now);
    return id ?? '';
  });
  const state = () =>
    x.store.readTx((r) => String(r.prepare('SELECT state FROM wiki_links').get([])?.['state']));
  const baseRev = x.store.readTx((r) => readPage(r, 'work', page)?.rev ?? 0);
  const write = (text: string) =>
    x.tx((tx) =>
      publish(
        tx,
        {
          ...{ space: 'work', pageId: page, baseRev, read: [{ source }] },
          add: [{ section: 'history', text, sources: [source], drops: [] }],
        },
        { newId, now },
      ),
    );

  x.tx((tx) => void tx.prepare("UPDATE wiki_links SET state = 'claimed'").run());
  x.tx(giveBack);
  assert.equal(state(), 'waiting');
  assert.equal(write('The first one.'), 'published');
  assert.equal(write('The second one.'), 'stale');
  assert.equal(x.count('SELECT count(*) FROM wiki_lines'), 1);
  // It is worked in, and no start brings it back.
  x.tx(giveBack);
  assert.equal(state(), 'done');
});

test('publish.history: a line that another one replaces stands in the history, and so does one for which there is no room', async (t) => {
  const x = await memoryStart(t);
  const now = x.clock.now();
  const newId = (k: 'wkp' | 'wks' | 'wkl'): string => x.e.newId(k);
  const { page, source } = x.tx((tx) => {
    const made = insertPage({ newId, now: () => now }, tx, 'work', {
      ...{ kind: 'project', title: 'Harbour', aliases: [], state: 'live' },
    });
    const id =
      putSource(
        tx,
        'work',
        {
          ...{ kind: 'mail' as const, account: null, item: 'mail:one', ref: { item: 'one' }, at: now },
          ...{ byOwner: false, labels: { ...NO_LABELS, spaces: ['work'], private: true } },
        },
        { newId, now },
      ) ?? assert.fail('the source is not new');
    link(tx, made, id, now);
    return { page: made, source: id };
  });
  const write = (texts: string[], drops: string[] = []) =>
    x.tx((tx) =>
      publish(
        tx,
        {
          ...{
            space: 'work',
            pageId: page,
            baseRev: readPage(tx, 'work', page)?.rev ?? 0,
            read: [{ source }],
          },
          add: texts.map((text, i) => ({
            ...{ section: 'status', text, sources: [source], drops: i === 0 ? drops : [] },
          })),
        },
        { newId, now },
      ),
    );
  const lines = () => x.store.readTx((r) => linesOf(r, page));
  const section = (text: string) => lines().find((l) => l.text === text)?.section;
  write(['The crane is green.']);
  write(['The crane is red.'], [lines()[0]?.id ?? '']);
  assert.deepEqual([section('The crane is red.'), section('The crane is green.')], ['status', 'history']);
  // It fills up, and nothing is lost for want of room.
  write(Array.from({ length: MOST_LINES }, (_, i) => `Fact ${String(i)}.`));
  assert.equal(lines().filter((l) => l.section === 'status').length, MOST_LINES);
  assert.equal(section(`Fact ${String(MOST_LINES - 1)}.`), 'history');
  assert.equal(lines().length, MOST_LINES + 2);
});

test('known.first, account.moved: the owner’s facts stand apart from what a mail says, and a moved mailbox brings nothing along', async (t) => {
  const x = await wikiLab(t, { spaces: ['personal', 'work'] });
  const { d, mails } = x;
  const { account } = await wikiDesk(x);
  const since = d.host.clock.now() - DAY;
  const fact = { scope: 'space:personal', space: 'personal', subject: 'Dana Reed', since };
  d.store.tx((tx) => {
    putFact(tx, { ...fact, id: `fct_${'0'.repeat(25)}1`, predicate: 'trade', value: 'a sailmaker' });
    putFact(tx, { ...fact, id: `fct_${'0'.repeat(25)}2`, value: 'has been ill', told: ['primary'] });
  });
  await signWiki(d, ['mail', 'added', 'said', 'found']);
  await x.night();
  const page = await x.page('Dana Reed');
  assert.deepEqual(page.known, ['trade: a sailmaker']);
  assert.ok(page.lines.length > 0 && !JSON.stringify(page).includes('been ill'));
  assert.ok(!JSON.stringify(x.asks).includes('been ill'));

  // The same mailbox belongs to the other space from now on.
  d.store.tx((tx) => void tx.prepare("UPDATE accounts SET space = 'work' WHERE id = ?").run([account]));
  await signWiki(d, ['mail', 'added', 'said', 'found'], 'work');
  const asked = x.asks.length;
  mails.box(sam).sent({
    ...{ id: 'w-1', thread: 'w', at: d.host.clock.now(), to: ['Kim Ash <kim@yard.example>'] },
    ...{ subject: 'Sails', text: 'Do you make sails?' },
  });
  await x.night();
  assert.equal(x.asks.length, asked, 'a page was written from mail of the other space');
  assert.deepEqual((await x.get<WikiAnswer>('/wiki/work')).pages, []);
  assert.equal(d.rows("SELECT id FROM wiki_sources WHERE space = 'work'").length, 0);
  const old = page.sources[0]?.id ?? assert.fail('the page has no source');
  assert.equal((await x.get<WikiSourceView>(`/wiki/personal/sources/${old}`)).state, 'gone');
});
