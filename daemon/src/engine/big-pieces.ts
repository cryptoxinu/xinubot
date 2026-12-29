import { XinuError } from '../errors.ts';
import { DISK_KEEPS } from './disk.ts';
import type { Engine } from './engine.ts';
import { putNotice } from './health.ts';
import { MemorySigns } from './memory-signs.ts';
import { RoomLooks } from './room-looks.ts';
import type { BigPieces, HostMemory, HostSample, MemoryLevel, Need, Piece, Shortage } from './types.ts';

const GB = 1024 ** 3;
/** What stays free beside a piece when it starts: more than the mark at which the first one has to go again. */
const BESIDE = { try: 8 * GB, machine: 8 * GB, reader: 8 * GB, browser: 7 * GB, embedder: 7 * GB } as const;
/** What stays free beside a machine that is there for good: the mark at which it would have to rest. */
const BESIDE_FOR_GOOD = 7 * GB;
/** Under this a machine goes: others on this host need so much of the disk. Sizes of a disk are decimal (R-560). */
export const MACHINE_DISK_FLOOR = 100e9;
/** What must be free beyond it at a start: others can take so much within minutes, and the machine would go again. */
export const MACHINE_DISK_SPARE = 10e9;
/** A piece that has just started does not hold yet what it will hold, so its whole limit counts for so long. */
const SETTLES_MS = 2 * 60_000;
/** The first to go stands first. The daemon is in no list: it is never given up. */
const ORDER = ['try', 'machine', 'browser', 'reader', 'embedder'] as const satisfies readonly Piece[];
const GOES_AT: Readonly<Record<Piece, MemoryLevel>> = {
  ...{ try: 'tight', machine: 'tight', browser: 'short', reader: 'short', embedder: 'short' },
};
const NAMES: Readonly<Record<Piece, string>> = {
  try: 'a try-out',
  machine: "a bot's Mac",
  browser: 'the browser',
  reader: 'the reader',
  embedder: 'the search by meaning',
};
const RANK: Readonly<Record<MemoryLevel, number>> = { calm: 0, tight: 1, short: 2 };
const DAY_MS = 24 * 60 * 60_000;
const DAYS_KEY = 'memory_short_days';

interface Held {
  piece: Piece;
  bytes: number;
  since: number;
  isKept: boolean;
  /** It has heard that the disk is short. */
  isToldOfDisk: boolean;
}

/** What others have left on the disk where the data lies. */
const freeForAll = (s: HostSample): number => s.freeOutsideBytes ?? s.freeDiskBytes;

/** Which of the large parts may run beside the other work of this host, and which has to go first (R-560). */
export class HostPieces implements BigPieces {
  readonly #e: Engine;
  readonly #held = new Set<Held>();
  readonly #givers = new Map<Piece, ((level: Shortage) => void | Promise<void>)[]>();
  readonly #signs = new MemorySigns();
  readonly #looks = new RoomLooks();
  #memory: HostMemory | null = null;
  /** From what this Mac says of its memory. */
  #own: MemoryLevel = 'calm';
  /** From the one who watches a host of several installations (R-246). */
  #given: MemoryLevel = 'calm';

  constructor(e: Engine) {
    this.#e = e;
  }

