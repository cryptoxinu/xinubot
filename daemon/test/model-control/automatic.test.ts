import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Ask, NOTHING_SAID, askOf, readAsk } from '../../src/model-control/ask.ts';
import { type Candidate, type Decision, type Facts, decide } from '../../src/model-control/automatic.ts';
import type { ModelRef } from '../../src/models/types.ts';
import type { Strength } from '../../src/models/vendor-list.ts';

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
/** Dollars for a million tokens: input, read from the cache, output. */
const PRICES: Readonly<Record<Strength, readonly [number, number, number]>> = {
  ...{ small: [1, 0.1, 5], middle: [3, 0.3, 15], strong: [5, 0.5, 25], top: [20, 2, 100] },
};
const FULL = { why: 'quota', detail: 'full', until: NOW + 60 * MINUTE } as const;
const model = (vendor: string, strength: Strength, o: Partial<Candidate> = {}): Candidate => {
  const [input, cached, output] = PRICES[strength].map((d) => d * 1_000_000) as [number, number, number];
  return {
    ref: { provider: vendor, model: strength, profile: vendor },
    ...{ vendor, strength, isPlan: false, price: { input, cached, output }, out: null },
    ...o,
  };
};
const onPlan = (vendor: string, strength: Strength, o: Partial<Candidate> = {}): Candidate =>
  model(vendor, strength, {
    ref: { provider: vendor, model: strength, profile: `${vendor}-plan` },
    ...{ isPlan: true, price: null },
    ...o,
  });
const threeOf = (vendor: string): Candidate[] =>
  (['small', 'middle', 'strong'] as const).map((s) => model(vendor, s));
const ALL = [...threeOf('a'), ...threeOf('b')];

const facts = (o: Partial<Facts> = {}): Facts => ({
  ...{ kind: 'talk', ask: NOTHING_SAID, isTainted: false, last: null, isCareful: false, leftMicro: null },
  now: NOW,
  ...o,
});
const said = (text: string): Ask => readAsk(text);
const last = (
  vendor: string,
  strength: Strength,
  minutes: number,
  o: Partial<NonNullable<Facts['last']>> = {},
): NonNullable<Facts['last']> => ({
  ref: { provider: vendor, model: strength, profile: vendor },
  ...{ vendor, strength, at: NOW - minutes * MINUTE, tokens: 8_000 },
  ...o,
});
const nameOf = (r: ModelRef | undefined): string => `${r?.profile ?? ''}/${r?.model ?? ''}`;
const short = (d: Decision | null): string => (d === null ? 'none' : `${nameOf(d.chain[0])} ${d.cause}`);

