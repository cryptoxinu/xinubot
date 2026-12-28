import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { standingOf } from '../../src/memory/now.ts';
import { resolveInputs } from '../../src/tasks/inputs/resolve.ts';
import { type Settles, isOver, item, row } from '../support/capture-lab.ts';
import { FakeLedger } from '../support/fake-ledger.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { enrol, newSigner } from '../support/signer.ts';
import { DEVICE } from '../support/temp-store.ts';

/** What comes back when the owner has something forgotten, in the database as it is and in an older copy of it. */

const settled: Settles = (_, words) => isOver(words);
const WHERE = 'Where do I live?';
const MAYBE = /not settled: it may have changed or be over\. Never tell it as certain.*\| "Porto" \|/;
const lives = (city: string, before?: string): JsonObject =>
  item({ predicate: 'lives_in', value: city, ...(before === undefined ? {} : { updates: row(before) }) });

interface Lab {
  x: MemoryTest;
  ledger: FakeLedger;
  /** The rows that say this and that the memory sheet still gives, forgotten ones aside. */
  inSheet(value: string): Promise<string[]>;
  /** The one that is in force, or the last of them. */
  idOf(value: string): string;
  goes(how: 'forget' | 'purge', value: string): Promise<{ tombstoneId?: string }>;
  asked(bot?: string): Promise<string>;
  replay(): Promise<void>;
}
let op = 0;
/** "I live in Porto", and then words that a model takes for the end of it. */
async function lab(t: TestContext): Promise<Lab> {
  const ledger = new FakeLedger();
  const x = await memoryStart(t, { extend: ledger.extend });
  x.writer = (said) => [
    ...(said.includes('I live in Porto') ? [lives('Porto')] : []),
    ...(said.includes('live in Bonn') ? [lives('Bonn', 'Porto')] : []),
    ...(said.includes('live in Leeds') ? [lives('Leeds', 'Bonn')] : []),
    ...(said.includes('might live in Porto') ? [{ ...lives('Porto'), stance: 'guessed' }] : []),
  ];
  x.settles = settled;
  await x.tell(x.chat(), 'I live in Porto.');
  await x.tell(x.chat(), 'My sister thinks I live in Bonn.');
  const idOf = (value: string): string => {
    const all = x.rows(`value = '${value}'`);
    return (all.find((r) => !r.over) ?? all.at(-1))?.id ?? assert.fail(`no row "${value}"`);
  };
  return {
    ...{ x, ledger, idOf },
    async inSheet(value) {
      const page = await x.route('GET /memory/search', {}, {}, { query: { space: 'work' } });
      return (page as { items: JsonObject[] }).items
        .filter((i) => i['value'] === value && i['forgotten'] !== true)
        .map((i) => {
          const ref = i['ref'];
          assert.ok(typeof ref === 'string');
          return ref;
        });
    },
    async goes(how, value) {
      const refs = [idOf(value)];
      if (how === 'forget')
        return x.route('POST /memory/forget', {}, { clientOpId: `copy-${++op}`, refs, reason: '' });
      const p = x.port('purger');
      const gathered = await p.gather(refs);
      await p.written(x.tx((tx) => p.begin(tx, gathered, false)));
      await p.idle();
      return {};
    },
    async asked(bot = 'primary') {
      await x.tell(x.chat({ bot }), WHERE);
      return x.recalled();
    },
    async replay() {
      for (const line of [...ledger.lines]) await x.port('purger').reapply(line);
    },
  };
}

for (const how of ['forget', 'purge'] as const) {
  test(`copy.gone_${how}: what came back and is then gone too stays gone, here and in an older copy`, async (t) => {
    const s = await lab(t);
    const older = s.x.copy();
    await s.goes('forget', 'Bonn');
    assert.match(await s.asked(), /"Porto"/);
    await s.goes(how, 'Porto');
    assert.doesNotMatch(await s.asked(), /Porto/);
    // The row from before its end says the same, and goes with it.
    assert.deepEqual(await s.inSheet('Porto'), []);

    await older();
    await s.replay();
    assert.doesNotMatch(await s.asked(), /Porto|Bonn/);
    assert.deepEqual([await s.inSheet('Porto'), await s.inSheet('Bonn')], [[], []]);
  });

  test(`copy.back_${how}: when the words that ended it go, a value holds again, and never as certain`, async (t) => {
    const s = await lab(t);
    const older = s.x.copy();
    await s.goes(how, 'Bonn');
    const check = async (about: string): Promise<void> => {
      const block = await s.asked();
      assert.match(block, MAYBE, about);
      assert.doesNotMatch(block, /Bonn/, about);
    };
    await check('here');
    await older();
    assert.match(await s.asked(), /"Bonn"/);
    await s.replay();
    await check('in the older copy');
    // A start changes nothing about it.
    await s.x.crash();
    await check('after a start');
    // The owner says it again, and then it is as certain as any other.
    await s.x.tell(s.x.chat(), 'I live in Porto.');
    const block = await s.asked();
    assert.match(block, /\| "Porto" \|/);
    assert.doesNotMatch(block, /not settled|Bonn/);
  });
}