  get level(): MemoryLevel {
    return RANK[this.#given] > RANK[this.#own] ? this.#given : this.#own;
  }
  /** An installation of another person gives way first, whatever this Mac would still have for itself. */
  give(level: MemoryLevel): void {
    const before = this.level;
    this.#given = level;
    if (RANK[this.level] > RANK[before]) this.#giveUp(before);
  }
  get quietMs(): number {
    return this.#signs.quietMs(this.#e.clock.elapsed());
  }
  get severeMs(): number {
    return this.#signs.severeMs;
  }
  get freeBytes(): number | null {
    return this.#memory?.freeBytes ?? null;
  }
  fitsForGood(memoryBytes: number): boolean {
    return this.#looks.hadFree(this.#e.clock.elapsed(), memoryBytes + BESIDE_FOR_GOOD);
  }
  /** Something large is up, so the host is looked at more often. */
  get any(): boolean {
    return this.#held.size > 0;
  }

  onShort(piece: Piece, giveUp: (level: Shortage) => void | Promise<void>): void {
    this.#givers.set(piece, [...(this.#givers.get(piece) ?? []), giveUp]);
  }

  async take(piece: Piece, need: Need): Promise<() => void> {
    const sample = await this.#e.host.look();
    // From here on without a wait, so that two that ask at once cannot both count on the same memory.
    this.#refuseOver(piece, need);
    if (piece === 'machine') this.#refuseFull(sample, need);
    const held: Held = {
      ...{ piece, bytes: need.memoryBytes, since: this.#e.clock.elapsed(), isToldOfDisk: false },
      isKept: need.isKept ?? false,
    };
    this.#held.add(held);
    this.#e.host.hurry();
    return () => void this.#held.delete(held);
  }

  async recheckMachine(need: Need): Promise<void> {
    const sample = await this.#e.host.look();
    const held = [...this.#held].find((h) => h.piece === 'machine' && h.isKept);
    if (held === undefined || held.bytes !== need.memoryBytes)
      throw new XinuError('host_busy', 'the reserved size is no longer available');
    this.#refuseOver('machine', need, held);
    this.#refuseFull(sample, need);
  }

  #refuseFull(sample: HostSample | null, need: Need): void {
    const growth = need.diskBytes ?? 0;
    // What a volume holds beyond its reserve it takes from the start disk too.
    const all = growth - (need.keptBytes ?? 0) + (need.besideBytes ?? 0);
    // On a volume of its own it takes nothing from the data, so there only its growth has to fit.
    const fits =
      sample !== null &&
      (need.volumeFreeBytes === undefined
        ? sample.freeDiskBytes - all >= DISK_KEEPS
        : need.volumeFreeBytes >= growth);
    if (!fits || freeForAll(sample) - all < MACHINE_DISK_FLOOR + MACHINE_DISK_SPARE)
      throw new XinuError('disk_low', "there is not enough free disk on this Mac for a bot's Mac");
  }

  #refuseOver(piece: Piece, { memoryBytes: bytes, isKept = false }: Need, own?: Held): void {
    const busy = (why: string): never => {
      throw new XinuError('host_busy', `this Mac has no room for ${NAMES[piece]} now: ${why}`);
    };
    const isLarge = piece === 'machine' || piece === 'reader';
    const isInTheWay = (h: Held): boolean =>
      h.piece === piece || ((h.piece === 'machine' || h.piece === 'reader') && !h.isKept && !isKept);
    const others = [...this.#held].filter((h) => h !== own);
    if (isLarge && others.some(isInTheWay)) busy('another large part is at work');
    if (this.#memory === null) {
      // Only a large one needs to know: a development build has nobody to ask.
      if (isLarge) busy('its free memory is not known');
      return;
    }
    if (this.level !== 'calm' || this.#memory.pressure !== 1) busy('its memory is short');
    const now = this.#e.clock.elapsed();
    // No per-guest resident count is available. Reserve the full limit even after compression or exit.
    const coming = others.reduce((n, h) => n + (h.isKept || now - h.since < SETTLES_MS ? h.bytes : 0), 0);
    if (this.#memory.freeBytes - coming < bytes + BESIDE[piece]) busy('other work needs its memory');
  }

  /** What the host has free, at each look. Undefined when nobody could say; then what was known no longer counts. */
  saw(memory: HostMemory | undefined): void {
    this.#memory = memory ?? null;
    const mine = [...this.#held].reduce((n, h) => n + (h.piece === 'machine' ? h.bytes : 0), 0);
    this.#looks.saw(this.#e.clock.elapsed(), memory === undefined ? null : memory.freeBytes + mine);
    if (memory === undefined) return this.#signs.interrupted();
    const before = this.level;
    const own = this.#own;
    this.#own = this.#signs.level(this.#e.clock.elapsed(), memory);
    if (this.#own === own) return;
    this.#e.log.info('engine.memory', {
      level: this.#own,
      freeMb: Math.round(memory.freeBytes / 1024 ** 2),
    });
    if (RANK[this.level] > RANK[before]) this.#giveUp(before);
    this.#tell();
  }

  /** A machine that runs ends when others need the disk. Each one is told once. */
  sawDisk(sample: HostSample): void {
    if (freeForAll(sample) >= MACHINE_DISK_FLOOR) return;
    const news = [...this.#held].filter((h) => h.piece === 'machine' && !h.isToldOfDisk);
    if (news.length === 0) return;
    for (const held of news) held.isToldOfDisk = true;
    this.#e.log.info('engine.disk_for_others', { freeMb: Math.round(freeForAll(sample) / 1024 ** 2) });
    this.#call('machine', 'disk');
  }

  /** Each part is told once at each level that concerns it, the first to go first. One that fails holds up no other. */
  #giveUp(before: MemoryLevel): void {
    const { level } = this;
    for (const piece of ORDER) {
      if (RANK[level] < RANK[GOES_AT[piece]] || (piece !== 'machine' && RANK[before] >= RANK[GOES_AT[piece]]))
        continue;
      this.#call(piece, level);
    }
  }

  #call(piece: Piece, level: Shortage): void {
    for (const giveUp of this.#givers.get(piece) ?? [])
      void Promise.try(() => giveUp(level)).catch((error: unknown) =>
        this.#e.log.error('engine.give_up', error, { piece }),
      );
  }

  #tell(): void {
    const e = this.#e;
    try {
      e.store.tx((t) => {
        e.health.report(t, 'host_memory', this.#own === 'calm' ? 'ok' : 'degraded', WORDS[this.#own]);
        if (this.#own !== 'short') return;
        const today = Math.floor(e.clock.now() / DAY_MS);
        const row = t.prepare('SELECT value FROM meta WHERE key = ?').get([DAYS_KEY]);
        const known = row === undefined ? [] : (JSON.parse(String(row['value'])) as number[]);
        // A clock that was ahead leaves no day that has not come yet.
        const week = known.filter((d) => d > today - 7 && d < today);
        const isNew = !known.includes(today);
        t.prepare(
          `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        ).run([DAYS_KEY, JSON.stringify([...week, today]), e.clock.now()]);
        if (isNew && week.length === MOST_DAYS - 1) putNotice(t, { code: 'memory_short', text: TOO_OFTEN });
      });
    } catch (error) {
      e.log.error('engine.memory', error);
    }
  }
}
const MOST_DAYS = 3;
const TOO_OFTEN =
  'The memory of your Mac was short on 3 days of this week. Xinu Bot answered, but large parts such as the browser had to close. Free some memory there, or give the other work on it less.';
const WORDS: Readonly<Record<MemoryLevel, string>> = {
  calm: 'Your Mac has enough free memory again.',
  tight: "Your Mac is short of memory. Xinu Bot answers; a bot's Mac and work in the background wait.",
  short: 'Your Mac is very short of memory. Xinu Bot answers; the browser and other large parts wait.',
};