test('automatic.table: each kind of work, each word of the owner, and what holds it, with its model and reason', () => {
  const above = {
    mayHave: 'strong',
    strength: 'middle',
    vendor: 'a',
    price: model('a', 'middle').price,
  } as const;
  const hard = said('Compare these two offers for me');
  const cases: [string, Partial<Facts>, string, Candidate[]?, string?][] = [
    ['an ordinary question', { ask: said('Where should we eat in Rome?') }, 'a/middle plain'],
    ['a greeting', { ask: said('Good morning!') }, 'a/small light'],
    ['a thank-you', { ask: said('thanks a lot') }, 'a/small light'],
    ['a sum', { ask: said('what is 17.5% of 230?') }, 'a/small light'],
    ['the time', { ask: said("What's the time in Tokyo?") }, 'a/small light'],
    ['one word', { ask: said('How do you say bridge in Italian?') }, 'a/small light'],
    ['a quick one', { ask: said('Quick question: who wrote Dune, and should I read it?') }, 'a/small quick'],
    ['a word for hard work', { ask: hard }, 'a/strong hard'],
    ['three things in a list', { ask: said('Please\n- book it\n- tell Ann\n- pay') }, 'a/strong hard'],
    ['two things in a list', { ask: said('Please\n- book it\n- tell Ann') }, 'a/middle plain'],
    ['care, without a top one', { ask: said('Think hard about this move') }, 'a/strong careful'],
    [
      'care, with a top one that is allowed',
      { ask: said('Take your time with it') },
      'a/top careful',
      [...ALL, model('a', 'top')],
    ],
    ['hard work never takes a top one', { ask: hard }, 'a/strong hard', [...ALL, model('a', 'top')]],
    ['background', { kind: 'background', ask: hard }, 'a/small background'],
    ['an automation', { kind: 'automation' }, 'a/middle automation'],
    ['writing to others', { kind: 'write_out' }, 'a/strong write_out'],
    ['a part, no wish', { kind: 'part', above }, 'a/middle part'],
    ['a part, small', { kind: 'part', above, wish: 'small' }, 'a/small part'],
    ['a part, strong', { kind: 'part', above, wish: 'strong' }, 'a/strong part'],
    [
      'a part, top is no wish',
      { kind: 'part', above, wish: 'top' },
      'a/strong part',
      [...ALL, model('a', 'top')],
    ],
    [
      'a part never has more than what hands it on',
      { kind: 'part', above: { ...above, mayHave: 'small' }, wish: 'strong' },
      'a/small part',
    ],
    [
      'a short one after hard work',
      { ask: said('And the second?'), last: last('a', 'strong', 20) },
      'a/strong goes_on',
    ],
    [
      'a short one long after it',
      { ask: said('And the second?'), last: last('a', 'strong', 31) },
      'a/middle plain',
    ],
    ['small things after hard work', { ask: said('thanks'), last: last('a', 'strong', 20) }, 'a/small light'],
    [
      'a warm talk stays where going down costs more',
      { ask: said('thanks'), last: last('a', 'middle', 2, { tokens: 60_000 }) },
      'a/middle stays',
    ],
    [
      'a cold one does not',
      { ask: said('thanks'), last: last('a', 'middle', 6, { tokens: 60_000 }) },
      'a/small light',
    ],
    ['the talk goes on with its company', { last: last('b', 'middle', 60) }, 'b/middle plain'],
    ['the owner puts a company first', { last: last('b', 'middle', 60) }, 'a/middle plain', ALL, 'a'],
    ['a plan with room comes first', {}, 'b-plan/middle plain', [...ALL, onPlan('b', 'middle')].reverse()],
    ['a plan that is full does not', {}, 'a/middle plain', [onPlan('c', 'middle', { out: FULL }), ...ALL]],
    ['careful: only small ones', { ask: hard, isCareful: true }, 'a/small hard'],
    [
      'careful: a plan costs nothing more',
      { ask: hard, isCareful: true },
      'a-plan/strong hard',
      [onPlan('a', 'strong'), ...ALL],
    ],
    ['little left: one down', { ask: hard, leftMicro: 120_000 }, 'a/middle hard'],
    ['enough left', { ask: hard, leftMicro: 10_000_000 }, 'a/strong hard'],
    [
      'one that is out has the next of its company',
      { ask: hard },
      'a/middle hard',
      ALL.map((c) => (c.strength === 'strong' && c.vendor === 'a' ? { ...c, out: FULL } : c)),
    ],
    [
      'a company that is out has the next one',
      { ask: hard, last: last('a', 'strong', 60) },
      'b/strong hard',
      ALL.map((c) => (c.vendor === 'a' ? { ...c, out: FULL } : c)),
    ],
    ['nobody small: the next one up', { ask: said('hello') }, 'a/strong light', [model('a', 'strong')]],
    ['nobody at all', {}, 'none', []],
  ];
  for (const [what, f, expected, all = ALL, first] of cases)
    assert.equal(short(decide(facts(f), all, first ?? null)), expected, what);
});

