import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { LIVE, estimate } from './live.ts';
import { type Metric, budgetOf, judge } from './metrics.ts';
import type { Said } from './say.ts';
import type { Results } from './table.ts';

const PS = '/bin/ps';
const TOP = '/usr/bin/top';
const DU = '/usr/bin/du';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const REST = 5 * MINUTE;
const EVERY = 10 * SECOND;
const STARTS = 10;
const LONGEST_START = 2 * MINUTE;
const LONGEST_TURN = 3 * MINUTE;

/** Ten small questions that need no tool, no memory and nothing of the owner's. */
const PROMPTS: readonly string[] = [
  'This is a measurement. Answer each question in one short sentence. What is 17 plus 25?',
  'Name three primary colours.',
  'How many days has a leap year?',
  'Put these in order: seven, two, five.',
  'What is the opposite of north?',
  'Spell the word "rhythm" backwards.',
  'Which is longer, a mile or a kilometre?',
  'What is a tenth of 340?',
  'Give a word that rhymes with "light".',
  'How many sides has a hexagon?',
];

/** What the script needs of the computer. Every program is started by its absolute path, with a list of arguments. */
export interface Hands {
  run(program: string, args: readonly string[], input?: string): Promise<string>;
  ask(question: string): Promise<boolean>;
  say(line: string): void;
  wait(ms: number): Promise<void>;
  now(): number;
}
export interface Where {
  /** The folder of `Xinu Host.app`. */
  app: string;
  data: string;
  /** Node and the `xinu` client that one pairing belongs to. */
  client: readonly [string, ...string[]];
  bot: string;
}

/** Nothing here belongs in CI, as root or in a place from which a commit could carry it away (rule 23). */
export function refusal(o: {
  env: Readonly<Record<string, string | undefined>>;
  platform: string;
  uid: number;
  out: string;
}): string | null {
  const ci = o.env['CI'];
  if ((ci !== undefined && ci !== '' && ci !== 'false') || o.env['GITHUB_ACTIONS'] !== undefined)
    return 'this measures the host, so it does not run in CI';
  if (o.platform !== 'darwin') return 'this measures the host, which is a Mac';
  if (o.uid === 0) return 'this needs no rights of an administrator; start it from the account of Xinu Host';
  if (inWorkingTree(o.out))
    return 'the numbers of the host stay outside every repository; give another --out';
  return null;
}

function inWorkingTree(folder: string): boolean {
  let at = resolve(folder);
  while (!existsSync(at)) at = dirname(at);
  for (at = realpathSync(at); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return true;
    if (dirname(at) === at) return false;
  }
}

export interface Program {
  pid: number;
  parent: number;
  mb: number;
  path: string;
}
/** The answer of `ps -axo pid=,ppid=,rss=,comm=`. */
export function programsIn(ps: string): Program[] {
  return ps.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m === null) return [];
    const [, pid, parent, kb, path = ''] = m;
    return [{ pid: Number(pid), parent: Number(parent), mb: Number(kb) / 1024, path }];
  });
}

/** The wake-ups since each program began, from the answer of `top -l 1 -stats pid,idlew`. */
export function wakeupsIn(top: string): Map<number, number> {
  const all = new Map<number, number>();
  for (const line of top.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)[+-]?\s*$/.exec(line);
    if (m !== null) all.set(Number(m[1]), Number(m[2]));
  }
  return all;
}

const isChrome = (p: Program): boolean => /\/(Google Chrome|Chromium)[^/]*\.app\//.test(p.path);
function treeOf(root: Program, all: readonly Program[], without: (p: Program) => boolean): Program[] {
  const below = all.filter((p) => p.parent === root.pid && p.pid !== root.pid && !without(p));
  return [root, ...below.flatMap((p) => treeOf(p, all, without))];
}

export interface Ours {
  daemon: Program[];
  helper: Program[];
}
/** Our two programs with what each has started, found by their paths. The chat app is another one (rule 24). */
export function ours(all: readonly Program[], app: string): Ours {
  const daemon = all.find((p) => p.path === join(app, 'Contents/Resources/daemon/xinud'));
  const helper = all.find((p) => p.path === join(app, 'Contents/MacOS/Xinu Host'));
  return {
    daemon: daemon === undefined ? [] : treeOf(daemon, all, isChrome),
    helper: helper === undefined ? [] : treeOf(helper, all, (p) => isChrome(p) || p.pid === daemon?.pid),
  };
}
const memory = (tree: readonly Program[]): number => tree.reduce((n, p) => n + p.mb, 0);

interface Usage {
  byDay: { day: string; costMicro: number }[];
  assumedFree: { count: number };
}
/** The report states costs and no count. So one that changed says "at least one request", and one that did not, none. */
export function requestsBetween(before: Usage, after: Usage): 0 | 1 {
  const was = new Map(before.byDay.map((d) => [d.day, d.costMicro]));
  const dearer = after.byDay.some((d) => d.costMicro > (was.get(d.day) ?? 0));
  return dearer || after.assumedFree.count > before.assumedFree.count ? 1 : 0;
}

