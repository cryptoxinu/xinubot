import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FIRST_MS,
  LONGEST_MS,
  type Outcome,
  after,
  isIn,
  untold,
  windowsOf,
} from '../../src/connectors/slack/coverage.ts';
import { type Ranked, capped, inOrder, itemsOf } from '../../src/connectors/slack/digest-parts.ts';
import {
  type Coverage,
  type Rank,
  type Read,
  compareTs,
  newestOf,
  tsAt,
} from '../../src/connectors/slack/types.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const BEGAN = Date.UTC(2027, 0, 18, 8);

/** The same numbers for the same seed, so that a case that fails can be run again. */
const randomOf = (seed: number) => (): number => {
  seed = (seed + 0x6d2b79f5) | 0;
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296;
};

test('digest.exact_range: over 1,000 made-up histories each message is told once, or its time stands there as a gap', () => {
  const seed = Number(process.env['XINU_SEED'] ?? Date.now() % 1_000_000);
  for (let n = 0; n < 1000; n += 1) {
    const [what, random] = [`seed ${seed}, case ${n}`, randomOf(seed + n)];
    const said: string[] = [];
    const told = new Map<string, number>();
    const first = tsAt(BEGAN - FIRST_MS);
    let known: Coverage | undefined;
    let now = BEGAN - 2 * FIRST_MS;
    const looks = 2 + Math.floor(random() * 8);
    for (let look = 0; look < looks; look += 1) {
      const until = look === 0 ? BEGAN : now + Math.floor(random() * 60 * HOUR);
      for (let k = Math.floor(random() * 6); k > 0; k -= 1)
        said.push(tsAt(now + 1 + Math.floor(random() * (until - now))));
      // Slack gives no two messages of a conversation the same time.
      said.splice(0, said.length, ...new Set(said));
      now = until;
      const done: Outcome[] = [];
      const news: string[] = [];
      for (const window of windowsOf(known, first, now)) {
        const upto = window.untilTs ?? said.reduce(newestOf, window.afterTs);
        // One look in four does not come through, and one in four reads only the newer half.
        const luck = random();
        if (luck < 0.25) {
          const end = window.untilTs ?? tsAt(now);
          done.push({
            window,
            covered: null,
            gaps: [{ afterTs: window.afterTs, untilTs: end, why: 'limit' }],
          });
          continue;
        }
        const inside = said
          .filter((ts) => isIn(ts, { afterTs: window.afterTs, untilTs: upto }))
          .sort(compareTs);
        const from = (luck < 0.5 ? inside[Math.floor(inside.length / 2)] : undefined) ?? window.afterTs;
        const covered = { afterTs: from, untilTs: upto };
        news.push(...inside.filter((ts) => isIn(ts, covered)));
        done.push({
          window,
          covered: compareTs(upto, from) > 0 ? covered : null,
          gaps: from === window.afterTs ? [] : [{ afterTs: window.afterTs, untilTs: from, why: 'limit' }],
        });
      }
      // A run that did not end well counts as none: what it was given comes again.
      if (random() < 0.2) continue;
      known = after(known, done, now);
      for (const ts of news) told.set(ts, (told.get(ts) ?? 0) + 1);
    }
    const oldest = tsAt(now - LONGEST_MS);
    for (const ts of said) {
      const times = told.get(ts) ?? 0;
      assert.ok(times <= 1, `${what}: ${ts} was told ${times} times`);
      if (compareTs(ts, first) <= 0) assert.equal(times, 0, `${what}: ${ts} is older than the first digest`);
      const isOpen =
        known === undefined ||
        known.gaps.some((g) => isIn(ts, g)) ||
        // After the last look: the next one begins there.
        compareTs(ts, [...known.covered, ...known.gaps].map((r) => r.untilTs).reduce(newestOf, first)) > 0;
      const isOld = compareTs(ts, oldest) <= 0 || compareTs(ts, first) <= 0;
      if (times === 0 && !isOld) assert.ok(isOpen, `${what}: ${ts} is neither told nor in a gap`);
      if (times === 1)
        assert.ok(known?.gaps.some((g) => isIn(ts, g)) !== true, `${what}: ${ts} is told and a gap`);
    }
  }
});

