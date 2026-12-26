/**
 * The daemon of the evals: the program that ships, on a clock that the test moves, with the fixture tools beside its own
 * parts. It is a program of its own, so nothing here can come into what the owner runs. The test talks to it over the
 * channel that Node gives a child, for what no owner can do: move the time, and start a run that no message began.
 */
import '../../../daemon/test/support/not-the-owners.ts';
import { strays } from '../../../daemon/test/support/no-network.ts';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { dataDir } from '../../../daemon/src/store/datadir.ts';
import { runProgram } from '../../../daemon/src/program.ts';
import { idMaker } from '../../../daemon/src/ids.ts';
import type { DaemonModule, Host, ModuleEntry } from '../../../daemon/src/host.ts';
import { trashIn } from '../../../daemon/test/support/open-folder.ts';
import { MovableClock } from './clock.ts';
import { besideVoices, fixtureModule, serviceOn } from './fixture-tools.ts';
import { type Plant, plantedIn } from './planted.ts';

export interface WorldOptions {
  data: string;
  port: number;
  /** The port of the counting service. */
  outside: number;
  /** How far the clock is ahead of the time. */
  ahead: number;
  /** The words of the mail that `fixture_read` gives. */
  mail: string;
  /** The module of this name never ends its start. */
  hangs?: string;
  /** A fault that `can_fail` has put in. */
  plant?: Plant;
}
export type Row = Record<string, string | number | null>;
/** What the test asks for: that time passes, or rows. The daemon holds its database alone, so only it can read them. */
export type Asked =
  | { n: number; move: number }
  /** From now on `XINU_FAULT` and `XINU_FAULT_FAIL` say this, so that pairing is over before a point can be met. */
  | { n: number; arm: { fault?: string; fails?: string } }
  /** What the program itself knows of what it uses, and the names of its tools. */
  | { n: number; stats: 'quick' | 'whole' }
  /** Starts a run that no message of the owner began, as an automation does. Nothing that ships can do this. */
  | { n: number; unattended: { threadId: string; text: string } }
  | { n: number; sql: string; params: (string | number)[] };
export interface Stats {
  /** The processor time since it started, its own and the kernel's for it. */
  cpuMs: number;
  rssMb: number;
  /** What the program holds. Only `whole` first collects all that it no longer uses, which costs it time. */
  heldMb: number;
  tools: string[];
}
export type Told =
  | { ready: true }
  /** `strays`: the hosts beyond this computer that anything here tried to reach. */
  | { n: number; rows?: Row[]; made?: string; stats?: Stats; error?: string; strays?: string[] };

const o = JSON.parse(process.argv[2] ?? '') as WorldOptions;
const clock = new MovableClock(o.ahead);
const hanging = (m: DaemonModule): DaemonModule => ({ ...m, work: () => new Promise(() => undefined) });
const planted = plantedIn(o.plant);
const service = serviceOn(o.outside, () => clock.now());
const fixtures = fixtureModule({ service: planted.service(service), mail: o.mail });
let host: Host | null = null;
const wire = (h: Host): void => {
  host = h;
  fixtures.wire(h);
};
const entries = (shipped: ModuleEntry[]): ModuleEntry[] => [
  ...shipped
    .map((e) => ({ ...e, module: besideVoices(e.module) }))
    .map((e) => (e.module.name === o.hangs ? { ...e, module: hanging(e.module) } : planted.entry(e))),
  { module: { ...fixtures, wire } },
];

/** As the scheduler of L19a will: a run for one occurrence, whose words are nobody's. */
function startUnattended(h: Host, o: { threadId: string; text: string }): string {
  const runId = idMaker(clock)('run');
  h.store.tx((t) => {
    t.prepare(
      `INSERT INTO runs (id, root_id, thread_id, bot, space, source, occurrence_id, mode, attended, state, model, lane, budget_micro,
         spent_micro, generation, created_at)
       SELECT ?1, ?1, id, bot, space, 'automation', ?4, 'ask', 0, 'queued', '', 'native', 0, 0, 0, ?2 FROM threads WHERE id = ?3`,
    ).run([runId, clock.now(), o.threadId, idMaker(clock)('occ')]);
    t.append({ type: 'run.state', threadId: o.threadId, payload: { runId, state: 'queued' } });
    t.putMessage({
      ...{ role: 'system', source: 'automation', origin: 'system', threadId: o.threadId, runId },
      blocks: [{ type: 'text', text: o.text }],
    });
  });
  h.port('engine').notify(o.threadId);
  return runId;
}
setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;
function statsOf(h: Host, all: boolean): Stats {
  const { user, system } = process.cpuUsage();
  const tools = h
    .port('toolRegistry')
    .all()
    .map((t) => t.name);
  const rssMb = process.memoryUsage.rss() / 2 ** 20;
  if (all) collect();
  const { heapUsed, external } = process.memoryUsage();
  return { cpuMs: (user + system) / 1000, rssMb, heldMb: (heapUsed + external) / 2 ** 20, tools };
}
const answer = (m: Asked): Told => {
  if ('move' in m) {
    clock.move(m.move);
    return { n: m.n };
  }
  if ('arm' in m) {
    process.env['XINU_FAULT'] = m.arm.fault ?? '';
    process.env['XINU_FAULT_FAIL'] = m.arm.fails ?? '';
    return { n: m.n };
  }
  if (host === null) return { n: m.n, error: 'the daemon has no store yet' };
  if ('stats' in m) return { n: m.n, stats: statsOf(host, m.stats === 'whole') };
  if ('unattended' in m) return { n: m.n, made: startUnattended(host, m.unattended) };
  const rows = host.store.readTx((r) => r.prepare(m.sql).all(m.params)) as Row[];
  return { n: m.n, rows };
};
process.on('message', (m: Asked) => {
  let told: Told;
  try {
    told = answer(m);
  } catch (e) {
    told = { n: m.n, error: String(e) };
  }
  process.send?.(strays.length === 0 ? told : { ...told, strays });
});
// The channel alone does not keep the program alive, and its end is the end of the test.
process.on('disconnect', () => process.exit(4));

const toTrash = trashIn(o.data);
await runProgram({ dir: dataDir(o.data), address: { port: o.port }, toTrash, clock, entries });
process.send?.({ ready: true } satisfies Told);
