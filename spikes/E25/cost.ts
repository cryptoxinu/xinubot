import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { MemoryStorageDriver } from '../../fakes/node_modules/@matter/general/dist/esm/index.js';
import { DimmableLightDevice } from '../../fakes/node_modules/@matter/node/dist/esm/devices/dimmable-light.js';
import { usageOf } from '../../daemon/test/house/support/usage.ts';
import { simulatedHouse } from '../../fakes/house/index.ts';
import { MatterDevice } from '../../fakes/house/matter.ts';
import { type Running, memorySecrets, pause, programIn, round, say, startHouse, until } from './start.ts';

/**
 * What the house process costs with more and more simulated nodes, and how it starts, stops and comes back.
 *   node cost.ts [--nodes 10,25,40,80] [--still 60] [--busy 60] [--asleep 150] [--sandbox] [--heap 96] [--program <file>]
 * `--program`: an `xinu-house.mjs` that is built already, as in the kit for the server (`kit.ts`).
 */
const { values } = parseArgs({
  options: {
    nodes: { type: 'string', default: '10,25,40,80' },
    still: { type: 'string', default: '60' },
    busy: { type: 'string', default: '60' },
    asleep: { type: 'string', default: '150' },
    program: { type: 'string' },
    sandbox: { type: 'boolean', default: false },
    heap: { type: 'string', default: '96' },
  },
});
const LEVELS = values.nodes.split(',').map(Number);
const [STILL, BUSY, ASLEEP] = [values.still, values.busy, values.asleep].map((s) => Number(s) * 1000) as [number, number, number];

const root = mkdtempSync(join(tmpdir(), 'e25-'));
let last: Running | null = null;
process.once('exit', () => {
  // Also one that stands still: it cannot end by itself.
  last?.child.kill('SIGKILL');
  rmSync(root, { recursive: true, force: true });
});
for (const [i, name] of (['SIGHUP', 'SIGINT', 'SIGTERM'] as const).entries()) process.once(name, () => process.exit(129 + i));
// Whoever started it is gone, and nobody watches the memory any more.
const parent = process.ppid;
setInterval(() => process.ppid !== parent && process.exit(5), 1_000).unref();
const [out, dir] = [join(root, 'out'), join(root, 'house')];
mkdirSync(dir, { mode: 0o700 });
if (values.program === undefined) {
  const { buildBundles } = await import('../../tools/src/build.ts');
  await buildBundles({
    ...{ kind: 'release', outDir: out },
    programs: [{ entry: 'daemon/src/house/local/main.ts', out: 'xinu-house.mjs' }] as never,
  });
}
const program = values.program ?? programIn(out);
const secrets = memorySecrets();
const home = await simulatedHouse();
const flags = [
  ...['--max-semi-space-size=1', `--max-old-space-size=${values.heap}`, '--single-threaded-gc'],
  ...['--optimize-for-size', '--lite-mode'],
];
const start = async (): Promise<Running> =>
  (last = await startHouse({
    ...{ program, dir, args: ['--hub', String(home.hub.port)], secrets, flags },
    ...(values.sandbox ? { sandbox: { loopback: true } } : {}),
  }));

/** What macOS itself counts against a program: without the pages that all programs share. */
function footprint(pid: number): { footprint?: number } {
  if (process.platform !== 'darwin') return {};
  try {
    const said = execFileSync('/usr/bin/footprint', ['-p', String(pid)], { encoding: 'utf8', stdio: 'pipe' });
    const m = /phys_footprint:\s+([\d.]+)\s+([KMG])B/.exec(said) ?? /Footprint:\s+([\d.]+)\s+([KMG])B/i.exec(said);
    if (m === null) return {};
    return { footprint: round(Number(m[1]) * ({ K: 1 / 1024, M: 1, G: 1024 }[m[2] ?? 'M'] ?? 1)) };
  } catch {
    return {};
  }
}
async function rest(r: Running, ms: number): Promise<object> {
  const [was, from] = [usageOf(r.pid), performance.now()];
  await pause(ms);
  const is = usageOf(r.pid);
  const share = ((is.cpu - was.cpu) / (performance.now() - from)) * 100;
  return { mb: round(is.rss), ...footprint(r.pid), percent: round(share, 2) };
}
const quantile = (all: number[], q: number): number =>
  round([...all].sort((a, b) => a - b)[Math.min(all.length - 1, Math.floor(all.length * q))] ?? -1);

