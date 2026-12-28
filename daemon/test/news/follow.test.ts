import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Follow, type FollowState, look, toAsk } from '../../src/news/follow.ts';
import type { FeedEntry } from '../../src/news/read-feed.ts';
import { lastDayAt } from '../../src/scheduler/cron.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const START = Date.UTC(2026, 0, 5, 6);
const [A, B, C] = ['https://a.example.org/feed', 'https://b.example.org/feed', 'https://c.example.org/feed'];

const entry = (title: string, o: Partial<FeedEntry> = {}): FeedEntry => ({
  ...{ title, summary: '', id: title, url: `https://a.example.org/${title.replaceAll(' ', '-')}` },
  ...o,
});
/** One follower over the time of a test. Each look says which titles are told, and how many sites have each. */
function follower(o: Partial<Follow> = {}) {
  const f: Follow = { subject: 'heat pumps', reads: [A, B, C], ...o };
  let state: FollowState | null = null;
  let now = START;
  return {
    size: () => JSON.stringify(state).length,
    asks: (after: number, isAsked = false) => toAsk(f, state, { now: now + after, isAsked }),
    look(feeds: Record<string, FeedEntry[] | null>, after = HOUR, isAsked = false) {
      now += after;
      const read = new Map(
        Object.entries(feeds).map(([url, entries]) => [
          url,
          entries === null ? null : { title: '', entries },
        ]),
      );
      const day = f.at === undefined ? null : lastDayAt('0 * * * *', 'UTC', f.at, now);
      const at = { now, day, isAsked };
      const got = look(f, state, read, at);
      state = JSON.parse(JSON.stringify(got.state)) as FollowState;
      return {
        told: got.stories.map((s) => s.title),
        also: got.stories.map((s) => s.also.length),
        ...{ gone: got.gone, more: got.more },
      };
    },
    now: () => now,
  };
}

test('follow.new: the first look only remembers, each entry is told once, and nothing new is silence', () => {
  const x = follower();
  assert.deepEqual(x.look({ [A]: [entry('Old one')] }).told, []);
  assert.deepEqual(x.look({ [A]: [entry('Old one')] }).told, []);
  assert.deepEqual(x.look({ [A]: [entry('Fresh pump'), entry('Old one')] }).told, ['Fresh pump']);
  assert.deepEqual(x.look({ [A]: [entry('Fresh pump'), entry('Old one')] }).told, []);
  // A new headline or a new address of the same entry is the same entry.
  const changed = entry('Fresher pump', { id: 'Fresh pump' });
  assert.deepEqual(x.look({ [A]: [changed, entry('Old one')] }).told, []);
});

test('follow.one_story: what three sites have is told once, also when the third has it a day later', () => {
  const x = follower();
  x.look({ [A]: [], [B]: [], [C]: [] });
  const [a, b, c] = [
    'Norvik recalls 40,000 heaters',
    'Norvik recalls 40000 heaters over fires',
    'Norvik recalls 40,000 heaters now',
  ];
  const at = (title: string, host: string) => entry(title, { url: `https://${host}.example.org/recall` });
  const got = x.look({ [A]: [at(a, 'a')], [B]: [at(b, 'b')], [C]: [] });
  assert.deepEqual([got.told, got.also], [[a], [1]]);
  assert.deepEqual(x.look({ [A]: [at(a, 'a')], [B]: [at(b, 'b')], [C]: [at(c, 'c')] }, DAY).told, []);
});

test('follow.day: with an hour the news of a day come together, once, from that hour on', () => {
  const x = follower({ at: 8 });
  x.look({ [A]: [] }); // 07:00
  assert.deepEqual(x.look({ [A]: [entry('One pump')] }, 30 * 60_000).told, []); // 07:30
  assert.deepEqual(x.look({ [A]: [entry('Two valves'), entry('One pump')] }).told, [
    'One pump',
    'Two valves',
  ]); // 08:30
  const all = [entry('Three pipes'), entry('Two valves'), entry('One pump')];
  assert.deepEqual(x.look({ [A]: all }, 6 * HOUR).told, [], 'the day has had its card');
  // It rolls out of the feed before the morning, and is told all the same.
  assert.deepEqual(x.look({ [A]: [] }, 18 * HOUR).told, ['Three pipes']);
  x.look({ [A]: [entry('Four taps')] }, 2 * HOUR);
  assert.deepEqual(x.look({ [A]: [] }, HOUR, true).told, ['Four taps'], 'the owner asks for it now');
});

