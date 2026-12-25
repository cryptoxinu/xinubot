import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { HouseActAnswer } from '@xinu/proto';
import type { HouseEvent } from '@xinu/proto/house';
import { simulatedHouse } from '../../../fakes/house/index.ts';
import { buildBundles } from '../../../tools/src/build.ts';
import { systemClock } from '../../src/clock.ts';
import { HouseClient } from '../../src/house/links.ts';
import { startProgram } from '../../src/house/simulated-host.ts';
import { until } from '../support/model-lab.ts';
import { tempRoot } from '../support/temp-store.ts';
import { fakeHouse } from './support/fake-house.ts';
import { lines, secrets } from './support/program.ts';
import { usageOf } from './support/usage.ts';
import { act, now, pair, withHouse } from './support/with-daemon.ts';

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * Of one core, in percent, for the same few messages (rule 33). A Mac at home takes 0.2. The shared virtual Mac of GitHub
 * takes three times as long for them, 0.6 to 0.8, so there the limit only shows a program that does more than it should.
 */
const AT_REST = process.platform === 'darwin' && process.env['GITHUB_ACTIONS'] === 'true' ? 1.5 : 0.5;
const p95 = (all: number[]): number => all.sort((a, b) => a - b)[Math.floor(all.length * 0.95)] ?? 0;

test('house.bench: of 1,000 taps on a device of 100 ms, 95 in 100 are done in 300 ms at home and in 700 ms away (R-473)', async (t) => {
  const { d, home } = await withHouse(t);
  const LAMPS = 10;
  const lamps = await Promise.all(Array.from({ length: LAMPS }, (_, i) => home.lamp(`Lamp ${i}`)));
  for (const lamp of lamps) assert.equal((await pair(d, lamp.code)).state, 'added');
  for (const lamp of lamps) lamp.manners.delayMs = 100;
  const { parts } = now(d);
  assert.equal(parts.length, LAMPS);
  const { client } = d.host.port('house').keeper;

  /** `link`: what the way from the phone to the gateway takes, once there and once back. */
  async function taps(each: number, link: number): Promise<number[]> {
    const took: number[] = [];
    await Promise.all(
      parts.map(async (part) => {
        for (let i = 0; i < each; i++) {
          const from = performance.now();
          await pause(link);
          const value = i % 2 === 0 ? 'on' : 'off';
          const a = await act<HouseActAnswer>(d, {
            ...{ part: part.id, ability: 'power', value, tTap: Date.now() },
          });
          await pause(link);
          took.push(performance.now() - from);
          assert.equal(a.outcomes[0]?.result, 'confirmed');
        }
      }),
    );
    return took;
  }
  const [near, away] = [p95(await taps(50, 15)), p95(await taps(50, 150))];
  t.diagnostic(`95 in 100: ${near.toFixed(0)} ms at home, ${away.toFixed(0)} ms away`);
  assert.ok(near <= 300, `${near} ms at home`);
  assert.ok(away <= 700, `${away} ms away`);
  assert.equal(d.host.port('house').keeper.client, client, 'no process was started');
  assert.equal(d.server.calls().length, 0, 'no model was asked');
  const [row] = d.rows(
    `SELECT count(*) AS n FROM house_log WHERE cause LIKE 'you:%' AND result = 'confirmed'
       AND t_tap > 0 AND t_in >= t_tap AND t_out >= t_in AND t_ack >= t_out`,
  );
  assert.equal(row?.['n'], 1_000);
});

test('house.idle: with 40 devices that rest, nobody asks them anything, and the program is small (rules 21, 33)', async (t) => {
  const STILL_MS = 30_000;
  const home = await simulatedHouse();
  const out = tempRoot(t);
  // As it ships: in one file, and small.
  await buildBundles({ kind: 'release', outDir: out });
  const dir = join(out, 'house');
  const hub = home.hub.port;
  const { channel, child } = startProgram({
    ...{ dir, hub, secrets: secrets(), program: join(out, 'xinu-house.mjs') },
  });
  const ended = new Promise<void>((resolve) => channel.onEnd(resolve));
  t.after(async () => {
    channel.stream.destroy();
    await ended;
    await home.close();
  });
  const events: (HouseEvent | { event: 'ready' })[] = [];
  const client = new HouseClient({
    ...{ channel, clock: systemClock, log: lines(), onEnd: () => undefined },
    onEvent: (e) => void events.push(e),
  });
  await until('the program is ready', () => events.length > 0);
  const lamps = await Promise.all(Array.from({ length: 28 }, (_, i) => home.lamp(`Lamp ${i}`)));
  const all = [...lamps, await home.bridge('Bridge', 12)];
  // By its square: eleven digits say of which device they are only to a sixteenth, and here are 29.
  for (const x of all) await client.ask('pair', { proof: { code: x.square } }, 60_000);
  const { paired } = await client.ask('describe', {}, 10_000);
  assert.equal(paired.flatMap((p) => p.devices).length, 40);

  // What the addings leave to do is done half a minute later: the file is written, the devices have told all, and the
  // memory that forty addings took is cleared up. What is measured is the rest after that.
  await pause(30_000);
  const count = () => all.map((x) => ({ in: x.manners.received, out: x.manners.sent }));
  const [before, was, told] = [count(), usageOf(child.pid ?? 0), events.length];
  await pause(STILL_MS);
  const [after, is] = [count(), usageOf(child.pid ?? 0)];
  const share = ((is.cpu - was.cpu) / STILL_MS) * 100;
  t.diagnostic(`${is.rss.toFixed(0)} MB, ${share.toFixed(2)} percent of a core`);
  // A device says by itself that it is there, and that is answered. Nothing else goes to it.
  for (const [i, x] of after.entries()) {
    const y = before[i] ?? x;
    assert.ok(x.in - y.in <= x.out - y.out, `device ${i} was asked: ${x.in - y.in} in, ${x.out - y.out} out`);
  }
  assert.equal(events.length, told, 'nothing changed, so nothing was told');
  assert.ok(is.rss <= 150, `${is.rss} MB`);
  assert.ok(share <= AT_REST, `${share} percent of a core`);
});

test('house.idle: a still day in xinud asks no device and no model, and 40 parts take under 10 MB (rule 33)', async (t) => {
  // What is kept, and not what the tests before this one have left to be cleared up.
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  const held = (): number => {
    gc();
    return process.memoryUsage().heapUsed / 1024 / 1024;
  };
  const before = held();
  const h = await fakeHouse(t, {
    has(d) {
      for (let i = 1; i <= 40; i++)
        d.has(i, { name: `Lamp ${i}`, kind: 'light', told: { power: 'off', level: 40 } });
    },
  });
  h.driver.asked.length = 0;
  const rows = h.log_().length;
  await h.clock.advance(24 * 3_600_000);
  const kept = held() - before;
  assert.deepEqual([h.driver.asked, h.log_().length - rows, h.host.starts], [[], 0, 1]);
  t.diagnostic(`${kept.toFixed(1)} MB`);
  assert.ok(kept <= 10, `${kept} MB`);
});