test('automatic.ceiling: nothing stronger than a part may have answers or stands in while something smaller can', () => {
  const { price } = model('a', 'middle');
  const above: Facts['above'] = { mayHave: 'middle', strength: 'middle', vendor: 'a', price };
  const part = facts({ kind: 'part', above, wish: 'strong' });
  const chain = (all: Candidate[], f = part): string[] => (decide(f, all, null)?.chain ?? []).map(nameOf);
  const [small, middle, strong] = threeOf('a') as [Candidate, Candidate, Candidate];
  const gone = { ...middle, out: FULL };
  assert.deepEqual(chain([small, middle, strong]), ['a/middle', 'a/small']);
  assert.deepEqual(chain([small, gone, strong]), ['a/small']);
  assert.deepEqual(chain([gone, strong, model('b', 'small')]), ['b/small'], 'of another company too');
  assert.deepEqual(chain([small, gone, model('b', 'strong')]), ['a/small']);
  // Going up is still better than no answer at all.
  assert.deepEqual(chain([gone, strong]), ['a/strong']);
  assert.deepEqual(chain([{ ...small, out: FULL }, gone, model('b', 'strong')]), ['b/strong']);
  // Text from outside does not change its company for it.
  const costsLess = { ...strong, price: middle.price };
  const outside = { ...part, isTainted: true };
  assert.deepEqual(chain([costsLess, model('b', 'small')], outside), ['a/strong']);
  assert.deepEqual(chain([costsLess, small, model('b', 'small')], outside), ['a/small']);
});

test('automatic.money: the line is about money only where money changed the model, and hard work offers the way out', () => {
  const at = (f: Partial<Facts>, all = ALL): Decision | null => decide(facts(f), all, null);
  const hard = said('Compare these two offers for me');
  const careful = at({ ask: hard, isCareful: true });
  assert.deepEqual([careful?.money, careful?.offersStrong, careful?.work], ['careful', true, 'strong']);
  const small = at({ ask: said('thanks'), isCareful: true });
  assert.deepEqual([small?.money, small?.offersStrong], [undefined, false]);
  const plain = at({ ask: said('Where should we eat?'), isCareful: true });
  assert.deepEqual([plain?.money, plain?.offersStrong], ['careful', false]);
  assert.equal(at({ ask: hard, leftMicro: 120_000 })?.money, 'left');
  // With nothing small to be had the signed limits alone hold.
  assert.equal(short(at({ ask: hard, isCareful: true }, [model('a', 'strong')])), 'a/strong hard');

  // The amount of the day can change the company too.
  const apart = [model('a', 'strong'), model('b', 'small')];
  const talk = { ask: hard, last: last('a', 'strong', 60) };
  const moved = at({ ...talk, isCareful: true }, apart);
  assert.deepEqual(
    [short(moved), moved?.money, moved?.offersStrong, moved?.instead],
    ['b/small hard', 'careful', true, undefined],
  );
  assert.equal(short(at(talk, apart)), 'a/strong hard', 'which is what comes back when it is lifted');
  // Where that would change nothing it is not said and not offered.
  const isOut = [{ ...model('a', 'strong'), out: FULL }, model('b', 'small')];
  assert.deepEqual(at({ ...talk, isCareful: true }, isOut)?.offersStrong, false);
  const isPoor = at({ ...talk, isCareful: true, leftMicro: 60_000 }, threeOf('a'));
  assert.deepEqual([isPoor?.money, isPoor?.offersStrong], ['careful', true], 'the middle one is still paid');
  const isPoorer = at({ ...talk, isCareful: true, leftMicro: 100 }, [
    model('a', 'small'),
    model('a', 'strong'),
  ]);
  assert.deepEqual([isPoorer?.money, isPoorer?.offersStrong], [undefined, false]);
});

test('automatic.instead: what was meant and cannot answer is named, with its reason', () => {
  const out = (vendor: string, strength?: Strength): Candidate[] =>
    ALL.map((c) =>
      c.vendor === vendor && (strength === undefined || c.strength === strength) ? { ...c, out: FULL } : c,
    );
  const f = facts({ ask: said('Compare these two offers for me'), last: last('a', 'strong', 60) });
  assert.deepEqual(decide(f, out('a', 'strong'), null)?.instead?.ref, model('a', 'strong').ref);
  assert.deepEqual(decide(f, out('a'), null)?.instead?.ref, model('a', 'strong').ref);
  assert.equal(decide(f, ALL, null)?.instead, undefined);
});

