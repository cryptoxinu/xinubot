import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FindsAnswer, HeldBackAnswer } from '@xinu/proto';
import { mailDaemon } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const sam = { id: 'sam', email: 'sam@home.example' };
const PROMISE = 'Ich schicke dir den fertigen Plan bis morgen zu.';

test('lang.daemon: a promise in German is read once, twenty a day at most, and the rest is counted', async (t) => {
  const x = await mailDaemon(t, []);
  const { d } = x;
  const now = (): number => d.host.clock.now();
  const box = x.mails.box(sam);
  box.put({ subject: 'Lunch', text: 'It was nice. See you.', at: now() - 3 * DAY });
  await x.connect('google', sam);
  // The run that a request is counted for stands in a talk of the bot.
  await d.phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });

  const reads = () => d.script.seen.filter((s) => s.blocks.some((b) => b.text?.includes('<mail>') === true));
  d.script.script.answer = (seen) => {
    const text = seen.blocks.map((b) => b.text ?? '').join('\n');
    if (!text.includes('<mail>')) return undefined;
    const day = /<days>\n(\S+)/.exec(text)?.[1] ?? null;
    const said = text.includes(PROMISE)
      ? { kind: 'promise', quote: PROMISE, day, amount: null }
      : { kind: 'none', quote: '', day: null, amount: null };
    return { events: [{ text: JSON.stringify(said) }, { stop: 'end' }] };
  };
  const at = (): number => {
    const row = d.rows("SELECT position FROM cursors WHERE stream = 'finders'")[0];
    const look =
      row === undefined
        ? {}
        : (JSON.parse(String(row['position'])) as { at?: number; first?: unknown; pending?: string[] });
    return look.first === undefined && look.pending?.length === 0 ? (look.at ?? 0) : 0;
  };
  const look = async (): Promise<void> => {
    const before = at();
    await d.waited(16 * MINUTE);
    await until('it has looked', () => at() > before);
  };
  await look();
  assert.equal(reads().length, 0);

  const send = (n: number, line: string) =>
    box.sent({
      ...{ subject: `Haus ${n}`, at: now() },
      text: `Hallo Dana, danke für das nette Gespräch von heute Morgen, Nummer ${n}.\n${line}`,
    });
  send(0, PROMISE);
  await look();
  assert.equal(reads().length, 1);
  await look();
  assert.equal(reads().length, 1, 'the same mail is not read again');
  assert.deepEqual(reads()[0]?.tools, []);
  const all = async () => ((await d.phone.call('GET', '/finds')) as unknown as FindsAnswer).finds;
  assert.deepEqual(
    (await all()).map((f) => [f.kind, f.quote, f.namedBy]),
    [['promise', PROMISE, 'model']],
  );

  for (let n = 1; n <= 22; n++) send(n, 'Es war wirklich sehr schön bei euch allen.');
  await look();
  assert.equal(reads().length, 20);
  const held = (await d.phone.call('GET', '/attention/held')) as unknown as HeldBackAnswer;
  assert.deepEqual(held.notes, ['3 mails that are not in English were not read for anything to tell you.']);
  assert.equal((await all()).length, 1);
});
