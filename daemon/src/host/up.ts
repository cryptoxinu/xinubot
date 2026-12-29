import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MemoryLevel } from '../engine/types.ts';
import { ownerZone } from '../engine/zone.ts';
import type { DaemonModule } from '../host.ts';
import type { Logger } from '../log.ts';
import { timeWords } from '../model-control/labels.ts';
import type { Clock } from '../ports.ts';
import { type DataDir, isAway } from '../store/datadir.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const EVERY_MS = 30 * SECOND;
/** A longer time between two lines is one in which the daemon was away (OJ13). */
const AWAY_MS = MINUTE;
const KEPT_MS = 14 * DAY;
/** Lines that a full disk did not take wait here, so that it does not look as if the daemon had been away. */
const MOST_WAITING = DAY / EVERY_MS;

declare module '../host.ts' {
  interface PortMap {
    /** When the daemon was last away. */
    upRecord: Pick<UpRecord, 'known'>;
  }
}

/** From the last line before to the first one after. */
export interface Away {
  from: number;
  until: number;
}

/**
 * `logs/up.jsonl`, the record of being up: one line every 30 seconds with the time and how short the host is of memory
 * (L85b, rule 22). It goes by the time of day, as only that goes on while the Mac sleeps or the daemon is down.
 */
export class UpRecord {
  readonly #path: string;
  readonly #clock: Clock;
  readonly #log: Logger;
  readonly #level: () => MemoryLevel;
  #timer: { cancel(): void } | null = null;
  #waiting: string[] = [];
  /** What stands at the end of the file may be half a line: of a daemon that was killed, or of a full disk. */
  #isCut = true;
  #first: number | null = null;
  #last: number | null = null;
  #lastAway: Away | null = null;

  constructor(o: { path: string; clock: Clock; log: Logger; level: () => MemoryLevel }) {
    this.#path = o.path;
    this.#clock = o.clock;
    this.#log = o.log;
    this.#level = o.level;
  }

  /**
   * Since when there are lines, and when the daemon was last away in that time. Null before the first line. Right after the
   * Mac has slept the next line is still to come, and whoever asks hears of that time all the same.
   */
  get known(): { since: number; away: Away | null } | null {
    if (this.#first === null) return null;
    const now = this.#clock.now();
    const isBack = this.#timer !== null && this.#last !== null && now - this.#last > AWAY_MS;
    return { since: this.#first, away: isBack ? { from: this.#last ?? now, until: now } : this.#lastAway };
  }

  begin(): void {
    this.#tidy();
    this.#beat();
  }

  /** The last line, so that the time away is counted from here. One that never began was not up. */
  end(): void {
    if (this.#timer === null) return;
    this.#timer.cancel();
    this.#timer = null;
    this.#note();
  }

  #beat(): void {
    this.#timer?.cancel();
    this.#note();
    this.#timer = this.#clock.setTimer(EVERY_MS, () => this.#beat());
  }

  #note(): void {
    const at = this.#clock.now();
    // One day more than is kept, so that the file is written anew once a day and not at each line.
    if (this.#first !== null && this.#first < at - KEPT_MS - DAY) this.#tidy();
    this.#count(at);
    this.#waiting = [...this.#waiting, JSON.stringify({ at, level: this.#level() })].slice(-MOST_WAITING);
    const text = `${this.#isCut ? '\n' : ''}${this.#waiting.join('\n')}\n`;
    try {
      appendFileSync(this.#path, text, { mode: 0o600 });
      this.#waiting = [];
      this.#isCut = false;
    } catch (e) {
      if (this.#waiting.length === 1) this.#log.error('up.record', e);
      this.#isCut = true;
    }
  }

  #count(at: number): void {
    this.#first ??= at;
    if (this.#last !== null && at - this.#last > AWAY_MS) this.#lastAway = { from: this.#last, until: at };
    this.#last = at;
  }

  /** Reads the record, and writes it anew without what is too old. A line of a clock that was ahead goes too. */
  #tidy(): void {
    try {
      const now = this.#clock.now();
      const lines = readFileSync(this.#path, 'utf8').split('\n');
      const times = lines.map(atOf);
      const isKept = (at: number): boolean => at >= now - KEPT_MS && at <= now;
      this.#first = this.#last = this.#lastAway = null;
      for (const at of [...times, ...this.#waiting.map(atOf)]) if (isKept(at)) this.#count(at);
      if (!times.some((at) => at > 0 && !isKept(at))) return;
      const kept = lines.filter((_, i) => isKept(times[i] ?? 0));
      writeFileSync(`${this.#path}.new`, kept.map((l) => `${l}\n`).join(''), { mode: 0o600 });
      renameSync(`${this.#path}.new`, this.#path);
    } catch (e) {
      if (!isAway(e)) this.#log.error('up.record', e);
    }
  }
}

/** When a daemon wrote its last line, or null. A line of a clock that was ahead counts as any other. */
export function lastUp(dir: DataDir): number | null {
  try {
    const at = readFileSync(join(dir.root, 'logs', 'up.jsonl'), 'utf8')
      .split('\n')
      .findLast((line) => atOf(line) > 0);
    return at === undefined ? null : atOf(at);
  } catch (e) {
    if (isAway(e)) return null;
    throw e;
  }
}

/** 0 for a line that cannot be read. */
function atOf(line: string): number {
  try {
    return Number((JSON.parse(line) as { at?: unknown }).at) || 0;
  } catch {
    return 0;
  }
}

const lengthWords = (ms: number): string => {
  if (ms < 2 * MINUTE) return `${Math.round(ms / SECOND)} seconds`;
  if (ms < 2 * HOUR) return `${Math.round(ms / MINUTE)} minutes`;
  return ms < 2 * DAY ? `${Math.round(ms / HOUR)} hours` : `${Math.round(ms / DAY)} days`;
};

/** What Health says of it. Having been away is no fault, as each restart and each update is one. */
export function upWords(known: UpRecord['known'], now: number, zone: string): string {
  if (known === null) return 'Nothing is written down yet.';
  const { since, away } = known;
  if (away === null)
    return `Xinu Bot has run without a break since ${timeWords(since, now, zone).replace(/^(at|on) /, '')}.`;
  const { from, until } = away;
  return `Xinu Bot was last away ${timeWords(from, now, zone)}, for ${lengthWords(until - from)}.`;
}

export function upModule(o: { dir: DataDir }): DaemonModule {
  let record: UpRecord | null = null;
  return {
    name: 'up',
    // The others begin over the first minute, which would look like a time away.
    core: true,
    requires: [],
    wire(h) {
      const own = new UpRecord({
        ...{ path: join(o.dir.root, 'logs', 'up.jsonl'), clock: h.clock, log: h.log },
        level: () => h.optional('bigPieces')?.level ?? 'calm',
      });
      record = own;
      h.provide('upRecord', own);
      h.extend('healthParts', (health) =>
        health.also(() => {
          const detail = upWords(own.known, h.clock.now(), h.store.readTx(ownerZone));
          return [{ component: 'up', title: 'Always on', state: 'ok', detail }];
        }),
      );
    },
    work: () => Promise.resolve(record?.begin()),
    stop: () => Promise.resolve(record?.end()),
  };
}