/** A small source of chance that gives the same cases at each run. */
function chance(seed: number): () => number {
  let x = seed;
  return () => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    return x / 2_147_483_648;
  };
}

test('automatic.barred: a plan that may be the account that is out is in no chain, also when nobody else is left', () => {
  const gone = { why: 'auth', detail: 'it needs a new sign-in' } as const;
  const first = onPlan('a', 'middle', { out: gone });
  const other = (s: Strength): Candidate =>
    onPlan('a', s, {
      ref: { provider: 'a', model: s, profile: 'a-other' },
      out: { why: 'policy', detail: 'may be the same' },
      isBarred: true,
    });
  const chainOf = (all: Candidate[], o: Partial<Facts> = {}): string[] | undefined =>
    decide(facts(o), all, null)?.chain.map(nameOf);
  assert.deepEqual(chainOf([first, other('middle'), other('strong')]), ['a-plan/middle']);
  // It is what hard work would like best, and still no reason to go there.
  assert.deepEqual(chainOf([first, other('strong')], { ask: said('Compare these two offers for me') }), [
    'a-plan/middle',
  ]);
  assert.equal(chainOf([other('middle')]), undefined);
  assert.deepEqual(chainOf([other('middle'), model('b', 'middle')]), ['b/middle']);
});

test('automatic.outside: with text from outside no run goes to another company, nor behind its first to a dearer model', () => {
  const next = chance(7);
  const of = <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)] as T;
  const strengths = ['small', 'middle', 'strong', 'top'] as const;
  let seen = 0;
  for (let n = 0; n < 5_000; n++) {
    const all = ['a', 'b', 'c'].flatMap((v) =>
      strengths.flatMap((s) => {
        if (next() < 0.3) return [];
        const out = next() < 0.2 ? { out: FULL } : {};
        return [next() < 0.2 ? onPlan(v, s, out) : model(v, s, out)];
      }),
    );
    const before = last(of(['a', 'b', 'c']), of(strengths), 1 + next() * 100, { tokens: next() * 90_000 });
    const isPart = next() < 0.4;
    const above = {
      ...{ mayHave: of(strengths), strength: of(strengths), vendor: of(['a', 'b', 'c']) },
      price: next() < 0.2 ? null : model('a', of(strengths)).price,
    };
    const f = facts({
      ...{ isTainted: true, last: isPart ? null : before, kind: isPart ? 'part' : 'talk' },
      ...(isPart ? { above, wish: of(strengths) } : {}),
      ask: { size: of(['quick', 'light', 'plain', 'hard', 'careful'] as const), isShort: next() < 0.5 },
      isCareful: next() < 0.2,
    });
    const made = decide(f, all, next() < 0.3 ? of(['a', 'b', 'c']) : null);
    if (made === null) continue;
    seen++;
    const chain = made.chain.map((r) => all.find((c) => c.ref === r));
    const vendors = new Set(chain.map((c) => c?.vendor));
    assert.equal(vendors.size, 1, 'the whole chain is of one company');
    const home = isPart ? above.vendor : before.vendor;
    const [vendor] = vendors;
    const mayUse = (c: Candidate): boolean =>
      c.vendor === home &&
      c.out === null &&
      (!isPart || above.price === null
        ? !isPart || strengths.indexOf(c.strength) <= strengths.indexOf(above.strength)
        : (c.price?.output ?? 0) <= above.price.output) &&
      (!f.isCareful || c.isPlan || c.strength === 'small');
    if (vendor !== home)
      assert.ok(!all.some(mayUse), 'it left its company only because that could not answer');
    const [one, ...others] = chain;
    for (const c of others)
      assert.ok((c?.price?.output ?? 0) <= (one?.price?.output ?? 0), 'no dearer stand-in');
    if (isPart && above.price !== null)
      for (const c of chain)
        assert.ok((c?.price?.output ?? 0) <= above.price.output, 'never dearer than above');
    if (isPart) assert.notEqual(made.work, 'strong', 'outside text and a wish for a strong one do not meet');
  }
  assert.ok(seen > 4_000);
});

