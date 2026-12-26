import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import { automationText } from '../../src/scheduler/automation.ts';
import { sourceOf } from '../../src/scheduler/triggers/port.ts';
import type { News } from '../../src/sheet-links/follow.ts';
import { type Link, putLink } from '../../src/sheet-links/link.ts';
import { SheetSource } from '../../src/sheet-links/source.ts';
import { SOURCE, automationOf } from '../../src/sheet-links/starts.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { codeIs } from '../support/temp-store.ts';
import { type Cell, HEAD, PLACE, type SheetLab, sheetLab } from './support.ts';

const FIRMS = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir'];
const list = (stage: string, firms = FIRMS): Cell[][] => [
  HEAD,
  ...firms.map((f) => [f, `Someone at ${f}`, stage, 'Call']),
];
const OWN = automationOf({ space: 'work', collection: 'pipeline' });
/** Something has changed in the automations, as the scheduler tells it. */
async function told(x: SheetLab): Promise<void> {
  x.tx((t) =>
    t.append({
      type: 'bot.changed',
      payload: { bot: 'primary', path: 'bots/primary/bot.yaml', commit: '0'.repeat(40) },
    }),
  );
  await x.wait(1);
}
const cards = (x: SheetLab) => x.notices('sheet_stands');
const stagesOf = (x: SheetLab): unknown[] => [...new Set(Object.values(x.now()).map((r) => r['stage']))];

test('starts.own: a link has one automation, which names it by its id and never its file', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list('lead'));
  const [[slug, { a }] = assert.fail(), ...others] = [...x.own.made];
  assert.deepEqual([slug, a, others], [OWN.slug, OWN, []]);
  const { bot, threadId, isAsked } = x.own.begun[0] ?? assert.fail();
  assert.deepEqual([bot, threadId, isAsked], ['primary', x.talk, true], 'of the bot that the owner asked');
  const text = automationText(a);
  for (const word of [PLACE.relPath, 'pipeline.csv', 'lists', PLACE.folderId])
    assert.ok(!text.includes(word), `${word} stands in ${text}`);
  const source = sourceOf(`registered:${SOURCE}`);
  const says = (): string | undefined => x.store.readTx((r) => source.describe?.(r, a.trigger));
  assert.equal(says(), 'when pipeline.csv changes', 'the owner reads the name in the list all the same');

  await x.tell(x.talk, 'Stop following the sheet.');
  await x.use(x.talk, 'unlink', { collection: 'pipeline' });
  assert.deepEqual([x.link()?.state, x.own.made.size], ['known', 0], 'both end together');
  assert.equal(says(), 'when its sheet changes');
  // It starts nothing but this step.
  const w = { bot: 'primary', slug, member: 0, trigger: a.trigger, space: 'work' };
  const other = { ...a, job: { runner: 'another', params: {} } };
  assert.throws(
    () => x.store.readTx((r) => source.check?.(r, { ...w, a: other })),
    codeIs('invalid_argument'),
  );
});

test('starts.ends: whatever ends a link ends its automation, a purge right after it', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list('lead'));
  const again = async (): Promise<void> => {
    await x.tell(x.talk, 'Follow it again.');
    await x.use(x.talk, 'link', { collection: 'pipeline' });
    assert.equal(x.own.made.size, 1);
  };
  await x.taps(x.notices('sheet_follows')[0]?.id ?? '', 'undo');
  assert.equal(x.own.made.size, 0, 'Undo');
  await again();
  const run = x.store.readTx((r) => r.prepare('SELECT asked_by FROM sheet_links').get()?.['asked_by']);
  x.disowns({ runs: [String(run)] });
  assert.equal(x.own.made.size, 0, 'a device that was never theirs');
  await again();
  const p = x.port('purger');
  const g = await p.gather(['col:work/pipeline']);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
  await x.wait(1);
  assert.deepEqual([x.link(), x.own.made.size], [null, 0], 'a purge');
});

