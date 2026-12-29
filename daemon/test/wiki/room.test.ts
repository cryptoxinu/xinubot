import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Budget, Refusal } from '../../src/engine/types.ts';
import type { Bill, ModelClient, ModelRequest } from '../../src/models/types.ts';
import { type NightReport, night } from '../../src/wiki/night.ts';
import { link, putSource } from '../../src/wiki/rows.ts';
import { insertPage } from '../../src/wiki/start.ts';
import { signed } from '../support/engine-start.ts';
import { says } from '../support/loop-lab.ts';
import { memoryStart } from '../support/memory-start.ts';
import { NO_LABELS } from '../support/temp-store.ts';

// What one night has room for: a request that costs more than what is left of its share is made smaller, or its page waits.

const DAY = 24 * 60 * 60_000;
const REF = { provider: 'fake', model: 'main' };
const NOTHING_NEW = '{"add":[],"drop":[]}';

/** The night by itself, with a model whose price the test sets, and pages with one text each. */
async function nightLab(t: TestContext, o: { price: (words: string, bytes: number) => number }) {
  const x = await memoryStart(t);
  await x.tell(x.chat({ space: 'work' }), 'Good morning.', says('Good morning.'));
  const value = { v: 1, kinds: ['mail', 'added', 'said', 'found'] };
  x.tx((tx) => {
    signed(tx, { kind: 'thing_setting', key: 'wiki.work', value, at: x.clock.now() });
  });
  const texts = new Map<string, string>();
  /** What went out, a request each. */
  const sent: string[] = [];
  const limits: { refusal: Refusal | null } = { refusal: null };
  const stream: ModelClient['stream'] = async function* (req: ModelRequest) {
    const words = req.messages
      .flatMap((m) => m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])))
      .join('\n');
    const requestBytes = Buffer.byteLength(JSON.stringify([req.system, req.messages]));
    try {
      const ticket = await req.attempts.before({
        ...{ ref: REF, attempt: 1, requestBytes, priceVersion: 1 },
        worstCaseMicro: o.price(words, requestBytes),
      });
      await req.attempts.after(ticket, { costMicro: 10, usage: {} } as Bill);
    } catch {
      yield { type: 'error', code: 'out_of_budget', retryable: false, hadOutput: false, detail: '' };
      return;
    }
    sent.push(words);
    yield { type: 'text', index: 0, text: NOTHING_NEW, done: true };
    yield { type: 'stop', ref: REF, reason: 'end' };
  };
  let n = 0;
  const behind = {
    ratio: () => null,
    reserve: () => limits.refusal ?? { ok: true, id: `res_${String((n += 1))}` },
    settle: () => undefined,
  };
  const parts = {
    ...{ clock: x.clock, store: () => x.store, log: () => x.h.log, people: () => x.port('people') },
    ...{ feeds: () => [], newId: (k: 'wkp' | 'wks' | 'wkl') => x.e.newId(k), zone: () => 'UTC' },
    ...{ redactor: () => x.port('redactor'), client: () => ({ stream }) as unknown as ModelClient },
    allowed: () => (chain: (typeof REF)[]) => chain,
    budget: () => ({ quiet: () => behind }) as unknown as Budget,
    ...{ chain: () => Promise.resolve([REF]), conventions: () => '', now: () => x.clock.now() },
    own: (s: { id: string }) => ({ text: texts.get(s.id) ?? '' }),
  } as unknown as Parameters<typeof night>[0];
  return {
    ...{ sent, limits, clock: x.clock },
    page(title: string, text: string): string {
      const now = x.clock.now();
      return x.tx((tx) => {
        const page = insertPage({ newId: (k) => x.e.newId(k), now: () => now }, tx, 'work', {
          ...{ kind: 'project', title, aliases: [], state: 'live' },
        });
        const source = putSource(
          tx,
          'work',
          {
            ...{ kind: 'added' as const, account: null, item: `added:${title}`, ref: {}, at: now },
            ...{ byOwner: true, labels: { ...NO_LABELS, spaces: ['work'], private: true } },
          },
          { newId: (k) => x.e.newId(k), now },
        );
        texts.set(source ?? assert.fail('the source is not new'), text);
        link(tx, page, source ?? '', now);
        return page;
      });
    },
    links: () => x.store.readTx((r) => r.prepare('SELECT * FROM wiki_links').all([])),
    async night(): Promise<NightReport> {
      const all = await night(parts, ['work'], new AbortController().signal);
      return all.get('work') ?? assert.fail('the wiki is off');
    },
  };
}

test('night.room: on a dearer model less is sent at once, and a long text is read to its end in parts', async (t) => {
  // So dear that a full request is three times the share of the night.
  const x = await nightLab(t, { price: (_, bytes) => bytes * 8 });
  const lines = Array.from({ length: 900 }, (_, i) => `Line ${String(i)} of the long plan.`);
  x.page('Harbour', lines.join('\n'));
  const report = await x.night();
  assert.deepEqual([report.dear, report.long, report.held], [0, 0, undefined]);
  assert.ok(x.sent.length > 2, `${String(x.sent.length)} requests`);
  for (const line of lines) assert.equal(x.sent.filter((s) => s.includes(line)).length, 1, line);
  assert.deepEqual(
    x.links().map((l) => l['state']),
    ['done'],
  );
});

test('night.dear: a page that is too dear for any request waits, and the others are written in the same night', async (t) => {
  const x = await nightLab(t, { price: (words) => (words.includes('"Costly"') ? 10_000_000 : 1000) });
  const costly = x.page('Costly', 'The dear one.');
  await x.clock.advance(1000);
  const harbour = x.page('Harbour', 'The crane is green.');
  await x.clock.advance(1000);
  const report = await x.night();
  assert.deepEqual([report.dear, report.held], [1, undefined]);
  assert.equal(x.sent.length, 1);
  assert.match(x.sent[0] ?? '', /The crane is green\./);
  const of = (page: string) => x.links().find((l) => l['page_id'] === page);
  assert.equal(of(harbour)?.['state'], 'done');
  assert.deepEqual([of(costly)?.['state'], of(costly)?.['failures']], ['waiting', 0]);
  assert.equal(of(costly)?.['queued_at'], x.clock.now(), 'it is the first one of the next night again');
});

test('night.limit: a limit of the owner that is reached is called by its name, and not the share of the wiki', async (t) => {
  const x = await nightLab(t, { price: () => 1000 });
  const page = x.page('Harbour', 'The crane is green.');
  x.limits.refusal = { ok: false, limit: 'unattended_day', spent: 5, ceiling: 5 } as Refusal;
  const report = await x.night();
  assert.match(report.held ?? '', /^The daily limit for work without you is reached/);
  assert.deepEqual([x.sent, report.dear], [[], 0]);
  assert.equal(x.links().find((l) => l['page_id'] === page)?.['state'], 'waiting');
  x.limits.refusal = null;
  await x.clock.advance(DAY);
  await x.night();
  assert.equal(x.sent.length, 1);
});
