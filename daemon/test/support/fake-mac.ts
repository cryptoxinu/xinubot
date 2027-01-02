import type { ErrorCode } from '@xinu/proto';
import type {
  MacAdmission,
  MacInside,
  MacCredential,
  MacMachine,
  MacProxy,
  MachineStatus,
  Stage,
} from '../../src/desk/ports.ts';
import type { MacFacts } from '../../src/desk/precheck.ts';
import { XinuError } from '../../src/errors.ts';
import type { Clock } from '../../src/ports.ts';
import { readyFacts } from '../desk/facts.ts';

/** How long the simulated guest takes to shut down when it is asked. */
export const SHUTS_DOWN_MS = 8000;

interface Guest {
  attempt: number;
  stage: Stage;
  /** Its processors stand still. */
  isStill: boolean;
}

/** `xinu-vm` and Xinu Host with a guest that does what a test says. */
export class FakeMac implements MacMachine {
  readonly #clock: Clock;
  known: MacFacts = readyFacts();
  /** The process that runs. */
  guest: Guest | null = null;
  /** Every order, as "stop 1800000000000". */
  readonly orders: string[] = [];
  /** `lost`: it starts, and the answer is lost. `lost_before`: the order never came. `refused`: it says no. */
  startIs: 'answered' | 'lost' | 'lost_before' | 'refused' = 'answered';
  /** How far one that starts is at once. */
  first: Stage = 'started';
  /** Nobody answers a look any more. */
  isSilent = false;
  /** The guest does not shut down when it is asked. */
  isStuck = false;
  /** The answer to a Pause never comes. */
  pauseHangs = false;
  volumeFree = 30e9;
  /** What its helper says of memory and disk inside. */
  inside: MacInside | null = null;
  /** Another installation on this host is at work. */
  hostInUse = false;
  /** The answer to a rest never comes. */
  restHangs = false;
  /** It wakes and its helper says nothing. */
  isDumb = false;
  /** What the next looks answer instead, one each. */
  readonly late: MachineStatus[] = [];
  /** Is awaited before the facts are given, so that a test can come in between. */
  beforeFacts: () => Promise<void> = () => Promise.resolve();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** How many processes were started. */
  get started(): number {
    return this.orders.filter((o) => o.startsWith('start')).length;
  }

  reach(stage: Stage): void {
    if (this.guest === null) throw new Error('no guest runs');
    this.guest.stage = stage;
  }

  async facts(space: string): Promise<MacFacts> {
    await this.beforeFacts();
    return { ...this.known, space };
  }

  start(o: { attempt: number }): Promise<void> {
    if (this.guest !== null) throw new Error('a second guest beside the first');
    if (this.startIs === 'refused') return Promise.reject(new XinuError('tool_failed', 'no'));
    if (this.startIs !== 'lost_before') {
      this.orders.push(`start ${o.attempt}`);
      this.guest = { attempt: o.attempt, stage: this.first, isStill: false };
    }
    return this.startIs === 'answered'
      ? Promise.resolve()
      : Promise.reject(new XinuError('outcome_unknown', 'nobody said'));
  }

  stop(attempt: number, force: boolean): Promise<void> {
    this.orders.push(`${force ? 'force' : 'stop'} ${attempt}`);
    if (force) this.guest = null;
    else this.#shutDown();
    return Promise.resolve();
  }

  pause(attempt: number): Promise<void> {
    this.orders.push(`pause ${attempt}`);
    if (this.pauseHangs) return new Promise(() => undefined);
    if (this.guest !== null) this.guest.isStill = true;
    this.#shutDown();
    return Promise.resolve();
  }

  rest(attempt: number): Promise<void> {
    this.orders.push(`rest ${attempt}`);
    if (this.restHangs) return new Promise(() => undefined);
    if (this.guest !== null) this.guest.isStill = true;
    return Promise.resolve();
  }

  /** `air`: without a way out, so it gets no further than its desktop. */
  wake(attempt: number, proxy: MacCredential | null): Promise<void> {
    this.orders.push(`${proxy === null ? 'air' : 'wake'} ${attempt}`);
    if (this.guest !== null)
      Object.assign(this.guest, {
        isStill: false,
        stage: this.isDumb ? 'started' : proxy === null ? 'desktop' : 'ready',
      });
    return Promise.resolve();
  }

  status(): Promise<MachineStatus> {
    if (this.isSilent) return Promise.reject(new XinuError('timeout', 'nobody answered in time'));
    const late = this.late.shift();
    if (late !== undefined) return Promise.resolve(late);
    return Promise.resolve(
      this.guest === null
        ? { attempt: null, stage: 'off' }
        : {
            ...{ attempt: this.guest.attempt, stage: this.guest.stage, volumeFree: this.volumeFree },
            isResting: this.guest.isStill,
            ...(this.inside === null ? {} : { inside: this.inside }),
            ...(this.hostInUse ? { hostInUse: true } : {}),
          },
    );
  }

  #shutDown(): void {
    const guest = this.guest;
    if (guest === null || this.isStuck) return;
    this.#clock.setTimer(SHUTS_DOWN_MS, () => {
      if (this.guest === guest) this.guest = null;
    });
  }
}

/** The large parts of this host. */
export class FakeRoom implements MacAdmission {
  taken = 0;
  readonly #held = new Set<FakeRoom['needs'][number]>();
  refuses: ErrorCode | null = null;
  readonly needs: {
    memoryBytes: number;
    diskBytes: number;
    keptBytes: number;
    besideBytes: number;
    volumeFreeBytes?: number;
    isKept?: boolean;
  }[] = [];
  /** What is free, in bytes. A need that does not fit with 8 GB beside it is refused. */
  freeBytes = Infinity;

  recheck(need: FakeRoom['needs'][number]): ReturnType<MacAdmission['recheck']> {
    if (![...this.#held].some((held) => held.isKept === true && held.memoryBytes === need.memoryBytes))
      return Promise.resolve({ ok: false, code: 'host_busy', why: 'no kept place of this size' });
    if (need.memoryBytes + 8 * 1024 ** 3 > this.freeBytes)
      return Promise.resolve({ ok: false, code: 'host_busy', why: 'other work needs its memory' });
    return Promise.resolve({ ok: true });
  }

  take(need: FakeRoom['needs'][number]): ReturnType<MacAdmission['take']> {
    this.needs.push(need);
    if (need.memoryBytes + 8 * 1024 ** 3 > this.freeBytes)
      return Promise.resolve({ ok: false, code: 'host_busy', why: 'other work needs its memory' });
    if (this.refuses !== null)
      return Promise.resolve({ ok: false, code: this.refuses, why: 'other work needs its memory' });
    this.taken++;
    this.#held.add(need);
    return Promise.resolve({
      ok: true,
      giveBack: () => {
        this.#held.delete(need);
        this.taken--;
      },
    });
  }
}

/** The filtering proxy: which credentials still open it. */
export class FakeProxy implements MacProxy {
  isUp = true;
  issued = 0;
  readonly open = new Set<string>();

  issue(): Promise<MacCredential> {
    if (!this.isUp) return Promise.reject(new XinuError('tool_failed', 'the proxy is not up'));
    const id = `c${++this.issued}`;
    this.open.add(id);
    return Promise.resolve({ id, username: id, password: 'made for a test' });
  }
  revoke(id: string): void {
    this.open.delete(id);
  }
  /** Somebody can say by which address the internet sees the home. */
  isHomeKnown = true;
  knowsHome(): Promise<boolean> {
    return Promise.resolve(this.isHomeKnown);
  }
}