/** What one turn left in the thread of the measurement: how many blocks its answer has. */
function answered(read: string, runId: string): number {
  return read
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as { role?: string; runId?: string; blocks?: unknown[] })
    .filter((m) => m.role === 'bot' && m.runId === runId)
    .reduce((n, m) => n + (m.blocks?.length ?? 0), 0);
}

export interface HostResults extends Results {
  /** For the growth of the folder at the next run. */
  dataMb: number | null;
}

/** A step that could not be done to its end: its numbers are not taken, and the others go on. */
class NotDone extends Error {}

class Measurement {
  readonly said: Said[] = [];
  readonly why = new Map<string, string>();
  readonly #h: Hands;
  readonly #at: Where;

  constructor(h: Hands, at: Where) {
    this.#h = h;
    this.#at = at;
  }

  /** The step asks first. One that the owner skips, or that breaks, leaves its numbers untaken with the reason. */
  async step(question: string, ids: readonly string[], take: () => Promise<Record<string, number>>) {
    if (!(await this.#h.ask(question))) return this.#leave(ids, 'the owner skipped this step');
    try {
      for (const [id, value] of Object.entries(await take())) this.said.push({ id, value, samples: 1 });
    } catch (e) {
      const reason = e instanceof NotDone ? e.message : 'a program that it needs did not answer';
      this.#h.say(`  not measured: ${reason}`);
      this.#leave(ids, reason);
    }
  }
  #leave(ids: readonly string[], reason: string): void {
    for (const id of ids) this.why.set(id, reason);
  }

  async #ours(): Promise<Ours> {
    const all = await this.#h.run(PS, ['-axo', 'pid=,ppid=,rss=,comm=']);
    return ours(programsIn(all), this.#at.app);
  }
  async #running(): Promise<Ours> {
    const now = await this.#ours();
    if (now.daemon.length === 0 || now.helper.length === 0) throw new NotDone('Xinu Host does not run');
    return now;
  }
  async #client(args: readonly string[], input?: string): Promise<string> {
    const [program, ...first] = this.#at.client;
    return this.#h.run(program, [...first, '--json', ...args], input);
  }
  async #usage(): Promise<Usage> {
    return JSON.parse(await this.#client(['usage'])) as Usage;
  }

  /** The time from the last moment without a daemon to the first request that it accepted, so never too short. */
  async restart(): Promise<number> {
    await this.#h.run(join(this.#at.app, 'Contents/MacOS/xinu-stop'), []);
    if ((await this.#ours()).daemon.length > 0) throw new NotDone('Xinu Host did not stop');
    this.#h.say('  Stopped. Now open Xinu Host and choose Start.');
    let without = this.#h.now();
    const asked = without;
    for (;;) {
      const at = this.#h.now();
      if ((await this.#ours()).daemon.length > 0) break;
      if (at - asked > REST) throw new NotDone('nobody started Xinu Host again');
      without = at;
      await this.#h.wait(50);
    }
    for (;;) {
      try {
        await this.#client(['diagnose']);
        return this.#h.now() - without;
      } catch {
        if (this.#h.now() - without > LONGEST_START) throw new NotDone('the daemon accepted no request');
        await this.#h.wait(50);
      }
    }
  }

  /** The highest of the samples of five minutes, after five minutes of rest. */
  async memory(when: 'cold' | 'used'): Promise<Record<string, number>> {
    this.#h.say('  Ten minutes. Leave Xinu Bot alone.');
    await this.#h.wait(REST);
    const most = { daemon: 0, helper: 0 };
    for (const end = this.#h.now() + REST; this.#h.now() < end; await this.#h.wait(EVERY)) {
      const { daemon, helper } = await this.#running();
      most.daemon = Math.max(most.daemon, memory(daemon));
      most.helper = Math.max(most.helper, memory(helper));
    }
    return { [`daemon.rss_${when}`]: most.daemon, [`helper.rss_${when}`]: most.helper };
  }

  async trace(): Promise<void> {
    const { id } = JSON.parse(await this.#client(['new', this.#at.bot, 'personal'])) as { id: string };
    for (const [i, prompt] of PROMPTS.entries()) {
      const { runId } = JSON.parse(await this.#client(['send', id], prompt)) as { runId: string };
      const began = this.#h.now();
      for (let had = 0; ;) {
        await this.#h.wait(5 * SECOND);
        const has = answered(await this.#client(['read', id]), runId);
        if (has > 0 && has === had) break;
        if (this.#h.now() - began > LONGEST_TURN) throw new NotDone(`turn ${i + 1} had no answer`);
        had = has;
      }
      this.#h.say(`  turn ${i + 1} of ${PROMPTS.length}`);
    }
  }

  async idleHour(): Promise<Record<string, number>> {
    this.#h.say('  One hour. Leave Xinu Bot alone, on every device.');
    const wakeups = async (tree: readonly Program[]): Promise<Map<number, number>> => {
      const all = wakeupsIn(await this.#h.run(TOP, ['-l', '1', '-stats', 'pid,idlew']));
      return new Map(tree.map((p) => [p.pid, all.get(p.pid) ?? 0]));
    };
    const both = ({ daemon, helper }: Ours): Program[] => [...daemon, ...helper];
    const first = await this.#running();
    const [usage, woken] = [await this.#usage(), await wakeups(both(first))];
    let children = 0;
    for (const end = this.#h.now() + 60 * MINUTE; this.#h.now() < end; await this.#h.wait(EVERY)) {
      const { daemon } = await this.#running();
      if (daemon[0]?.pid !== first.daemon[0]?.pid) throw new NotDone('the daemon started again');
      children = Math.max(children, daemon.length - 1);
    }
    const now = await wakeups(both(await this.#running()));
    const more = [...now].reduce((n, [pid, count]) => n + count - (woken.get(pid) ?? 0), 0);
    return {
      'host.idle_model_calls': requestsBetween(usage, await this.#usage()),
      'host.idle_children': children,
      'idle.wakeups': more,
    };
  }

  async folder(): Promise<number> {
    const kb = Number.parseInt(await this.#h.run(DU, ['-sk', this.#at.data]), 10);
    if (!Number.isFinite(kb)) throw new NotDone('the size of the data folder is unknown');
    return kb / 1024;
  }
}

/** The highest cost of the ten turns: at the dearest of the providers, with every request as long as in the trace. */
async function highestCost(): Promise<number> {
  const load = await LIVE['cache-share']?.();
  const known = load == null ? [] : estimate(load).flatMap((e) => (e.dollars === null ? [] : [e.dollars]));
  if (known.length === 0) throw new Error('no price is known for the trace');
  return Math.max(...known);
}

/** All steps of rule 25, in its order. */
export async function measureHost(
  h: Hands,
  at: Where,
  o: { commit: string; fixtures: string; previous: HostResults | null },
): Promise<HostResults> {
  const m = new Measurement(h, at);
  const startedAt = new Date(h.now()).toISOString();

  const cold = ['daemon.rss_cold', 'helper.rss_cold'];
  await m.step(
    'Memory after a start. This stops Xinu Host, and you start it again. Go on?',
    cold,
    async () => {
      await m.restart();
      return m.memory('cold');
    },
  );
  const cost = (await highestCost()).toFixed(2);
  const trace = `Memory after use. Ten short questions go to ${at.bot} in a new Personal thread, which costs at most about ${cost} dollars. Send them?`;
  await m.step(trace, ['daemon.rss_used', 'helper.rss_used'], async () => {
    await m.trace();
    return m.memory('used');
  });
  const idle = ['host.idle_model_calls', 'host.idle_children', 'idle.wakeups'];
  await m.step('One hour at rest. Go on?', idle, () => m.idleHour());

  let dataMb: number | null = null;
  await m.step(
    'The size of the data folder, of which no file is read. Go on?',
    ['disk.growth_day'],
    async () => {
      dataMb = await m.folder();
      const { previous } = o;
      const days = previous === null ? 0 : (Date.parse(startedAt) - Date.parse(previous.startedAt)) / DAY;
      if (previous === null || previous.dataMb === null || days < 1)
        throw new NotDone('it needs a run from at least a day before');
      return { 'disk.growth_day': (dataMb - previous.dataMb) / days };
    },
  );
  let slowest = 0;
  for (let i = 1; i <= STARTS; i++) {
    let took = 0;
    const before = m.why.size;
    await m.step(`Start ${i} of ${STARTS}. This stops Xinu Host. Go on?`, ['startup.ms'], async () => {
      took = await m.restart();
      return {};
    });
    // Nine starts are not the slowest of ten.
    if (m.why.size > before) break;
    slowest = Math.max(slowest, took);
    if (i === STARTS) m.said.push({ id: 'startup.ms', value: slowest, samples: STARTS });
  }

  const metrics = judge(m.said, {
    ...{ commit: o.commit, at: startedAt },
    why: (b) => m.why.get(b.id) ?? 'measured elsewhere',
  }).filter((x) => x.place === 'host');
  return {
    ...{ schema: 1, commit: o.commit, startedAt, seed: 0, fixtures: o.fixtures },
    ...{ metrics, journeys: [], dataMb },
  };
}

/** Whether a run can be the baseline: all is measured that one run by itself can measure. */
export const isComplete = (metrics: readonly Metric[]): boolean =>
  metrics.every(
    (m) => m.status !== 'not_measured' || m.id === 'disk.growth_day' || budgetOf(m.id)?.missing !== undefined,
  );
