import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type Manifest, digestOf } from '../../src/access/manifest.ts';
import { accessModule } from '../../src/access/module.ts';
import { PRESENT, WORK_MANIFEST } from '../../src/access/rows.ts';
import { macModule } from '../../src/desk/module.ts';
import { deskWorkModule } from '../../src/desk/work-module.ts';
import type { Talk } from '../kept/part.ts';
import { finds, plays } from '../kept/talk.ts';
import type { FakeGuest } from './fake-guest.ts';
import { type FakeJob, FakeWork } from './fake-work.ts';
import { startFixtureWeb } from './fixture-web.ts';
import { until } from './model-lab.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import { SENTENCE, VmHost, set } from './vm-host.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

const GIB = 1024 ** 3;

export interface WorkLab {
  d: WholeDaemon;
  vm: VmHost;
  work: FakeWork;
  /** Every job whose row stands, oldest first. */
  jobs(): Record<string, unknown>[];
}
export interface WorkLabOptions {
  /** The switch of the work. */
  isOpen?: boolean;
  desktop?: FakeGuest;
  /** The guest and its account that an earlier daemon has left, with its data folder. */
  left?: Pick<WorkLab, 'vm' | 'work'> & { root: string };
  start?: number;
  look?: number;
}

/** One use of the tool. */
export const does = (operation: string, args: JsonObject): Turn => finds('own_mac', operation, args);
/** The id of a job, as the model reads it in the answers that it got. */
export const jobIn = (seen: Seen): string =>
  seen.blocks.flatMap((b) => b.body.match(/djb_[0-9A-Z]{26}/g) ?? []).at(-1) ?? 'djb_none';
/** All that tools have answered so far. */
export const answersIn = (seen: Seen): string =>
  seen.blocks.flatMap((b) => (b.type === 'tool_result' ? [b.body] : [])).join('\n');

/** The present list of what full access turns on, with this work in it. */
function listsWithWork(folder: string): string {
  const others = PRESENT.on.filter((r) => !WORK_MANIFEST.on.some((w) => w.rowId === r.rowId));
  const list: Manifest = { ...PRESENT, on: [...others, ...WORK_MANIFEST.on] };
  const at = join(folder, 'tmp', 'lists');
  // The first thing in the data folder, which nobody else may open.
  mkdirSync(at, { recursive: true, mode: 0o700 });
  writeFileSync(join(at, `${digestOf(list)}.json`), JSON.stringify(list));
  return at;
}

type Whole = NonNullable<Parameters<typeof wholeDaemon>[2]>;
type Swap = NonNullable<Whole['swap']>;
/** The parts of a whole daemon that make a Mac of the bot's own, in which a test says what each program does. */
export async function macForWork(t: TestContext, o: WorkLabOptions = {}) {
  const vm = o.left?.vm ?? new VmHost();
  vm.about = { guestSpace: 'personal', guestOs: '27.0' };
  vm.first = 'ready';
  const work = o.left?.work ?? new FakeWork();
  const isOpen = o.isOpen ?? true;
  const swap: Swap = (m, folder) => {
    work.root = folder;
    if (m.name === 'mac') {
      if (o.desktop) o.desktop.root = folder;
      return macModule({ folder, isWorkOpen: isOpen, areHandsOpen: o.desktop !== undefined });
    }
    // The list of the day of the switch, so that a test can turn full access on for this work, too.
    if (m.name === 'access' && isOpen) return accessModule({ folder: listsWithWork(folder) });
    if (m.name !== 'desk-work') return m;
    const program = (name: string): Promise<string> => {
      const path = join(folder, 'tmp', name);
      mkdirSync(join(folder, 'tmp'), { recursive: true });
      writeFileSync(path, 'the program of the vendor');
      return Promise.resolve(path);
    };
    const holdMs = { start: o.start ?? 20_000, look: o.look ?? 20_000 };
    return deskWorkModule({ folder, isOpen, program, holdMs });
  };
  /** The owner has signed for that Mac, and this one has room for it. */
  const allows = async (d: WholeDaemon): Promise<void> => {
    await d.host.need('mac');
    d.mac.macMemory = { freeBytes: 30 * GIB, pressure: 1, swappedOutBytes: 0 };
    d.mac.freeOutside = 200e9;
    if (o.left !== undefined) return;
    await set(d, 'mac:licence_confirmed', { at: 1, text: SENTENCE });
    await set(d, 'mac:personal:enabled', true);
  };
  const parts = {
    fixtures: { ...vm.fixtures, ...work.fixtures, ...o.desktop?.fixtures },
    swap,
    web: await startFixtureWeb(t),
  };
  return { vm, work, parts, allows };
}

/** The daemon with every module that ships, and that Mac. */
export async function workLab(t: TestContext, talk: Talk, o: WorkLabOptions = {}): Promise<WorkLab> {
  const { vm, work, parts, allows } = await macForWork(t, o);
  const d = await wholeDaemon(t, plays(talk), {
    ...parts,
    ...(o.left === undefined ? {} : { root: o.left.root }),
  });
  await allows(d);
  return { d, vm, work, jobs: () => d.rows('SELECT * FROM desk_jobs ORDER BY rowid') };
}
export const begun = async (x: Pick<WorkLab, 'work'>, n: number): Promise<FakeJob> => {
  await until(`${n} jobs were started`, () => x.work.jobs.size >= n, 60_000);
  return x.work.last;
};
