import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ErrorCode, HelperMethod, HelperParams, HelperResults, Json, VmJobSeen } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import type { Helper } from '../../src/helper/client.ts';
import type { FixtureMap } from './fake-helper.ts';
import { wholeOf } from './fake-guest.ts';

const WORK = [
  ...(['vm.hold', 'vm.work_begin', 'vm.job_start', 'vm.job_look', 'vm.job_say', 'vm.job_end'] as const),
  ...(['vm.work_list', 'vm.work_get', 'vm.work_put'] as const),
];
type Method = (typeof WORK)[number];
const isMethod = (m: HelperMethod): m is Method => (WORK as readonly string[]).includes(m);

export interface FakeJob {
  asked: HelperParams['vm.job_start'];
  /** What it was given to read, once that is whole. */
  heard: string | null;
  out: string;
  state: VmJobSeen['state'];
  endedBy?: string;
  exitCode?: number;
  left?: string[];
}
interface Folder {
  in: Map<string, Buffer>;
  out: Map<string, Buffer>;
}

/** The account for work inside of a guest, with its helper. A test says what each program does there. */
export class FakeWork implements Helper {
  readonly jobs = new Map<string, FakeJob>();
  readonly folders = new Map<string, Folder>();
  /** The programs of vendors that were laid there. */
  readonly programs = new Map<string, Buffer>();
  readonly begins: HelperParams['vm.work_begin'][] = [];
  /** How long the guest was told to stay without a daemon, one after the other. */
  readonly holds: number[] = [];
  readonly calls: Method[] = [];
  /** What the canary found. */
  closed = true;
  /** The data folder of the daemon. */
  root = '';
  /** Runs when a program begins, with all that it has to read. Without a word of the test it goes on. */
  plays: (j: FakeJob, at: Folder) => void = () => undefined;
  /** Runs with each part that a program hears while it goes on, as one does that hears more than its first words. */
  hears: (j: FakeJob, part: string) => void = () => undefined;
  /** The next call of that kind ends like this. `after`: it was done all the same. */
  readonly fails = new Map<Method, { code: ErrorCode; after?: true }>();

  get fixtures(): FixtureMap {
    return Object.fromEntries(
      WORK.map((m) => [
        m,
        (p: Json) => {
          try {
            return this.#answer(m, p as never);
          } catch (e) {
            if (e instanceof XinuError) return { error: e.code };
            throw e;
          }
        },
      ]),
    );
  }
  async call<M extends HelperMethod>(m: M, p: HelperParams[M]): Promise<HelperResults[M]> {
    await Promise.resolve();
    if (!isMethod(m)) throw new XinuError('unsupported', `${m} is not played`);
    return this.#answer(m, p as never) as unknown as HelperResults[M];
  }

  /** The only one that runs, or the newest. */
  get last(): FakeJob {
    const job = [...this.jobs.values()].at(-1);
    if (job === undefined) throw new Error('nothing was started');
    return job;
  }
  /** The commands in the order in which they came. */
  get said(): string[] {
    return [...this.jobs.values()].map((j) => j.asked.argv.at(-1) ?? '');
  }
  ends(j: FakeJob, exitCode: number, out = ''): void {
    Object.assign(j, { state: 'over', endedBy: 'exit', exitCode, out: j.out + out });
  }
  folder(project: string): Folder {
    const found = this.folders.get(project) ?? { in: new Map(), out: new Map() };
    this.folders.set(project, found);
    return found;
  }