test('digest.exact_range: the edges, a gap that closes and one that is too old', () => {
  const [a, b, c] = [BEGAN, BEGAN + HOUR, BEGAN + 2 * HOUR].map((at) => tsAt(at)) as [string, string, string];
  assert.deepEqual([isIn(a, { afterTs: a, untilTs: b }), isIn(b, { afterTs: a, untilTs: b })], [false, true]);
  const missed: Coverage = {
    covered: [{ afterTs: b, untilTs: c }],
    gaps: [{ afterTs: a, untilTs: b, why: 'limit' }],
  };
  const windows = windowsOf(missed, a, BEGAN + 3 * HOUR);
  assert.deepEqual(windows, [
    { afterTs: a, untilTs: b },
    { afterTs: c, untilTs: null },
  ]);
  const closed = after(
    missed,
    windows.map((window) => ({ window, covered: { ...window, untilTs: window.untilTs ?? c }, gaps: [] })),
    BEGAN + 3 * HOUR,
  );
  assert.deepEqual(closed, { covered: [{ afterTs: a, untilTs: c }], gaps: [] });
  const later = BEGAN + LONGEST_MS + 2 * HOUR;
  assert.deepEqual(windowsOf(missed, a, later), [{ afterTs: tsAt(later - LONGEST_MS), untilTs: null }]);
});

const thread = (n: number, rank: Rank, text: string): Ranked => {
  const ts = tsAt(BEGAN + n * 1000);
  const ref = { channel: 'slack', account: 'acc_1', conversation: `C${rank}`, threadTs: ts, ts } as const;
  const newest: Read = {
    ...{ ref, channelId: `C${rank}`, ts, threadTs: null, authorId: 'U0DANA', authorName: 'Dana Reed', text },
    ...{ at: BEGAN + n * 1000, replyCount: 0, edited: false, mentionsOwner: rank === 1 },
    ...{
      permalink: `https://acorn.slack.com/${n}`,
      files: [],
      isOwn: false,
      callsMany: false,
      latestReply: null,
    },
  };
  return {
    ...{
      ref: `acc_1/C${rank}/${ts}`,
      rank,
      channelId: `C${rank}`,
      channelName: `room-${rank}`,
      threadTs: ts,
    },
    ...{ permalink: newest.permalink, seen: [], unread: [newest], isAnswered: false, newest },
  };
};
const sizeOf = (all: readonly Ranked[]): number =>
  all.reduce((n, t) => n + (t.unread[0]?.text.length ?? 0), 0);

test('digest.rank_and_cap: of 300 mentions none is lost without a word, and the lower ranks go first and are counted', () => {
  const long = 'Where is the plan? '.repeat(40);
  const all = [
    ...Array.from({ length: 300 }, (_, n) => thread(n, 1, long)),
    ...Array.from({ length: 50 }, (_, n) => thread(1000 + n, 4, 'Lunch is there.')),
  ];
  const cut = capped(all);
  // Each was cut short before the first was left to code, so far more fit than whole ones would.
  assert.ok(cut.given.length > 50 && sizeOf(cut.given) <= 36_000, `${cut.given.length} are given`);
  // Whoever had no room is written on the card by code, and each of them has a place there.
  assert.equal(cut.given.length + cut.written.length, 300);
  const items = itemsOf('acc_1', cut);
  assert.equal(
    items.filter((i) => i.mustShow && i.link !== '' && i.fallback.includes('Where is')).length,
    300,
  );
  assert.deepEqual([cut.omitted, cut.omittedBy], [50, { C4: 50 }]);
  // The newest have the room.
  const oldestGiven = Math.min(...cut.given.map((t) => t.newest.at));
  assert.ok(cut.written.every((t) => t.newest.at < oldestGiven));

  // Shortened before one is left out.
  const some = capped(Array.from({ length: 30 }, (_, n) => thread(n, 2, 'x'.repeat(4000))));
  assert.deepEqual([some.given.length, some.written.length], [30, 0]);
  // With room for everything nothing changes, and the ranks stand in order, the newest of each first.
  const few = [thread(1, 4, 'a'), thread(2, 1, 'b'), thread(3, 3, 'c'), thread(4, 1, 'd')];
  assert.deepEqual(
    inOrder(capped(few).given).map((t) => t.newest.text),
    ['d', 'b', 'c', 'a'],
  );
});

test('coverage.untold: what was read and not told is a hole again, and nothing beside it', () => {
  const range = (from: number, to: number) => ({ afterTs: `${from}.000000`, untilTs: `${to}.000000` });
  const known = { covered: [range(10, 50), range(60, 70)], gaps: [] };
  const hole = { ...range(20, 30), why: 'limit' };
  assert.deepEqual(untold(known, [range(20, 30)]), {
    covered: [range(10, 20), range(30, 50), range(60, 70)],
    gaps: [hole],
  });
  assert.deepEqual(untold(known, [range(10, 50), range(55, 80)]).covered, []);
});