test('follow.words: only what speaks of the subject counts, and what is not meant does not', () => {
  const x = follower({ words: ['heat pump', 'Wärmepumpe'], not: ['swimming pool'] });
  x.look({ [A]: [] });
  const entries = [
    entry('Heat pumps get cheaper'),
    entry('A new park'),
    entry('Wärmepumpen im Test'),
    entry('In short', { summary: 'The heat pump of the town hall is broken.' }),
    entry('Heat pumps for your swimming pool'),
  ];
  assert.deepEqual(x.look({ [A]: entries }).told, [
    'Heat pumps get cheaper',
    'Wärmepumpen im Test',
    'In short',
  ]);
});

test('follow.rebuilt: a feed that gives all its entries new names tells nothing twice', () => {
  const titles = ['One pump', 'Two valves', 'Three pipes', 'Four taps', 'Five tanks', 'Six hoses'];
  const feed = (n: number, more: (i: number) => Partial<FeedEntry> = () => ({})) =>
    titles.map((t, i) => entry(t, { id: `${n}-${i}`, url: `https://a.example.org/v${n}/${i}`, ...more(i) }));
  const dated = follower();
  const at = (i: number) => ({ at: START - i * HOUR });
  dated.look({ [A]: feed(1, at) });
  assert.deepEqual(dated.look({ [A]: feed(2, at) }).told, []);
  const undated = follower();
  undated.look({ [A]: feed(1) });
  assert.deepEqual(undated.look({ [A]: feed(2) }).told, []);
  assert.deepEqual(undated.look({ [A]: [entry('Seven bolts'), ...feed(2)] }).told, ['Seven bolts']);
  // An old entry that a site brings back is no news.
  const old = follower();
  old.look({ [A]: [entry('One pump')] });
  assert.deepEqual(
    old.look({ [A]: [entry('Ancient', { at: START - 30 * DAY }), entry('One pump')] }).told,
    [],
  );
});

test('follow.many: a feed without dates that brings many new entries at once has news, and not new names', () => {
  const numbered = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => entry(`Pump number ${from + i} of the ${from + i}th maker`));
  const x = follower();
  x.look({ [A]: numbered(0, 6) });
  assert.equal(x.look({ [A]: numbered(100, 6) }).told.length, 6, 'a week in which all of it changed');
  // Built anew, and with one entry that it did not have.
  const again = (n: number) =>
    numbered(100, 6).map((e, i) => ({ ...e, id: `${n}-${i}`, url: `https://a.example.org/v${n}/${i}` }));
  assert.deepEqual(x.look({ [A]: [entry('Seven bolts'), ...again(2)] }).told, ['Seven bolts']);
  // Names alone, with no link of its own on any entry, say nothing.
  const y = follower();
  const bare = (n: number) =>
    numbered(n, 6).map((e, i) => ({ id: `${n}-${i}`, title: e.title, summary: '' }));
  y.look({ [A]: bare(0) });
  assert.deepEqual(y.look({ [A]: bare(100) }).told, []);
});

test('follow.more: of more stories than there is room for the number is told', () => {
  const x = follower({ at: 8 });
  x.look({ [A]: [] }, 3 * HOUR); // 09:00, behind the hour of this day
  const makers = 'Norvik Talbot Ostrow Pelham Quarry Rudkin Selwyn Tarrant Ulster'.split(' ');
  const things = 'valve boiler radiator compressor thermostat'.split(' ');
  const all = makers.flatMap((m, i) =>
    things.map((what, k) => entry(`${m} ships ${what} ${i * 10 + k + 100}`)),
  );
  assert.deepEqual(x.look({ [A]: all }).told, []);
  const got = x.look({ [A]: all }, 23 * HOUR);
  assert.equal(got.told.length + got.more, all.length);
  assert.ok(got.more > 0);
  assert.equal(x.look({ [A]: all }, DAY).more, 0, 'once');
});

