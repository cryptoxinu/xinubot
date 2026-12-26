import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createLogger } from '../../src/log.ts';
import type { Bill, ModelClient, ModelEvent, ModelRequest } from '../../src/models/types.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { systemClock } from '../../src/clock.ts';
import { rebuilt } from '../../src/try/asked.ts';
import { Asker } from '../../src/try/asker.ts';
import { Door, LIMIT_MICRO } from '../../src/try/door.ts';

const REF = { provider: 'fake', model: 'main' };
const bill = (costMicro: number): Bill => ({
  ...{ usage: { input: 1, cachedRead: 0, cacheWrite: 0, output: 1, units: {} }, costMicro, estimated: false },
});
const gate = { ratio: () => null, before: () => Promise.resolve('1'), after: () => Promise.resolve() };
const asks = (o: Partial<ModelRequest> = {}): ModelRequest => ({
  ...{ threadId: 'thr_1', chain: [REF], tools: [], system: [], maxOutputTokens: 100, cacheTtl: 'short' },
  policy: { spaces: ['personal'], dataClass: 'personal', private: false },
  messages: [{ role: 'user', content: [{ type: 'text', text: 'How far is Lisbon?' }] }],
  ...{ attempts: gate, ...o },
});

interface Seen {
  asked: ModelRequest[];
  spent: number;
  shut: string | null;
}
/** A door whose models answer with `turn`, and the try-out's side of it. */
async function door(
  t: TestContext,
  turn: (req: ModelRequest) => AsyncGenerator<ModelEvent>,
): Promise<{ seen: Seen; ask: (o?: Partial<ModelRequest>) => Promise<ModelEvent[]> }> {
  const folder = mkdtempSync(join(tmpdir(), 'xd-'));
  const seen: Seen = { asked: [], spent: 0, shut: null };
  const client: ModelClient = {
    catalogue: () => Promise.resolve([]),
    stream(req) {
      seen.asked.push(req);
      return turn(req);
    },
  };
  const log = createLogger({ write: () => undefined, clock: systemClock, redactor: new PatternRedactor() });
  const path = join(folder, 'model.sock');
  const d = new Door({
    ...{ path, clock: systemClock, log: () => log, client: () => client, shut: () => seen.shut },
    spent: { read: () => seen.spent, write: (micro) => void (seen.spent = micro) },
  });
  await d.listen();
  t.after(() => {
    d.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const asker = new Asker({ path, models: () => Promise.resolve([]) });
  return {
    seen,
    async ask(o) {
      const events: ModelEvent[] = [];
      for await (const e of asker.stream(asks(o), new AbortController().signal)) events.push(e);
      return events;
    },
  };
}
/** An answer that costs so much. It comes once so many questions have asked for their part of the limit. */
const costs = (micro: number, atOnce = 1) => {
  let decided = 0;
  const { promise: all, resolve } = Promise.withResolvers<undefined>();
  const isDecided = (): void => {
    decided += 1;
    if (decided === atOnce) resolve(undefined);
  };
  return async function* (req: ModelRequest): AsyncGenerator<ModelEvent> {
    const at = { ref: REF, attempt: 1, requestBytes: 1, worstCaseMicro: micro, priceVersion: 1 };
    let ticket: string;
    try {
      ticket = await req.attempts.before(at);
      isDecided();
    } catch (e) {
      isDecided();
      yield {
        ...{ type: 'error', code: 'out_of_budget', retryable: false, hadOutput: false },
        detail: (e as Error).message,
      };
      return;
    }
    await all;
    yield { type: 'text', index: 0, text: 'Far.', done: true };
    yield { type: 'opaque', block: { type: 'text', text: 'what only the maker reads' } };
    yield { type: 'usage', ref: REF, ...bill(micro) };
    await req.attempts.after(ticket, bill(micro));
    yield { type: 'stop', ref: REF, reason: 'end' };
  };
};

test('try.door: a question goes on as text and our own tools alone, whatever the try-out sent', () => {
  const given = {
    ...asks(),
    baseUrl: 'https://elsewhere.example',
    policy: { spaces: ['personal'], dataClass: 'personal', more: 'x' },
    tools: [
      { name: 'recall', description: 'Remembers', parameters: { type: 'object' }, extra: 1 },
      { name: 'web_search', description: '', parameters: {}, vendorTool: { type: 'web_search' } },
    ],
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Look', secret: 'x' },
          { type: 'image', mime: 'image/png', data: 'AAAA' },
          { type: 'provider_state', provider: 'fake', data: { sealed: 'x' } },
        ],
      },
    ],
  };
  const q = rebuilt(JSON.parse(JSON.stringify(given)));
  assert.deepEqual(q.tools, [{ name: 'recall', description: 'Remembers', parameters: { type: 'object' } }]);
  assert.deepEqual(q.messages, [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Look' },
        { type: 'text', text: '[A picture. A try-out does not send it.]' },
      ],
    },
  ]);
  // It did not say that this is for everybody.
  assert.deepEqual(q.policy, { spaces: ['personal'], dataClass: 'personal', private: true });
  assert.deepEqual(
    Object.keys(q).sort(),
    ['threadId', 'chain', 'policy', 'tools', 'system', 'messages', 'maxOutputTokens', 'cacheTtl'].sort(),
  );
  for (const bad of [
    null,
    [],
    { ...given, messages: 'x' },
    { ...given, chain: [{}] },
    { ...given, effort: 'all' },
  ])
    assert.throws(() => rebuilt(bad), /no right/);
  assert.throws(() => rebuilt({ ...given, messages: [{ role: 'system', content: [] }] }), /no right message/);
});

test('try.door: an answer comes back without what only its maker reads, and 1 dollar is all there is', async (t) => {
  const { seen, ask } = await door(t, costs(LIMIT_MICRO / 2));
  const first = await ask();
  assert.deepEqual(
    first.map((e) => e.type),
    ['text', 'usage', 'stop'],
  );
  assert.equal(seen.spent, LIMIT_MICRO / 2);
  await ask();
  assert.equal(seen.spent, LIMIT_MICRO);
  const [last] = await ask();
  assert.ok(last?.type === 'error' && last.code === 'out_of_budget', JSON.stringify(last));
  assert.equal(seen.spent, LIMIT_MICRO);
});

test('try.door: what is under way counts, so two questions at once do not go over the limit', async (t) => {
  const { seen, ask } = await door(t, costs(LIMIT_MICRO * 0.6, 2));
  const both = await Promise.all([ask(), ask()]);
  assert.equal(both.filter((events) => events.at(-1)?.type === 'stop').length, 1);
  assert.equal(seen.spent, LIMIT_MICRO * 0.6);
});

test('try.door: without a model nobody is asked, and the bot hears why', async (t) => {
  const { seen, ask } = await door(t, costs(1));
  seen.shut = 'this try-out runs without a model';
  const [said] = await ask();
  assert.ok(said?.type === 'error' && said.detail === seen.shut);
  assert.equal(seen.asked.length, 0);
});

test('try.door: a door that is gone is an answer too, and no question hangs', async () => {
  const asker = new Asker({ path: '/nowhere/model.sock', models: () => Promise.resolve([]) });
  const events: ModelEvent[] = [];
  for await (const e of asker.stream(asks(), new AbortController().signal)) events.push(e);
  assert.deepEqual(
    events.map((e) => e.type),
    ['error'],
  );
});
