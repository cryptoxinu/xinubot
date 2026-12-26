/**
 * The reader as it ships, with the real program and model: `XINU_READER_DIR=<folder> node reader-times.ts [n]`. It says
 * how long the start and each message took, and how much memory the program held.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { systemClock } from '../../daemon/src/clock.ts';
import { ReaderChild } from '../../daemon/src/vault/reader/child.ts';
import { pinnedReader } from '../../daemon/src/vault/reader/pinned.ts';
import { READER_CASES } from './corpus-reader.ts';

const dir = mkdtempSync(join(tmpdir(), 'xr-'));
const log = { info: () => undefined, error: (what: string, e: unknown) => console.error(what, String(e)) };
const reader = new ReaderChild({
  ...{ clock: systemClock, pinned: pinnedReader(), socket: join(dir, 'r.sock') },
  log: () => log,
});
const ms = async (work: () => Promise<unknown>): Promise<number> => {
  const from = performance.now();
  await work();
  return Math.round(performance.now() - from);
};
/** Both questions, as for a message in which one value is found. */
const one = (text: string): Promise<number> =>
  reader.read(async (q) => {
    await q.find({ text });
    return q.check({ text }, text.split(' ').at(-1) ?? text);
  });
const footprint = (): string =>
  /Footprint: [\d.]+ \w+/.exec(
    spawnSync('/usr/bin/footprint', ['-p', String(reader.pid)], { encoding: 'utf8' }).stdout,
  )?.[0] ?? 'no footprint';
try {
  const cases = READER_CASES.filter((c) => c.set === 'dev').slice(0, Number(process.argv[2] ?? 100));
  process.stdout.write(`start and first answer: ${await ms(() => one(cases[0]?.text ?? ''))} ms\n`);
  const times: number[] = [];
  for (const { text } of cases) times.push(await ms(() => one(text)));
  times.sort((a, b) => a - b);
  const at = (p: number): number => times[Math.min(times.length - 1, Math.floor(p * times.length))] ?? 0;
  process.stdout.write(
    `${times.length} messages: median ${at(0.5)} ms, 95th percentile ${at(0.95)} ms, most ${at(1)} ms\n`,
  );
  const rss = spawnSync('/bin/ps', ['-o', 'rss=', '-p', String(reader.pid)], {
    encoding: 'utf8',
  }).stdout.trim();
  process.stdout.write(`${footprint()}, resident ${Math.round(Number(rss) / 1024)} MB\n`);
  reader.stop();
  await wait(300);
  process.stdout.write(
    `start again: ${await ms(async () => {
      const again = new ReaderChild({
        clock: systemClock,
        pinned: pinnedReader(),
        socket: join(dir, 'r.sock'),
        log: () => log,
      });
      await again.read((q) => q.find({ text: 'the gate is 4471' })).finally(() => again.stop());
    })} ms\n`,
  );
} finally {
  reader.stop();
  rmSync(dir, { recursive: true, force: true });
}