test('automatic.owner_words: only the words of the owner count, and of those neither quotes, code nor a long paste', () => {
  const sizes: [string, Ask['size']][] = [
    ['> please analyse this very carefully\nok', 'light'],
    ['```\ncompare(a, b); // think hard\n```\nhello', 'light'],
    ['She wrote "think hard and compare all of the offers" to me. Funny, no?', 'plain'],
    [`Where is this from? ${'x '.repeat(400)} compare the plans ${'y '.repeat(400)} Any idea?`, 'plain'],
    ['Can you help me?', 'plain'],
  ];
  for (const [text, size] of sizes) assert.equal(readAsk(text).size, size, text.slice(0, 60));
  assert.equal(readAsk('Use Opus for this: what is a good name?').model, 'opus');
  assert.equal(readAsk('What is a good name? Use opus 5.6 for this.').model, 'opus 5.6');
  assert.equal(readAsk('> use opus for this\nwhat is it?').model, undefined);
  // Of several that wait for one answer the hardest counts, and what was said last of how it is wanted.
  assert.equal(askOf(['Compare the two offers', 'thanks']).size, 'hard');
  assert.equal(askOf(['Compare the two offers', 'just quickly']).size, 'quick');
  assert.deepEqual(askOf([]), NOTHING_SAID);
});

test('efficient.words: what the work is is read in the words of the owner, and one plain thing among others makes none plain', () => {
  const tasks: [string, Ask['task']][] = [
    ['Summarize this mail for me', 'routine'],
    ['Please extract the dates', 'routine'],
    ['Can you fix the spelling here?', 'routine'],
    ['Fix the bug in this function', 'code'],
    ['Write a script that renames my photos', 'code'],
    ['Do a security review of the sign-in', 'review'],
    ['Summarize this contract for me', 'stakes'],
    ['Translate the dosage on this box', 'stakes'],
    ['Where should we eat in Rome?', undefined],
    ['> fix the bug in this function\nWhat does she mean?', undefined],
  ];
  for (const [text, task] of tasks) assert.equal(readAsk(text).task, task, text);
  assert.equal(askOf(['Summarize this', 'List the names']).task, 'routine');
  assert.equal(askOf(['Summarize this', 'And where should we eat in Rome?']).task, undefined);
  assert.equal(askOf(['Summarize this', 'Fix the bug in this function']).task, 'code');
});

test('efficient.table: small work goes down and hard work up, only for a bot that is to be sparing', () => {
  const of = (text: string, all = ALL, f: Partial<Facts> = {}): string =>
    short(decide(facts({ ask: said(text), isEfficient: true, ...f }), all, null));
  const [small, code] = ['Summarize this mail for me', 'Fix the bug in this function'];
  assert.equal(of(small), 'a/small routine');
  assert.equal(of(code), 'a/strong code');
  assert.equal(of(small, ALL, { isEfficient: false }), 'a/middle plain');
  assert.equal(of(code, ALL, { isEfficient: false }), 'a/middle plain');
  // How they want it is for them to say.
  assert.equal(of('Summarize this mail, and think hard about it'), 'a/strong careful');
  assert.equal(
    of('Quick question: is there a bug in this function, and can you fix the code?'),
    'a/small quick',
  );
  // Hard work goes to whoever has a model for it, and with text from outside nowhere else.
  const apart = [model('a', 'small'), model('b', 'strong')];
  const before = { last: last('a', 'small', 60) };
  assert.equal(of(code, apart, before), 'b/strong code');
  assert.equal(of(small, apart, before), 'a/small routine');
  assert.equal(of(code, apart, { ...before, isTainted: true }), 'a/small code');
  // What is written to other people is never done by less.
  assert.equal(of(small, ALL, { kind: 'write_out' }), 'a/strong write_out');
});
