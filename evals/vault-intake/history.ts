/**
 * What one password costs in a long history (LC-39): a daemon as it runs, 20,000 messages of the owner and of the bot in
 * one space, and a value that stands in 500 of them. `node --test evals/vault-intake/history.ts` prints for each message
 * how long the app waited for the answer that it is stored, how long the older messages took behind it, and the longest time
 * in which the daemon did nothing else.
 */
import assert from 'node:assert/strict';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { systemClock } from '../../daemon/src/clock.ts';
import { idMaker } from '../../daemon/src/ids.ts';
import { wholeDaemon } from '../../daemon/test/support/whole-daemon.ts';
import { older } from '../../daemon/test/vault/catch-lab.ts';

const MESSAGES = Number(process.env['MESSAGES'] ?? 20_000);
const [THREADS, WITH_IT] = [41, 500];
const VALUES = { rare: 'Heron#Lamp', often: 'Copper#Kettle9', word: 'sunshine' };
const WORDS =
  'the train on tuesday leaves early and we have to bring the blue folder for orla before lunch at the pier'.split(
    ' ',
  );

test('vault.history: what a password costs when the space is full', { timeout: 1_500_000 }, async (t) => {
  const d = await wholeDaemon(
    t,
    Array.from({ length: 12 }, () => ({ events: [{ text: 'Fine.' }, { stop: 'end' }] })),
  );
  const threads: string[] = [];
  for (let i = 0; i < THREADS; i++) threads.push(await d.thread());
  const newId = idMaker(systemClock);
  const every = Math.floor(MESSAGES / WITH_IT);
  for (let from = 0; from < MESSAGES; from += 1000)
    older(
      d,
      Array.from({ length: Math.min(1000, MESSAGES - from) }, (_, n) => {
        const i = from + n;
        const words = Array.from({ length: 30 }, (_, k) => WORDS[(i * 7 + k * k) % WORDS.length]).join(' ');
        return {
          id: newId('msg'),
          threadId: threads[i % THREADS] ?? '',
          by: i % 2 === 0 ? 'owner' : 'bot',
          text: i % every === 0 ? `${words} for ${VALUES.often}` : `${words} ${i}`,
        };
      }),
    );
  const loop = monitorEventLoopDelay({ resolution: 5 });
  loop.enable();
  let sent = 0;
  const say = async (what: string, text: string): Promise<void> => {
    loop.reset();
    const from = performance.now();
    const runId = (await d.phone.send(threads[0] ?? '', text))['runId'] as string;
    const waited = Math.round(performance.now() - from);
    // `settled` of the daemon's tests gives up after 15 seconds, and this is about how long it takes.
    const state = (): unknown => d.rows('SELECT state FROM runs WHERE id = ?', runId)[0]?.['state'];
    while (['queued', 'running'].includes(String(state()))) await sleep(20);
    assert.equal(state(), 'succeeded');
    const answered = Math.round(performance.now() - from);
    const isLeft = (): boolean =>
      d.rows("SELECT key FROM meta WHERE key GLOB 'vault_withdrawal:*' LIMIT 1").length > 0;
    while (isLeft()) await sleep(20);
    console.log(
      `HISTORY ${MESSAGES} ${++sent}. ${what}: stored after ${waited} ms, answered after ${answered} ms, all clean after ${Math.round(performance.now() - from)} ms, busy for at most ${Math.round(loop.max / 1e6)} ms`,
    );
  };
  await say('the first message', 'good morning');
  await say('a plain message', 'what is on today');
  await say('a password that stands nowhere else', `my netflix password is ${VALUES.rare}`);
  await say('a plain message', 'and tomorrow?');
  await say('a password that is an ordinary word', `my spotify password is ${VALUES.word}`);
  await say(`one that stands in ${WITH_IT} others`, `my bank password is ${VALUES.often}`);
  await say('a plain message', 'thank you');
  const left = d.rows('SELECT count(*) AS n FROM messages WHERE instr(blocks, ?) > 0', VALUES.often)[0]?.[
    'n'
  ];
  assert.equal(left, 0);
  assert.equal(d.rows('SELECT id FROM vault_items').length, 3);
});
