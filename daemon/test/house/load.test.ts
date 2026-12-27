import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { HouseActAnswer, PartId } from '@xinu/proto';
import type { HouseEvent } from '@xinu/proto/house';
import { simulatedHouse } from '../../../fakes/house/index.ts';
import { buildBundles } from '../../../tools/src/build.ts';
import { systemClock } from '../../src/clock.ts';
import { HouseClient } from '../../src/house/links.ts';
import { type DatagramSocket, FABRIC_SECRET, type MatterDialer } from '../../src/house/ports.ts';
import { startProgram } from '../../src/house/simulated-host.ts';
import { until } from '../support/model-lab.ts';
import { tempRoot } from '../support/temp-store.ts';
import { fakeHouse } from './support/fake-house.ts';
import { lines, runningHouse, secrets } from './support/program.ts';
import { usageOf } from './support/usage.ts';
import { act, now, pair, withHouse } from './support/with-daemon.ts';

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * Of one core, in percent, for the same few messages (rule 33). A Mac at home takes 0.2. The shared virtual Mac of GitHub
 * takes three times as long for them, 0.6 to 0.8, and its shared Linux 0.43 to 0.53, so there the limit only shows a program
 * that does more than it should.
 */
const AT_GITHUB = process.platform === 'darwin' ? 1.5 : 0.8;
const AT_REST = process.env['GITHUB_ACTIONS'] === 'true' ? AT_GITHUB : 0.5;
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

/** What goes out in the open to begin a conversation: `CASE_Sigma1` of the secure channel. All after it is sealed. */
function beginning(d: Uint8Array): { exchange: number } | 'sealed' | null {
  const b = Buffer.from(d);
  if (b.length < 12) return null;
  if (b.readUInt16LE(1) !== 0) return 'sealed';
  const flags = b[0] ?? 0;
  const at = 8 + ((flags & 4) === 0 ? 0 : 8) + ([0, 8, 2, 0][flags & 3] ?? 0);
  return b[at + 1] === 0x30 ? { exchange: b.readUInt16LE(at + 2) } : null;
}
/** Writes down each whole handshake of the program, by the port of its device. */
function watched() {
  const [open, all] = [new Set<number>(), new Map<number, Set<number>>()];
  const seen = { most: 0, all };
  const dialer = (d: MatterDialer): MatterDialer => ({
    ...d,
    async udp(to, o) {
      const s = await d.udp(to, o);
      if (to !== 'home') return s;
      const send: DatagramSocket['send'] = (data, at) => {
        const what = beginning(data);
        if (at === undefined || what === null) return s.send(data, at);
        if (what === 'sealed') open.delete(at.port);
        else {
          all.set(at.port, (all.get(at.port) ?? new Set()).add(what.exchange));
          open.add(at.port);
          seen.most = Math.max(seen.most, open.size);
        }
        return s.send(data, at);
      };
      return {
        port: s.port,
        family: s.family,
        send,
        close: () => s.close(),
        onDatagram: (fn) => s.onDatagram(fn),
      };
    },
  });
  const clear = (): void => {
    open.clear();
    all.clear();
    seen.most = 0;
  };
  return { seen, dialer, clear };
}

test('house.restart: 40 devices come back a few at a time, those that were used last first, and a tap waits for none', async (t) => {
  const wire = watched();
  const r = await runningHouse(t, { dialer: wire.dialer });
  const sizes: number[] = [];
  const lamps = await Promise.all(Array.from({ length: 40 }, (_, i) => r.house.lamp(`Lamp ${i}`)));
  const [ids, parts]: [string[], PartId[]] = [[], []];
  for (const lamp of lamps) {
    const [device] = (await r.ask('pair', { proof: { code: lamp.square } })).devices;
    ids.push(device?.id ?? '');
    parts.push(device?.parts[0]?.id ?? 'prt_0');
    sizes.push(r.secrets.held.get(FABRIC_SECRET)?.byteLength ?? 0);
    // What a device of a home needs for an answer, with its radio.
    lamp.manners.delayMs = 100;
  }
  const turnOn = (n: number) =>
    r.ask('act', { part: parts[n] ?? 'prt_0', ability: 'power', value: 'on', deadlineMs: 5_000 });
  // Each takes as much room in the Keychain as the one before it, so what a few take says what many do.
  const [early, late] = [(sizes[9] ?? 0) - (sizes[0] ?? 0), (sizes[39] ?? 0) - (sizes[30] ?? 0)];
  t.diagnostic(`9 more devices: ${early} bytes at first, ${late} at the end`);
  assert.ok(late <= early * 1.1 + 100, `${late} bytes and not ${early}`);
  const USED = [36, 37, 38, 39];
  for (const n of USED) assert.equal((await turnOn(n)).result, 'confirmed');
  const back = (): string[] =>
    r.events.flatMap((e) => (e.event === 'reach' && e.reach.state === 'ok' ? [e.reach.device] : []));
  async function restart(meanwhile = () => undefined as unknown): Promise<{ from: number; ready: number }> {
    let from = 0;
    await r.restart(() => {
      meanwhile();
      wire.clear();
      from = performance.now();
    });
    return { from, ready: performance.now() - from };
  }
  async function all(from: number, many: number): Promise<number> {
    const end = performance.now() + 120_000;
    while (new Set(back()).size < many && performance.now() < end) await pause(5);
    assert.equal(new Set(back()).size, many);
    return performance.now() - from;
  }
  const s = (ms: number): string => `${(ms / 1000).toFixed(2)} s`;

  const one = await restart();
  const took = await all(one.from, 40);
  assert.ok(wire.seen.most > 1 && wire.seen.most <= 4, `${wire.seen.most} handshakes at once`);
  assert.equal(wire.seen.all.size, 40);
  assert.deepEqual(
    [...wire.seen.all.values()].filter((x) => x.size > 1),
    [],
    'one for each device',
  );
  const first = back().slice(0, 4);
  t.diagnostic(`40 devices: ready after ${s(one.ready)}, all back after ${s(took)}`);

  const two = await restart();
  const tapped = performance.now();
  assert.equal((await turnOn(20)).result, 'confirmed');
  const tap = performance.now() - tapped;
  await all(two.from, 40);
  t.diagnostic(`a tap right after the start: done after ${s(tap)}`);

  const three = await restart(() => lamps.slice(0, 8).forEach((x) => (x.manners.isOff = true)));
  const some = await all(three.from, 32);
  t.diagnostic(`with 8 of them silent: the other 32 back after ${s(some)}`);
  assert.deepEqual(new Set(back()), new Set(ids.slice(8)));
  // Two rounds of four, three seconds each, are what the silent ones may cost.
  assert.ok(some < took + 15_000, `${s(some)} and not ${s(took)}`);

  assert.deepEqual(new Set(first), new Set(USED.map((n) => ids[n])), 'those that were used');
  assert.ok(took < 30_000, s(took));
  assert.ok(tap < 3_000, s(tap));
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