  #answer(m: Method, p: never): Json {
    this.calls.push(m);
    const fault = this.fails.get(m);
    this.fails.delete(m);
    if (fault !== undefined && fault.after === undefined) throw new XinuError(fault.code, 'as the test says');
    const answer = this.#do(m, p);
    if (fault !== undefined) throw new XinuError(fault.code, 'as the test says');
    return answer;
  }
  #do(m: Method, p: never): Json {
    const ok = { ok: true };
    switch (m) {
      case 'vm.hold': {
        const { seconds }: HelperParams['vm.hold'] = p;
        this.holds.push(seconds);
        return ok;
      }
      case 'vm.work_begin': {
        const asked: HelperParams['vm.work_begin'] = p;
        this.begins.push(asked);
        for (const [id, j] of this.jobs)
          if (!asked.jobs.includes(id) && j.state === 'running') Object.assign(j, { state: 'gone' });
        for (const id of this.folders.keys()) if (!asked.projects.includes(id)) this.folders.delete(id);
        return { closed: this.closed, jobs: asked.jobs.filter((id) => this.jobs.has(id)) };
      }
      case 'vm.job_start': {
        const asked: HelperParams['vm.job_start'] = p;
        if (this.jobs.get(asked.job)?.asked.attempt === asked.attempt) return ok;
        const job: FakeJob = { asked, heard: asked.talks === true ? null : '', out: '', state: 'running' };
        this.jobs.set(asked.job, job);
        // One that hears more while it runs has said something by itself before.
        if (asked.talks !== true || asked.argv.includes('login')) this.plays(job, this.folder(asked.project));
        return ok;
      }
      case 'vm.job_say': {
        const { job, data, last }: HelperParams['vm.job_say'] = p;
        const j = this.#job(job);
        const part = Buffer.from(data, 'base64').toString();
        j.heard = (j.heard ?? '') + part;
        if (last === true) this.plays(j, this.folder(j.asked.project));
        else this.hears(j, part);
        return ok;
      }
      case 'vm.job_look': {
        const { job, from, most }: HelperParams['vm.job_look'] = p;
        const j = this.jobs.get(job);
        if (j === undefined) return { state: 'gone', bytes: 0 };
        const out = Buffer.from(j.out);
        return {
          ...{ state: j.state, bytes: out.byteLength },
          ...(j.endedBy === undefined ? {} : { endedBy: j.endedBy }),
          ...(j.exitCode === undefined ? {} : { exitCode: j.exitCode }),
          ...(j.left === undefined ? {} : { left: j.left }),
          ...(most === 0 ? {} : { data: out.subarray(from, from + most).toString('base64') }),
        };
      }
      case 'vm.job_end': {
        const { job }: HelperParams['vm.job_end'] = p;
        const j = this.#job(job);
        if (j.state === 'running') Object.assign(j, { state: 'over', endedBy: 'stopped' });
        return ok;
      }
      case 'vm.work_list': {
        const { project }: HelperParams['vm.work_list'] = p;
        const entries = [...this.folder(project).out].map(([name, data]) => ({
          ...{ name, kind: 'file', bytes: data.byteLength },
        }));
        return { entries };
      }
      case 'vm.work_get': {
        const { project, name, hand, most }: HelperParams['vm.work_get'] = p;
        const data = this.folder(project).out.get(name);
        if (data === undefined) throw new XinuError('not_found', 'no such file');
        if (data.byteLength > most) throw new XinuError('too_large', 'more than it may have');
        writeFileSync(this.#hand(hand), data, { mode: 0o600 });
        return wholeOf(data) as unknown as Json;
      }
      case 'vm.work_put': {
        const { project, name, hand, bytes, sha256, program }: HelperParams['vm.work_put'] = p;
        const data = readFileSync(this.#hand(hand));
        const whole = wholeOf(data);
        if (whole.bytes !== bytes || whole.sha256 !== sha256) throw new XinuError('tool_failed', 'not whole');
        (program === true ? this.programs : this.folder(project).in).set(name, data);
        return ok;
      }
    }
  }
  #job(id: string): FakeJob {
    const found = this.jobs.get(id);
    if (found === undefined) throw new XinuError('not_found', 'there is no such job');
    return found;
  }
  #hand(hand: string): string {
    const folder = join(this.root, 'run', 'mac-work');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    return join(folder, hand);
  }
}
