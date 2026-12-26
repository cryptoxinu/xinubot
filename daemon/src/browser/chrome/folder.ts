import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pause, withDeadline } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { BrowserSystem, Proc } from './system.ts';

/** So long may the library wait for the first word of a Chrome. */
export const START_MS = 60_000;
/** From the order to end until nothing of it is left. */
export const GONE_MS = 10_000;
const LOOK_MS = 250;
/** So long may one answer of the Mac take. */
const ANSWER_MS = 25_000;
/** So often in a row the Mac may not say which processes there are. */
const MOST_SILENT = 4;

export interface FolderParts {
  clock: Clock;
  system: Pick<BrowserSystem, 'processesOf' | 'end' | 'boot'>;
  /** Where Stop finds what to end: `run/processes`. */
  records: string;
}
interface Launch {
  /** In seconds, as the Mac gives the start of a process. */
  since: number;
  /** What the library knows of it. */
  how: 'pending' | 'open' | 'failed';
  /** Its first process was seen. A launch has one, which leads a group of its own. */
  isSeen: boolean;
}

/**
 * One profile folder, for as long as one start and its Chrome have it. Whatever ends a process of a browser goes through
 * here, and there is one rule for whose it is. Ours are the child of this program that came with the launch, one that our own
 * record names, and what hangs below them or is in their group. That a process is young or names the folder says nothing.
 * Ours is over when it was seen and is gone, or when the library says that nothing came of it. A Mac that does not answer
 * has not said that nothing is there.
 */
export class ProfileFolder {
  readonly #p: FolderParts;
  readonly path: string;
  /** By number and start. */
  readonly #own = new Set<string>();
  /** The first of each group of ours: its number, and when it began. */
  readonly #leaders = new Map<number, number>();
  #launch: Launch | null = null;
  #clearing: Promise<'gone' | 'other'> | null = null;
  #isClear = true;
  #isReleased = false;