test('copy.doubt_stays: the doubt outlives an undo and a second forgetting', async (t) => {
  const s = await lab(t);
  const { tombstoneId = '' } = await s.goes('forget', 'Bonn');
  await s.x.route('POST /memory/forget', {}, { clientOpId: `copy-${++op}`, undo: tombstoneId });
  const both = await s.asked();
  for (const city of ['"Porto"', '"Bonn"']) assert.ok(both.includes(city), both);
  await s.goes('forget', 'Bonn');
  assert.match(await s.asked(), MAYBE);
});

test('copy.sheet: the row restored by a forget is unsure on the sheet', async (t) => {
  const s = await lab(t);
  await s.goes('forget', 'Bonn');
  const page = await s.x.route('GET /memory/search', {}, {}, { query: { space: 'work' } });
  const current = (page as { items: JsonObject[] }).items.find((i) => i['ref'] === s.idOf('Porto'));
  assert.equal(current?.['unsure'], true);
});

test('copy.chain: after a purge the owner can forget the restored middle value too', async (t) => {
  const s = await lab(t);
  await s.x.tell(s.x.chat(), 'I live in Leeds.');
  const current = () => s.x.rows('valid_to IS NULL').map((r) => r.value);
  assert.deepEqual(current(), ['Leeds']);
  const older = s.x.copy();
  await s.goes('purge', 'Leeds');
  assert.deepEqual(s.x.rows("value = 'Leeds'"), []);
  assert.deepEqual(current(), ['Bonn']);
  await s.goes('forget', 'Bonn');
  const check = async (): Promise<void> => {
    const block = await s.asked();
    assert.match(block, MAYBE);
    assert.doesNotMatch(block, /Leeds|Bonn/);
    assert.deepEqual(s.x.rows("value = 'Leeds'"), []);
    assert.deepEqual(await s.inSheet('Bonn'), []);
  };
  await check();
  await older();
  await s.replay();
  await check();
});

test('copy.guess: a guess leaves a restored value in doubt for recall and a task', async (t) => {
  const s = await lab(t);
  await s.goes('forget', 'Bonn');
  s.x.tx((tx) => enrol(tx, newSigner(DEVICE), { at: s.x.clock.now() }));
  const thread = s.x.chat();
  const home = async (threadId: string) => {
    await s.x.tell(threadId, 'Local news, please.');
    return s.x.store.readTx((r) => {
      const latest = r
        .prepare("SELECT run_id FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY n DESC LIMIT 1")
        .get([threadId]);
      const runId = latest?.['run_id'];
      assert.ok(typeof runId === 'string');
      return resolveInputs(
        r,
        { title: 'Local news', inputs: [{ name: 'lives in', type: 'place', required: true }] },
        { bot: 'primary', space: 'work', threadId, runId, at: s.x.clock.now() },
      );
    });
  };
  const input = { name: 'lives in', value: 'Porto', from: 'memory' };
  const open = { inputs: [{ ...input, isOpen: true }], missing: [] };
  assert.deepEqual(await home(thread), open);
  await s.x.tell(thread, 'I might live in Porto.');
  assert.deepEqual(await home(thread), open);
  assert.match(await s.asked(), MAYBE);
  await s.x.tell(s.x.chat(), 'I live in Porto.');
  assert.deepEqual(await home(s.x.chat()), { inputs: [input], missing: [] });
});

test('copy.standing: even a single surviving value can be in doubt for a task', async (t) => {
  const s = await lab(t);
  const current = () =>
    s.x.store.readTx((r) =>
      standingOf(r, { subject: 'owner', key: 'lives_in', today: null }).map(({ f, isOpen }) => [
        f.value,
        isOpen,
      ]),
    );
  await s.goes('purge', 'Bonn');
  assert.deepEqual(current(), [['Porto', true]]);
  await s.x.tell(s.x.chat(), 'I live in Porto.');
  assert.deepEqual(current(), [['Porto', false]]);
});

for (const first of ['Bonn', 'Leeds']) {
  test(`copy.two_purges: removing ${first} first restores Porto here and on replay`, async (t) => {
    const s = await lab(t);
    await s.x.tell(s.x.chat(), 'I live in Leeds.');
    const older = s.x.copy();
    const other = first === 'Bonn' ? 'Leeds' : 'Bonn';
    await s.goes('purge', first);
    assert.deepEqual(
      s.x.rows('valid_to IS NULL').map((r) => r.value),
      [other],
    );
    await s.goes('purge', other);
    const check = async (): Promise<void> => {
      assert.deepEqual(s.x.rows("value IN ('Leeds', 'Bonn')"), []);
      const block = await s.asked();
      assert.match(block, MAYBE);
      assert.doesNotMatch(block, /Leeds|Bonn/);
      const current = s.x.rows('valid_to IS NULL');
      assert.deepEqual(
        current.map((r) => r.value),
        ['Porto'],
      );
      assert.ok((await s.inSheet('Porto')).includes(s.idOf('Porto')));
    };
    await check();
    await older();
    await s.replay();
    await check();
  });
}
