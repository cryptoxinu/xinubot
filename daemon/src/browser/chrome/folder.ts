import fs, { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pause, withDeadline } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { ChromeGroup } from './group.ts';
import {
  type BrowserSystem,
  type ExecutablePin,
  type Proc,
  identifiable,
  matchesExecutable,
  sameProcess,
} from './system.ts';

/** So long may the library wait for the first word of a Chrome. */
export const START_MS = 60_000;
/** From the order to end until nothing of it is left. */
export const GONE_MS = 10_000;
const LOOK_MS = 250;
const GROUP_LOOK_MS = 10;
const MAIN_LOOKS = 5;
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
  executable: ExecutablePin;
  marker: string;
  /** What the library knows of it. */
  how: 'pending' | 'open' | 'failed';
  group: ChromeGroup | null;
  /** Its group was ended and nobody is in it. Whoever waits for this Chrome, a page or the Mac has nothing more to wait for. */
  emptied: AbortController;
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
  readonly #own = new Map<number, Proc>();
  /** The first of each group of ours: its number, and when it began. */
  readonly #leaders = new Map<number, Pick<Proc, 'startedAt' | 'startedMicros'>>();
  #launch: Launch | null = null;
  #clearing: Promise<'gone' | 'other'> | null = null;
  #isClear = true;
  #occupied = false;
  #publishing: Promise<void> | null = null;
  readonly #records = new Map<string, string>();
  #stopped = false;
  #isReleased = false;

  constructor(p: FolderParts, path: string) {
    [this.#p, this.path] = [p, path];
  }

  /** Nothing that was begun here can still be there, or come. */
  get isClear(): boolean {
    return this.#isClear;
  }
  get occupied(): boolean {
    return this.#occupied;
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
    this.#occupied = there.length > 0;
    if (!this.#occupied) return;
    const boot = await this.#p.system.boot().catch(() => '');
    for (const pid of new Set(there.map((p) => p.pgid))) {
      const file = join(this.#p.records, `${pid}.json`);
      const start = await this.#recorded(pid, boot, file);
      signal.throwIfAborted();
      this.#mayAct();
      if (start === null) continue;
      const leader = there.find((p) => p.pid === pid);
      if (leader !== undefined) {
        if (
          leader.pgid !== pid ||
          leader.startedAt !== start.startedAt ||
          leader.startedMicros !== start.startedMicros ||
          !identifiable(leader)
        )
          continue;
        this.#own.set(pid, leader);
      }
      this.#leaders.set(pid, start);
      this.#records.set(file, start.text);
      this.#isClear = false;
      // The next lookup can be cancelled after a helper has changed both parent and group.
      this.#remember(there, false);
    }
    if (this.#isClear || (await this.clear()) === 'other') throw occupied();
  }
  async #recorded(
    pid: number,
    boot: string,
    file: string,
  ): Promise<{ startedAt: number; startedMicros: number; text: string } | null> {
    if (boot.trim() === '' || pid <= 1 || pid === process.pid) return null;
    try {
      const text = await readFile(file, 'utf8');
      const r = JSON.parse(text) as Record<string, unknown>;
      const [startedAt, startedMicros] = [r['startedAt'], r['startedMicros']];
      if (
        r['role'] !== 'browser' ||
        r['pid'] !== pid ||
        r['group'] !== true ||
        r['boot'] !== boot ||
        typeof startedAt !== 'number' ||
        !Number.isSafeInteger(startedAt) ||
        startedAt <= 0 ||
        typeof startedMicros !== 'number' ||
        !Number.isInteger(startedMicros) ||
        startedMicros < 0 ||
        startedMicros >= 1_000_000
      )
        return null;
      return { startedAt, startedMicros, text };
    } catch {
      return null;
    }
  }

  /** The library begins a Chrome here. `launch` settles when it knows how that went, which can be never. */
  begins(
    launch: Promise<unknown>,
    executable: ExecutablePin,
    marker: string,
    launchAt = this.#p.clock.now(),
    group: ChromeGroup | null = null,
  ): void {
    this.#stopped = false;
    const since = Math.floor(launchAt / 1000) - 1;
    const one: Launch = {
      ...{ since, executable, marker, group, how: 'pending', isSeen: false },
      emptied: new AbortController(),
    };
    [this.#launch, this.#isClear] = [one, false];
    launch.then(
      () => void (one.how = 'open'),
      () => void (one.how = 'failed'),
    );
  }

  stopRecording(): void {
    this.#stopped = true;
  }

  /** Of the Chrome that was begun here last: its group was ended, and that end was seen. */
  get emptied(): AbortSignal | undefined {
    return this.#launch?.emptied.signal;
  }
  /**
   * The same as `clear` for whoever has no time to ask the Mac what is there: the whole group ends with one signal, and its
   * end is seen without an answer of anybody. `signal`: nobody waits any more.
   */
  async endGroup(signal: AbortSignal): Promise<void> {
    const launch = this.#launch;
    if (launch !== null && launch.group !== null && !this.#isClear && !this.#isReleased) {
      const { group, emptied } = launch;
      group.end();
      while (!group.isOver) {
        if (signal.aborted) return;
        await pause(this.#p.clock, GROUP_LOOK_MS, signal);
      }
      // One that went out of the group, or that we never held as our child, only the Mac can tell of.
      const isHeld = group.id !== null || launch.how !== 'open';
      if (isHeld && [...this.#own.values()].every((p) => p.pgid === group.id))
        emptied.abort(new XinuError('tool_failed', 'this browser has ended'));
    }
    await this.clear();
  }

  /** A late boot answer has no right to publish. Once a write begins, clear waits for it. */
  async record(main: Proc, signal: AbortSignal): Promise<void> {
    const launch = this.#launch;
    const boot = await this.#p.system.boot();
    const { pid, startedAt, startedMicros } = main;
    const check = (): void => {
      signal.throwIfAborted();
      this.#mayAct();
      if (this.#stopped || launch === null || launch !== this.#launch || !this.#isOwn(main))
        throw new XinuError('tool_failed', 'this start of the browser is over');
    };
    check();
    if (boot.trim() === '' || startedMicros === undefined)
      throw new XinuError('tool_failed', 'the Mac cannot identify this start of the browser');
    const file = join(this.#p.records, `${pid}.json`);
    const text = JSON.stringify({ pid, startedAt, startedMicros, boot, role: 'browser', group: true });
    const publish = async (): Promise<void> => {
      await mkdir(this.#p.records, { recursive: true, mode: 0o700 });
      check();
      try {
        await writeFile(`${file}.new`, text, { mode: 0o600 });
        check();
        await fs.rename(`${file}.new`, file);
        this.#records.set(file, text);
      } finally {
        await rm(`${file}.new`, { force: true });
      }
    };
    this.#publishing = publish();
    try {
      await this.#publishing;
      check();
    } finally {
      this.#publishing = null;
    }
  }

  async main(signal: AbortSignal): Promise<Proc | undefined> {
    const launch = this.#launch;
    // The context can open before the first snapshot shows the leader's arguments.
    for (let attempt = 1; ; attempt++) {
      signal.throwIfAborted();
      this.#mayAct();
      if (launch === null || launch !== this.#launch || this.#stopped) return undefined;
      const mine = await this.processes();
      signal.throwIfAborted();
      if (launch !== this.#launch || this.#stopped || this.#isReleased) return undefined;
      if (launch.isSeen || attempt === MAIN_LOOKS) return mine.find((p) => this.#leaders.has(p.pid));
      await pause(this.#p.clock, LOOK_MS, signal);
    }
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
    if (this.#isClear) return Promise.resolve(this.#occupied ? 'other' : 'gone');
    this.stopRecording();
    this.#clearing ??= this.#clear().finally(() => (this.#clearing = null));
    return this.#clearing;
  }
  async #clear(): Promise<'gone' | 'other'> {
    const { clock, system } = this.#p;
    // Publication errors go to the starter. A failed write must not prevent process cleanup.
    if (this.#publishing !== null) await this.#publishing.catch(() => undefined);
    const began = clock.elapsed();
    for (let [signals, silent] = [0, 0]; ; await pause(clock, LOOK_MS, this.emptied)) {
      try {
        // What is known before the look: one that comes to be while the Mac answers is not in its answer.
        const launch = this.#launch;
        const how = launch?.how;
        const seen = launch?.isSeen;
        const known = this.#own.size;
        const isEmptied = launch?.emptied.signal.aborted === true;
        const all = isEmptied ? [] : await this.#look();
        this.#mayAct();
        // Send the original identity, including the launch pin, for the last lookup before signalling.
        const mine = all.flatMap((p) => {
          const known = this.#own.get(p.pid);
          return known !== undefined && sameProcess(known, p) ? [known] : [];
        });
        if (
          mine.length === 0 &&
          launch === this.#launch &&
          known === this.#own.size &&
          (isEmptied ||
            launch === null ||
            seen === true ||
            how === 'failed' ||
            (how === 'open' && all.length === 0))
        ) {
          for (const [file, text] of this.#records) {
            const current = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
              if (e.code !== 'ENOENT') throw e;
              return null;
            });
            this.#mayAct();
            if (known !== this.#own.size) break;
            if (current === text) await rm(file, { force: true });
            this.#records.delete(file);
          }
          if (known !== this.#own.size) continue;
          // One that the library may still begin is ended at its birth.
          if (how !== 'pending' || seen === true) launch?.group?.forget();
          [this.#launch, this.#isClear] = [null, true];
          this.#own.clear();
          this.#leaders.clear();
          this.#occupied = all.length > 0;
          return this.#occupied ? 'other' : 'gone';
        }
        if (mine.length > 0) {
          const may = (): boolean => !this.#isReleased && launch?.emptied.signal.aborted !== true;
          await untilEmptied(system.end(mine, signals++ === 0 ? 'SIGTERM' : 'SIGKILL', may), launch);
        }
        silent = 0;
      } catch (e) {
        this.#mayAct();
        // Its group has ended meanwhile, and then no answer is needed.
        if (e === this.emptied?.reason) continue;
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
  async #look(): Promise<Proc[]> {
    const { clock, system } = this.#p;
    const l = this.#launch;
    const said = system.processesOf(this.path, new Set(this.#leaders.keys()), new Set(this.#own.keys()));
    const silent = (): Error =>
      new XinuError('tool_failed', 'the Mac does not say which processes there are');
    const all = await withDeadline(clock, ANSWER_MS, untilEmptied(said, l), silent);
    if (l !== this.#launch || this.#isReleased) return [];
    const first = all.find(
      (p) =>
        l?.isSeen === false &&
        p.ppid === process.pid &&
        p.pgid === p.pid &&
        p.startedAt >= l.since &&
        identifiable(p) &&
        ` ${p.command} `.includes(` ${l.marker} `) &&
        ` ${p.command} `.includes(` --user-data-dir=${this.path} `) &&
        matchesExecutable(l.executable, p.executable),
    );
    if (l !== null && first !== undefined) {
      l.isSeen = true;
      this.#leaders.set(first.pid, first);
      this.#own.set(first.pid, { ...first, pin: l.executable });
    }
    this.#remember(all, true);
    return all;
  }
  #remember(all: readonly Proc[], wholeGroups: boolean): void {
    // Seen right after its birth, a helper still has the program of whoever began it. It is the same one with its own.
    for (const p of all) {
      const known = this.#own.get(p.pid);
      if (known !== undefined && known.pin === undefined && hasSameBirth(known, p)) this.#own.set(p.pid, p);
    }
    for (let before = -1; before !== this.#own.size;) {
      before = this.#own.size;
      const own = all.filter((p) => this.#isOwn(p));
      for (const p of all)
        if (
          !this.#own.has(p.pid) &&
          identifiable(p) &&
          (own.some((x) => x.pid === p.ppid) || this.#isInGroup(p, all, wholeGroups))
        )
          this.#own.set(p.pid, p);
    }
  }
  /**
   * Of a group whose first is ours, or was and is gone. A number that somebody else has by now makes nothing ours. The group
   * that is held as our own child needs no sight of its first: that one can have ended before the Mac was asked.
   */
  #isInGroup(p: Proc, all: readonly Proc[], wholeGroups: boolean): boolean {
    const l = this.#launch;
    if (l !== null && !l.isSeen && l.group?.id === p.pgid && p.pid !== p.pgid && p.startedAt >= l.since)
      return true;
    const since = this.#leaders.get(p.pgid);
    if (
      since === undefined ||
      p.startedAt < since.startedAt ||
      (p.startedAt === since.startedAt && (p.startedMicros ?? -1) < (since.startedMicros ?? 0))
    )
      return false;
    const first = all.find((x) => x.pid === p.pgid);
    return first === undefined ? wholeGroups : this.#isOwn(first);
  }
  #isOwn(p: Proc): boolean {
    const known = this.#own.get(p.pid);
    return known !== undefined && sameProcess(known, p);
  }
}

/** The number, the account and the exact start are those of one process, whatever program it runs by now. */
const hasSameBirth = (a: Proc, b: Proc): boolean =>
  identifiable(b) && b.executable !== undefined && sameProcess({ ...a, executable: b.executable }, b);

/** An answer about processes, for as long as there can be one of this launch. */
function untilEmptied<T>(work: Promise<T>, launch: Launch | null): Promise<T> {
  if (launch === null) return work;
  const { signal } = launch.emptied;
  return new Promise((resolve, reject) => {
    const over = (): void => reject(signal.reason as Error);
    if (signal.aborted) over();
    else signal.addEventListener('abort', over, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', over));
  });
}

export const occupied = (): XinuError =>
  new XinuError('conflict', 'another program uses the profile of the browser', { reason: 'beside' });
