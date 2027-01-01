import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ModelInfo, Wire } from '../../../daemon/src/models/types.ts';
import { FakeClock } from '../../../daemon/test/support/fake-clock.ts';
import { ScriptedProvider, type Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { type WireServer, wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { codeIs, fake } from '../../../daemon/test/support/temp-store.ts';
import { cacheFake, verdictOf } from '../../live/models/cache.ts';
import { Ledger } from '../../live/models/ledger.ts';
import { asks, asksFake } from '../../live/models/raw.ts';
import type { ProviderSpec } from '../../live/models/lab.ts';
import {
  type Part,
  type ProviderReport,
  type RunOptions,
  passed,
  runAll,
  table,
  words,
} from '../../live/models/run.ts';

const WIRES: readonly Wire[] = ['anthropic', 'openai', 'google', 'openai_compatible'];
const EFFORTS = ['low', 'medium', 'high'] as const;

type Probe = {
  parts: Part[];
  capMicro?: number;
  spoil?: string;
  status?: number;
  /** Answers this case with these turns in place of its own. */
  turns?: Record<string, Turn[]>;
  /** The same for the requests that the product never sends, by their id. */
  raw?: (id: string) => Turn | undefined;
  capabilities?: ModelInfo['capabilities'];
} & Partial<Pick<RunOptions, 'roles'>>;
interface Probed {
  reports: ProviderReport[];
  servers: WireServer[];
  scripts: ScriptedProvider[];
  keys: string[];
  ledger: Ledger;
  /** Whether the run is all the evidence that such a run owes. */
  complete: (reports?: ProviderReport[]) => boolean;
}

/** The whole probe at once, against a scripted provider of its own on loopback for each wire format. */
async function probe(t: TestContext, wires: readonly Wire[], o: Probe): Promise<Probed> {
  const ledger = new Ledger({ capMicro: o.capMicro ?? 50_000_000, warnMicro: 40_000_000, warn: () => {} });
  const { status, parts, roles = ['background'] } = o;
  const limits = { contextTokens: 200_000, maxOutputTokens: 8_000 };
  const { capabilities = ['images', 'cache', 'reasoning'] } = o;
  const made: {
    spec: ProviderSpec;
    script: ScriptedProvider;
    server: WireServer;
    clock: FakeClock;
    key: string;
  }[] = [];
  for (const [i, wire] of wires.entries()) {
    const clock = new FakeClock();
    const slug = `fake-${wire.replace('_', '-')}`;
    const model = { provider: slug, model: 'main', ...limits, capabilities, bindsHistory: false };
    const script = new ScriptedProvider({ models: [model], turns: [] }, clock);
    const names = Object.fromEntries(WIRES.map((w) => [w, slug])) as Record<Wire, string>;
    const server = await wireServer(t, { script, clock, provider: names });
    const spec: ProviderSpec = {
      ...{ slug, wire, baseUrl: server.baseUrl(wire), prices: { main: [2, 10] } },
      models: [{ id: 'main', ...limits, capabilities, efforts: [...EFFORTS] }],
    };
    made.push({ spec, script, server, clock, key: fake('key-', 40, i + 1) });
  }
  const reports = await runAll({
    ...{ t, ledger, parts, roles, quietMinutes: [4, 10], salt: 'a test' },
    providers: made.map(({ spec, key }) => ({ spec, key })),
    pause: async (minutes) => {
      for (const { clock } of made) await clock.advance(minutes * 60_000);
    },
    tell: () => {},
    before(lab, what, m) {
      const script = made.find((x) => x.spec.slug === lab.spec.slug)?.script;
      assert.ok(script !== undefined);
      // A try that failed may have left turns behind.
      script.script.turns.length -= script.left;
      if (what === 'raw' && status !== undefined)
        script.add(
          ...asksFake(lab.spec.wire, m).map(() => ({
            events: [{ error: { code: 'provider_error' as const, status } }],
          })),
        );
      else if (what === 'raw') {
        const usual = asksFake(lab.spec.wire, m);
        const ids = asks(lab.spec.wire, m.capabilities.includes('reasoning')).map((a) => a.id);
        script.add(...usual.map((turn, i) => o.raw?.(ids[i] ?? '') ?? turn));
      } else if (what !== 'cache' && o.turns?.[what.id] !== undefined)
        script.add(...(o.turns[what.id] ?? []));
      else if (what === 'cache') script.add(...cacheFake(m, 2));
      else if (what.id === o.spoil) script.add({ events: [{ text: 'nonsense' }, { stop: 'end' }] });
      else script.add(...what.fake(m));
    },
  });
  const want = { providers: made.map((x) => x.spec), parts, roles, quietMinutes: [4, 10] };
  return {
    ...{ reports, ledger, complete: (r = reports) => passed(r, want) },
    ...{
      servers: made.map((x) => x.server),
      scripts: made.map((x) => x.script),
      keys: made.map((x) => x.key),
    },
  };
}
/** The same for one provider. */
async function single(t: TestContext, wire: Wire, o: Probe) {
  const { reports, servers, scripts, keys, ...rest } = await probe(t, [wire], o);
  const [report, server, script, key] = [reports[0], servers[0], scripts[0], keys[0]];
  assert.ok(report && server && script && key);
  return { ...rest, report, server, script, key };
}

for (const wire of WIRES) {
  test(`probe.passes: every case can pass on ${wire}, and the results hold no key`, async (t) => {
    const { report, server, ledger, script, key, complete } = await single(t, wire, {
      parts: ['contract', 'study', 'cache'],
    });
    assert.equal(complete(), true, table([report]));
    assert.equal(script.left, 0);
    const ids = report.rows.map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ['B01', 'B05', 'H01', 'H02', 'O01', 'O04', 'K01', 'K02', 'S01'])
      assert.ok(ids.includes(id));
    assert.equal(ledger.requests, server.calls().length);
    // Search at the provider is another lane's call, and the report says so.
    assert.equal(report.rows.find((x) => x.id === 'O03')?.result, 'pending');
    const cache = report.cache;
    assert.ok(cache !== undefined && 'shares' in cache);
    assert.equal(cache.verdict, 'pass');
    // Four quiet minutes keep the fake's cache, ten do not.
    assert.ok((cache.quiet['4 minutes'] ?? 0) > 0.7);
    assert.equal(cache.quiet['10 minutes'], 0);
    assert.ok(!JSON.stringify(report).includes(key));
  });
}

test('probe.fails: a case that never passes is tried three times and fails the run', async (t) => {
  const { report, complete } = await single(t, 'openai', { parts: ['contract'], spoil: 'B02' });
  const row = report.rows.find((r) => r.id === 'B02');
  assert.deepEqual([row?.result, row?.tries], ['fail', ['fail', 'fail', 'fail']]);
  assert.equal(report.rows.filter((r) => r.result === 'fail').length, 1, table([report]));
  assert.equal(complete(), false);
});

test('probe.cap: at the cap nothing more is sent, and what was not run is told', async (t) => {
  const { report, server, ledger, complete } = await single(t, 'openai', {
    parts: ['contract'],
    capMicro: 60_000,
  });
  assert.equal(ledger.full, true);
  assert.ok(ledger.spentMicro <= 60_000);
  assert.equal(ledger.requests, server.calls().length);
  assert.ok(report.rows.some((r) => r.result === 'not run'));
  assert.equal(complete(), false);
});

test('ledger.cap: the worst cost of what is under way counts, and a ticket is settled once', () => {
  const told: string[] = [];
  const ledger = new Ledger({ capMicro: 100, warnMicro: 80, warn: (w) => told.push(w) });
  const first = ledger.reserve(60);
  assert.throws(() => ledger.reserve(Number.NaN), codeIs('price_unknown'));
  ledger.settle(first, 10);
  const second = ledger.reserve(90);
  ledger.settle(second, 75);
  assert.equal(told.length, 1);
  const third = ledger.reserve(10);
  assert.throws(() => ledger.reserve(6), codeIs('out_of_budget'));
  // Once it has refused, it is closed, also for what would fit.
  ledger.settle(third, 0);
  assert.throws(() => ledger.reserve(1), codeIs('out_of_budget'));

  // A ticket that is settled twice says that the count is wrong, so nothing more is sent, though there is room.
  const twice = new Ledger({ capMicro: 100, warnMicro: 80, warn: () => {} });
  const only = twice.reserve(10);
  twice.settle(only, 10);
  assert.throws(() => twice.settle(only, 10), /was settled before/);
  assert.equal(twice.spentMicro, 10);
  assert.throws(() => twice.reserve(1), codeIs('out_of_budget'));
});

test('probe.together: four providers under four names run at the same time, each on its own daemon', async (t) => {
  const { reports, servers, scripts, complete } = await probe(t, WIRES, {
    parts: ['contract', 'study', 'cache'],
  });
  assert.deepEqual(
    reports.map((r) => r.trouble),
    WIRES.map(() => undefined),
  );
  assert.equal(complete(), true, table(reports));
  for (const [i, wire] of WIRES.entries()) {
    assert.ok(reports[i]?.rows.every((r) => r.provider === `fake-${wire.replace('_', '-')}`));
    assert.equal(scripts[i]?.left, 0);
    assert.ok((servers[i]?.calls().length ?? 0) > 20);
  }
});

test('probe.evidence: a row that is missing, was not run or was not sent fails the run', async (t) => {
  const { report, complete } = await single(t, 'openai', { parts: ['contract', 'study', 'cache'] });
  assert.equal(complete(), true);
  const without = (id: string): ProviderReport => ({
    ...report,
    rows: report.rows.filter((r) => r.id !== id),
  });
  for (const id of ['B01', 'O04', 'H02', 'K01', 'O03']) assert.equal(complete([without(id)]), false, id);
  const changed = (id: string, result: ProviderReport['rows'][number]['result']): ProviderReport => ({
    ...report,
    rows: report.rows.map((r) => (r.id === id ? { ...r, result } : r)),
  });
  assert.equal(complete([changed('K01', 'not run')]), false);
  assert.equal(complete([changed('B01', 'pending')]), false);
  assert.equal(complete([changed('B01', 'unsupported')]), false);
  assert.equal(complete([]), false);
  const noCache = structuredClone(report);
  delete noCache.cache;
  assert.equal(complete([noCache]), false);
  assert.equal(complete([{ ...report, models: {}, offered: { key: true, roles: {} } }]), false);
  const row = (id: string, o: Partial<ProviderReport['rows'][number]>): ProviderReport => ({
    ...report,
    rows: report.rows.map((r) => (r.id === id ? { ...r, ...o } : r)),
  });
  // The model has pictures, so nobody may say that it reads none.
  assert.equal(complete([row('O01', { result: 'unsupported', tries: [], sent: 0 })]), false);
  assert.equal(complete([row('B01', { sent: 0 })]), false);
  assert.equal(complete([row('B01', { model: 'another' })]), false);
  // The cap comes before the study: what could not be sent is no evidence.
  const poor = await single(t, 'openai', { parts: ['study'], capMicro: 9_000 });
  assert.notEqual(poor.report.rows.find((r) => r.id === 'K01')?.result, 'recorded');
  assert.equal(poor.complete(), false);
});

test('probe.incomplete: an outage, a limit and silence are no evidence, whatever else went well', async (t) => {
  const busy = { events: [{ error: { code: 'provider_quota' as const } }] };
  const rows = (r: ProviderReport, id: string): unknown[] =>
    r.rows.filter((x) => x.id === id).map((x) => x.result);
  const down = await single(t, 'openai', { parts: ['study'], status: 503 });
  assert.deepEqual([rows(down.report, 'K01'), down.complete()], [['incomplete'], false]);
  // The first call of the study hits a limit, and none of the others leaves.
  const spent = await single(t, 'openai', { parts: ['study'], turns: { K02: [busy] } });
  assert.deepEqual([rows(spent.report, 'K02'), spent.complete()], [['incomplete'], false]);
  const away = await single(t, 'openai', { parts: ['contract'], turns: { B01: [busy] } });
  assert.deepEqual([rows(away.report, 'B01'), away.complete()], [['incomplete'], false]);
  // A refusal of the control itself is what the study wants to know, but not of a request without one.
  const never = await single(t, 'openai', { parts: ['study'], status: 400 });
  assert.deepEqual([rows(never.report, 'K01'), never.complete()], [['incomplete'], false]);
});

const EMPTY: Turn = { events: [{ stop: 'end' }] };
const BLANK: Turn = { events: [{ text: ' \n' }, { stop: 'end' }] };
const resultOf = (r: ProviderReport, id: string) => r.rows.find((x) => x.id === id)?.result;

test('probe.empty: an answer with nothing in it is no evidence, on any format', async (t) => {
  for (const wire of WIRES)
    for (const turn of [EMPTY, BLANK]) {
      const all = Array.from({ length: 10 }, () => turn);
      const parts: Part[] = ['study'];
      const { report, complete } = await single(t, wire, { parts, raw: () => turn, turns: { K02: all } });
      assert.deepEqual(
        [resultOf(report, 'K01'), resultOf(report, 'K02')],
        ['incomplete', 'incomplete'],
        wire,
      );
      assert.equal(complete(), false);
    }
  // One empty answer among good ones is enough, also where the history was changed.
  const step = (n: number): Turn => ({
    events: [{ think: 'so' }, { tool_call: { name: 'step', args: { n } } }, { stop: 'tool_calls' }],
  });
  const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
  const H02 = [step(1), step(2), step(3), says('finished'), says('ready'), EMPTY, EMPTY];
  const { report, complete } = await single(t, 'openai', { parts: ['study'], turns: { H02 } });
  assert.deepEqual([resultOf(report, 'H02'), complete()], ['incomplete', false]);
});

test('probe.controls: each control shows its own effect, or is refused by its name', async (t) => {
  const refused = (message: string): Turn => ({ events: [{ error: { code: 'invalid_argument', message } }] });
  const run = (raw: (id: string) => Turn | undefined) => single(t, 'openai', { parts: ['study'], raw });
  const words: Record<string, string> = {
    ...{ temperature: "Unsupported parameter: 'temperature' is not supported with this model." },
    ...{ 'choice.any.thinking': 'tool_choice may not force a tool while reasoning is on.' },
    ...{ 'thinking.off': "Unsupported value: 'reasoning.effort' does not support 'none'." },
  };
  const good = await run((id) => (words[id] === undefined ? undefined : refused(words[id])));
  assert.deepEqual([resultOf(good.report, 'K01'), good.complete()], ['recorded', true]);
  // What the vendor wrote is read and not kept.
  assert.ok(!JSON.stringify(good.report).includes('Unsupported'));
  // The plain request answers and all the others are refused without a word about the control.
  const vague = await run((id) => (id === 'choice.auto' ? undefined : refused('Invalid value.')));
  assert.deepEqual([resultOf(vague.report, 'K01'), vague.complete()], ['incomplete', false]);
  // A forced choice that calls nothing shows nothing, and so does a forbidden one that calls.
  const text: Turn = { events: [{ text: 'ready' }, { stop: 'end' }] };
  const call: Turn = {
    events: [{ tool_call: { name: 'lookup', args: { key: 'a' } } }, { stop: 'tool_calls' }],
  };
  for (const [id, turn] of [
    ['choice.named', text],
    ['choice.any', text],
    ['choice.none', call],
  ] as const) {
    const { report, complete } = await run((x) => (x === id ? turn : undefined));
    assert.deepEqual([resultOf(report, 'K01'), complete()], ['incomplete', false], id);
  }
});

test('probe.refusals: a clear refusal of the control counts, and one of other words is shown and not guessed at', async (t) => {
  const refused = (message: string): Turn => ({ events: [{ error: { code: 'invalid_argument', message } }] });
  const run = async (id: string, message: string) => {
    const raw = (x: string): Turn | undefined => (x === id ? refused(message) : undefined);
    const { report, complete, key } = await single(t, 'openai', { parts: ['study'], raw });
    const seen = String(report.rows.find((x) => x.id === 'K01')?.seen?.[id]);
    return { seen, result: resultOf(report, 'K01'), done: complete(), key };
  };
  for (const [id, message] of [
    ['choice.any', 'This model does not support mandatory tool use.'],
    ['choice.named', 'You cannot require a function call on this model.'],
    ['choice.any', 'Forced tools are unsupported.'],
    ['choice.any', 'Required tool calls are not available with this model.'],
    ['choice.none', "Unsupported value: 'tool_choice' does not support 'none' with this model."],
    ['temperature', '`temperature` is deprecated for this model.'],
  ] as const) {
    const { seen, result, done } = await run(id, message);
    assert.match(seen, /^refused: 400 .*, names the control$/, message);
    assert.deepEqual([result, done], ['recorded', true], message);
  }
  for (const [id, message] of [
    ['choice.any', 'Invalid value.'],
    ['choice.any', 'This model does not support tools.'],
    ['choice.any', "Missing required parameter: 'tools[0].function.name'."],
    ['choice.any', 'This model is not available. See the page on tool_choice.'],
    ['choice.any', 'The request was not understood, names the control'],
    ['temperature', 'You cannot require a function call on this model.'],
  ] as const) {
    const { seen, result, done } = await run(id, message);
    assert.ok(seen.includes('unknown, look at it') && seen.includes(message), seen);
    assert.deepEqual([result, done], ['incomplete', false], message);
  }
  // The words are the vendor's: they stay short, on one line, and without anything that could be a key.
  const long = `Odd\nrequest ${'k'.repeat(48)} ${'and so on '.repeat(60)}`;
  const { seen } = await run('choice.any', long);
  assert.ok(seen.includes('Odd request') && !seen.includes('kkkk') && !seen.includes('\n'), seen);
  assert.ok(seen.length < 400);
});

test('probe.subcases: the release looks at what each case saw, and not only at the word beside it', async (t) => {
  const { report, complete } = await single(t, 'openai', { parts: ['study'] });
  assert.equal(complete(), true);
  type Row = ProviderReport['rows'][number];
  const said = (id: string, change: (x: Row) => Partial<Row>): boolean =>
    complete([{ ...report, rows: report.rows.map((x) => (x.id === id ? { ...x, ...change(x) } : x)) }]);
  const see = (id: string, seen: Record<string, string | number>): boolean =>
    said(id, (x) => ({ seen: { ...x.seen, ...seen } }));
  const without = (id: string, key: string): boolean =>
    said(id, (x) => ({ seen: Object.fromEntries(Object.entries(x.seen ?? {}).filter(([k]) => k !== key)) }));
  assert.equal(
    said('K01', (x) => ({ sent: 1, seen: { 'choice.auto': x.seen?.['choice.auto'] ?? '' } })),
    false,
  );
  assert.equal(
    said('K01', () => ({ sent: 1 })),
    false,
  );
  assert.equal(
    said('K01', () => ({ seen: { 'choice.auto': 'refused: 503 server_error' } })),
    false,
  );
  assert.equal(see('K01', { temperature: 'refused: 503 server_error' }), false);
  assert.equal(see('K01', { 'choice.named': 'accepted, answered' }), false);
  for (const id of ['K01', 'K02', 'H02']) {
    assert.equal(
      said(id, () => ({ seen: {} })),
      false,
      id,
    );
    assert.equal(
      said(id, () => ({ sent: 1 })),
      false,
      id,
    );
    for (const key of Object.keys(report.rows.find((x) => x.id === id)?.seen ?? {}))
      assert.equal(without(id, key), false, `${id} ${key}`);
  }
  assert.equal(see('K02', { low: 'end, 0 output tokens' }), false);
  assert.equal(see('H02', { afterEdit: 'provider_capacity' }), false);
});

test('probe.unsupported: a case counts as unsupported only where the chosen models lack what it needs', async (t) => {
  const { report, complete } = await single(t, 'openai', {
    parts: ['contract'],
    capabilities: ['reasoning'],
  });
  const row = report.rows.find((r) => r.id === 'O01');
  assert.deepEqual([row?.result, row?.sent, complete()], ['unsupported', 0, true]);
});

test('probe.cache_unknown: a provider that states no cached tokens is unknown on any format, if the study is whole', async (t) => {
  for (const wire of WIRES) {
    const { report, complete } = await single(t, wire, { parts: ['cache'] });
    const { cache } = report;
    assert.ok(cache !== undefined && 'shares' in cache);
    const silent = {
      ...{ ...cache, verdict: 'unknown' as const, shares: cache.shares.map(() => null) },
      ...{ changed: [null, null], quiet: { '4 minutes': null, '10 minutes': null } },
    };
    const said = (c: typeof silent) => complete([{ ...report, cache: c }]);
    assert.equal(said(silent), true, wire);
    assert.equal(said({ ...silent, shares: silent.shares.slice(1) }), false);
    assert.equal(said({ ...silent, changed: [null] }), false);
    assert.equal(said({ ...silent, quiet: {} as never }), false);
    assert.equal(said({ ...silent, prefixTokens: 0 }), false);
    assert.equal(said({ ...silent, shares: silent.shares.map(() => 0) } as never), false);
  }
});

test('probe.words: what is told of an error is ours, and never what a model or a library said', () => {
  const thrown = (run: () => void): string => {
    try {
      run();
    } catch (e) {
      return words(e);
    }
    return 'nothing';
  };
  assert.equal(
    thrown(() => assert.match('the secret answer', /x/)),
    'the answer was not the expected one',
  );
  assert.equal(
    thrown(() => assert.ok(false, 'fewer than two pieces')),
    'fewer than two pieces',
  );
  assert.equal(
    thrown(() => {
      JSON.parse('secret');
    }),
    'an unexpected error (SyntaxError)',
  );
});

/** What `lab.ts` holds for the frame of a request, beside its bytes. */
const FRAME_BYTES = 8192;

test('probe.ratio: a request of the product is held at a token a byte, and a raw one at what its model was seen to count', async (t) => {
  const { ledger, server, report } = await single(t, 'openai', { parts: ['contract', 'study'] });
  assert.ok(ledger.requests > 0);
  const bodies = server.calls().map((c) => Buffer.byteLength(c.body));
  assert.equal(ledger.holds.length, bodies.length);
  // 1,000 tokens of output at 10 dollars, and input at twice its 2 dollars, as it may be written to a cache.
  const perByte = (n: number, frame = 0): number =>
    ((ledger.holds.at(n) ?? 0) - 10_000 - 2) / 4 / ((bodies.at(n) ?? 1) + frame);
  // Also once the model was seen to count less, as the next answer may hold anything.
  for (const n of [0, 1])
    assert.ok(Math.abs(perByte(n, FRAME_BYTES) - 1) < 0.01, `${n}: ${perByte(n, FRAME_BYTES)}`);
  // The last ones are those that the product never sends.
  const highest = report.tokensPerByte?.highest ?? 0;
  assert.ok(Math.abs(perByte(-1) - highest) < 0.01, `${perByte(-1)} and not ${highest}`);
});

test('probe.refused_raw: a raw request that is refused costs what was held, as nobody calls it free', async (t) => {
  const { ledger } = await single(t, 'openai', { parts: ['study'], status: 502, roles: ['background'] });
  const raw = ledger.holds.slice(-asksFake('openai', { capabilities: ['reasoning'] } as ModelInfo).length);
  assert.ok(ledger.spentMicro >= raw.reduce((a, b) => a + b, 0));
});

test('probe.at_the_door: refusals taken as free are counted apart, and still count towards the cap', async (t) => {
  const { ledger } = await single(t, 'openai', { parts: ['study'], status: 429 });
  const n = asksFake('openai', { capabilities: ['reasoning'] } as ModelInfo).length;
  const sum = ledger.holds.slice(-n).reduce((a, b) => a + b, 0);
  assert.deepEqual([ledger.assumedFree, ledger.assumedFreeMicro], [n, sum]);
  const small = new Ledger({ capMicro: 100, warnMicro: 80, warn: () => {} });
  small.settle(small.reserve(60), 0, 60);
  assert.equal(small.spentMicro, 0);
  assert.throws(() => small.reserve(50), codeIs('out_of_budget'));
});

test('cache.verdict: zero is a count, a missing count is unknown, and the gate looks at unrounded shares', () => {
  const ten = (v: number | null): (number | null)[] => Array.from({ length: 10 }, () => v);
  assert.equal(verdictOf(ten(0)), 'fail');
  assert.equal(verdictOf(ten(null)), 'unknown');
  assert.equal(verdictOf(ten(6996 / 10_000)), 'fail');
  assert.equal(verdictOf(ten(0.7)), 'pass');
  // The first two turns fill the cache. A vendor that states a count once states it always; a gap is a zero.
  assert.equal(verdictOf([null, 0, ...ten(0.9).slice(2)]), 'pass');
  assert.equal(verdictOf([null, 0.9, null, ...ten(0.9).slice(3)]), 'fail');
});