test('starts.stands: a link never stands still in silence, and one tap goes on with one look', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list('lead'));
  x.own.stopped.set(OWN.slug, 'You have paused it.');
  await told(x);
  const [card, ...others] = cards(x);
  assert.deepEqual(
    [card?.text, card?.actions, others],
    ['Pipeline does not follow pipeline.csv for now. You have paused it.', ['go_on', 'unfollow'], []],
  );
  const { value } = await x.use(x.talk, 'list', {});
  assert.deepEqual((value['trackers'] as { follows: unknown }[])[0]?.follows, {
    ...{ file: 'pipeline.csv', state: 'held', why: 'You have paused it.' },
  });
  await told(x);
  await x.crash();
  assert.deepEqual(cards(x), [card], 'it is said once');
  x.own.stopped.set(OWN.slug, 'Another reason.');
  await told(x);
  assert.deepEqual(
    cards(x).map((c) => [c.id, c.text.endsWith('Another reason.')]),
    [[card?.id, true]],
    'the same card says why now',
  );

  // What the sheet has become meanwhile comes in with the first look, however often it was written.
  await x.steps(list('contacted'));
  await x.steps(list('meeting'));
  assert.deepEqual(stagesOf(x), ['lead']);
  const { reads } = x.sheet;
  await x.taps(card?.id ?? '', 'go_on');
  assert.deepEqual([cards(x), x.own.begun.at(-1)?.isAsked], [[], true]);
  await x.look();
  await x.look();
  assert.deepEqual([stagesOf(x), x.sheet.reads], [['meeting'], reads + 1]);

  // The rules of a step hold for that look as well: with half of its lines gone it is asked about.
  x.own.stopped.set(OWN.slug, 'It was restored.');
  await told(x);
  await x.steps(list('passed', FIRMS.slice(0, 3)));
  await x.taps(cards(x)[0]?.id ?? '', 'go_on');
  await x.look();
  assert.deepEqual([x.link()?.why, Object.keys(x.now()).length, stagesOf(x)], ['shape', 6, ['meeting']]);

  // It goes on in the list too, and the card is not true any more.
  x.own.stopped.set(OWN.slug, 'Off.');
  await told(x);
  x.own.stopped.clear();
  await told(x);
  assert.deepEqual(cards(x), []);

  x.own.stopped.set(OWN.slug, 'Off.');
  await told(x);
  await x.taps(cards(x)[0]?.id ?? '', 'unfollow');
  assert.deepEqual([x.link()?.state, x.own.made.size, cards(x)], ['known', 0, []]);
});

test('starts.existing: links that are there already get theirs at the next start, once, without a question', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list('lead'));
  const link = x.link() ?? assert.fail();
  const more = (collection: string, o: Partial<Link> = {}): void =>
    x.tx((tx) => putLink(tx, { ...link, collection, ...o }, 1));
  more('second');
  more('third', { state: 'held', why: 'shape' });
  more('filled', { state: 'known' });
  x.own.made.clear();
  const { length } = x.own.begun;
  const before = x.openCards('notice');
  // The start is cut before the last of them.
  const { begin } = x.own;
  let n = 0;
  x.own.begin = (...args) => {
    if (++n === 2) throw new Error('cut');
    begin.apply(x.own, args);
  };
  await x.crash();
  assert.equal(x.own.made.size, 2);
  x.own.begin = begin;
  await x.crash();
  assert.deepEqual(
    [...x.own.made.values()].map(({ a }) => a.name).sort(),
    ['pipeline', 'second', 'third']
      .map((collection) => automationOf({ space: 'work', collection }).name)
      .sort(),
  );
  assert.ok(x.own.begun.slice(length).every((o) => !o.isAsked));
  assert.deepEqual(x.openCards('notice'), before, 'nothing is asked and nothing is said');

  // One without its link, as a crash can leave it, is over at the next start.
  const orphan = automationOf({ space: 'work', collection: 'gone' });
  x.own.made.set(orphan.slug, { a: orphan, state: null });
  await x.crash();
  assert.deepEqual([x.own.made.has(orphan.slug), x.own.made.size], [false, 3]);
});

