import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { idMaker } from '../../src/ids.ts';
import { until } from '../support/model-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { items, older, requests, says } from './catch-lab.ts';

/*
 * One password in a space of 20,000 messages (R-545, R-550, LC-39). `evals/vault-intake/history.ts` measures what it
 * costs; this holds what it does: all 400 older messages that say it lose it, and not a letter of the others changes.
 */

const [MESSAGES, THREADS, EVERY] = [20_000, 40, 50];
const VALUE = 'Copper#Kettle9';
const TALK = [
  'the train on tuesday leaves early, bring the blue folder',
  'lunch at the copper kettle, number 9 on the pier, at one',
  'orla has the tickets and the kettle is on',
  'move the dentist to the 14th and tell sam',
  'the parcel 7718 2204 came, and the bill was 48.20',
];
/** So long at most the app waits for the answer that its message is stored. The figures are far below, also on a slow machine. */
const MOST_MS = 60_000;
/** So long at most the daemon does nothing else. It works in slices of a few hundredths of a second (rule 27e). */
const MOST_BUSY_MS = 250;

const texts = (d: WholeDaemon, space: string): Map<string, string> =>
  new Map(
    d
      .rows(
        'SELECT m.id, m.blocks FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.space = ? ORDER BY m.id',
        space,
      )
      .map((r) => [String(r['id']), String(r['blocks'])]),
  );
const digest = (all: Iterable<string>): string => {
  const hash = createHash('sha256');
  for (const one of all) hash.update(one).update('\0');
  return hash.digest('hex');
};

test(
  'vault.long_history: a password leaves 400 of 20,000 older messages, and the others stay to the letter',
  { timeout: 600_000 },
  async (t) => {
    const d = await wholeDaemon(t, [says('Morning.'), says('Kept.'), says('Nothing today.')], {
      spaces: ['personal', 'work'],
    });
    const newId = idMaker(systemClock);
    const threads: string[] = [];
    for (let i = 0; i < THREADS; i++) threads.push(await d.thread());
    const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
    const atWork = (thread as { id: string }).id;

    const saysIt = new Set<string>();
    for (let from = 0; from < MESSAGES; from += 1000)
      older(
        d,
        Array.from({ length: 1000 }, (_, n) => {
          const i = from + n;
          const id = newId('msg');
          const talk = `${TALK[i % TALK.length] ?? ''} (${i})`;
          if (i % EVERY === 0) saysIt.add(id);
          return {
            ...{
              id,
              threadId: threads[i % THREADS] ?? '',
              by: i % 4 < 2 ? ('owner' as const) : ('bot' as const),
            },
            text: i % EVERY === 0 ? `${talk}, and they call it ${VALUE} there` : talk,
          };
        }),
      );
    older(d, [{ id: newId('msg'), threadId: atWork, by: 'owner', text: `the boat is called ${VALUE}` }]);
    assert.equal(saysIt.size, MESSAGES / EVERY);
    const before = texts(d, 'personal');
    assert.equal(before.size, MESSAGES);
    const work = digest(texts(d, 'work').values());

    // The first question of a daemon's life takes half a second longer, whatever it asks: the phrases that memory looks for
    // are compiled then, and once more for the first text with a sign beyond Latin-1, as the dash here is.
    const first = 'when does the train on tuesday leave – and who has the folder?';
    assert.equal(await d.ask(threads[2] ?? '', first), 'succeeded');
    const loop = monitorEventLoopDelay({ resolution: 5 });
    loop.enable();
    const from = performance.now();
    assert.equal(
      await d.ask(threads[0] ?? '', `my netflix password is ${VALUE}`),
      'succeeded',
      d.lines.slice(-5).join(''),
    );
    const took = performance.now() - from;
    assert.ok(took < MOST_MS, `it took ${Math.round(took)} ms`);

    const isDone = (): boolean =>
      d.rows("SELECT key FROM meta WHERE key GLOB 'vault_withdrawal:*' LIMIT 1").length === 0;
    await until('the older messages are clean', isDone, MOST_MS);
    loop.disable();
    const busy = Math.round(loop.max / 1e6);
    t.diagnostic(`it took ${Math.round(took)} ms, and at most ${busy} ms at once`);
    assert.ok(busy < MOST_BUSY_MS, `the daemon did nothing else for ${busy} ms`);

    const after = texts(d, 'personal');
    assert.equal(items(d).length, 1);
    assert.deepEqual(
      [...after].filter(([, blocks]) => blocks.includes(VALUE)).map(([id]) => id),
      [],
    );
    const stood = [...saysIt].map((id) => after.get(id) ?? '');
    assert.equal(stood.filter((b) => /they call it \[vault: [^\]]+\] there/.test(b)).length, saysIt.size);
    const others = (all: ReadonlyMap<string, string>): string =>
      digest(
        [...before.keys()].filter((id) => !saysIt.has(id)).map((id) => `${id} ${all.get(id) ?? 'gone'}`),
      );
    assert.equal(others(after), others(before), 'a message that does not say it was changed');
    assert.equal(digest(texts(d, 'work').values()), work, 'the other space keeps its own words');
    const inSearch = `SELECT f.id FROM messages_fts f JOIN messages m ON m.id = f.id JOIN threads t ON t.id = m.thread_id
    WHERE t.space = 'personal' AND instr(f.text, ?) > 0`;
    assert.deepEqual(d.rows(inSearch, VALUE), [], 'the search still finds it');
    assert.doesNotMatch(requests(d, 0), /Kettle9/);

    // The history is as usable as before.
    assert.equal(await d.ask(threads[1] ?? '', 'what is on today?'), 'succeeded');
  },
);