  constructor(p: FolderParts, path: string) {
    [this.#p, this.path] = [p, path];
  }

  /** Nothing that was begun here can still be there, or come. */
  get isClear(): boolean {
    return this.#isClear;
  }
  /** Another one may have the folder: from here on this one ends nothing there. */
  release(): void {
    this.#isReleased = true;
  }
  #mayAct(): void {
    if (this.#isReleased) throw new XinuError('tool_failed', 'this start of the browser is over');
  }

  /** What a crash has left of a Chrome of ours is ended, by our record of it. Anybody else's stands, as does its lock. */
  async prepare(signal: AbortSignal): Promise<void> {
    const there = await this.#look();
    if (there.length === 0) return;
    const boot = await this.#p.system.boot().catch(() => '');
    for (const pid of new Set(there.map((p) => p.pgid))) {
      const startedAt = await this.#recorded(pid, boot);
      signal.throwIfAborted();
      this.#mayAct();
      if (startedAt === null) continue;
      // Somebody who has that number by now, and began at another time, is not made ours by this.
      this.#leads(pid, startedAt);
    }
    if (this.#isClear || (await this.clear()) === 'other')
      throw new XinuError('conflict', 'another program uses the profile of the browser', {
        reason: 'beside',
      });
  }
  async #recorded(pid: number, boot: string): Promise<number | null> {
    try {
      const text = await readFile(join(this.#p.records, `${pid}.json`), 'utf8');
      const r = JSON.parse(text) as { role?: unknown; startedAt?: unknown; boot?: unknown };
      const isOfNow = r.boot === undefined || boot === '' || r.boot === boot;
      return r.role === 'browser' && typeof r.startedAt === 'number' && isOfNow ? r.startedAt : null;
    } catch {
      return null;
    }
  }

  /** The library begins a Chrome here. `launch` settles when it knows how that went, which can be never. */
  begins(launch: Promise<unknown>): void {
    const since = Math.floor(this.#p.clock.now() / 1000) - 1;
    const one: Launch = { since, how: 'pending', isSeen: false };
    [this.#launch, this.#isClear] = [one, false];
    launch.then(
      () => void (one.how = 'open'),
      () => void (one.how = 'failed'),
    );
  }

  /** The processes of ours. */
  async processes(): Promise<Proc[]> {
    return (await this.#look()).filter((p) => this.#isOwn(p));
  }

  /**
   * Ends what is ours, and resolves when it is over. `other`: a process is there that nobody can show to be ours, and it was
   * let be. Fails when it cannot be shown to be over. However many ask at a time, one does it.
   */
  clear(): Promise<'gone' | 'other'> {
    if (this.#isClear) return Promise.resolve('gone');
    this.#clearing ??= this.#clear().finally(() => (this.#clearing = null));
    return this.#clearing;
  }
  async #clear(): Promise<'gone' | 'other'> {
    const { clock, system } = this.#p;
    const began = clock.elapsed();
    for (let [signals, silent] = [0, 0]; ; await pause(clock, LOOK_MS)) {
      try {
        // What is known before the look: one that comes to be while the Mac answers is not in its answer.
        const how = this.#launch?.how;
        const all = await this.#look();
        this.#mayAct();
        const mine = all.filter((p) => this.#isOwn(p));
        if (mine.length === 0 && this.#isOver(how, all)) {
          [this.#launch, this.#isClear] = [null, true];
          this.#own.clear();
          this.#leaders.clear();
          return all.length === 0 ? 'gone' : 'other';
        }
        if (mine.length > 0)
          await system.end(mine, signals++ === 0 ? 'SIGTERM' : 'SIGKILL', () => !this.#isReleased);
        silent = 0;
      } catch (e) {
        this.#mayAct();
        // A Mac that is full of other work can be too slow to say it: it is asked again, or they would stay.
        if (++silent >= MOST_SILENT) throw e;
        // Its silence is not the time that a Chrome has to end.
        continue;
      }
      const most = this.#launch?.how === 'pending' && !this.#launch.isSeen ? START_MS + GONE_MS : GONE_MS;
      // Nobody is given up on who was not told to end.
      if (signals !== 1 && signals !== 2 && clock.elapsed() - began > most)
        throw new XinuError('conflict', 'the browser does not come to its end');
    }
  }
  /** Nothing of ours is there: was its first process seen, or can none come? One that did open and left nobody is gone too. */
  #isOver(how: Launch['how'] | undefined, all: readonly Proc[]): boolean {
    const l = this.#launch;
    return l === null || l.isSeen || how === 'failed' || (how === 'open' && all.length === 0);
  }

  async #look(): Promise<Proc[]> {
    const { clock, system } = this.#p;
    const said = system.processesOf(this.path, new Set(this.#leaders.keys()));
    const silent = (): Error =>
      new XinuError('tool_failed', 'the Mac does not say which processes there are');
    const all = await withDeadline(clock, ANSWER_MS, said, silent);
    const l = this.#launch;
    // The library gives a Chrome a group of its own. Whatever else this program runs is in its group, and is no browser.
    const isFirst = (p: Proc): boolean =>
      l?.isSeen === false && p.ppid === process.pid && p.pgid === p.pid && p.startedAt >= l.since;
    const first = all.find(isFirst);
    if (l !== null && first !== undefined) {
      l.isSeen = true;
      this.#leads(first.pid, first.startedAt);
    }
    for (let before = -1; before !== this.#own.size;) {
      before = this.#own.size;
      const own = all.filter((p) => this.#isOwn(p));
      for (const p of all)
        if (own.some((x) => x.pid === p.ppid) || this.#isInGroup(p, all)) this.#own.add(nameOf(p));
    }
    return all;
  }
  #leads(pid: number, startedAt: number): void {
    this.#leaders.set(pid, startedAt);
    this.#isClear = false;
    this.#own.add(nameOf({ pid, startedAt }));
  }
  /** Of a group whose first is ours, or was and is gone. A number that somebody else has by now makes nothing ours. */
  #isInGroup(p: Proc, all: readonly Proc[]): boolean {
    const since = this.#leaders.get(p.pgid);
    if (since === undefined || p.startedAt < since) return false;
    const first = all.find((x) => x.pid === p.pgid);
    return first === undefined || this.#isOwn(first);
  }
  #isOwn(p: Proc): boolean {
    return this.#own.has(nameOf(p));
  }
}

const nameOf = (p: Pick<Proc, 'pid' | 'startedAt'>): string => `${p.pid} ${p.startedAt}`;