test('starts.no_bot: while no bot can have it the card says so, and it goes on by itself once one is there', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list('lead'));
  x.own.made.clear();
  x.own.fails = new XinuError('not_found', 'no bot is at work in this space');
  await told(x);
  await told(x);
  assert.match(cards(x)[0]?.text ?? '', /for now\. Its automation is not there\.$/);
  assert.equal(cards(x).length, 1);
  x.own.fails = null;
  await told(x);
  assert.deepEqual([cards(x), x.own.made.size], [[], 1]);
});

test('starts.one_link: a step writes in the tracker of its link and in no other', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list('lead'));
  x.tracker('second');
  x.tx((tx) => putLink(tx, { ...(x.link() ?? assert.fail()), collection: 'second' }, 1));
  await x.steps(list('meeting'));
  assert.deepEqual([stagesOf(x), x.records('second')], [['meeting'], []]);
});

test('source.news: the same news start a step at once and then more and more rarely, and a young file waits', async () => {
  const clock = new FakeClock();
  let news: News | null = {};
  const heard: string[] = [];
  const ears: (() => void)[] = [];
  let asked = 0;
  const source = new SheetSource({
    clock,
    store: () => ({
      readTx: (fn) => fn({ prepare: () => ({ all: () => [], get: () => undefined }) } as never),
    }),
    news: () => Promise.resolve((asked++, news)),
    tell: () => void heard.push('told'),
    watch(folder, changed) {
      heard.push(folder);
      ears.push(changed);
      return { close: () => void heard.push('closed') };
    },
  });
  const w = {
    ...{ bot: 'primary', slug: OWN.slug, member: 0, space: 'work', a: OWN },
    trigger: OWN.trigger as Extract<typeof OWN.trigger, { kind: 'event_source' }>,
  };
  let state: Awaited<ReturnType<SheetSource['poll']>>['state'] | null = null;
  const keys = new Set<string>();
  const look = async (): Promise<number> => {
    const found = await source.poll(w, state);
    ({ state } = found);
    for (const f of found.firings) keys.add(f.key);
    return found.firings.length;
  };
  assert.equal(await look(), 0);
  assert.deepEqual([source.nextAt(w, state), asked], [null, 1]);

  // It listens in the folder of the file, and looks once more when it has begun to.
  news = { real: '/lists/pipeline.csv', until: clock.now() + 5000 };
  assert.equal(await look(), 0);
  assert.deepEqual([heard, asked, source.nextAt(w, state)], [['/lists'], 3, clock.now() + 5000]);

  news = { real: '/lists/pipeline.csv', facts: '1:1' };
  assert.equal(await look(), 1);
  assert.equal(asked, 4);
  for (const wait of [30_000, 60_000, 120_000]) {
    assert.equal(source.nextAt(w, state), clock.now() + wait);
    clock.set(wait - 1);
    assert.equal(await look(), 0, `before ${wait}`);
    clock.set(1);
    assert.equal(await look(), 1, `after ${wait}`);
  }
  for (let i = 0; i < 12; i++) {
    clock.set(60 * 60_000);
    assert.equal(await look(), 1);
  }
  assert.equal(source.nextAt(w, state), clock.now() + 60 * 60_000, 'once an hour at most');
  news = { real: '/lists/pipeline.csv', facts: '2:2' };
  assert.equal(await look(), 1, 'another version does not wait');
  // The same version once more, after one that was taken, is news.
  news = { real: '/lists/pipeline.csv' };
  assert.equal(await look(), 0);
  news = { real: '/lists/pipeline.csv', facts: '2:2' };
  assert.equal(await look(), 1);
  assert.equal(keys.size, 18, 'no key comes twice');

  // Nobody watches it any more, so it stops to listen.
  ears[0]?.();
  assert.deepEqual(heard, ['/lists', 'closed']);
  source.close();
});