interface Lamp {
  part: string;
  device: string;
  value: 'on' | 'off';
}
const lamps: Lamp[] = [];
const devices: MatterDevice[] = [];
async function act(r: Running, lamp: Lamp, all: number[], ends: Record<string, number>): Promise<void> {
  lamp.value = lamp.value === 'on' ? 'off' : 'on';
  const from = performance.now();
  const end = await r.client
    .ask('act', { part: lamp.part as never, ability: 'power', value: lamp.value, deadlineMs: 5_000 }, 10_000)
    .then((a) => a.result as string, () => 'failed');
  ends[end] = (ends[end] ?? 0) + 1;
  if (end === 'confirmed') all.push(performance.now() - from);
}
/** Ten acts a second, spread over all lamps, none waiting for the one before. */
async function busy(r: Running, ms: number): Promise<object> {
  const [was, from] = [usageOf(r.pid), performance.now()];
  const [took, ends, going] = [[] as number[], {} as Record<string, number>, [] as Promise<void>[]];
  for (let i = 0; performance.now() - from < ms; i++) {
    const lamp = lamps[i % lamps.length];
    if (lamp !== undefined) going.push(act(r, lamp, took, ends));
    await pause(Math.max(0, from + (i + 1) * 100 - performance.now()));
  }
  // Killed meanwhile, it has nothing to measure any more.
  if (r.child.signalCode !== null) return Promise.all(going).then(() => ({}));
  const share = ((usageOf(r.pid).cpu - was.cpu) / (performance.now() - from)) * 100;
  await Promise.all(going);
  return {
    ...{ acts: going.length, ends, medianMs: quantile(took, 0.5), p95Ms: quantile(took, 0.95) },
    ...{ percent: round(share), mb: round(usageOf(r.pid).rss) },
  };
}
/** How long until every device is one that can be reached, counted from the word "ready". */
async function allBack(r: Running): Promise<number> {
  const here = async (): Promise<number> =>
    (await r.client.ask('describe', {}, 20_000)).reach.filter((x) => x.state === 'ok').length;
  const from = performance.now();
  while ((await here()) < lamps.length) {
    if (performance.now() - from > 180_000)
      throw new Error(`only ${await here()} of ${lamps.length} are back after 180 s`);
    await pause(100);
  }
  return performance.now() - from;
}

let r = await start();
say('first start, no device', { readyMs: round(r.readyMs), ...(await rest(r, 5_000)) });
for (const n of LEVELS) {
  const from = performance.now();
  const took: number[] = [];
  while (devices.length < n) {
    const lamp = await home.lamp(`Lamp ${devices.length}`);
    devices.push(lamp);
    const began = performance.now();
    const paired = await r.client.ask('pair', { proof: { code: lamp.square } }, 95_000);
    took.push(performance.now() - began);
    const device = paired.devices[0];
    const part = device?.parts[0];
    if (device === undefined || part === undefined) throw new Error('nothing was added');
    lamps.push({ part: part.id, device: device.id, value: 'off' });
  }
  say(`${n} added`, { seconds: round((performance.now() - from) / 1000), medianMs: quantile(took, 0.5), mb: round(usageOf(r.pid).rss) });
  await pause(30_000);
  say(`${n} still, after the adding`, await rest(r, STILL));
  say(`${n} busy, 10 acts a second`, await busy(r, BUSY));

  // Killed in the middle of its work.
  const doing = busy(r, 1_000);
  await pause(500);
  r.child.kill('SIGKILL');
  await r.exit;
  await doing;
  r = await start();
  say(`${n} after a kill`, { readyMs: round(r.readyMs), allBackMs: round(await allBack(r)), damaged: (await r.client.ask('describe', {}, 20_000)).damaged ?? 'no' });
  const [first, ends] = [[] as number[], {} as Record<string, number>];
  for (const lamp of lamps.slice(0, 10)) await act(r, lamp, first, ends);
  say(`${n} first acts after it`, { ends, medianMs: quantile(first, 0.5) });
  await pause(20_000);
  say(`${n} still, after a start`, await rest(r, STILL));

  const asked = performance.now();
  r.child.kill('SIGTERM');
  const end = await r.exit;
  const stopMs = round(performance.now() - asked);
  r = await start();
  say(`${n} after a stop`, { stopMs, ...end, readyMs: round(r.readyMs), allBackMs: round(await allBack(r)) });
}

// The Mac sleeps: the program stands still while its devices go on.
r.child.kill('SIGSTOP');
await pause(ASLEEP);
r.child.kill('SIGCONT');
{
  const [woke, took, ends] = [performance.now(), [] as number[], {} as Record<string, number>];
  while (took.length === 0 && performance.now() - woke < 120_000) if (lamps[0]) await act(r, lamps[0], took, ends);
  const firstMs = round(performance.now() - woke);
  for (const lamp of lamps) await act(r, lamp, took, ends);
  say(`after ${values.asleep} s without the processor`, { firstMs, ends, allBackMs: round(await allBack(r)) });
}

// A device that starts again, and with another port: for the program it is another address.
{
  const [old, lamp] = [devices[0], lamps[0]];
  if (old === undefined || lamp === undefined) throw new Error('there is no lamp');
  const port = old.node.state.network.operationalPort;
  await old.close();
  await pause(2_000);
  // What it had in its own memory, in one that is open: the old one was closed with the device.
  const memory: typeof old.memory = new Map();
  for (const [name, space] of old.memory) {
    const copy = new MemoryStorageDriver(space.data);
    copy.initialize();
    memory.set(name, copy);
  }
  const fresh = await MatterDevice.make(home.hub, 1, { name: 'Lamp 0', memory });
  await fresh.add(DimmableLightDevice as never, 'main');
  await fresh.node.start();
  const from = performance.now();
  const [took, ends] = [[] as number[], {} as Record<string, number>];
  while (took.length === 0 && performance.now() - from < 180_000) await act(r, lamp, took, ends);
  say('a device that started again at another port', { moved: port !== fresh.node.state.network.operationalPort, confirmedAfterMs: round(performance.now() - from), ends, controllers: fresh.controllers });
  // It is ended by hand, since the house does not know it.
  await fresh.close();
}

// Whoever started it goes away without a word: the channel closes.
{
  const from = performance.now();
  (r.child.stdio[3] as unknown as { destroy(): void }).destroy();
  say('the channel closed', { ...(await r.exit), afterMs: round(performance.now() - from) });
}
say('done', { minutes: round(process.uptime() / 60), devicesMb: round(process.memoryUsage.rss() / 2 ** 20) });
await Promise.race([home.close().catch(() => undefined), pause(20_000)]);
process.exit(0);