test('follow.dead: a site that does not answer is asked less and less often, and at once when the owner asks', () => {
  const x = follower({ reads: [A, B] });
  x.look({ [A]: [entry('One pump')], [B]: [] });
  x.look({ [A]: null, [B]: [] }, 4 * HOUR);
  const asked: number[] = [];
  // Every four hours for eight days, by a clock that is a second early.
  for (let hour = 4; hour <= 8 * 24; hour += 4) {
    const isAsked = x.asks(4 * HOUR - 1000).includes(A);
    if (isAsked) asked.push(hour);
    x.look(isAsked ? { [A]: null, [B]: [] } : { [B]: [] }, 4 * HOUR - 1000);
  }
  assert.deepEqual(asked.slice(0, 6), [4, 8, 16, 32, 56, 80]);
  assert.deepEqual([x.asks(HOUR).includes(A), x.asks(HOUR, true).includes(A)], [false, true]);
  // What it was known for is not forgotten, and it is asked as before once it answers.
  assert.deepEqual(x.look({ [A]: [entry('Two valves'), entry('One pump')], [B]: [] }, DAY).told, [
    'Two valves',
  ]);
  assert.equal(x.asks(HOUR).includes(A), true);
});

test('follow.titles: a title that comes again each morning is news, and so are entries that lead to one page', () => {
  const x = follower();
  const brief = (day: number) =>
    entry('Morning briefing', { id: `b${day}`, url: `https://a.example.org/${day}`, at: START + day * DAY });
  x.look({ [A]: [brief(0)] });
  assert.deepEqual(x.look({ [A]: [brief(1), brief(0)] }, DAY).told, ['Morning briefing']);
  const y = follower();
  const front = { url: 'https://a.example.org/' };
  const two = [entry('One pump', front), entry('Two valves', front)];
  y.look({ [A]: two });
  assert.deepEqual(y.look({ [A]: [entry('Three pipes', front), ...two] }).told, ['Three pipes']);
});

test('follow.gone: a site that is silent for days is named once, and what it brings then is told', () => {
  const x = follower();
  x.look({ [A]: [entry('One pump')], [B]: [] });
  assert.deepEqual(x.look({ [A]: null, [B]: [] }).gone, []);
  const since = x.now();
  assert.deepEqual(x.look({ [A]: null, [B]: [] }, 2 * DAY).gone, []);
  assert.deepEqual(x.look({ [A]: null, [B]: [] }, 2 * DAY).gone, [{ feed: A, since }]);
  assert.deepEqual(x.look({ [A]: null, [B]: [] }, 2 * DAY).gone, []);
  assert.deepEqual(x.look({ [A]: [entry('Two valves'), entry('One pump')], [B]: [] }).told, ['Two valves']);
});

test('follow.size: eight huge feeds stay below what the scheduler keeps', () => {
  const reads = Array.from({ length: 8 }, (_, i) => `https://${i}.example.org/feed`);
  const x = follower({ reads, at: 8 });
  const feeds = (from: number) =>
    Object.fromEntries(
      reads.map((url, f) => [
        url,
        Array.from({ length: 5000 }, (_, i) =>
          entry(`Ünusual story ${f} ${from + i} ${'word '.repeat(60)}`, {
            ...{ url: `https://${f}.example.org/${from + i}/${'x'.repeat(500)}`, summary: 'ü'.repeat(600) },
            at: START + (from + i) * 1000,
          }),
        ),
      ]),
    );
  x.look(feeds(0));
  x.look(feeds(5000), 2 * HOUR);
  x.look(feeds(9000), 2 * HOUR);
  assert.ok(x.size() < 60_000, String(x.size()));
});
